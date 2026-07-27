//! Warm-pool instance helpers (markers + claim selection).

use crate::incus::{IncusClient, Instance};
use anyhow::Result;
use serde_json::{json, Map, Value};

pub const POOL_WARM: &str = "warm";
pub const POOL_ASSIGNED: &str = "assigned";
pub const STATE_READY: &str = "ready";

fn config_get<'a>(inst: &'a Instance, key: &str) -> Option<&'a str> {
    inst.config
        .as_ref()
        .and_then(|m| m.get(key))
        .and_then(|v| v.as_str())
}

/// Human alias from `user.exebox.name`, if set.
pub fn exebox_alias(inst: &Instance) -> Option<&str> {
    config_get(inst, "user.exebox.name").filter(|s| !s.is_empty())
}

/// True when the instance is warm-pool stock ready to claim.
pub fn is_warm_ready(inst: &Instance) -> bool {
    config_get(inst, "user.exebox.pool") == Some(POOL_WARM)
        && config_get(inst, "user.exebox.state") == Some(STATE_READY)
}

/// Warm stock already has the operator SSH key (`user.exebox.ssh_ready=1`).
pub fn is_ssh_ready(inst: &Instance) -> bool {
    matches!(
        config_get(inst, "user.exebox.ssh_ready"),
        Some("1") | Some("true") | Some("yes")
    )
}

/// Names of warm-ready instances on a worker (from a full instance list).
pub fn warm_ready_names(instances: &[Instance]) -> Vec<String> {
    instances
        .iter()
        .filter(|i| is_warm_ready(i))
        .map(|i| i.name.clone())
        .collect()
}

/// Reserved prefixes for opaque Incus ids / warm stock (not user aliases).
pub fn is_reserved_instance_prefix(name: &str) -> bool {
    name.starts_with("warm-") || name.starts_with("ebx-") || name.starts_with("ebxtmp-")
}

/// Claim a warm-ready instance by PATCH only (no Incus rename — running VMs cannot rename).
/// Returns the Incus instance id on success.
pub async fn claim_warm(
    client: &IncusClient,
    candidates: &[String],
    alias: &str,
    hostname: &str,
    instance_type: &str,
) -> Result<Option<String>> {
    for warm_name in candidates {
        let mut config = Map::new();
        config.insert("user.exebox.name".into(), json!(alias));
        config.insert("user.exebox.hostname".into(), json!(hostname));
        config.insert(
            "user.exebox.instance_type".into(),
            json!(instance_type),
        );
        config.insert("user.exebox.pool".into(), json!(POOL_ASSIGNED));
        config.insert("user.exebox.state".into(), json!(STATE_READY));
        match client.patch_instance_config(warm_name, config).await {
            Ok(()) => return Ok(Some(warm_name.clone())),
            Err(e) => {
                eprintln!("warm claim of '{warm_name}' failed (trying next): {e:#}");
            }
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inst(name: &str, pool: Option<&str>, state: Option<&str>) -> Instance {
        let mut cfg = Map::new();
        if let Some(p) = pool {
            cfg.insert("user.exebox.pool".into(), Value::String(p.into()));
        }
        if let Some(s) = state {
            cfg.insert("user.exebox.state".into(), Value::String(s.into()));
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
    fn detects_warm_ready() {
        assert!(is_warm_ready(&inst(
            "ebx-abcd1234",
            Some("warm"),
            Some("ready"),
        )));
        assert!(!is_warm_ready(&inst(
            "ebx-abcd1234",
            Some("warming"),
            Some("ready"),
        )));
    }

    #[test]
    fn detects_ssh_ready() {
        let mut ready = inst("ebx-abcd1234", Some("warm"), Some("ready"));
        assert!(!is_ssh_ready(&ready));
        if let Some(cfg) = ready.config.as_mut() {
            cfg.insert(
                "user.exebox.ssh_ready".into(),
                Value::String("1".into()),
            );
        }
        assert!(is_ssh_ready(&ready));
    }

    #[test]
    fn lists_warm_ready_names() {
        let list = vec![
            inst("ebx-aaaabbbb", Some("warm"), Some("ready")),
            inst("mybox", Some("assigned"), Some("ready")),
            inst("ebx-ccccdddd", Some("warming"), Some("pending")),
            inst("warm-eeeeffff", Some("warm"), Some("ready")),
        ];
        let names = warm_ready_names(&list);
        assert_eq!(
            names,
            vec!["ebx-aaaabbbb".to_string(), "warm-eeeeffff".to_string()]
        );
    }

    #[test]
    fn reserved_prefixes() {
        assert!(is_reserved_instance_prefix("warm-abcd1234"));
        assert!(is_reserved_instance_prefix("ebx-abcd1234"));
        assert!(is_reserved_instance_prefix("ebxtmp-abcd"));
        assert!(!is_reserved_instance_prefix("mybox"));
    }
}
