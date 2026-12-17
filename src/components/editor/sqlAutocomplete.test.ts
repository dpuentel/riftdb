import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { describe, expect, it, vi } from "vitest";
import {
  buildSchemaCatalogFromNodes,
  createSqlAutocompleteSource,
  extractStatementAtCursor,
  extractTableAliases,
  getSqlCompletionsAt,
  type SqlColumnSuggestion,
  type SqlSchemaCatalog,
  type SqlTableSuggestion,
} from "./sqlAutocomplete";
import { formatSqlQuery } from "@/lib/formatters";
import {
  buildTemplateQueryForTable,
  inferPrimaryTableFromQuery,
} from "@/lib/tableTarget";
import type { SchemaNode } from "@/types";

const SAMPLE_CATALOG: SqlSchemaCatalog = {
  tables: [
    {
      schema: "public",
      name: "users",
      kind: "table",
      columns: [
        { name: "id", dataType: "bigint" },
        { name: "email", dataType: "text" },
        { name: "created_at", dataType: "timestamptz" },
      ],
    },
    {
      schema: "public",
      name: "orders",
      kind: "table",
      columns: [
        { name: "id", dataType: "bigint" },
        { name: "user_id", dataType: "bigint" },
        { name: "total", dataType: "numeric(12,2)" },
      ],
    },
  ],
};

