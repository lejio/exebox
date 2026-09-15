use crate::base_alias::{self, full_alias};
use crate::cloudinit;
use crate::config::Config;
use crate::discover::discover_worker;
use crate::incus::{CreateInstanceOpts, ImageSource, IncusClient};
use crate::memory::{self, DEFAULT_LIMITS_MEMORY};
use crate::name::validate_name;
use crate::netalloc::{allocate_guest_ip, parse_gateway_cidr, static_network_config};
use crate::placement::{instance_type_for, pick_worker, placement_arch};
use crate::pool::{self, is_ssh_ready, warm_ready_names};
use crate::resolve::{ensure_alias_free, new_instance_id, taken_names};
use crate::ssh_config::{self, HostEntry};
use anyhow::{bail, Context, Result};
use clap::Args;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::net::Ipv4Addr;
use std::time::Duration;
use tokio::task::JoinSet;

#[derive(Args, Debug)]
pub struct UpArgs {
    /// Sandbox name (becomes <name>.exebox.dev)
    name: String,

    /// Prefer this worker
    #[arg(long)]
    worker: Option<String>,

    /// Override image alias (default from config, e.g. ubuntu/24.04/cloud)
    #[arg(long)]
    image: Option<String>,

    /// Launch from a saved base (exebox/base/<alias> on the worker)
    #[arg(long)]
    from: Option<String>,

    /// Force instance type: `vm` or `container` (default: vm if worker.kvm, else container)
    #[arg(long, value_name = "vm|container")]
    r#type: Option<String>,

    /// RAM limit: 1, 2, or 4 (GiB). Default 1. Sizes above 1GiB skip warm-pool claim.
    #[arg(long, value_name = "1|2|4")]
    memory: Option<String>,
}

impl UpArgs {
    /// Construct args for `exebox deploy` when the sandbox is missing.
    pub fn for_deploy(name: String, memory: Option<String>, worker: Option<String>) -> Self {
        Self {
            name,
            worker,
            image: None,
            from: None,
            r#type: None,
            memory,
        }
    }
}

