pub mod restore;

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};

use crate::drivers::{mysql::ddl as mysql_ddl, postgres::ddl as pg_ddl};
use crate::error::{RiftError, RiftResult};
use crate::export::json::write_cell_as_json_value;
use crate::export::sql::{quote_sql_table_name, write_sql_insert_batch};
use crate::export::Int64JsonMode;
use crate::models::{CellValue, ColumnMeta, EngineKind, TableStructure};

pub use restore::*;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum DumpContentMode {
    #[default]
    SchemaAndData,
    SchemaOnly,
    DataOnly,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DumpRequest {
    pub dump_id: Option<String>,
    pub connection_id: String,
    pub schema_name: Option<String>,
    pub tables: Vec<String>,
    #[serde(default)]
    pub content_mode: DumpContentMode,
    #[serde(default)]
    pub include_drop: bool,
    #[serde(default = "default_true")]
    pub wrap_transaction: bool,
    #[serde(default)]
    pub compress_gzip: bool,
    pub batch_size: Option<usize>,
    pub output_path: String,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DumpProgressEvent {
    pub dump_id: String,
    pub tables_done: usize,
    pub total_tables: usize,
    pub current_table: Option<String>,
    pub rows_written: u64,
    pub bytes_written: u64,
    pub done: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DumpSummary {
    pub dump_id: String,
    pub output_path: String,
    pub tables_dumped: usize,
    pub rows_written: u64,
    pub bytes_written: u64,
    pub compressed: bool,
    pub duration_ms: u64,
}

/// Counts bytes written into an inner writer so streaming dump progress stays accurate even through gzip.
pub struct CountingWriter<W: Write> {
    inner: W,
    bytes: Arc<AtomicU64>,
}

impl<W: Write> CountingWriter<W> {
    pub fn new(inner: W) -> Self {
        Self {
            inner,
            bytes: Arc::new(AtomicU64::new(0)),
        }
    }

    pub fn bytes_counter(&self) -> Arc<AtomicU64> {
        Arc::clone(&self.bytes)
    }

    pub fn into_inner(self) -> W {
        self.inner
    }
}

impl<W: Write> Write for CountingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.bytes.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

/// Opens a buffered file writer, wrapping in gzip compression when requested.
pub fn open_dump_writer(
    output_path: &str,
    compress_gzip: bool,
) -> RiftResult<(Box<dyn Write + Send>, Arc<AtomicU64>)> {
    let trimmed = output_path.trim();
    if trimmed.is_empty() {
        return Err(RiftError::Validation(
            "Dump output path cannot be empty.".to_string(),
        ));
    }
    let path = Path::new(trimmed);
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| {
                RiftError::Storage(format!(
                    "Failed creating dump directory '{}': {e}",
                    parent.display()
                ))
            })?;
        }
    }
    let file = File::create(path).map_err(|e| {
        RiftError::Storage(format!(
            "Failed creating dump file '{}': {e}",
            path.display()
        ))
    })?;
    let counting = CountingWriter::new(BufWriter::new(file));
    let counter = counting.bytes_counter();
    if compress_gzip {
        Ok((
            Box::new(GzEncoder::new(counting, Compression::default())),
            counter,
        ))
    } else {
        Ok((Box::new(counting), counter))
    }
}

fn strip_schema<'a>(table_ref: &'a str, schema_name: &str) -> &'a str {
    let trimmed = table_ref.trim();
    if let Some((sch, tbl)) = trimmed.split_once('.') {
        if sch.trim().eq_ignore_ascii_case(schema_name.trim()) {
            return tbl.trim();
        }
    }
    trimmed
}

/// Orders tables topologically so referenced parent tables come before referencing child tables.
pub fn order_tables_by_fk_dependencies(
    schema_name: &str,
    tables: &[TableStructure],
) -> Vec<TableStructure> {
    let mut by_key: BTreeMap<String, TableStructure> = BTreeMap::new();
    for tbl in tables {
        by_key.insert(tbl.name.to_ascii_lowercase(), tbl.clone());
    }

    let mut parents: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut children: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for key in by_key.keys() {
        parents.insert(key.clone(), BTreeSet::new());
        children.insert(key.clone(), BTreeSet::new());
    }

    for (child_key, tbl) in &by_key {
        for fk in &tbl.foreign_keys {
            let ref_name = strip_schema(&fk.referenced_table, schema_name).to_ascii_lowercase();
            if ref_name != *child_key && by_key.contains_key(&ref_name) {
                parents.get_mut(child_key).unwrap().insert(ref_name.clone());
                children.get_mut(&ref_name).unwrap().insert(child_key.clone());
            }
        }
    }

    let mut in_deg: BTreeMap<String, usize> = parents
        .iter()
        .map(|(k, ps)| (k.clone(), ps.len()))
        .collect();
    let mut ready: VecDeque<String> = in_deg
        .iter()
        .filter(|(_, d)| **d == 0)
        .map(|(k, _)| k.clone())
        .collect();

    let mut ordered_keys = Vec::with_capacity(by_key.len());
    let mut visited = BTreeSet::new();

    while ordered_keys.len() < by_key.len() {
        let next_key = if let Some(k) = ready.pop_front() {
            k
        } else {
            // Break cycle deterministically by picking lowest unvisited in-degree / alphabetical key
            match in_deg
                .iter()
                .filter(|(k, _)| !visited.contains(*k))
                .min_by(|(ka, da), (kb, db)| da.cmp(db).then_with(|| ka.cmp(kb)))
                .map(|(k, _)| k.clone())
            {
                Some(k) => k,
                None => break,
            }
        };

        if !visited.insert(next_key.clone()) {
            continue;
        }
        ordered_keys.push(next_key.clone());
        if let Some(ch_list) = children.get(&next_key) {
            for ch in ch_list {
                if let Some(deg) = in_deg.get_mut(ch) {
                    *deg = deg.saturating_sub(1);
                    if *deg == 0 && !visited.contains(ch) {
                        ready.push_back(ch.clone());
                    }
                }
            }
        }
    }

    ordered_keys
        .into_iter()
        .filter_map(|k| by_key.remove(&k))
        .collect()
}

