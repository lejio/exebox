//! Sync a local project tree into the guest via worker SSH + `incus file push`.

use crate::guest_exec::shell_quote;
use anyhow::{bail, Context, Result};
use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};

const REMOTE_APP_DIR: &str = "/home/ubuntu/app";
const REMOTE_TGZ: &str = "/tmp/exebox-deploy.tgz";

fn default_excludes() -> &'static [&'static str] {
    &[
        "node_modules",
        ".next",
        ".git",
        ".DS_Store",
        "dist",
        "coverage",
        ".turbo",
        ".vercel",
        "target",
    ]
}

fn ssh_base(ssh_jump: &str) -> Result<Vec<String>> {
    let known = dirs::config_dir()
        .map(|d| d.join("exebox").join("known_hosts"))
        .context("config dir")?;
    Ok(vec![
        "-o".into(),
        "BatchMode=yes".into(),
        "-o".into(),
        "StrictHostKeyChecking=accept-new".into(),
        "-o".into(),
        format!("UserKnownHostsFile={}", known.display()),
        "-q".into(),
        ssh_jump.to_string(),
    ])
}

/// Pack `dir` to a temp tarball (excluding build artifacts), push into the guest, extract to `/home/ubuntu/app`.
pub fn sync_project(ssh_jump: &str, instance: &str, dir: &Path) -> Result<()> {
    let dir = dir
        .canonicalize()
        .with_context(|| format!("canonicalize {}", dir.display()))?;

    let tmp = tempfile::Builder::new()
        .prefix("exebox-deploy-")
        .suffix(".tgz")
        .tempfile()
        .context("create temp tarball")?;
    let tmp_path = tmp.path().to_path_buf();

    let mut tar = Command::new("tar");
    tar.arg("-czf").arg(&tmp_path).arg("-C").arg(&dir);
    for ex in default_excludes() {
        tar.arg("--exclude").arg(ex);
    }
    // bsdtar / GNU tar both accept `.`
    tar.arg(".");
    let status = tar.status().context("run tar")?;
    if !status.success() {
        bail!("tar failed with status {status}");
    }

    let size = std::fs::metadata(&tmp_path)?.len();
    eprintln!("Syncing {} ({size} bytes) → {instance}:{REMOTE_APP_DIR}…", dir.display());

    // Push tarball onto the worker, then into the guest with incus file push.
    let worker_tmp = format!("/tmp/exebox-deploy-{instance}.tgz");
    {
        let mut args = ssh_base(ssh_jump)?;
        // cat > file via ssh
        args.push(format!("cat > {}", shell_quote(&worker_tmp)));
        let mut child = Command::new("ssh")
            .args(&args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .with_context(|| format!("ssh upload to {ssh_jump}"))?;
        {
            let mut stdin = child.stdin.take().context("ssh stdin")?;
            let mut f = File::open(&tmp_path)?;
            let mut buf = [0u8; 64 * 1024];
            loop {
                let n = f.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                stdin.write_all(&buf[..n])?;
            }
        }
        let out = child.wait_with_output()?;
        if !out.status.success() {
            bail!(
                "upload to worker failed: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }

    let remote = format!(
        r#"set -euo pipefail
INSTANCE={instance}
incus file push {worker_tmp} "$INSTANCE{REMOTE_TGZ}"
incus exec "$INSTANCE" -- bash -lc 'rm -rf {REMOTE_APP_DIR} && mkdir -p {REMOTE_APP_DIR} && tar -xzf {REMOTE_TGZ} -C {REMOTE_APP_DIR} && chown -R ubuntu:ubuntu {REMOTE_APP_DIR} && rm -f {REMOTE_TGZ}'
rm -f {worker_tmp}
"#,
        instance = shell_quote(instance),
        worker_tmp = shell_quote(&worker_tmp),
    );

    let mut args = ssh_base(ssh_jump)?;
    args.push(remote);
    let out = Command::new("ssh")
        .args(&args)
        .output()
        .with_context(|| format!("ssh extract on {ssh_jump}"))?;
    if !out.status.success() {
        bail!(
            "guest extract failed: {}",
            String::from_utf8_lossy(&out.stderr)
                .chars()
                .chain(String::from_utf8_lossy(&out.stdout).chars())
                .take(800)
                .collect::<String>()
        );
    }

    eprintln!("Synced.");
    Ok(())
}

pub fn remote_app_dir() -> &'static str {
    REMOTE_APP_DIR
}
