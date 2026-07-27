use anyhow::{Context, Result};
use std::fs;
use std::path::{Path, PathBuf};

const BEGIN: &str = "# BEGIN EXEbox";
const END: &str = "# END EXEbox";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostEntry {
    pub host: String,
    pub user: String,
    pub proxy_jump: String,
    pub hostname: String,
    /// Private key path for `IdentityFile` (guest SSH). Empty = omit.
    pub identity_file: String,
}

impl HostEntry {
    pub fn render(&self) -> String {
        // ProxyCommand (not ProxyJump) so we can pin Exebox known_hosts for the jump host.
        // Guest HostName also uses the Exebox known_hosts — IPs are reused across recreates.
        let known = exebox_known_hosts_display();
        let identity = if self.identity_file.is_empty() {
            String::new()
        } else {
            format!("  IdentityFile {}\n  IdentitiesOnly yes\n", self.identity_file)
        };
        format!(
            "Host {host}\n  User {user}\n  ProxyCommand ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=\"{known}\" -W %h:%p {jump}\n  HostName {hn}\n  UserKnownHostsFile \"{known}\"\n  StrictHostKeyChecking accept-new\n{identity}",
            host = self.host,
            user = self.user,
            known = known,
            jump = self.proxy_jump,
            hn = self.hostname,
            identity = identity,
        )
    }
}

/// Private key path for a pubkey (strip trailing `.pub`).
pub fn identity_file_from_pubkey(pubkey: &Path) -> PathBuf {
    let s = pubkey.to_string_lossy();
    if let Some(stripped) = s.strip_suffix(".pub") {
        PathBuf::from(stripped)
    } else {
        pubkey.to_path_buf()
    }
}

fn exebox_known_hosts_display() -> String {
    dirs::config_dir()
        .map(|d| d.join("exebox").join("known_hosts"))
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| "~/.config/exebox/known_hosts".into())
}

pub fn exebox_known_hosts_path() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("exebox")
        .join("known_hosts")
}

/// Drop stale host keys for a guest (IP and/or DNS name).
/// Clears both the Exebox known_hosts and the default `~/.ssh/known_hosts`
/// so recreate-at-same-IP does not trip "REMOTE HOST IDENTIFICATION HAS CHANGED".
pub fn forget_host_keys(hosts: &[&str]) -> Result<()> {
    let exebox_kh = exebox_known_hosts_path();
    if let Some(parent) = exebox_kh.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if !exebox_kh.exists() {
        let _ = fs::File::create(&exebox_kh);
    }
    let mut files = vec![exebox_kh];
    if let Some(home) = dirs::home_dir() {
        files.push(home.join(".ssh").join("known_hosts"));
    }
    for host in hosts {
        let host = host.trim();
        if host.is_empty() {
            continue;
        }
        for file in &files {
            let _ = std::process::Command::new("ssh-keygen")
                .args(["-R", host, "-f"])
                .arg(file)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
    }
    Ok(())
}

pub fn default_ssh_config_path() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".ssh")
        .join("config")
}

