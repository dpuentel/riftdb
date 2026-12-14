use std::io::{self, Write};

use crate::models::{CellValue, ColumnMeta, EngineKind};

use super::json::{is_valid_json_number, write_cell_as_json_value};

pub fn quote_sql_identifier(ident: &str, engine: EngineKind) -> String {
    match engine {
        EngineKind::Mysql | EngineKind::Mariadb => {
            format!("`{}`", ident.replace('`', "``"))
        }
        _ => format!("\"{}\"", ident.replace('"', "\"\"")),
    }
}

pub fn quote_sql_table_name(table_name: &str, engine: EngineKind) -> String {
    let trimmed = table_name.trim();
    if trimmed.is_empty() {
        return quote_sql_identifier("exported_rows", engine);
    }
    let parts: Vec<&str> = trimmed.split('.').filter(|s| !s.is_empty()).collect();
    if parts.is_empty() {
        return quote_sql_identifier("exported_rows", engine);
    }
    parts
        .into_iter()
        .map(|part| quote_sql_identifier(part, engine))
        .collect::<Vec<_>>()
        .join(".")
}

pub fn format_sql_literal(cell: &CellValue, engine: EngineKind) -> String {
    match cell {
        CellValue::Null => "NULL".to_string(),
        CellValue::Bool(true) => "TRUE".to_string(),
        CellValue::Bool(false) => "FALSE".to_string(),
        CellValue::Int64(s) | CellValue::Decimal(s) => {
            if is_valid_json_number(s) {
                s.clone()
            } else {
                quote_sql_string(s, engine)
            }
        }
        CellValue::Float64(n) => {
            if n.is_finite() {
                n.to_string()
            } else {
                "NULL".to_string()
            }
        }
        CellValue::String(s)
        | CellValue::Temporal(s)
        | CellValue::Uuid(s)
        | CellValue::Json(s)
        | CellValue::ObjectId(s) => quote_sql_string(s, engine),
        CellValue::Bytes { preview, .. } => {
            if let Some(hex) = parse_exact_hex_preview(preview) {
                match engine {
                    EngineKind::Mysql | EngineKind::Mariadb => format!("X'{hex}'"),
                    _ => format!("E'\\\\x{hex}'"),
                }
            } else {
                quote_sql_string(preview, engine)
            }
        }
        CellValue::Array(_) => {
            let mut buf = Vec::with_capacity(64);
            let _ = write_cell_as_json_value(&mut buf, cell, super::Int64JsonMode::String);
            let json_str = String::from_utf8(buf).unwrap_or_else(|_| "[]".to_string());
            quote_sql_string(&json_str, engine)
        }
    }
}

fn parse_exact_hex_preview(preview: &str) -> Option<&str> {
    let hex = preview.strip_prefix("0x")?;
    if hex.is_empty() || hex.ends_with("...") || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(hex)
}

fn quote_sql_string(raw: &str, engine: EngineKind) -> String {
    let mut out = String::with_capacity(raw.len() + 2);
    out.push('\'');
    let escape_backslash = matches!(engine, EngineKind::Mysql | EngineKind::Mariadb);
    for ch in raw.chars() {
        match ch {
            '\'' => out.push_str("''"),
            '\\' if escape_backslash => out.push_str("\\\\"),
            '\0' if escape_backslash => out.push_str("\\0"),
            _ => out.push(ch),
        }
    }
    out.push('\'');
    out
}

pub fn write_sql_insert_batch<W: Write>(
    writer: &mut W,
    table_name: &str,
    columns: &[ColumnMeta],
    rows: &[Vec<CellValue>],
    engine: EngineKind,
) -> io::Result<()> {
    if rows.is_empty() {
        return Ok(());
    }

    let quoted_table = quote_sql_table_name(table_name, engine);
    let quoted_cols = columns
        .iter()
        .map(|col| quote_sql_identifier(&col.name, engine))
        .collect::<Vec<_>>()
        .join(", ");

    if quoted_cols.is_empty() {
        writeln!(writer, "INSERT INTO {quoted_table} VALUES")?;
    } else {
        writeln!(writer, "INSERT INTO {quoted_table} ({quoted_cols}) VALUES")?;
    }

    let col_count = columns.len();
    for (row_idx, row) in rows.iter().enumerate() {
        let count = col_count.max(row.len());
        writer.write_all(b"  (")?;
        for col_idx in 0..count {
            if col_idx > 0 {
                writer.write_all(b", ")?;
            }
            let cell = row.get(col_idx).unwrap_or(&CellValue::Null);
            writer.write_all(format_sql_literal(cell, engine).as_bytes())?;
        }
        if row_idx + 1 < rows.len() {
            writer.write_all(b"),\n")?;
        } else {
            writer.write_all(b");\n")?;
        }
    }

    Ok(())
}
