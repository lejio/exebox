//! Toggle Pangolin SSO visibility for an existing guest HTTPS route.

use crate::config::Config;
use crate::name::validate_name;
use crate::pangolin::Visibility;
use anyhow::{bail, Result};
use clap::Args;

#[derive(Args, Debug)]
#[command(about = "Set guest HTTPS visibility (Pangolin SSO)")]
pub struct ShareArgs {
    /// Sandbox name (human alias)
    name: String,

    /// Anyone with the URL (SSO off)
    #[arg(long, conflicts_with = "private", required_unless_present = "private")]
    public: bool,

    /// Require Pangolin login (SSO on)
    #[arg(long, conflicts_with = "public", required_unless_present = "public")]
    private: bool,
}

pub async fn run(args: ShareArgs) -> Result<()> {
    validate_name(&args.name)?;
    let visibility = if args.public {
        Visibility::Public
    } else {
        Visibility::Private
    };

    let cfg = Config::load()?;
    let Some(ref pangolin) = cfg.pangolin else {
        bail!(
            "pangolin not configured — run `exebox init --force` with \
             pangolin_api_key/org_id in hubs/secrets.yml"
        );
    };

    let http = crate::pangolin::GuestHttpsClient::new(pangolin)?;
    let url = http
        .set_visibility(&args.name, &cfg.domain, visibility)
        .await?;
    println!("{url} is now {visibility}");
    Ok(())
}