/// Upsert a Host block inside the managed EXEbox region of an SSH config file.
pub fn upsert_host(config_path: &Path, entry: &HostEntry) -> Result<()> {
    let existing = if config_path.is_file() {
        fs::read_to_string(config_path)
            .with_context(|| format!("read {}", config_path.display()))?
    } else {
        String::new()
    };

    let updated = upsert_host_in_text(&existing, entry);
    if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent)
            .with_context(|| format!("mkdir {}", parent.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }
    fs::write(config_path, updated)
        .with_context(|| format!("write {}", config_path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(config_path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub fn remove_host(config_path: &Path, host: &str) -> Result<()> {
    if !config_path.is_file() {
        return Ok(());
    }
    let existing = fs::read_to_string(config_path)
        .with_context(|| format!("read {}", config_path.display()))?;
    let updated = remove_host_in_text(&existing, host);
    fs::write(config_path, updated)
        .with_context(|| format!("write {}", config_path.display()))?;
    Ok(())
}

pub fn upsert_host_in_text(text: &str, entry: &HostEntry) -> String {
    let (before, managed, after) = split_managed(text);
    let mut hosts = parse_managed_hosts(&managed);
    hosts.retain(|h| h.host != entry.host);
    hosts.push(entry.clone());
    hosts.sort_by(|a, b| a.host.cmp(&b.host));
    assemble(before, &hosts, after)
}

pub fn remove_host_in_text(text: &str, host: &str) -> String {
    let (before, managed, after) = split_managed(text);
    let mut hosts = parse_managed_hosts(&managed);
    hosts.retain(|h| h.host != host);
    assemble(before, &hosts, after)
}

fn split_managed(text: &str) -> (String, String, String) {
    let begin = text.find(BEGIN);
    let end = text.find(END);
    match (begin, end) {
        (Some(b), Some(e)) if e > b => {
            let before = text[..b].to_string();
            let managed_start = b + BEGIN.len();
            let managed = text[managed_start..e].to_string();
            let after = text[e + END.len()..].to_string();
            (before, managed, after)
        }
        _ => (text.to_string(), String::new(), String::new()),
    }
}

fn parse_managed_hosts(managed: &str) -> Vec<HostEntry> {
    let mut out = Vec::new();
    let mut cur_host: Option<String> = None;
    let mut user = String::new();
    let mut proxy_jump = String::new();
    let mut hostname = String::new();
    let mut identity_file = String::new();

    let flush = |out: &mut Vec<HostEntry>,
                 cur_host: &mut Option<String>,
                 user: &mut String,
                 proxy_jump: &mut String,
                 hostname: &mut String,
                 identity_file: &mut String| {
        if let Some(host) = cur_host.take() {
            if !host.is_empty() {
                out.push(HostEntry {
                    host,
                    user: std::mem::take(user),
                    proxy_jump: std::mem::take(proxy_jump),
                    hostname: std::mem::take(hostname),
                    identity_file: std::mem::take(identity_file),
                });
            }
        }
    };

    for line in managed.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("Host ") {
            flush(
                &mut out,
                &mut cur_host,
                &mut user,
                &mut proxy_jump,
                &mut hostname,
                &mut identity_file,
            );
            cur_host = Some(rest.trim().to_string());
            continue;
        }
        if cur_host.is_none() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let key = parts.next().unwrap_or("");
        let val = parts.collect::<Vec<_>>().join(" ");
        match key {
            "User" => user = val,
            "ProxyJump" => proxy_jump = val,
            "ProxyCommand" => {
                // Extract jump `user@host` from: ... -W %h:%p user@host
                if let Some(jump) = val.split_whitespace().last() {
                    proxy_jump = jump.to_string();
                }
            }
            "HostName" => hostname = val,
            "IdentityFile" => identity_file = val,
            _ => {}
        }
    }
    flush(
        &mut out,
        &mut cur_host,
        &mut user,
        &mut proxy_jump,
        &mut hostname,
        &mut identity_file,
    );
    out
}

fn assemble(before: String, hosts: &[HostEntry], after: String) -> String {
    let mut out = String::new();
    let before_trim = before.trim_end();
    if !before_trim.is_empty() {
        out.push_str(before_trim);
        out.push('\n');
        out.push('\n');
    }
    out.push_str(BEGIN);
    out.push('\n');
    for h in hosts {
        out.push_str(&h.render());
        out.push('\n');
    }
    out.push_str(END);
    out.push('\n');
    let after_trim = after.trim_start_matches('\n');
    if !after_trim.is_empty() {
        out.push('\n');
        out.push_str(after_trim);
        if !after_trim.ends_with('\n') {
            out.push('\n');
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upsert_and_remove() {
        let e1 = HostEntry {
            host: "a.exebox.dev".into(),
            user: "ubuntu".into(),
            proxy_jump: "exebox@1.2.3.4".into(),
            hostname: "10.0.0.2".into(),
            identity_file: "/home/u/.ssh/exebox".into(),
        };
        let e2 = HostEntry {
            host: "b.exebox.dev".into(),
            user: "ubuntu".into(),
            proxy_jump: "exebox@1.2.3.5".into(),
            hostname: "10.0.0.3".into(),
            identity_file: String::new(),
        };
        let t1 = upsert_host_in_text("", &e1);
        assert!(t1.contains("Host a.exebox.dev"));
        assert!(t1.contains(BEGIN));
        assert!(t1.contains("ProxyCommand"));
        assert!(t1.contains("UserKnownHostsFile"));
        assert!(t1.contains("UserKnownHostsFile \""));
        assert!(t1.contains("IdentityFile /home/u/.ssh/exebox"));
        assert!(t1.contains("IdentitiesOnly yes"));
        let t2 = upsert_host_in_text(&t1, &e2);
        assert!(t2.contains("Host a.exebox.dev"));
        assert!(t2.contains("Host b.exebox.dev"));
        let t3 = upsert_host_in_text(
            &t2,
            &HostEntry {
                hostname: "10.0.0.9".into(),
                ..e1.clone()
            },
        );
        assert!(t3.contains("10.0.0.9"));
        assert_eq!(t3.matches("Host a.exebox.dev").count(), 1);
        let t4 = remove_host_in_text(&t3, "a.exebox.dev");
        assert!(!t4.contains("Host a.exebox.dev"));
        assert!(t4.contains("Host b.exebox.dev"));
    }

    #[test]
    fn preserves_outside_block() {
        let existing = "Host other\n  HostName example.com\n";
        let e = HostEntry {
            host: "x.exebox.dev".into(),
            user: "ubuntu".into(),
            proxy_jump: "exebox@9.9.9.9".into(),
            hostname: "10.1.1.1".into(),
            identity_file: String::new(),
        };
        let out = upsert_host_in_text(existing, &e);
        assert!(out.contains("Host other"));
        assert!(out.contains("Host x.exebox.dev"));
    }

    #[test]
    fn identity_from_pubkey() {
        assert_eq!(
            identity_file_from_pubkey(Path::new("/home/u/.ssh/exebox.pub")),
            PathBuf::from("/home/u/.ssh/exebox")
        );
    }
}
