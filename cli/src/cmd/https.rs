//! Ensure / refresh Pangolin guest HTTPS for an existing sandbox.

use crate::config::Config;
use crate::name::validate_name;
use crate::resolve;
use anyhow::{bail, Context, Result};
use clap::Args;

#[derive(Args, Debug)]
pub struct HttpsArgs {
    /// Sandbox name (human alias)
    name: String,
}

pub async fn run(args: HttpsArgs) -> Result<()> {
    validate_name(&args.name)?;
    let cfg = Config::load()?;
    let Some(ref pangolin) = cfg.pangolin else {
        bail!(
            "pangolin not configured — run `exebox init --force` with \
             pangolin_api_key/org_id in hubs/secrets.yml"
        );
    };

    let cert = Config::expand_home(&cfg.client_cert);
    let key = Config::expand_home(&cfg.client_key);
    let (worker, client, inst) = resolve::find_sandbox(&cfg, &cert, &key, &args.name)
        .await
        .with_context(|| format!("sandbox '{}' not found", args.name))?;

    let guest_ip = client
        .guest_ipv4(&inst.name)
        .await
        .with_context(|| format!("guest IPv4 for {}", inst.name))?;

    let http = crate::pangolin::GuestHttpsClient::new(pangolin)?;
    println!(
        "Routing https://{}.{} → {}:{} on {}…",
        args.name, cfg.domain, guest_ip, cfg.guest_http_port, worker.name
    );
    let url = http
        .ensure(
            &args.name,
            &worker.name,
            &guest_ip,
            &cfg.domain,
            cfg.guest_http_port,
        )
        .await?;
    println!("HTTPS: {url}");
    Ok(())
}
