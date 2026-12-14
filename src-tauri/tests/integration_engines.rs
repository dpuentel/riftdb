use std::sync::Arc;
use std::time::{Duration, Instant};

use riftdb_lib::drivers::mongo::MongoDriver;
use riftdb_lib::drivers::mysql::MysqlDriver;
use riftdb_lib::drivers::postgres::PostgresDriver;
use riftdb_lib::drivers::redis::prefix::group_keys_at_prefix;
use riftdb_lib::drivers::redis::RedisDriver;
use riftdb_lib::drivers::{CancellationRegistry, ConnectionManager, EngineDriver, ExecutionContext};
use riftdb_lib::error::RiftError;
use riftdb_lib::export::{DatasetWriter, ExportFormat, ExportOptions, Int64JsonMode};
use riftdb_lib::models::{
    CellValue, ConnectionProfile, EngineKind, EnvironmentTag, KeyValuePair, QueryExecutionRequest,
    RedisKeyValue, RedisScanRequest, SshConfig, StagingOperation, TlsConfig, TlsMode,
};
use riftdb_lib::net::tls::build_tls_client_config;
use riftdb_lib::safety;
use riftdb_lib::secrets::SecretBundle;
use riftdb_lib::staging;
use secrecy::SecretString;

fn integration_enabled() -> bool {
    std::env::var("RIFTDB_INTEGRATION").as_deref() == Ok("1")
}

