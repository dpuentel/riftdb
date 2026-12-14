use std::collections::HashMap;

use crate::models::{CellValue, ColumnMeta, QueryResult, RedisKeyType};

pub fn bytes_to_hex_preview(bytes: &[u8], max_bytes: usize) -> String {
    let truncated = bytes.len() > max_bytes;
    let slice = if truncated { &bytes[..max_bytes] } else { bytes };
    let hex: Vec<String> = slice.iter().map(|b| format!("{b:02x}")).collect();
    if truncated {
        format!("{} ...", hex.join(" "))
    } else {
        hex.join(" ")
    }
}

pub fn decode_redis_bytes(bytes: &[u8]) -> (String, String, usize, bool) {
    let hex_preview = bytes_to_hex_preview(bytes, 128);
    let byte_len = bytes.len();
    match std::str::from_utf8(bytes) {
        Ok(s) => (s.to_string(), hex_preview, byte_len, true),
        Err(_) => (String::from_utf8_lossy(bytes).into_owned(), hex_preview, byte_len, false),
    }
}

pub fn resp_bytes_to_string(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => format!("0x{}", bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()),
    }
}

pub fn resp_value_to_string(val: &redis::Value) -> String {
    match val {
        redis::Value::Nil => "(nil)".to_string(),
        redis::Value::Int(i) => i.to_string(),
        redis::Value::BulkString(bytes) => resp_bytes_to_string(bytes),
        redis::Value::SimpleString(s) => s.clone(),
        redis::Value::Okay => "OK".to_string(),
        redis::Value::Double(f) => f.to_string(),
        redis::Value::Boolean(b) => b.to_string(),
        redis::Value::BigNumber(n) => n.to_string(),
        redis::Value::VerbatimString { text, .. } => text.clone(),
        redis::Value::Array(items) | redis::Value::Set(items) => {
            let parts: Vec<String> = items.iter().map(resp_value_to_string).collect();
            format!("[{}]", parts.join(", "))
        }
        redis::Value::Map(pairs) => {
            let parts: Vec<String> = pairs
                .iter()
                .map(|(k, v)| format!("{}: {}", resp_value_to_string(k), resp_value_to_string(v)))
                .collect();
            format!("{{{}}}", parts.join(", "))
        }
        redis::Value::Attribute { data, .. } => resp_value_to_string(data),
        redis::Value::Push { kind, data } => {
            let parts: Vec<String> = data.iter().map(resp_value_to_string).collect();
            format!("push({kind:?}): [{}]", parts.join(", "))
        }
        redis::Value::ServerError(err) => format!("ERR {}", err.details().unwrap_or("")),
    }
}

pub fn resp_value_to_cell(val: &redis::Value) -> CellValue {
    match val {
        redis::Value::Nil => CellValue::Null,
        redis::Value::Int(i) => CellValue::from_i64(*i),
        redis::Value::Double(f) => CellValue::Float64(*f),
        redis::Value::Boolean(b) => CellValue::Bool(*b),
        redis::Value::Okay => CellValue::String("OK".to_string()),
        redis::Value::SimpleString(s) => CellValue::String(s.clone()),
        redis::Value::VerbatimString { text, .. } => CellValue::String(text.clone()),
        redis::Value::BigNumber(n) => CellValue::Decimal(n.to_string()),
        redis::Value::BulkString(bytes) => match std::str::from_utf8(bytes) {
            Ok(s) => CellValue::String(s.to_string()),
            Err(_) => CellValue::from_bytes(bytes, 32),
        },
        redis::Value::Array(items) | redis::Value::Set(items) => {
            CellValue::Array(items.iter().map(resp_value_to_cell).collect())
        }
        redis::Value::Map(pairs) => {
            let mut obj = serde_json::Map::new();
            for (k, v) in pairs {
                obj.insert(resp_value_to_string(k), serde_json::Value::String(resp_value_to_string(v)));
            }
            CellValue::Json(serde_json::Value::Object(obj).to_string())
        }
        redis::Value::Attribute { data, .. } => resp_value_to_cell(data),
        redis::Value::Push { .. } => CellValue::String(resp_value_to_string(val)),
        redis::Value::ServerError(err) => {
            CellValue::String(format!("ERR {}", err.details().unwrap_or("")))
        }
    }
}

fn col(name: &str, data_type: &str) -> ColumnMeta {
    ColumnMeta {
        name: name.to_string(),
        data_type: data_type.to_string(),
        nullable: true,
        is_primary_key: false,
        is_foreign_key: false,
        default_value: None,
    }
}

