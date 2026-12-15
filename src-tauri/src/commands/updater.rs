use std::cmp::Ordering;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::UpdaterExt;
use url::Url;

use crate::error::RiftError;

pub const GITHUB_RELEASES_URL: &str = "https://github.com/dpuentel/riftdb/releases";
pub const GITHUB_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/dpuentel/riftdb/releases/latest";
pub const UPDATE_PROGRESS_EVENT: &str = "riftdb://app-update-progress";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppRuntimeInfo {
    pub version: String,
    pub platform: String,
    pub arch: String,
    pub package_format: String,
    pub updater_configured: bool,
    pub auto_install_supported: bool,
    pub releases_url: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub available: bool,
    pub auto_install_supported: bool,
    pub release_notes: Option<String>,
    pub published_at: Option<String>,
    pub release_url: String,
    pub status_message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateProgress {
    pub event: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct GithubLatestRelease {
    tag_name: String,
    body: Option<String>,
    published_at: Option<String>,
    html_url: Option<String>,
    draft: Option<bool>,
}

pub fn has_configured_updater_pubkey(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|value| value.get("pubkey"))
        .and_then(|value| value.as_str())
        .map(|pubkey| !pubkey.trim().is_empty())
        .unwrap_or(false)
}

pub fn detect_package_format() -> &'static str {
    if cfg!(target_os = "windows") {
        "installer"
    } else if cfg!(target_os = "macos") {
        "app"
    } else if cfg!(target_os = "linux") {
        if std::env::var_os("APPIMAGE").is_some() {
            "appimage"
        } else {
            "package"
        }
    } else {
        "unknown"
    }
}

pub fn is_auto_install_supported(package_format: &str) -> bool {
    matches!(package_format, "installer" | "app" | "appimage")
}

pub fn compare_semver(a: &str, b: &str) -> Ordering {
    let parse_parts = |raw: &str| -> [u64; 3] {
        let stripped = raw.trim().trim_start_matches('v');
        let core = stripped.split(['-', '+']).next().unwrap_or(stripped);
        let mut nums = [0_u64; 3];
        for (idx, seg) in core.split('.').take(3).enumerate() {
            nums[idx] = seg.parse::<u64>().unwrap_or(0);
        }
        nums
    };

    parse_parts(a).cmp(&parse_parts(b))
}

pub fn validate_external_https_url(raw: &str) -> Result<String, RiftError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(RiftError::Validation(
            "External URL cannot be empty.".to_string(),
        ));
    }
    let parsed = Url::parse(trimmed)
        .map_err(|e| RiftError::Validation(format!("Invalid external URL: {e}")))?;
    if parsed.scheme() != "https" || parsed.host_str().is_none() {
        return Err(RiftError::Validation(
            "Only valid HTTPS URLs can be opened externally.".to_string(),
        ));
    }
    Ok(parsed.to_string())
}