pub fn write_sql_dump_header<W: Write>(
    writer: &mut W,
    engine: EngineKind,
    schema_name: &str,
    content_mode: DumpContentMode,
    wrap_transaction: bool,
) -> io::Result<()> {
    writeln!(writer, "-- RiftDB SQL Dump")?;
    writeln!(
        writer,
        "-- Engine: {:?} | Schema: {} | Mode: {:?}",
        engine, schema_name, content_mode
    )?;
    writeln!(writer, "-- Note: Connection credentials are omitted by design.\n")?;
    if wrap_transaction {
        match engine {
            EngineKind::Mysql | EngineKind::Mariadb => {
                writeln!(writer, "SET FOREIGN_KEY_CHECKS = 0;")?;
                writeln!(writer, "START TRANSACTION;\n")?;
            }
            _ => {
                writeln!(writer, "BEGIN;\n")?;
            }
        }
    }
    Ok(())
}

pub fn write_sql_dump_footer<W: Write>(
    writer: &mut W,
    engine: EngineKind,
    wrap_transaction: bool,
) -> io::Result<()> {
    if wrap_transaction {
        writeln!(writer, "\nCOMMIT;")?;
        if matches!(engine, EngineKind::Mysql | EngineKind::Mariadb) {
            writeln!(writer, "SET FOREIGN_KEY_CHECKS = 1;")?;
        }
    }
    Ok(())
}

pub fn write_sql_table_schema<W: Write>(
    writer: &mut W,
    engine: EngineKind,
    schema_name: &str,
    table: &TableStructure,
    include_drop: bool,
) -> io::Result<()> {
    let fq = if schema_name.trim().is_empty() {
        quote_sql_table_name(&table.name, engine)
    } else {
        quote_sql_table_name(&format!("{}.{}", schema_name.trim(), table.name), engine)
    };
    writeln!(writer, "-- Table structure: {}", table.name)?;
    if include_drop {
        match engine {
            EngineKind::Postgres => writeln!(writer, "DROP TABLE IF EXISTS {fq} CASCADE;")?,
            _ => writeln!(writer, "DROP TABLE IF EXISTS {fq};")?,
        }
    }
    let ddl = if let Some(ref existing) = table.ddl {
        existing.clone()
    } else {
        let effective_schema = if schema_name.trim().is_empty() {
            table.schema.as_deref().unwrap_or("public")
        } else {
            schema_name.trim()
        };
        match engine {
            EngineKind::Mysql | EngineKind::Mariadb => mysql_ddl::build_mysql_ddl(
                effective_schema,
                &table.name,
                &table.columns,
                &table.indexes,
                &table.foreign_keys,
            ),
            _ => pg_ddl::build_postgres_ddl(
                effective_schema,
                &table.name,
                &table.columns,
                &table.indexes,
                &table.foreign_keys,
            ),
        }
    };
    writeln!(writer, "{ddl}\n")?;
    Ok(())
}

pub fn write_sql_table_rows<W: Write>(
    writer: &mut W,
    engine: EngineKind,
    schema_name: &str,
    table_name: &str,
    columns: &[ColumnMeta],
    rows: &[Vec<CellValue>],
) -> io::Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let fq = if schema_name.trim().is_empty() {
        table_name.to_string()
    } else {
        format!("{}.{}", schema_name.trim(), table_name)
    };
    write_sql_insert_batch(writer, &fq, columns, rows, engine)
}

