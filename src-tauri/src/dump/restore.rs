use std::collections::BTreeSet;
use std::io::BufRead;

use serde::{Deserialize, Serialize};

use crate::error::{RiftError, RiftResult};
use crate::import::{open_buffered_maybe_gzip, ImportErrorPolicy, ImportLineError, SqlPreviewStatement};
use crate::import::sql::SqlStatementStreamReader;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DumpKind {
    Sql,
    MongoArchive,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DumpInspectRequest {
    pub file_path: String,
    pub max_preview_statements: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DumpInspectResponse {
    pub file_path: String,
    pub file_size_bytes: u64,
    pub is_gzip: bool,
    pub detected_kind: DumpKind,
    pub statement_count_estimate: usize,
    pub has_destructive_statements: bool,
    pub destructive_keywords: Vec<String>,
    pub preview_statements: Vec<SqlPreviewStatement>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RestoreDumpRequest {
    pub restore_id: Option<String>,
    pub connection_id: String,
    pub database: Option<String>,
    pub file_path: String,
    #[serde(default)]
    pub error_policy: ImportErrorPolicy,
    pub confirmed_destructive_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RestoreProgressEvent {
    pub restore_id: String,
    pub statements_executed: u64,
    pub statements_failed: u64,
    pub bytes_read: u64,
    pub total_bytes: u64,
    pub done: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RestoreSummary {
    pub restore_id: String,
    pub statements_executed: u64,
    pub statements_failed: u64,
    pub duration_ms: u64,
    pub rolled_back: bool,
    pub errors: Vec<ImportLineError>,
    pub truncated_errors: usize,
}

fn detect_dump_kind(file_path: &str) -> DumpKind {
    let lower = file_path.trim().to_ascii_lowercase();
    let stripped = lower.strip_suffix(".gz").unwrap_or(&lower);
    if stripped.ends_with(".ndjson") || stripped.ends_with(".jsonl") || stripped.ends_with(".json") {
        DumpKind::MongoArchive
    } else {
        DumpKind::Sql
    }
}

fn detect_destructive_keywords(stmt: &str, found: &mut BTreeSet<String>) {
    let upper = stmt.to_ascii_uppercase();
    for kw in ["DROP TABLE", "DROP DATABASE", "DROP SCHEMA", "TRUNCATE ", "DELETE FROM"] {
        if upper.contains(kw) {
            found.insert(kw.trim().to_string());
        }
    }
}

/// Streams a plain or `.gz` dump file to inspect statement count, destructive guards, and preview lines.
pub fn inspect_dump_file(request: &DumpInspectRequest) -> RiftResult<DumpInspectResponse> {
    let trimmed = request.file_path.trim();
    if trimmed.is_empty() {
        return Err(RiftError::Validation(
            "Select a dump file first.".to_string(),
        ));
    }

    let (file_size_bytes, is_gzip, mut reader) = open_buffered_maybe_gzip(trimmed)?;
    let detected_kind = detect_dump_kind(trimmed);
    let max_preview = request.max_preview_statements.unwrap_or(30).clamp(1, 200);

    let mut preview_statements = Vec::new();
    let mut statement_count_estimate: usize = 0;
    let mut destructive_set = BTreeSet::new();
    let mut warnings = Vec::new();

    match detected_kind {
        DumpKind::Sql => {
            let mut sql_reader = SqlStatementStreamReader::new(reader);
            while let Some(stmt) = sql_reader.next_statement()? {
                statement_count_estimate += 1;
                detect_destructive_keywords(&stmt.sql, &mut destructive_set);
                if preview_statements.len() < max_preview {
                    let snippet = if stmt.sql.len() > 260 {
                        format!("{}…", &stmt.sql[..260])
                    } else {
                        stmt.sql
                    };
                    preview_statements.push(SqlPreviewStatement {
                        line_number: stmt.line_number,
                        sql: snippet,
                    });
                }
            }
        }
        DumpKind::MongoArchive => {
            let mut line_num: u64 = 0;
            let mut buf = String::new();
            loop {
                buf.clear();
                let n = reader.read_line(&mut buf).map_err(|e| {
                    RiftError::Storage(format!("Failed reading MongoDB archive dump: {e}"))
                })?;
                if n == 0 {
                    break;
                }
                line_num += 1;
                let line = buf.trim();
                if line.is_empty() {
                    continue;
                }
                statement_count_estimate += 1;
                if preview_statements.len() < max_preview {
                    let snippet = if line.len() > 260 {
                        format!("{}…", &line[..260])
                    } else {
                        line.to_string()
                    };
                    preview_statements.push(SqlPreviewStatement {
                        line_number: line_num,
                        sql: snippet,
                    });
                }
            }
        }
    }

    if statement_count_estimate == 0 {
        warnings.push("No executable statements or archive records were detected.".to_string());
    }
    let destructive_keywords: Vec<String> = destructive_set.into_iter().collect();
    let has_destructive_statements = !destructive_keywords.is_empty();

    Ok(DumpInspectResponse {
        file_path: trimmed.to_string(),
        file_size_bytes,
        is_gzip,
        detected_kind,
        statement_count_estimate,
        has_destructive_statements,
        destructive_keywords,
        preview_statements,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dump::open_dump_writer;
    use std::fs;
    use std::io::Write;

    #[test]
    fn inspects_gzip_sql_dump_and_flags_destructive_statements() {
        let dir = std::env::temp_dir().join(format!("riftdb_inspect_{}", uuid::Uuid::new_v4()));
        let path = dir.join("prod_backup.sql.gz");
        let path_str = path.to_string_lossy().to_string();

        let (mut writer, _) = open_dump_writer(&path_str, true).unwrap();
        writeln!(writer, "BEGIN;").unwrap();
        writeln!(writer, "DROP TABLE IF EXISTS public.users CASCADE;").unwrap();
        writeln!(
            writer,
            "CREATE TABLE public.users (id bigint PRIMARY KEY);"
        )
        .unwrap();
        writeln!(writer, "INSERT INTO public.users VALUES (1);").unwrap();
        writeln!(writer, "COMMIT;").unwrap();
        writer.flush().unwrap();
        drop(writer);

        let inspected = inspect_dump_file(&DumpInspectRequest {
            file_path: path_str,
            max_preview_statements: Some(10),
        })
        .unwrap();

        assert!(inspected.is_gzip);
        assert_eq!(inspected.detected_kind, DumpKind::Sql);
        assert_eq!(inspected.statement_count_estimate, 5);
        assert!(inspected.has_destructive_statements);
        assert!(inspected
            .destructive_keywords
            .contains(&"DROP TABLE".to_string()));
        assert_eq!(inspected.preview_statements.len(), 5);

        let _ = fs::remove_dir_all(&dir);
    }
}