async fn fetch_latest_github_release(
    current_version: &str,
    auto_install_supported: bool,
) -> Result<AppUpdateInfo, RiftError> {
    let client = reqwest::Client::builder()
        .user_agent(format!("RiftDB/{current_version}"))
        .build()
        .map_err(|e| RiftError::Internal(format!("HTTP client init failed: {e}")))?;

    let response = client
        .get(GITHUB_LATEST_RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| RiftError::ConnectionFailed(format!("GitHub update check failed: {e}")))?;

    if response.status().as_u16() == 404 {
        return Ok(AppUpdateInfo {
            current_version: current_version.to_string(),
            latest_version: None,
            available: false,
            auto_install_supported,
            release_notes: None,
            published_at: None,
            release_url: GITHUB_RELEASES_URL.to_string(),
            status_message: "No published GitHub releases were found yet.".to_string(),
        });
    }

    if !response.status().is_success() {
        return Err(RiftError::ConnectionFailed(format!(
            "GitHub release check returned HTTP {}",
            response.status()
        )));
    }

    let release: GithubLatestRelease = response
        .json()
        .await
        .map_err(|e| RiftError::Internal(format!("Invalid GitHub release payload: {e}")))?;

    if release.draft.unwrap_or(false) {
        return Ok(AppUpdateInfo {
            current_version: current_version.to_string(),
            latest_version: None,
            available: false,
            auto_install_supported,
            release_notes: None,
            published_at: None,
            release_url: GITHUB_RELEASES_URL.to_string(),
            status_message: "You are running the latest public RiftDB version.".to_string(),
        });
    }

    let latest_clean = release.tag_name.trim().trim_start_matches('v').to_string();
    let available = compare_semver(&latest_clean, current_version) == Ordering::Greater;
    let release_url = release
        .html_url
        .unwrap_or_else(|| GITHUB_RELEASES_URL.to_string());

    let status_message = if available {
        format!(
            "RiftDB v{latest_clean} is available on GitHub Releases (signed in-app auto-install is not configured in this build)."
        )
    } else {
        format!("RiftDB v{current_version} is up to date.")
    };

    Ok(AppUpdateInfo {
        current_version: current_version.to_string(),
        latest_version: Some(latest_clean),
        available,
        auto_install_supported: false,
        release_notes: release.body,
        published_at: release.published_at,
        release_url,
        status_message,
    })
}

#[tauri::command]
pub fn get_app_runtime_info_cmd(app: AppHandle) -> AppRuntimeInfo {
    let updater_configured = has_configured_updater_pubkey(&app);
    let package_format = detect_package_format().to_string();
    let auto_install_supported = updater_configured && is_auto_install_supported(&package_format);

    AppRuntimeInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        package_format,
        updater_configured,
        auto_install_supported,
        releases_url: GITHUB_RELEASES_URL.to_string(),
    }
}

#[tauri::command]
pub async fn check_app_update_cmd(app: AppHandle) -> Result<AppUpdateInfo, RiftError> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let package_format = detect_package_format();
    let platform_auto_install = is_auto_install_supported(package_format);

    if !has_configured_updater_pubkey(&app) {
        return fetch_latest_github_release(&current_version, platform_auto_install).await;
    }

    let updater = app
        .updater()
        .map_err(|e| RiftError::Internal(format!("Updater initialization failed: {e}")))?;

    match updater
        .check()
        .await
        .map_err(|e| RiftError::ConnectionFailed(format!("Update check failed: {e}")))?
    {
        Some(update) => {
            let status_message = if platform_auto_install {
                format!("RiftDB v{} is ready to install.", update.version)
            } else {
                format!(
                    "RiftDB v{} is available. Download the matching package from GitHub Releases.",
                    update.version
                )
            };

            Ok(AppUpdateInfo {
                current_version,
                latest_version: Some(update.version.clone()),
                available: true,
                auto_install_supported: platform_auto_install,
                release_notes: update.body.clone(),
                published_at: update.date.map(|date| date.to_string()),
                release_url: GITHUB_RELEASES_URL.to_string(),
                status_message,
            })
        }
        None => Ok(AppUpdateInfo {
            current_version: current_version.clone(),
            latest_version: Some(current_version.clone()),
            available: false,
            auto_install_supported: platform_auto_install,
            release_notes: None,
            published_at: None,
            release_url: GITHUB_RELEASES_URL.to_string(),
            status_message: format!("RiftDB v{current_version} is up to date."),
        }),
    }
}

