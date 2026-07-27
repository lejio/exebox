//! `exebox bases` — list / remove saved base images.

use crate::base_alias::{self, full_alias, short_alias};
use crate::config::Config;
use crate::incus::IncusClient;
use anyhow::{bail, Context, Result};
use clap::{Args, Subcommand};

#[derive(Args, Debug)]
pub struct BasesArgs {
    #[command(subcommand)]
    command: Option<BasesCommand>,
}

#[derive(Subcommand, Debug)]
pub enum BasesCommand {
    /// Remove a saved base alias (and its image if unused)
    Rm {
        /// Base alias (short name, e.g. mybase)
        alias: String,
        /// Only remove on this worker
        #[arg(long)]
        worker: Option<String>,
    },
}

pub async fn run(args: BasesArgs) -> Result<()> {
    match args.command {
        None => list().await,
        Some(BasesCommand::Rm { alias, worker }) => rm(&alias, worker.as_deref()).await,
    }
}

async fn list() -> Result<()> {
    let cfg = Config::load()?;
    let cert = Config::expand_home(&cfg.client_cert);
    let key = Config::expand_home(&cfg.client_key);

    println!(
        "{:<16} {:<20} {:<16} {}",
        "ALIAS", "WORKER", "TYPE", "FINGERPRINT"
    );

    let mut any = false;
    for w in &cfg.workers {
        let client = match IncusClient::connect(w, &cert, &key, cfg.transport) {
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
        let images = match client.list_images().await {
            Ok(i) => i,
            Err(e) => {
                eprintln!("worker {} list images: {e:#}", w.name);
                continue;
            }
        };
        for img in images {
            let aliases = img.aliases.unwrap_or_default();
            for a in aliases {
                let Some(name) = a.name.as_deref() else {
                    continue;
                };
                let Some(short) = short_alias(name) else {
                    continue;
                };
                any = true;
                let ty = img.r#type.as_deref().unwrap_or("-");
                let fp = img
                    .fingerprint
                    .as_deref()
                    .map(|f| {
                        if f.len() > 12 {
                            &f[..12]
                        } else {
                            f
                        }
                    })
                    .unwrap_or("-");
                println!("{short:<16} {:<20} {ty:<16} {fp}", w.name);
            }
        }
    }

    if !any {
        println!("(no saved bases — create one with `exebox save <name> --as <alias>`)");
    }
    Ok(())
}

async fn rm(alias: &str, worker_filter: Option<&str>) -> Result<()> {
    base_alias::validate_base_alias(alias)?;
    let full = full_alias(alias);

    let cfg = Config::load()?;
    let cert = Config::expand_home(&cfg.client_cert);
    let key = Config::expand_home(&cfg.client_key);

    let mut removed = 0usize;
    for w in &cfg.workers {
        if let Some(want) = worker_filter {
            if w.name != want {
                continue;
            }
        }
        let client = match IncusClient::connect(w, &cert, &key, cfg.transport) {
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
        if !client.has_image_alias(&full).await.unwrap_or(false) {
            continue;
        }
        client
            .remove_image_alias(&full)
            .await
            .with_context(|| format!("remove {full} on {}", w.name))?;
        println!("Removed base '{alias}' from {}", w.name);
        removed += 1;
    }

    if removed == 0 {
        if let Some(want) = worker_filter {
            bail!("base '{alias}' not found on worker '{want}'");
        }
        bail!("base '{alias}' not found on any reachable worker");
    }
    Ok(())
}
