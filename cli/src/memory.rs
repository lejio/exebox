//! Sandbox RAM size (`limits.memory`) — 1GiB default, optional 2GiB / 4GiB.

use anyhow::{bail, Result};

/// Default Incus `limits.memory` (matches warm-pool slot size).
pub const DEFAULT_LIMITS_MEMORY: &str = "1GiB";

/// Parse CLI/API memory into an Incus `limits.memory` value (`1GiB` / `2GiB` / `4GiB`).
///
/// Accepts `1`, `2`, `4`, `1G`, `2G`, `4G`, `1GiB`, `2GiB`, `4GiB` (case-insensitive).
pub fn parse_limits_memory(raw: &str) -> Result<&'static str> {
    let s = raw.trim().to_ascii_lowercase();
    let gib = match s.as_str() {
        "1" | "1g" | "1gb" | "1gib" => 1u32,
        "2" | "2g" | "2gb" | "2gib" => 2,
        "4" | "4g" | "4gb" | "4gib" => 4,
        _ => bail!(
            "invalid --memory '{raw}' (allowed: 1, 2, 4 or 1GiB, 2GiB, 4GiB)"
        ),
    };
    match gib {
        1 => Ok("1GiB"),
        2 => Ok("2GiB"),
        4 => Ok("4GiB"),
        _ => unreachable!(),
    }
}

/// Warm stock is always 1GiB — only claim when the requested size matches.
pub fn allows_warm_claim(limits_memory: &str) -> bool {
    limits_memory == DEFAULT_LIMITS_MEMORY
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_common_forms() {
        assert_eq!(parse_limits_memory("1").unwrap(), "1GiB");
        assert_eq!(parse_limits_memory("2G").unwrap(), "2GiB");
        assert_eq!(parse_limits_memory("4GiB").unwrap(), "4GiB");
        assert_eq!(parse_limits_memory(" 2gib ").unwrap(), "2GiB");
    }

    #[test]
    fn rejects_unsupported() {
        assert!(parse_limits_memory("8").is_err());
        assert!(parse_limits_memory("1.5").is_err());
        assert!(parse_limits_memory("").is_err());
    }

    #[test]
    fn warm_only_for_default() {
        assert!(allows_warm_claim("1GiB"));
        assert!(!allows_warm_claim("2GiB"));
        assert!(!allows_warm_claim("4GiB"));
    }
}
