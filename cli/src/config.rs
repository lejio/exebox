use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// How the CLI reaches Incus on workers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Transport {
    /// SSH local forward to worker `127.0.0.1:8443` (default; works without public 9443–9445).
    #[default]
    Ssh,
    /// Direct HTTPS to hub Pangolin raw TCP remotes (`endpoint` in config).
    Https,
}

/// Pangolin Integration API credentials for guest HTTPS routing.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PangolinConfig {
    /// e.g. `https://api.exebox.dev/v1`
    pub api_base: String,
    pub api_key: String,
    pub org_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Config {
    pub client_cert: PathBuf,
    pub client_key: PathBuf,
    pub ssh_pubkey: PathBuf,
    #[serde(default = "default_domain")]
    pub domain: String,
    #[serde(default = "default_image")]
    pub image: String,
    #[serde(default = "default_profile")]
    pub profile: String,
    #[serde(default = "default_guest_user")]
    pub guest_user: String,
    /// Reach Incus via SSH tunnel (default) or public hub remotes.
    #[serde(default)]
    pub transport: Transport,
    /// Guest HTTP listen port for Pangolin target (default 80).
    #[serde(default = "default_guest_http_port")]
    pub guest_http_port: u16,
    /// When set, `exebox up`/`down` manage `https://<name>.<domain>` via Pangolin.
    #[serde(default)]
    pub pangolin: Option<PangolinConfig>,
    pub workers: Vec<WorkerConfig>,
}

fn default_domain() -> String {
    "exebox.dev".into()
}
fn default_image() -> String {
    "ubuntu/24.04/cloud".into()
}
fn default_profile() -> String {
    "exebox".into()
}
fn default_guest_user() -> String {
    "ubuntu".into()
}
fn default_guest_http_port() -> u16 {
    80
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkerConfig {
    pub name: String,
    /// Public Incus remote via hub (used when `transport` is `https`).
    pub endpoint: String,
    #[serde(default)]
    pub fingerprint: Option<String>,
    #[serde(default)]
    pub arch: String,
    /// `user@host` for ProxyJump / SSH tunnel onto the worker
    pub ssh_jump: String,
    /// Whether the worker can run KVM VMs
    #[serde(default = "default_true")]
    pub kvm: bool,
}

fn default_true() -> bool {
    true
}

impl Config {
    pub fn config_path() -> Result<PathBuf> {
        let dir = dirs::config_dir().context("cannot resolve config directory")?;
        Ok(dir.join("exebox").join("config.json"))
    }

    pub fn load() -> Result<Self> {
        let path = Self::config_path()?;
        if !path.is_file() {
            bail!(
                "missing config at {} — run `exebox init` first",
                path.display()
            );
        }
        let raw = fs::read_to_string(&path)
            .with_context(|| format!("read {}", path.display()))?;
        let cfg: Config = serde_json::from_str(&raw)
            .with_context(|| format!("parse {}", path.display()))?;
        Ok(cfg)
    }

    pub fn save(&self) -> Result<PathBuf> {
        let path = Self::config_path()?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .with_context(|| format!("mkdir {}", parent.display()))?;
        }
        let raw = serde_json::to_string_pretty(self)?;
        fs::write(&path, format!("{raw}\n"))
            .with_context(|| format!("write {}", path.display()))?;
        Ok(path)
    }

    pub fn hostname_for(&self, name: &str) -> String {
        format!("{name}.{}", self.domain)
    }

    pub fn expand_home(path: &Path) -> PathBuf {
        if let Some(s) = path.to_str() {
            if let Some(rest) = s.strip_prefix("~/") {
                if let Some(home) = dirs::home_dir() {
                    return home.join(rest);
                }
            }
        }
        path.to_path_buf()
    }
}

/// Default hub Incus proxy ports (must match Ansible `incus_proxy_port_map`).
pub fn default_proxy_port(worker: &str) -> Option<u16> {
    match worker {
        "exebox-contabo" => Some(9443),
        "exebox-oci-a" => Some(9444),
        "exebox-oci-b" => Some(9445),
        _ => None,
    }
}

pub fn guess_ssh_pubkey() -> PathBuf {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    // Prefer a dedicated Exebox key when present (common for Ansible/worker access).
    for name in [
        "exebox.pub",
        "id_ed25519.pub",
        "id_ecdsa.pub",
        "id_rsa.pub",
    ] {
        let p = home.join(".ssh").join(name);
        if p.is_file() {
            return p;
        }
    }
    home.join(".ssh").join("id_ed25519.pub")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proxy_ports() {
        assert_eq!(default_proxy_port("exebox-contabo"), Some(9443));
        assert_eq!(default_proxy_port("exebox-oci-b"), Some(9445));
        assert_eq!(default_proxy_port("unknown"), None);
    }

    #[test]
    fn transport_default_is_ssh() {
        let raw = r#"{
            "client_cert": "/c.crt",
            "client_key": "/c.key",
            "ssh_pubkey": "/k.pub",
            "workers": []
        }"#;
        let cfg: Config = serde_json::from_str(raw).unwrap();
        assert_eq!(cfg.transport, Transport::Ssh);
    }
}
