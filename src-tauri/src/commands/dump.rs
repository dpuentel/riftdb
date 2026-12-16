use std::collections::HashSet;
use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::Value as JsonValue;
use tauri::{Emitter, State};

use crate::drivers::ExecutionContext;
use crate::dump::{
    inspect_dump_file as inspect_dump_impl, open_dump_writer, order_tables_by_fk_dependencies,
    write_mongo_collection_rows, write_sql_dump_footer, write_sql_dump_header,
    write_sql_table_rows, write_sql_table_schema, DumpContentMode, DumpInspectRequest,
    DumpInspectResponse, DumpKind, DumpProgressEvent, DumpRequest, DumpSummary,
    RestoreDumpRequest, RestoreProgressEvent, RestoreSummary,
};
use crate::error::{RiftError, RiftResult};
use crate::import::{
    open_buffered_maybe_gzip, ImportErrorPolicy, ImportFormat, ImportLineError, ImportRequest,
    MAX_REPORTED_ERRORS,
};
use crate::models::{EngineKind, QueryExecutionRequest, SchemaNodeKind, TablePageRequest};
use crate::safety;
use crate::state::AppState;

const DUMP_PROGRESS_EVENT: &str = "dump:progress";
const RESTORE_PROGRESS_EVENT: &str = "restore:progress";

