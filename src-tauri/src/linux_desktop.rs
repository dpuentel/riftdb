use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub const APP_ID: &str = "com.riftdb.app";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DesktopIntegrationOutcome {
    pub icon_written: bool,
    pub desktop_written: bool,
}

fn escape_desktop_exec(path: &str) -> String {
    path.replace('\\', "\\\\").replace('"', "\\\"")
}

fn write_file_atomically(path: &Path, contents: &[u8]) -> io::Result<()> {
    let file_name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing file name"))?
        .to_string_lossy();
    let tmp_path = path.with_file_name(format!(".{file_name}.tmp.{}", std::process::id()));

    if let Err(err) = fs::write(&tmp_path, contents) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    Ok(())
}

/// Writes an XDG desktop entry and hicolor PNG icon for AppImage launches so Ubuntu/GNOME docks
/// can map the running `com.riftdb.app` GTK/Wayland/X11 window to its RiftDB icon and allow pinning.
pub fn write_appimage_desktop_entry(
    data_home: &Path,
    appimage_path: &str,
    icon_png: &[u8],
) -> io::Result<DesktopIntegrationOutcome> {
    let icon_dir = data_home
        .join("icons")
        .join("hicolor")
        .join("256x256")
        .join("apps");
    let apps_dir = data_home.join("applications");
    fs::create_dir_all(&icon_dir)?;
    fs::create_dir_all(&apps_dir)?;

    let icon_path: PathBuf = icon_dir.join(format!("{APP_ID}.png"));
    let write_icon = match fs::read(&icon_path) {
        Ok(existing) => existing != icon_png,
        Err(_) => true,
    };
    if write_icon {
        write_file_atomically(&icon_path, icon_png)?;
    }

    let desktop_path = apps_dir.join(format!("{APP_ID}.desktop"));
    let exec_line = format!("\"{}\" %U", escape_desktop_exec(appimage_path));
    let desktop_content = format!(
        "[Desktop Entry]\n\
         Name=RiftDB\n\
         Comment=Local-first, cross-platform desktop database workbench\n\
         Exec={exec_line}\n\
         TryExec={appimage_path}\n\
         Icon={}\n\
         Type=Application\n\
         Terminal=false\n\
         Categories=Development;Database;\n\
         StartupWMClass={APP_ID}\n",
        icon_path.to_string_lossy()
    );

    let write_desktop = write_icon
        || match fs::read_to_string(&desktop_path) {
            Ok(existing) => existing != desktop_content,
            Err(_) => true,
        };
    if write_desktop {
        write_file_atomically(&desktop_path, desktop_content.as_bytes())?;
    }

    Ok(DesktopIntegrationOutcome {
        icon_written: write_icon,
        desktop_written: write_desktop,
    })
}

