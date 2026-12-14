use std::io::{self, Write};

use crate::models::{CellValue, ColumnMeta};

use super::Int64JsonMode;

pub fn is_valid_json_number(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    if bytes.is_empty() {
        return false;
    }
    let mut i = 0;
    if bytes[i] == b'-' {
        i += 1;
        if i >= bytes.len() {
            return false;
        }
    }

    if bytes[i] == b'0' {
        i += 1;
    } else if bytes[i].is_ascii_digit() {
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
    } else {
        return false;
    }

    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        if i >= bytes.len() || !bytes[i].is_ascii_digit() {
            return false;
        }
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
    }

    if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        i += 1;
        if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
            i += 1;
        }
        if i >= bytes.len() || !bytes[i].is_ascii_digit() {
            return false;
        }
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
    }

    i == bytes.len()
}

pub fn write_cell_as_json_value<W: Write>(
    writer: &mut W,
    cell: &CellValue,
    int64_mode: Int64JsonMode,
) -> io::Result<()> {
    match cell {
        CellValue::Null => {
            writer.write_all(b"null")?;
            Ok(())
        }
        CellValue::Bool(b) => {
            writer.write_all(if *b { b"true" } else { b"false" })?;
            Ok(())
        }
        CellValue::Int64(s) | CellValue::Decimal(s) => match int64_mode {
            Int64JsonMode::RawNumber if is_valid_json_number(s) => {
                writer.write_all(s.as_bytes())?;
                Ok(())
            }
            _ => serde_json::to_writer(&mut *writer, s).map_err(io::Error::other),
        },
        CellValue::Float64(n) => {
            if n.is_finite() {
                write!(writer, "{n}")?;
            } else {
                writer.write_all(b"null")?;
            }
            Ok(())
        }
        CellValue::String(s)
        | CellValue::Temporal(s)
        | CellValue::Uuid(s)
        | CellValue::ObjectId(s) => serde_json::to_writer(&mut *writer, s).map_err(io::Error::other),
        CellValue::Bytes { preview, .. } => {
            serde_json::to_writer(&mut *writer, preview).map_err(io::Error::other)
        }
        CellValue::Json(raw) => {
            let trimmed = raw.trim();
            if !trimmed.is_empty() && serde_json::from_str::<serde_json::Value>(trimmed).is_ok() {
                writer.write_all(trimmed.as_bytes())
            } else {
                serde_json::to_writer(&mut *writer, raw).map_err(io::Error::other)
            }
        }
        CellValue::Array(items) => {
            writer.write_all(b"[")?;
            for (idx, item) in items.iter().enumerate() {
                if idx > 0 {
                    writer.write_all(b",")?;
                }
                write_cell_as_json_value(writer, item, int64_mode)?;
            }
            writer.write_all(b"]")
        }
    }
}

pub fn write_json_object_row<W: Write>(
    writer: &mut W,
    columns: &[ColumnMeta],
    row: &[CellValue],
    int64_mode: Int64JsonMode,
    pretty: bool,
) -> io::Result<()> {
    let field_count = columns.len().max(row.len());
    if pretty {
        writer.write_all(b"  {\n")?;
        for idx in 0..field_count {
            if idx > 0 {
                writer.write_all(b",\n")?;
            }
            let col_name = columns
                .get(idx)
                .map(|c| c.name.as_str())
                .unwrap_or("column");
            writer.write_all(b"    ")?;
            serde_json::to_writer(&mut *writer, col_name).map_err(io::Error::other)?;
            writer.write_all(b": ")?;
            let cell = row.get(idx).unwrap_or(&CellValue::Null);
            write_cell_as_json_value(writer, cell, int64_mode)?;
        }
        if field_count > 0 {
            writer.write_all(b"\n  }")?;
        } else {
            writer.write_all(b"  }")?;
        }
    } else {
        writer.write_all(b"{")?;
        for idx in 0..field_count {
            if idx > 0 {
                writer.write_all(b",")?;
            }
            let col_name = columns
                .get(idx)
                .map(|c| c.name.as_str())
                .unwrap_or("column");
            serde_json::to_writer(&mut *writer, col_name).map_err(io::Error::other)?;
            writer.write_all(b":")?;
            let cell = row.get(idx).unwrap_or(&CellValue::Null);
            write_cell_as_json_value(writer, cell, int64_mode)?;
        }
        writer.write_all(b"}")?;
    }
    Ok(())
}
