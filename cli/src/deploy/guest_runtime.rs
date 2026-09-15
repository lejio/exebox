//! Guest-side Node bootstrap, build, systemd unit, health check.

use crate::deploy::detect::{DetectedRuntime, ProjectKind};
use crate::deploy::sync::remote_app_dir;
use crate::guest_exec::{self, shell_quote};
use anyhow::{bail, Context, Result};
use std::time::Duration;

fn exec_bash(ssh_jump: &str, instance: &str, script: &str) -> Result<()> {
    let argv = vec![
        "bash".into(),
        "-lc".into(),
        script.to_string(),
    ];
    let code = guest_exec::exec_streaming(ssh_jump, instance, &argv)?;
    if code != 0 {
        bail!("guest command exited {code}");
    }
    Ok(())
}

/// Install Node 22 + cap_net_bind_service if missing.
pub fn bootstrap_node(ssh_jump: &str, instance: &str) -> Result<()> {
    eprintln!("Ensuring Node.js on guest…");
    let script = r#"
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
wait_apt() {
  for i in $(seq 1 60); do
    if ! fuser /var/lib/dpkg/lock-frontend >/dev/null 2>&1 \
      && ! fuser /var/lib/apt/lists/lock >/dev/null 2>&1; then
      return 0
    fi
    sleep 5
  done
  echo "apt lock still held after wait" >&2
  return 1
}
need_node=0
if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  need_node=1
elif ! node -v | grep -q '^v22\.'; then
  need_node=1
fi
if [ "$need_node" = 1 ]; then
  wait_apt
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  wait_apt
  apt-get install -y nodejs
fi
command -v npm >/dev/null 2>&1 || { echo "npm missing after node install" >&2; exit 1; }
node -v
npm -v
NODE_BIN=$(readlink -f "$(command -v node)")
setcap 'cap_net_bind_service=+ep' "$NODE_BIN" || true
"#;
    exec_bash(ssh_jump, instance, script)
}

/// Resolve install/build/start commands from detect + optional overrides.
pub fn resolve_commands(
    detected: &DetectedRuntime,
    install_override: Option<&str>,
    build_override: Option<&str>,
    start_override: Option<&str>,
    start_cwd_override: Option<&str>,
) -> Result<(String, Option<String>, String, String)> {
    let install = install_override
        .map(|s| s.to_string())
        .unwrap_or_else(|| "npm ci".into());

    let build = if let Some(b) = build_override {
        Some(b.to_string())
    } else if detected.has_build_script {
        Some("npm run build".into())
    } else {
        None
    };

    let (start, cwd) = if let Some(s) = start_override {
        (
            s.to_string(),
            start_cwd_override.unwrap_or(".").to_string(),
        )
    } else {
        match detected.kind {
            ProjectKind::Next => (
                "node server.js".into(),
                ".next/standalone".into(),
            ),
            ProjectKind::Node => {
                if !detected.has_start_script && start_override.is_none() {
                    bail!(
                        "no npm start script and no exebox.toml [start].command — \
                         add a start script or configure [start] in exebox.toml"
                    );
                }
                ("npm start".into(), ".".into())
            }
        }
    };

    Ok((install, build, start, cwd))
}

