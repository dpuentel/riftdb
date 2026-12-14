use mongodb::bson::spec::BinarySubtype;
use mongodb::bson::{doc, Bson, Document};

use crate::drivers::mongo::parser::parse_relaxed_document;
use crate::drivers::mongo::types::{cell_value_to_bson, parse_mongo_object_id};
use crate::error::{RiftError, RiftResult};
use crate::models::{CellValue, StagingOperation};

fn format_collection_ref(collection: &str) -> RiftResult<String> {
    let (_, coll_name) = parse_mongo_object_id(collection, Some("test"))?;
    let is_simple_ident = !coll_name.is_empty()
        && coll_name
            .chars()
            .enumerate()
            .all(|(idx, ch)| {
                if idx == 0 {
                    ch.is_ascii_alphabetic() || ch == '_' || ch == '$'
                } else {
                    ch.is_ascii_alphanumeric() || ch == '_' || ch == '$'
                }
            });

    if is_simple_ident {
        Ok(format!("db.{coll_name}"))
    } else {
        let quoted = serde_json::to_string(&coll_name).unwrap_or_else(|_| format!("\"{coll_name}\""));
        Ok(format!("db.getCollection({quoted})"))
    }
}

fn format_bson_mql(val: &Bson) -> String {
    match val {
        Bson::Null | Bson::Undefined => "null".to_string(),
        Bson::Boolean(b) => b.to_string(),
        Bson::Int32(n) => n.to_string(),
        Bson::Int64(n) => {
            if i32::try_from(*n).is_ok() {
                n.to_string()
            } else {
                format!("NumberLong(\"{n}\")")
            }
        }
        Bson::Double(f) => {
            if f.is_finite() {
                f.to_string()
            } else {
                "null".to_string()
            }
        }
        Bson::Decimal128(d) => format!("NumberDecimal(\"{d}\")"),
        Bson::String(s) | Bson::Symbol(s) => {
            serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string())
        }
        Bson::ObjectId(oid) => format!("ObjectId(\"{}\")", oid.to_hex()),
        Bson::DateTime(dt) => {
            let iso = dt
                .try_to_rfc3339_string()
                .unwrap_or_else(|_| dt.timestamp_millis().to_string());
            let quoted = serde_json::to_string(&iso).unwrap_or_else(|_| format!("\"{iso}\""));
            format!("ISODate({quoted})")
        }
        Bson::Binary(bin) => {
            if matches!(bin.subtype, BinarySubtype::Uuid | BinarySubtype::UuidOld)
                && bin.bytes.len() == 16
            {
                if let Ok(arr) = <[u8; 16]>::try_from(bin.bytes.as_slice()) {
                    return format!("UUID(\"{}\")", uuid::Uuid::from_bytes(arr));
                }
            }
            Bson::Binary(bin.clone())
                .into_relaxed_extjson()
                .to_string()
        }
        Bson::RegularExpression(rx) => format!("/{}/{}", rx.pattern, rx.options),
        Bson::Array(items) => {
            let parts: Vec<String> = items.iter().map(format_bson_mql).collect();
            format!("[{}]", parts.join(", "))
        }
        Bson::Document(doc) => format_doc_mql(doc),
        other => other.clone().into_relaxed_extjson().to_string(),
    }
}

fn format_doc_mql(doc: &Document) -> String {
    if doc.is_empty() {
        return "{}".to_string();
    }
    let fields: Vec<String> = doc
        .iter()
        .map(|(k, v)| {
            let key_json = serde_json::to_string(k).unwrap_or_else(|_| format!("\"{k}\""));
            format!("{key_json}: {}", format_bson_mql(v))
        })
        .collect();
    format!("{{ {} }}", fields.join(", "))
}

