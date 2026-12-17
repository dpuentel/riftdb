pub mod commands;
pub mod drivers;
pub mod dump;
pub mod error;
pub mod explain;
pub mod export;
pub mod import;
pub mod linux_desktop;
pub mod models;
pub mod monitor;
pub mod net;
pub mod safety;
pub mod schema_tools;
pub mod secrets;
pub mod staging;
pub mod state;
pub mod storage;
pub mod sync;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                if let Some(icon) = app.default_window_icon() {
                    let _ = window.set_icon(icon.clone());
                }
                #[cfg(target_os = "linux")]
                {
                    let _ = window.set_decorations(false);
                }
            }

            #[cfg(target_os = "linux")]
            linux_desktop::ensure_appimage_desktop_integration();

            let data_dir = app.path().app_data_dir()?;
            let store = storage::SqliteStore::open_with_default_dir(data_dir)?;
            let vault_path = store
                .active_data_dir()
                .join(storage::storage_config::VAULT_FILE_NAME);
            let secret_manager = secrets::SecretManager::new(vault_path);
            app.manage(state::AppState::new(store, secret_manager));
            sync::watcher::spawn_git_sync_watcher(app.handle().clone());
            if commands::updater::has_configured_updater_pubkey(app.handle()) {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::health_check,
            commands::storage::list_workspaces,
            commands::storage::create_workspace,
            commands::storage::rename_workspace,
            commands::storage::delete_workspace,
            commands::storage::list_folders,
            commands::storage::save_folder,
            commands::storage::delete_folder,
            commands::storage::list_connections,
            commands::storage::save_connection,
            commands::storage::delete_connection,
            commands::storage::reorder_connections,
            commands::storage::list_saved_queries,
            commands::storage::save_query,
            commands::storage::delete_saved_query,
            commands::storage::reorder_saved_queries,
            commands::storage::list_query_history,
            commands::storage::clear_query_history,
            commands::storage::delete_query_history_entry,
            commands::storage::get_preferences,
            commands::storage::set_preference,
            commands::storage::export_workspace_bundle,
            commands::storage::import_workspace_bundle,
            commands::storage::get_storage_info_cmd,
            commands::storage::set_data_directory_cmd,
            commands::sync::get_git_sync_status,
            commands::sync::inspect_git_sync_folder,
            commands::sync::configure_git_sync,
            commands::sync::disable_git_sync,
            commands::sync::save_git_credentials,
            commands::sync::update_git_sync_options,
            commands::sync::sync_git_workspace_direction,
            commands::sync::git_init_workspace,
            commands::sync::git_fetch_workspace,
            commands::sync::git_pull_workspace,
            commands::sync::git_commit_push_workspace,
            commands::sync::bind_workspace_git_sync,
            commands::sync::unbind_workspace_git_sync,
            commands::sync::set_git_sync_auto,
            commands::sync::sync_workspace_now,
            commands::sync::resolve_git_sync_conflict,
            commands::sync::git_sync_repo_status,
            commands::sync::git_sync_init_repo,
            commands::sync::git_sync_commit,
            commands::sync::git_sync_pull,
            commands::sync::git_sync_push,
            commands::secrets::get_secret_store_status,
            commands::secrets::enable_encrypted_vault,
            commands::secrets::unlock_encrypted_vault,
            commands::secrets::lock_encrypted_vault,
            commands::net::test_connection,
            commands::net::test_connection_draft,
            commands::query::execute_query,
            commands::query::explain_query,
            commands::query::cancel_query,
            commands::query::list_schema_nodes,
            commands::query::describe_object,
            commands::query::fetch_table_page,
            commands::query::disconnect_connection,
            commands::query::preview_staged_changes,
            commands::query::apply_staged_changes,
            commands::query::redis_scan_keys,
            commands::query::redis_inspect_key,
            commands::export::export_dataset,
            commands::export::cancel_export,
            commands::import::preview_import_file,
            commands::import::import_dataset,
            commands::import::cancel_import,
            commands::dump::dump_database,
            commands::dump::cancel_dump,
            commands::dump::inspect_dump_file,
            commands::dump::restore_dump,
            commands::dump::cancel_restore,
            commands::monitor::collect_monitor_snapshot,
            commands::monitor::terminate_monitor_activity,
            commands::monitor::probe_connections_health,
            commands::schema_tools::introspect_schema_graph,
            commands::schema_tools::compare_schemas,
            commands::schema_tools::write_diagram_export,
            commands::updater::get_app_runtime_info_cmd,
            commands::updater::check_app_update_cmd,
            commands::updater::install_app_update_cmd,
            commands::updater::open_external_url_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("error while running RiftDB Tauri application");
}
