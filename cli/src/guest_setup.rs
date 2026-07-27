//! Guest setup via worker SSH + `incus exec` / `incus file push`.
//! Guest DNS is often broken on first boot; the worker has working egress.
//! Cloud-init often skips or delays user/key setup on containers — we inject the key ourselves.

use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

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
        ssh_jump.to_string(),
    ])
}

fn ssh_run(ssh_jump: &str, remote_cmd: &str) -> Result<std::process::Output> {
    let mut args = ssh_base(ssh_jump)?;
    args.push(remote_cmd.to_string());
    Command::new("ssh")
        .args(&args)
        .output()
        .with_context(|| format!("ssh {ssh_jump}"))
}

/// Kick the worker's oneshot warm-pool agent (best-effort refill; waits for SSH).
#[allow(dead_code)]
pub fn kick_pool_agent(ssh_jump: &str) -> Result<()> {
    let out = ssh_run(ssh_jump, "systemctl start exebox-pool.service")?;
    if !out.status.success() {
        bail!(
            "systemctl start exebox-pool.service failed: {}",
            String::from_utf8_lossy(&out.stderr)
                .chars()
                .take(300)
                .collect::<String>()
        );
    }
    Ok(())
}

/// Fire-and-forget pool refill — does not wait for systemctl / agent.
pub fn kick_pool_agent_detached(ssh_jump: &str) -> Result<()> {
    let mut args = ssh_base(ssh_jump)?;
    args.push("systemctl start exebox-pool.service".into());
    Command::new("ssh")
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .with_context(|| format!("spawn ssh kick to {ssh_jump}"))?;
    Ok(())
}

/// Install/enable sshd and ensure `user`'s authorized_keys contains `pubkey`.
pub fn ensure_guest_access(
    ssh_jump: &str,
    instance: &str,
    user: &str,
    pubkey: &str,
) -> Result<()> {
    ensure_sshd(ssh_jump, instance)?;
    ensure_authorized_key(ssh_jump, instance, user, pubkey)
}

/// One-shot key inject for warm claim fallback (sshd already present; no re-lock sleep).
pub fn inject_authorized_key_once(
    ssh_jump: &str,
    instance: &str,
    user: &str,
    pubkey: &str,
) -> Result<()> {
    let key = pubkey.trim();
    if key.is_empty() {
        bail!("SSH public key is empty");
    }
    if !is_safe_unix_name(user) {
        bail!("invalid guest user '{user}'");
    }
    if !is_safe_unix_name(instance) {
        bail!("invalid instance name '{instance}'");
    }

    let key_b64 = B64.encode(key.as_bytes());
    let remote = authorized_key_remote_script(instance, user, &key_b64);
    let out = ssh_run(ssh_jump, &remote)?;
    if out.status.success() {
        return Ok(());
    }
    bail!(
        "failed to inject SSH key for '{user}' in '{instance}': status {}: {}",
        out.status,
        String::from_utf8_lossy(&out.stderr)
            .chars()
            .chain(String::from_utf8_lossy(&out.stdout).chars())
            .take(500)
            .collect::<String>()
    )
}

/// Install/enable sshd inside the guest using packages fetched on the worker.
pub fn ensure_sshd(ssh_jump: &str, instance: &str) -> Result<()> {
    let check = format!(
        "incus exec {instance} -- bash -lc 'command -v sshd >/dev/null || test -x /usr/sbin/sshd'"
    );
    if ssh_run(ssh_jump, &check)?.status.success() {
        let _ = ssh_run(
            ssh_jump,
            &format!(
                "incus exec {instance} -- bash -lc 'systemctl enable --now ssh 2>/dev/null || systemctl enable --now sshd 2>/dev/null || true'"
            ),
        );
        return Ok(());
    }

    let remote = format!(
        r#"set -euo pipefail
INSTANCE={instance}
# Stop stuck cloud-init apt if any
incus exec "$INSTANCE" -- bash -lc 'killall -9 apt-get apt dpkg 2>/dev/null || true' || true
sleep 1
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
# Worker has working DNS/egress; guest often does not on first boot.
apt-get download openssh-server openssh-sftp-server libwrap0 >/dev/null
for f in *.deb; do
  incus file push "$f" "$INSTANCE/tmp/$f"
done
incus exec "$INSTANCE" -- bash -lc 'dpkg -i /tmp/openssh-server*.deb /tmp/openssh-sftp-server*.deb /tmp/libwrap0*.deb || apt-get -f install -y -qq || true'
incus exec "$INSTANCE" -- bash -lc 'systemctl enable --now ssh || systemctl enable --now sshd'
incus exec "$INSTANCE" -- bash -lc 'command -v sshd >/dev/null || test -x /usr/sbin/sshd'
"#
    );

    let deadline = Instant::now() + Duration::from_secs(300);
    let mut last_err = String::new();
    while Instant::now() < deadline {
        let out = ssh_run(ssh_jump, &remote)?;
        if out.status.success() {
            return Ok(());
        }
        last_err = format!(
            "status {}: {}",
            out.status,
            String::from_utf8_lossy(&out.stderr)
                .chars()
                .chain(String::from_utf8_lossy(&out.stdout).chars())
                .take(500)
                .collect::<String>()
        );
        std::thread::sleep(Duration::from_secs(5));
    }
    bail!("failed to install/enable sshd in '{instance}' via {ssh_jump}: {last_err}");
}