pub fn preview_mongo_batch(ops: &[StagingOperation]) -> RiftResult<Vec<String>> {
    if ops.is_empty() {
        return Err(RiftError::Validation(
            "No staged MongoDB operations to preview.".to_string(),
        ));
    }

    let mut out = Vec::with_capacity(ops.len());
    for op in ops {
        match op {
            StagingOperation::MongoInsert {
                collection,
                document_ejson,
            } => {
                let target = format_collection_ref(collection)?;
                let doc = parse_relaxed_document(document_ejson)?;
                out.push(format!("{target}.insertOne({});", format_doc_mql(&doc)));
            }
            StagingOperation::MongoUpdate {
                collection,
                document_id,
                patch_ejson,
            } => {
                if matches!(document_id, CellValue::Null) {
                    return Err(RiftError::Validation(
                        "MongoDB update requires a non-null _id anchor.".to_string(),
                    ));
                }
                let target = format_collection_ref(collection)?;
                let id_bson = cell_value_to_bson(document_id)?;
                let patch_doc = parse_relaxed_document(patch_ejson)?;
                if patch_doc.is_empty() {
                    return Err(RiftError::Validation(
                        "MongoDB update patch document cannot be empty.".to_string(),
                    ));
                }
                let update_doc = if patch_doc.keys().any(|k| k.starts_with('$')) {
                    patch_doc
                } else {
                    doc! { "$set": patch_doc }
                };
                out.push(format!(
                    "{target}.updateOne({{ \"_id\": {} }}, {});",
                    format_bson_mql(&id_bson),
                    format_doc_mql(&update_doc)
                ));
            }
            StagingOperation::MongoDelete {
                collection,
                document_id,
            } => {
                if matches!(document_id, CellValue::Null) {
                    return Err(RiftError::Validation(
                        "MongoDB delete requires a non-null _id anchor.".to_string(),
                    ));
                }
                let target = format_collection_ref(collection)?;
                let id_bson = cell_value_to_bson(document_id)?;
                out.push(format!(
                    "{target}.deleteOne({{ \"_id\": {} }});",
                    format_bson_mql(&id_bson)
                ));
            }
            other => {
                return Err(RiftError::Unsupported(format!(
                    "MongoDB staging does not support operation {other:?}."
                )));
            }
        }
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ConnectionProfile, EngineKind, EnvironmentTag, SshConfig, TlsConfig};
    use crate::staging::enforce_staging_safety;

    fn mongo_profile(environment: EnvironmentTag, read_only: bool) -> ConnectionProfile {
        ConnectionProfile {
            id: "conn-mg".to_string(),
            workspace_id: "ws-1".to_string(),
            folder_id: None,
            name: "mongo-staging".to_string(),
            engine: EngineKind::Mongo,
            environment,
            host: "127.0.0.1".to_string(),
            port: 27017,
            database_name: Some("events".to_string()),
            username: None,
            tls: TlsConfig::default(),
            ssh: SshConfig::default(),
            read_only,
            secret_ref: None,
            options: serde_json::json!({}),
            sort_order: 0,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn previews_mongo_insert_update_and_delete_losslessly() {
        let oid = CellValue::ObjectId("65f1a9b2c3d4e5f6a7b8c9d0".to_string());
        let ops = vec![
            StagingOperation::MongoInsert {
                collection: "col:events.orders".to_string(),
                document_ejson: r#"{ status: "new", seq: NumberLong("9007199254740993") }"#
                    .to_string(),
            },
            StagingOperation::MongoUpdate {
                collection: "col:events.orders".to_string(),
                document_id: oid.clone(),
                patch_ejson: r#"{ status: "shipped" }"#.to_string(),
            },
            StagingOperation::MongoUpdate {
                collection: "col:events.my-metrics".to_string(),
                document_id: CellValue::Int64("9007199254740993".to_string()),
                patch_ejson: r#"{ $inc: { retries: 1 } }"#.to_string(),
            },
            StagingOperation::MongoDelete {
                collection: "orders".to_string(),
                document_id: oid,
            },
        ];

        let preview = preview_mongo_batch(&ops).expect("preview");
        assert_eq!(preview.len(), 4);
        assert_eq!(
            preview[0],
            "db.orders.insertOne({ \"status\": \"new\", \"seq\": NumberLong(\"9007199254740993\") });"
        );
        assert_eq!(
            preview[1],
            "db.orders.updateOne({ \"_id\": ObjectId(\"65f1a9b2c3d4e5f6a7b8c9d0\") }, { \"$set\": { \"status\": \"shipped\" } });"
        );
        assert_eq!(
            preview[2],
            "db.getCollection(\"my-metrics\").updateOne({ \"_id\": NumberLong(\"9007199254740993\") }, { \"$inc\": { \"retries\": 1 } });"
        );
        assert_eq!(
            preview[3],
            "db.orders.deleteOne({ \"_id\": ObjectId(\"65f1a9b2c3d4e5f6a7b8c9d0\") });"
        );
    }

    #[test]
    fn enforces_read_only_invalid_ejson_and_destructive_confirm_for_mongo_staging() {
        let oid = CellValue::ObjectId("65f1a9b2c3d4e5f6a7b8c9d0".to_string());
        let ro = mongo_profile(EnvironmentTag::Prod, true);
        let update_op = vec![StagingOperation::MongoUpdate {
            collection: "orders".to_string(),
            document_id: oid.clone(),
            patch_ejson: r#"{ status: "paid" }"#.to_string(),
        }];
        assert!(matches!(
            enforce_staging_safety(&ro, &update_op, None),
            Err(RiftError::ReadOnlyViolation(_))
        ));

        // Rejects null _id or malformed EJSON
        assert!(matches!(
            preview_mongo_batch(&[StagingOperation::MongoDelete {
                collection: "orders".to_string(),
                document_id: CellValue::Null,
            }]),
            Err(RiftError::Validation(_))
        ));
        assert!(matches!(
            preview_mongo_batch(&[StagingOperation::MongoInsert {
                collection: "orders".to_string(),
                document_ejson: "{ broken".to_string(),
            }]),
            Err(RiftError::Validation(_))
        ));

        // Staging / Prod requires confirmation for MongoDelete
        let prod = mongo_profile(EnvironmentTag::Prod, false);
        let del_op = vec![StagingOperation::MongoDelete {
            collection: "orders".to_string(),
            document_id: oid,
        }];
        let err = enforce_staging_safety(&prod, &del_op, None).unwrap_err();
        let hash = match err {
            RiftError::DestructiveConfirmationRequired { statement_hash, .. } => statement_hash,
            other => panic!("unexpected error: {other:?}"),
        };
        assert!(enforce_staging_safety(&prod, &del_op, Some(&hash)).is_ok());
    }
}
