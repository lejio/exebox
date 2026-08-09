//! `exebox execute` — run a command in a named or ephemeral sandbox.

use crate::base_alias::{self, full_alias};
use crate::cloudinit;
use crate::config::Config;
use crate::discover::discover_worker;
use crate::guest_exec;
use crate::incus::{CreateInstanceOpts, ImageSource, IncusClient};
use crate::memory::{self, DEFAULT_LIMITS_MEMORY};
use crate::name::validate_name;
use crate::netalloc::{allocate_guest_ip, parse_gateway_cidr, static_network_config};
use crate::placement::{instance_type_for, pick_worker, placement_arch};
use crate::pool::{self, warm_ready_names};
use crate::resolve::{self, ensure_alias_free, taken_names};
use anyhow::{bail, Context, Result};
use clap::Args;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::net::Ipv4Addr;
use std::process;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::task::JoinSet;

#[derive(Args, Debug)]
pub struct ExecuteArgs {
    /// Existing sandbox name (omit for an ephemeral one-shot)
    #[arg(short = 'n', long)]
    name: Option<String>,

    /// Launch ephemeral (or imply source) from a saved base alias
    #[arg(long)]
    from: Option<String>,

    /// Prefer this worker (ephemeral only)
    #[arg(long)]
    worker: Option<String>,

    /// Force instance type for ephemeral: `vm` or `container`
    #[arg(long, value_name = "vm|container")]
    r#type: Option<String>,

    /// RAM limit for ephemeral: 1, 2, or 4 (GiB). Default 1. Sizes above 1GiB skip warm claim.
    #[arg(long, value_name = "1|2|4")]
    memory: Option<String>,

    /// Command and arguments (use `--` before flags belonging to the command)
    #[arg(trailing_var_arg = true, allow_hyphen_values = true, required = true)]
    command: Vec<String>,
}

fn ephemeral_name() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u32)
        .unwrap_or(0);
    let mixed = nanos ^ process::id();
    format!("ebxtmp-{mixed:08x}")
}

/// Print status around a remote command (stderr so stdout stays clean for piping).
fn run_with_status(label: &str, ssh_jump: &str, instance_id: &str, command: &[String]) -> Result<i32> {
    eprintln!("Executing on {label}");
    let start = Instant::now();
    let code = guest_exec::exec_streaming(ssh_jump, instance_id, command)?;
    eprintln!("Finished [{:.3}s]", start.elapsed().as_secs_f64());
    Ok(code)
}

pub async fn run(args: ExecuteArgs) -> Result<()> {
    if args.command.is_empty() {
        bail!("command must not be empty");
    }
    if args.name.is_some()
        && (args.from.is_some()
            || args.worker.is_some()
            || args.r#type.is_some()
            || args.memory.is_some())
    {
        bail!("--from / --worker / --type / --memory apply only to ephemeral execute (omit -n/--name)");
    }

    let cfg = Config::load()?;
    let cert = Config::expand_home(&cfg.client_cert);
    let key = Config::expand_home(&cfg.client_key);

    if let Some(name) = &args.name {
        validate_name(name)?;
        let (worker, client, inst) = resolve::find_sandbox(&cfg, &cert, &key, name).await?;
        let instance_id = inst.name.clone();
        let instance_type = inst
            .r#type
            .clone()
            .unwrap_or_else(|| "container".into());
        let _ = client
            .wait_ready(&instance_id, &instance_type, Duration::from_secs(120))
            .await
            .context("sandbox not ready for exec")?;
        let code = run_with_status(name, &worker.ssh_jump, &instance_id, &args.command)?;
        process::exit(code);
    }

    // Ephemeral path
    let code = run_ephemeral(&cfg, &cert, &key, &args).await?;
    process::exit(code);
}