/// Ensure guest user exists and has `pubkey` in `~/.ssh/authorized_keys`.
/// Uses base64 so nested SSH shells never mangle the key.
pub fn ensure_authorized_key(
    ssh_jump: &str,
    instance: &str,
    user: &str,
    pubkey: &str,
) -> Result<()> {
    let key = pubkey.trim();
    if key.is_empty() {
        bail!("SSH public key is empty");
    }
    if !is_safe_unix_name(user) {
        bail!("invalid guest user '{user}'");
    }
    if !is_safe_unix_name(instance) {
        bail!("invalid instance name '{instance}'");
    }

    let key_b64 = B64.encode(key.as_bytes());
    let remote = authorized_key_remote_script(instance, user, &key_b64);

    let deadline = Instant::now() + Duration::from_secs(180);
    let mut last_err = String::new();
    while Instant::now() < deadline {
        let out = ssh_run(ssh_jump, &remote)?;
        if out.status.success() {
            // Cloud-init may still be running and can re-lock briefly; confirm once more.
            std::thread::sleep(Duration::from_secs(2));
            let confirm = ssh_run(ssh_jump, &remote)?;
            if confirm.status.success() {
                return Ok(());
            }
            last_err = format!(
                "status {}: {}",
                confirm.status,
                String::from_utf8_lossy(&confirm.stderr)
                    .chars()
                    .chain(String::from_utf8_lossy(&confirm.stdout).chars())
                    .take(500)
                    .collect::<String>()
            );
        } else {
            last_err = format!(
                "status {}: {}",
                out.status,
                String::from_utf8_lossy(&out.stderr)
                    .chars()
                    .chain(String::from_utf8_lossy(&out.stdout).chars())
                    .take(500)
                    .collect::<String>()
            );
        }
        std::thread::sleep(Duration::from_secs(3));
    }
    bail!("failed to inject SSH key for '{user}' in '{instance}': {last_err}");
}

fn is_safe_unix_name(s: &str) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Build the worker-side shell that installs the pubkey into the guest.
pub fn authorized_key_remote_script(instance: &str, user: &str, key_b64: &str) -> String {
    // Worker expands INSTANCE/USER/KEY_B64; guest script uses escaped `$` for its own vars.
    format!(
        r#"set -euo pipefail
INSTANCE={instance}
USER={user}
KEY_B64={key_b64}
incus exec "$INSTANCE" -- env USER="$USER" KEY_B64="$KEY_B64" bash -lc '
set -euo pipefail
if ! id -u "$USER" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$USER"
fi
# Cloud images leave the default user locked (!) until cloud-init finishes.
# OpenSSH rejects locked accounts even with a valid authorized_keys entry.
# cloud-init may still be running and can re-lock after we unlock — caller retries.
# "*" = no password login, but account is not locked for pubkey SSH.
usermod -p "*" "$USER"
passwd -u "$USER" 2>/dev/null || true
usermod -s /bin/bash "$USER" 2>/dev/null || true
# Fail if still locked (! or !! prefix) so the outer retry loop keeps going.
PASS=$(getent shadow "$USER" | cut -d: -f2)
case "$PASS" in
  "!"*|"!!"*) echo "account $USER still locked (shadow=$PASS)" >&2; exit 1 ;;
esac
HOME_DIR=$(getent passwd "$USER" | cut -d: -f6)
install -d -m 700 -o "$USER" -g "$USER" "$HOME_DIR/.ssh"
KEY=$(printf %s "$KEY_B64" | base64 -d)
AUTH="$HOME_DIR/.ssh/authorized_keys"
touch "$AUTH"
chmod 600 "$AUTH"
chown "$USER":"$USER" "$AUTH"
if ! grep -qxF "$KEY" "$AUTH" 2>/dev/null; then
  printf "%s\n" "$KEY" >> "$AUTH"
fi
chown -R "$USER":"$USER" "$HOME_DIR/.ssh"
grep -qxF "$KEY" "$AUTH"
# Re-check lock after key write — cloud-init users module can race mid-script.
PASS=$(getent shadow "$USER" | cut -d: -f2)
case "$PASS" in
  "!"*|"!!"*) echo "account $USER re-locked during setup (shadow=$PASS)" >&2; exit 1 ;;
esac
'
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authorized_key_script_embeds_b64_and_user() {
        let key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeKey material test@host";
        let b64 = B64.encode(key.as_bytes());
        let script = authorized_key_remote_script("mybox", "ubuntu", &b64);
        assert!(script.contains("INSTANCE=mybox"));
        assert!(script.contains("USER=ubuntu"));
        assert!(script.contains(&format!("KEY_B64={b64}")));
        assert!(script.contains("authorized_keys"));
        assert!(script.contains("base64 -d"));
        assert!(script.contains("env USER="));
        assert!(script.contains(r#"usermod -p "*""#));
        assert!(script.contains("still locked"));
        assert!(script.contains("getent shadow"));
    }

    #[test]
    fn inject_once_rejects_empty_key() {
        let err =
            inject_authorized_key_once("exebox@host", "box", "ubuntu", "  ").unwrap_err();
        assert!(err.to_string().contains("empty"));
    }

    #[test]
    fn rejects_empty_key() {
        let err = ensure_authorized_key("exebox@host", "box", "ubuntu", "  ").unwrap_err();
        assert!(err.to_string().contains("empty"));
    }

    #[test]
    fn rejects_unsafe_user() {
        let err =
            ensure_authorized_key("exebox@host", "box", "ubuntu;rm", "ssh-ed25519 A").unwrap_err();
        assert!(err.to_string().contains("invalid guest user"));
    }

    #[test]
    fn kick_detached_symbol_exists() {
        // Compile-time presence; spawn would need a real SSH target.
        let _ = kick_pool_agent_detached as fn(&str) -> Result<()>;
    }
}