/// Build the app and install systemd unit listening on `port`.
pub fn build_and_run(
    ssh_jump: &str,
    instance: &str,
    detected: &DetectedRuntime,
    port: u16,
    install_override: Option<&str>,
    build_override: Option<&str>,
    start_override: Option<&str>,
    start_cwd_override: Option<&str>,
) -> Result<()> {
    let app = remote_app_dir();
    let (install, build, start, cwd) = resolve_commands(
        detected,
        install_override,
        build_override,
        start_override,
        start_cwd_override,
    )?;

    eprintln!("Installing dependencies ({install})…");
    let install_script = format!(
        "set -euo pipefail; cd {app}; {install}",
        app = shell_quote(app),
        install = install,
    );
    exec_bash(ssh_jump, instance, &install_script)?;

    if let Some(ref b) = build {
        eprintln!("Building ({b})…");
        let build_script = format!(
            "set -euo pipefail; cd {app}; {b}",
            app = shell_quote(app),
            b = b,
        );
        exec_bash(ssh_jump, instance, &build_script)?;
    }

    if detected.kind == ProjectKind::Next {
        eprintln!("Preparing Next.js standalone assets…");
        let prep = format!(
            r#"set -euo pipefail
cd {app}
test -f .next/standalone/server.js
mkdir -p .next/standalone/.next
cp -a public .next/standalone/public 2>/dev/null || true
cp -a .next/static .next/standalone/.next/static
chown -R ubuntu:ubuntu .next/standalone
"#,
            app = shell_quote(app),
        );
        exec_bash(ssh_jump, instance, &prep)?;
    }

    let workdir = if cwd == "." {
        app.to_string()
    } else {
        format!("{app}/{cwd}")
    };

    eprintln!("Installing systemd unit (port {port})…");
    let unit = format!(
        r#"[Unit]
Description=Exebox deployed app
After=network.target

[Service]
User=ubuntu
Group=ubuntu
WorkingDirectory={workdir}
Environment=PORT={port}
Environment=HOSTNAME=0.0.0.0
Environment=NODE_ENV=production
ExecStart=/bin/bash -lc {start_q}
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
"#,
        workdir = workdir,
        port = port,
        start_q = shell_quote(&start),
    );

    // Write unit via base64 to avoid quoting hell
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    let unit_b64 = B64.encode(unit.as_bytes());
    let install_unit = format!(
        r#"set -euo pipefail
echo {unit_b64} | base64 -d > /etc/systemd/system/exebox-app.service
systemctl daemon-reload
systemctl enable --now exebox-app.service
systemctl restart exebox-app.service
sleep 1
systemctl --no-pager --full status exebox-app.service || true
"#,
        unit_b64 = shell_quote(&unit_b64),
    );
    exec_bash(ssh_jump, instance, &install_unit)?;
    Ok(())
}

/// Curl localhost:`port` inside the guest until 2xx or timeout.
pub fn health_check_local(ssh_jump: &str, instance: &str, port: u16) -> Result<()> {
    eprintln!("Health-checking http://127.0.0.1:{port}/ …");
    let deadline = std::time::Instant::now() + Duration::from_secs(60);
    let mut last = String::new();
    while std::time::Instant::now() < deadline {
        let script = format!(
            r#"curl -sS -o /dev/null -w '%{{http_code}}' --max-time 3 http://127.0.0.1:{port}/ || echo fail"#
        );
        let argv = vec!["bash".into(), "-lc".into(), script];
        // Capture output without inheriting — use a quiet ssh path
        let remote = guest_exec::remote_incus_exec(instance, &argv);
        let known = dirs::config_dir()
            .map(|d| d.join("exebox").join("known_hosts"))
            .context("config dir")?;
        let out = std::process::Command::new("ssh")
            .args([
                "-q",
                "-o",
                "BatchMode=yes",
                "-o",
                "StrictHostKeyChecking=accept-new",
                "-o",
                &format!("UserKnownHostsFile={}", known.display()),
                ssh_jump,
                &remote,
            ])
            .output()
            .context("health check ssh")?;
        let body = String::from_utf8_lossy(&out.stdout).trim().to_string();
        last = body.clone();
        if body.starts_with('2') {
            eprintln!("Local health OK ({body})");
            return Ok(());
        }
        std::thread::sleep(Duration::from_secs(2));
    }
    bail!("guest http://127.0.0.1:{port}/ did not become healthy (last={last})");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deploy::detect::{DetectedRuntime, ProjectKind};

    #[test]
    fn resolve_next_defaults() {
        let d = DetectedRuntime {
            kind: ProjectKind::Next,
            has_build_script: true,
            has_start_script: true,
            next_standalone: true,
        };
        let (i, b, s, c) = resolve_commands(&d, None, None, None, None).unwrap();
        assert_eq!(i, "npm ci");
        assert_eq!(b.as_deref(), Some("npm run build"));
        assert_eq!(s, "node server.js");
        assert_eq!(c, ".next/standalone");
    }

    #[test]
    fn resolve_overrides() {
        let d = DetectedRuntime {
            kind: ProjectKind::Node,
            has_build_script: false,
            has_start_script: false,
            next_standalone: false,
        };
        let (i, b, s, c) = resolve_commands(
            &d,
            Some("npm install"),
            Some("echo skip"),
            Some("node server.js"),
            Some("dist"),
        )
        .unwrap();
        assert_eq!(i, "npm install");
        assert_eq!(b.as_deref(), Some("echo skip"));
        assert_eq!(s, "node server.js");
        assert_eq!(c, "dist");
    }
}
