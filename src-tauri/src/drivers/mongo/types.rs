use std::collections::{BTreeMap, BTreeSet, HashSet};

use mongodb::bson::oid::ObjectId;
use mongodb::bson::spec::BinarySubtype;
use mongodb::bson::{Binary, Bson, DateTime as BsonDateTime, Decimal128, Document};

use crate::error::{RiftError, RiftResult};
use crate::models::{CellValue, ColumnMeta, QueryResult};

const MAX_SCHEMA_DEPTH: usize = 8;

pub fn bson_type_label(val: &Bson) -> &'static str {
    match val {
        Bson::Double(_) => "double",
        Bson::String(_) | Bson::Symbol(_) => "string",
        Bson::Array(_) => "array",
        Bson::Document(_) => "object",
        Bson::Boolean(_) => "bool",
        Bson::Null | Bson::Undefined => "null",
        Bson::RegularExpression(_) => "regex",
        Bson::JavaScriptCode(_) | Bson::JavaScriptCodeWithScope(_) => "code",
        Bson::Int32(_) => "int32",
        Bson::Timestamp(_) => "timestamp",
        Bson::Int64(_) => "int64",
        Bson::Decimal128(_) => "decimal128",
        Bson::Binary(bin) => {
            if matches!(bin.subtype, BinarySubtype::Uuid | BinarySubtype::UuidOld)
                && bin.bytes.len() == 16
            {
                "uuid"
            } else {
                "binary"
            }
        }
        Bson::ObjectId(_) => "object_id",
        Bson::DateTime(_) => "datetime",
        Bson::MinKey => "min_key",
        Bson::MaxKey => "max_key",
        Bson::DbPointer(_) => "db_pointer",
    }
}

pub fn bson_to_cell_value(val: &Bson) -> CellValue {
    match val {
        Bson::Null | Bson::Undefined => CellValue::Null,
        Bson::Boolean(b) => CellValue::Bool(*b),
        Bson::Int32(n) => CellValue::from_i64(i64::from(*n)),
        Bson::Int64(n) => CellValue::from_i64(*n),
        Bson::Double(f) => CellValue::Float64(*f),
        Bson::Decimal128(d) => CellValue::Decimal(d.to_string()),
        Bson::String(s) | Bson::Symbol(s) | Bson::JavaScriptCode(s) => {
            CellValue::String(s.clone())
        }
        Bson::ObjectId(oid) => CellValue::ObjectId(oid.to_hex()),
        Bson::DateTime(dt) => {
            let iso = dt
                .try_to_rfc3339_string()
                .unwrap_or_else(|_| dt.timestamp_millis().to_string());
            CellValue::Temporal(iso)
        }
        Bson::Timestamp(ts) => {
            CellValue::Temporal(format!("Timestamp({}, {})", ts.time, ts.increment))
        }
        Bson::Binary(bin) => {
            if matches!(bin.subtype, BinarySubtype::Uuid | BinarySubtype::UuidOld)
                && bin.bytes.len() == 16
            {
                if let Ok(bytes) = <[u8; 16]>::try_from(bin.bytes.as_slice()) {
                    return CellValue::Uuid(uuid::Uuid::from_bytes(bytes).to_string());
                }
            }
            CellValue::from_bytes(&bin.bytes, 32)
        }
        Bson::Document(doc) => {
            let extjson = Bson::Document(doc.clone()).into_relaxed_extjson();
            let raw = serde_json::to_string(&extjson).unwrap_or_else(|_| "{}".to_string());
            CellValue::Json(raw)
        }
        Bson::Array(items) => CellValue::Array(items.iter().map(bson_to_cell_value).collect()),
        Bson::RegularExpression(rx) => {
            CellValue::String(format!("/{}/{}", rx.pattern, rx.options))
        }
        Bson::JavaScriptCodeWithScope(js) => CellValue::String(js.code.clone()),
        Bson::MinKey => CellValue::String("MinKey".to_string()),
        Bson::MaxKey => CellValue::String("MaxKey".to_string()),
        Bson::DbPointer(ptr) => CellValue::String(format!("{:?}", ptr)),
    }
}

