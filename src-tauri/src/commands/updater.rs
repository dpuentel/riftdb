use std::cmp::Ordering;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::UpdaterExt;
use url::Url;

use crate::error::RiftError;

pub const GITHUB_RELEASES_URL: &str = "https://github.com/dpuentel/riftdb/releases";
pub const GITHUB_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/dpuentel/riftdb/releases/latest";
pub const UPDATE_PROGRESS_EVENT: &str = "riftdb://app-update-progress";

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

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
    pub auto_install_unavailable_reason: Option<String>,
    pub release_notes: Option<String>,
    pub published_at: Option<String>,
    pub release_url: String,
    pub status_message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateProgress {
    pub event: String,
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<u8>,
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

pub fn platform_auto_install_support(
    package_format: &str,
    pubkey_configured: bool,
) -> (bool, Option<String>) {
    if !pubkey_configured {
        return (
            false,
            Some(
                "In-app auto-install requires a configured updater signing key in this build. Download the installer from GitHub Releases."
                    .to_string(),
            ),
        );
    }

    if !is_auto_install_supported(package_format) {
        return (
            false,
            Some(
                "In-app auto-update is supported for AppImage builds on Linux, Windows installers, and macOS bundles. For .deb/.rpm packages, download the latest installer from GitHub Releases."
                    .to_string(),
            ),
        );
    }

    (true, None)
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
    unavailable_reason: Option<String>,
) -> Result<AppUpdateInfo, RiftError> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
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
            auto_install_supported: false,
            auto_install_unavailable_reason: unavailable_reason,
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
            auto_install_supported: false,
            auto_install_unavailable_reason: unavailable_reason,
            release_notes: None,
            published_at: None,
            release_url: GITHUB_RELEASES_URL.to_string(),
            status_message: "You are running the latest public RiftDB version.".to_string(),
        });
    }

    let latest_clean = release
        .tag_name
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    let available = compare_semver(&latest_clean, current_version) == Ordering::Greater;
    let release_url = release
        .html_url
        .filter(|u| !u.trim().is_empty())
        .unwrap_or_else(|| GITHUB_RELEASES_URL.to_string());

    let status_message = if available {
        format!("RiftDB v{latest_clean} is available on GitHub Releases.")
    } else {
        format!("RiftDB v{current_version} is up to date.")
    };

    Ok(AppUpdateInfo {
        current_version: current_version.to_string(),
        latest_version: Some(latest_clean),
        available,
        auto_install_supported: false,
        auto_install_unavailable_reason: unavailable_reason,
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
    let (auto_install_supported, _) =
        platform_auto_install_support(&package_format, updater_configured);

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
    let pubkey_configured = has_configured_updater_pubkey(&app);
    let (platform_auto_install, unavailable_reason) =
        platform_auto_install_support(package_format, pubkey_configured);

    if !pubkey_configured {
        return fetch_latest_github_release(&current_version, unavailable_reason).await;
    }

    let updater = match app.updater() {
        Ok(u) => u,
        Err(_) => {
            return fetch_latest_github_release(&current_version, unavailable_reason).await;
        }
    };

    match updater.check().await {
        Ok(Some(update)) => {
            let clean_version = update
                .version
                .trim()
                .trim_start_matches(['v', 'V'])
                .to_string();
            let release_url = format!(
                "https://github.com/dpuentel/riftdb/releases/tag/v{clean_version}"
            );
            let status_message = if platform_auto_install {
                format!("RiftDB v{clean_version} is ready to install.")
            } else {
                format!(
                    "RiftDB v{clean_version} is available. Download the matching package from GitHub Releases."
                )
            };

            Ok(AppUpdateInfo {
                current_version,
                latest_version: Some(clean_version),
                available: true,
                auto_install_supported: platform_auto_install,
                auto_install_unavailable_reason: unavailable_reason,
                release_notes: update.body.clone().filter(|b| !b.trim().is_empty()),
                published_at: update.date.map(|date| date.to_string()),
                release_url,
                status_message,
            })
        }
        Ok(None) => Ok(AppUpdateInfo {
            current_version: current_version.clone(),
            latest_version: Some(current_version.clone()),
            available: false,
            auto_install_supported: platform_auto_install,
            auto_install_unavailable_reason: unavailable_reason,
            release_notes: None,
            published_at: None,
            release_url: GITHUB_RELEASES_URL.to_string(),
            status_message: format!("RiftDB v{current_version} is up to date."),
        }),
        Err(_) => {
            let fallback_reason = Some(
                "Automatic updater manifest unavailable for the latest release; download the installer directly from GitHub Releases."
                    .to_string(),
            );
            fetch_latest_github_release(&current_version, fallback_reason).await
        }
    }
}

#[tauri::command]
pub async fn install_app_update_cmd(app: AppHandle) -> Result<(), RiftError> {
    let pubkey_configured = has_configured_updater_pubkey(&app);
    let package_format = detect_package_format();
    let (can_auto_install, reason) =
        platform_auto_install_support(package_format, pubkey_configured);

    if !can_auto_install {
        return Err(RiftError::Validation(reason.unwrap_or_else(|| {
            "In-app auto-install is not supported in this build.".to_string()
        })));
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
            stage: "downloading".to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: None,
        },
    );

    let downloaded = Arc::new(AtomicU64::new(0));
    let downloaded_for_chunks = Arc::clone(&downloaded);
    let total_known = Arc::new(AtomicU64::new(0));
    let total_for_chunks = Arc::clone(&total_known);
    let total_for_finish = Arc::clone(&total_known);
    let app_for_chunks = app.clone();
    let app_for_finish = app.clone();
    let downloaded_for_finish = Arc::clone(&downloaded);

    update
        .download_and_install(
            move |chunk_len, total_bytes| {
                let total_downloaded = downloaded_for_chunks
                    .fetch_add(chunk_len as u64, AtomicOrdering::Relaxed)
                    + chunk_len as u64;
                if let Some(total) = total_bytes {
                    total_for_chunks.store(total, AtomicOrdering::Relaxed);
                }
                let percent = total_bytes
                    .filter(|&t| t > 0)
                    .map(|total| ((total_downloaded.saturating_mul(100)) / total).min(100) as u8);
                let _ = app_for_chunks.emit(
                    UPDATE_PROGRESS_EVENT,
                    AppUpdateProgress {
                        event: "progress".to_string(),
                        stage: "downloading".to_string(),
                        downloaded_bytes: total_downloaded,
                        total_bytes,
                        percent,
                    },
                );
            },
            move || {
                let total_downloaded = downloaded_for_finish.load(AtomicOrdering::Relaxed);
                let known_total = total_for_finish.load(AtomicOrdering::Relaxed);
                let _ = app_for_finish.emit(
                    UPDATE_PROGRESS_EVENT,
                    AppUpdateProgress {
                        event: "finished".to_string(),
                        stage: "installing".to_string(),
                        downloaded_bytes: total_downloaded,
                        total_bytes: if known_total > 0 {
                            Some(known_total)
                        } else {
                            Some(total_downloaded)
                        },
                        percent: Some(100),
                    },
                );
            },
        )
        .await
        .map_err(|e| RiftError::Internal(format!("Update installation failed: {e}")))?;

    let final_bytes = downloaded.load(AtomicOrdering::Relaxed);
    let final_total = total_known.load(AtomicOrdering::Relaxed);
    let _ = app.emit(
        UPDATE_PROGRESS_EVENT,
        AppUpdateProgress {
            event: "finished".to_string(),
            stage: "restarting".to_string(),
            downloaded_bytes: final_bytes,
            total_bytes: if final_total > 0 {
                Some(final_total)
            } else {
                Some(final_bytes)
            },
            percent: Some(100),
        },
    );

    app.restart();
}

#[tauri::command]
pub fn open_external_url_cmd(url: String) -> Result<(), RiftError> {
    let valid_url = validate_external_https_url(&url)?;

    #[cfg(target_os = "windows")]
    let spawn_result = {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", &valid_url]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.spawn()
    };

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

        assert_eq!(platform_auto_install_support("appimage", true), (true, None));
        let (ok_pkg, reason_pkg) = platform_auto_install_support("package", true);
        assert!(!ok_pkg);
        assert!(reason_pkg.unwrap().contains("AppImage"));
        let (ok_nopub, reason_nopub) = platform_auto_install_support("installer", false);
        assert!(!ok_nopub);
        assert!(reason_nopub.unwrap().contains("signing key"));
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