#[tauri::command(rename_all = "snake_case")]
pub fn inspect_dump_file(request: DumpInspectRequest) -> RiftResult<DumpInspectResponse> {
    inspect_dump_impl(&request)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn dump_database(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    request: DumpRequest,
) -> RiftResult<DumpSummary> {
    let profile = state.store.get_connection(&request.connection_id)?;
    if !matches!(
        profile.engine,
        EngineKind::Postgres | EngineKind::Mysql | EngineKind::Mariadb | EngineKind::Mongo
    ) {
        return Err(RiftError::Unsupported(format!(
            "Database/table dump is supported for PostgreSQL, MySQL, MariaDB, and MongoDB (got {:?}).",
            profile.engine
        )));
    }

    let dump_id = request
        .dump_id
        .clone()
        .filter(|id| !id.trim().is_empty())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

    let cancel_key = format!("dump:{dump_id}");
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let cancel_flag_handle = Arc::clone(&cancel_flag);
    let _cancel_guard = state.connections.cancellation_registry().register(
        cancel_key,
        Box::new(move || {
            Box::pin(async move {
                cancel_flag_handle.store(true, Ordering::SeqCst);
                Ok(())
            })
        }),
    );

    let bundle = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };

    let started = Instant::now();
    let batch_size = request.batch_size.unwrap_or(500).clamp(50, 5_000);
    let selected_filter: HashSet<String> = request
        .tables
        .iter()
        .map(|t| t.trim().to_ascii_lowercase())
        .filter(|t| !t.is_empty())
        .collect();

    let (mut writer, bytes_counter) = open_dump_writer(&request.output_path, request.compress_gzip)?;
    let mut total_rows: u64 = 0;
    let mut tables_dumped: usize = 0;

    let emit = |tables_done: usize,
                total_tables: usize,
                current_table: Option<String>,
                rows_written: u64,
                done: bool,
                cancelled: bool| {
        let _ = app.emit(
            DUMP_PROGRESS_EVENT,
            DumpProgressEvent {
                dump_id: dump_id.clone(),
                tables_done,
                total_tables,
                current_table,
                rows_written,
                bytes_written: bytes_counter.load(Ordering::Relaxed),
                done,
                cancelled,
            },
        );
    };

    if profile.engine == EngineKind::Mongo {
        let driver = state
            .connections
            .get_or_connect(&profile, bundle.as_ref(), None)
            .await?;
        let nodes = driver.list_schema_nodes(None).await?;
        let collections: Vec<_> = nodes
            .into_iter()
            .filter(|n| n.kind == SchemaNodeKind::Collection)
            .filter(|n| {
                selected_filter.is_empty()
                    || selected_filter.contains(&n.name.to_ascii_lowercase())
                    || selected_filter.contains(&n.id.to_ascii_lowercase())
            })
            .collect();
        let total_tables = collections.len();

        for (idx, col) in collections.iter().enumerate() {
            if cancel_flag.load(Ordering::SeqCst) {
                drop(writer);
                let _ = std::fs::remove_file(&request.output_path);
                emit(idx, total_tables, Some(col.name.clone()), total_rows, true, true);
                return Err(RiftError::QueryCancelled(
                    "Database dump cancelled by user.".to_string(),
                ));
            }

            emit(idx, total_tables, Some(col.name.clone()), total_rows, false, false);
            let mut page: u64 = 0;
            loop {
                if cancel_flag.load(Ordering::SeqCst) {
                    drop(writer);
                    let _ = std::fs::remove_file(&request.output_path);
                    emit(idx, total_tables, Some(col.name.clone()), total_rows, true, true);
                    return Err(RiftError::QueryCancelled(
                        "Database dump cancelled by user.".to_string(),
                    ));
                }
                let result = driver
                    .fetch_table_page(
                        ExecutionContext {
                            query_id: format!("dump-{dump_id}-{idx}-{page}"),
                            max_rows: batch_size,
                            tab_id: None,
                            cancellation: state.connections.cancellation_registry(),
                        },
                        &TablePageRequest {
                            connection_id: profile.id.clone(),
                            object_id: col.id.clone(),
                            page,
                            page_size: batch_size,
                            sort_column: None,
                            sort_direction: None,
                            filter: None,
                        },
                    )
                    .await?;

                let batch_count = result.rows.len() as u64;
                if batch_count > 0 {
                    write_mongo_collection_rows(&mut writer, &col.name, &result.columns, &result.rows)
                        .map_err(|e| RiftError::Storage(format!("Failed writing dump: {e}")))?;
                    total_rows += batch_count;
                }
                if !result.truncated || batch_count == 0 {
                    break;
                }
                page += 1;
            }
            tables_dumped += 1;
            emit(tables_dumped, total_tables, Some(col.name.clone()), total_rows, false, false);
        }

        writer
            .flush()
            .map_err(|e| RiftError::Storage(format!("Failed flushing dump output: {e}")))?;
        drop(writer);
        let bytes_written = std::fs::metadata(&request.output_path)
            .map(|m| m.len())
            .unwrap_or_else(|_| bytes_counter.load(Ordering::Relaxed));
        emit(tables_dumped, total_tables, None, total_rows, true, false);

        return Ok(DumpSummary {
            dump_id,
            output_path: request.output_path,
            tables_dumped,
            rows_written: total_rows,
            bytes_written,
            compressed: request.compress_gzip,
            duration_ms: started.elapsed().as_millis() as u64,
        });
    }

    let graph = state
        .connections
        .introspect_schema_graph(&profile, bundle.as_ref(), request.schema_name.as_deref())
        .await?;

    let filtered_tables: Vec<_> = graph
        .tables
        .iter()
        .filter(|t| {
            selected_filter.is_empty()
                || selected_filter.contains(&t.name.to_ascii_lowercase())
                || selected_filter.contains(&t.object_id.to_ascii_lowercase())
        })
        .cloned()
        .collect();

    let ordered_tables = order_tables_by_fk_dependencies(&graph.schema_name, &filtered_tables);
    let total_tables = ordered_tables.len();

    write_sql_dump_header(
        &mut writer,
        profile.engine,
        &graph.schema_name,
        request.content_mode,
        request.wrap_transaction,
    )
    .map_err(|e| RiftError::Storage(format!("Failed writing SQL dump header: {e}")))?;

    if matches!(
        request.content_mode,
        DumpContentMode::SchemaAndData | DumpContentMode::SchemaOnly
    ) {
        for tbl in &ordered_tables {
            if cancel_flag.load(Ordering::SeqCst) {
                drop(writer);
                let _ = std::fs::remove_file(&request.output_path);
                emit(0, total_tables, Some(tbl.name.clone()), total_rows, true, true);
                return Err(RiftError::QueryCancelled(
                    "Database dump cancelled by user.".to_string(),
                ));
            }
            write_sql_table_schema(
                &mut writer,
                profile.engine,
                &graph.schema_name,
                tbl,
                request.include_drop,
            )
            .map_err(|e| RiftError::Storage(format!("Failed writing table DDL: {e}")))?;
        }
    }

    if matches!(
        request.content_mode,
        DumpContentMode::SchemaAndData | DumpContentMode::DataOnly
    ) {
        let driver = state
            .connections
            .get_or_connect(&profile, bundle.as_ref(), None)
            .await?;

        let mut last_emit = Instant::now() - Duration::from_secs(1);

        for (idx, tbl) in ordered_tables.iter().enumerate() {
            if cancel_flag.load(Ordering::SeqCst) {
                drop(writer);
                let _ = std::fs::remove_file(&request.output_path);
                emit(idx, total_tables, Some(tbl.name.clone()), total_rows, true, true);
                return Err(RiftError::QueryCancelled(
                    "Database dump cancelled by user.".to_string(),
                ));
            }

            let mut page: u64 = 0;
            loop {
                if cancel_flag.load(Ordering::SeqCst) {
                    drop(writer);
                    let _ = std::fs::remove_file(&request.output_path);
                    emit(idx, total_tables, Some(tbl.name.clone()), total_rows, true, true);
                    return Err(RiftError::QueryCancelled(
                        "Database dump cancelled by user.".to_string(),
                    ));
                }

                let result = driver
                    .fetch_table_page(
                        ExecutionContext {
                            query_id: format!("dump-{dump_id}-{idx}-{page}"),
                            max_rows: batch_size,
                            tab_id: None,
                            cancellation: state.connections.cancellation_registry(),
                        },
                        &TablePageRequest {
                            connection_id: profile.id.clone(),
                            object_id: tbl.object_id.clone(),
                            page,
                            page_size: batch_size,
                            sort_column: None,
                            sort_direction: None,
                            filter: None,
                        },
                    )
                    .await?;

                let batch_count = result.rows.len() as u64;
                if batch_count > 0 {
                    write_sql_table_rows(
                        &mut writer,
                        profile.engine,
                        &graph.schema_name,
                        &tbl.name,
                        &result.columns,
                        &result.rows,
                    )
                    .map_err(|e| RiftError::Storage(format!("Failed writing table rows: {e}")))?;
                    total_rows += batch_count;
                }

                if last_emit.elapsed() >= Duration::from_millis(200) {
                    last_emit = Instant::now();
                    emit(idx, total_tables, Some(tbl.name.clone()), total_rows, false, false);
                }

                if !result.truncated || batch_count == 0 {
                    break;
                }
                page += 1;
            }
            tables_dumped += 1;
            emit(tables_dumped, total_tables, Some(tbl.name.clone()), total_rows, false, false);
        }
    } else {
        tables_dumped = total_tables;
    }

    write_sql_dump_footer(&mut writer, profile.engine, request.wrap_transaction)
        .map_err(|e| RiftError::Storage(format!("Failed writing SQL dump footer: {e}")))?;
    writer
        .flush()
        .map_err(|e| RiftError::Storage(format!("Failed flushing dump output: {e}")))?;
    drop(writer);

    let bytes_written = std::fs::metadata(&request.output_path)
        .map(|m| m.len())
        .unwrap_or_else(|_| bytes_counter.load(Ordering::Relaxed));
    emit(tables_dumped, total_tables, None, total_rows, true, false);

    Ok(DumpSummary {
        dump_id,
        output_path: request.output_path,
        tables_dumped,
        rows_written: total_rows,
        bytes_written,
        compressed: request.compress_gzip,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn cancel_dump(state: State<'_, AppState>, dump_id: String) -> RiftResult<bool> {
    state
        .connections
        .cancellation_registry()
        .cancel(&format!("dump:{dump_id}"))
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn restore_dump(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    request: RestoreDumpRequest,
) -> RiftResult<RestoreSummary> {
    let profile = state.store.get_connection(&request.connection_id)?;
    let inspected = inspect_dump_impl(&DumpInspectRequest {
        file_path: request.file_path.clone(),
        max_preview_statements: Some(5),
    })?;

    safety::enforce_restore_safety(
        &profile,
        &request.file_path,
        inspected.has_destructive_statements,
        request.confirmed_destructive_hash.as_deref(),
    )?;

    if profile.engine != EngineKind::Mongo && inspected.detected_kind == DumpKind::MongoArchive {
        return Err(RiftError::Unsupported(
            "NDJSON/JSON MongoDB archives can only be restored into MongoDB connections."
                .to_string(),
        ));
    }
    if profile.engine == EngineKind::Mongo && inspected.detected_kind == DumpKind::Sql {
        return Err(RiftError::Unsupported(
            "SQL dump files cannot be restored into MongoDB connections.".to_string(),
        ));
    }

    let restore_id = request
        .restore_id
        .clone()
        .filter(|id| !id.trim().is_empty())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

    let cancel_key = format!("restore:{restore_id}");
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let cancel_flag_handle = Arc::clone(&cancel_flag);
    let _cancel_guard = state.connections.cancellation_registry().register(
        cancel_key,
        Box::new(move || {
            Box::pin(async move {
                cancel_flag_handle.store(true, Ordering::SeqCst);
                Ok(())
            })
        }),
    );

    let bundle = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };

    let driver = state
        .connections
        .get_or_connect(&profile, bundle.as_ref(), None)
        .await?;

    if profile.engine == EngineKind::Mongo {
        let started = Instant::now();
        let (total_bytes, _is_gz, mut reader) = open_buffered_maybe_gzip(&request.file_path)?;
        let mut line_num: u64 = 0;
        let mut executed: u64 = 0;
        let mut failed: u64 = 0;
        let mut errors: Vec<ImportLineError> = Vec::new();
        let mut truncated_errors: usize = 0;
        let mut buf = String::new();

        loop {
            if cancel_flag.load(Ordering::SeqCst) {
                let _ = app.emit(
                    RESTORE_PROGRESS_EVENT,
                    RestoreProgressEvent {
                        restore_id: restore_id.clone(),
                        statements_executed: executed,
                        statements_failed: failed,
                        bytes_read: 0,
                        total_bytes,
                        done: true,
                        cancelled: true,
                    },
                );
                return Err(RiftError::QueryCancelled(
                    "Dump restore cancelled by user.".to_string(),
                ));
            }
            buf.clear();
            let n = reader.read_line(&mut buf).map_err(|e| {
                RiftError::Storage(format!("Failed reading MongoDB dump: {e}"))
            })?;
            if n == 0 {
                break;
            }
            line_num += 1;
            let trimmed = buf.trim();
            if trimmed.is_empty() {
                continue;
            }

            let val: JsonValue = match serde_json::from_str(trimmed) {
                Ok(v) => v,
                Err(e) => {
                    if request.error_policy == ImportErrorPolicy::StopRollback {
                        return Err(RiftError::Validation(format!("Line {line_num}: {e}")));
                    }
                    failed += 1;
                    if errors.len() < MAX_REPORTED_ERRORS {
                        errors.push(ImportLineError {
                            line_number: line_num,
                            message: e.to_string(),
                        });
                    } else {
                        truncated_errors += 1;
                    }
                    continue;
                }
            };

            let (collection, doc_json) = if let (Some(col), Some(doc)) = (
                val.get("collection").and_then(|v| v.as_str()),
                val.get("document"),
            ) {
                (col.to_string(), doc.to_string())
            } else {
                let fallback_col = request
                    .database
                    .clone()
                    .unwrap_or_else(|| "restored_docs".to_string());
                (fallback_col, val.to_string())
            };

            let mql = format!("db.getCollection({:?}).insertOne({doc_json})", collection);
            match driver
                .execute_query(
                    ExecutionContext {
                        query_id: format!("restore-{restore_id}-{line_num}"),
                        max_rows: 1,
                        tab_id: None,
                        cancellation: state.connections.cancellation_registry(),
                    },
                    &QueryExecutionRequest {
                        connection_id: profile.id.clone(),
                        database: request.database.clone(),
                        query: mql,
                        max_rows: Some(1),
                        query_id: None,
                        confirmed_destructive_hash: request.confirmed_destructive_hash.clone(),
                    },
                )
                .await
            {
                Ok(_) => executed += 1,
                Err(err) => {
                    if request.error_policy == ImportErrorPolicy::StopRollback {
                        return Err(err);
                    }
                    failed += 1;
                    if errors.len() < MAX_REPORTED_ERRORS {
                        errors.push(ImportLineError {
                            line_number: line_num,
                            message: err.to_string(),
                        });
                    } else {
                        truncated_errors += 1;
                    }
                }
            }
        }

        let _ = app.emit(
            RESTORE_PROGRESS_EVENT,
            RestoreProgressEvent {
                restore_id: restore_id.clone(),
                statements_executed: executed,
                statements_failed: failed,
                bytes_read: total_bytes,
                total_bytes,
                done: true,
                cancelled: false,
            },
        );

        return Ok(RestoreSummary {
            restore_id,
            statements_executed: executed,
            statements_failed: failed,
            duration_ms: started.elapsed().as_millis() as u64,
            rolled_back: false,
            errors,
            truncated_errors,
        });
    }

    let import_req = ImportRequest {
        import_id: Some(restore_id.clone()),
        connection_id: request.connection_id.clone(),
        database: request.database.clone(),
        target_object: String::new(),
        file_path: request.file_path.clone(),
        format: ImportFormat::Sql,
        csv_delimiter: None,
        csv_has_header: None,
        mappings: Vec::new(),
        batch_size: Some(500),
        error_policy: request.error_policy,
        confirmed_destructive_hash: request.confirmed_destructive_hash.clone(),
    };

    let app_clone = app.clone();
    let restore_id_clone = restore_id.clone();
    let last_emit = Arc::new(std::sync::Mutex::new(Instant::now() - Duration::from_secs(1)));

    let progress_cb: Box<dyn Fn(u64, u64, u64, u64, u64) + Send + Sync> = Box::new(
        move |_processed, inserted, skipped, bytes_read, total_bytes| {
            let should_emit = if let Ok(mut guard) = last_emit.lock() {
                if guard.elapsed() >= Duration::from_millis(200) {
                    *guard = Instant::now();
                    true
                } else {
                    false
                }
            } else {
                true
            };
            if should_emit {
                let _ = app_clone.emit(
                    RESTORE_PROGRESS_EVENT,
                    RestoreProgressEvent {
                        restore_id: restore_id_clone.clone(),
                        statements_executed: inserted,
                        statements_failed: skipped,
                        bytes_read,
                        total_bytes,
                        done: false,
                        cancelled: false,
                    },
                );
            }
        },
    );

    let outcome = driver
        .execute_bulk_import(
            &import_req,
            &restore_id,
            Arc::clone(&cancel_flag),
            progress_cb,
        )
        .await;

    match outcome {
        Ok(summary) => {
            let _ = app.emit(
                RESTORE_PROGRESS_EVENT,
                RestoreProgressEvent {
                    restore_id: summary.import_id.clone(),
                    statements_executed: summary.rows_inserted,
                    statements_failed: summary.rows_skipped,
                    bytes_read: inspected.file_size_bytes,
                    total_bytes: inspected.file_size_bytes,
                    done: true,
                    cancelled: false,
                },
            );
            Ok(RestoreSummary {
                restore_id: summary.import_id,
                statements_executed: summary.rows_inserted,
                statements_failed: summary.rows_skipped,
                duration_ms: summary.duration_ms,
                rolled_back: summary.rolled_back,
                errors: summary.errors,
                truncated_errors: summary.truncated_errors,
            })
        }
        Err(err) => {
            let cancelled = matches!(err, RiftError::QueryCancelled(_));
            let _ = app.emit(
                RESTORE_PROGRESS_EVENT,
                RestoreProgressEvent {
                    restore_id,
                    statements_executed: 0,
                    statements_failed: 0,
                    bytes_read: 0,
                    total_bytes: inspected.file_size_bytes,
                    done: true,
                    cancelled,
                },
            );
            Err(err)
        }
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn cancel_restore(state: State<'_, AppState>, restore_id: String) -> RiftResult<bool> {
    state
        .connections
        .cancellation_registry()
        .cancel(&format!("restore:{restore_id}"))
        .await
}
