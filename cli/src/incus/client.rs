use crate::config::WorkerConfig;
use crate::incus::types::{ApiResponse, Image, Instance, InstanceState, Operation};
use anyhow::{bail, Context, Result};
use reqwest::{Client, Identity, Method, StatusCode};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, Error as TlsError, SignatureScheme};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::sleep;

/// Re-export default sandbox RAM (CPU stays shared — no `limits.cpu`).
pub use crate::memory::DEFAULT_LIMITS_MEMORY;

/// Where the instance root filesystem comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageSource<'a> {
    /// Public simplestreams (linuxcontainers.org).
    Remote(&'a str),
    /// Local Incus image alias on the worker (e.g. saved base).
    Local(&'a str),
}

/// Options for POST `/1.0/instances`.
#[derive(Debug, Clone)]
pub struct CreateInstanceOpts<'a> {
    /// Opaque Incus instance name (`ebx-<hex>` / `ebxtmp-<hex>`).
    pub name: &'a str,
    /// Human alias stored as `user.exebox.name` (DNS label for SSH).
    pub alias: &'a str,
    pub instance_type: &'a str,
    pub image: ImageSource<'a>,
    pub profile: &'a str,
    pub user_data: &'a str,
    pub network_config: &'a str,
    pub hostname: &'a str,
    pub ephemeral: bool,
    /// Incus `limits.memory` (`1GiB` / `2GiB` / `4GiB`).
    pub limits_memory: &'a str,
}

/// Build the POST `/1.0/instances` body for a new sandbox.
pub fn create_instance_body(opts: &CreateInstanceOpts<'_>) -> Value {
    let mut config = json!({
        "limits.memory": opts.limits_memory,
        "cloud-init.user-data": opts.user_data,
        "cloud-init.network-config": opts.network_config,
        "user.exebox.name": opts.alias,
        "user.exebox.hostname": opts.hostname,
        "user.exebox.instance_type": opts.instance_type,
        "user.exebox.memory": opts.limits_memory,
        "user.exebox.pool": "assigned",
        "user.exebox.state": "ready",
    });
    if opts.ephemeral {
        if let Some(obj) = config.as_object_mut() {
            obj.insert("user.exebox.ephemeral".into(), json!("true"));
        }
    }

    let source = match opts.image {
        ImageSource::Remote(alias) => json!({
            "type": "image",
            "alias": alias,
            "protocol": "simplestreams",
            "server": "https://images.linuxcontainers.org",
        }),
        ImageSource::Local(alias) => json!({
            "type": "image",
            "alias": alias,
        }),
    };

    json!({
        "name": opts.name,
        "type": opts.instance_type,
        "profiles": [opts.profile],
        "ephemeral": opts.ephemeral,
        "config": config,
        "source": source,
    })
}

fn normalize_fp(fp: &str) -> String {
    fp.replace(':', "").to_lowercase()
}

#[derive(Debug)]
struct FingerprintVerifier {
    expected: Option<String>,
}

impl ServerCertVerifier for FingerprintVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, TlsError> {
        if let Some(exp) = &self.expected {
            let got = hex::encode(Sha256::digest(end_entity.as_ref()));
            if &got != exp {
                return Err(TlsError::General(format!(
                    "Incus server fingerprint mismatch (expected {exp}, got {got})"
                )));
            }
        }
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &rustls::crypto::ring::default_provider().signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &rustls::crypto::ring::default_provider().signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        rustls::crypto::ring::default_provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}

fn load_client_auth(
    cert_path: &Path,
    key_path: &Path,
) -> Result<(Vec<CertificateDer<'static>>, PrivateKeyDer<'static>)> {
    let cert_pem = fs::read(cert_path)
        .with_context(|| format!("read client cert {}", cert_path.display()))?;
    let key_pem =
        fs::read(key_path).with_context(|| format!("read client key {}", key_path.display()))?;

    let certs: Vec<CertificateDer<'static>> = rustls_pemfile::certs(&mut cert_pem.as_slice())
        .collect::<Result<Vec<_>, _>>()
        .context("parse client certificate PEM")?;
    if certs.is_empty() {
        bail!("no certificates in {}", cert_path.display());
    }

    let key = rustls_pemfile::private_key(&mut key_pem.as_slice())
        .context("parse client private key PEM")?
        .with_context(|| format!("no private key in {}", key_path.display()))?;

    Ok((certs, key))
}

pub struct IncusClient {
    http: Client,
    base: String,
    worker_name: String,
    /// Keeps SSH local-forward alive for the client lifetime.
    _tunnel: Option<crate::tunnel::SshTunnel>,
}

