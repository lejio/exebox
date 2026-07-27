//! Resolve human aliases to Incus instance IDs.

use crate::config::{Config, WorkerConfig};
use crate::incus::{Instance, IncusClient};
use crate::pool;
use anyhow::{bail, Result};
use std::path::Path;
use std::process;
use std::time::{SystemTime, UNIX_EPOCH};

/// Opaque durable Incus instance id (`ebx-<8hex>`).
pub fn new_instance_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u32)
        .unwrap_or(0);
    let mixed = nanos ^ process::id();
    format!("ebx-{mixed:08x}")
}

/// Match by `user.exebox.name` first, then exact Incus instance name (legacy).
pub fn match_instance<'a>(instances: &'a [Instance], query: &str) -> Option<&'a Instance> {
    if let Some(inst) = instances
        .iter()
        .find(|i| pool::exebox_alias(i) == Some(query))
    {
        return Some(inst);
    }
    instances.iter().find(|i| i.name == query)
}

/// Collect (worker, taken_name) pairs for uniqueness: Incus ids + human aliases.
pub fn taken_names(worker: &str, instances: &[Instance]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for inst in instances {
        out.push((worker.to_string(), inst.name.clone()));
        if let Some(alias) = pool::exebox_alias(inst) {
            if alias != inst.name {
                out.push((worker.to_string(), alias.to_string()));
            }
        }
    }
    out
}

/// Find a sandbox by alias (or raw instance id) across reachable workers.
pub async fn find_sandbox<'a>(
    cfg: &'a Config,
    cert: &Path,
    key: &Path,
    query: &str,
) -> Result<(&'a WorkerConfig, IncusClient, Instance)> {
    for w in &cfg.workers {
        let client = match IncusClient::connect(w, cert, key, cfg.transport) {
            Ok(c) => c,
            Err(e) => {
                eprintln!("worker {} connect error: {e:#}", w.name);
                continue;
            }
        };
        if let Err(e) = client.ping().await {
            eprintln!("worker {} unreachable: {e:#}", w.name);
            continue;
        }
        let list = match client.list_instances().await {
            Ok(l) => l,
            Err(e) => {
                eprintln!("worker {} list error: {e:#}", w.name);
                continue;
            }
        };
        if let Some(inst) = match_instance(&list, query) {
            return Ok((w, client, inst.clone()));
        }
    }
    bail!("sandbox '{query}' not found on any reachable worker")
}

/// Ensure neither Incus id nor alias is already taken.
pub fn ensure_alias_free(existing: &[(String, String)], alias: &str) -> Result<()> {
    if let Some((worker, _)) = existing.iter().find(|(_, n)| n == alias) {
        bail!("sandbox '{alias}' already exists on worker '{worker}'");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Map, Value};

    fn inst(name: &str, alias: Option<&str>) -> Instance {
        let mut cfg = Map::new();
        if let Some(a) = alias {
            cfg.insert("user.exebox.name".into(), Value::String(a.into()));
        }
        Instance {
            name: name.into(),
            r#type: Some("container".into()),
            status: Some("Running".into()),
            architecture: None,
            config: Some(cfg),
        }
    }

    #[test]
    fn prefers_alias_over_raw_name() {
        let list = vec![
            inst("ebx-aaaabbbb", Some("mybox")),
            inst("other", None),
        ];
        let m = match_instance(&list, "mybox").unwrap();
        assert_eq!(m.name, "ebx-aaaabbbb");
    }

    #[test]
    fn falls_back_to_instance_name() {
        let list = vec![inst("legacy-box", None)];
        let m = match_instance(&list, "legacy-box").unwrap();
        assert_eq!(m.name, "legacy-box");
    }

    #[test]
    fn taken_includes_alias() {
        let list = vec![inst("ebx-11112222", Some("mybox"))];
        let taken = taken_names("w1", &list);
        assert!(taken.iter().any(|(_, n)| n == "ebx-11112222"));
        assert!(taken.iter().any(|(_, n)| n == "mybox"));
    }

    #[test]
    fn instance_id_prefix() {
        let id = new_instance_id();
        assert!(id.starts_with("ebx-"));
        assert_eq!(id.len(), 12);
    }

    #[test]
    fn ensure_alias_free_checks() {
        let existing = vec![("w1".into(), "mybox".into())];
        assert!(ensure_alias_free(&existing, "mybox").is_err());
        assert!(ensure_alias_free(&existing, "other").is_ok());
    }
}
