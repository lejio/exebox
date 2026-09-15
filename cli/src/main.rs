//! Exebox CLI — create Incus VMs/containers and SSH via ProxyJump.

mod base_alias;
mod capacity;
mod cloudinit;
mod cmd;
mod config;
mod deploy;
mod discover;
mod guest_exec;
mod guest_setup;
mod incus;
mod memory;
mod name;
mod netalloc;
mod placement;
mod pangolin;
mod pool;
mod resolve;
mod ssh_config;
mod tunnel;

use anyhow::Result;
use clap::{Parser, Subcommand};

#[derive(Parser, Debug)]
#[command(
    name = "exebox",
    version,
    about = "Spin up Exebox sandboxes (VM or container) and SSH into them"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// Write config (certs, workers, SSH key)
    Init(cmd::init::InitArgs),
    /// Create and start a sandbox (VM on KVM workers, container otherwise)
    Up(cmd::up::UpArgs),
    /// SSH into a sandbox (ProxyJump via worker)
    Ssh(cmd::ssh::SshArgs),
    /// Stop and delete a sandbox
    Down(cmd::down::DownArgs),
    /// List sandboxes across workers
    Ls(cmd::ls::LsArgs),
    /// Run a command in a sandbox (ephemeral if no --name)
    Execute(cmd::execute::ExecuteArgs),
    /// Publish a sandbox as a reusable base image
    Save(cmd::save::SaveArgs),
    /// List or remove saved base images
    Bases(cmd::bases::BasesArgs),
    /// Ensure Pangolin guest HTTPS for an existing sandbox
    Https(cmd::https::HttpsArgs),
    /// Deploy a Node/Next.js project to a sandbox
    Deploy(cmd::deploy::DeployArgs),
    /// Set guest HTTPS visibility (Pangolin SSO)
    Share(cmd::share::ShareArgs),
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    match cli.command {
        Commands::Init(args) => cmd::init::run(args).await,
        Commands::Up(args) => cmd::up::run(args).await,
        Commands::Ssh(args) => cmd::ssh::run(args).await,
        Commands::Down(args) => cmd::down::run(args).await,
        Commands::Ls(args) => cmd::ls::run(args).await,
        Commands::Execute(args) => cmd::execute::run(args).await,
        Commands::Save(args) => cmd::save::run(args).await,
        Commands::Bases(args) => cmd::bases::run(args).await,
        Commands::Https(args) => cmd::https::run(args).await,
        Commands::Deploy(args) => cmd::deploy::run(args).await,
        Commands::Share(args) => cmd::share::run(args).await,
    }
}
