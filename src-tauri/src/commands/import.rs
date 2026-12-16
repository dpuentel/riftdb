use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::{Emitter, State};

use crate::error::{RiftError, RiftResult};
use crate::import::{
    preview_file, ImportPreviewRequest, ImportPreviewResponse, ImportProgressEvent, ImportRequest,
    ImportSummary,
};
use crate::safety;
use crate::state::AppState;

const IMPORT_PROGRESS_EVENT: &str = "import:progress";

fn emit_progress(app: &tauri::AppHandle, event: ImportProgressEvent) {
    let _ = app.emit(IMPORT_PROGRESS_EVENT, event);
}

#[tauri::command(rename_all = "snake_case")]
pub fn preview_import_file(request: ImportPreviewRequest) -> RiftResult<ImportPreviewResponse> {
    preview_file(&request)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn import_dataset(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    request: ImportRequest,
) -> RiftResult<ImportSummary> {
    let profile = state.store.get_connection(&request.connection_id)?;

    safety::enforce_import_safety(
        &profile,
        &request.target_object,
        request.format.as_str(),
        request.confirmed_destructive_hash.as_deref(),
    )?;

    let import_id = request
        .import_id
        .clone()
        .filter(|id| !id.trim().is_empty())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

    let cancel_key = format!("import:{import_id}");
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

    let app_clone = app.clone();
    let import_id_clone = import_id.clone();
    let last_emit = Arc::new(std::sync::Mutex::new(Instant::now() - Duration::from_secs(1)));

    let progress_cb: Box<dyn Fn(u64, u64, u64, u64, u64) + Send + Sync> = Box::new(
        move |rows_processed, rows_inserted, rows_skipped, bytes_read, total_bytes| {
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
                emit_progress(
                    &app_clone,
                    ImportProgressEvent {
                        import_id: import_id_clone.clone(),
                        rows_processed,
                        rows_inserted,
                        rows_skipped,
                        bytes_read,
                        total_bytes,
                        done: false,
                        cancelled: false,
                    },
                );
            }
        },
    );

    match driver
        .execute_bulk_import(&request, &import_id, Arc::clone(&cancel_flag), progress_cb)
        .await
    {
        Ok(summary) => {
            emit_progress(
                &app,
                ImportProgressEvent {
                    import_id: summary.import_id.clone(),
                    rows_processed: summary.rows_processed,
                    rows_inserted: summary.rows_inserted,
                    rows_skipped: summary.rows_skipped,
                    bytes_read: 0,
                    total_bytes: 0,
                    done: true,
                    cancelled: false,
                },
            );
            Ok(summary)
        }
        Err(err) => {
            let is_cancelled = matches!(err, RiftError::QueryCancelled(_));
            emit_progress(
                &app,
                ImportProgressEvent {
                    import_id,
                    rows_processed: 0,
                    rows_inserted: 0,
                    rows_skipped: 0,
                    bytes_read: 0,
                    total_bytes: 0,
                    done: true,
                    cancelled: is_cancelled,
                },
            );
            Err(err)
        }
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn cancel_import(state: State<'_, AppState>, import_id: String) -> RiftResult<bool> {
    let key = format!("import:{}", import_id.trim());
    state.connections.cancel_query(&key).await
}