pub fn resp_value_to_query_result(
    statement_index: usize,
    val: &redis::Value,
    duration_ms: u64,
    max_rows: usize,
) -> QueryResult {
    match val {
        redis::Value::Map(pairs) => {
            let truncated = pairs.len() > max_rows;
            let rows = pairs
                .iter()
                .take(max_rows)
                .map(|(k, v)| vec![resp_value_to_cell(k), resp_value_to_cell(v)])
                .collect();
            QueryResult {
                statement_index,
                columns: vec![col("field", "text"), col("value", "resp")],
                rows,
                affected_rows: None,
                duration_ms,
                truncated,
                notices: Vec::new(),
            }
        }
        redis::Value::Array(items) | redis::Value::Set(items) => {
            let truncated = items.len() > max_rows;
            let rows = items
                .iter()
                .take(max_rows)
                .enumerate()
                .map(|(idx, item)| vec![CellValue::from_i64(idx as i64), resp_value_to_cell(item)])
                .collect();
            QueryResult {
                statement_index,
                columns: vec![col("index", "int64"), col("value", "resp")],
                rows,
                affected_rows: None,
                duration_ms,
                truncated,
                notices: Vec::new(),
            }
        }
        _ => QueryResult {
            statement_index,
            columns: vec![col("result", "resp")],
            rows: vec![vec![resp_value_to_cell(val)]],
            affected_rows: if matches!(val, redis::Value::Okay) {
                Some(1)
            } else {
                None
            },
            duration_ms,
            truncated: false,
            notices: Vec::new(),
        },
    }
}

/// Parses `db0:keys=42,expires=1,avg_ttl=0` lines returned by `INFO keyspace`.
pub fn parse_info_keyspace_counts(info: &str) -> HashMap<u8, u64> {
    let mut counts = HashMap::new();
    for line in info.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("db") {
            if let Some((db_str, metrics)) = rest.split_once(':') {
                if let Ok(db_num) = db_str.parse::<u8>() {
                    for part in metrics.split(',') {
                        if let Some(count_str) = part.strip_prefix("keys=") {
                            if let Ok(count) = count_str.parse::<u64>() {
                                counts.insert(db_num, count);
                            }
                        }
                    }
                }
            }
        }
    }
    counts
}

pub fn parse_redis_object_id(object_id: &str, default_db: u8) -> (u8, String) {
    if let Some(rest) = object_id.strip_prefix("key:") {
        if let Some((db_str, key)) = rest.split_once(':') {
            if let Ok(db) = db_str.parse::<u8>() {
                return (db, key.to_string());
            }
        }
    }
    (default_db, object_id.to_string())
}

pub fn format_type_and_ttl_detail(key_type: RedisKeyType, ttl_ms: i64) -> String {
    if ttl_ms >= 0 {
        format!("{} · {}s", key_type.label(), (ttl_ms + 500) / 1000)
    } else {
        key_type.label().to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_resp_values_losslessly() {
        let int_res = resp_value_to_query_result(0, &redis::Value::Int(9_007_199_254_740_993), 4, 100);
        assert_eq!(int_res.rows[0][0], CellValue::from_i64(9_007_199_254_740_993));

        let bin_res = resp_value_to_query_result(
            0,
            &redis::Value::BulkString(vec![0xff, 0x00, 0xab]),
            2,
            100,
        );
        assert!(matches!(bin_res.rows[0][0], CellValue::Bytes { .. }));

        let arr = redis::Value::Array(vec![
            redis::Value::BulkString(b"alpha".to_vec()),
            redis::Value::Int(42),
            redis::Value::Nil,
        ]);
        let arr_res = resp_value_to_query_result(0, &arr, 3, 2);
        assert!(arr_res.truncated);
        assert_eq!(arr_res.rows.len(), 2);
        assert_eq!(arr_res.rows[0][1], CellValue::String("alpha".to_string()));
        assert_eq!(arr_res.rows[1][1], CellValue::from_i64(42));
    }

    #[test]
    fn parses_keyspace_info_lines() {
        let sample = "# Keyspace\ndb0:keys=128,expires=4,avg_ttl=350000\ndb2:keys=7,expires=0,avg_ttl=0\n";
        let map = parse_info_keyspace_counts(sample);
        assert_eq!(map.get(&0), Some(&128));
        assert_eq!(map.get(&1), None);
        assert_eq!(map.get(&2), Some(&7));
    }
}