async fn run_ephemeral(
    cfg: &Config,
    cert: &std::path::Path,
    key: &std::path::Path,
    args: &ExecuteArgs,
) -> Result<i32> {
    let limits_memory = match &args.memory {
        Some(raw) => memory::parse_limits_memory(raw)?,
        None => DEFAULT_LIMITS_MEMORY,
    };
    let pubkey_path = Config::expand_home(&cfg.ssh_pubkey);
    let pubkey = fs::read_to_string(&pubkey_path)
        .with_context(|| format!("read SSH pubkey {}", pubkey_path.display()))?;

    let alias = ephemeral_name();
    let hostname = cfg.hostname_for(&alias);

    let base_full = if let Some(alias_from) = &args.from {
        base_alias::validate_base_alias(alias_from)?;
        Some(full_alias(alias_from))
    } else {
        None
    };

    let mut existing: Vec<(String, String)> = Vec::new();
    let mut online: Vec<String> = Vec::new();
    let mut warm_by_worker: HashMap<String, Vec<String>> = HashMap::new();
    let mut clients: HashMap<String, IncusClient> = HashMap::new();
    let mut workers_with_base: HashSet<String> = HashSet::new();

    let mut set = JoinSet::new();
    for w in cfg.workers.clone() {
        let cert = cert.to_path_buf();
        let key = key.to_path_buf();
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

    ensure_alias_free(&existing, &alias)?;

    let reachable = |n: &str| {
        if base_full.is_some() {
            workers_with_base.contains(n)
        } else {
            online.iter().any(|x| x == n)
        }
    };
    // Warm claim only for default 1GiB + simplestreams — not bases / larger RAM.
    let use_warm = base_full.is_none() && memory::allows_warm_claim(limits_memory);
    let has_warm = |n: &str| {
        if !use_warm {
            return false;
        }
        warm_by_worker
            .get(n)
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
                    "worker '{}' does not have base image '{}' (or is unreachable)",
                    w.name,
                    args.from.as_deref().unwrap_or("")
                );
            }
            bail!("worker '{}' is not reachable", w.name);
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
                    "no reachable worker has base '{}' — run `exebox bases`",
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
            "worker '{}' has no KVM — cannot create a VM; omit --type or use --type container",
            worker.name
        );
    }

    let client = clients
        .remove(&worker.name)
        .context("internal: missing client")?;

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
        &alias,
        &hostname,
        instance_type,
    )
    .await?;

    let (instance_id, from_warm) = if let Some(id) = claimed_id {
        (id, true)
    } else {
        let instance_id = alias.clone();
        let image = if let Some(ref full) = base_full {
            ImageSource::Local(full.as_str())
        } else {
            ImageSource::Remote(cfg.image.as_str())
        };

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

        let image_label = match image {
            ImageSource::Local(a) => a,
            ImageSource::Remote(a) => a,
        };
        // Cold create can take minutes — keep a progress line before Executing.
        eprintln!(
            "Creating '{instance_id}' on {} ({image_label}, memory {limits_memory})…",
            worker.name
        );

        // Do not set Incus `ephemeral: true`: guest first-boot reboot (incus-agent /
        // cloud-init) is a natural stop and would auto-delete the instance mid-wait.
        // We always stop+delete below.
        let opts = CreateInstanceOpts {
            name: &instance_id,
            alias: &alias,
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
            .context("create ephemeral sandbox")?;
        client
            .start(&instance_id)
            .await
            .context("start ephemeral")?;
        client
            .wait_ready(&instance_id, instance_type, Duration::from_secs(300))
            .await
            .context("wait ready")?;
        (instance_id, false)
    };

    let run_result = run_with_status(&instance_id, &worker.ssh_jump, &instance_id, &args.command);

    // Always tear down — ignore already-gone / busy races after a failed wait.
    if let Err(e) = client.stop(&instance_id, true).await {
        eprintln!("ephemeral stop: {e:#}");
    }
    if let Err(e) = client.delete(&instance_id).await {
        eprintln!("ephemeral delete: {e:#}");
    }

    // Refill when this claim emptied warm stock (or cold create with empty stock).
    let remaining_warm = if from_warm {
        warm_candidates.len().saturating_sub(1)
    } else {
        warm_candidates.len()
    };
    if remaining_warm == 0 && base_full.is_none() {
        if let Err(e) = crate::guest_setup::kick_pool_agent_detached(&worker.ssh_jump) {
            eprintln!(
                "warning: could not kick warm-pool agent on {}: {e:#}",
                worker.name
            );
        }
    }

    run_result
}
