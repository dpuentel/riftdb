use mysql_async::consts::{ColumnFlags, ColumnType};
use mysql_async::{Column, Row, Value};

use crate::models::{CellValue, ColumnMeta};

use super::MysqlDialect;

const BINARY_CHARSET: u16 = 63;

#[derive(Debug, Clone)]
pub struct MysqlColumnInfo {
    pub col_type: ColumnType,
    pub flags: ColumnFlags,
    pub column_length: u32,
    pub character_set: u16,
    pub is_json_alias: bool,
}

impl From<&Column> for MysqlColumnInfo {
    fn from(col: &Column) -> Self {
        Self {
            col_type: col.column_type(),
            flags: col.flags(),
            column_length: col.column_length(),
            character_set: col.character_set(),
            is_json_alias: false,
        }
    }
}

pub fn is_binary_column(info: &MysqlColumnInfo) -> bool {
    matches!(
        info.col_type,
        ColumnType::MYSQL_TYPE_GEOMETRY | ColumnType::MYSQL_TYPE_VECTOR
    ) || (info.flags.contains(ColumnFlags::BINARY_FLAG) && info.character_set == BINARY_CHARSET)
}

pub fn mysql_column_type_name(info: &MysqlColumnInfo) -> String {
    if info.is_json_alias {
        return "json".to_string();
    }

    let unsigned = info.flags.contains(ColumnFlags::UNSIGNED_FLAG);
    let unsigned_suffix = if unsigned { " unsigned" } else { "" };

    match info.col_type {
        ColumnType::MYSQL_TYPE_DECIMAL | ColumnType::MYSQL_TYPE_NEWDECIMAL => {
            "decimal".to_string()
        }
        ColumnType::MYSQL_TYPE_TINY => {
            if info.column_length == 1 {
                "tinyint(1)".to_string()
            } else {
                format!("tinyint{unsigned_suffix}")
            }
        }
        ColumnType::MYSQL_TYPE_SHORT => format!("smallint{unsigned_suffix}"),
        ColumnType::MYSQL_TYPE_INT24 => format!("mediumint{unsigned_suffix}"),
        ColumnType::MYSQL_TYPE_LONG => format!("int{unsigned_suffix}"),
        ColumnType::MYSQL_TYPE_LONGLONG => format!("bigint{unsigned_suffix}"),
        ColumnType::MYSQL_TYPE_FLOAT => format!("float{unsigned_suffix}"),
        ColumnType::MYSQL_TYPE_DOUBLE => format!("double{unsigned_suffix}"),
        ColumnType::MYSQL_TYPE_YEAR => "year".to_string(),
        ColumnType::MYSQL_TYPE_BIT => "bit".to_string(),
        ColumnType::MYSQL_TYPE_JSON => "json".to_string(),
        ColumnType::MYSQL_TYPE_DATE | ColumnType::MYSQL_TYPE_NEWDATE => "date".to_string(),
        ColumnType::MYSQL_TYPE_TIME | ColumnType::MYSQL_TYPE_TIME2 => "time".to_string(),
        ColumnType::MYSQL_TYPE_DATETIME | ColumnType::MYSQL_TYPE_DATETIME2 => {
            "datetime".to_string()
        }
        ColumnType::MYSQL_TYPE_TIMESTAMP | ColumnType::MYSQL_TYPE_TIMESTAMP2 => {
            "timestamp".to_string()
        }
        ColumnType::MYSQL_TYPE_ENUM => "enum".to_string(),
        ColumnType::MYSQL_TYPE_SET => "set".to_string(),
        ColumnType::MYSQL_TYPE_TINY_BLOB
        | ColumnType::MYSQL_TYPE_MEDIUM_BLOB
        | ColumnType::MYSQL_TYPE_LONG_BLOB
        | ColumnType::MYSQL_TYPE_BLOB => {
            if is_binary_column(info) {
                match info.col_type {
                    ColumnType::MYSQL_TYPE_TINY_BLOB => "tinyblob",
                    ColumnType::MYSQL_TYPE_MEDIUM_BLOB => "mediumblob",
                    ColumnType::MYSQL_TYPE_LONG_BLOB => "longblob",
                    _ => "blob",
                }
                .to_string()
            } else {
                match info.col_type {
                    ColumnType::MYSQL_TYPE_TINY_BLOB => "tinytext",
                    ColumnType::MYSQL_TYPE_MEDIUM_BLOB => "mediumtext",
                    ColumnType::MYSQL_TYPE_LONG_BLOB => "longtext",
                    _ => "text",
                }
                .to_string()
            }
        }
        ColumnType::MYSQL_TYPE_VAR_STRING | ColumnType::MYSQL_TYPE_VARCHAR => {
            if info.flags.contains(ColumnFlags::ENUM_FLAG) {
                "enum".to_string()
            } else if info.flags.contains(ColumnFlags::SET_FLAG) {
                "set".to_string()
            } else if is_binary_column(info) {
                "varbinary".to_string()
            } else {
                "varchar".to_string()
            }
        }
        ColumnType::MYSQL_TYPE_STRING => {
            if info.flags.contains(ColumnFlags::ENUM_FLAG) {
                "enum".to_string()
            } else if info.flags.contains(ColumnFlags::SET_FLAG) {
                "set".to_string()
            } else if is_binary_column(info) {
                "binary".to_string()
            } else {
                "char".to_string()
            }
        }
        ColumnType::MYSQL_TYPE_GEOMETRY => "geometry".to_string(),
        ColumnType::MYSQL_TYPE_VECTOR => "vector".to_string(),
        ColumnType::MYSQL_TYPE_NULL => "null".to_string(),
        _ => "unknown".to_string(),
    }
}