describe("sqlAutocomplete & SQL formatting helpers", () => {
  it("resolves table aliases from FROM, JOIN, and schema-qualified clauses", () => {
    const query =
      'SELECT u.email, o.total FROM "public".users AS u JOIN public.orders o ON o.user_id = u.id WHERE u.id > 0 LIMIT 10';
    const aliases = extractTableAliases(query);

    expect(aliases.get("u")).toEqual({ schema: "public", table: "users" });
    expect(aliases.get("o")).toEqual({ schema: "public", table: "orders" });
    expect(aliases.get("users")).toEqual({ schema: "public", table: "users" });
    expect(aliases.get("where")).toBeUndefined();
    expect(aliases.get("limit")).toBeUndefined();
  });

  it("suggests exact columns and data types when typing alias. after FROM users u or JOIN", () => {
    const query = "SELECT u. FROM users u JOIN public.orders o ON o.user_id = u.id";
    const posAfterAlias = query.indexOf("u.") + 2;
    const completions = getSqlCompletionsAt(query, posAfterAlias, SAMPLE_CATALOG);

    expect(completions.map((c) => c.label)).toEqual([
      "id",
      "email",
      "created_at",
    ]);
    expect(completions[0]?.detail).toBe("bigint");
    expect(completions[1]?.detail).toBe("text");

    const schemaQuery = "SELECT u. FROM public.users u";
    const schemaPos = schemaQuery.indexOf("u.") + 2;
    const schemaCompletions = getSqlCompletionsAt(
      schemaQuery,
      schemaPos,
      SAMPLE_CATALOG,
    );
    expect(schemaCompletions.map((c) => c.label)).toContain("email");
  });

  it("builds a schema catalog from cached SchemaNode entries", () => {
    const nodes: Record<string, SchemaNode[]> = {
      "conn-1::schema:public": [
        {
          id: "table:public.ledger",
          name: "ledger",
          kind: "table",
          detail: "~120 rows",
          has_children: true,
          metadata: null,
        },
      ],
      "conn-1::table:public.ledger": [
        {
          id: "col:public.ledger.id",
          name: "id",
          kind: "column",
          detail: "bigint · PK",
          has_children: false,
          metadata: null,
        },
        {
          id: "col:public.ledger.amount",
          name: "amount",
          kind: "column",
          detail: "numeric(30,12)",
          has_children: false,
          metadata: null,
        },
      ],
    };

    const catalog = buildSchemaCatalogFromNodes("conn-1", nodes);
    expect(catalog.tables).toHaveLength(1);
    expect(catalog.tables[0]).toEqual({
      nodeId: "table:public.ledger",
      schema: "public",
      name: "ledger",
      kind: "table",
      columns: [
        { name: "id", dataType: "bigint" },
        { name: "amount", dataType: "numeric(30,12)" },
      ],
    });
  });

  it("extracts either explicit selection or statement enclosing cursor while ignoring semicolons in quotes", () => {
    const doc =
      "SELECT 'a;b' FROM t1;\nSELECT id FROM t2 WHERE note = 'x;y';\nDELETE FROM t3;";

    // Explicit selection wins
    expect(extractStatementAtCursor(doc, 0, 0, 20)).toBe("SELECT 'a;b' FROM t1");

    // Cursor inside 2nd statement
    const posInSecond = doc.indexOf("FROM t2");
    expect(extractStatementAtCursor(doc, posInSecond, posInSecond, posInSecond)).toBe(
      "SELECT id FROM t2 WHERE note = 'x;y'",
    );

    // Formatting dialects
    const formattedPg = formatSqlQuery(
      "select id, amount from public.ledger where id = 1",
      "postgres",
    );
    expect(formattedPg).toContain("SELECT");
    expect(formattedPg).toContain("FROM");
    const formattedMysql = formatSqlQuery(
      "select id from `app`.`orders` limit 5",
      "mysql",
    );
    expect(formattedMysql).toContain("SELECT");
    expect(formattedMysql).toContain("`app`.`orders`");
  });

  it("suggests columns for direct table. and schema.table. prefixes, operators, WHERE, SET, and INSERT INTO", () => {
    const directQuery = "SELECT users.";
    const directCompletions = getSqlCompletionsAt(
      directQuery,
      directQuery.length,
      SAMPLE_CATALOG,
    );
    expect(directCompletions.map((c) => c.label)).toEqual([
      "id",
      "email",
      "created_at",
    ]);

    const schemaTableQuery = "SELECT public.orders.";
    const schemaTableCompletions = getSqlCompletionsAt(
      schemaTableQuery,
      schemaTableQuery.length,
      SAMPLE_CATALOG,
    );
    expect(schemaTableCompletions.map((c) => c.label)).toEqual([
      "id",
      "user_id",
      "total",
    ]);

    const operatorQuery =
      "SELECT * FROM orders o JOIN users u ON o.user_id=u.";
    const opCompletions = getSqlCompletionsAt(
      operatorQuery,
      operatorQuery.length,
      SAMPLE_CATALOG,
    );
    expect(opCompletions.map((c) => c.label)).toContain("email");

    const whereQuery = "SELECT * FROM users WHERE ";
    const whereCompletions = getSqlCompletionsAt(
      whereQuery,
      whereQuery.length,
      SAMPLE_CATALOG,
    );
    expect(
      whereCompletions.filter((c) => c.type === "property").map((c) => c.label),
    ).toEqual(["id", "email", "created_at"]);

    const updateQuery = "UPDATE users SET ";
    const updateCompletions = getSqlCompletionsAt(
      updateQuery,
      updateQuery.length,
      SAMPLE_CATALOG,
    );
    expect(
      updateCompletions
        .filter((c) => c.type === "property")
        .map((c) => c.label),
    ).toEqual(["id", "email", "created_at"]);

    const insertQuery = "INSERT INTO orders (";
    const insertCompletions = getSqlCompletionsAt(
      insertQuery,
      insertQuery.length,
      SAMPLE_CATALOG,
    );
    expect(
      insertCompletions
        .filter((c) => c.type === "property")
        .map((c) => c.label),
    ).toEqual(["id", "user_id", "total"]);
  });

  it("lazily loads table columns on demand via createSqlAutocompleteSource when columns are initially empty", async () => {
    const unloadedCatalog: SqlSchemaCatalog = {
      tables: [
        {
          nodeId: "table:public.ledger",
          schema: "public",
          name: "ledger",
          kind: "table",
          columns: [],
        },
      ],
    };

    const loadColumns = vi.fn(
      async (table: SqlTableSuggestion): Promise<SqlColumnSuggestion[]> => {
        if (table.nodeId === "table:public.ledger") {
          return [
            { name: "id", dataType: "bigint" },
            { name: "amount", dataType: "numeric(12,2)" },
            { name: "currency", dataType: "text" },
          ];
        }
        return [];
      },
    );

    const source = createSqlAutocompleteSource(
      { current: unloadedCatalog },
      { current: loadColumns },
    );

    const dotDoc = "SELECT l. FROM public.ledger l";
    const dotContext = new CompletionContext(
      EditorState.create({ doc: dotDoc }),
      dotDoc.indexOf("l.") + 2,
      false,
    );
    const dotResult = await source(dotContext);
    expect(loadColumns).toHaveBeenCalledTimes(1);
    expect(dotResult?.options.map((o) => o.label)).toEqual([
      "id",
      "amount",
      "currency",
    ]);

    const whereDoc = "SELECT * FROM ledger WHERE am";
    const whereContext = new CompletionContext(
      EditorState.create({ doc: whereDoc }),
      whereDoc.length,
      false,
    );
    const whereResult = await source(whereContext);
    expect(whereResult?.options.map((o) => o.label)).toContain("amount");
  });

  it("includes targetTable columns before FROM is written and infers/templates primary tables", () => {
    const completions = getSqlCompletionsAt(
      "SELECT ",
      7,
      SAMPLE_CATALOG,
      "public.orders",
    );
    expect(
      completions.filter((c) => c.type === "property").map((c) => c.label),
    ).toEqual(["id", "user_id", "total"]);

    expect(
      inferPrimaryTableFromQuery(
        "SELECT id, amount FROM public.ledger WHERE id > 1;",
        "postgres",
      ),
    ).toBe("public.ledger");
    expect(
      inferPrimaryTableFromQuery('db.events.find({ active: true })', "mongo"),
    ).toBe("events");
    expect(inferPrimaryTableFromQuery("GET user:1", "redis")).toBeNull();

    expect(buildTemplateQueryForTable("public.ledger", "postgres", 50)).toBe(
      "SELECT *\nFROM public.ledger\nLIMIT 50;",
    );
    expect(buildTemplateQueryForTable("events", "mongo", 25)).toBe(
      "db.events.find({}).limit(25)",
    );
  });
});
