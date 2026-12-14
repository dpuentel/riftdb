use std::io::{self, Write};

use crate::error::{RiftError, RiftResult};
use crate::models::{CellValue, ColumnMeta};

use super::json::write_cell_as_json_value;

pub fn parse_csv_delimiter(raw: &str) -> RiftResult<u8> {
    let normalized = if raw == "\\t" { "\t" } else { raw };
    match normalized {
        "," => Ok(b','),
        ";" => Ok(b';'),
        "\t" => Ok(b'\t'),
        "|" => Ok(b'|'),
        _ => Err(RiftError::Validation(format!(
            "Unsupported CSV delimiter '{raw}'. Allowed values are ',', ';', '\\t', or '|'."
        ))),
    }
}

pub fn write_csv_header<W: Write>(
    writer: &mut W,
    columns: &[ColumnMeta],
    delimiter: u8,
) -> io::Result<()> {
    let delim = [delimiter];
    for (idx, col) in columns.iter().enumerate() {
        if idx > 0 {
            writer.write_all(&delim)?;
        }
        write_csv_field(writer, &col.name, delimiter)?;
    }
    writer.write_all(b"\n")
}

pub fn write_csv_row<W: Write>(
    writer: &mut W,
    row: &[CellValue],
    column_count: usize,
    delimiter: u8,
) -> io::Result<()> {
    let count = column_count.max(row.len());
    let delim = [delimiter];
    for idx in 0..count {
        if idx > 0 {
            writer.write_all(&delim)?;
        }
        if let Some(cell) = row.get(idx) {
            write_csv_cell(writer, cell, delimiter)?;
        }
    }
    writer.write_all(b"\n")
}

fn write_csv_cell<W: Write>(writer: &mut W, cell: &CellValue, delimiter: u8) -> io::Result<()> {
    match cell {
        CellValue::Null => Ok(()),
        CellValue::Bool(b) => writer.write_all(if *b { b"true" } else { b"false" }),
        CellValue::Int64(s) | CellValue::Decimal(s) | CellValue::Uuid(s) | CellValue::ObjectId(s) => {
            write_csv_field(writer, s, delimiter)
        }
        CellValue::Float64(n) => {
            if n.is_finite() {
                write!(writer, "{n}")?;
            }
            Ok(())
        }
        CellValue::String(s) | CellValue::Temporal(s) | CellValue::Json(s) => {
            write_csv_field(writer, s, delimiter)
        }
        CellValue::Bytes { preview, .. } => write_csv_field(writer, preview, delimiter),
        CellValue::Array(_) => {
            let mut buf = Vec::with_capacity(64);
            write_cell_as_json_value(&mut buf, cell, super::Int64JsonMode::String)?;
            let text = String::from_utf8(buf).unwrap_or_else(|_| "[]".to_string());
            write_csv_field(writer, &text, delimiter)
        }
    }
}

fn write_csv_field<W: Write>(writer: &mut W, field: &str, delimiter: u8) -> io::Result<()> {
    let delim_char = delimiter as char;
    let needs_quotes = field
        .chars()
        .any(|c| c == delim_char || c == '"' || c == '\n' || c == '\r');

    if !needs_quotes {
        writer.write_all(field.as_bytes())?;
        return Ok(());
    }

    writer.write_all(b"\"")?;
    for (idx, chunk) in field.split('"').enumerate() {
        if idx > 0 {
            writer.write_all(b"\"\"")?;
        }
        writer.write_all(chunk.as_bytes())?;
    }
    writer.write_all(b"\"")?;
    Ok(())
}
