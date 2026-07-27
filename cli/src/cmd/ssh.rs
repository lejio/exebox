use crate::config::Config;
use crate::name::validate_name;
use anyhow::{bail, Result};
use clap::Args;
use std::process::Command;

#[derive(Args, Debug)]
pub struct SshArgs {
    /// Sandbox name
    name: String,

    /// Extra arguments passed to ssh (after --)
    #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
    ssh_args: Vec<String>,
}

pub async fn run(args: SshArgs) -> Result<()> {
    validate_name(&args.name)?;
    let cfg = Config::load()?;
    let host = cfg.hostname_for(&args.name);

    let mut cmd = Command::new("ssh");
    cmd.arg(format!("{}@{host}", cfg.guest_user));
    for a in &args.ssh_args {
        cmd.arg(a);
    }

    let status = cmd.status()?;
    if !status.success() {
        bail!("ssh exited with {status}");
    }
    Ok(())
}
