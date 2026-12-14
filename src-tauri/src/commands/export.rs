use std::fs::{self, File};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use tauri::{Emitter, State};

use crate::drivers::ExecutionContext;
use crate::error::{RiftError, RiftResult};
use crate::export::{
    stream_row_iter, DatasetWriter, ExportProgressEvent, ExportRequest, ExportSource, ExportSummary,
};
use crate::models::{QueryExecutionRequest, TablePageRequest};
use crate::state::AppState;

const EXPORT_PROGRESS_EVENT: &str = "export:progress";
const EXPORT_TABLE_PAGE_SIZE: usize = 2000;

fn emit_progress(
    app: &tauri::AppHandle,
    export_id: &str,
    rows_written: u64,
    bytes_written: u64,
    done: bool,
    cancelled: bool,
) {
    let _ = app.emit(
        EXPORT_PROGRESS_EVENT,
        ExportProgressEvent {
            export_id: export_id.to_string(),
            rows_written,
            bytes_written,
            done,
            cancelled,
        },
    );
}

#[tauri::command(rename_all = "snake_case")]
pub async fn export_dataset(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    request: ExportRequest,
) -> RiftResult<ExportSummary> {
    let output_path_trimmed = request.options.output_path.trim().to_string();
    if output_path_trimmed.is_empty() {
        return Err(RiftError::Validation(
            "Output file path cannot be empty.".to_string(),
        ));
    }

    let export_id = request
        .export_id
        .clone()
        .filter(|id| !id.trim().is_empty())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

    let cancel_key = format!("export:{export_id}");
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

    let out_path = Path::new(&output_path_trimmed);
    if let Some(parent) = out_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| {
                RiftError::Storage(format!("Failed creating export directory: {e}"))
            })?;
        }
    }

    let started = Instant::now();
    let outcome = run_export_to_path(&app, &state, &export_id, &request, out_path, &cancel_flag).await;

    match outcome {
        Ok((rows_written, bytes_written)) => {
            emit_progress(&app, &export_id, rows_written, bytes_written, true, false);
            Ok(ExportSummary {
                export_id,
                output_path: output_path_trimmed,
                rows_written,
                bytes_written,
                duration_ms: started.elapsed().as_millis() as u64,
            })
        }
        Err(err) => {
            let _ = fs::remove_file(out_path);
            let is_cancelled = matches!(err, RiftError::QueryCancelled(_));
            emit_progress(&app, &export_id, 0, 0, true, is_cancelled);
            Err(err)
        }
    }
}