pub fn cell_value_to_bson(cell: &CellValue) -> RiftResult<Bson> {
    match cell {
        CellValue::Null => Ok(Bson::Null),
        CellValue::Bool(b) => Ok(Bson::Boolean(*b)),
        CellValue::Int64(s) => {
            let parsed = s.trim().parse::<i64>().map_err(|e| {
                RiftError::Validation(format!("Invalid int64 value '{s}' for BSON conversion: {e}"))
            })?;
            Ok(Bson::Int64(parsed))
        }
        CellValue::Float64(f) => Ok(Bson::Double(*f)),
        CellValue::Decimal(s) => {
            let dec: Decimal128 = s.trim().parse().map_err(|e| {
                RiftError::Validation(format!(
                    "Invalid decimal value '{s}' for BSON conversion: {e}"
                ))
            })?;
            Ok(Bson::Decimal128(dec))
        }
        CellValue::String(s) => Ok(Bson::String(s.clone())),
        CellValue::ObjectId(hex) => {
            let oid = ObjectId::parse_str(hex.trim()).map_err(|e| {
                RiftError::Validation(format!("Invalid ObjectId '{hex}': {e}"))
            })?;
            Ok(Bson::ObjectId(oid))
        }
        CellValue::Uuid(s) => {
            let parsed = uuid::Uuid::parse_str(s.trim()).map_err(|e| {
                RiftError::Validation(format!("Invalid UUID '{s}': {e}"))
            })?;
            Ok(Bson::Binary(Binary {
                subtype: BinarySubtype::Uuid,
                bytes: parsed.as_bytes().to_vec(),
            }))
        }
        CellValue::Temporal(s) => {
            if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s.trim()) {
                Ok(Bson::DateTime(BsonDateTime::from_millis(
                    dt.timestamp_millis(),
                )))
            } else {
                Ok(Bson::String(s.clone()))
            }
        }
        CellValue::Json(raw) => super::parser::parse_relaxed_bson_value(raw),
        CellValue::Array(items) => {
            let vals = items
                .iter()
                .map(cell_value_to_bson)
                .collect::<RiftResult<Vec<_>>>()?;
            Ok(Bson::Array(vals))
        }
        CellValue::Bytes { .. } => Err(RiftError::Validation(
            "Binary cell previews cannot be converted directly to exact BSON bytes.".to_string(),
        )),
    }
}

#[derive(Default)]
struct SampledField {
    types: BTreeSet<&'static str>,
    present_count: usize,
    saw_null: bool,
}

/// Samples nested dotted field paths and union types across a slice of BSON documents.
pub fn sample_schema_fields(docs: &[Document]) -> Vec<ColumnMeta> {
    if docs.is_empty() {
        return Vec::new();
    }

    let mut fields: BTreeMap<String, SampledField> = BTreeMap::new();

    for doc in docs {
        let mut seen_in_doc: HashSet<String> = HashSet::new();
        collect_doc_paths(doc, None, 0, &mut seen_in_doc, &mut fields);
    }

    let total_docs = docs.len();
    let mut keys: Vec<String> = fields.keys().cloned().collect();
    keys.sort_by(|a, b| match (a == "_id", b == "_id") {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.cmp(b),
    });

    keys.into_iter()
        .filter_map(|path| {
            let info = fields.remove(&path)?;
            let nullable = info.saw_null || info.present_count < total_docs;
            let data_type = info.types.into_iter().collect::<Vec<_>>().join(" | ");
            Some(ColumnMeta {
                is_primary_key: path == "_id",
                name: path,
                data_type: if data_type.is_empty() {
                    "mixed".to_string()
                } else {
                    data_type
                },
                nullable,
                is_foreign_key: false,
                default_value: None,
            })
        })
        .collect()
}

fn collect_doc_paths(
    doc: &Document,
    prefix: Option<&str>,
    depth: usize,
    seen_in_doc: &mut HashSet<String>,
    fields: &mut BTreeMap<String, SampledField>,
) {
    for (key, value) in doc {
        let path = match prefix {
            Some(p) => format!("{p}.{key}"),
            None => key.clone(),
        };

        let entry = fields.entry(path.clone()).or_default();
        entry.types.insert(bson_type_label(value));
        if matches!(value, Bson::Null | Bson::Undefined) {
            entry.saw_null = true;
        }
        if seen_in_doc.insert(path.clone()) {
            entry.present_count += 1;
        }

        if depth < MAX_SCHEMA_DEPTH {
            if let Bson::Document(nested) = value {
                collect_doc_paths(nested, Some(&path), depth + 1, seen_in_doc, fields);
            }
        }
    }
}

