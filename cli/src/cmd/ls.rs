use crate::config::Config;
use crate::incus::IncusClient;
use crate::pool;
use anyhow::Result;
use clap::Args;

#[derive(Args, Debug)]
pub struct LsArgs {}

pub async fn run(_args: LsArgs) -> Result<()> {
    let cfg = Config::load()?;
    let cert = Config::expand_home(&cfg.client_cert);
    let key = Config::expand_home(&cfg.client_key);

    println!(
        "{:<24} {:<16} {:<20} {:<10} {:<12} {}",
        "NAME", "INSTANCE", "WORKER", "TYPE", "STATUS", "HOSTNAME"
    );

    for w in &cfg.workers {
        let client = match IncusClient::connect(w, &cert, &key, cfg.transport) {
            Ok(c) => c,
            Err(e) => {
                eprintln!("{:<24} {:<16} {:<20} (connect: {e:#})", "-", "-", w.name);
                continue;
            }
        };
        if let Err(e) = client.ping().await {
            eprintln!(
                "{:<24} {:<16} {:<20} (unreachable: {e:#})",
                "-", "-", w.name
            );
            continue;
        }
        let list = match client.list_instances().await {
            Ok(l) => l,
            Err(e) => {
                eprintln!(
                    "{:<24} {:<16} {:<20} (list error: {e:#})",
                    "-", "-", w.name
                );
                continue;
            }
        };
        for inst in list {
            let alias = pool::exebox_alias(&inst).unwrap_or(inst.name.as_str());
            let host = cfg.hostname_for(alias);
            println!(
                "{:<24} {:<16} {:<20} {:<10} {:<12} {}",
                alias,
                inst.name,
                w.name,
                inst.r#type.as_deref().unwrap_or("?"),
                inst.status.as_deref().unwrap_or("?"),
                host
            );
        }
    }
    Ok(())
}
