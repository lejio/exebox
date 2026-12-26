use anyhow::{bail, Result};
use regex::Regex;
use std::sync::OnceLock;

use crate::pangolin::is_reserved_guest_subdomain;
use crate::pool::is_reserved_instance_prefix;

/// DNS-safe sandbox name: lowercase alphanumeric + hyphens, 1–63 chars, no leading/trailing hyphen.
pub fn validate_name(name: &str) -> Result<()> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$").expect("name regex")
    });
    if name.is_empty() {
        bail!("sandbox name must not be empty");
    }
    if name.len() > 63 {
        bail!("sandbox name must be at most 63 characters");
    }
    if is_reserved_instance_prefix(name) {
        bail!(
            "invalid sandbox name '{name}' — names starting with 'warm-', 'ebx-', or 'ebxtmp-' \
             are reserved for Incus instance ids"
        );
    }
    if is_reserved_guest_subdomain(name) {
        bail!(
            "invalid sandbox name '{name}' — reserved for hub services \
             (app/agent/api/ci/pangolin/www)"
        );
    }
    if !re.is_match(name) {
        bail!(
            "invalid sandbox name '{name}' — use lowercase letters, digits, and hyphens \
             (DNS label for <name>.exebox.dev)"
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_valid() {
        validate_name("mybox").unwrap();
        validate_name("a").unwrap();
        validate_name("env-01").unwrap();
    }

    #[test]
    fn rejects_invalid() {
        assert!(validate_name("").is_err());
        assert!(validate_name("-bad").is_err());
        assert!(validate_name("Bad").is_err());
        assert!(validate_name("has_underscore").is_err());
        assert!(validate_name(&"x".repeat(64)).is_err());
        assert!(validate_name("warm-abcd1234").is_err());
        assert!(validate_name("warm-x").is_err());
        assert!(validate_name("ebx-abcd1234").is_err());
        assert!(validate_name("ebxtmp-abcd").is_err());
        assert!(validate_name("app").is_err());
        assert!(validate_name("agent").is_err());
        assert!(validate_name("api").is_err());
        assert!(validate_name("ci").is_err());
        assert!(validate_name("pangolin").is_err());
    }
}
