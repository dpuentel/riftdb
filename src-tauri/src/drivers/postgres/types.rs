use std::error::Error;

use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use tokio_postgres::types::{FromSql, Kind, Type};
use tokio_postgres::Row;
use uuid::Uuid;

use crate::models::CellValue;

/// Losslessly decodes PostgreSQL binary `NUMERIC` wire format into an exact
/// base-10 string without rounding or floating-point conversion.
pub fn decode_pg_numeric_binary(raw: &[u8]) -> Result<String, String> {
    if raw.len() < 8 {
        return Err("PostgreSQL NUMERIC binary buffer shorter than 8-byte header".to_string());
    }

    let ndigits = u16::from_be_bytes([raw[0], raw[1]]) as usize;
    let weight = i16::from_be_bytes([raw[2], raw[3]]) as isize;
    let sign = u16::from_be_bytes([raw[4], raw[5]]);
    let dscale = u16::from_be_bytes([raw[6], raw[7]]) as usize;

    let expected_len = 8 + ndigits * 2;
    if raw.len() != expected_len {
        return Err(format!(
            "PostgreSQL NUMERIC length mismatch: expected {expected_len}, got {}",
            raw.len()
        ));
    }

    match sign {
        0xC000 => return Ok("NaN".to_string()),
        0xD000 => return Ok("Infinity".to_string()),
        0xF000 => return Ok("-Infinity".to_string()),
        0x0000 | 0x4000 => {}
        other => return Err(format!("Unknown PostgreSQL NUMERIC sign flag: 0x{other:04x}")),
    }

    let negative = sign == 0x4000;
    let mut digits = Vec::with_capacity(ndigits);
    for i in 0..ndigits {
        let offset = 8 + i * 2;
        let d = u16::from_be_bytes([raw[offset], raw[offset + 1]]);
        if d >= 10_000 {
            return Err(format!("Invalid PostgreSQL NUMERIC base-10000 digit: {d}"));
        }
        digits.push(d);
    }

    let mut out = String::new();
    if negative && !digits.is_empty() {
        out.push('-');
    }

    if digits.is_empty() || weight < 0 {
        out.push('0');
    } else {
        let int_groups = (weight + 1) as usize;
        for g in 0..int_groups {
            let group_val = digits.get(g).copied().unwrap_or(0);
            if g == 0 {
                out.push_str(&group_val.to_string());
            } else {
                use std::fmt::Write;
                let _ = write!(&mut out, "{group_val:04}");
            }
        }
    }

    if dscale > 0 {
        out.push('.');
        let mut frac = String::new();
        if weight < -1 {
            let leading_zero_groups = (-weight - 1) as usize;
            for _ in 0..leading_zero_groups {
                frac.push_str("0000");
                if frac.len() >= dscale {
                    break;
                }
            }
        }
        let frac_start = if weight < 0 { 0 } else { (weight + 1) as usize };
        for digit in digits.iter().skip(frac_start) {
            use std::fmt::Write;
            let _ = write!(&mut frac, "{digit:04}");
            if frac.len() >= dscale {
                break;
            }
        }
        while frac.len() < dscale {
            frac.push('0');
        }
        frac.truncate(dscale);
        out.push_str(&frac);
    }

    Ok(out)
}

#[derive(Debug, Clone)]
pub struct PgNumericString(pub String);

impl<'a> FromSql<'a> for PgNumericString {
    fn from_sql(_ty: &Type, raw: &'a [u8]) -> Result<Self, Box<dyn Error + Sync + Send>> {
        decode_pg_numeric_binary(raw)
            .map(PgNumericString)
            .map_err(|e| e.into())
    }

    fn accepts(ty: &Type) -> bool {
        matches!(*ty, Type::NUMERIC)
    }
}

pub fn pg_text_to_cell_value(pg_type: &Type, value: Option<&str>) -> CellValue {
    let Some(raw) = value else {
        return CellValue::Null;
    };

    if matches!(pg_type.kind(), Kind::Array(_)) {
        return CellValue::String(raw.to_string());
    }

    match *pg_type {
        Type::BOOL => CellValue::Bool(raw == "t" || raw.eq_ignore_ascii_case("true")),
        Type::INT2 | Type::INT4 | Type::INT8 | Type::OID => CellValue::Int64(raw.to_string()),
        Type::FLOAT4 | Type::FLOAT8 => raw
            .parse::<f64>()
            .map(CellValue::Float64)
            .unwrap_or_else(|_| CellValue::String(raw.to_string())),
        Type::NUMERIC | Type::MONEY => CellValue::Decimal(raw.to_string()),
        Type::UUID => CellValue::Uuid(raw.to_string()),
        Type::JSON | Type::JSONB => CellValue::Json(raw.to_string()),
        Type::BYTEA => parse_pg_bytea_text(raw),
        Type::DATE
        | Type::TIME
        | Type::TIMETZ
        | Type::TIMESTAMP
        | Type::TIMESTAMPTZ
        | Type::INTERVAL => CellValue::Temporal(raw.to_string()),
        _ => CellValue::String(raw.to_string()),
    }
}

