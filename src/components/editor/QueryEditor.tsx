import {
  autocompletion,
  completionKeymap,
} from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { MariaSQL, MySQL, PostgreSQL, sql } from "@codemirror/lang-sql";
import {
  bracketMatching,
  HighlightStyle,
  syntaxHighlighting,
} from "@codemirror/language";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as cmPlaceholder,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from "react";
import type { EngineKind } from "@/types";
import {
  createMongoAutocompleteSource,
  type MongoCollectionSuggestion,
  type MongoFieldSuggestion,
  type MongoSchemaCatalog,
} from "./mongoAutocomplete";
import { createRedisAutocompleteSource } from "./redisAutocomplete";
import {
  createSqlAutocompleteSource,
  extractStatementAtCursor,
  type SqlColumnSuggestion,
  type SqlSchemaCatalog,
  type SqlTableSuggestion,
} from "./sqlAutocomplete";

export interface QueryEditorHandle {
  focus: () => void;
  getRunTarget: (selectionOnly?: boolean) => string;
}

export interface QueryEditorProps {
  value: string;
  engine: EngineKind | null;
  catalog: SqlSchemaCatalog;
  mongoCatalog?: MongoSchemaCatalog;
  targetTable?: string | null;
  onLoadTableColumns?: (table: SqlTableSuggestion) => Promise<SqlColumnSuggestion[]>;
  onLoadCollectionFields?: (
    collection: MongoCollectionSuggestion,
  ) => Promise<MongoFieldSuggestion[]>;
  placeholderText?: string;
  onChange: (value: string) => void;
  onRun?: (sqlText: string) => void;
  onRunSelection?: (sqlText: string) => void;
  onFormat?: () => void;
  onSave?: () => void;
}

function getSqlDialect(engine: EngineKind | null) {
  switch (engine) {
    case "mysql":
      return MySQL;
    case "mariadb":
      return MariaSQL;
    case "postgres":
    default:
      return PostgreSQL;
  }
}

const semanticEditorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--bg-surface)",
    color: "var(--text-primary)",
    fontFamily: "var(--font-mono)",
    fontSize: "var(--code-font-size)",
  },
  ".cm-scroller": {
    overflow: "auto",
    fontFamily: "var(--font-mono)",
    fontSize: "var(--code-font-size)",
    lineHeight: "1.55",
  },
  ".cm-content": {
    padding: "10px 0",
    caretColor: "var(--accent)",
  },
  ".cm-line": {
    padding: "0 12px",
  },
  ".cm-gutters": {
    backgroundColor: "var(--bg-base)",
    color: "var(--text-muted)",
    borderRight: "1px solid var(--border-subtle)",
    fontVariantNumeric: "tabular-nums",
    userSelect: "none",
  },
  ".cm-activeLine": {
    backgroundColor: "var(--bg-elevated)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--bg-elevated)",
    color: "var(--text-primary)",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--accent)",
  },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection":
    {
      backgroundColor: "var(--accent-soft)",
    },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--bg-elevated)",
    border: "1px solid var(--border-strong)",
    color: "var(--text-primary)",
    borderRadius: "var(--radius-md)",
    fontFamily: "var(--font-mono)",
    fontSize: "12px",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent-soft)",
    color: "var(--text-primary)",
  },
  ".cm-completionDetail": {
    color: "var(--text-muted)",
    fontStyle: "normal",
    marginLeft: "8px",
  },
  ".cm-placeholder": {
    color: "var(--text-muted)",
  },
});

const semanticHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--accent)", fontWeight: "500" },
  { tag: tags.operatorKeyword, color: "var(--accent)" },
  { tag: tags.string, color: "var(--status-success)" },
  { tag: tags.number, color: "var(--status-warning)" },
  { tag: tags.bool, color: "var(--status-alt)" },
  { tag: tags.null, color: "var(--text-muted)", fontStyle: "italic" },
  { tag: tags.comment, color: "var(--text-muted)", fontStyle: "italic" },
  { tag: tags.typeName, color: "var(--status-info)" },
  { tag: tags.standard(tags.name), color: "var(--status-info)" },
  { tag: tags.operator, color: "var(--text-secondary)" },
  { tag: tags.punctuation, color: "var(--text-secondary)" },
]);

