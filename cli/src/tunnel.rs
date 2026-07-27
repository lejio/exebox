//! SSH local port-forward to a worker's Incus HTTPS API (`127.0.0.1:8443`).

use anyhow::{bail, Context, Result};
use std::io::Read;
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const DEFAULT_REMOTE_INCUS_PORT: u16 = 8443;

pub struct SshTunnel {
    child: Child,
    pub local_port: u16,
    jump: String,
}

impl SshTunnel {
    /// Open `ssh -N -L 127.0.0.1:<local>:127.0.0.1:<remote> <jump>`.
    pub fn open(ssh_jump: &str, remote_port: Option<u16>) -> Result<Self> {
        let remote = remote_port.unwrap_or(DEFAULT_REMOTE_INCUS_PORT);
        let local_port = free_localhost_port()?;
        let known_hosts = exebox_known_hosts_path()?;

        let mut child = Command::new("ssh")
            .args([
                "-o",
                "BatchMode=yes",
                "-o",
                "ExitOnForwardFailure=yes",
                // Dedicated known_hosts so reimaged workers don't fight ~/.ssh/known_hosts.
                // Still records keys; delete that file after a reimage if needed.
                "-o",
                &format!("UserKnownHostsFile={}", known_hosts.display()),
                "-o",
                "StrictHostKeyChecking=accept-new",
                "-o",
                "ServerAliveInterval=30",
                "-N",
                "-L",
                &format!("127.0.0.1:{local_port}:127.0.0.1:{remote}"),
                ssh_jump,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .with_context(|| format!("spawn ssh tunnel to {ssh_jump}"))?;

        let addr: SocketAddr = format!("127.0.0.1:{local_port}")
            .parse()
            .context("parse local tunnel address")?;
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if let Some(status) = child.try_wait().context("poll ssh tunnel")? {
                let mut stderr = String::new();
                if let Some(mut s) = child.stderr.take() {
                    let _ = s.read_to_string(&mut stderr);
                }
                bail!(
                    "ssh tunnel to {ssh_jump} exited early ({status}): {}",
                    stderr.trim()
                );
            }
            if TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok() {
                break;
            }
            if Instant::now() > deadline {
                let _ = child.kill();
                let mut stderr = String::new();
                if let Some(mut s) = child.stderr.take() {
                    let _ = s.read_to_string(&mut stderr);
                }
                bail!(
                    "timed out waiting for ssh tunnel to {ssh_jump} (local :{local_port} → 127.0.0.1:{remote}). \
                     Check `ssh {ssh_jump}` and that Incus listens on the worker. ssh stderr: {}",
                    stderr.trim()
                );
            }
            thread::sleep(Duration::from_millis(100));
        }

        Ok(Self {
            child,
            local_port,
            jump: ssh_jump.to_string(),
        })
    }

    pub fn local_endpoint(&self) -> String {
        format!("https://127.0.0.1:{}", self.local_port)
    }
}

impl Drop for SshTunnel {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl std::fmt::Debug for SshTunnel {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SshTunnel")
            .field("local_port", &self.local_port)
            .field("jump", &self.jump)
            .finish()
    }
}

fn free_localhost_port() -> Result<u16> {
    let listener = TcpListener::bind("127.0.0.1:0").context("bind ephemeral port")?;
    let port = listener.local_addr()?.port();
    drop(listener);
    Ok(port)
}

fn exebox_known_hosts_path() -> Result<std::path::PathBuf> {
    let dir = dirs::config_dir().context("config dir")?.join("exebox");
    std::fs::create_dir_all(&dir).with_context(|| format!("mkdir {}", dir.display()))?;
    Ok(dir.join("known_hosts"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_ephemeral_port() {
        let p = free_localhost_port().unwrap();
        assert!(p > 0);
    }
}