/// Converts a slice of MongoDB BSON documents into a unified tabular `QueryResult`
/// with lossless `CellValue`s and `_id` ordered first as primary key.
pub fn documents_to_query_result(
    docs: &[Document],
    duration_ms: u64,
    truncated: bool,
) -> QueryResult {
    if docs.is_empty() {
        return QueryResult {
            statement_index: 0,
            columns: Vec::new(),
            rows: Vec::new(),
            affected_rows: None,
            duration_ms,
            truncated,
            notices: Vec::new(),
        };
    }

    let mut top_keys: BTreeSet<String> = BTreeSet::new();
    let mut type_sets: BTreeMap<String, BTreeSet<&'static str>> = BTreeMap::new();
    let mut null_flags: BTreeMap<String, bool> = BTreeMap::new();

    for doc in docs {
        for (k, v) in doc {
            top_keys.insert(k.clone());
            type_sets
                .entry(k.clone())
                .or_default()
                .insert(bson_type_label(v));
            if matches!(v, Bson::Null | Bson::Undefined) {
                null_flags.insert(k.clone(), true);
            }
        }
    }

    let mut ordered_keys: Vec<String> = top_keys.into_iter().collect();
    ordered_keys.sort_by(|a, b| match (a == "_id", b == "_id") {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.cmp(b),
    });

    let columns: Vec<ColumnMeta> = ordered_keys
        .iter()
        .map(|name| {
            let mut present_everywhere = true;
            for doc in docs {
                if !doc.contains_key(name) {
                    present_everywhere = false;
                    break;
                }
            }
            let types = type_sets
                .get(name)
                .map(|s| s.iter().copied().collect::<Vec<_>>().join(" | "))
                .unwrap_or_else(|| "mixed".to_string());
            ColumnMeta {
                name: name.clone(),
                data_type: types,
                nullable: !present_everywhere || *null_flags.get(name).unwrap_or(&false),
                is_primary_key: name == "_id",
                is_foreign_key: false,
                default_value: None,
            }
        })
        .collect();

    let rows: Vec<Vec<CellValue>> = docs
        .iter()
        .map(|doc| {
            ordered_keys
                .iter()
                .map(|col_name| match doc.get(col_name) {
                    Some(val) => bson_to_cell_value(val),
                    None => CellValue::Null,
                })
                .collect()
        })
        .collect();

    QueryResult {
        statement_index: 0,
        columns,
        rows,
        affected_rows: None,
        duration_ms,
        truncated,
        notices: Vec::new(),
    }
}