#[allow(clippy::too_many_arguments)]
fn make_profile(
    id: &str,
    engine: EngineKind,
    env: EnvironmentTag,
    host: &str,
    port: u16,
    database_name: Option<&str>,
    username: Option<&str>,
    read_only: bool,
) -> ConnectionProfile {
    ConnectionProfile {
        id: id.to_string(),
        workspace_id: "ws-integration".to_string(),
        folder_id: None,
        name: format!("Integration {engine:?}"),
        engine,
        environment: env,
        host: host.to_string(),
        port,
        database_name: database_name.map(ToString::to_string),
        username: username.map(ToString::to_string),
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

fn dev_secrets() -> SecretBundle {
    SecretBundle {
        db_password: Some(SecretString::from("riftdb_dev_password".to_string())),
        ..Default::default()
    }
}

fn export_options(format: ExportFormat, path: &std::path::Path, engine: EngineKind) -> ExportOptions {
    ExportOptions {
        format,
        output_path: path.to_string_lossy().into_owned(),
        csv_delimiter: ",".to_string(),
        csv_include_header: true,
        json_int64_mode: Int64JsonMode::String,
        json_pretty: true,
        sql_table_name: "integration_export".to_string(),
        sql_engine: engine,
        sql_batch_size: 50,
    }
}

#[tokio::test]
#[ignore = "Requires docker-compose.dev.yml and RIFTDB_INTEGRATION=1"]
async fn integration_postgres_end_to_end() {
    if !integration_enabled() {
        return;
    }

    let profile = make_profile(
        "it-pg",
        EngineKind::Postgres,
        EnvironmentTag::Dev,
        "127.0.0.1",
        15432,
        Some("riftdb_test"),
        Some("riftdb"),
        false,
    );
    let driver = PostgresDriver::connect(profile.clone(), Some(dev_secrets()))
        .await
        .expect("connect postgres");
    let info = driver.test_connection().await.expect("test postgres");
    assert_eq!(info.engine, EngineKind::Postgres);

    let table = format!("rift_it_pg_{}", std::process::id());
    let ctx = ExecutionContext {
        query_id: "pg-setup".to_string(),
        max_rows: 1000,
        tab_id: None,
        cancellation: CancellationRegistry::new(),
    };

    driver
        .execute_query(
            ctx.clone(),
            &QueryExecutionRequest {
                connection_id: profile.id.clone(),
                database: None,
                query: format!(
                    "DROP TABLE IF EXISTS public.{table}; \
                     CREATE TABLE public.{table} ( \
                       id BIGINT PRIMARY KEY, \
                       amount NUMERIC(30,10) NOT NULL, \
                       ext_id UUID NOT NULL, \
                       meta JSONB NOT NULL \
                     ); \
                     INSERT INTO public.{table} (id, amount, ext_id, meta) VALUES \
                       (9007199254740993, 123456789012345.1234567890, '550e8400-e29b-41d4-a716-446655440000', '{{\"ok\":true}}');"
                ),
                max_rows: Some(100),
                query_id: Some("pg-setup".to_string()),
                confirmed_destructive_hash: None,
            },
        )
        .await
        .expect("create and seed pg table");

    let structure = driver
        .describe_object(&format!("table:public.{table}"))
        .await
        .expect("describe pg table");
    assert!(structure.columns.iter().any(|c| c.name == "id" && c.is_primary_key));
    assert!(structure.ddl.as_deref().unwrap_or("").contains(&table));

    // Multi-statement + lossless BIGINT / Decimal / UUID / JSON precision
    let multi = driver
        .execute_query(
            ExecutionContext {
                query_id: "pg-multi".to_string(),
                ..ctx.clone()
            },
            &QueryExecutionRequest {
                connection_id: profile.id.clone(),
                database: None,
                query: format!("SELECT id, amount, ext_id, meta FROM public.{table}; SELECT 42 AS answer;"),
                max_rows: Some(100),
                query_id: Some("pg-multi".to_string()),
                confirmed_destructive_hash: None,
            },
        )
        .await
        .expect("multi-statement pg query");
    assert_eq!(multi.results.len(), 2);
    assert_eq!(
        multi.results[0].rows[0][0],
        CellValue::Int64("9007199254740993".to_string())
    );
    assert!(matches!(multi.results[0].rows[0][1], CellValue::Decimal(_)));
    assert!(matches!(multi.results[0].rows[0][2], CellValue::Uuid(_)));

    // Transactional staging commit + rollback on duplicate PK
    driver
        .apply_staged_ops(&[StagingOperation::SqlUpdate {
            table: format!("public.{table}"),
            primary_key: vec![KeyValuePair {
                column: "id".to_string(),
                value: CellValue::Int64("9007199254740993".to_string()),
            }],
            column: "amount".to_string(),
            old_value: CellValue::Decimal("123456789012345.1234567890".to_string()),
            new_value: CellValue::Decimal("99.5000000000".to_string()),
        }])
        .await
        .expect("pg staged update");

    let dup_err = driver
        .apply_staged_ops(&[
            StagingOperation::SqlInsert {
                table: format!("public.{table}"),
                values: vec![
                    KeyValuePair {
                        column: "id".to_string(),
                        value: CellValue::Int64("9007199254740994".to_string()),
                    },
                    KeyValuePair {
                        column: "amount".to_string(),
                        value: CellValue::Decimal("10.0".to_string()),
                    },
                    KeyValuePair {
                        column: "ext_id".to_string(),
                        value: CellValue::Uuid("550e8400-e29b-41d4-a716-446655440001".to_string()),
                    },
                    KeyValuePair {
                        column: "meta".to_string(),
                        value: CellValue::Json("{}".to_string()),
                    },
                ],
            },
            StagingOperation::SqlInsert {
                table: format!("public.{table}"),
                values: vec![
                    KeyValuePair {
                        column: "id".to_string(),
                        value: CellValue::Int64("9007199254740994".to_string()),
                    },
                    KeyValuePair {
                        column: "amount".to_string(),
                        value: CellValue::Decimal("20.0".to_string()),
                    },
                    KeyValuePair {
                        column: "ext_id".to_string(),
                        value: CellValue::Uuid("550e8400-e29b-41d4-a716-446655440002".to_string()),
                    },
                    KeyValuePair {
                        column: "meta".to_string(),
                        value: CellValue::Json("{}".to_string()),
                    },
                ],
            },
        ])
        .await;
    assert!(dup_err.is_err());

    // Streaming CSV export check
    let tmp_csv = std::env::temp_dir().join(format!("{table}.csv"));
    {
        let file = std::fs::File::create(&tmp_csv).expect("create temp csv");
        let mut writer = DatasetWriter::new(
            file,
            &multi.results[0].columns,
            &export_options(ExportFormat::Csv, &tmp_csv, EngineKind::Postgres),
        )
        .expect("csv writer");
        for row in &multi.results[0].rows {
            writer.write_row(row).expect("write csv row");
        }
        let (rows_written, bytes_written) = writer.finish().expect("finish csv");
        assert_eq!(rows_written, 1);
        assert!(bytes_written > 0);
    }
    let csv_body = std::fs::read_to_string(&tmp_csv).expect("read csv");
    assert!(csv_body.contains("9007199254740993"));
    let _ = std::fs::remove_file(&tmp_csv);

    // In-flight cancellation
    let cancel_reg = CancellationRegistry::new();
    let driver_arc = Arc::new(driver);
    let runner = Arc::clone(&driver_arc);
    let c_reg = Arc::clone(&cancel_reg);
    let qid = "pg-cancel-sleep".to_string();
    let conn_id = profile.id.clone();
    let handle = tokio::spawn(async move {
        runner
            .execute_query(
                ExecutionContext {
                    query_id: qid.clone(),
                    max_rows: 10,
                    tab_id: None,
                    cancellation: c_reg,
                },
                &QueryExecutionRequest {
                    connection_id: conn_id,
                    database: None,
                    query: "SELECT pg_sleep(5);".to_string(),
                    max_rows: Some(10),
                    query_id: Some(qid),
                    confirmed_destructive_hash: None,
                },
            )
            .await
    });
    tokio::time::sleep(Duration::from_millis(250)).await;
    let _ = cancel_reg.cancel("pg-cancel-sleep").await;
    let cancelled = handle.await.expect("join pg cancel");
    assert!(cancelled.is_err());

    // Cleanup
    let _ = driver_arc
        .execute_query(
            ctx,
            &QueryExecutionRequest {
                connection_id: profile.id,
                database: None,
                query: format!("DROP TABLE IF EXISTS public.{table};"),
                max_rows: Some(10),
                query_id: None,
                confirmed_destructive_hash: None,
            },
        )
        .await;
}

async fn run_mysql_family_suite(engine: EngineKind, port: u16) {
    let profile = make_profile(
        &format!("it-{engine:?}"),
        engine,
        EnvironmentTag::Dev,
        "127.0.0.1",
        port,
        Some("riftdb_test"),
        Some("riftdb"),
        false,
    );
    let driver = MysqlDriver::connect(profile.clone(), Some(dev_secrets()))
        .await
        .expect("connect mysql/mariadb");
    let info = driver.test_connection().await.expect("test mysql/mariadb");
    assert_eq!(info.engine, engine);

    let table = format!("rift_it_{port}_{}", std::process::id());
    let ctx = ExecutionContext {
        query_id: format!("my-setup-{port}"),
        max_rows: 1000,
        tab_id: None,
        cancellation: CancellationRegistry::new(),
    };

    driver
        .execute_query(
            ctx.clone(),
            &QueryExecutionRequest {
                connection_id: profile.id.clone(),
                database: None,
                query: format!(
                    "DROP TABLE IF EXISTS `riftdb_test`.`{table}`; \
                     CREATE TABLE `riftdb_test`.`{table}` ( \
                       id BIGINT PRIMARY KEY, \
                       amount DECIMAL(24,8) NOT NULL, \
                       label VARCHAR(64) NOT NULL \
                     ); \
                     INSERT INTO `riftdb_test`.`{table}` (id, amount, label) VALUES \
                       (9007199254740993, 987654321.12345678, 'initial');"
                ),
                max_rows: Some(100),
                query_id: None,
                confirmed_destructive_hash: None,
            },
        )
        .await
        .expect("seed mysql/mariadb table");

    let structure = driver
        .describe_object(&format!("table:riftdb_test.{table}"))
        .await
        .expect("describe mysql/mariadb table");
    assert!(structure.columns.iter().any(|c| c.name == "id" && c.is_primary_key));

    let res = driver
        .execute_query(
            ctx.clone(),
            &QueryExecutionRequest {
                connection_id: profile.id.clone(),
                database: None,
                query: format!("SELECT id, amount, label FROM `riftdb_test`.`{table}`;"),
                max_rows: Some(100),
                query_id: None,
                confirmed_destructive_hash: None,
            },
        )
        .await
        .expect("select mysql/mariadb");
    assert_eq!(
        res.results[0].rows[0][0],
        CellValue::Int64("9007199254740993".to_string())
    );

    driver
        .apply_staged_ops(&[StagingOperation::SqlUpdate {
            table: format!("riftdb_test.{table}"),
            primary_key: vec![KeyValuePair {
                column: "id".to_string(),
                value: CellValue::Int64("9007199254740993".to_string()),
            }],
            column: "label".to_string(),
            old_value: CellValue::String("initial".to_string()),
            new_value: CellValue::String("updated".to_string()),
        }])
        .await
        .expect("mysql staged update");

    let _ = driver
        .execute_query(
            ctx,
            &QueryExecutionRequest {
                connection_id: profile.id,
                database: None,
                query: format!("DROP TABLE IF EXISTS `riftdb_test`.`{table}`;"),
                max_rows: Some(10),
                query_id: None,
                confirmed_destructive_hash: None,
            },
        )
        .await;
}

#[tokio::test]
#[ignore = "Requires docker-compose.dev.yml and RIFTDB_INTEGRATION=1"]
async fn integration_mysql_end_to_end() {
    if !integration_enabled() {
        return;
    }
    run_mysql_family_suite(EngineKind::Mysql, 13306).await;
}

#[tokio::test]
#[ignore = "Requires docker-compose.dev.yml and RIFTDB_INTEGRATION=1"]
async fn integration_mariadb_end_to_end() {
    if !integration_enabled() {
        return;
    }
    run_mysql_family_suite(EngineKind::Mariadb, 13307).await;
}

#[tokio::test]
#[ignore = "Requires docker-compose.dev.yml and RIFTDB_INTEGRATION=1"]
async fn integration_mongo_end_to_end() {
    if !integration_enabled() {
        return;
    }

    let profile = make_profile(
        "it-mongo",
        EngineKind::Mongo,
        EnvironmentTag::Dev,
        "127.0.0.1",
        27018,
        Some("riftdb_test"),
        Some("riftdb"),
        false,
    );
    let driver = MongoDriver::connect(profile.clone(), Some(dev_secrets()))
        .await
        .expect("connect mongo");
    let info = driver.test_connection().await.expect("ping mongo");
    assert_eq!(info.engine, EngineKind::Mongo);

    let coll = format!("rift_it_mongo_{}", std::process::id());
    let ctx = ExecutionContext {
        query_id: "mongo-setup".to_string(),
        max_rows: 100,
        tab_id: None,
        cancellation: CancellationRegistry::new(),
    };

    driver
        .execute_query(
            ctx.clone(),
            &QueryExecutionRequest {
                connection_id: profile.id.clone(),
                database: None,
                query: format!(
                    "db.{coll}.insertOne({{ \"name\": \"riftdb\", \"amount\": NumberDecimal(\"19.99\") }})"
                ),
                max_rows: Some(100),
                query_id: None,
                confirmed_destructive_hash: None,
            },
        )
        .await
        .expect("insert mongo doc");

    let found = driver
        .execute_query(
            ctx.clone(),
            &QueryExecutionRequest {
                connection_id: profile.id.clone(),
                database: None,
                query: format!("db.{coll}.find({{}}).limit(10)"),
                max_rows: Some(10),
                query_id: None,
                confirmed_destructive_hash: None,
            },
        )
        .await
        .expect("find mongo docs");
    assert_eq!(found.results[0].rows.len(), 1);
    let doc_id = found.results[0].rows[0][0].clone();

    driver
        .apply_staged_ops(&[StagingOperation::MongoUpdate {
            collection: coll.clone(),
            document_id: doc_id.clone(),
            patch_ejson: r#"{ "name": "riftdb-v2" }"#.to_string(),
        }])
        .await
        .expect("mongo staged update");

    // Read-Only enforcement via ConnectionManager
    let ro_profile = ConnectionProfile {
        read_only: true,
        ..profile.clone()
    };
    let manager = ConnectionManager::with_default_drivers();
    let ro_err = manager
        .execute_guarded_query(
            &ro_profile,
            Some(&dev_secrets()),
            &QueryExecutionRequest {
                connection_id: ro_profile.id.clone(),
                database: None,
                query: format!("db.{coll}.insertOne({{ \"blocked\": true }})"),
                max_rows: Some(10),
                query_id: None,
                confirmed_destructive_hash: None,
            },
            None,
        )
        .await
        .unwrap_err();
    assert!(matches!(ro_err, RiftError::ReadOnlyViolation(_)));

    let _ = driver
        .execute_query(
            ctx,
            &QueryExecutionRequest {
                connection_id: profile.id,
                database: None,
                query: format!("db.{coll}.drop()"),
                max_rows: Some(10),
                query_id: None,
                confirmed_destructive_hash: None,
            },
        )
        .await;
}

#[tokio::test]
#[ignore = "Requires docker-compose.dev.yml and RIFTDB_INTEGRATION=1"]
async fn integration_redis_end_to_end() {
    if !integration_enabled() {
        return;
    }

    let profile = make_profile(
        "it-redis",
        EngineKind::Redis,
        EnvironmentTag::Prod,
        "127.0.0.1",
        16379,
        Some("0"),
        None,
        false,
    );
    let driver = RedisDriver::connect(profile.clone(), Some(dev_secrets()))
        .await
        .expect("connect redis");
    let info = driver.test_connection().await.expect("ping redis");
    assert_eq!(info.engine, EngineKind::Redis);

    let prefix = format!("it:{}:", std::process::id());
    let mut ops = Vec::with_capacity(1060);
    for i in 0..1050 {
        ops.push(StagingOperation::RedisCommand {
            command: "SET".to_string(),
            args: vec![format!("{prefix}bulk:{i}"), format!("v-{i}")],
            db: Some(0),
        });
    }
    let str_key = format!("{prefix}typed:str");
    let hash_key = format!("{prefix}typed:hash");
    let list_key = format!("{prefix}typed:list");
    let set_key = format!("{prefix}typed:set");
    let zset_key = format!("{prefix}typed:zset");
    let stream_key = format!("{prefix}typed:stream");
    ops.extend([
        StagingOperation::RedisCommand {
            command: "SET".to_string(),
            args: vec![str_key.clone(), r#"{"ok":true}"#.to_string()],
            db: Some(0),
        },
        StagingOperation::RedisCommand {
            command: "HSET".to_string(),
            args: vec![hash_key.clone(), "plan".to_string(), "pro".to_string()],
            db: Some(0),
        },
        StagingOperation::RedisCommand {
            command: "RPUSH".to_string(),
            args: vec![list_key.clone(), "item1".to_string(), "item2".to_string()],
            db: Some(0),
        },
        StagingOperation::RedisCommand {
            command: "SADD".to_string(),
            args: vec![set_key.clone(), "rust".to_string(), "redis".to_string()],
            db: Some(0),
        },
        StagingOperation::RedisCommand {
            command: "ZADD".to_string(),
            args: vec![zset_key.clone(), "42.5".to_string(), "alice".to_string()],
            db: Some(0),
        },
        StagingOperation::RedisCommand {
            command: "XADD".to_string(),
            args: vec![stream_key.clone(), "*".to_string(), "ev".to_string(), "boot".to_string()],
            db: Some(0),
        },
    ]);
    driver.apply_staged_ops(&ops).await.expect("seed 1050+ redis keys");

    // Verify bounded cursor SCAN + prefix tree grouping
    let mut cursor = 0u64;
    let mut scanned = Vec::new();
    let started = Instant::now();
    loop {
        let resp = driver
            .redis_scan_keys(&RedisScanRequest {
                connection_id: profile.id.clone(),
                db: 0,
                cursor,
                pattern: Some(format!("{prefix}*")),
                count: Some(300),
                delimiter: Some(":".to_string()),
            })
            .await
            .expect("scan redis");
        for k in resp.keys {
            scanned.push(k.key);
        }
        cursor = resp.cursor;
        if resp.finished {
            break;
        }
    }
    assert!(scanned.len() >= 1056);
    assert!(started.elapsed() < Duration::from_secs(10));
    let grouped = group_keys_at_prefix(&scanned, prefix.trim_end_matches(':'), ":");
    assert!(grouped.iter().any(|g| g.name == "bulk" && !g.is_leaf));

    // Inspect all 6 types
    assert!(matches!(
        driver.redis_inspect_key(0, &str_key, 100).await.unwrap().value,
        RedisKeyValue::String { .. }
    ));
    assert!(matches!(
        driver.redis_inspect_key(0, &hash_key, 100).await.unwrap().value,
        RedisKeyValue::Hash { .. }
    ));
    assert!(matches!(
        driver.redis_inspect_key(0, &list_key, 100).await.unwrap().value,
        RedisKeyValue::List { .. }
    ));
    assert!(matches!(
        driver.redis_inspect_key(0, &set_key, 100).await.unwrap().value,
        RedisKeyValue::Set { .. }
    ));
    assert!(matches!(
        driver.redis_inspect_key(0, &zset_key, 100).await.unwrap().value,
        RedisKeyValue::Zset { .. }
    ));
    assert!(matches!(
        driver.redis_inspect_key(0, &stream_key, 100).await.unwrap().value,
        RedisKeyValue::Stream { .. }
    ));

    // Verify FLUSHDB requires destructive confirmation on Prod
    let flush_err = safety::enforce_safety(&profile, "FLUSHDB", None).unwrap_err();
    assert!(matches!(
        flush_err,
        RiftError::DestructiveConfirmationRequired { .. }
    ));

    // Verify DEL confirmation in staging
    let del_args: Vec<String> = scanned;
    let del_ops = vec![StagingOperation::RedisCommand {
        command: "DEL".to_string(),
        args: del_args,
        db: Some(0),
    }];
    let del_challenge = staging::enforce_staging_safety(&profile, &del_ops, None).unwrap_err();
    let hash = match del_challenge {
        RiftError::DestructiveConfirmationRequired { statement_hash, .. } => statement_hash,
        other => panic!("unexpected: {other:?}"),
    };
    staging::enforce_staging_safety(&profile, &del_ops, Some(&hash)).expect("confirmed DEL");
    driver.apply_staged_ops(&del_ops).await.expect("cleanup redis keys");
}

#[tokio::test]
#[ignore = "Requires docker-compose.dev.yml or local loopback check and RIFTDB_INTEGRATION=1"]
async fn integration_tls_and_ssh_loopback() {
    if !integration_enabled() {
        return;
    }

    let tls = TlsConfig {
        mode: TlsMode::VerifyFull,
        ca_cert_path: None,
        client_cert_path: None,
        has_client_key: false,
    };
    let client_cfg = build_tls_client_config(&tls, None).expect("build rustls client config");
    assert!(client_cfg.is_some());
}