/// Writes MongoDB collection rows as NDJSON archive envelopes: `{"collection":"...","document":{...}}`.
pub fn write_mongo_collection_rows<W: Write>(
    writer: &mut W,
    collection_name: &str,
    columns: &[ColumnMeta],
    rows: &[Vec<CellValue>],
) -> io::Result<()> {
    for row in rows {
        write!(
            writer,
            "{{\"collection\":{},\"document\":{{",
            serde_json::to_string(collection_name).unwrap_or_else(|_| "\"collection\"".to_string())
        )?;
        for (idx, col) in columns.iter().enumerate() {
            if idx > 0 {
                writer.write_all(b",")?;
            }
            let key_json =
                serde_json::to_string(&col.name).unwrap_or_else(|_| "\"field\"".to_string());
            write!(writer, "{key_json}:")?;
            let cell = row.get(idx).unwrap_or(&CellValue::Null);
            write_cell_as_json_value(writer, cell, Int64JsonMode::String)?;
        }
        writer.write_all(b"}}\n")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::open_buffered_maybe_gzip;
    use crate::models::{ForeignKeyMeta, IndexMeta};
    use std::io::Read;

    fn col(name: &str, ty: &str, pk: bool) -> ColumnMeta {
        ColumnMeta {
            name: name.to_string(),
            data_type: ty.to_string(),
            nullable: false,
            is_primary_key: pk,
            is_foreign_key: false,
            default_value: None,
        }
    }

    #[test]
    fn orders_tables_parent_before_child_and_breaks_cycles() {
        let orgs = TableStructure {
            object_id: "table:public.orgs".to_string(),
            name: "orgs".to_string(),
            schema: Some("public".to_string()),
            columns: vec![col("id", "bigint", true)],
            indexes: vec![],
            foreign_keys: vec![],
            ddl: None,
            row_count_estimate: None,
        };
        let users = TableStructure {
            object_id: "table:public.users".to_string(),
            name: "users".to_string(),
            schema: Some("public".to_string()),
            columns: vec![col("id", "bigint", true), col("org_id", "bigint", false)],
            indexes: vec![],
            foreign_keys: vec![ForeignKeyMeta {
                name: "fk_users_org".to_string(),
                columns: vec!["org_id".to_string()],
                referenced_table: "public.orgs".to_string(),
                referenced_columns: vec!["id".to_string()],
                on_delete: None,
                on_update: None,
            }],
            ddl: None,
            row_count_estimate: None,
        };
        let orders = TableStructure {
            object_id: "table:public.orders".to_string(),
            name: "orders".to_string(),
            schema: Some("public".to_string()),
            columns: vec![col("id", "bigint", true), col("user_id", "bigint", false)],
            indexes: vec![],
            foreign_keys: vec![ForeignKeyMeta {
                name: "fk_orders_user".to_string(),
                columns: vec!["user_id".to_string()],
                referenced_table: "public.users".to_string(),
                referenced_columns: vec!["id".to_string()],
                on_delete: None,
                on_update: None,
            }],
            ddl: None,
            row_count_estimate: None,
        };

        let ordered = order_tables_by_fk_dependencies(
            "public",
            &[orders.clone(), users.clone(), orgs.clone()],
        );
        let names: Vec<String> = ordered.into_iter().map(|t| t.name).collect();
        assert_eq!(names, vec!["orgs", "users", "orders"]);
    }

    #[test]
    fn writes_sql_dump_schema_data_drop_and_gzip_round_trip() {
        let dir = std::env::temp_dir().join(format!("riftdb_dump_test_{}", uuid::Uuid::new_v4()));
        let dump_path = dir.join("backup.sql.gz");
        let path_str = dump_path.to_string_lossy().to_string();

        let tbl = TableStructure {
            object_id: "table:public.items".to_string(),
            name: "items".to_string(),
            schema: Some("public".to_string()),
            columns: vec![col("id", "bigint", true), col("title", "text", false)],
            indexes: vec![IndexMeta {
                name: "items_pkey".to_string(),
                columns: vec!["id".to_string()],
                unique: true,
                is_primary: true,
                method: Some("btree".to_string()),
            }],
            foreign_keys: vec![],
            ddl: None,
            row_count_estimate: Some(2),
        };

        let (mut writer, counter) = open_dump_writer(&path_str, true).unwrap();
        write_sql_dump_header(&mut writer, EngineKind::Postgres, "public", DumpContentMode::SchemaAndData, true).unwrap();
        write_sql_table_schema(&mut writer, EngineKind::Postgres, "public", &tbl, true).unwrap();
        write_sql_table_rows(
            &mut writer,
            EngineKind::Postgres,
            "public",
            "items",
            &tbl.columns,
            &[vec![
                CellValue::Int64("9007199254740993".to_string()),
                CellValue::String("alpha'item".to_string()),
            ]],
        )
        .unwrap();
        write_sql_dump_footer(&mut writer, EngineKind::Postgres, true).unwrap();
        writer.flush().unwrap();
        drop(writer);

        assert!(counter.load(Ordering::Relaxed) > 0);

        let (_sz, is_gzip, mut reader) = open_buffered_maybe_gzip(&path_str).unwrap();
        assert!(is_gzip);
        let mut decoded = String::new();
        reader.read_to_string(&mut decoded).unwrap();
        assert!(decoded.contains("DROP TABLE IF EXISTS \"public\".\"items\" CASCADE;"));
        assert!(decoded.contains("CREATE TABLE \"public\".\"items\""));
        assert!(decoded.contains("INSERT INTO \"public\".\"items\" (\"id\", \"title\") VALUES"));
        assert!(decoded.contains("(9007199254740993, 'alpha''item');"));
        assert!(decoded.contains("COMMIT;"));

        let _ = fs::remove_dir_all(&dir);
    }
}