pub fn parse_mongo_object_id(
    object_id: &str,
    default_db: Option<&str>,
) -> RiftResult<(String, String)> {
    let trimmed = object_id.trim();
    let stripped = trimmed
        .strip_prefix("col:")
        .or_else(|| trimmed.strip_prefix("view:"))
        .unwrap_or(trimmed);

    if stripped.is_empty() {
        return Err(RiftError::Validation(
            "MongoDB collection identifier cannot be empty.".to_string(),
        ));
    }

    if let Some((db, coll)) = stripped.split_once('.') {
        let db_name = db.trim();
        let coll_name = coll.trim();
        if db_name.is_empty() || coll_name.is_empty() {
            return Err(RiftError::Validation(format!(
                "Invalid MongoDB object identifier '{object_id}'."
            )));
        }
        return Ok((db_name.to_string(), coll_name.to_string()));
    }

    let db_name = default_db
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("test");
    Ok((db_name.to_string(), stripped.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use mongodb::bson::doc;

    #[test]
    fn bson_round_trips_losslessly_with_cell_value() {
        let oid = ObjectId::parse_str("65f1a9b2c3d4e5f6a7b8c9d0").expect("oid");
        let dec: Decimal128 = "12345678901234567890.0042".parse().expect("dec");
        let uuid = uuid::Uuid::parse_str("550e8400-e29b-41d4-a716-446655440000").expect("uuid");
        let dt = BsonDateTime::from_millis(1_765_735_200_000);

        let oid_cell = bson_to_cell_value(&Bson::ObjectId(oid));
        assert_eq!(
            oid_cell,
            CellValue::ObjectId("65f1a9b2c3d4e5f6a7b8c9d0".to_string())
        );
        assert_eq!(cell_value_to_bson(&oid_cell).expect("back"), Bson::ObjectId(oid));

        let int_cell = bson_to_cell_value(&Bson::Int64(9_007_199_254_740_993));
        assert_eq!(int_cell, CellValue::Int64("9007199254740993".to_string()));
        assert_eq!(
            cell_value_to_bson(&int_cell).expect("back"),
            Bson::Int64(9_007_199_254_740_993)
        );

        let dec_cell = bson_to_cell_value(&Bson::Decimal128(dec));
        assert_eq!(dec_cell, CellValue::Decimal("12345678901234567890.0042".to_string()));
        assert_eq!(
            cell_value_to_bson(&dec_cell).expect("back"),
            Bson::Decimal128(dec)
        );

        let uuid_cell = bson_to_cell_value(&Bson::Binary(Binary {
            subtype: BinarySubtype::Uuid,
            bytes: uuid.as_bytes().to_vec(),
        }));
        assert_eq!(
            uuid_cell,
            CellValue::Uuid("550e8400-e29b-41d4-a716-446655440000".to_string())
        );

        let dt_cell = bson_to_cell_value(&Bson::DateTime(dt));
        assert!(matches!(dt_cell, CellValue::Temporal(_)));
        assert!(matches!(
            cell_value_to_bson(&dt_cell).expect("back"),
            Bson::DateTime(_)
        ));

        let nested_cell = bson_to_cell_value(&Bson::Document(doc! { "tier": "pro", "seats": 5 }));
        assert!(matches!(nested_cell, CellValue::Json(_)));
    }

    #[test]
    fn schema_sampling_extracts_nested_dotted_paths_and_union_types() {
        let oid1 = ObjectId::parse_str("65f1a9b2c3d4e5f6a7b8c9d0").expect("oid1");
        let oid2 = ObjectId::parse_str("65f1a9b2c3d4e5f6a7b8c9d1").expect("oid2");
        let docs = vec![
            doc! {
                "_id": oid1,
                "email": "alice@riftdb.dev",
                "profile": {
                    "plan": "pro",
                    "address": { "zip": "10001" }
                },
                "score": 10_i32,
            },
            doc! {
                "_id": oid2,
                "email": Bson::Null,
                "profile": {
                    "plan": "free",
                },
                "score": 9_007_199_254_740_993_i64,
                "tags": ["alpha", "beta"],
            },
        ];

        let cols = sample_schema_fields(&docs);
        assert_eq!(cols[0].name, "_id");
        assert!(cols[0].is_primary_key);
        assert_eq!(cols[0].data_type, "object_id");
        assert!(!cols[0].nullable);

        let email = cols.iter().find(|c| c.name == "email").expect("email");
        assert_eq!(email.data_type, "null | string");
        assert!(email.nullable);

        let zip = cols
            .iter()
            .find(|c| c.name == "profile.address.zip")
            .expect("nested dotted path");
        assert_eq!(zip.data_type, "string");
        assert!(zip.nullable);

        let score = cols.iter().find(|c| c.name == "score").expect("score");
        assert_eq!(score.data_type, "int32 | int64");

        let table_res = documents_to_query_result(&docs, 4, false);
        assert_eq!(table_res.columns[0].name, "_id");
        assert!(table_res.columns[0].is_primary_key);
        assert_eq!(table_res.rows.len(), 2);
    }

    #[test]
    fn parses_mongo_object_identifiers_cleanly() {
        assert_eq!(
            parse_mongo_object_id("col:events.page_views", None).expect("col prefix"),
            ("events".to_string(), "page_views".to_string())
        );
        assert_eq!(
            parse_mongo_object_id("users", Some("app_prod")).expect("default db"),
            ("app_prod".to_string(), "users".to_string())
        );
        assert!(parse_mongo_object_id("col:db.", None).is_err());
    }
}