impl IncusClient {
    /// Connect using config transport: SSH tunnel (default) or public HTTPS remotes.
    pub fn connect(
        worker: &WorkerConfig,
        cert_path: &Path,
        key_path: &Path,
        transport: crate::config::Transport,
    ) -> Result<Self> {
        match transport {
            crate::config::Transport::Ssh => Self::connect_ssh(worker, cert_path, key_path),
            crate::config::Transport::Https => Self::connect_https(worker, cert_path, key_path),
        }
    }

    pub fn connect_ssh(worker: &WorkerConfig, cert_path: &Path, key_path: &Path) -> Result<Self> {
        let tunnel = crate::tunnel::SshTunnel::open(&worker.ssh_jump, None)
            .with_context(|| format!("SSH tunnel to {} ({})", worker.name, worker.ssh_jump))?;
        let mut endpoint_worker = worker.clone();
        endpoint_worker.endpoint = tunnel.local_endpoint();
        // Fingerprint pin still applies over the tunnel (same Incus server cert).
        let mut client = Self::connect_https(&endpoint_worker, cert_path, key_path)?;
        client._tunnel = Some(tunnel);
        Ok(client)
    }

    pub fn connect_https(worker: &WorkerConfig, cert_path: &Path, key_path: &Path) -> Result<Self> {
        let _ = rustls::crypto::ring::default_provider().install_default();

        let expected = worker
            .fingerprint
            .as_ref()
            .map(|f| normalize_fp(f))
            .filter(|f| !f.is_empty());

        let (certs, key) = load_client_auth(cert_path, key_path)?;

        let tls = ClientConfig::builder()
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(FingerprintVerifier { expected }))
            .with_client_auth_cert(certs, key)
            .context("build rustls client auth")?;

        let http = Client::builder()
            .use_preconfigured_tls(tls)
            .timeout(Duration::from_secs(120))
            .build()
            .context("build HTTP client")?;