async fn run_export_to_path(
    app: &tauri::AppHandle,
    state: &AppState,
    export_id: &str,
    request: &ExportRequest,
    out_path: &Path,
    cancel_flag: &AtomicBool,
) -> RiftResult<(u64, u64)> {
    let mut last_emitted_rows = 0_u64;

    match &request.source {
        ExportSource::Rows { columns, rows } => {
            let file = File::create(out_path)
                .map_err(|e| RiftError::Storage(format!("Failed creating export file: {e}")))?;
            stream_row_iter(
                file,
                columns,
                &request.options,
                rows.iter(),
                cancel_flag,
                |rows_written, bytes_written| {
                    if rows_written >= last_emitted_rows + 1000 {
                        last_emitted_rows = rows_written;
                        emit_progress(app, export_id, rows_written, bytes_written, false, false);
                    }
                },
            )
        }
        ExportSource::Query {
            connection_id,
            database,
            query,
            max_rows,
        } => {
            let profile = state.store.get_connection(connection_id)?;
            let bundle = match profile.secret_ref.as_deref() {
                Some(secret_ref) => state.secrets.get(secret_ref)?,
                None => None,
            };
            let exec_req = QueryExecutionRequest {
                connection_id: connection_id.clone(),
                database: database.clone(),
                query: query.clone(),
                max_rows: Some(max_rows.unwrap_or(100_000)),
                query_id: Some(format!("export-q:{export_id}")),
                confirmed_destructive_hash: None,
            };
            let response = state
                .connections
                .execute_guarded_query(&profile, bundle.as_ref(), &exec_req, None)
                .await?;

            if cancel_flag.load(Ordering::Relaxed) {
                return Err(RiftError::QueryCancelled(
                    "Export cancelled by user.".to_string(),
                ));
            }

            let target = response
                .results
                .iter()
                .find(|r| !r.columns.is_empty())
                .or_else(|| response.results.first())
                .ok_or_else(|| {
                    RiftError::Validation("Query returned no result sets to export.".to_string())
                })?;

            let file = File::create(out_path)
                .map_err(|e| RiftError::Storage(format!("Failed creating export file: {e}")))?;
            stream_row_iter(
                file,
                &target.columns,
                &request.options,
                target.rows.iter(),
                cancel_flag,
                |rows_written, bytes_written| {
                    if rows_written >= last_emitted_rows + 1000 {
                        last_emitted_rows = rows_written;
                        emit_progress(app, export_id, rows_written, bytes_written, false, false);
                    }
                },
            )
        }
        ExportSource::Table {
            connection_id,
            object_id,
            sort_column,
            sort_direction,
            filter,
        } => {
            let profile = state.store.get_connection(connection_id)?;
            let bundle = match profile.secret_ref.as_deref() {
                Some(secret_ref) => state.secrets.get(secret_ref)?,
                None => None,
            };
            let driver = state
                .connections
                .get_or_connect(&profile, bundle.as_ref(), None)
                .await?;

            let mut writer: Option<DatasetWriter<File>> = None;
            let mut page = 0_u64;

            loop {
                if cancel_flag.load(Ordering::Relaxed) {
                    drop(writer);
                    return Err(RiftError::QueryCancelled(
                        "Export cancelled by user.".to_string(),
                    ));
                }

                let ctx = ExecutionContext {
                    query_id: format!("export-t:{export_id}:p{page}"),
                    max_rows: EXPORT_TABLE_PAGE_SIZE,
                    tab_id: None,
                    cancellation: state.connections.cancellation_registry(),
                };
                let page_req = TablePageRequest {
                    connection_id: connection_id.clone(),
                    object_id: object_id.clone(),
                    page,
                    page_size: EXPORT_TABLE_PAGE_SIZE,
                    sort_column: sort_column.clone(),
                    sort_direction: *sort_direction,
                    filter: filter.clone(),
                };
                let result = driver.fetch_table_page(ctx, &page_req).await?;

                if writer.is_none() {
                    let file = File::create(out_path).map_err(|e| {
                        RiftError::Storage(format!("Failed creating export file: {e}"))
                    })?;
                    writer = Some(DatasetWriter::new(file, &result.columns, &request.options)?);
                }

                let ds_writer = writer.as_mut().expect("DatasetWriter initialized");
                for (idx, row) in result.rows.iter().enumerate() {
                    if idx % 256 == 0 && cancel_flag.load(Ordering::Relaxed) {
                        drop(writer);
                        return Err(RiftError::QueryCancelled(
                            "Export cancelled by user.".to_string(),
                        ));
                    }
                    ds_writer.write_row(row)?;
                    let count = ds_writer.rows_written();
                    if count >= last_emitted_rows + 1000 {
                        last_emitted_rows = count;
                        emit_progress(app, export_id, count, ds_writer.bytes_written(), false, false);
                    }
                }

                if !result.truncated || result.rows.is_empty() {
                    break;
                }
                page += 1;
            }

            let ds_writer = writer.ok_or_else(|| {
                RiftError::Internal("Export failed to initialize writer.".to_string())
            })?;
            ds_writer.finish()
        }
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn cancel_export(state: State<'_, AppState>, export_id: String) -> RiftResult<bool> {
    let key = format!("export:{export_id}");
    state.connections.cancel_query(&key).await
}
