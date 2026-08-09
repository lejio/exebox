use crate::config::{default_proxy_port, guess_ssh_pubkey, Config, WorkerConfig};
use anyhow::{bail, Context, Result};
use clap::Args;
use serde::Deserialize;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Args, Debug)]
pub struct InitArgs {
    /// Path to Ansible inventory hosts.yml (auto-detects from repo root if omitted)
    #[arg(long)]
    inventory: Option<PathBuf>,

    /// Client certificate (default: repo incus-client/exebox-web.crt)
    #[arg(long)]
    cert: Option<PathBuf>,

    /// Client private key (default: repo incus-client/exebox-web.key)
    #[arg(long)]
    key: Option<PathBuf>,

    /// SSH public key to inject into guests
    #[arg(long)]
    ssh_pubkey: Option<PathBuf>,

    /// Hub public IP or hostname for Incus remotes (default: from inventory hub ansible_host)
    #[arg(long)]
    hub: Option<String>,

    /// Overwrite existing config
    #[arg(long)]
    force: bool,
}

#[derive(Debug, Deserialize)]
struct InventoryRoot {
    all: InventoryAll,
}

#[derive(Debug, Deserialize)]
struct InventoryAll {
    children: InventoryChildren,
}

#[derive(Debug, Deserialize)]
struct InventoryChildren {
    #[serde(default)]
    exebox: Option<InventoryGroup>,
    #[serde(default)]
    hubs: Option<InventoryGroup>,
    #[serde(default)]
    workers: Option<InventoryGroup>,
}

#[derive(Debug, Deserialize)]
struct InventoryGroup {
    #[serde(default)]
    hosts: BTreeMap<String, InventoryHost>,
}

#[derive(Debug, Deserialize, Default)]
struct InventoryHost {
    #[serde(default)]
    ansible_host: Option<String>,
    #[serde(default)]
    exebox_arch: Option<String>,
    #[serde(default)]
    exebox_role: Option<String>,
}

pub async fn run(args: InitArgs) -> Result<()> {
    let path = Config::config_path()?;
    if path.is_file() && !args.force {
        bail!(
            "config already exists at {} (pass --force to overwrite)",
            path.display()
        );
    }

    let repo = find_repo_root().unwrap_or_else(|| PathBuf::from("."));
    let inventory_path = args
        .inventory
        .unwrap_or_else(|| repo.join("infra/ansible/inventory/hosts.yml"));

    let cert = args.cert.unwrap_or_else(|| {
        repo.join("infra/ansible/inventory/group_vars/hubs/incus-client/exebox-web.crt")
    });
    let key = args.key.unwrap_or_else(|| {
        repo.join("infra/ansible/inventory/group_vars/hubs/incus-client/exebox-web.key")
    });
    if !cert.is_file() {
        bail!(
            "client cert not found at {} — run ./infra/scripts/bootstrap.sh --incus first",
            cert.display()
        );
    }
    if !key.is_file() {
        bail!("client key not found at {}", key.display());
    }

    let ssh_pubkey = args.ssh_pubkey.unwrap_or_else(guess_ssh_pubkey);
    if !ssh_pubkey.is_file() {
        bail!(
            "SSH public key not found at {} — create one or pass --ssh-pubkey",
            ssh_pubkey.display()
        );
    }

    let workers = if inventory_path.is_file() {
        load_workers_from_inventory(&inventory_path, args.hub.as_deref())?
    } else {
        bail!(
            "inventory not found at {} — pass --inventory or run from the exebox repo",
            inventory_path.display()
        );
    };

    if workers.is_empty() {
        bail!("no workers found in inventory");
    }

    let cfg = Config {
        client_cert: cert.canonicalize().unwrap_or(cert),
        client_key: key.canonicalize().unwrap_or(key),
        ssh_pubkey: ssh_pubkey.canonicalize().unwrap_or(ssh_pubkey),
        domain: "exebox.dev".into(),
        image: "ubuntu/24.04/cloud".into(),
        profile: "exebox".into(),
        guest_user: "ubuntu".into(),
        transport: crate::config::Transport::Ssh,
        guest_http_port: 80,
        pangolin: load_pangolin_secrets(&repo),
        workers,
    };

    let written = cfg.save()?;
    println!("Wrote {}", written.display());
    println!("Transport: ssh (local forward to worker Incus :8443)");
    if cfg.pangolin.is_some() {
        println!("Guest HTTPS: Pangolin Integration API configured");
    } else {
        println!(
            "Guest HTTPS: skipped (no pangolin_api_key/org_id in hubs/secrets.yml)"
        );
    }
    println!("Workers:");
    for w in &cfg.workers {
        println!(
            "  {}  {}  arch={}  kvm={}  jump={}",
            w.name, w.endpoint, w.arch, w.kvm, w.ssh_jump
        );
    }
    println!("Next: exebox up <name>");
    Ok(())
}