        let base = worker.endpoint.trim_end_matches('/').to_string();
        Ok(Self {
            http,
            base,
            worker_name: worker.name.clone(),
            _tunnel: None,
        })
    }

    /// Fallback client using reqwest Identity when preconfigured TLS is awkward.
    #[allow(dead_code)]
    pub fn connect_insecure(
        worker: &WorkerConfig,
        cert_path: &Path,
        key_path: &Path,
    ) -> Result<Self> {
        let mut pem = fs::read(cert_path)?;
        pem.extend_from_slice(&fs::read(key_path)?);
        let identity = Identity::from_pem(&pem).context("client identity PEM")?;
        let http = Client::builder()
            .identity(identity)
            .danger_accept_invalid_certs(true)
            .timeout(Duration::from_secs(120))
            .build()?;
        Ok(Self {
            http,
            base: worker.endpoint.trim_end_matches('/').to_string(),
            worker_name: worker.name.clone(),
            _tunnel: None,
        })
    }

    #[allow(dead_code)]
    pub fn worker_name(&self) -> &str {
        &self.worker_name
    }

    async fn request<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<T> {
        let url = format!("{}{}", self.base, path);
        let method_label = method.as_str().to_string();
        let mut req = self.http.request(method, &url);
        if let Some(b) = body {
            req = req.json(&b);
        }
        let res = req
            .send()
            .await
            .with_context(|| format!("{method_label} {url}"))?;
        let status = res.status();
        let bytes = res.bytes().await.context("read Incus response body")?;
        if status == StatusCode::NOT_FOUND {
            bail!("not found: {path}");
        }
        if !status.is_success() {
            let text = String::from_utf8_lossy(&bytes);
            bail!(
                "Incus HTTP {status} for {}{}: {}",
                self.base,
                path,
                text.chars().take(300).collect::<String>()
            );
        }
        let envelope: ApiResponse<T> = serde_json::from_slice(&bytes).with_context(|| {
            format!(
                "decode Incus response for {path}: {}",
                String::from_utf8_lossy(&bytes).chars().take(200).collect::<String>()
            )
        })?;
        if let Some(err) = envelope.error {
            if !err.is_empty() {
                bail!("Incus error on {path}: {err}");
            }
        }
        Ok(envelope.metadata)
    }

    pub async fn ping(&self) -> Result<()> {
        let _: Value = self.request(Method::GET, "/1.0", None).await?;
        Ok(())
    }

    pub async fn list_instances(&self) -> Result<Vec<Instance>> {
        self.request(Method::GET, "/1.0/instances?recursion=1", None)
            .await
    }

    #[allow(dead_code)]
    pub async fn get_instance(&self, name: &str) -> Result<Instance> {
        self.request(Method::GET, &format!("/1.0/instances/{name}"), None)
            .await
    }

    pub async fn instance_state(&self, name: &str) -> Result<InstanceState> {
        self.request(
            Method::GET,
            &format!("/1.0/instances/{name}/state"),
            None,
        )
        .await
    }

    /// Single state fetch for a warm-ready guest IP (no poll loop).
    pub async fn guest_ipv4(&self, name: &str) -> Result<String> {
        let st = self.instance_state(name).await?;
        st.primary_ipv4()
            .with_context(|| format!("instance '{name}' has no guest IPv4 yet"))
    }

    /// Incus managed network (e.g. `incusbr0`) — used for gateway CIDR.
    pub async fn network(&self, name: &str) -> Result<Value> {
        self.request(Method::GET, &format!("/1.0/networks/{name}"), None)
            .await
    }

    pub async fn create_instance(&self, opts: &CreateInstanceOpts<'_>) -> Result<()> {
        let body = create_instance_body(opts);
        let op: Operation = self
            .request(Method::POST, "/1.0/instances", Some(body))
            .await?;
        self.wait_operation(op).await
    }

    pub async fn start(&self, name: &str) -> Result<()> {
        let body = json!({
            "action": "start",
            "timeout": 120,
        });
        let op: Operation = self
            .request(
                Method::PUT,
                &format!("/1.0/instances/{name}/state"),
                Some(body),
            )
            .await?;
        self.wait_operation(op).await
    }

    pub async fn stop(&self, name: &str, force: bool) -> Result<()> {
        let body = json!({
            "action": "stop",
            "timeout": 120,
            "force": force,
        });
        let op: Operation = self
            .request(
                Method::PUT,
                &format!("/1.0/instances/{name}/state"),
                Some(body),
            )
            .await?;
        self.wait_operation(op).await
    }

    pub async fn delete(&self, name: &str) -> Result<()> {
        let op: Operation = self
            .request(Method::DELETE, &format!("/1.0/instances/{name}"), None)
            .await?;
        self.wait_operation(op).await
    }

    /// Rename an instance (unused — warm claim patches in place; kept for admin tooling).
    #[allow(dead_code)]
    pub async fn rename_instance(&self, old_name: &str, new_name: &str) -> Result<()> {
        let body = json!({ "name": new_name });
        let op: Operation = self
            .request(
                Method::POST,
                &format!("/1.0/instances/{old_name}"),
                Some(body),
            )
            .await?;
        self.wait_operation(op).await
    }

    /// Merge config keys onto an existing instance (PATCH).
    pub async fn patch_instance_config(
        &self,
        name: &str,
        config: serde_json::Map<String, Value>,
    ) -> Result<()> {
        let body = json!({ "config": config });
        let raw: Value = self
            .request(
                Method::PATCH,
                &format!("/1.0/instances/{name}"),
                Some(body),
            )
            .await?;
        if let Some(id) = raw.get("id").and_then(|v| v.as_str()) {
            if !id.is_empty() {
                let op: Operation = serde_json::from_value(raw)
                    .context("decode Incus patch operation")?;
                return self.wait_operation(op).await;
            }
        }
        Ok(())
    }

    pub async fn list_images(&self) -> Result<Vec<Image>> {
        self.request(Method::GET, "/1.0/images?recursion=1", None)
            .await
    }

    /// True if a local image alias exists on this worker.
    pub async fn has_image_alias(&self, alias: &str) -> Result<bool> {
        Ok(self.find_image_by_alias(alias).await?.is_some())
    }

    pub async fn find_image_by_alias(&self, alias: &str) -> Result<Option<Image>> {
        let images = self.list_images().await?;
        Ok(images.into_iter().find(|img| {
            img.aliases
                .as_ref()
                .map(|aliases| {
                    aliases
                        .iter()
                        .any(|a| a.name.as_deref() == Some(alias))
                })
                .unwrap_or(false)
        }))
    }

    /// Publish a stopped instance as a local image with the given aliases.
    pub async fn publish_instance(
        &self,
        instance: &str,
        aliases: &[&str],
        properties: Value,
    ) -> Result<String> {
        let alias_objs: Vec<Value> = aliases
            .iter()
            .map(|name| json!({ "name": name, "description": "" }))
            .collect();
        let body = json!({
            "public": false,
            "aliases": alias_objs,
            "properties": properties,
            "source": {
                "type": "instance",
                "name": instance,
            },
        });
        let op: Operation = self
            .request(Method::POST, "/1.0/images", Some(body))
            .await?;
        self.wait_operation(op).await?;
        // Re-fetch by first alias to get fingerprint.
        if let Some(alias) = aliases.first() {
            if let Some(img) = self.find_image_by_alias(alias).await? {
                if let Some(fp) = img.fingerprint {
                    return Ok(fp);
                }
            }
        }
        Ok(String::new())
    }

    /// Delete a local image by fingerprint.
    pub async fn delete_image(&self, fingerprint: &str) -> Result<()> {
        let op: Operation = self
            .request(
                Method::DELETE,
                &format!("/1.0/images/{fingerprint}"),
                None,
            )
            .await?;
        self.wait_operation(op).await
    }

    /// Remove a single alias; if the image has no remaining aliases, delete it.
    pub async fn remove_image_alias(&self, alias: &str) -> Result<()> {
        let img = self
            .find_image_by_alias(alias)
            .await?
            .with_context(|| format!("image alias '{alias}' not found"))?;
        let fp = img
            .fingerprint
            .clone()
            .context("image missing fingerprint")?;

        let other_aliases: Vec<String> = img
            .aliases
            .as_ref()
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.name.clone())
                    .filter(|n| n != alias)
                    .collect()
            })
            .unwrap_or_default();

        if other_aliases.is_empty() {
            // Last alias — delete the whole image (aliases go with it).
            self.delete_image(&fp).await?;
        } else {
            let encoded = percent_encode_path(alias);
            let _: Value = self
                .request(
                    Method::DELETE,
                    &format!("/1.0/images/aliases/{encoded}"),
                    None,
                )
                .await
                .with_context(|| format!("delete image alias '{alias}'"))?;
        }
        Ok(())
    }

    async fn wait_operation(&self, op: Operation) -> Result<()> {
        // Sync success
        if op.status_code == Some(200) || op.status.as_deref() == Some("Success") {
            return Ok(());
        }
        let id = match &op.id {
            Some(id) if !id.is_empty() => id.clone(),
            _ => {
                // Already failed without an async op
                if let Some(err) = op.err {
                    if !err.is_empty() {
                        bail!("Incus operation failed: {err}");
                    }
                }
                bail!("Incus operation missing id (status {:?})", op.status);
            }
        };

        let path = format!("/1.0/operations/{id}/wait?timeout=600");
        let done: Operation = self.request(Method::GET, &path, None).await?;
        if let Some(err) = done.err {
            if !err.is_empty() {
                bail!("Incus operation failed: {err}");
            }
        }
        let code = done.status_code.unwrap_or(0);
        if code != 200 && done.status.as_deref() != Some("Success") {
            bail!(
                "Incus operation ended with status {:?} code {:?}",
                done.status,
                done.status_code
            );
        }
        Ok(())
    }

    /// Wait until the instance is Running and has a guest IPv4.
    ///
    /// - VMs: require Incus agent (`processes > 0`) then IPv4.
    /// - Containers: no VM agent; accept Running + IPv4 (or processes if reported).
    /// - Cloud images / incus-agent often reboot once on first boot — treat transient
    ///   `Stopped` as still warming (best-effort `start`, keep waiting). Hard-fail only
    ///   on `Error` (matches the pool agent).
    pub async fn wait_ready(
        &self,
        name: &str,
        instance_type: &str,
        timeout: Duration,
    ) -> Result<String> {
        let is_vm = instance_type == "virtual-machine";
        let start = std::time::Instant::now();
        let mut last_status = String::new();
        loop {
            if start.elapsed() > timeout {
                bail!(
                    "timed out waiting for ready/IP on '{name}' (type={instance_type}, last status: {last_status}). \
                     Check: incus info {name} on the worker"
                );
            }
            match self.instance_state(name).await {
                Ok(st) => {
                    let status = st.status.clone().unwrap_or_default();
                    last_status = status.clone();
                    if status.eq_ignore_ascii_case("Error") {
                        bail!(
                            "instance '{name}' entered status {status} while waiting for IP. \
                             Check: incus info {name} on the worker"
                        );
                    }
                    if status.eq_ignore_ascii_case("Stopped") {
                        // First-boot reboot blip; start again if Incus left it down.
                        let _ = self.start(name).await;
                        sleep(Duration::from_secs(3)).await;
                        continue;
                    }
                    let running = status.eq_ignore_ascii_case("Running")
                        || status.eq_ignore_ascii_case("Ready");
                    if !running {
                        sleep(Duration::from_secs(2)).await;
                        continue;
                    }
                    let agent_ok = if is_vm {
                        st.agent_ready()
                    } else {
                        // Containers may report processes >= 0 once started; don't block on agent.
                        true
                    };
                    if agent_ok {
                        if let Some(ip) = st.primary_ipv4() {
                            return Ok(ip);
                        }
                    }
                }
                Err(e) => {
                    eprintln!("… waiting ({e:#})");
                }
            }
            sleep(Duration::from_secs(3)).await;
        }
    }
}

