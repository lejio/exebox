use crate::config::Config;
use crate::name::validate_name;
use crate::resolve;
use crate::ssh_config;
use anyhow::{Context, Result};
use clap::Args;

#[derive(Args, Debug)]
pub struct DownArgs {
    /// Sandbox name (human alias)
    name: String,

    /// Force stop before delete
    #[arg(long)]
    force: bool,
}

pub async fn run(args: DownArgs) -> Result<()> {
    validate_name(&args.name)?;
    let cfg = Config::load()?;
    let cert = Config::expand_home(&cfg.client_cert);
    let key = Config::expand_home(&cfg.client_key);
    let hostname = cfg.hostname_for(&args.name);

    let (worker, client, inst) = resolve::find_sandbox(&cfg, &cert, &key, &args.name)
        .await
        .with_context(|| {
            format!(
                "sandbox '{}' not found on any reachable worker",
                args.name
            )
        })?;
    let instance_id = inst.name.clone();

    // Capture guest IP before stop/delete so we can scrub known_hosts.
    let guest_ip = client
        .instance_state(&instance_id)
        .await
        .ok()
        .and_then(|st| st.primary_ipv4());

    println!(
        "Stopping '{}' ({instance_id}) on {}…",
        args.name, worker.name
    );
    if let Err(e) = client.stop(&instance_id, args.force).await {
        // Already stopped is fine
        eprintln!("stop: {e} (continuing to delete)");
    }

    println!("Deleting…");
    client
        .delete(&instance_id)
        .await
        .with_context(|| format!("delete {instance_id}"))?;

    let mut forget = vec![hostname.clone()];
    if let Some(ip) = guest_ip {
        forget.push(ip);
    }
    let forget_refs: Vec<&str> = forget.iter().map(|s| s.as_str()).collect();
    let _ = ssh_config::forget_host_keys(&forget_refs);

    let ssh_path = ssh_config::default_ssh_config_path();
    ssh_config::remove_host(&ssh_path, &hostname)?;

    if let Some(ref pangolin) = cfg.pangolin {
        match crate::pangolin::GuestHttpsClient::new(pangolin) {
            Ok(client) => {
                if let Err(e) = client.delete(&args.name, &cfg.domain).await {
                    eprintln!("warning: guest HTTPS cleanup failed: {e:#}");
                }
            }
            Err(e) => eprintln!("warning: pangolin client: {e:#}"),
        }
    }

    println!("Removed {hostname}");
    Ok(())
}
