//! Deploy a Node/Next.js project onto a sandbox with guest HTTPS.

use crate::config::Config;
use crate::deploy::{
    bootstrap_node, build_and_run, detect_project, health_check_local, load_deploy_file,
    merge_deploy_plan, sync_project, ProjectKind,
};
use crate::pangolin::Visibility;
use crate::resolve;
use anyhow::{bail, Context, Result};
use clap::Args;
use std::path::PathBuf;

#[derive(Args, Debug)]
pub struct DeployArgs {
    /// Sandbox name (defaults to exebox.toml `name` or directory basename)
    name: Option<String>,

    /// Project directory (default: current directory)
    #[arg(long)]
    dir: Option<PathBuf>,

    /// Prefer this worker when creating a sandbox
    #[arg(long)]
    worker: Option<String>,

    /// RAM limit: 1, 2, or 4 (GiB). Default 1, or 2 for Next.js if omitted from config.
    #[arg(long, value_name = "1|2|4")]
    memory: Option<String>,

    /// Open the URL without Pangolin login
    #[arg(long, conflicts_with = "private")]
    public: bool,

    /// Require Pangolin login (default for deploy)
    #[arg(long, conflicts_with = "public")]
    private: bool,
}

pub async fn run(args: DeployArgs) -> Result<()> {
    let dir = match args.dir {
        Some(d) => d,
        None => std::env::current_dir().context("current directory")?,
    };
    let file = load_deploy_file(&dir)?;
    let plan = merge_deploy_plan(
        dir,
        args.name,
        args.memory,
        args.public,
        args.private,
        file,
        80,
    )?;

    let detected = detect_project(&plan.dir)?;
    println!(
        "Deploying {} as '{}' ({:?}, {})…",
        plan.dir.display(),
        plan.name,
        detected.kind,
        plan.visibility
    );

    let cfg = Config::load()?;
    let cert = Config::expand_home(&cfg.client_cert);
    let key = Config::expand_home(&cfg.client_key);

    let resolved = resolve::find_sandbox(&cfg, &cert, &key, &plan.name).await;
    let (worker, instance) = match resolved {
        Ok((w, _client, inst)) => {
            println!("Sandbox '{}' already exists on {} ({})", plan.name, w.name, inst.name);
            (w.ssh_jump.clone(), inst.name)
        }
        Err(_) => {
            println!("Creating sandbox '{}'…", plan.name);
            let memory = plan.memory.clone().or_else(|| {
                if detected.kind == ProjectKind::Next {
                    Some("2GiB".into())
                } else {
                    None
                }
            });
            crate::cmd::up::run(crate::cmd::up::UpArgs::for_deploy(
                plan.name.clone(),
                memory,
                args.worker.clone(),
            ))
            .await?;
            let (w, _c, inst) = resolve::find_sandbox(&cfg, &cert, &key, &plan.name)
                .await
                .with_context(|| format!("sandbox '{}' missing after up", plan.name))?;
            (w.ssh_jump.clone(), inst.name)
        }
    };

    sync_project(&worker, &instance, &plan.dir)?;
    bootstrap_node(&worker, &instance)?;
    build_and_run(
        &worker,
        &instance,
        &detected,
        plan.port,
        plan.install_cmd.as_deref(),
        plan.build_cmd.as_deref(),
        plan.start_cmd.as_deref(),
        plan.start_cwd.as_deref(),
    )?;
    health_check_local(&worker, &instance, plan.port)?;

    let url = format!("https://{}.{}", plan.name, cfg.domain);
    if let Some(ref pangolin) = cfg.pangolin {
        let (w, client, inst) = resolve::find_sandbox(&cfg, &cert, &key, &plan.name).await?;
        let guest_ip = client
            .guest_ipv4(&inst.name)
            .await
            .with_context(|| format!("guest IPv4 for {}", inst.name))?;
        let http = crate::pangolin::GuestHttpsClient::new(pangolin)?;
        println!(
            "Routing {url} → {guest_ip}:{} on {} ({})…",
            plan.port, w.name, plan.visibility
        );
        http.ensure(
            &plan.name,
            &w.name,
            &guest_ip,
            &cfg.domain,
            plan.port,
            plan.visibility,
        )
        .await?;
    } else {
        eprintln!(
            "warning: pangolin not configured — {url} is not routed. \
             Run `exebox init --force` with pangolin_api_key/org_id."
        );
    }

    probe_edge(&url, &plan.name, plan.visibility)?;
    println!("Deployed {url}  ({})", plan.visibility);
    Ok(())
}

/// Fail fast if the edge cannot reach the guest after a local :80 success.
fn probe_edge(url: &str, name: &str, visibility: Visibility) -> Result<()> {
    let status = std::process::Command::new("curl")
        .args([
            "-sS",
            "-o",
            "/dev/null",
            "-w",
            "%{http_code}",
            "--connect-timeout",
            "5",
            "--max-time",
            "25",
            url,
        ])
        .output()
        .context("curl edge probe")?;
    let code = String::from_utf8_lossy(&status.stdout).trim().to_string();
    if code.starts_with('2')
        || matches!(code.as_str(), "301" | "302" | "303" | "307" | "308")
    {
        return Ok(());
    }
    if visibility == Visibility::Private && matches!(code.as_str(), "401" | "403") {
        return Ok(());
    }
    bail!(
        "guest is healthy locally but {url} returned HTTP {code}.          Worker Newt / Pangolin tunnel is likely down — run `exebox https {name}` after Newt recovers,          or check `systemctl status newt` on the worker. Deploy does not install socat workarounds."
    );
}
