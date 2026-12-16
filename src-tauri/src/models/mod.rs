pub mod cell;
pub mod connection;
pub mod explain;
pub mod query;
pub mod redis;
pub mod schema;
pub mod staging;
pub mod workspace;

pub use cell::CellValue;
pub use connection::{
    ConnectionProfile, EngineKind, EnvironmentTag, ServerInfo, SshAuthMethod, SshConfig, TlsConfig,
    TlsMode,
};
pub use explain::{
    ExplainBuffers, ExplainHotspotKind, ExplainPlanNode, ExplainPlanResponse, ExplainRequest,
};
pub use query::{
    ColumnMeta, QueryExecutionRequest, QueryExecutionResponse, QueryResult, SafetyAssessment,
    SafetyClassification,
};
pub use redis::{
    RedisHashEntry, RedisKeyInspection, RedisKeyType, RedisKeyValue, RedisScanRequest,
    RedisScanResponse, RedisScannedKey, RedisStreamEntry, RedisZSetEntry,
};
pub use schema::{
    ForeignKeyMeta, IndexMeta, SchemaNode, SchemaNodeKind, SortDirection, TablePageRequest,
    TableStructure,
};
pub use staging::{KeyValuePair, StagingOperation};
pub use workspace::{
    utc_now_rfc3339, ConnectionFolder, QueryHistoryEntry, QueryHistoryStatus, SavedQuery,
    StorageInfo, Workspace,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cell_value_round_trips_all_variants_losslessly() {
        let variants = vec![
            CellValue::Null,
            CellValue::Bool(true),
            CellValue::from_i64(9_007_199_254_740_993),
            CellValue::from_u64(u64::MAX),
            CellValue::Float64(3.25),
            CellValue::Decimal("12345678901234567890.000000123456".to_string()),
            CellValue::String("hello riftdb".to_string()),
            CellValue::from_bytes(&[0xde, 0xad, 0xbe, 0xef, 0x01], 4),
            CellValue::Temporal("2026-12-14T18:00:00Z".to_string()),
            CellValue::Uuid("550e8400-e29b-41d4-a716-446655440000".to_string()),
            CellValue::Json(r#"{"active":true}"#.to_string()),
            CellValue::ObjectId("65f1a9b2c3d4e5f6a7b8c9d0".to_string()),
            CellValue::Array(vec![
                CellValue::from_i64(42),
                CellValue::String("tag".to_string()),
            ]),
        ];

        for variant in &variants {
            let json = serde_json::to_string(variant).expect("serialize CellValue");
            let decoded: CellValue = serde_json::from_str(&json).expect("deserialize CellValue");
            assert_eq!(&decoded, variant);
        }

        let big_int = serde_json::to_value(CellValue::from_i64(9_007_199_254_740_993))
            .expect("serialize big int");
        assert_eq!(big_int["kind"], "int64");
        assert_eq!(big_int["value"], "9007199254740993");

        let bytes = serde_json::to_value(CellValue::from_bytes(&[0xde, 0xad, 0xbe, 0xef, 0x01], 4))
            .expect("serialize bytes");
        assert_eq!(bytes["kind"], "bytes");
        assert_eq!(bytes["value"]["preview"], "0xdeadbeef...");
        assert_eq!(bytes["value"]["byte_len"], 5);
    }

    #[test]
    fn connection_profile_serializes_secret_ref_without_plaintext_secrets() {
        let profile = ConnectionProfile {
            id: "conn-1".to_string(),
            workspace_id: "ws-1".to_string(),
            folder_id: None,
            name: "Local Postgres".to_string(),
            engine: EngineKind::Postgres,
            environment: EnvironmentTag::Local,
            host: "127.0.0.1".to_string(),
            port: EngineKind::Postgres.default_port(),
            database_name: Some("app".to_string()),
            username: Some("postgres".to_string()),
            tls: TlsConfig::default(),
            ssh: SshConfig::default(),
            read_only: false,
            secret_ref: Some("sec-uuid-123".to_string()),
            options: serde_json::json!({}),
            sort_order: 0,
            created_at: utc_now_rfc3339(),
            updated_at: utc_now_rfc3339(),
        };

        let val = serde_json::to_value(&profile).expect("serialize ConnectionProfile");
        let obj = val.as_object().expect("ConnectionProfile should be JSON object");
        assert_eq!(obj.get("secret_ref").and_then(|v| v.as_str()), Some("sec-uuid-123"));
        assert!(!obj.contains_key("password"));
        assert!(!obj.contains_key("ssh_password"));
        assert!(!obj.contains_key("private_key"));
    }

    #[test]
    fn staging_query_and_schema_models_round_trip() {
        let op = StagingOperation::SqlUpdate {
            table: "public.users".to_string(),
            primary_key: vec![KeyValuePair {
                column: "id".to_string(),
                value: CellValue::from_i64(9_007_199_254_740_993),
            }],
            column: "balance".to_string(),
            old_value: CellValue::Decimal("10.00".to_string()),
            new_value: CellValue::Decimal("25.50".to_string()),
        };

        let encoded = serde_json::to_string(&op).expect("serialize staging op");
        let decoded: StagingOperation = serde_json::from_str(&encoded).expect("deserialize op");
        assert_eq!(decoded, op);

        let node = SchemaNode {
            id: "node-1".to_string(),
            name: "users".to_string(),
            kind: SchemaNodeKind::Table,
            detail: Some("public".to_string()),
            has_children: true,
            metadata: None,
        };
        let node_json = serde_json::to_string(&node).expect("serialize SchemaNode");
        let node_decoded: SchemaNode = serde_json::from_str(&node_json).expect("decode SchemaNode");
        assert_eq!(node_decoded, node);
    }
}