pub async fn run(args: UpArgs) -> Result<()> {
    validate_name(&args.name)?;
    if args.from.is_some() && args.image.is_some() {
        bail!("use either --from <base> or --image <alias>, not both");
    }
    let limits_memory = match &args.memory {
        Some(raw) => memory::parse_limits_memory(raw)?,
        None => DEFAULT_LIMITS_MEMORY,
    };
    let cfg = Config::load()?;
    let cert = Config::expand_home(&cfg.client_cert);
    let key = Config::expand_home(&cfg.client_key);
    let pubkey_path = Config::expand_home(&cfg.ssh_pubkey);
    let pubkey = fs::read_to_string(&pubkey_path)
        .with_context(|| format!("read SSH pubkey {}", pubkey_path.display()))?;

    let hostname = cfg.hostname_for(&args.name);

    let base_full = if let Some(alias) = &args.from {
        base_alias::validate_base_alias(alias)?;
        Some(full_alias(alias))
    } else {
        None
    };
    let remote_image = args.image.as_deref().unwrap_or(&cfg.image);

    let mut existing: Vec<(String, String)> = Vec::new();
    let mut online: Vec<String> = Vec::new();
    let mut warm_by_worker: HashMap<String, Vec<String>> = HashMap::new();
    let mut ssh_ready_by_id: HashMap<String, bool> = HashMap::new();
    let mut workers_with_base: HashSet<String> = HashSet::new();
    let mut clients: HashMap<String, IncusClient> = HashMap::new();

    let mut set = JoinSet::new();
    for w in cfg.workers.clone() {
        let cert = cert.clone();
        let key = key.clone();
        let transport = cfg.transport;
        let base = base_full.clone();
        set.spawn(async move { discover_worker(w, cert, key, transport, base).await });
    }

    while let Some(joined) = set.join_next().await {
        match joined {
            Ok(Ok(disc)) => {
                warm_by_worker.insert(
                    disc.worker_name.clone(),
                    warm_ready_names(&disc.instances),
                );
                for inst in &disc.instances {
                    if is_ssh_ready(inst) {
                        ssh_ready_by_id.insert(inst.name.clone(), true);
                    }
                }
                existing.extend(taken_names(&disc.worker_name, &disc.instances));
                if disc.has_base {
                    workers_with_base.insert(disc.worker_name.clone());
                }
                online.push(disc.worker_name.clone());
                clients.insert(disc.worker_name, disc.client);
            }
            Ok(Err(e)) => eprintln!("worker unreachable: {e:#}"),
            Err(e) => eprintln!("worker discover task failed: {e:#}"),
        }
    }

    ensure_alias_free(&existing, &args.name)?;

    let reachable = |name: &str| {
        if base_full.is_some() {
            workers_with_base.contains(name)
        } else {
            online.iter().any(|n| n == name)
        }
    };
    // Warm claim only for default 1GiB + simplestreams creates — not bases / larger RAM.
    let use_warm = base_full.is_none() && memory::allows_warm_claim(limits_memory);
    let has_warm = |name: &str| {
        if !use_warm {
            return false;
        }
        warm_by_worker
            .get(name)
            .map(|v| !v.is_empty())
            .unwrap_or(false)
    };

    let worker = if let Some(want) = &args.worker {
        let w = cfg
            .workers
            .iter()
            .find(|w| &w.name == want)
            .with_context(|| format!("unknown worker '{want}'"))?;
        if !reachable(&w.name) {
            if base_full.is_some() {
                bail!(
                    "worker '{}' does not have base '{}' (or is unreachable)",
                    w.name,
                    args.from.as_deref().unwrap_or("")
                );
            }
            bail!("worker '{}' is not reachable via Incus API", w.name);
        }
        w
    } else {
        pick_worker(
            &cfg.workers,
            &placement_arch(&cfg.workers, &reachable),
            &reachable,
            &has_warm,
        )
        .with_context(|| {
            if args.from.is_some() {
                format!(
                    "no reachable worker has base '{}' — run `exebox bases` / `exebox save`",
                    args.from.as_deref().unwrap_or("")
                )
            } else {
                "no reachable worker".into()
            }
        })?
    };

    let instance_type = instance_type_for(worker.kvm, args.r#type.as_deref())?;
    if instance_type == "virtual-machine" && !worker.kvm {
        bail!(
            "worker '{}' has no KVM (kvm=false) — cannot create a VM. \
             Omit --type, use --type container, or pass --worker with KVM",
            worker.name
        );
    }

    let client = clients
        .remove(&worker.name)
        .context("internal: missing client for chosen worker")?;

    let kind = if instance_type == "virtual-machine" {
        "VM"
    } else {
        "container"
    };

    let warm_candidates = if use_warm {
        warm_by_worker
            .get(&worker.name)
            .cloned()
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let claimed_id = pool::claim_warm(
        &client,
        &warm_candidates,
        &args.name,
        &hostname,
        instance_type,
    )
    .await?;

    let (instance_id, ip, warm_claim) = if let Some(id) = claimed_id {
        println!(
            "Claimed warm {kind} '{id}' as '{}' on {}…",
            args.name, worker.name
        );
        let ip = client
            .guest_ipv4(&id)
            .await
            .context("read claimed instance IP")?;
        (id, ip, true)
    } else {
        // Cold create under opaque ebx-<hex>; alias is the user name.
        let instance_id = new_instance_id();
        let net = client
            .network("incusbr0")
            .await
            .context("read incusbr0 network")?;
        let gateway_cidr = net
            .get("config")
            .and_then(|c| c.get("ipv4.address"))
            .and_then(|v| v.as_str())
            .context("incusbr0 missing config.ipv4.address")?
            .to_string();
        let (gateway, prefix) = parse_gateway_cidr(&gateway_cidr)?;

        let mut used: HashSet<Ipv4Addr> = HashSet::new();
        used.insert(gateway);
        for (_, inst_name) in existing.iter().filter(|(w, _)| w == &worker.name) {
            if let Ok(st) = client.instance_state(inst_name).await {
                if let Some(ip) = st.primary_ipv4() {
                    if let Ok(v4) = ip.parse::<Ipv4Addr>() {
                        used.insert(v4);
                    }
                }
            }
        }
        let guest_ip = allocate_guest_ip(&gateway_cidr, &instance_id, &used)?;
        let network_config = static_network_config(guest_ip, gateway, prefix);
        let user_data = cloudinit::user_data(&hostname, &pubkey);

        let image = if let Some(ref full) = base_full {
            ImageSource::Local(full.as_str())
        } else {
            ImageSource::Remote(remote_image)
        };
        let image_label = match image {
            ImageSource::Local(a) => a,
            ImageSource::Remote(a) => a,
        };

        println!(
            "Creating {kind} '{instance_id}' as '{}' on {} (image {}, profile {}, memory {limits_memory}, ip {guest_ip}/{prefix})…",
            args.name, worker.name, image_label, cfg.profile
        );
        let opts = CreateInstanceOpts {
            name: &instance_id,
            alias: &args.name,
            instance_type,
            image,
            profile: &cfg.profile,
            user_data: &user_data,
            network_config: &network_config,
            hostname: &hostname,
            ephemeral: false,
            limits_memory,
        };
        client
            .create_instance(&opts)
            .await
            .with_context(|| format!("create {kind} on {}", worker.name))?;

        println!("Starting…");
        client
            .start(&instance_id)
            .await
            .with_context(|| format!("start {kind}"))?;

        println!("Waiting for guest IPv4…");
        let ip = client
            .wait_ready(&instance_id, instance_type, Duration::from_secs(300))
            .await?;
        (instance_id, ip, false)
    };

    if warm_claim {
        if !ssh_ready_by_id.get(&instance_id).copied().unwrap_or(false) {
            println!("Injecting SSH key into warm guest…");
            crate::guest_setup::inject_authorized_key_once(
                &worker.ssh_jump,
                &instance_id,
                &cfg.guest_user,
                &pubkey,
            )
            .context("inject SSH key in warm guest")?;
        }
    } else {
        println!("Ensuring openssh-server + SSH key in guest…");
        crate::guest_setup::ensure_guest_access(
            &worker.ssh_jump,
            &instance_id,
            &cfg.guest_user,
            &pubkey,
        )
        .context("install sshd / inject SSH key in guest")?;
    }

    // Refill when the pool was empty after this claim/create.
    let was_claim = warm_candidates.iter().any(|n| n == &instance_id);
    let remaining_warm = if was_claim {
        warm_candidates.len().saturating_sub(1)
    } else {
        warm_candidates.len()
    };
    if remaining_warm == 0 && base_full.is_none() {
        match crate::guest_setup::kick_pool_agent_detached(&worker.ssh_jump) {
            Ok(()) => println!("Triggered warm-pool refill on {}…", worker.name),
            Err(e) => eprintln!(
                "warning: could not kick warm-pool agent on {}: {e:#}",
                worker.name
            ),
        }
    }

    let entry = HostEntry {
        host: hostname.clone(),
        user: cfg.guest_user.clone(),
        proxy_jump: worker.ssh_jump.clone(),
        hostname: ip.clone(),
        identity_file: ssh_config::identity_file_from_pubkey(&pubkey_path)
            .display()
            .to_string(),
    };
    // Recreates often reuse the same incusbr0 IP with a new host key.
    let _ = ssh_config::forget_host_keys(&[&ip, &hostname]);
    let ssh_path = ssh_config::default_ssh_config_path();
    ssh_config::upsert_host(&ssh_path, &entry)?;

    println!();
    println!(
        "Environment ready: {hostname} ({kind} {instance_id} on {})",
        worker.name
    );
    println!("Guest IPv4: {ip} (via {})", worker.ssh_jump);
    println!("SSH:  ssh {user}@{hostname}", user = cfg.guest_user);
    println!("  or: exebox ssh {}", args.name);

    if let Some(ref pangolin) = cfg.pangolin {
        match crate::pangolin::GuestHttpsClient::new(pangolin) {
            Ok(client) => {
                println!("Routing https://{hostname} via Pangolin…");
                match client
                    .ensure(
                        &args.name,
                        &worker.name,
                        &ip,
                        &cfg.domain,
                        cfg.guest_http_port,
                        crate::pangolin::Visibility::Public,
                    )
                    .await
                {
                    Ok(url) => {
                        println!("HTTPS: {url}  (guest :{})", cfg.guest_http_port);
                    }
                    Err(e) => {
                        eprintln!("warning: guest HTTPS route failed: {e:#}");
                        println!(
                            "HTTPS: https://{hostname} (route not ready — serve :{})",
                            cfg.guest_http_port
                        );
                    }
                }
            }
            Err(e) => {
                eprintln!("warning: pangolin client: {e:#}");
            }
        }
    } else {
        println!();
        println!(
            "Note: https://{hostname} not routed — run `exebox init --force` with \
             pangolin_api_key/org_id in secrets.yml (guest listens on :{}).",
            cfg.guest_http_port
        );
    }
    Ok(())
}