fn load_pangolin_secrets(repo: &Path) -> Option<crate::config::PangolinConfig> {
    let path = repo.join("infra/ansible/inventory/group_vars/hubs/secrets.yml");
    crate::pangolin::load_pangolin_from_secrets(&path)
}

fn find_repo_root() -> Option<PathBuf> {
    let mut dir = std::env::current_dir().ok()?;
    loop {
        if dir.join("infra/ansible/inventory").is_dir() && dir.join("cli").is_dir() {
            return Some(dir);
        }
        if !dir.pop() {
            return None;
        }
    }
}

fn load_workers_from_inventory(path: &Path, hub_override: Option<&str>) -> Result<Vec<WorkerConfig>> {
    let raw = fs::read_to_string(path).with_context(|| format!("read {}", path.display()))?;
    let inv: InventoryRoot =
        serde_yaml::from_str(&raw).with_context(|| format!("parse {}", path.display()))?;

    let hosts = inv
        .all
        .children
        .exebox
        .as_ref()
        .map(|g| &g.hosts)
        .context("inventory missing all.children.exebox.hosts")?;

    let hub_ip = hub_override
        .map(|s| s.to_string())
        .or_else(|| {
            inv.all
                .children
                .hubs
                .as_ref()
                .and_then(|g| g.hosts.keys().next())
                .and_then(|name| hosts.get(name))
                .and_then(|h| h.ansible_host.clone())
        })
        .context("cannot determine hub IP — pass --hub")?;

    let worker_names: Vec<String> = if let Some(wg) = &inv.all.children.workers {
        wg.hosts.keys().cloned().collect()
    } else {
        hosts
            .iter()
            .filter(|(_, h)| h.exebox_role.as_deref() == Some("worker"))
            .map(|(n, _)| n.clone())
            .collect()
    };

    let mut workers = Vec::new();
    for name in worker_names {
        let host = hosts
            .get(&name)
            .with_context(|| format!("worker '{name}' missing from exebox.hosts"))?;
        let ansible_host = host
            .ansible_host
            .as_deref()
            .with_context(|| format!("worker '{name}' missing ansible_host"))?;
        let port = default_proxy_port(&name).with_context(|| {
            format!("no default Incus proxy port for '{name}' — extend default_proxy_port map")
        })?;
        let arch = host
            .exebox_arch
            .clone()
            .unwrap_or_else(|| "amd64".into());
        workers.push(WorkerConfig {
            name: name.clone(),
            endpoint: format!("https://{hub_ip}:{port}"),
            fingerprint: None,
            arch,
            ssh_jump: format!("exebox@{ansible_host}"),
            // Contabo VDS usually has KVM; OCI Ampere often lacks nested /dev/kvm.
            // Prefer probing later; optimistic only for contabo-like names.
            kvm: name.contains("contabo"),
        });
    }
    workers.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(workers)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_fixture_style_inventory() {
        let yaml = r#"
all:
  children:
    exebox:
      hosts:
        exebox-contabo:
          ansible_host: "1.1.1.1"
          exebox_arch: "amd64"
          exebox_role: "worker"
        exebox-ionos-hub:
          ansible_host: "9.9.9.9"
          exebox_arch: "amd64"
          exebox_role: "hub"
        exebox-oci-a:
          ansible_host: "2.2.2.2"
          exebox_arch: "arm64"
          exebox_role: "worker"
    hubs:
      hosts:
        exebox-ionos-hub: {}
    workers:
      hosts:
        exebox-contabo: {}
        exebox-oci-a: {}
"#;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("hosts.yml");
        fs::write(&path, yaml).unwrap();
        let workers = load_workers_from_inventory(&path, None).unwrap();
        assert_eq!(workers.len(), 2);
        assert_eq!(workers[0].name, "exebox-contabo");
        assert_eq!(workers[0].endpoint, "https://9.9.9.9:9443");
        assert_eq!(workers[0].ssh_jump, "exebox@1.1.1.1");
        assert!(workers[0].kvm);
        assert_eq!(workers[1].endpoint, "https://9.9.9.9:9444");
        assert!(!workers[1].kvm);
    }
}