#[tauri::command]
pub async fn install_app_update_cmd(app: AppHandle) -> Result<(), RiftError> {
    if !has_configured_updater_pubkey(&app) {
        return Err(RiftError::Validation(
            "In-app updates require a configured signing public key. Download updates from GitHub Releases."
                .to_string(),
        ));
    }

    let package_format = detect_package_format();
    if !is_auto_install_supported(package_format) {
        return Err(RiftError::Validation(format!(
            "Automatic in-app installation is not supported for '{package_format}' packages on this OS. Download the updated package from GitHub Releases."
        )));
    }

    let updater = app
        .updater()
        .map_err(|e| RiftError::Internal(format!("Updater initialization failed: {e}")))?;

    let update = updater
        .check()
        .await
        .map_err(|e| RiftError::ConnectionFailed(format!("Update check failed: {e}")))?
        .ok_or_else(|| RiftError::NotFound("RiftDB is already on the latest version.".to_string()))?;

    let _ = app.emit(
        UPDATE_PROGRESS_EVENT,
        AppUpdateProgress {
            event: "started".to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
        },
    );

    let downloaded = Arc::new(AtomicU64::new(0));
    let downloaded_for_chunks = Arc::clone(&downloaded);
    let app_for_chunks = app.clone();
    let app_for_finish = app.clone();
    let downloaded_for_finish = Arc::clone(&downloaded);

    update
        .download_and_install(
            move |chunk_len, total_bytes| {
                let total_downloaded = downloaded_for_chunks
                    .fetch_add(chunk_len as u64, AtomicOrdering::Relaxed)
                    + chunk_len as u64;
                let _ = app_for_chunks.emit(
                    UPDATE_PROGRESS_EVENT,
                    AppUpdateProgress {
                        event: "progress".to_string(),
                        downloaded_bytes: total_downloaded,
                        total_bytes,
                    },
                );
            },
            move || {
                let total_downloaded = downloaded_for_finish.load(AtomicOrdering::Relaxed);
                let _ = app_for_finish.emit(
                    UPDATE_PROGRESS_EVENT,
                    AppUpdateProgress {
                        event: "finished".to_string(),
                        downloaded_bytes: total_downloaded,
                        total_bytes: Some(total_downloaded),
                    },
                );
            },
        )
        .await
        .map_err(|e| RiftError::Internal(format!("Update installation failed: {e}")))?;

    app.restart();
}

#[tauri::command]
pub fn open_external_url_cmd(url: String) -> Result<(), RiftError> {
    let valid_url = validate_external_https_url(&url)?;

    #[cfg(target_os = "windows")]
    let spawn_result = Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", &valid_url])
        .spawn();

    #[cfg(target_os = "macos")]
    let spawn_result = Command::new("open").arg(&valid_url).spawn();

    #[cfg(all(unix, not(target_os = "macos")))]
    let spawn_result = Command::new("xdg-open").arg(&valid_url).spawn();

    spawn_result.map_err(|e| RiftError::Internal(format!("Failed to open browser URL: {e}")))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compare_semver_orders_versions_accurately() {
        assert_eq!(compare_semver("0.2.0", "0.1.9"), Ordering::Greater);
        assert_eq!(compare_semver("v1.0.0", "1.0.0"), Ordering::Equal);
        assert_eq!(compare_semver("0.1.0", "0.1.1"), Ordering::Less);
        assert_eq!(compare_semver("1.2.10", "1.2.2"), Ordering::Greater);
        assert_eq!(compare_semver("1.2.0-beta.1", "1.2.0"), Ordering::Equal);
    }

    #[test]
    fn detects_supported_auto_install_package_formats() {
        assert!(is_auto_install_supported("installer"));
        assert!(is_auto_install_supported("app"));
        assert!(is_auto_install_supported("appimage"));
        assert!(!is_auto_install_supported("package"));
        assert!(!is_auto_install_supported("unknown"));
    }

    #[test]
    fn validate_external_https_url_allows_https_and_rejects_unsafe_schemes() {
        assert_eq!(
            validate_external_https_url("  https://github.com/dpuentel/riftdb/releases ")
                .expect("valid https url"),
            "https://github.com/dpuentel/riftdb/releases"
        );
        assert!(validate_external_https_url("").is_err());
        assert!(validate_external_https_url("http://github.com/dpuentel/riftdb").is_err());
        assert!(validate_external_https_url("file:///etc/passwd").is_err());
        assert!(validate_external_https_url("javascript:alert(1)").is_err());
    }
}