fn parse_pg_bytea_text(raw: &str) -> CellValue {
    if let Some(hex) = raw.strip_prefix("\\x") {
        let byte_len = hex.len() / 2;
        let max_hex_chars = 64;
        let truncated = hex.len() > max_hex_chars;
        let preview_hex = &hex[..hex.len().min(max_hex_chars)];
        let preview = if truncated {
            format!("0x{preview_hex}...")
        } else {
            format!("0x{preview_hex}")
        };
        CellValue::Bytes { preview, byte_len }
    } else {
        CellValue::from_bytes(raw.as_bytes(), 32)
    }
}

pub fn pg_binary_row_to_cells(row: &Row) -> Vec<CellValue> {
    let mut cells = Vec::with_capacity(row.len());
    for (idx, col) in row.columns().iter().enumerate() {
        cells.push(extract_binary_cell(row, idx, col.type_()));
    }
    cells
}

fn extract_binary_cell(row: &Row, idx: usize, pg_type: &Type) -> CellValue {
    if matches!(pg_type.kind(), Kind::Array(_)) {
        return match row.try_get::<_, Option<Vec<String>>>(idx) {
            Ok(Some(items)) => CellValue::Array(items.into_iter().map(CellValue::String).collect()),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        };
    }

    match *pg_type {
        Type::BOOL => match row.try_get::<_, Option<bool>>(idx) {
            Ok(Some(v)) => CellValue::Bool(v),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        Type::INT2 => match row.try_get::<_, Option<i16>>(idx) {
            Ok(Some(v)) => CellValue::from_i64(i64::from(v)),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        Type::INT4 => match row.try_get::<_, Option<i32>>(idx) {
            Ok(Some(v)) => CellValue::from_i64(i64::from(v)),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        Type::INT8 => match row.try_get::<_, Option<i64>>(idx) {
            Ok(Some(v)) => CellValue::from_i64(v),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        Type::OID => match row.try_get::<_, Option<u32>>(idx) {
            Ok(Some(v)) => CellValue::from_u64(u64::from(v)),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        Type::FLOAT4 => match row.try_get::<_, Option<f32>>(idx) {
            Ok(Some(v)) => CellValue::Float64(f64::from(v)),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        Type::FLOAT8 => match row.try_get::<_, Option<f64>>(idx) {
            Ok(Some(v)) => CellValue::Float64(v),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        Type::NUMERIC => match row.try_get::<_, Option<PgNumericString>>(idx) {
            Ok(Some(PgNumericString(s))) => CellValue::Decimal(s),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        Type::UUID => match row.try_get::<_, Option<Uuid>>(idx) {
            Ok(Some(u)) => CellValue::Uuid(u.to_string()),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        Type::JSON | Type::JSONB => match row.try_get::<_, Option<serde_json::Value>>(idx) {
            Ok(Some(v)) => CellValue::Json(v.to_string()),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        Type::BYTEA => match row.try_get::<_, Option<Vec<u8>>>(idx) {
            Ok(Some(bytes)) => CellValue::from_bytes(&bytes, 32),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        Type::TIMESTAMPTZ => match row.try_get::<_, Option<DateTime<Utc>>>(idx) {
            Ok(Some(dt)) => CellValue::Temporal(dt.to_rfc3339()),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        Type::TIMESTAMP => match row.try_get::<_, Option<NaiveDateTime>>(idx) {
            Ok(Some(dt)) => CellValue::Temporal(dt.format("%Y-%m-%d %H:%M:%S%.f").to_string()),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        Type::DATE => match row.try_get::<_, Option<NaiveDate>>(idx) {
            Ok(Some(d)) => CellValue::Temporal(d.to_string()),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        Type::TIME => match row.try_get::<_, Option<NaiveTime>>(idx) {
            Ok(Some(t)) => CellValue::Temporal(t.to_string()),
            Ok(None) => CellValue::Null,
            Err(_) => fallback_text_or_null(row, idx),
        },
        _ => fallback_text_or_null(row, idx),
    }
}

fn fallback_text_or_null(row: &Row, idx: usize) -> CellValue {
    match row.try_get::<_, Option<String>>(idx) {
        Ok(Some(s)) => CellValue::String(s),
        Ok(None) => CellValue::Null,
        Err(_) => CellValue::String("<unreadable>".to_string()),
    }
}
