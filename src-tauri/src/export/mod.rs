pub mod csv;
pub mod json;
pub mod sql;

use std::io::{self, BufWriter, Write};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};

use crate::error::{RiftError, RiftResult};
use crate::models::{CellValue, ColumnMeta, EngineKind, SortDirection};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ExportFormat {
    Csv,
    Json,
    Ndjson,
    SqlInsert,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum Int64JsonMode {
    #[default]
    String,
    RawNumber,
}

fn default_csv_delimiter() -> String {
    ",".to_string()
}

fn default_true() -> bool {
    true
}

fn default_sql_table_name() -> String {
    "exported_rows".to_string()
}

fn default_sql_engine() -> EngineKind {
    EngineKind::Postgres
}

fn default_sql_batch_size() -> usize {
    100
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExportOptions {
    pub format: ExportFormat,
    pub output_path: String,
    #[serde(default = "default_csv_delimiter")]
    pub csv_delimiter: String,
    #[serde(default = "default_true")]
    pub csv_include_header: bool,
    #[serde(default)]
    pub json_int64_mode: Int64JsonMode,
    #[serde(default)]
    pub json_pretty: bool,
    #[serde(default = "default_sql_table_name")]
    pub sql_table_name: String,
    #[serde(default = "default_sql_engine")]
    pub sql_engine: EngineKind,
    #[serde(default = "default_sql_batch_size")]
    pub sql_batch_size: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ExportSource {
    Table {
        connection_id: String,
        object_id: String,
        sort_column: Option<String>,
        sort_direction: Option<SortDirection>,
        filter: Option<String>,
    },
    Query {
        connection_id: String,
        database: Option<String>,
        query: String,
        max_rows: Option<usize>,
    },
    Rows {
        columns: Vec<ColumnMeta>,
        rows: Vec<Vec<CellValue>>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExportRequest {
    pub export_id: Option<String>,
    pub source: ExportSource,
    pub options: ExportOptions,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExportProgressEvent {
    pub export_id: String,
    pub rows_written: u64,
    pub bytes_written: u64,
    pub done: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExportSummary {
    pub export_id: String,
    pub output_path: String,
    pub rows_written: u64,
    pub bytes_written: u64,
    pub duration_ms: u64,
}

struct CountingWriter<W: Write> {
    inner: W,
    bytes: u64,
}

impl<W: Write> CountingWriter<W> {
    fn new(inner: W) -> Self {
        Self { inner, bytes: 0 }
    }
}

impl<W: Write> Write for CountingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let written = self.inner.write(buf)?;
        self.bytes += written as u64;
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

pub struct DatasetWriter<W: Write> {
    writer: BufWriter<CountingWriter<W>>,
    columns: Vec<ColumnMeta>,
    options: ExportOptions,
    csv_delimiter: u8,
    sql_batch_size: usize,
    sql_batch: Vec<Vec<CellValue>>,
    rows_written: u64,
    finished: bool,
}

impl<W: Write> DatasetWriter<W> {
    pub fn new(writer: W, columns: &[ColumnMeta], options: &ExportOptions) -> RiftResult<Self> {
        let csv_delimiter = csv::parse_csv_delimiter(&options.csv_delimiter)?;
        let sql_batch_size = options.sql_batch_size.clamp(1, 5000);
        let mut buf = BufWriter::with_capacity(64 * 1024, CountingWriter::new(writer));

        match options.format {
            ExportFormat::Csv => {
                if options.csv_include_header && !columns.is_empty() {
                    csv::write_csv_header(&mut buf, columns, csv_delimiter).map_err(map_io_err)?;
                }
            }
            ExportFormat::Json => {
                buf.write_all(b"[").map_err(map_io_err)?;
            }
            ExportFormat::Ndjson | ExportFormat::SqlInsert => {}
        }

        Ok(Self {
            writer: buf,
            columns: columns.to_vec(),
            options: options.clone(),
            csv_delimiter,
            sql_batch_size,
            sql_batch: Vec::new(),
            rows_written: 0,
            finished: false,
        })
    }

    pub fn write_row(&mut self, row: &[CellValue]) -> RiftResult<()> {
        if self.finished {
            return Err(RiftError::Internal(
                "Attempted to write row after DatasetWriter finished.".to_string(),
            ));
        }

        match self.options.format {
            ExportFormat::Csv => {
                csv::write_csv_row(&mut self.writer, row, self.columns.len(), self.csv_delimiter)
                    .map_err(map_io_err)?;
            }
            ExportFormat::Json => {
                if self.rows_written > 0 {
                    self.writer.write_all(b",").map_err(map_io_err)?;
                }
                if self.options.json_pretty {
                    self.writer.write_all(b"\n").map_err(map_io_err)?;
                }
                json::write_json_object_row(
                    &mut self.writer,
                    &self.columns,
                    row,
                    self.options.json_int64_mode,
                    self.options.json_pretty,
                )
                .map_err(map_io_err)?;
            }
            ExportFormat::Ndjson => {
                json::write_json_object_row(
                    &mut self.writer,
                    &self.columns,
                    row,
                    self.options.json_int64_mode,
                    false,
                )
                .map_err(map_io_err)?;
                self.writer.write_all(b"\n").map_err(map_io_err)?;
            }
            ExportFormat::SqlInsert => {
                self.sql_batch.push(row.to_vec());
                if self.sql_batch.len() >= self.sql_batch_size {
                    self.flush_sql_batch()?;
                }
            }
        }

        self.rows_written += 1;
        Ok(())
    }

    fn flush_sql_batch(&mut self) -> RiftResult<()> {
        if self.sql_batch.is_empty() {
            return Ok(());
        }
        sql::write_sql_insert_batch(
            &mut self.writer,
            &self.options.sql_table_name,
            &self.columns,
            &self.sql_batch,
            self.options.sql_engine,
        )
        .map_err(map_io_err)?;
        self.sql_batch.clear();
        Ok(())
    }

    pub fn rows_written(&self) -> u64 {
        self.rows_written
    }

    pub fn bytes_written(&self) -> u64 {
        self.writer.get_ref().bytes + self.writer.buffer().len() as u64
    }

    pub fn finish(mut self) -> RiftResult<(u64, u64)> {
        if !self.finished {
            match self.options.format {
                ExportFormat::Json => {
                    if self.options.json_pretty && self.rows_written > 0 {
                        self.writer.write_all(b"\n]\n").map_err(map_io_err)?;
                    } else {
                        self.writer.write_all(b"]\n").map_err(map_io_err)?;
                    }
                }
                ExportFormat::SqlInsert => {
                    self.flush_sql_batch()?;
                }
                ExportFormat::Csv | ExportFormat::Ndjson => {}
            }
            self.writer.flush().map_err(map_io_err)?;
            self.finished = true;
        }

        Ok((self.rows_written, self.writer.get_ref().bytes))
    }
}

pub fn stream_row_iter<W, I, R, F>(
    writer: W,
    columns: &[ColumnMeta],
    options: &ExportOptions,
    rows_iter: I,
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> RiftResult<(u64, u64)>
where
    W: Write,
    R: AsRef<[CellValue]>,
    I: IntoIterator<Item = R>,
    F: FnMut(u64, u64),
{
    let mut ds_writer = DatasetWriter::new(writer, columns, options)?;
    for (idx, row) in rows_iter.into_iter().enumerate() {
        if idx % 256 == 0 && cancel_flag.load(Ordering::Relaxed) {
            return Err(RiftError::QueryCancelled(
                "Export cancelled by user.".to_string(),
            ));
        }
        ds_writer.write_row(row.as_ref())?;
        let count = ds_writer.rows_written();
        if count % 1000 == 0 {
            on_progress(count, ds_writer.bytes_written());
        }
    }

    if cancel_flag.load(Ordering::Relaxed) {
        return Err(RiftError::QueryCancelled(
            "Export cancelled by user.".to_string(),
        ));
    }

    let (rows_written, bytes_written) = ds_writer.finish()?;
    on_progress(rows_written, bytes_written);
    Ok((rows_written, bytes_written))
}

fn map_io_err(err: io::Error) -> RiftError {
    RiftError::Storage(format!("Export write failed: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_columns() -> Vec<ColumnMeta> {
        vec![
            ColumnMeta {
                name: "id".to_string(),
                data_type: "bigint".to_string(),
                nullable: false,
                is_primary_key: true,
                is_foreign_key: false,
                default_value: None,
            },
            ColumnMeta {
                name: "title".to_string(),
                data_type: "text".to_string(),
                nullable: true,
                is_primary_key: false,
                is_foreign_key: false,
                default_value: None,
            },
            ColumnMeta {
                name: "amount".to_string(),
                data_type: "numeric".to_string(),
                nullable: true,
                is_primary_key: false,
                is_foreign_key: false,
                default_value: None,
            },
            ColumnMeta {
                name: "active".to_string(),
                data_type: "boolean".to_string(),
                nullable: false,
                is_primary_key: false,
                is_foreign_key: false,
                default_value: None,
            },
            ColumnMeta {
                name: "payload".to_string(),
                data_type: "bytea".to_string(),
                nullable: true,
                is_primary_key: false,
                is_foreign_key: false,
                default_value: None,
            },
        ]
    }

    fn base_options(format: ExportFormat) -> ExportOptions {
        ExportOptions {
            format,
            output_path: "unused.out".to_string(),
            csv_delimiter: ",".to_string(),
            csv_include_header: true,
            json_int64_mode: Int64JsonMode::String,
            json_pretty: false,
            sql_table_name: "public.orders".to_string(),
            sql_engine: EngineKind::Postgres,
            sql_batch_size: 2,
        }
    }

    #[test]
    fn csv_exporter_handles_rfc4180_quoting_delimiters_and_nulls() {
        let cols = sample_columns();
        let rows = vec![vec![
            CellValue::from_i64(9_007_199_254_740_993),
            CellValue::String("hello, \"rift\"\nline2".to_string()),
            CellValue::Null,
            CellValue::Bool(true),
            CellValue::from_bytes(&[0xde, 0xad, 0xbe, 0xef], 16),
        ]];

        let mut out = Vec::new();
        let opts = base_options(ExportFormat::Csv);
        let cancel = AtomicBool::new(false);
        stream_row_iter(&mut out, &cols, &opts, rows.clone(), &cancel, |_, _| {}).expect("csv");
        let text = String::from_utf8(out).expect("utf8");
        assert_eq!(
            text,
            "id,title,amount,active,payload\n9007199254740993,\"hello, \"\"rift\"\"\nline2\",,true,0xdeadbeef\n"
        );

        let mut tsv_out = Vec::new();
        let mut tsv_opts = base_options(ExportFormat::Csv);
        tsv_opts.csv_delimiter = "\\t".to_string();
        tsv_opts.csv_include_header = false;
        stream_row_iter(&mut tsv_out, &cols, &tsv_opts, rows, &cancel, |_, _| {}).expect("tsv");
        let tsv_text = String::from_utf8(tsv_out).expect("utf8");
        assert_eq!(
            tsv_text,
            "9007199254740993\t\"hello, \"\"rift\"\"\nline2\"\t\ttrue\t0xdeadbeef\n"
        );
    }

    #[test]
    fn json_and_ndjson_preserve_64bit_and_decimal_precision() {
        let cols = sample_columns();
        let rows = vec![
            vec![
                CellValue::from_i64(9_007_199_254_740_993),
                CellValue::String("alpha".to_string()),
                CellValue::Decimal("12345678901234567890.0042".to_string()),
                CellValue::Bool(false),
                CellValue::Null,
            ],
            vec![
                CellValue::from_i64(42),
                CellValue::Json(r#"{"nested":true}"#.to_string()),
                CellValue::Decimal("10.5".to_string()),
                CellValue::Bool(true),
                CellValue::Uuid("550e8400-e29b-41d4-a716-446655440000".to_string()),
            ],
        ];
        let cancel = AtomicBool::new(false);

        // String mode preserves lossless strings in JS-safe JSON
        let mut json_str_buf = Vec::new();
        stream_row_iter(
            &mut json_str_buf,
            &cols,
            &base_options(ExportFormat::Json),
            rows.clone(),
            &cancel,
            |_, _| {},
        )
        .expect("json string mode");
        let parsed: serde_json::Value =
            serde_json::from_slice(&json_str_buf).expect("valid JSON array");
        assert_eq!(parsed[0]["id"], "9007199254740993");
        assert_eq!(parsed[0]["amount"], "12345678901234567890.0042");
        assert_eq!(parsed[1]["title"]["nested"], true);

        // RawNumber mode emits raw JSON numeric tokens
        let mut raw_opts = base_options(ExportFormat::Ndjson);
        raw_opts.json_int64_mode = Int64JsonMode::RawNumber;
        let mut ndjson_buf = Vec::new();
        stream_row_iter(&mut ndjson_buf, &cols, &raw_opts, rows, &cancel, |_, _| {})
            .expect("ndjson raw mode");
        let ndjson_text = String::from_utf8(ndjson_buf).expect("utf8");
        let lines: Vec<&str> = ndjson_text.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].contains("\"id\":9007199254740993"));
        assert!(lines[0].contains("\"amount\":12345678901234567890.0042"));
        assert!(serde_json::from_str::<serde_json::Value>(lines[1]).is_ok());
    }

    #[test]
    fn sql_insert_exporter_quotes_dialects_escapes_and_batches() {
        let cols = sample_columns();
        let rows = vec![
            vec![
                CellValue::from_i64(1),
                CellValue::String("O'Reilly \\ path".to_string()),
                CellValue::Decimal("99.95".to_string()),
                CellValue::Bool(true),
                CellValue::from_bytes(&[0xca, 0xfe], 8),
            ],
            vec![
                CellValue::from_i64(2),
                CellValue::Null,
                CellValue::Null,
                CellValue::Bool(false),
                CellValue::Null,
            ],
            vec![
                CellValue::from_i64(3),
                CellValue::String("third".to_string()),
                CellValue::Decimal("1.00".to_string()),
                CellValue::Bool(true),
                CellValue::Null,
            ],
        ];
        let cancel = AtomicBool::new(false);

        let mut pg_buf = Vec::new();
        stream_row_iter(
            &mut pg_buf,
            &cols,
            &base_options(ExportFormat::SqlInsert),
            rows.clone(),
            &cancel,
            |_, _| {},
        )
        .expect("pg sql insert");
        let pg_sql = String::from_utf8(pg_buf).expect("utf8");
        assert!(pg_sql.contains("INSERT INTO \"public\".\"orders\" (\"id\", \"title\", \"amount\", \"active\", \"payload\") VALUES"));
        assert!(pg_sql.contains("'O''Reilly \\ path'"));
        assert!(pg_sql.contains("E'\\\\xcafe'"));
        assert!(pg_sql.contains("NULL, NULL, FALSE, NULL"));
        assert_eq!(pg_sql.matches("INSERT INTO ").count(), 2);

        let mut my_opts = base_options(ExportFormat::SqlInsert);
        my_opts.sql_engine = EngineKind::Mysql;
        my_opts.sql_table_name = "app.orders".to_string();
        let mut my_buf = Vec::new();
        stream_row_iter(&mut my_buf, &cols, &my_opts, rows, &cancel, |_, _| {})
            .expect("mysql sql insert");
        let my_sql = String::from_utf8(my_buf).expect("utf8");
        assert!(my_sql.contains("INSERT INTO `app`.`orders` (`id`, `title`, `amount`, `active`, `payload`) VALUES"));
        assert!(my_sql.contains("'O''Reilly \\\\ path'"));
        assert!(my_sql.contains("X'cafe'"));
    }

    #[test]
    fn streams_100k_plus_rows_to_temp_file_and_supports_cancellation() {
        let cols = vec![
            ColumnMeta {
                name: "id".to_string(),
                data_type: "bigint".to_string(),
                nullable: false,
                is_primary_key: true,
                is_foreign_key: false,
                default_value: None,
            },
            ColumnMeta {
                name: "val".to_string(),
                data_type: "text".to_string(),
                nullable: false,
                is_primary_key: false,
                is_foreign_key: false,
                default_value: None,
            },
        ];

        let dir = std::env::temp_dir().join(format!("riftdb-export-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let out_path = dir.join("105k.ndjson");

        let mut opts = base_options(ExportFormat::Ndjson);
        opts.output_path = out_path.to_string_lossy().to_string();

        let file = std::fs::File::create(&out_path).expect("create temp file");
        let cancel = AtomicBool::new(false);
        let mut progress_ticks = 0usize;

        let row_iter = (0_i64..105_000).map(|i| {
            vec![
                CellValue::from_i64(i),
                CellValue::String(format!("row-{i}")),
            ]
        });

        let (rows_written, bytes_written) =
            stream_row_iter(file, &cols, &opts, row_iter, &cancel, |_, _| {
                progress_ticks += 1;
            })
            .expect("stream 105k rows");

        assert_eq!(rows_written, 105_000);
        assert!(bytes_written > 2_000_000);
        assert!(progress_ticks >= 105);

        // Cancellation test stops early without materializing all rows
        let cancel_flag = AtomicBool::new(false);
        let mut sink = io::sink();
        let infinite_like = (0_i64..50_000).map(|i| {
            if i == 1_000 {
                cancel_flag.store(true, Ordering::Relaxed);
            }
            vec![CellValue::from_i64(i), CellValue::String("x".to_string())]
        });
        let err = stream_row_iter(
            &mut sink,
            &cols,
            &base_options(ExportFormat::Csv),
            infinite_like,
            &cancel_flag,
            |_, _| {},
        )
        .unwrap_err();
        assert!(matches!(err, RiftError::QueryCancelled(_)));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
