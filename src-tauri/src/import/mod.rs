pub mod csv;
pub mod json;
pub mod sql;

use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

use flate2::read::GzDecoder;

use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

use crate::error::{RiftError, RiftResult};
use crate::models::CellValue;

use csv::{csv_field_to_cell, decode_csv_delimiter, CsvStreamReader};
use json::{json_value_to_cell, JsonArrayStreamReader, NdjsonStreamReader};
use sql::SqlStatementStreamReader;

pub const MAX_PREVIEW_ROWS: usize = 50;
pub const MAX_REPORTED_ERRORS: usize = 100;
pub const DEFAULT_BATCH_SIZE: usize = 1000;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ImportFormat {
    Csv,
    Json,
    Ndjson,
    Sql,
}

impl ImportFormat {
    pub fn from_extension(path: &Path) -> Option<Self> {
        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
        match ext.as_str() {
            "csv" | "tsv" => Some(Self::Csv),
            "json" => Some(Self::Json),
            "ndjson" | "jsonl" => Some(Self::Ndjson),
            "sql" => Some(Self::Sql),
            _ => None,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Csv => "csv",
            Self::Json => "json",
            Self::Ndjson => "ndjson",
            Self::Sql => "sql",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum ImportErrorPolicy {
    #[default]
    StopRollback,
    SkipFailed,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum InferredColumnType {
    Integer,
    Float,
    Boolean,
    Temporal,
    Json,
    Text,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ImportSourceColumn {
    pub index: usize,
    pub name: String,
    pub inferred_type: InferredColumnType,
    pub sample_values: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ImportColumnMapping {
    pub source_index: usize,
    pub source_name: String,
    pub target_column: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SqlPreviewStatement {
    pub line_number: u64,
    pub sql: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ImportPreviewRequest {
    pub file_path: String,
    #[serde(default)]
    pub format: Option<ImportFormat>,
    #[serde(default)]
    pub csv_delimiter: Option<String>,
    #[serde(default)]
    pub csv_has_header: Option<bool>,
    #[serde(default)]
    pub max_preview_rows: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ImportPreviewResponse {
    pub file_path: String,
    pub file_size_bytes: u64,
    pub detected_format: ImportFormat,
    pub columns: Vec<ImportSourceColumn>,
    pub preview_rows: Vec<Vec<CellValue>>,
    pub preview_sql_statements: Vec<SqlPreviewStatement>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ImportRequest {
    #[serde(default)]
    pub import_id: Option<String>,
    pub connection_id: String,
    #[serde(default)]
    pub database: Option<String>,
    pub target_object: String,
    pub file_path: String,
    pub format: ImportFormat,
    #[serde(default)]
    pub csv_delimiter: Option<String>,
    #[serde(default)]
    pub csv_has_header: Option<bool>,
    #[serde(default)]
    pub mappings: Vec<ImportColumnMapping>,
    #[serde(default)]
    pub batch_size: Option<usize>,
    #[serde(default)]
    pub error_policy: ImportErrorPolicy,
    #[serde(default)]
    pub confirmed_destructive_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ImportProgressEvent {
    pub import_id: String,
    pub rows_processed: u64,
    pub rows_inserted: u64,
    pub rows_skipped: u64,
    pub bytes_read: u64,
    pub total_bytes: u64,
    pub done: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ImportLineError {
    pub line_number: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ImportSummary {
    pub import_id: String,
    pub rows_processed: u64,
    pub rows_inserted: u64,
    pub rows_skipped: u64,
    pub duration_ms: u64,
    pub rolled_back: bool,
    pub errors: Vec<ImportLineError>,
    pub truncated_errors: usize,
}

pub fn record_line_error(
    errors: &mut Vec<ImportLineError>,
    truncated_errors: &mut usize,
    line_number: u64,
    message: String,
) {
    if errors.len() < MAX_REPORTED_ERRORS {
        errors.push(ImportLineError {
            line_number,
            message,
        });
    } else {
        *truncated_errors += 1;
    }
}

fn infer_single_scalar_type(raw: &str) -> InferredColumnType {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("true") || trimmed.eq_ignore_ascii_case("false") {
        return InferredColumnType::Boolean;
    }
    if trimmed.parse::<i64>().is_ok() {
        return InferredColumnType::Integer;
    }
    if trimmed.parse::<f64>().is_ok() && !trimmed.eq_ignore_ascii_case("nan") && !trimmed.eq_ignore_ascii_case("inf") {
        return InferredColumnType::Float;
    }
    if ((trimmed.starts_with('{') && trimmed.ends_with('}'))
        || (trimmed.starts_with('[') && trimmed.ends_with(']')))
        && serde_json::from_str::<serde_json::Value>(trimmed).is_ok()
    {
        return InferredColumnType::Json;
    }
    if looks_temporal(trimmed) {
        return InferredColumnType::Temporal;
    }
    InferredColumnType::Text
}

fn looks_temporal(s: &str) -> bool {
    if s.len() < 10 {
        return false;
    }
    let b = s.as_bytes();
    b[0..4].iter().all(u8::is_ascii_digit)
        && b[4] == b'-'
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[7] == b'-'
        && b[8..10].iter().all(u8::is_ascii_digit)
        && (s.len() == 10 || b[10] == b'T' || b[10] == b' ')
}

fn infer_cell_type(cell: &CellValue) -> Option<InferredColumnType> {
    match cell {
        CellValue::Null => None,
        CellValue::Bool(_) => Some(InferredColumnType::Boolean),
        CellValue::Int64(_) => Some(InferredColumnType::Integer),
        CellValue::Float64(_) | CellValue::Decimal(_) => Some(InferredColumnType::Float),
        CellValue::Temporal(_) => Some(InferredColumnType::Temporal),
        CellValue::Json(_) => Some(InferredColumnType::Json),
        CellValue::String(s) => {
            if s.trim().is_empty() {
                None
            } else {
                Some(infer_single_scalar_type(s))
            }
        }
        CellValue::Uuid(_) | CellValue::ObjectId(_) | CellValue::Bytes { .. } => {
            Some(InferredColumnType::Text)
        }
        CellValue::Array(_) => Some(InferredColumnType::Json),
    }
}

fn widen_inferred_type(a: InferredColumnType, b: InferredColumnType) -> InferredColumnType {
    if a == b {
        return a;
    }
    match (a, b) {
        (InferredColumnType::Integer, InferredColumnType::Float)
        | (InferredColumnType::Float, InferredColumnType::Integer) => InferredColumnType::Float,
        _ => InferredColumnType::Text,
    }
}

pub fn infer_column_types(columns: &[String], rows: &[Vec<CellValue>]) -> Vec<ImportSourceColumn> {
    columns
        .iter()
        .enumerate()
        .map(|(idx, name)| {
            let mut inferred: Option<InferredColumnType> = None;
            let mut samples: Vec<String> = Vec::new();
            for row in rows {
                let Some(cell) = row.get(idx) else {
                    continue;
                };
                if let Some(t) = infer_cell_type(cell) {
                    inferred = Some(match inferred {
                        None => t,
                        Some(prev) => widen_inferred_type(prev, t),
                    });
                }
                if samples.len() < 3 {
                    let preview = cell_preview_string(cell);
                    if !preview.is_empty() && !samples.contains(&preview) {
                        samples.push(preview);
                    }
                }
            }
            ImportSourceColumn {
                index: idx,
                name: name.clone(),
                inferred_type: inferred.unwrap_or(InferredColumnType::Text),
                sample_values: samples,
            }
        })
        .collect()
}

fn cell_preview_string(cell: &CellValue) -> String {
    match cell {
        CellValue::Null => String::new(),
        CellValue::Bool(b) => b.to_string(),
        CellValue::Int64(s)
        | CellValue::Decimal(s)
        | CellValue::String(s)
        | CellValue::Temporal(s)
        | CellValue::Uuid(s)
        | CellValue::Json(s)
        | CellValue::ObjectId(s) => s.clone(),
        CellValue::Float64(f) => f.to_string(),
        CellValue::Bytes { preview, .. } => preview.clone(),
        CellValue::Array(items) => format!("[{} items]", items.len()),
    }
}

#[allow(dead_code)]
pub fn auto_map_columns(
    source_cols: &[ImportSourceColumn],
    target_cols: &[String],
) -> Vec<ImportColumnMapping> {
    source_cols
        .iter()
        .map(|src| {
            let norm_src = src.name.trim().to_ascii_lowercase();
            let matched = target_cols
                .iter()
                .find(|t| t.trim().to_ascii_lowercase() == norm_src)
                .cloned()
                .unwrap_or_else(|| src.name.clone());
            ImportColumnMapping {
                source_index: src.index,
                source_name: src.name.clone(),
                target_column: matched,
                enabled: true,
            }
        })
        .collect()
}

pub fn encode_pg_copy_csv_row(values: &[CellValue]) -> String {
    let mut out = String::new();
    for (idx, cell) in values.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        match cell {
            CellValue::Null => {
                // Unquoted empty field represents SQL NULL in Postgres COPY ... FORMAT csv
            }
            CellValue::Bool(b) => {
                out.push_str(if *b { "true" } else { "false" });
            }
            CellValue::Int64(s) | CellValue::Decimal(s) => {
                out.push_str(s);
            }
            CellValue::Float64(f) => {
                out.push_str(&f.to_string());
            }
            CellValue::String(s)
            | CellValue::Temporal(s)
            | CellValue::Uuid(s)
            | CellValue::Json(s)
            | CellValue::ObjectId(s) => {
                // Always quote empty strings so Postgres COPY csv treats "" as empty text rather than NULL
                if s.is_empty()
                    || s.contains(',')
                    || s.contains('"')
                    || s.contains('\n')
                    || s.contains('\r')
                {
                    out.push('"');
                    for ch in s.chars() {
                        if ch == '"' {
                            out.push_str("\"\"");
                        } else {
                            out.push(ch);
                        }
                    }
                    out.push('"');
                } else {
                    out.push_str(s);
                }
            }
            CellValue::Bytes { preview, .. } => {
                out.push('"');
                out.push_str(&preview.replace('"', "\"\""));
                out.push('"');
            }
            CellValue::Array(items) => {
                let s = serde_json::to_string(items).unwrap_or_else(|_| "[]".to_string());
                out.push('"');
                out.push_str(&s.replace('"', "\"\""));
                out.push('"');
            }
        }
    }
    out.push('\n');
    out
}

#[derive(Debug, Clone)]
pub struct ResolvedMapping {
    pub source_index: usize,
    pub source_name: String,
    pub target_column: String,
}

#[derive(Debug, Clone)]
pub struct MappedImportRow {
    pub line_number: u64,
    pub values: Vec<CellValue>,
    pub raw_json: Vec<Option<JsonValue>>,
    pub bytes_read: u64,
}

pub enum ImportStreamItem {
    Row(MappedImportRow),
    ParseError {
        line_number: u64,
        message: String,
        bytes_read: u64,
    },
}

enum SourceRecordReader {
    Csv {
        reader: CsvStreamReader<BufReader<File>>,
        has_header: bool,
        header_consumed: bool,
    },
    Ndjson(NdjsonStreamReader<BufReader<File>>),
    JsonArray(JsonArrayStreamReader<BufReader<File>>),
}

pub struct ImportRecordStream {
    reader: SourceRecordReader,
    mappings: Vec<ResolvedMapping>,
    pub total_bytes: u64,
    bytes_read: u64,
}

impl ImportRecordStream {
    pub fn resolve_mappings(request: &ImportRequest) -> RiftResult<Vec<ResolvedMapping>> {
        let mut out = Vec::new();
        for m in &request.mappings {
            if !m.enabled {
                continue;
            }
            let target = m.target_column.trim();
            if target.is_empty() {
                continue;
            }
            out.push(ResolvedMapping {
                source_index: m.source_index,
                source_name: m.source_name.trim().to_string(),
                target_column: target.to_string(),
            });
        }
        if out.is_empty() {
            return Err(RiftError::Validation(
                "Select and map at least one column to import.".to_string(),
            ));
        }
        Ok(out)
    }

    pub fn open(request: &ImportRequest) -> RiftResult<Self> {
        let path_str = request.file_path.trim();
        if path_str.is_empty() {
            return Err(RiftError::Validation(
                "Import file path cannot be empty.".to_string(),
            ));
        }
        let path = Path::new(path_str);
        let meta = fs::metadata(path).map_err(|e| {
            RiftError::Storage(format!(
                "Failed accessing import file '{}': {e}",
                path.display()
            ))
        })?;
        let file = File::open(path).map_err(|e| {
            RiftError::Storage(format!(
                "Failed opening import file '{}': {e}",
                path.display()
            ))
        })?;
        let buf = BufReader::new(file);
        let mappings = Self::resolve_mappings(request)?;

        let reader = match request.format {
            ImportFormat::Csv => SourceRecordReader::Csv {
                reader: CsvStreamReader::new(buf, decode_csv_delimiter(request.csv_delimiter.as_deref())),
                has_header: request.csv_has_header.unwrap_or(true),
                header_consumed: false,
            },
            ImportFormat::Ndjson => SourceRecordReader::Ndjson(NdjsonStreamReader::new(buf)),
            ImportFormat::Json => SourceRecordReader::JsonArray(JsonArrayStreamReader::new(buf)),
            ImportFormat::Sql => {
                return Err(RiftError::Validation(
                    "SQL dump files use SqlStatementStreamReader instead of row mappings."
                        .to_string(),
                ));
            }
        };

        Ok(Self {
            reader,
            mappings,
            total_bytes: meta.len(),
            bytes_read: 0,
        })
    }

    pub fn target_columns(&self) -> Vec<&str> {
        self.mappings
            .iter()
            .map(|m| m.target_column.as_str())
            .collect()
    }

    pub fn next_item(&mut self) -> Option<ImportStreamItem> {
        match &mut self.reader {
            SourceRecordReader::Csv {
                reader,
                has_header,
                header_consumed,
            } => {
                if *has_header && !*header_consumed {
                    *header_consumed = true;
                    match reader.next_record() {
                        Some(Ok(rec)) => {
                            self.bytes_read = rec.bytes_read;
                        }
                        Some(Err(e)) => {
                            return Some(ImportStreamItem::ParseError {
                                line_number: e.line_number,
                                message: format!("CSV header error: {}", e.message),
                                bytes_read: self.bytes_read,
                            });
                        }
                        None => return None,
                    }
                }

                let rec = match reader.next_record()? {
                    Ok(r) => r,
                    Err(e) => {
                        return Some(ImportStreamItem::ParseError {
                            line_number: e.line_number,
                            message: e.message,
                            bytes_read: self.bytes_read,
                        });
                    }
                };
                self.bytes_read = rec.bytes_read;
                let values: Vec<CellValue> = self
                    .mappings
                    .iter()
                    .map(|m| {
                        rec.fields
                            .get(m.source_index)
                            .map(csv_field_to_cell)
                            .unwrap_or(CellValue::Null)
                    })
                    .collect();
                let raw_json = vec![None; values.len()];
                Some(ImportStreamItem::Row(MappedImportRow {
                    line_number: rec.line_number,
                    values,
                    raw_json,
                    bytes_read: rec.bytes_read,
                }))
            }
            SourceRecordReader::Ndjson(reader) => {
                let rec = match reader.next_record()? {
                    Ok(r) => r,
                    Err(e) => {
                        return Some(ImportStreamItem::ParseError {
                            line_number: e.line_number,
                            message: e.message,
                            bytes_read: self.bytes_read,
                        });
                    }
                };
                self.bytes_read = rec.bytes_read;
                Some(Self::map_json_record(&self.mappings, rec))
            }
            SourceRecordReader::JsonArray(reader) => {
                let rec = match reader.next_record()? {
                    Ok(r) => r,
                    Err(e) => {
                        return Some(ImportStreamItem::ParseError {
                            line_number: e.line_number,
                            message: e.message,
                            bytes_read: self.bytes_read,
                        });
                    }
                };
                self.bytes_read = rec.bytes_read;
                Some(Self::map_json_record(&self.mappings, rec))
            }
        }
    }

    fn map_json_record(
        mappings: &[ResolvedMapping],
        rec: json::JsonObjectRecord,
    ) -> ImportStreamItem {
        let mut values = Vec::with_capacity(mappings.len());
        let mut raw_json = Vec::with_capacity(mappings.len());
        for m in mappings {
            if let Some(v) = rec.object.get(&m.source_name) {
                values.push(json_value_to_cell(v));
                raw_json.push(Some(v.clone()));
            } else {
                values.push(CellValue::Null);
                raw_json.push(None);
            }
        }
        ImportStreamItem::Row(MappedImportRow {
            line_number: rec.line_number,
            values,
            raw_json,
            bytes_read: rec.bytes_read,
        })
    }
}

/// Returns `(file_size_bytes, is_gzip, buffered_reader)` transparently decompressing gzip inputs.
pub fn open_buffered_maybe_gzip(file_path: &str) -> RiftResult<(u64, bool, Box<dyn BufRead + Send>)> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return Err(RiftError::Validation(
            "File path cannot be empty.".to_string(),
        ));
    }
    let path = Path::new(trimmed);
    let meta = fs::metadata(path).map_err(|e| {
        RiftError::Storage(format!(
            "Failed accessing file '{}': {e}",
            path.display()
        ))
    })?;
    let mut probe = File::open(path).map_err(|e| {
        RiftError::Storage(format!(
            "Failed opening file '{}': {e}",
            path.display()
        ))
    })?;
    let mut magic = [0u8; 2];
    let n = probe.read(&mut magic).unwrap_or(0);
    drop(probe);

    let file = File::open(path).map_err(|e| {
        RiftError::Storage(format!(
            "Failed opening file '{}': {e}",
            path.display()
        ))
    })?;

    if n == 2 && magic == [0x1f, 0x8b] {
        Ok((meta.len(), true, Box::new(BufReader::new(GzDecoder::new(file)))))
    } else {
        Ok((meta.len(), false, Box::new(BufReader::new(file))))
    }
}

pub fn open_sql_stream(
    file_path: &str,
) -> RiftResult<(u64, SqlStatementStreamReader<Box<dyn BufRead + Send>>)> {
    let (size, _is_gzip, reader) = open_buffered_maybe_gzip(file_path)?;
    Ok((size, SqlStatementStreamReader::new(reader)))
}

pub fn preview_file(req: &ImportPreviewRequest) -> RiftResult<ImportPreviewResponse> {
    let trimmed_path = req.file_path.trim();
    if trimmed_path.is_empty() {
        return Err(RiftError::Validation(
            "Select an import file first.".to_string(),
        ));
    }
    let path = Path::new(trimmed_path);
    let meta = fs::metadata(path).map_err(|e| {
        RiftError::Storage(format!(
            "Failed accessing import file '{}': {e}",
            path.display()
        ))
    })?;
    let format = req
        .format
        .or_else(|| ImportFormat::from_extension(path))
        .unwrap_or(ImportFormat::Csv);
    let limit = req.max_preview_rows.unwrap_or(MAX_PREVIEW_ROWS).clamp(1, 200);
    let file = File::open(path).map_err(|e| {
        RiftError::Storage(format!(
            "Failed opening import file '{}': {e}",
            path.display()
        ))
    })?;
    let reader = BufReader::new(file);
    let mut warnings = Vec::new();

    match format {
        ImportFormat::Csv => {
            let delimiter = decode_csv_delimiter(req.csv_delimiter.as_deref());
            let has_header = req.csv_has_header.unwrap_or(true);
            let mut csv_reader = CsvStreamReader::new(reader, delimiter);
            let mut col_names: Vec<String> = Vec::new();
            let mut rows: Vec<Vec<CellValue>> = Vec::new();

            if has_header {
                if let Some(res) = csv_reader.next_record() {
                    match res {
                        Ok(rec) => {
                            col_names = rec
                                .fields
                                .into_iter()
                                .enumerate()
                                .map(|(i, f)| {
                                    let t = f.value.trim();
                                    if t.is_empty() {
                                        format!("column_{}", i + 1)
                                    } else {
                                        t.to_string()
                                    }
                                })
                                .collect();
                        }
                        Err(e) => {
                            warnings.push(format!("Line {}: {}", e.line_number, e.message));
                        }
                    }
                }
            }

            while rows.len() < limit {
                let Some(res) = csv_reader.next_record() else {
                    break;
                };
                match res {
                    Ok(rec) => {
                        if col_names.is_empty() {
                            col_names = (0..rec.fields.len())
                                .map(|i| format!("column_{}", i + 1))
                                .collect();
                        }
                        let mut cells: Vec<CellValue> =
                            rec.fields.iter().map(csv_field_to_cell).collect();
                        cells.resize(col_names.len(), CellValue::Null);
                        rows.push(cells);
                    }
                    Err(e) => {
                        warnings.push(format!("Line {}: {}", e.line_number, e.message));
                    }
                }
            }

            let columns = infer_column_types(&col_names, &rows);
            Ok(ImportPreviewResponse {
                file_path: trimmed_path.to_string(),
                file_size_bytes: meta.len(),
                detected_format: format,
                columns,
                preview_rows: rows,
                preview_sql_statements: Vec::new(),
                warnings,
            })
        }
        ImportFormat::Json | ImportFormat::Ndjson => {
            let mut records = Vec::new();
            if format == ImportFormat::Ndjson {
                let mut r = NdjsonStreamReader::new(reader);
                while records.len() < limit {
                    let Some(res) = r.next_record() else {
                        break;
                    };
                    match res {
                        Ok(rec) => records.push(rec),
                        Err(e) => warnings.push(format!("Line {}: {}", e.line_number, e.message)),
                    }
                }
            } else {
                let mut r = JsonArrayStreamReader::new(reader);
                while records.len() < limit {
                    let Some(res) = r.next_record() else {
                        break;
                    };
                    match res {
                        Ok(rec) => records.push(rec),
                        Err(e) => warnings.push(format!("Line {}: {}", e.line_number, e.message)),
                    }
                }
            }

            let mut key_set: BTreeSet<String> = BTreeSet::new();
            for rec in &records {
                for key in rec.object.keys() {
                    key_set.insert(key.clone());
                }
            }
            let col_names: Vec<String> = key_set.into_iter().collect();
            let rows: Vec<Vec<CellValue>> = records
                .iter()
                .map(|rec| {
                    col_names
                        .iter()
                        .map(|k| match rec.object.get(k) {
                            Some(v) => json_value_to_cell(v),
                            None => CellValue::Null,
                        })
                        .collect()
                })
                .collect();
            let columns = infer_column_types(&col_names, &rows);
            Ok(ImportPreviewResponse {
                file_path: trimmed_path.to_string(),
                file_size_bytes: meta.len(),
                detected_format: format,
                columns,
                preview_rows: rows,
                preview_sql_statements: Vec::new(),
                warnings,
            })
        }
        ImportFormat::Sql => {
            let mut sql_reader = SqlStatementStreamReader::new(reader);
            let mut stmts = Vec::new();
            while stmts.len() < limit {
                let Some(stmt) = sql_reader.next_statement()? else {
                    break;
                };
                stmts.push(SqlPreviewStatement {
                    line_number: stmt.line_number,
                    sql: stmt.sql,
                });
            }
            Ok(ImportPreviewResponse {
                file_path: trimmed_path.to_string(),
                file_size_bytes: meta.len(),
                detected_format: format,
                columns: Vec::new(),
                preview_rows: Vec::new(),
                preview_sql_statements: stmts,
                warnings,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_pg_copy_csv_preserving_nulls_empty_strings_and_newlines() {
        let encoded = encode_pg_copy_csv_row(&[
            CellValue::Int64("42".to_string()),
            CellValue::Null,
            CellValue::String(String::new()),
            CellValue::String("a,\"b\"\nc".to_string()),
            CellValue::Bool(true),
        ]);
        assert_eq!(encoded, "42,,\"\",\"a,\"\"b\"\"\nc\",true\n");
    }

    #[test]
    fn previews_csv_and_auto_maps_columns_capped_at_50() {
        let path = std::env::temp_dir().join(format!("riftdb-imp-{}.csv", uuid::Uuid::new_v4()));
        let mut content = String::from("ID,Email,Active\n");
        for i in 1..=80 {
            content.push_str(&format!("{i},user{i}@example.com,{}\n", i % 2 == 0));
        }
        fs::write(&path, &content).unwrap();

        let resp = preview_file(&ImportPreviewRequest {
            file_path: path.to_string_lossy().to_string(),
            format: None,
            csv_delimiter: None,
            csv_has_header: Some(true),
            max_preview_rows: None,
        })
        .unwrap();

        assert_eq!(resp.detected_format, ImportFormat::Csv);
        assert_eq!(resp.preview_rows.len(), MAX_PREVIEW_ROWS);
        assert_eq!(resp.columns[0].inferred_type, InferredColumnType::Integer);
        assert_eq!(resp.columns[1].inferred_type, InferredColumnType::Text);
        assert_eq!(resp.columns[2].inferred_type, InferredColumnType::Boolean);

        let mappings = auto_map_columns(
            &resp.columns,
            &["id".to_string(), "email".to_string(), "active".to_string()],
        );
        assert_eq!(mappings[0].target_column, "id");
        assert_eq!(mappings[1].target_column, "email");
        assert_eq!(mappings[2].target_column, "active");

        let _ = fs::remove_file(&path);
    }
}