/// Percent-encode a path segment (aliases may contain `/`).
fn percent_encode_path(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{
        create_instance_body, percent_encode_path, CreateInstanceOpts, ImageSource,
        DEFAULT_LIMITS_MEMORY,
    };

    fn base_opts<'a>(
        name: &'a str,
        alias: &'a str,
        image: ImageSource<'a>,
        ephemeral: bool,
        limits_memory: &'a str,
    ) -> CreateInstanceOpts<'a> {
        CreateInstanceOpts {
            name,
            alias,
            instance_type: "container",
            image,
            profile: "exebox",
            user_data: "#cloud-config\n",
            network_config: "network:\n  version: 2\n",
            hostname: "demo.exebox.dev",
            ephemeral,
            limits_memory,
        }
    }

    #[test]
    fn create_body_sets_one_gib_memory_limit() {
        let opts = base_opts(
            "demo",
            "demo",
            ImageSource::Remote("ubuntu/24.04/cloud"),
            false,
            DEFAULT_LIMITS_MEMORY,
        );
        let body = create_instance_body(&opts);
        assert_eq!(DEFAULT_LIMITS_MEMORY, "1GiB");
        assert_eq!(
            body["config"]["limits.memory"].as_str(),
            Some("1GiB"),
            "sandbox create must hard-cap RAM; CPU stays shared (no limits.cpu)"
        );
        assert_eq!(
            body["config"]["user.exebox.memory"].as_str(),
            Some("1GiB")
        );
        assert!(body["config"].get("limits.cpu").is_none());
        assert_eq!(body["name"].as_str(), Some("demo"));
        assert_eq!(body["config"]["user.exebox.name"].as_str(), Some("demo"));
        assert_eq!(body["profiles"][0].as_str(), Some("exebox"));
        assert_eq!(body["ephemeral"], false);
        assert_eq!(
            body["config"]["user.exebox.pool"].as_str(),
            Some("assigned")
        );
        assert_eq!(
            body["source"]["protocol"].as_str(),
            Some("simplestreams")
        );
        assert_eq!(
            body["source"]["server"].as_str(),
            Some("https://images.linuxcontainers.org")
        );
    }

    #[test]
    fn create_body_honors_custom_memory() {
        let opts = base_opts(
            "demo",
            "demo",
            ImageSource::Remote("ubuntu/24.04/cloud"),
            false,
            "4GiB",
        );
        let body = create_instance_body(&opts);
        assert_eq!(body["config"]["limits.memory"].as_str(), Some("4GiB"));
        assert_eq!(
            body["config"]["user.exebox.memory"].as_str(),
            Some("4GiB")
        );
    }

    #[test]
    fn create_body_local_image_omits_simplestreams() {
        let opts = base_opts(
            "ebx-aabbccdd",
            "demo",
            ImageSource::Local("exebox/base/mybase"),
            false,
            DEFAULT_LIMITS_MEMORY,
        );
        let body = create_instance_body(&opts);
        assert_eq!(body["name"].as_str(), Some("ebx-aabbccdd"));
        assert_eq!(body["config"]["user.exebox.name"].as_str(), Some("demo"));
        assert_eq!(body["source"]["alias"].as_str(), Some("exebox/base/mybase"));
        assert!(body["source"].get("protocol").is_none());
        assert!(body["source"].get("server").is_none());
    }

    #[test]
    fn create_body_ephemeral_flag() {
        let opts = CreateInstanceOpts {
            name: "ebxtmp-abcd",
            alias: "ebxtmp-abcd",
            instance_type: "container",
            image: ImageSource::Remote("ubuntu/24.04/cloud"),
            profile: "exebox",
            user_data: "#cloud-config\n",
            network_config: "network:\n  version: 2\n",
            hostname: "ebxtmp-abcd.exebox.dev",
            ephemeral: true,
            limits_memory: DEFAULT_LIMITS_MEMORY,
        };
        let body = create_instance_body(&opts);
        assert_eq!(body["ephemeral"], true);
        assert_eq!(
            body["config"]["user.exebox.ephemeral"].as_str(),
            Some("true")
        );
    }

    #[test]
    fn percent_encodes_slashes() {
        assert_eq!(
            percent_encode_path("exebox/base/mybase"),
            "exebox%2Fbase%2Fmybase"
        );
    }
}
