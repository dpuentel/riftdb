use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::drivers::{mysql::ddl as mysql_ddl, postgres::ddl as pg_ddl};
use crate::models::{ColumnMeta, EngineKind, ForeignKeyMeta, IndexMeta, TableStructure};
use crate::schema_tools::{strip_matching_schema, SchemaGraph};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SchemaDiffTarget {
    pub connection_id: String,
    pub schema_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SchemaDiffRequest {
    pub source: SchemaDiffTarget,
    pub target: SchemaDiffTarget,
    pub dialect: Option<EngineKind>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DiffStatus {
    Added,
    Removed,
    Modified,
    Unchanged,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ColumnDiff {
    pub name: String,
    pub status: DiffStatus,
    pub source: Option<ColumnMeta>,
    pub target: Option<ColumnMeta>,
    pub changes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct IndexDiff {
    pub name: String,
    pub status: DiffStatus,
    pub source: Option<IndexMeta>,
    pub target: Option<IndexMeta>,
    pub changes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ForeignKeyDiff {
    pub name: String,
    pub status: DiffStatus,
    pub source: Option<ForeignKeyMeta>,
    pub target: Option<ForeignKeyMeta>,
    pub changes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TableDiff {
    pub table_name: String,
    pub status: DiffStatus,
    pub columns: Vec<ColumnDiff>,
    pub indexes: Vec<IndexDiff>,
    pub foreign_keys: Vec<ForeignKeyDiff>,
    pub preview_ddl: Vec<String>,
    pub has_destructive_changes: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SchemaDiffSummary {
    pub tables_added: usize,
    pub tables_removed: usize,
    pub tables_modified: usize,
    pub tables_unchanged: usize,
    pub columns_changed: usize,
    pub indexes_changed: usize,
    pub foreign_keys_changed: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SchemaDiffResult {
    pub source_engine: EngineKind,
    pub target_engine: EngineKind,
    pub source_schema: String,
    pub target_schema: String,
    pub dialect: EngineKind,
    pub summary: SchemaDiffSummary,
    pub tables: Vec<TableDiff>,
    pub preview_ddl: String,
    pub warnings: Vec<String>,
}

fn effective_sql_dialect(target_engine: EngineKind, override_dialect: Option<EngineKind>) -> EngineKind {
    match override_dialect.unwrap_or(target_engine) {
        EngineKind::Mysql => EngineKind::Mysql,
        EngineKind::Mariadb => EngineKind::Mariadb,
        _ => EngineKind::Postgres,
    }
}

fn quote_ident(dialect: EngineKind, ident: &str) -> String {
    match dialect {
        EngineKind::Mysql | EngineKind::Mariadb => mysql_ddl::quote_mysql_ident(ident),
        _ => pg_ddl::quote_pg_ident(ident),
    }
}

fn format_table_ref(dialect: EngineKind, schema: &str, table: &str) -> String {
    let trimmed_schema = schema.trim();
    if trimmed_schema.is_empty() {
        quote_ident(dialect, table)
    } else {
        format!(
            "{}.{}",
            quote_ident(dialect, trimmed_schema),
            quote_ident(dialect, table)
        )
    }
}

fn normalize_type(ty: &str) -> String {
    ty.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

fn normalize_default(def: &Option<String>) -> Option<String> {
    def.as_deref()
        .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|s| !s.is_empty())
}

fn compare_columns(src: &ColumnMeta, tgt: &ColumnMeta) -> Vec<String> {
    let mut changes = Vec::new();
    if normalize_type(&src.data_type) != normalize_type(&tgt.data_type) {
        changes.push(format!("type: {} -> {}", tgt.data_type, src.data_type));
    }
    if src.nullable != tgt.nullable {
        changes.push(format!(
            "nullable: {} -> {}",
            if tgt.nullable { "NULL" } else { "NOT NULL" },
            if src.nullable { "NULL" } else { "NOT NULL" }
        ));
    }
    let src_def = normalize_default(&src.default_value);
    let tgt_def = normalize_default(&tgt.default_value);
    if src_def != tgt_def {
        changes.push(format!(
            "default: {} -> {}",
            tgt_def.as_deref().unwrap_or("<none>"),
            src_def.as_deref().unwrap_or("<none>")
        ));
    }
    if src.is_primary_key != tgt.is_primary_key {
        changes.push(format!(
            "primary_key: {} -> {}",
            tgt.is_primary_key, src.is_primary_key
        ));
    }
    changes
}

fn compare_indexes(src: &IndexMeta, tgt: &IndexMeta) -> Vec<String> {
    let mut changes = Vec::new();
    let src_cols: Vec<String> = src.columns.iter().map(|c| c.to_ascii_lowercase()).collect();
    let tgt_cols: Vec<String> = tgt.columns.iter().map(|c| c.to_ascii_lowercase()).collect();
    if src_cols != tgt_cols {
        changes.push(format!(
            "columns: ({}) -> ({})",
            tgt.columns.join(", "),
            src.columns.join(", ")
        ));
    }
    if src.unique != tgt.unique {
        changes.push(format!("unique: {} -> {}", tgt.unique, src.unique));
    }
    if src.is_primary != tgt.is_primary {
        changes.push(format!("primary: {} -> {}", tgt.is_primary, src.is_primary));
    }
    let src_method = src.method.as_deref().unwrap_or("").to_ascii_lowercase();
    let tgt_method = tgt.method.as_deref().unwrap_or("").to_ascii_lowercase();
    if src_method != tgt_method {
        changes.push(format!(
            "method: {} -> {}",
            if tgt_method.is_empty() { "default" } else { &tgt_method },
            if src_method.is_empty() { "default" } else { &src_method }
        ));
    }
    changes
}

fn compare_foreign_keys(
    src: &ForeignKeyMeta,
    tgt: &ForeignKeyMeta,
    source_schema: &str,
    target_schema: &str,
) -> Vec<String> {
    let mut changes = Vec::new();
    let src_cols: Vec<String> = src.columns.iter().map(|c| c.to_ascii_lowercase()).collect();
    let tgt_cols: Vec<String> = tgt.columns.iter().map(|c| c.to_ascii_lowercase()).collect();
    if src_cols != tgt_cols {
        changes.push(format!(
            "columns: ({}) -> ({})",
            tgt.columns.join(", "),
            src.columns.join(", ")
        ));
    }

    let src_ref = strip_matching_schema(&src.referenced_table, source_schema);
    let tgt_ref = strip_matching_schema(&tgt.referenced_table, target_schema);
    if !src_ref.eq_ignore_ascii_case(&tgt_ref) {
        changes.push(format!("references: {} -> {}", tgt_ref, src_ref));
    }

    let src_ref_cols: Vec<String> = src
        .referenced_columns
        .iter()
        .map(|c| c.to_ascii_lowercase())
        .collect();
    let tgt_ref_cols: Vec<String> = tgt
        .referenced_columns
        .iter()
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if src_ref_cols != tgt_ref_cols {
        changes.push(format!(
            "referenced_columns: ({}) -> ({})",
            tgt.referenced_columns.join(", "),
            src.referenced_columns.join(", ")
        ));
    }

    let norm_action = |v: &Option<String>| {
        v.as_deref()
            .map(|s| s.trim().to_ascii_uppercase())
            .filter(|s| !s.is_empty() && s != "NO ACTION" && s != "RESTRICT")
            .unwrap_or_else(|| "RESTRICT".to_string())
    };
    if norm_action(&src.on_delete) != norm_action(&tgt.on_delete) {
        changes.push(format!(
            "on_delete: {} -> {}",
            tgt.on_delete.as_deref().unwrap_or("RESTRICT"),
            src.on_delete.as_deref().unwrap_or("RESTRICT")
        ));
    }
    if norm_action(&src.on_update) != norm_action(&tgt.on_update) {
        changes.push(format!(
            "on_update: {} -> {}",
            tgt.on_update.as_deref().unwrap_or("RESTRICT"),
            src.on_update.as_deref().unwrap_or("RESTRICT")
        ));
    }
    changes
}

fn build_column_definition(dialect: EngineKind, col: &ColumnMeta) -> String {
    let mut def = format!("{} {}", quote_ident(dialect, &col.name), col.data_type);
    if !col.nullable {
        def.push_str(" NOT NULL");
    }
    if let Some(ref dv) = col.default_value {
        if dialect != EngineKind::Postgres && dv.eq_ignore_ascii_case("AUTO_INCREMENT") {
            def.push_str(" AUTO_INCREMENT");
        } else {
            def.push_str(&format!(" DEFAULT {dv}"));
        }
    }
    def
}

fn build_create_table_ddl(
    dialect: EngineKind,
    schema: &str,
    table: &TableStructure,
    source_schema: &str,
) -> String {
    let rewritten_fks: Vec<ForeignKeyMeta> = table
        .foreign_keys
        .iter()
        .map(|fk| {
            let local_ref = strip_matching_schema(&fk.referenced_table, source_schema);
            let referenced_table = if local_ref.contains('.') || schema.trim().is_empty() {
                local_ref
            } else {
                format!("{}.{local_ref}", schema.trim())
            };
            ForeignKeyMeta {
                referenced_table,
                ..fk.clone()
            }
        })
        .collect();

    let effective_schema = if schema.trim().is_empty() {
        table.schema.as_deref().unwrap_or("public")
    } else {
        schema.trim()
    };

    match dialect {
        EngineKind::Mysql | EngineKind::Mariadb => mysql_ddl::build_mysql_ddl(
            effective_schema,
            &table.name,
            &table.columns,
            &table.indexes,
            &rewritten_fks,
        ),
        _ => pg_ddl::build_postgres_ddl(
            effective_schema,
            &table.name,
            &table.columns,
            &table.indexes,
            &rewritten_fks,
        ),
    }
}

fn build_create_index_ddl(
    dialect: EngineKind,
    fq_table: &str,
    idx: &IndexMeta,
) -> String {
    let cols = idx
        .columns
        .iter()
        .map(|c| quote_ident(dialect, c))
        .collect::<Vec<_>>()
        .join(", ");
    let unique = if idx.unique { "UNIQUE " } else { "" };
    let method = idx
        .method
        .as_deref()
        .filter(|m| !m.is_empty() && !m.eq_ignore_ascii_case("btree"))
        .map(|m| format!(" USING {m}"))
        .unwrap_or_default();

    format!(
        "CREATE {unique}INDEX {} ON {fq_table}{method} ({cols});",
        quote_ident(dialect, &idx.name)
    )
}

fn build_add_fk_ddl(
    dialect: EngineKind,
    fq_table: &str,
    target_schema: &str,
    source_schema: &str,
    fk: &ForeignKeyMeta,
) -> String {
    let cols = fk
        .columns
        .iter()
        .map(|c| quote_ident(dialect, c))
        .collect::<Vec<_>>()
        .join(", ");
    let ref_cols = fk
        .referenced_columns
        .iter()
        .map(|c| quote_ident(dialect, c))
        .collect::<Vec<_>>()
        .join(", ");
    let local_ref = strip_matching_schema(&fk.referenced_table, source_schema);
    let fq_ref = match local_ref.split_once('.') {
        Some((rs, rt)) => format_table_ref(dialect, rs, rt),
        None => format_table_ref(dialect, target_schema, &local_ref),
    };
    let mut stmt = format!(
        "ALTER TABLE {fq_table} ADD CONSTRAINT {} FOREIGN KEY ({cols}) REFERENCES {fq_ref} ({ref_cols})",
        quote_ident(dialect, &fk.name)
    );
    if let Some(ref on_del) = fk.on_delete {
        stmt.push_str(&format!(" ON DELETE {on_del}"));
    }
    if let Some(ref on_upd) = fk.on_update {
        stmt.push_str(&format!(" ON UPDATE {on_upd}"));
    }
    stmt.push(';');
    stmt
}

fn destructive_comment(sql: &str) -> String {
    format!("-- [DESTRUCTIVE - REVIEW REQUIRED] {sql}")
}

/// Computes a structured schema diff (`source` desired -> `target` state) plus non-destructive preview DDL.
pub fn compute_schema_diff(
    source: &SchemaGraph,
    target: &SchemaGraph,
    dialect_override: Option<EngineKind>,
) -> SchemaDiffResult {
    let dialect = effective_sql_dialect(target.engine, dialect_override);
    let mut warnings = Vec::new();
    if source.engine != target.engine {
        warnings.push(format!(
            "Cross-engine comparison ({:?} vs {:?}): data type normalization may differ across dialects.",
            source.engine, target.engine
        ));
    }

    let mut source_tables: BTreeMap<String, &TableStructure> = BTreeMap::new();
    for t in &source.tables {
        source_tables.insert(t.name.to_ascii_lowercase(), t);
    }
    let mut target_tables: BTreeMap<String, &TableStructure> = BTreeMap::new();
    for t in &target.tables {
        target_tables.insert(t.name.to_ascii_lowercase(), t);
    }

    let mut all_table_keys: BTreeMap<String, String> = BTreeMap::new();
    for (k, t) in &source_tables {
        all_table_keys.insert(k.clone(), t.name.clone());
    }
    for (k, t) in &target_tables {
        all_table_keys.entry(k.clone()).or_insert_with(|| t.name.clone());
    }

    let mut tables = Vec::new();
    let mut summary = SchemaDiffSummary {
        tables_added: 0,
        tables_removed: 0,
        tables_modified: 0,
        tables_unchanged: 0,
        columns_changed: 0,
        indexes_changed: 0,
        foreign_keys_changed: 0,
    };

    for (key, display_name) in all_table_keys {
        let src_opt = source_tables.get(&key).copied();
        let tgt_opt = target_tables.get(&key).copied();

        match (src_opt, tgt_opt) {
            (Some(src_tbl), None) => {
                summary.tables_added += 1;
                summary.columns_changed += src_tbl.columns.len();
                summary.indexes_changed += src_tbl.indexes.len();
                summary.foreign_keys_changed += src_tbl.foreign_keys.len();

                let columns = src_tbl
                    .columns
                    .iter()
                    .map(|c| ColumnDiff {
                        name: c.name.clone(),
                        status: DiffStatus::Added,
                        source: Some(c.clone()),
                        target: None,
                        changes: vec!["column added".to_string()],
                    })
                    .collect();
                let indexes = src_tbl
                    .indexes
                    .iter()
                    .map(|i| IndexDiff {
                        name: i.name.clone(),
                        status: DiffStatus::Added,
                        source: Some(i.clone()),
                        target: None,
                        changes: vec!["index added".to_string()],
                    })
                    .collect();
                let foreign_keys = src_tbl
                    .foreign_keys
                    .iter()
                    .map(|f| ForeignKeyDiff {
                        name: f.name.clone(),
                        status: DiffStatus::Added,
                        source: Some(f.clone()),
                        target: None,
                        changes: vec!["foreign key added".to_string()],
                    })
                    .collect();

                let ddl = build_create_table_ddl(
                    dialect,
                    &target.schema_name,
                    src_tbl,
                    &source.schema_name,
                );
                tables.push(TableDiff {
                    table_name: src_tbl.name.clone(),
                    status: DiffStatus::Added,
                    columns,
                    indexes,
                    foreign_keys,
                    preview_ddl: vec![ddl],
                    has_destructive_changes: false,
                });
            }
            (None, Some(tgt_tbl)) => {
                summary.tables_removed += 1;
                summary.columns_changed += tgt_tbl.columns.len();
                summary.indexes_changed += tgt_tbl.indexes.len();
                summary.foreign_keys_changed += tgt_tbl.foreign_keys.len();

                let fq_table = format_table_ref(dialect, &target.schema_name, &tgt_tbl.name);
                let columns = tgt_tbl
                    .columns
                    .iter()
                    .map(|c| ColumnDiff {
                        name: c.name.clone(),
                        status: DiffStatus::Removed,
                        source: None,
                        target: Some(c.clone()),
                        changes: vec!["missing from source schema".to_string()],
                    })
                    .collect();
                let indexes = tgt_tbl
                    .indexes
                    .iter()
                    .map(|i| IndexDiff {
                        name: i.name.clone(),
                        status: DiffStatus::Removed,
                        source: None,
                        target: Some(i.clone()),
                        changes: vec!["missing from source schema".to_string()],
                    })
                    .collect();
                let foreign_keys = tgt_tbl
                    .foreign_keys
                    .iter()
                    .map(|f| ForeignKeyDiff {
                        name: f.name.clone(),
                        status: DiffStatus::Removed,
                        source: None,
                        target: Some(f.clone()),
                        changes: vec!["missing from source schema".to_string()],
                    })
                    .collect();

                tables.push(TableDiff {
                    table_name: display_name,
                    status: DiffStatus::Removed,
                    columns,
                    indexes,
                    foreign_keys,
                    preview_ddl: vec![destructive_comment(&format!("DROP TABLE {fq_table};"))],
                    has_destructive_changes: true,
                });
            }
            (Some(src_tbl), Some(tgt_tbl)) => {
                let mut table_ddl = Vec::new();
                let mut has_destructive = false;
                let fq_table = format_table_ref(dialect, &target.schema_name, &src_tbl.name);

                // Columns
                let mut src_cols: BTreeMap<String, &ColumnMeta> = BTreeMap::new();
                for c in &src_tbl.columns {
                    src_cols.insert(c.name.to_ascii_lowercase(), c);
                }
                let mut tgt_cols: BTreeMap<String, &ColumnMeta> = BTreeMap::new();
                for c in &tgt_tbl.columns {
                    tgt_cols.insert(c.name.to_ascii_lowercase(), c);
                }
                let mut col_keys: BTreeMap<String, String> = BTreeMap::new();
                for (k, c) in &src_cols {
                    col_keys.insert(k.clone(), c.name.clone());
                }
                for (k, c) in &tgt_cols {
                    col_keys.entry(k.clone()).or_insert_with(|| c.name.clone());
                }

                let mut col_diffs = Vec::new();
                for (ck, col_name) in col_keys {
                    match (src_cols.get(&ck).copied(), tgt_cols.get(&ck).copied()) {
                        (Some(sc), None) => {
                            summary.columns_changed += 1;
                            table_ddl.push(format!(
                                "ALTER TABLE {fq_table} ADD COLUMN {};",
                                build_column_definition(dialect, sc)
                            ));
                            col_diffs.push(ColumnDiff {
                                name: sc.name.clone(),
                                status: DiffStatus::Added,
                                source: Some(sc.clone()),
                                target: None,
                                changes: vec!["column added".to_string()],
                            });
                        }
                        (None, Some(tc)) => {
                            summary.columns_changed += 1;
                            has_destructive = true;
                            table_ddl.push(destructive_comment(&format!(
                                "ALTER TABLE {fq_table} DROP COLUMN {};",
                                quote_ident(dialect, &tc.name)
                            )));
                            col_diffs.push(ColumnDiff {
                                name: col_name,
                                status: DiffStatus::Removed,
                                source: None,
                                target: Some(tc.clone()),
                                changes: vec!["missing from source schema".to_string()],
                            });
                        }
                        (Some(sc), Some(tc)) => {
                            let changes = compare_columns(sc, tc);
                            if changes.is_empty() {
                                col_diffs.push(ColumnDiff {
                                    name: sc.name.clone(),
                                    status: DiffStatus::Unchanged,
                                    source: Some(sc.clone()),
                                    target: Some(tc.clone()),
                                    changes,
                                });
                            } else {
                                summary.columns_changed += 1;
                                let qcol = quote_ident(dialect, &sc.name);
                                match dialect {
                                    EngineKind::Mysql | EngineKind::Mariadb => {
                                        table_ddl.push(format!(
                                            "ALTER TABLE {fq_table} MODIFY COLUMN {};",
                                            build_column_definition(dialect, sc)
                                        ));
                                    }
                                    _ => {
                                        if normalize_type(&sc.data_type) != normalize_type(&tc.data_type) {
                                            table_ddl.push(format!(
                                                "ALTER TABLE {fq_table} ALTER COLUMN {qcol} TYPE {};",
                                                sc.data_type
                                            ));
                                        }
                                        if sc.nullable != tc.nullable {
                                            table_ddl.push(format!(
                                                "ALTER TABLE {fq_table} ALTER COLUMN {qcol} {} NOT NULL;",
                                                if sc.nullable { "DROP" } else { "SET" }
                                            ));
                                        }
                                        if normalize_default(&sc.default_value)
                                            != normalize_default(&tc.default_value)
                                        {
                                            if let Some(ref dv) = sc.default_value {
                                                table_ddl.push(format!(
                                                    "ALTER TABLE {fq_table} ALTER COLUMN {qcol} SET DEFAULT {dv};"
                                                ));
                                            } else {
                                                table_ddl.push(format!(
                                                    "ALTER TABLE {fq_table} ALTER COLUMN {qcol} DROP DEFAULT;"
                                                ));
                                            }
                                        }
                                    }
                                }
                                col_diffs.push(ColumnDiff {
                                    name: sc.name.clone(),
                                    status: DiffStatus::Modified,
                                    source: Some(sc.clone()),
                                    target: Some(tc.clone()),
                                    changes,
                                });
                            }
                        }
                        (None, None) => {}
                    }
                }

                // Indexes
                let mut src_idxs: BTreeMap<String, &IndexMeta> = BTreeMap::new();
                for i in &src_tbl.indexes {
                    src_idxs.insert(i.name.to_ascii_lowercase(), i);
                }
                let mut tgt_idxs: BTreeMap<String, &IndexMeta> = BTreeMap::new();
                for i in &tgt_tbl.indexes {
                    tgt_idxs.insert(i.name.to_ascii_lowercase(), i);
                }
                let mut idx_keys: BTreeMap<String, String> = BTreeMap::new();
                for (k, i) in &src_idxs {
                    idx_keys.insert(k.clone(), i.name.clone());
                }
                for (k, i) in &tgt_idxs {
                    idx_keys.entry(k.clone()).or_insert_with(|| i.name.clone());
                }

                let mut idx_diffs = Vec::new();
                for (ik, idx_name) in idx_keys {
                    match (src_idxs.get(&ik).copied(), tgt_idxs.get(&ik).copied()) {
                        (Some(si), None) => {
                            summary.indexes_changed += 1;
                            if !si.is_primary {
                                table_ddl.push(build_create_index_ddl(dialect, &fq_table, si));
                            }
                            idx_diffs.push(IndexDiff {
                                name: si.name.clone(),
                                status: DiffStatus::Added,
                                source: Some(si.clone()),
                                target: None,
                                changes: vec!["index added".to_string()],
                            });
                        }
                        (None, Some(ti)) => {
                            summary.indexes_changed += 1;
                            if !ti.is_primary {
                                has_destructive = true;
                                let drop_stmt = match dialect {
                                    EngineKind::Mysql | EngineKind::Mariadb => format!(
                                        "DROP INDEX {} ON {fq_table};",
                                        quote_ident(dialect, &ti.name)
                                    ),
                                    _ => format!(
                                        "DROP INDEX IF EXISTS {};",
                                        format_table_ref(dialect, &target.schema_name, &ti.name)
                                    ),
                                };
                                table_ddl.push(destructive_comment(&drop_stmt));
                            }
                            idx_diffs.push(IndexDiff {
                                name: idx_name,
                                status: DiffStatus::Removed,
                                source: None,
                                target: Some(ti.clone()),
                                changes: vec!["missing from source schema".to_string()],
                            });
                        }
                        (Some(si), Some(ti)) => {
                            let changes = compare_indexes(si, ti);
                            if changes.is_empty() {
                                idx_diffs.push(IndexDiff {
                                    name: si.name.clone(),
                                    status: DiffStatus::Unchanged,
                                    source: Some(si.clone()),
                                    target: Some(ti.clone()),
                                    changes,
                                });
                            } else {
                                summary.indexes_changed += 1;
                                if !si.is_primary {
                                    has_destructive = true;
                                    let drop_stmt = match dialect {
                                        EngineKind::Mysql | EngineKind::Mariadb => format!(
                                            "DROP INDEX {} ON {fq_table};",
                                            quote_ident(dialect, &ti.name)
                                        ),
                                        _ => format!(
                                            "DROP INDEX IF EXISTS {};",
                                            format_table_ref(dialect, &target.schema_name, &ti.name)
                                        ),
                                    };
                                    table_ddl.push(destructive_comment(&drop_stmt));
                                    table_ddl.push(build_create_index_ddl(dialect, &fq_table, si));
                                }
                                idx_diffs.push(IndexDiff {
                                    name: si.name.clone(),
                                    status: DiffStatus::Modified,
                                    source: Some(si.clone()),
                                    target: Some(ti.clone()),
                                    changes,
                                });
                            }
                        }
                        (None, None) => {}
                    }
                }

                // Foreign Keys
                let mut src_fks: BTreeMap<String, &ForeignKeyMeta> = BTreeMap::new();
                for f in &src_tbl.foreign_keys {
                    src_fks.insert(f.name.to_ascii_lowercase(), f);
                }
                let mut tgt_fks: BTreeMap<String, &ForeignKeyMeta> = BTreeMap::new();
                for f in &tgt_tbl.foreign_keys {
                    tgt_fks.insert(f.name.to_ascii_lowercase(), f);
                }
                let mut fk_keys: BTreeMap<String, String> = BTreeMap::new();
                for (k, f) in &src_fks {
                    fk_keys.insert(k.clone(), f.name.clone());
                }
                for (k, f) in &tgt_fks {
                    fk_keys.entry(k.clone()).or_insert_with(|| f.name.clone());
                }

                let mut fk_diffs = Vec::new();
                for (fk_key, fk_name) in fk_keys {
                    match (src_fks.get(&fk_key).copied(), tgt_fks.get(&fk_key).copied()) {
                        (Some(sf), None) => {
                            summary.foreign_keys_changed += 1;
                            table_ddl.push(build_add_fk_ddl(
                                dialect,
                                &fq_table,
                                &target.schema_name,
                                &source.schema_name,
                                sf,
                            ));
                            fk_diffs.push(ForeignKeyDiff {
                                name: sf.name.clone(),
                                status: DiffStatus::Added,
                                source: Some(sf.clone()),
                                target: None,
                                changes: vec!["foreign key added".to_string()],
                            });
                        }
                        (None, Some(tf)) => {
                            summary.foreign_keys_changed += 1;
                            has_destructive = true;
                            let drop_fk = match dialect {
                                EngineKind::Mysql | EngineKind::Mariadb => format!(
                                    "ALTER TABLE {fq_table} DROP FOREIGN KEY {};",
                                    quote_ident(dialect, &tf.name)
                                ),
                                _ => format!(
                                    "ALTER TABLE {fq_table} DROP CONSTRAINT {};",
                                    quote_ident(dialect, &tf.name)
                                ),
                            };
                            table_ddl.push(destructive_comment(&drop_fk));
                            fk_diffs.push(ForeignKeyDiff {
                                name: fk_name,
                                status: DiffStatus::Removed,
                                source: None,
                                target: Some(tf.clone()),
                                changes: vec!["missing from source schema".to_string()],
                            });
                        }
                        (Some(sf), Some(tf)) => {
                            let changes = compare_foreign_keys(
                                sf,
                                tf,
                                &source.schema_name,
                                &target.schema_name,
                            );
                            if changes.is_empty() {
                                fk_diffs.push(ForeignKeyDiff {
                                    name: sf.name.clone(),
                                    status: DiffStatus::Unchanged,
                                    source: Some(sf.clone()),
                                    target: Some(tf.clone()),
                                    changes,
                                });
                            } else {
                                summary.foreign_keys_changed += 1;
                                has_destructive = true;
                                let drop_fk = match dialect {
                                    EngineKind::Mysql | EngineKind::Mariadb => format!(
                                        "ALTER TABLE {fq_table} DROP FOREIGN KEY {};",
                                        quote_ident(dialect, &tf.name)
                                    ),
                                    _ => format!(
                                        "ALTER TABLE {fq_table} DROP CONSTRAINT {};",
                                        quote_ident(dialect, &tf.name)
                                    ),
                                };
                                table_ddl.push(destructive_comment(&drop_fk));
                                table_ddl.push(build_add_fk_ddl(
                                    dialect,
                                    &fq_table,
                                    &target.schema_name,
                                    &source.schema_name,
                                    sf,
                                ));
                                fk_diffs.push(ForeignKeyDiff {
                                    name: sf.name.clone(),
                                    status: DiffStatus::Modified,
                                    source: Some(sf.clone()),
                                    target: Some(tf.clone()),
                                    changes,
                                });
                            }
                        }
                        (None, None) => {}
                    }
                }

                let any_diff = col_diffs.iter().any(|c| c.status != DiffStatus::Unchanged)
                    || idx_diffs.iter().any(|i| i.status != DiffStatus::Unchanged)
                    || fk_diffs.iter().any(|f| f.status != DiffStatus::Unchanged);

                let status = if any_diff {
                    summary.tables_modified += 1;
                    DiffStatus::Modified
                } else {
                    summary.tables_unchanged += 1;
                    DiffStatus::Unchanged
                };

                tables.push(TableDiff {
                    table_name: src_tbl.name.clone(),
                    status,
                    columns: col_diffs,
                    indexes: idx_diffs,
                    foreign_keys: fk_diffs,
                    preview_ddl: table_ddl,
                    has_destructive_changes: has_destructive,
                });
            }
            (None, None) => {}
        }
    }

    let any_destructive = tables.iter().any(|t| t.has_destructive_changes);
    if any_destructive {
        warnings.push(
            "Destructive DROP statements are commented out in the preview DDL and require explicit review before execution."
                .to_string(),
        );
    }

    let preview_ddl = tables
        .iter()
        .filter(|t| !t.preview_ddl.is_empty())
        .map(|t| format!("-- Table: {}\n{}", t.table_name, t.preview_ddl.join("\n")))
        .collect::<Vec<_>>()
        .join("\n\n");

    SchemaDiffResult {
        source_engine: source.engine,
        target_engine: target.engine,
        source_schema: source.schema_name.clone(),
        target_schema: target.schema_name.clone(),
        dialect,
        summary,
        tables,
        preview_ddl,
        warnings,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema_tools::{build_er_relationships, ErCardinality};

    fn col(name: &str, data_type: &str, nullable: bool, pk: bool, default: Option<&str>) -> ColumnMeta {
        ColumnMeta {
            name: name.to_string(),
            data_type: data_type.to_string(),
            nullable,
            is_primary_key: pk,
            is_foreign_key: false,
            default_value: default.map(ToString::to_string),
        }
    }

    fn tbl(
        schema: &str,
        name: &str,
        columns: Vec<ColumnMeta>,
        indexes: Vec<IndexMeta>,
        foreign_keys: Vec<ForeignKeyMeta>,
    ) -> TableStructure {
        TableStructure {
            object_id: format!("table:{schema}.{name}"),
            name: name.to_string(),
            schema: Some(schema.to_string()),
            columns,
            indexes,
            foreign_keys,
            ddl: None,
            row_count_estimate: None,
        }
    }

    #[test]
    fn compute_schema_diff_flags_column_index_fk_and_table_changes() {
        let source = SchemaGraph {
            engine: EngineKind::Postgres,
            schema_name: "dev".to_string(),
            tables: vec![
                tbl(
                    "dev",
                    "users",
                    vec![
                        col("id", "bigint", false, true, None),
                        col("email", "character varying(320)", false, false, None),
                        col("status", "text", false, false, Some("'active'::text")),
                        col("bio", "text", true, false, None),
                    ],
                    vec![
                        IndexMeta {
                            name: "users_pkey".to_string(),
                            columns: vec!["id".to_string()],
                            unique: true,
                            is_primary: true,
                            method: Some("btree".to_string()),
                        },
                        IndexMeta {
                            name: "idx_users_email".to_string(),
                            columns: vec!["email".to_string()],
                            unique: true,
                            is_primary: false,
                            method: Some("btree".to_string()),
                        },
                    ],
                    vec![ForeignKeyMeta {
                        name: "fk_users_org".to_string(),
                        columns: vec!["org_id".to_string()],
                        referenced_table: "dev.orgs".to_string(),
                        referenced_columns: vec!["id".to_string()],
                        on_delete: Some("CASCADE".to_string()),
                        on_update: None,
                    }],
                ),
                tbl(
                    "dev",
                    "orgs",
                    vec![col("id", "bigint", false, true, None)],
                    vec![],
                    vec![],
                ),
                tbl(
                    "dev",
                    "audit_events",
                    vec![col("id", "bigint", false, true, None)],
                    vec![],
                    vec![],
                ),
            ],
            relationships: vec![],
        };

        let target = SchemaGraph {
            engine: EngineKind::Postgres,
            schema_name: "staging".to_string(),
            tables: vec![
                tbl(
                    "staging",
                    "users",
                    vec![
                        col("id", "bigint", false, true, None),
                        col("email", "character varying(255)", true, false, None),
                        col("status", "text", false, false, Some("'pending'::text")),
                        col("legacy_nick", "text", true, false, None),
                    ],
                    vec![
                        IndexMeta {
                            name: "users_pkey".to_string(),
                            columns: vec!["id".to_string()],
                            unique: true,
                            is_primary: true,
                            method: Some("btree".to_string()),
                        },
                        IndexMeta {
                            name: "idx_users_email".to_string(),
                            columns: vec!["email".to_string()],
                            unique: false,
                            is_primary: false,
                            method: Some("btree".to_string()),
                        },
                    ],
                    vec![ForeignKeyMeta {
                        name: "fk_users_org".to_string(),
                        columns: vec!["org_id".to_string()],
                        referenced_table: "staging.orgs".to_string(),
                        referenced_columns: vec!["id".to_string()],
                        on_delete: Some("RESTRICT".to_string()),
                        on_update: None,
                    }],
                ),
                tbl(
                    "staging",
                    "orgs",
                    vec![col("id", "bigint", false, true, None)],
                    vec![],
                    vec![],
                ),
                tbl(
                    "staging",
                    "legacy_sessions",
                    vec![col("id", "bigint", false, true, None)],
                    vec![],
                    vec![],
                ),
            ],
            relationships: vec![],
        };

        let diff = compute_schema_diff(&source, &target, None);
        assert_eq!(diff.summary.tables_added, 1);
        assert_eq!(diff.summary.tables_removed, 1);
        assert_eq!(diff.summary.tables_modified, 1);
        assert_eq!(diff.summary.tables_unchanged, 1);

        let users = diff.tables.iter().find(|t| t.table_name == "users").unwrap();
        assert_eq!(users.status, DiffStatus::Modified);
        assert!(users.has_destructive_changes);

        let email_diff = users.columns.iter().find(|c| c.name == "email").unwrap();
        assert_eq!(email_diff.status, DiffStatus::Modified);
        assert!(email_diff.changes.iter().any(|c| c.contains("type:")));
        assert!(email_diff.changes.iter().any(|c| c.contains("nullable:")));

        let status_diff = users.columns.iter().find(|c| c.name == "status").unwrap();
        assert!(status_diff.changes.iter().any(|c| c.contains("default:")));

        let idx_diff = users.indexes.iter().find(|i| i.name == "idx_users_email").unwrap();
        assert_eq!(idx_diff.status, DiffStatus::Modified);

        let fk_diff = users.foreign_keys.iter().find(|f| f.name == "fk_users_org").unwrap();
        assert_eq!(fk_diff.status, DiffStatus::Modified);
        assert!(fk_diff.changes.iter().any(|c| c.contains("on_delete")));
        // Stripping dev. vs staging. prefix prevents false reference-table diff
        assert!(!fk_diff.changes.iter().any(|c| c.contains("references:")));

        assert!(diff.preview_ddl.contains("CREATE TABLE \"staging\".\"audit_events\""));
        assert!(diff.preview_ddl.contains("-- [DESTRUCTIVE - REVIEW REQUIRED] DROP TABLE \"staging\".\"legacy_sessions\";"));
        assert!(diff.preview_ddl.contains("ADD COLUMN \"bio\" text"));
        assert!(diff.preview_ddl.contains("-- [DESTRUCTIVE - REVIEW REQUIRED] ALTER TABLE \"staging\".\"users\" DROP COLUMN \"legacy_nick\";"));
    }

    #[test]
    fn mysql_dialect_diff_uses_backticks_and_modify_column() {
        let source = SchemaGraph {
            engine: EngineKind::Mysql,
            schema_name: "app".to_string(),
            tables: vec![tbl(
                "app",
                "orders",
                vec![col("amount", "decimal(12,2)", false, false, Some("0.00"))],
                vec![],
                vec![],
            )],
            relationships: vec![],
        };
        let target = SchemaGraph {
            engine: EngineKind::Mysql,
            schema_name: "app".to_string(),
            tables: vec![tbl(
                "app",
                "orders",
                vec![col("amount", "decimal(10,2)", true, false, None)],
                vec![],
                vec![],
            )],
            relationships: vec![],
        };

        let diff = compute_schema_diff(&source, &target, Some(EngineKind::Mysql));
        assert!(diff.preview_ddl.contains("ALTER TABLE `app`.`orders` MODIFY COLUMN `amount` decimal(12,2) NOT NULL DEFAULT 0.00;"));
    }

    #[test]
    fn build_er_relationships_detects_one_to_one_and_many_to_one() {
        let tables = vec![
            tbl("public", "users", vec![col("id", "bigint", false, true, None)], vec![], vec![]),
            tbl(
                "public",
                "user_profiles",
                vec![col("user_id", "bigint", false, true, None)],
                vec![],
                vec![ForeignKeyMeta {
                    name: "fk_profile_user".to_string(),
                    columns: vec!["user_id".to_string()],
                    referenced_table: "public.users".to_string(),
                    referenced_columns: vec!["id".to_string()],
                    on_delete: Some("CASCADE".to_string()),
                    on_update: None,
                }],
            ),
            tbl(
                "public",
                "orders",
                vec![
                    col("id", "bigint", false, true, None),
                    col("user_id", "bigint", false, false, None),
                ],
                vec![],
                vec![ForeignKeyMeta {
                    name: "fk_orders_user".to_string(),
                    columns: vec!["user_id".to_string()],
                    referenced_table: "public.users".to_string(),
                    referenced_columns: vec!["id".to_string()],
                    on_delete: None,
                    on_update: None,
                }],
            ),
        ];

        let rels = build_er_relationships("public", &tables);
        assert_eq!(rels.len(), 2);
        let profile_rel = rels.iter().find(|r| r.from_table == "user_profiles").unwrap();
        assert_eq!(profile_rel.cardinality, ErCardinality::OneToOne);
        assert_eq!(profile_rel.to_table, "users");

        let order_rel = rels.iter().find(|r| r.from_table == "orders").unwrap();
        assert_eq!(order_rel.cardinality, ErCardinality::ManyToOne);
        assert_eq!(order_rel.to_table, "users");
    }
}