pub fn mysql_column_to_meta(col: &Column) -> ColumnMeta {
    let info = MysqlColumnInfo::from(col);
    ColumnMeta {
        name: col.name_str().into_owned(),
        data_type: mysql_column_type_name(&info),
        nullable: !info.flags.contains(ColumnFlags::NOT_NULL_FLAG),
        is_primary_key: info.flags.contains(ColumnFlags::PRI_KEY_FLAG),
        is_foreign_key: false,
        default_value: None,
    }
}

/// Formats a MySQL/MariaDB `BIT` payload losslessly as `b'...'`.
pub fn format_mysql_bit(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return "b'0'".to_string();
    }
    let mut bits = String::with_capacity(bytes.len() * 8);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut bits, "{b:08b}");
    }
    let trimmed = bits.trim_start_matches('0');
    if trimmed.is_empty() {
        "b'0'".to_string()
    } else {
        format!("b'{trimmed}'")
    }
}

pub fn mysql_value_to_cell(
    value: &Value,
    info: &MysqlColumnInfo,
    dialect: MysqlDialect,
) -> CellValue {
    match value {
        Value::NULL => CellValue::Null,
        Value::Int(i) => {
            if info.col_type == ColumnType::MYSQL_TYPE_TINY
                && info.column_length == 1
                && (*i == 0 || *i == 1)
            {
                CellValue::Bool(*i != 0)
            } else {
                CellValue::from_i64(*i)
            }
        }
        Value::UInt(u) => {
            if info.col_type == ColumnType::MYSQL_TYPE_TINY
                && info.column_length == 1
                && (*u == 0 || *u == 1)
            {
                CellValue::Bool(*u != 0)
            } else {
                CellValue::from_u64(*u)
            }
        }
        Value::Float(f) => CellValue::Float64(f64::from(*f)),
        Value::Double(d) => CellValue::Float64(*d),
        Value::Date(year, month, day, hour, minute, second, micros) => {
            if matches!(
                info.col_type,
                ColumnType::MYSQL_TYPE_DATE | ColumnType::MYSQL_TYPE_NEWDATE
            ) {
                CellValue::Temporal(format!("{year:04}-{month:02}-{day:02}"))
            } else if *micros > 0 {
                CellValue::Temporal(format!(
                    "{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}:{second:02}.{micros:06}"
                ))
            } else {
                CellValue::Temporal(format!(
                    "{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}:{second:02}"
                ))
            }
        }
        Value::Time(is_neg, days, hours, minutes, seconds, micros) => {
            let total_hours = days.saturating_mul(24).saturating_add(u32::from(*hours));
            let sign = if *is_neg { "-" } else { "" };
            if *micros > 0 {
                CellValue::Temporal(format!(
                    "{sign}{total_hours:02}:{minutes:02}:{seconds:02}.{micros:06}"
                ))
            } else {
                CellValue::Temporal(format!("{sign}{total_hours:02}:{minutes:02}:{seconds:02}"))
            }
        }
        Value::Bytes(bytes) => bytes_value_to_cell(bytes, info, dialect),
    }
}

