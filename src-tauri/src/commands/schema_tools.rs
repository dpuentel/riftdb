use std::path::Path;

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use tauri::State;

use crate::error::{RiftError, RiftResult};
use crate::schema_tools::{compute_schema_diff, SchemaDiffRequest, SchemaDiffResult, SchemaGraph};
use crate::state::AppState;

#[tauri::command(rename_all = "snake_case")]
pub async fn introspect_schema_graph(
    state: State<'_, AppState>,
    connection_id: String,
    schema_name: Option<String>,
) -> RiftResult<SchemaGraph> {
    let profile = state.store.get_connection(&connection_id)?;
    let bundle = match profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };

    state
        .connections
        .introspect_schema_graph(&profile, bundle.as_ref(), schema_name.as_deref())
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn compare_schemas(
    state: State<'_, AppState>,
    request: SchemaDiffRequest,
) -> RiftResult<SchemaDiffResult> {
    let source_profile = state.store.get_connection(&request.source.connection_id)?;
    let source_bundle = match source_profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };

    let target_profile = state.store.get_connection(&request.target.connection_id)?;
    let target_bundle = match target_profile.secret_ref.as_deref() {
        Some(secret_ref) => state.secrets.get(secret_ref)?,
        None => None,
    };

    let (source_graph, target_graph) = tokio::try_join!(
        state.connections.introspect_schema_graph(
            &source_profile,
            source_bundle.as_ref(),
            request.source.schema_name.as_deref()
        ),
        state.connections.introspect_schema_graph(
            &target_profile,
            target_bundle.as_ref(),
            request.target.schema_name.as_deref()
        )
    )?;

    Ok(compute_schema_diff(
        &source_graph,
        &target_graph,
        request.dialect,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn write_diagram_export(output_path: String, content_base64: String) -> RiftResult<usize> {
    let trimmed_path = output_path.trim();
    if trimmed_path.is_empty() {
        return Err(RiftError::Validation(
            "Diagram export output path cannot be empty.".to_string(),
        ));
    }

    let bytes = BASE64_STANDARD
        .decode(content_base64.trim())
        .map_err(|e| RiftError::Validation(format!("Invalid diagram export payload: {e}")))?;

    if let Some(parent) = Path::new(trimmed_path).parent() {
        if !parent.as_os_str().is_empty() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|e| RiftError::Storage(format!("Failed creating diagram export directory: {e}")))?;
        }
    }

    tokio::fs::write(trimmed_path, &bytes)
        .await
        .map_err(|e| RiftError::Storage(format!("Failed writing diagram export file: {e}")))?;
    Ok(bytes.len())
}
