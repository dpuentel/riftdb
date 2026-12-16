use std::fmt;
use std::fs;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;

use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};

use super::format::ensure_gitignore;
use crate::error::{sanitize_error_text, RiftError, RiftResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PullStrategy {
    FastForwardOnly,
    RebaseAutostash,
}

#[derive(Clone)]
pub struct GitCredentials {
    pub username: String,
    pub password: SecretString,
}

impl fmt::Debug for GitCredentials {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("GitCredentials")
            .field("username", &self.username)
            .field("password", &"[REDACTED]")
            .finish()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitChangedFile {
    pub status: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitRemoteCommitSummary {
    pub hash: String,
    pub author: String,
    pub message: String,
    pub date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitRemoteUpdateInfo {
    pub repo_name: String,
    pub branch: String,
    pub remote_url: Option<String>,
    pub behind: u32,
    pub ahead: u32,
    pub changed_files: usize,
    pub commits: Vec<GitRemoteCommitSummary>,
    pub remote_head: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct GitRepoStatus {
    pub git_available: bool,
    pub git_version: Option<String>,
    pub is_git_repo: bool,
    pub branch: Option<String>,
    pub remote_url: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub has_remote: bool,
    pub changed_files: usize,
    pub dirty_files: Vec<GitChangedFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitSyncCliResult {
    pub ok: bool,
    pub summary: String,
}

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const EPHEMERAL_CREDENTIAL_HELPER: &str =
    "!f() { if [ \"$1\" = \"get\" ]; then printf 'username=%s\\npassword=%s\\n' \"$RIFTDB_GIT_USERNAME\" \"$RIFTDB_GIT_PASSWORD\"; fi; }; f";

pub fn is_non_fast_forward_error(err: &RiftError) -> bool {
    let lower = err.to_string().to_ascii_lowercase();
    lower.contains("non-fast-forward")
        || lower.contains("fetch first")
        || lower.contains("[rejected]")
        || lower.contains("updates were rejected")
        || lower.contains("cannot lock ref")
}

fn sanitize_cred_line(raw: &str) -> String {
    raw.replace(['\r', '\n'], "")
}

fn build_git_command(dir: Option<&Path>) -> Command {
    let mut cmd = Command::new("git");
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    if let Some(d) = dir {
        cmd.current_dir(d);
    }
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn apply_ephemeral_credentials(cmd: &mut Command, creds: &GitCredentials) {
    let user = sanitize_cred_line(creds.username.trim());
    let effective_user = if user.is_empty() {
        "git".to_string()
    } else {
        user
    };
    let pass = sanitize_cred_line(creds.password.expose_secret());
    cmd.env("RIFTDB_GIT_USERNAME", effective_user);
    cmd.env("RIFTDB_GIT_PASSWORD", pass);
    cmd.args([
        "-c",
        "credential.helper=",
        "-c",
        &format!("credential.helper={EPHEMERAL_CREDENTIAL_HELPER}"),
    ]);
}

fn format_git_error(detail: String, creds: Option<&GitCredentials>) -> RiftError {
    let secret_slices: Vec<&str> = creds
        .map(|c| vec![c.password.expose_secret()])
        .unwrap_or_default();
    let sanitized = sanitize_error_text(&detail, &secret_slices);
    let lower = sanitized.to_ascii_lowercase();
    let is_auth_failure = lower.contains("could not read username")
        || lower.contains("could not read password")
        || lower.contains("terminal prompts disabled")
        || lower.contains("authentication failed")
        || lower.contains("invalid username or password");

    if is_auth_failure {
        let hint = if creds.is_some() {
            "Verify your HTTPS Username and Personal Access Token / Password under Git Authentication."
        } else {
            "Enter your HTTPS Username and Personal Access Token / Password under Git Authentication, or use an SSH URL (git@host:org/repo.git)."
        };
        RiftError::Storage(format!("{sanitized} — {hint}"))
    } else {
        RiftError::Storage(sanitized)
    }
}

fn run_git_with_auth(
    dir: Option<&Path>,
    args: &[&str],
    creds: Option<&GitCredentials>,
) -> RiftResult<String> {
    let mut cmd = build_git_command(dir);
    let active_creds = creds.filter(|c| !c.password.expose_secret().is_empty());
    if let Some(c) = active_creds {
        apply_ephemeral_credentials(&mut cmd, c);
    }
    cmd.args(args);

    let output = cmd.output().map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            RiftError::Unsupported("Git CLI (`git`) is not installed or not on PATH.".to_string())
        } else {
            RiftError::Storage(sanitize_error_text(
                &format!("Failed launching git: {err}"),
                &[],
            ))
        }
    })?;

    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            stdout
        } else {
            format!("git {} failed", args.join(" "))
        };
        Err(format_git_error(detail, active_creds))
    }
}

fn run_git(dir: Option<&Path>, args: &[&str]) -> RiftResult<String> {
    run_git_with_auth(dir, args, None)
}

pub fn git_version() -> Option<String> {
    run_git(None, &["--version"]).ok()
}

fn resolve_upstream_ref(dir: &Path, branch: Option<&str>) -> Option<String> {
    if let Ok(upstream) = run_git(
        Some(dir),
        &[
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            "@{upstream}",
        ],
    ) {
        if !upstream.trim().is_empty() {
            return Some(upstream.trim().to_string());
        }
    }
    if let Some(b) = branch.map(str::trim).filter(|s| !s.is_empty()) {
        let candidate = format!("origin/{b}");
        let verify_ref = format!("refs/remotes/{candidate}");
        if run_git(Some(dir), &["rev-parse", "--verify", "--quiet", &verify_ref]).is_ok() {
            return Some(candidate);
        }
    }
    None
}

fn extract_repo_name(dir: &Path, remote_url: Option<&str>) -> String {
    if let Some(url) = remote_url {
        let cleaned = url.trim().trim_end_matches('/');
        if let Some(last) = cleaned.rsplit(['/', ':']).next() {
            let trimmed = last.strip_suffix(".git").unwrap_or(last);
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    dir.file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("Workspace")
        .to_string()
}

pub fn inspect_repo(sync_dir: &Path) -> GitRepoStatus {
    let Some(version) = git_version() else {
        return GitRepoStatus::default();
    };

    if !sync_dir.exists() || !sync_dir.is_dir() {
        return GitRepoStatus {
            git_available: true,
            git_version: Some(version),
            ..GitRepoStatus::default()
        };
    }

    let is_repo = run_git(Some(sync_dir), &["rev-parse", "--is-inside-work-tree"])
        .map(|out| out.eq_ignore_ascii_case("true"))
        .unwrap_or(false);

    if !is_repo {
        return GitRepoStatus {
            git_available: true,
            git_version: Some(version),
            ..GitRepoStatus::default()
        };
    }

    let branch = run_git(Some(sync_dir), &["symbolic-ref", "--short", "HEAD"])
        .ok()
        .filter(|s| !s.is_empty())
        .or_else(|| {
            run_git(Some(sync_dir), &["rev-parse", "--short", "HEAD"])
                .ok()
                .filter(|s| !s.is_empty())
        })
        .or_else(|| {
            fs::read_to_string(sync_dir.join(".git").join("HEAD"))
                .ok()
                .and_then(|head| {
                    head.trim()
                        .strip_prefix("ref: refs/heads/")
                        .map(|b| b.to_string())
                })
        });

    let remote_url = run_git(Some(sync_dir), &["remote", "get-url", "origin"])
        .ok()
        .filter(|s| !s.is_empty());

    let has_remote = remote_url.is_some()
        || run_git(Some(sync_dir), &["remote"])
            .map(|out| !out.trim().is_empty())
            .unwrap_or(false);

    let (behind, ahead) = resolve_upstream_ref(sync_dir, branch.as_deref())
        .and_then(|upstream| {
            let range = format!("{upstream}...HEAD");
            run_git(
                Some(sync_dir),
                &["rev-list", "--left-right", "--count", &range],
            )
            .ok()
            .and_then(|out| {
                let mut parts = out.split_whitespace();
                let b = parts.next()?.parse::<u32>().ok()?;
                let a = parts.next()?.parse::<u32>().ok()?;
                Some((b, a))
            })
        })
        .unwrap_or((0, 0));

    let dirty_files: Vec<GitChangedFile> = run_git(Some(sync_dir), &["status", "--porcelain"])
        .ok()
        .map(|out| {
            out.lines()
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

    let changed_files = dirty_files.len();

    GitRepoStatus {
        git_available: true,
        git_version: Some(version),
        is_git_repo: true,
        branch,
        remote_url,
        ahead,
        behind,
        has_remote,
        changed_files,
        dirty_files,
    }
}

pub fn configure_origin_remote(dir: &Path, remote_url: &str) -> RiftResult<()> {
    let trimmed = remote_url.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    if run_git(Some(dir), &["remote", "get-url", "origin"]).is_ok() {
        run_git(Some(dir), &["remote", "set-url", "origin", trimmed])?;
    } else {
        run_git(Some(dir), &["remote", "add", "origin", trimmed])?;
    }
    Ok(())
}

pub fn init_repo(
    sync_dir: &Path,
    remote_url: Option<&str>,
    branch: Option<&str>,
) -> RiftResult<GitRepoStatus> {
    if git_version().is_none() {
        return Err(RiftError::Unsupported(
            "Git CLI (`git`) is not installed or not on PATH.".to_string(),
        ));
    }
    fs::create_dir_all(sync_dir)
        .map_err(|e| RiftError::Storage(format!("Failed creating repo folder: {e}")))?;
    let status = inspect_repo(sync_dir);
    let trimmed_branch = branch.map(str::trim).filter(|s| !s.is_empty());

    if !status.is_git_repo {
        if let Some(b) = trimmed_branch {
            if run_git(Some(sync_dir), &["init", "-b", b]).is_err() {
                run_git(Some(sync_dir), &["init"])?;
                let _ = run_git(Some(sync_dir), &["checkout", "-B", b]);
            }
        } else {
            run_git(Some(sync_dir), &["init"])?;
        }
    } else if let Some(b) = trimmed_branch {
        if status.branch.as_deref() != Some(b)
            && run_git(Some(sync_dir), &["checkout", b]).is_err()
        {
            run_git(Some(sync_dir), &["checkout", "-B", b])?;
        }
    }

    ensure_gitignore(sync_dir)?;

    if let Some(url) = remote_url.map(str::trim).filter(|s| !s.is_empty()) {
        configure_origin_remote(sync_dir, url)?;
    }

    Ok(inspect_repo(sync_dir))
}

pub fn clone_repo(
    remote_url: &str,
    target_dir: &Path,
    branch: Option<&str>,
    creds: Option<&GitCredentials>,
) -> RiftResult<()> {
    if git_version().is_none() {
        return Err(RiftError::Unsupported(
            "Git CLI (`git`) is not installed or not on PATH.".to_string(),
        ));
    }
    let url = remote_url.trim();
    if url.is_empty() {
        return Err(RiftError::Validation(
            "Git repository URL is required to clone.".to_string(),
        ));
    }

    if target_dir.exists() {
        let non_empty = fs::read_dir(target_dir)
            .map_err(|e| RiftError::Storage(format!("Failed reading target folder: {e}")))?
            .next()
            .is_some();
        if non_empty {
            return Err(RiftError::Validation(format!(
                "Target folder '{}' must be empty before cloning.",
                target_dir.display()
            )));
        }
    } else if let Some(parent) = target_dir.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| RiftError::Storage(format!("Failed creating parent folder: {e}")))?;
        }
    }

    let target_str = target_dir.to_string_lossy().to_string();
    let trimmed_branch = branch.map(str::trim).filter(|s| !s.is_empty());
    let mut args: Vec<&str> = vec!["clone"];
    if let Some(b) = trimmed_branch {
        args.push("--branch");
        args.push(b);
    }
    args.push(url);
    args.push(&target_str);

    run_git_with_auth(None, &args, creds)?;
    ensure_gitignore(target_dir)?;
    Ok(())
}

pub fn fetch_repo(
    dir: &Path,
    creds: Option<&GitCredentials>,
) -> RiftResult<Option<GitRemoteUpdateInfo>> {
    let before = inspect_repo(dir);
    if !before.git_available {
        return Err(RiftError::Unsupported(
            "Git CLI (`git`) is not installed or not on PATH.".to_string(),
        ));
    }
    if !before.is_git_repo {
        return Err(RiftError::Validation(
            "Selected folder is not a Git repository.".to_string(),
        ));
    }
    if before.remote_url.is_none() && !before.has_remote {
        return Err(RiftError::Validation(
            "No 'origin' Git remote configured yet.".to_string(),
        ));
    }

    run_git_with_auth(Some(dir), &["fetch", "origin", "--prune"], creds)?;
    let status = inspect_repo(dir);
    let Some(upstream) = resolve_upstream_ref(dir, status.branch.as_deref()) else {
        return Ok(None);
    };
    if status.behind == 0 {
        return Ok(None);
    }

    let remote_head = run_git(Some(dir), &["rev-parse", "--short", &upstream]).unwrap_or_default();
    let log_range = format!("HEAD..{upstream}");
    let raw_log = run_git(
        Some(dir),
        &[
            "log",
            "--max-count=8",
            "--pretty=format:%h%x1f%an%x1f%s%x1f%ar",
            &log_range,
        ],
    )
    .unwrap_or_default();

    let commits = raw_log
        .lines()
        .filter_map(|line| {
            let mut cols = line.split('\u{001f}');
            let hash = cols.next()?.trim().to_string();
            let author = cols.next().unwrap_or_default().trim().to_string();
            let message = cols.next().unwrap_or_default().trim().to_string();
            let date = cols.next().unwrap_or_default().trim().to_string();
            if hash.is_empty() && message.is_empty() {
                None
            } else {
                Some(GitRemoteCommitSummary {
                    hash,
                    author,
                    message,
                    date,
                })
            }
        })
        .collect();

    Ok(Some(GitRemoteUpdateInfo {
        repo_name: extract_repo_name(dir, status.remote_url.as_deref()),
        branch: status.branch.unwrap_or_else(|| upstream.clone()),
        remote_url: status.remote_url,
        behind: status.behind,
        ahead: status.ahead,
        changed_files: status.changed_files,
        commits,
        remote_head,
    }))
}

pub fn pull_repo(
    dir: &Path,
    creds: Option<&GitCredentials>,
    strategy: PullStrategy,
) -> RiftResult<GitSyncCliResult> {
    let status = inspect_repo(dir);
    if !status.git_available {
        return Err(RiftError::Unsupported(
            "Git CLI (`git`) is not installed or not on PATH.".to_string(),
        ));
    }
    if !status.is_git_repo {
        return Err(RiftError::Validation(
            "Selected folder is not a Git repository.".to_string(),
        ));
    }
    if status.remote_url.is_none() && !status.has_remote {
        return Err(RiftError::Validation(
            "No 'origin' Git remote configured yet.".to_string(),
        ));
    }
    let args: &[&str] = match strategy {
        PullStrategy::FastForwardOnly => &["pull", "--ff-only"],
        PullStrategy::RebaseAutostash => &["pull", "--rebase", "--autostash"],
    };
    let out = run_git_with_auth(Some(dir), args, creds).map_err(|err| {
        let msg = err.to_string();
        let lower = msg.to_ascii_lowercase();
        if strategy == PullStrategy::FastForwardOnly
            && (lower.contains("not possible to fast-forward") || lower.contains("diverging"))
        {
            RiftError::Storage(format!(
                "{msg} Branches have diverged — use Pull (Rebase & Autostash) or resolve in this folder."
            ))
        } else {
            err
        }
    })?;
    Ok(GitSyncCliResult {
        ok: true,
        summary: if out.is_empty() {
            "Pulled latest changes from origin.".to_string()
        } else {
            out
        },
    })
}

pub fn commit_and_push(
    dir: &Path,
    message: &str,
    push: bool,
    creds: Option<&GitCredentials>,
) -> RiftResult<GitSyncCliResult> {
    let status = inspect_repo(dir);
    if !status.git_available {
        return Err(RiftError::Unsupported(
            "Git CLI (`git`) is not installed or not on PATH.".to_string(),
        ));
    }
    if !status.is_git_repo {
        return Err(RiftError::Validation(
            "Selected folder is not a Git repository.".to_string(),
        ));
    }

    ensure_gitignore(dir)?;
    run_git(Some(dir), &["add", "-A"])?;

    let porcelain = run_git(Some(dir), &["status", "--porcelain"])?;
    let mut notes: Vec<String> = Vec::new();

    if porcelain.trim().is_empty() {
        notes.push("Working tree clean — no new changes to commit.".to_string());
    } else {
        let commit_msg = if message.trim().is_empty() {
            "chore(riftdb): sync workspace"
        } else {
            message.trim()
        };
        run_git(Some(dir), &["commit", "-m", commit_msg])?;
        notes.push(format!("Committed changes: \"{commit_msg}\"."));
    }

    if push {
        let refreshed = inspect_repo(dir);
        if refreshed.remote_url.is_none() && !refreshed.has_remote {
            return Err(RiftError::Validation(
                "Committed locally, but no 'origin' remote is configured for push.".to_string(),
            ));
        }

        if let Err(push_err) = run_git_with_auth(Some(dir), &["push"], creds) {
            let err_text = push_err.to_string().to_lowercase();
            let needs_upstream = err_text.contains("no upstream branch")
                || err_text.contains("set-upstream")
                || err_text.contains("has no upstream");
            if needs_upstream {
                if let Some(branch) = refreshed.branch {
                    run_git_with_auth(Some(dir), &["push", "-u", "origin", &branch], creds)?;
                } else {
                    return Err(push_err);
                }
            } else {
                return Err(push_err);
            }
        }
        notes.push("Pushed to origin.".to_string());
    }

    Ok(GitSyncCliResult {
        ok: true,
        summary: notes.join(" "),
    })
}

pub fn commit_all(sync_dir: &Path, message: &str) -> RiftResult<GitSyncCliResult> {
    commit_and_push(sync_dir, message, false, None)
}

pub fn pull_ff(sync_dir: &Path) -> RiftResult<GitSyncCliResult> {
    pull_repo(sync_dir, None, PullStrategy::FastForwardOnly)
}

pub fn push(sync_dir: &Path, creds: Option<&GitCredentials>) -> RiftResult<GitSyncCliResult> {
    let status = inspect_repo(sync_dir);
    if !status.git_available {
        return Err(RiftError::Unsupported(
            "Git CLI (`git`) is not installed or not on PATH.".to_string(),
        ));
    }
    if !status.is_git_repo {
        return Err(RiftError::Validation(
            "Selected folder is not a Git repository.".to_string(),
        ));
    }
    if let Err(push_err) = run_git_with_auth(Some(sync_dir), &["push"], creds) {
        let err_text = push_err.to_string().to_lowercase();
        let needs_upstream = err_text.contains("no upstream branch")
            || err_text.contains("set-upstream")
            || err_text.contains("has no upstream");
        if needs_upstream {
            if let Some(branch) = status.branch {
                run_git_with_auth(Some(sync_dir), &["push", "-u", "origin", &branch], creds)?;
            } else {
                return Err(push_err);
            }
        } else {
            return Err(push_err);
        }
    }
    Ok(GitSyncCliResult {
        ok: true,
        summary: "Pushed to origin.".to_string(),
    })
}

#[cfg(test)]
pub(crate) fn test_credential_fill(
    repo_url: &str,
    creds: &GitCredentials,
) -> RiftResult<(String, String)> {
    use std::io::Write;
    use std::process::Stdio;

    let mut cmd = build_git_command(None);
    apply_ephemeral_credentials(&mut cmd, creds);
    cmd.args(["credential", "fill"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| RiftError::Storage(format!("Failed to invoke git credential fill: {e}")))?;

    if let Some(mut stdin) = child.stdin.take() {
        let input = format!("url={repo_url}\n\n");
        stdin
            .write_all(input.as_bytes())
            .map_err(|e| RiftError::Storage(format!("Failed writing credential stdin: {e}")))?;
    }

    let output = child
        .wait_with_output()
        .map_err(|e| RiftError::Storage(format!("Failed reading credential output: {e}")))?;
    if !output.status.success() {
        return Err(RiftError::Storage(
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut username = String::new();
    let mut password = String::new();
    for line in stdout.lines() {
        if let Some(v) = line.strip_prefix("username=") {
            username = v.to_string();
        } else if let Some(v) = line.strip_prefix("password=") {
            password = v.to_string();
        }
    }
    Ok((username, password))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn configure_git_identity(dir: &Path) {
        run_git(Some(dir), &["config", "user.name", "RiftDB Test"]).expect("config user.name");
        run_git(Some(dir), &["config", "user.email", "test@riftdb.local"])
            .expect("config user.email");
    }

    #[test]
    fn git_cli_init_clone_fetch_pull_commit_push_and_redaction_work() {
        if git_version().is_none() {
            return;
        }
        let base = std::env::temp_dir().join(format!("riftdb-gitcli-{}", uuid::Uuid::new_v4()));
        let bare = base.join("origin.git");
        let work_a = base.join("work-a");
        let work_b = base.join("work-b");
        fs::create_dir_all(&bare).expect("create bare dir");
        fs::create_dir_all(&work_a).expect("create work_a dir");

        run_git(Some(&bare), &["init", "--bare"]).expect("init bare");

        let before = inspect_repo(&work_a);
        assert!(before.git_available);
        assert!(!before.is_git_repo);

        let after_init = init_repo(
            &work_a,
            Some(bare.to_string_lossy().as_ref()),
            Some("main"),
        )
        .expect("git init with branch and origin");
        assert!(after_init.is_git_repo);
        assert_eq!(after_init.branch.as_deref(), Some("main"));
        assert!(after_init.remote_url.is_some());
        assert!(work_a.join(".gitignore").exists());

        configure_git_identity(&work_a);

        fs::write(work_a.join("workspace.json"), "{\"name\":\"Team\"}\n").expect("write file");
        let dirty = inspect_repo(&work_a);
        assert_eq!(dirty.changed_files, 2); // .gitignore + workspace.json

        let push_res = commit_and_push(&work_a, "chore: initial workspace", true, None)
            .expect("commit and push -u");
        assert!(push_res.ok);
        assert!(push_res.summary.contains("Pushed to origin."));

        // Clone into work_b
        clone_repo(
            bare.to_string_lossy().as_ref(),
            &work_b,
            Some("main"),
            None,
        )
        .expect("clone repo");
        assert!(work_b.join("workspace.json").exists());
        configure_git_identity(&work_b);

        // Push a second commit from work_a
        fs::write(work_a.join("workspace.json"), "{\"name\":\"Team v2\"}\n").expect("write v2");
        commit_and_push(&work_a, "feat: update workspace name", true, None).expect("push v2");

        // work_b fetches and sees 1 incoming commit
        let update = fetch_repo(&work_b, None)
            .expect("fetch")
            .expect("expected update");
        assert_eq!(update.behind, 1);
        assert_eq!(update.commits.len(), 1);
        assert_eq!(update.commits[0].message, "feat: update workspace name");

        // Fast-forward pull on work_b
        let pulled = pull_repo(&work_b, None, PullStrategy::FastForwardOnly).expect("pull ff");
        assert!(pulled.ok);
        assert!(fetch_repo(&work_b, None).expect("fetch after pull").is_none());

        // Test RebaseAutostash when work_b has uncommitted changes and remote moves ahead
        fs::write(work_a.join("extra.txt"), "remote\n").expect("write extra");
        commit_and_push(&work_a, "feat: extra file", true, None).expect("push extra");
        fs::write(work_b.join("local.txt"), "local\n").expect("write local");
        let rebased = pull_repo(&work_b, None, PullStrategy::RebaseAutostash)
            .expect("pull rebase autostash");
        assert!(rebased.ok);
        assert!(work_b.join("extra.txt").exists());
        assert!(work_b.join("local.txt").exists());

        // Ephemeral HTTPS credential fill test (never touches global git config)
        let creds = GitCredentials {
            username: "alice".to_string(),
            password: SecretString::from("pat_super_secret_token_999"),
        };
        if let Ok((user, pass)) = test_credential_fill("https://github.com/org/repo.git", &creds) {
            assert_eq!(user, "alice");
            assert_eq!(pass, "pat_super_secret_token_999");
        }

        let err = format_git_error(
            "fatal: Authentication failed for https://alice:pat_super_secret_token_999@github.com/org/repo.git"
                .to_string(),
            Some(&creds),
        );
        assert!(!err.to_string().contains("pat_super_secret_token_999"));
        assert!(err.to_string().contains("Git Authentication"));

        let _ = fs::remove_dir_all(&base);
    }
}