fn bytes_value_to_cell(bytes: &[u8], info: &MysqlColumnInfo, dialect: MysqlDialect) -> CellValue {
    if info.col_type == ColumnType::MYSQL_TYPE_BIT {
        return CellValue::String(format_mysql_bit(bytes));
    }

    if info.col_type == ColumnType::MYSQL_TYPE_JSON
        || (dialect == MysqlDialect::MariaDb && info.is_json_alias)
    {
        return match std::str::from_utf8(bytes) {
            Ok(s) => CellValue::Json(s.to_string()),
            Err(_) => CellValue::from_bytes(bytes, 32),
        };
    }

    match info.col_type {
        ColumnType::MYSQL_TYPE_DECIMAL | ColumnType::MYSQL_TYPE_NEWDECIMAL => {
            utf8_or_bytes(bytes, CellValue::Decimal)
        }
        ColumnType::MYSQL_TYPE_TINY => match std::str::from_utf8(bytes) {
            Ok(s) if info.column_length == 1 && (s == "0" || s == "1") => {
                CellValue::Bool(s == "1")
            }
            Ok(s) => CellValue::Int64(s.to_string()),
            Err(_) => CellValue::from_bytes(bytes, 32),
        },
        ColumnType::MYSQL_TYPE_SHORT
        | ColumnType::MYSQL_TYPE_LONG
        | ColumnType::MYSQL_TYPE_INT24
        | ColumnType::MYSQL_TYPE_LONGLONG
        | ColumnType::MYSQL_TYPE_YEAR => utf8_or_bytes(bytes, CellValue::Int64),
        ColumnType::MYSQL_TYPE_FLOAT | ColumnType::MYSQL_TYPE_DOUBLE => {
            match std::str::from_utf8(bytes) {
                Ok(s) => s
                    .parse::<f64>()
                    .map(CellValue::Float64)
                    .unwrap_or_else(|_| CellValue::String(s.to_string())),
                Err(_) => CellValue::from_bytes(bytes, 32),
            }
        }
        ColumnType::MYSQL_TYPE_DATE
        | ColumnType::MYSQL_TYPE_NEWDATE
        | ColumnType::MYSQL_TYPE_DATETIME
        | ColumnType::MYSQL_TYPE_DATETIME2
        | ColumnType::MYSQL_TYPE_TIMESTAMP
        | ColumnType::MYSQL_TYPE_TIMESTAMP2
        | ColumnType::MYSQL_TYPE_TIME
        | ColumnType::MYSQL_TYPE_TIME2 => utf8_or_bytes(bytes, CellValue::Temporal),
        ColumnType::MYSQL_TYPE_ENUM | ColumnType::MYSQL_TYPE_SET => {
            utf8_or_bytes(bytes, CellValue::String)
        }
        _ if info.flags.contains(ColumnFlags::ENUM_FLAG)
            || info.flags.contains(ColumnFlags::SET_FLAG) =>
        {
            utf8_or_bytes(bytes, CellValue::String)
        }
        _ if is_binary_column(info) => CellValue::from_bytes(bytes, 32),
        _ => utf8_or_bytes(bytes, CellValue::String),
    }
}

fn utf8_or_bytes<F>(bytes: &[u8], wrap: F) -> CellValue
where
    F: FnOnce(String) -> CellValue,
{
    match std::str::from_utf8(bytes) {
        Ok(s) => wrap(s.to_string()),
        Err(_) => CellValue::from_bytes(bytes, 32),
    }
}

pub fn mysql_row_to_cells(
    row: &Row,
    col_infos: &[MysqlColumnInfo],
    dialect: MysqlDialect,
) -> Vec<CellValue> {
    let mut cells = Vec::with_capacity(col_infos.len());
    for (idx, info) in col_infos.iter().enumerate() {
        let cell = match row.as_ref(idx) {
            Some(val) => mysql_value_to_cell(val, info, dialect),
            None => CellValue::Null,
        };
        cells.push(cell);
    }
    cells
}
