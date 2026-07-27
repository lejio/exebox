//! `exebox save` — publish an instance as a reusable local base image.

use crate::base_alias::{self, full_alias};
use crate::config::Config;
use crate::name::validate_name;
use crate::resolve;
use anyhow::{bail, Context, Result};
use clap::Args;
use serde_json::json;

#[derive(Args, Debug)]
pub struct SaveArgs {
    /// Sandbox to publish (human alias)
    name: String,

    /// Base alias (stored as exebox/base/<alias> on the worker)
    #[arg(long = "as", value_name = "ALIAS")]
    as_alias: String,

    /// Leave the sandbox stopped after publishing
    #[arg(long)]
    leave_stopped: bool,
}

pub async fn run(args: SaveArgs) -> Result<()> {
    validate_name(&args.name)?;
    base_alias::validate_base_alias(&args.as_alias)?;
    let full = full_alias(&args.as_alias);

    let cfg = Config::load()?;
    let cert = Config::expand_home(&cfg.client_cert);
    let key = Config::expand_home(&cfg.client_key);

    let (worker, client, inst) = resolve::find_sandbox(&cfg, &cert, &key, &args.name)
        .await
        .with_context(|| {
            format!(
                "sandbox '{}' not found on any reachable worker",
                args.name
            )
        })?;
    let instance_id = inst.name.clone();

    if client.has_image_alias(&full).await? {
        bail!(
            "base '{}' already exists on worker '{}' as {full} — remove it with `exebox bases rm {}`",
            args.as_alias,
            worker.name,
            args.as_alias
        );
    }

    let instance_type = inst
        .r#type
        .clone()
        .unwrap_or_else(|| "container".into());
    let arch = inst.architecture.clone().unwrap_or_default();

    println!(
        "Stopping '{}' ({instance_id}) on {} to publish base '{}'…",
        args.name, worker.name, args.as_alias
    );
    if let Err(e) = client.stop(&instance_id, false).await {
        eprintln!("stop: {e} (continuing if already stopped)");
    }

    let properties = json!({
        "user.exebox.base": "true",
        "user.exebox.source": args.name,
        "user.exebox.alias": args.as_alias,
        "user.exebox.instance_type": instance_type,
        "user.exebox.arch": arch,
    });

    println!("Publishing image alias {full}…");
    let fp = client
        .publish_instance(&instance_id, &[&full], properties)
        .await
        .with_context(|| format!("publish {instance_id}"))?;

    if !args.leave_stopped {
        println!("Starting '{}' ({instance_id}) again…", args.name);
        client
            .start(&instance_id)
            .await
            .with_context(|| format!("restart {instance_id}"))?;
    }

    println!();
    println!(
        "Saved base '{}' on {} ({})",
        args.as_alias,
        worker.name,
        if fp.is_empty() {
            "ok"
        } else {
            fp.as_str()
        }
    );
    println!("Reuse:  exebox up <name> --from {}", args.as_alias);
    println!("   or:  exebox execute --from {} -- <cmd>", args.as_alias);
    Ok(())
}
