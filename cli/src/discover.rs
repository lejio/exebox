//! Parallel worker Incus discovery (SSH tunnel + ping + list).

use crate::config::{Transport, WorkerConfig};
use crate::incus::{IncusClient, Instance};
use anyhow::{Context, Result};
use std::path::PathBuf;

pub struct WorkerDiscovery {
    pub worker_name: String,
    pub client: IncusClient,
    pub instances: Vec<Instance>,
    pub has_base: bool,
}

/// Connect, ping, and list instances on one worker (blocking connect via spawn_blocking).
pub async fn discover_worker(
    worker: WorkerConfig,
    cert: PathBuf,
    key: PathBuf,
    transport: Transport,
    base_full: Option<String>,
) -> Result<WorkerDiscovery> {
    let name = worker.name.clone();
    let client = tokio::task::spawn_blocking(move || {
        IncusClient::connect(&worker, &cert, &key, transport)
    })
    .await
    .context("join worker connect")?
    .with_context(|| format!("connect worker '{name}'"))?;

    client
        .ping()
        .await
        .with_context(|| format!("ping worker '{name}'"))?;

    let instances = client
        .list_instances()
        .await
        .with_context(|| format!("list instances on '{name}'"))?;

    let has_base = if let Some(ref full) = base_full {
        client.has_image_alias(full).await.unwrap_or(false)
    } else {
        false
    };

    Ok(WorkerDiscovery {
        worker_name: name,
        client,
        instances,
        has_base,
    })
}
