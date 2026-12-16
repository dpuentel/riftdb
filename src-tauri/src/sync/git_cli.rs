use std::path::Path;
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::error::{sanitize_error_text, RiftError, RiftResult};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitChangedFile {
    pub status: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitRepoStatus {
    pub git_available: bool,
    pub is_git_repo: bool,
    pub branch: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub has_remote: bool,
    pub dirty_files: Vec<GitChangedFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitSyncCliResult {
    pub ok: bool,
    pub summary: String,
}

fn run_git(sync_dir: &Path, args: &[&str]) -> RiftResult<std::process::Output> {
    Command::new("git")
        .arg("-C")
        .arg(sync_dir)
        .args(args)
        .output()
        .map_err(|e| {
            RiftError::Storage(sanitize_error_text(
                &format!("Failed launching git: {e}"),
                &[],
            ))
        })
}

fn check_git_available() -> bool {
    Command::new("git")
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn output_message(output: &std::process::Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let raw = match (stdout.is_empty(), stderr.is_empty()) {
        (false, false) => format!("{stdout}\n{stderr}"),
        (false, true) => stdout,
        (true, false) => stderr,
        (true, true) => format!("git exited with status {}", output.status),
    };
    sanitize_error_text(&raw, &[])
}

pub fn inspect_repo(sync_dir: &Path) -> GitRepoStatus {
    if !check_git_available() {
        return GitRepoStatus {
            git_available: false,
            is_git_repo: false,
            branch: None,
            ahead: 0,
            behind: 0,
            has_remote: false,
            dirty_files: Vec::new(),
        };
    }

    let is_repo = run_git(sync_dir, &["rev-parse", "--is-inside-work-tree"])
        .map(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).trim() == "true")
        .unwrap_or(false);

    if !is_repo {
        return GitRepoStatus {
            git_available: true,
            is_git_repo: false,
            branch: None,
            ahead: 0,
            behind: 0,
            has_remote: false,
            dirty_files: Vec::new(),
        };
    }

    let branch = run_git(sync_dir, &["rev-parse", "--abbrev-ref", "HEAD"])
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|b| !b.is_empty());

    let has_remote = run_git(sync_dir, &["remote"])
        .ok()
        .filter(|o| o.status.success())
        .map(|o| !String::from_utf8_lossy(&o.stdout).trim().is_empty())
        .unwrap_or(false);

    let (ahead, behind) = run_git(
        sync_dir,
        &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
    )
    .ok()
    .filter(|o| o.status.success())
    .and_then(|o| {
        let text = String::from_utf8_lossy(&o.stdout);
        let mut parts = text.split_whitespace();
        let a = parts.next()?.parse::<u32>().ok()?;
        let b = parts.next()?.parse::<u32>().ok()?;
        Some((a, b))
    })
    .unwrap_or((0, 0));

    let dirty_files = run_git(sync_dir, &["status", "--porcelain"])
        .ok()
        .filter(|o| o.status.success())
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .filter_map(|line| {
                    if line.len() < 4 {
                        return None;
                    }
                    let status = line[..2].trim().to_string();
                    let path = line[3..].trim().to_string();
                    Some(GitChangedFile {
                        status: if status.is_empty() {
                            "M".to_string()
                        } else {
                            status
                        },
                        path,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    GitRepoStatus {
        git_available: true,
        is_git_repo: true,
        branch,
        ahead,
        behind,
        has_remote,
        dirty_files,
    }
}

pub fn init_repo(sync_dir: &Path) -> RiftResult<GitRepoStatus> {
    if !check_git_available() {
        return Err(RiftError::Unsupported(
            "Git CLI (`git`) is not installed or not on PATH.".to_string(),
        ));
    }
    let out = run_git(sync_dir, &["init"])?;
    if !out.status.success() {
        return Err(RiftError::Storage(format!(
            "git init failed: {}",
            output_message(&out)
        )));
    }
    Ok(inspect_repo(sync_dir))
}

pub fn commit_all(sync_dir: &Path, message: &str) -> RiftResult<GitSyncCliResult> {
    if !check_git_available() {
        return Err(RiftError::Unsupported(
            "Git CLI (`git`) is not installed or not on PATH.".to_string(),
        ));
    }
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err(RiftError::Validation(
            "Commit message cannot be empty.".to_string(),
        ));
    }

    let add_out = run_git(sync_dir, &["add", "-A"])?;
    if !add_out.status.success() {
        return Err(RiftError::Storage(format!(
            "git add failed: {}",
            output_message(&add_out)
        )));
    }

    let status_out = run_git(sync_dir, &["status", "--porcelain"])?;
    if status_out.status.success() && String::from_utf8_lossy(&status_out.stdout).trim().is_empty()
    {
        return Ok(GitSyncCliResult {
            ok: true,
            summary: "Working tree clean — nothing to commit.".to_string(),
        });
    }

    let commit_out = run_git(sync_dir, &["commit", "-m", trimmed])?;
    if !commit_out.status.success() {
        return Err(RiftError::Storage(format!(
            "git commit failed: {}",
            output_message(&commit_out)
        )));
    }

    Ok(GitSyncCliResult {
        ok: true,
        summary: output_message(&commit_out),
    })
}

pub fn pull_ff(sync_dir: &Path) -> RiftResult<GitSyncCliResult> {
    if !check_git_available() {
        return Err(RiftError::Unsupported(
            "Git CLI (`git`) is not installed or not on PATH.".to_string(),
        ));
    }
    let out = run_git(sync_dir, &["pull", "--ff-only"])?;
    if !out.status.success() {
        let msg = output_message(&out);
        let hint = if msg.to_ascii_lowercase().contains("not possible to fast-forward")
            || msg.to_ascii_lowercase().contains("diverging")
        {
            " Branches have diverged — resolve externally via git rebase/merge in this folder, then click Sync Now."
        } else {
            ""
        };
        return Err(RiftError::Storage(format!("git pull failed: {msg}{hint}")));
    }
    Ok(GitSyncCliResult {
        ok: true,
        summary: output_message(&out),
    })
}

pub fn push(sync_dir: &Path) -> RiftResult<GitSyncCliResult> {
    if !check_git_available() {
        return Err(RiftError::Unsupported(
            "Git CLI (`git`) is not installed or not on PATH.".to_string(),
        ));
    }
    let out = run_git(sync_dir, &["push"])?;
    if !out.status.success() {
        return Err(RiftError::Storage(format!(
            "git push failed: {}",
            output_message(&out)
        )));
    }
    Ok(GitSyncCliResult {
        ok: true,
        summary: output_message(&out),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn git_cli_init_status_commit_and_error_redaction_work() {
        if !check_git_available() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("riftdb-gitcli-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("create temp dir");

        let before = inspect_repo(&dir);
        assert!(before.git_available);
        assert!(!before.is_git_repo);

        let after_init = init_repo(&dir).expect("git init");
        assert!(after_init.is_git_repo);

        run_git(&dir, &["config", "user.name", "RiftDB Test"]).expect("config user.name");
        run_git(&dir, &["config", "user.email", "test@riftdb.local"]).expect("config user.email");

        fs::write(dir.join("workspace.json"), "{}\n").expect("write file");
        let dirty = inspect_repo(&dir);
        assert_eq!(dirty.dirty_files.len(), 1);

        let committed = commit_all(&dir, "chore: initial workspace").expect("commit");
        assert!(committed.ok);

        let clean = inspect_repo(&dir);
        assert!(clean.dirty_files.is_empty());

        let redacted = sanitize_error_text(
            "fatal: could not read from https://user:super_secret_token@github.com/org/repo.git",
            &[],
        );
        assert!(!redacted.contains("super_secret_token"));
        assert!(redacted.contains("https://user:[REDACTED]@github.com/org/repo.git"));

        let _ = fs::remove_dir_all(&dir);
    }
}
