use secrecy::SecretString;
use tauri::State;

use crate::error::RiftResult;
use crate::secrets::SecretStoreStatus;
use crate::state::AppState;

#[tauri::command(rename_all = "snake_case")]
pub fn get_secret_store_status(state: State<'_, AppState>) -> SecretStoreStatus {
    state.secrets.status()
}

#[tauri::command(rename_all = "snake_case")]
pub fn enable_encrypted_vault(
    state: State<'_, AppState>,
    passphrase: SecretString,
) -> RiftResult<SecretStoreStatus> {
    state.secrets.enable_encrypted_vault(&passphrase)
}

#[tauri::command(rename_all = "snake_case")]
pub fn unlock_encrypted_vault(
    state: State<'_, AppState>,
    passphrase: SecretString,
) -> RiftResult<SecretStoreStatus> {
    state.secrets.unlock_encrypted_vault(&passphrase)
}

#[tauri::command(rename_all = "snake_case")]
pub fn lock_encrypted_vault(state: State<'_, AppState>) -> SecretStoreStatus {
    state.secrets.lock_encrypted_vault()
}
