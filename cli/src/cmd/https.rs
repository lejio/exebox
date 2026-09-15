//! Ensure / refresh Pangolin guest HTTPS for an existing sandbox.

use crate::config::Config;
use crate::name::validate_name;
use crate::pangolin::Visibility;
use crate::resolve;
use anyhow::{bail, Context, Result};
use clap::Args;

#[derive(Args, Debug)]
pub struct HttpsArgs {
    /// Sandbox name (human alias)
    name: String,

    /// Open the URL without Pangolin login (default for `exebox up` / `https`)
    #[arg(long, conflicts_with = "private")]
    public: bool,

    /// Require Pangolin login (SSO on)
    #[arg(long, conflicts_with = "public")]
    private: bool,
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

    let visibility = if args.private {
        Visibility::Private
    } else {
        // Default public (matches historical `exebox https` / `up` behavior)
        Visibility::Public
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
        "Routing https://{}.{} → {}:{} on {} ({})…",
        args.name, cfg.domain, guest_ip, cfg.guest_http_port, worker.name, visibility
    );
    let url = http
        .ensure(
            &args.name,
            &worker.name,
            &guest_ip,
            &cfg.domain,
            cfg.guest_http_port,
            visibility,
        )
        .await?;
    println!("HTTPS: {url}  ({visibility})");
    Ok(())
}