export const QueryEditor = forwardRef<QueryEditorHandle, QueryEditorProps>(
  function QueryEditor(
    {
      value,
      engine,
      catalog,
      mongoCatalog = { collections: [] },
      targetTable = null,
      onLoadTableColumns,
      onLoadCollectionFields,
      placeholderText = "Write SQL, MongoDB MQL, or Redis commands...",
      onChange,
      onRun,
      onRunSelection,
      onFormat,
      onSave,
    },
    ref,
  ) {
    const hostRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const syncingExternalRef = useRef(false);
    const languageCompartment = useMemo(() => new Compartment(), []);

    const catalogRef = useRef<SqlSchemaCatalog>(catalog);
    catalogRef.current = catalog;
    const mongoCatalogRef = useRef<MongoSchemaCatalog>(mongoCatalog);
    mongoCatalogRef.current = mongoCatalog;
    const onLoadTableColumnsRef = useRef(onLoadTableColumns);
    onLoadTableColumnsRef.current = onLoadTableColumns;
    const onLoadCollectionFieldsRef = useRef(onLoadCollectionFields);
    onLoadCollectionFieldsRef.current = onLoadCollectionFields;
    const targetTableRef = useRef(targetTable);
    targetTableRef.current = targetTable;

    const callbacksRef = useRef({
      onChange,
      onRun,
      onRunSelection,
      onFormat,
      onSave,
    });
    callbacksRef.current = {
      onChange,
      onRun,
      onRunSelection,
      onFormat,
      onSave,
    };

    const getRunTargetFromView = (
      view: EditorView | null,
      selectionOnly = false,
    ): string => {
      if (!view) return value.trim();
      const docText = view.state.doc.toString();
      const sel = view.state.selection.main;
      if (selectionOnly) {
        return sel.to > sel.from
          ? docText.slice(sel.from, sel.to).trim()
          : extractStatementAtCursor(docText, sel.head, sel.from, sel.to);
      }
      return extractStatementAtCursor(docText, sel.head, sel.from, sel.to);
    };

    useImperativeHandle(ref, () => ({
      focus: () => viewRef.current?.focus(),
      getRunTarget: (selectionOnly = false) =>
        getRunTargetFromView(viewRef.current, selectionOnly),
    }));

    const buildLanguageExtension = useMemo(
      () => (targetEngine: EngineKind | null) => {
        if (targetEngine === "mongo") {
          return [
            EditorState.languageData.of(() => [
              {
                autocomplete: createMongoAutocompleteSource(
                  mongoCatalogRef,
                  onLoadCollectionFieldsRef,
                  targetTableRef,
                ),
              },
            ]),
          ];
        }
        if (targetEngine === "redis") {
          return [
            EditorState.languageData.of(() => [
              { autocomplete: createRedisAutocompleteSource() },
            ]),
          ];
        }
        const lang = sql({ dialect: getSqlDialect(targetEngine) });
        const customOverride = lang.language.data.of({
          autocomplete: createSqlAutocompleteSource(
            catalogRef,
            onLoadTableColumnsRef,
            targetTableRef,
          ),
        });
        return [lang, customOverride];
      },
      [],
    );

    useEffect(() => {
      const container = hostRef.current;
      if (!container) return;

      const shortcutKeymap = Prec.highest(
        keymap.of([
          {
            key: "Mod-Enter",
            run: (view) => {
              const target = getRunTargetFromView(view, false);
              callbacksRef.current.onRun?.(target);
              return true;
            },
          },
          {
            key: "Mod-Shift-Enter",
            run: (view) => {
              const target = getRunTargetFromView(view, true);
              (callbacksRef.current.onRunSelection ??
                callbacksRef.current.onRun)?.(target);
              return true;
            },
          },
          {
            key: "Mod-Shift-f",
            run: () => {
              callbacksRef.current.onFormat?.();
              return true;
            },
          },
          {
            key: "Mod-s",
            run: () => {
              callbacksRef.current.onSave?.();
              return true;
            },
          },
        ]),
      );

      const startState = EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          bracketMatching(),
          autocompletion({
            activateOnTyping: true,
            defaultKeymap: true,
          }),
          cmPlaceholder(placeholderText),
          semanticEditorTheme,
          syntaxHighlighting(semanticHighlightStyle),
          languageCompartment.of(buildLanguageExtension(engine)),
          shortcutKeymap,
          keymap.of([
            indentWithTab,
            ...completionKeymap,
            ...historyKeymap,
            ...defaultKeymap,
          ]),
          EditorView.contentAttributes.of({ "aria-label": "Query editor" }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !syncingExternalRef.current) {
              callbacksRef.current.onChange(update.state.doc.toString());
            }
          }),
        ],
      });

      const view = new EditorView({
        state: startState,
        parent: container,
      });
      viewRef.current = view;

      return () => {
        view.destroy();
        viewRef.current = null;
      };
      // Mount once cleanly per QueryEditor lifecycle; dynamic props sync via effects below
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const current = view.state.doc.toString();
      if (current !== value) {
        syncingExternalRef.current = true;
        try {
          view.dispatch({
            changes: { from: 0, to: current.length, insert: value },
          });
        } finally {
          syncingExternalRef.current = false;
        }
      }
    }, [value]);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: languageCompartment.reconfigure(buildLanguageExtension(engine)),
      });
    }, [engine, languageCompartment, buildLanguageExtension]);

    return (
      <div
        ref={hostRef}
        data-testid="query-editor-container"
        style={{ fontSize: "var(--code-font-size)" }}
        className="min-h-0 flex-1 overflow-hidden bg-[var(--bg-surface)]"
      />
    );
  },
);