/// Refreshes local XDG desktop/icon caches in the background without blocking startup.
#[cfg(target_os = "linux")]
fn refresh_linux_desktop_caches(data_home: PathBuf, outcome: DesktopIntegrationOutcome) {
    if !outcome.icon_written && !outcome.desktop_written {
        return;
    }

    std::thread::spawn(move || {
        use std::process::{Command, Stdio};

        if outcome.icon_written {
            let hicolor_dir = data_home.join("icons").join("hicolor");
            if hicolor_dir.join("icon-theme.cache").exists() {
                let _ = Command::new("gtk-update-icon-cache")
                    .args(["-f", "-t"])
                    .arg(&hicolor_dir)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
        }

        let _ = Command::new("update-desktop-database")
            .arg(data_home.join("applications"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    });
}

/// When running from an AppImage (`APPIMAGE` env var set on Linux), ensure a user `.desktop` entry
/// and icon exist under `$XDG_DATA_HOME` (`~/.local/share`) with matching `StartupWMClass`.
#[cfg(target_os = "linux")]
pub fn ensure_appimage_desktop_integration() {
    let Ok(appimage_path) = std::env::var("APPIMAGE") else {
        return;
    };
    let trimmed = appimage_path.trim();
    if trimmed.is_empty() {
        return;
    }

    let data_home = std::env::var_os("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .filter(|v| !v.is_empty())
                .map(|home| PathBuf::from(home).join(".local").join("share"))
        });

    if let Some(dir) = data_home {
        let icon_bytes = include_bytes!("../icons/128x128@2x.png");
        if let Ok(outcome) = write_appimage_desktop_entry(&dir, trimmed, icon_bytes) {
            refresh_linux_desktop_caches(dir, outcome);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_no_temp_files(dir: &Path) {
        for entry in fs::read_dir(dir).expect("read directory") {
            let name = entry.expect("dir entry").file_name();
            let name = name.to_string_lossy();
            assert!(
                !name.contains(".tmp."),
                "unexpected leftover temp file in {}: {name}",
                dir.display()
            );
        }
    }

    #[test]
    fn writes_xdg_desktop_entry_and_icon_idempotently() {
        let temp_root = std::env::temp_dir().join(format!(
            "riftdb-linux-desktop-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_root);

        let icon_bytes = b"png-icon-placeholder";
        let appimage_path = "/home/user/Applications/RiftDB \"Dev\".AppImage";

        let first = write_appimage_desktop_entry(&temp_root, appimage_path, icon_bytes)
            .expect("first write succeeds");
        assert_eq!(
            first,
            DesktopIntegrationOutcome {
                icon_written: true,
                desktop_written: true,
            }
        );

        let icon_dir = temp_root
            .join("icons")
            .join("hicolor")
            .join("256x256")
            .join("apps");
        let apps_dir = temp_root.join("applications");
        let expected_icon = icon_dir.join("com.riftdb.app.png");
        let expected_desktop = apps_dir.join("com.riftdb.app.desktop");
        assert_eq!(fs::read(&expected_icon).expect("read icon"), icon_bytes);
        assert_no_temp_files(&icon_dir);
        assert_no_temp_files(&apps_dir);

        let content = fs::read_to_string(&expected_desktop).expect("read desktop file");
        assert!(content.contains("Name=RiftDB\n"));
        assert!(content.contains("StartupWMClass=com.riftdb.app\n"));
        assert!(content.contains("Categories=Development;Database;\n"));
        assert!(content.contains(
            "Exec=\"/home/user/Applications/RiftDB \\\"Dev\\\".AppImage\" %U\n"
        ));
        assert!(content.contains(&format!("Icon={}\n", expected_icon.to_string_lossy())));

        // Second invocation is idempotent without rewriting files
        let second = write_appimage_desktop_entry(&temp_root, appimage_path, icon_bytes)
            .expect("idempotent write succeeds");
        assert_eq!(
            second,
            DesktopIntegrationOutcome {
                icon_written: false,
                desktop_written: false,
            }
        );

        let _ = fs::remove_dir_all(&temp_root);
    }

    #[test]
    fn rewrites_desktop_entry_when_icon_changes_and_updates_exec_when_path_changes() {
        let temp_root = std::env::temp_dir().join(format!(
            "riftdb-linux-desktop-update-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_root);

        let initial_icon = b"old-icon-bytes";
        let updated_icon = b"new-icon-bytes";
        let initial_path = "/home/user/apps/riftdb/RiftDB_amd64.AppImage";
        let updated_path = "/home/user/Applications/RiftDB-0.7.3.AppImage";

        write_appimage_desktop_entry(&temp_root, initial_path, initial_icon)
            .expect("initial write succeeds");

        let icon_dir = temp_root
            .join("icons")
            .join("hicolor")
            .join("256x256")
            .join("apps");
        let apps_dir = temp_root.join("applications");
        let icon_path = icon_dir.join("com.riftdb.app.png");
        let desktop_path = apps_dir.join("com.riftdb.app.desktop");

        // Changing only the icon also rewrites the .desktop entry to trigger desktop cache reload
        let icon_update = write_appimage_desktop_entry(&temp_root, initial_path, updated_icon)
            .expect("icon update succeeds");
        assert_eq!(
            icon_update,
            DesktopIntegrationOutcome {
                icon_written: true,
                desktop_written: true,
            }
        );
        assert_eq!(fs::read(&icon_path).expect("read updated icon"), updated_icon);
        let content = fs::read_to_string(&desktop_path).expect("read desktop file after icon update");
        assert!(content.contains(&format!("Exec=\"{initial_path}\" %U\n")));
        assert!(content.contains(&format!("Icon={}\n", icon_path.to_string_lossy())));
        assert_no_temp_files(&icon_dir);
        assert_no_temp_files(&apps_dir);

        // Changing only the AppImage path rewrites only the .desktop entry
        let path_update = write_appimage_desktop_entry(&temp_root, updated_path, updated_icon)
            .expect("path update succeeds");
        assert_eq!(
            path_update,
            DesktopIntegrationOutcome {
                icon_written: false,
                desktop_written: true,
            }
        );
        let updated_content =
            fs::read_to_string(&desktop_path).expect("read desktop file after path update");
        assert!(updated_content.contains(&format!("Exec=\"{updated_path}\" %U\n")));
        assert!(updated_content.contains(&format!("TryExec={updated_path}\n")));
        assert_no_temp_files(&icon_dir);
        assert_no_temp_files(&apps_dir);

        let _ = fs::remove_dir_all(&temp_root);
    }
}
