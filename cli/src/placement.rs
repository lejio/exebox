use crate::config::WorkerConfig;
use anyhow::{bail, Result};

/// Pick a reachable worker for `want_arch`.
/// Prefer KVM workers (VMs); fall back to non-KVM (system containers).
/// Within each tier, prefer workers that already have warm-ready stock.
pub fn pick_worker<'a>(
    workers: &'a [WorkerConfig],
    want_arch: &str,
    reachable: &dyn Fn(&str) -> bool,
    has_warm: &dyn Fn(&str) -> bool,
) -> Result<&'a WorkerConfig> {
    let arch = normalize_arch(want_arch);

    let pick = |pred: &dyn Fn(&WorkerConfig) -> bool| -> Option<&'a WorkerConfig> {
        // Prefer warm stock within the tier.
        if let Some(w) = workers
            .iter()
            .find(|w| pred(w) && reachable(&w.name) && has_warm(&w.name))
        {
            return Some(w);
        }
        workers
            .iter()
            .find(|w| pred(w) && reachable(&w.name))
    };

    if let Some(w) = pick(&|w| w.kvm && normalize_arch(&w.arch) == arch) {
        return Ok(w);
    }
    if let Some(w) = pick(&|w| w.kvm) {
        return Ok(w);
    }
    if let Some(w) = pick(&|w| !w.kvm && normalize_arch(&w.arch) == arch) {
        return Ok(w);
    }
    if let Some(w) = pick(&|_| true) {
        return Ok(w);
    }
    bail!("no reachable worker for arch '{arch}' — check SSH tunnels / remotes")
}

pub fn normalize_arch(arch: &str) -> String {
    match arch.to_lowercase().as_str() {
        "x86_64" | "amd64" | "x64" => "amd64".into(),
        "aarch64" | "arm64" => "arm64".into(),
        other => other.to_string(),
    }
}

pub fn host_arch() -> String {
    normalize_arch(std::env::consts::ARCH)
}

/// Arch preference for placement: host arch if any reachable worker matches it;
/// else prefer amd64 when a KVM amd64 worker exists; else host arch (for arm64 containers).
pub fn placement_arch(workers: &[WorkerConfig], reachable: &dyn Fn(&str) -> bool) -> String {
    let host = host_arch();
    let host_reachable = workers
        .iter()
        .any(|w| normalize_arch(&w.arch) == host && reachable(&w.name));
    if host_reachable {
        return host;
    }
    if workers
        .iter()
        .any(|w| w.kvm && normalize_arch(&w.arch) == "amd64" && reachable(&w.name))
    {
        return "amd64".into();
    }
    host
}

/// Incus instance type for a worker (or explicit override).
pub fn instance_type_for(kvm: bool, override_ty: Option<&str>) -> Result<&'static str> {
    match override_ty.map(|s| s.to_ascii_lowercase()) {
        Some(ref s) if s == "vm" || s == "virtual-machine" => Ok("virtual-machine"),
        Some(ref s) if s == "container" || s == "ct" => Ok("container"),
        Some(other) => bail!("invalid --type '{other}' (use vm or container)"),
        None if kvm => Ok("virtual-machine"),
        None => Ok("container"),
    }
}

pub fn ensure_name_free(existing: &[(String, String)], name: &str) -> Result<()> {
    crate::resolve::ensure_alias_free(existing, name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn worker(name: &str, arch: &str, kvm: bool) -> WorkerConfig {
        WorkerConfig {
            name: name.into(),
            endpoint: format!("https://hub:9443"),
            fingerprint: None,
            arch: arch.into(),
            ssh_jump: format!("exebox@{name}"),
            kvm,
        }
    }

    #[test]
    fn picks_matching_arch_kvm() {
        let workers = vec![
            worker("exebox-oci-a", "arm64", false),
            worker("exebox-contabo", "amd64", true),
        ];
        let w = pick_worker(&workers, "amd64", &|_| true, &|_| false).unwrap();
        assert_eq!(w.name, "exebox-contabo");
    }

    #[test]
    fn prefers_kvm_over_container_same_arch() {
        let workers = vec![
            worker("exebox-oci-a", "arm64", false),
            worker("exebox-kvm-arm", "arm64", true),
        ];
        let w = pick_worker(&workers, "arm64", &|_| true, &|_| false).unwrap();
        assert_eq!(w.name, "exebox-kvm-arm");
    }

    #[test]
    fn falls_back_to_container_when_no_kvm() {
        let workers = vec![
            worker("exebox-oci-a", "arm64", false),
            worker("exebox-oci-b", "arm64", false),
        ];
        let w = pick_worker(&workers, "arm64", &|_| true, &|_| false).unwrap();
        assert_eq!(w.name, "exebox-oci-a");
    }

    #[test]
    fn skips_offline() {
        let workers = vec![
            worker("exebox-contabo", "amd64", true),
            worker("exebox-oci-a", "arm64", false),
        ];
        let w = pick_worker(&workers, "amd64", &|n| n == "exebox-oci-a", &|_| false).unwrap();
        assert_eq!(w.name, "exebox-oci-a");
    }

    #[test]
    fn prefers_warm_within_kvm_tier() {
        let workers = vec![
            worker("exebox-kvm-a", "amd64", true),
            worker("exebox-kvm-b", "amd64", true),
        ];
        let w = pick_worker(
            &workers,
            "amd64",
            &|_| true,
            &|n| n == "exebox-kvm-b",
        )
        .unwrap();
        assert_eq!(w.name, "exebox-kvm-b");
    }

    #[test]
    fn warm_does_not_override_kvm_preference() {
        let workers = vec![
            worker("exebox-oci-a", "arm64", false),
            worker("exebox-kvm-arm", "arm64", true),
        ];
        // Warm only on container worker — still prefer KVM.
        let w = pick_worker(
            &workers,
            "arm64",
            &|_| true,
            &|n| n == "exebox-oci-a",
        )
        .unwrap();
        assert_eq!(w.name, "exebox-kvm-arm");
    }

    #[test]
    fn name_collision() {
        let existing = vec![("exebox-contabo".into(), "mybox".into())];
        assert!(ensure_name_free(&existing, "mybox").is_err());
        assert!(ensure_name_free(&existing, "other").is_ok());
    }

    #[test]
    fn placement_prefers_amd64_kvm_when_no_arm_reachable() {
        let workers = vec![
            worker("exebox-oci-a", "arm64", false),
            worker("exebox-contabo", "amd64", true),
        ];
        // Only contabo reachable → arch amd64
        let arch = placement_arch(&workers, &|n| n == "exebox-contabo");
        assert_eq!(arch, "amd64");
        let w = pick_worker(
            &workers,
            &arch,
            &|n| n == "exebox-contabo",
            &|_| false,
        )
        .unwrap();
        assert_eq!(w.name, "exebox-contabo");
    }

    #[test]
    fn instance_type_from_kvm() {
        assert_eq!(instance_type_for(true, None).unwrap(), "virtual-machine");
        assert_eq!(instance_type_for(false, None).unwrap(), "container");
        assert_eq!(
            instance_type_for(false, Some("vm")).unwrap(),
            "virtual-machine"
        );
        assert_eq!(
            instance_type_for(true, Some("container")).unwrap(),
            "container"
        );
        assert!(instance_type_for(true, Some("weird")).is_err());
    }
}
