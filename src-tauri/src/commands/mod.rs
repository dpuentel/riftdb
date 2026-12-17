pub mod dump;
pub mod export;
pub mod import;
pub mod monitor;
pub mod net;
pub mod query;
pub mod schema_tools;
pub mod secrets;
pub mod storage;
pub mod sync;
pub mod updater;

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AppHealth {
    pub app_name: &'static str,
    pub version: &'static str,
    pub status: &'static str,
}

#[tauri::command]
pub fn health_check() -> AppHealth {
    tracing::debug!("health_check invoked");
    AppHealth {
        app_name: "RiftDB",
        version: env!("CARGO_PKG_VERSION"),
        status: "ok",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn health_check_returns_expected_metadata() {
        let health = health_check();
        assert_eq!(health.app_name, "RiftDB");
        assert_eq!(health.version, env!("CARGO_PKG_VERSION"));
        assert_eq!(health.status, "ok");
    }
}
