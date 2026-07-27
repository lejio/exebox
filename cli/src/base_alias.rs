//! Saved-base image aliases live under `exebox/base/<alias>` on each worker.

use anyhow::{bail, Result};
use regex::Regex;
use std::sync::OnceLock;

pub const BASE_ALIAS_PREFIX: &str = "exebox/base/";

/// Validate a user-facing base alias (no path separators).
pub fn validate_base_alias(alias: &str) -> Result<()> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$").expect("base alias regex")
    });
    if alias.is_empty() {
        bail!("base alias must not be empty");
    }
    if alias.contains('/') {
        bail!("base alias must not contain '/' — use a short name like 'mybase'");
    }
    if !re.is_match(alias) {
        bail!(
            "invalid base alias '{alias}' — use lowercase letters, digits, and hyphens"
        );
    }
    Ok(())
}

/// Full Incus image alias for a saved base.
pub fn full_alias(alias: &str) -> String {
    format!("{BASE_ALIAS_PREFIX}{alias}")
}

/// Strip `exebox/base/` prefix; returns None if not a base alias.
pub fn short_alias(full: &str) -> Option<&str> {
    full.strip_prefix(BASE_ALIAS_PREFIX)
        .filter(|s| !s.is_empty() && !s.contains('/'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip() {
        assert_eq!(full_alias("mybase"), "exebox/base/mybase");
        assert_eq!(short_alias("exebox/base/mybase"), Some("mybase"));
        assert_eq!(short_alias("ubuntu/24.04/cloud"), None);
        assert_eq!(short_alias("exebox/base/"), None);
    }

    #[test]
    fn validates() {
        validate_base_alias("mybase").unwrap();
        assert!(validate_base_alias("").is_err());
        assert!(validate_base_alias("exebox/base/x").is_err());
        assert!(validate_base_alias("Bad").is_err());
    }
}
