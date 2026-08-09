//! Pangolin Integration API — per-sandbox guest HTTPS routes.
//!
//! `https://<alias>.<domain>` → guest IPv4:port on the worker Newt site.
//! SSO disabled (public), matching agent.<domain>.

use anyhow::{bail, Context, Result};
use reqwest::{Client, Method, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

use crate::config::PangolinConfig;

pub const RESERVED_GUEST_SUBDOMAINS: &[&str] =
    &["app", "agent", "api", "pangolin", "www", "docs"];

pub fn is_reserved_guest_subdomain(name: &str) -> bool {
    RESERVED_GUEST_SUBDOMAINS.contains(&name)
}

pub fn guest_resource_name(alias: &str) -> String {
    format!("guest-{alias}")
}

pub fn guest_https_url(alias: &str, domain: &str) -> String {
    format!("https://{alias}.{domain}")
}

#[derive(Debug, Clone)]
pub struct GuestHttpsClient {
    http: Client,
    base: String,
    key: String,
    org_id: String,
}

impl GuestHttpsClient {
    pub fn new(cfg: &PangolinConfig) -> Result<Self> {
        let base = cfg.api_base.trim_end_matches('/').to_string();
        if base.is_empty() || cfg.api_key.is_empty() || cfg.org_id.is_empty() {
            bail!("pangolin config incomplete (api_base / api_key / org_id)");
        }
        let http = Client::builder()
            .timeout(Duration::from_secs(30))
            .build()
            .context("build pangolin http client")?;
        Ok(Self {
            http,
            base,
            key: cfg.api_key.clone(),
            org_id: cfg.org_id.clone(),
        })
    }

    async fn request(&self, method: Method, path: &str, body: Option<Value>) -> Result<Value> {
        let url = format!("{}{path}", self.base);
        let mut req = self
            .http
            .request(method, &url)
            .header("Authorization", format!("Bearer {}", self.key))
            .header("Accept", "application/json");
        if let Some(b) = body {
            req = req.header("Content-Type", "application/json").json(&b);
        }
        let res = req.send().await.with_context(|| format!("pangolin {url}"))?;
        let status = res.status();
        let raw = res.text().await.unwrap_or_default();
        let json: Value = if raw.is_empty() {
            json!({})
        } else {
            serde_json::from_str(&raw).unwrap_or_else(|_| json!({ "raw": raw }))
        };
        if !status.is_success() || json.get("error").and_then(|v| v.as_bool()) == Some(true) {
            let msg = json
                .get("message")
                .and_then(|v| v.as_str())
                .or_else(|| json.get("error").and_then(|v| v.as_str()))
                .unwrap_or("request failed");
            bail!("Pangolin {status}: {msg}");
        }
        Ok(json.get("data").cloned().unwrap_or(json))
    }

    async fn list_domains(&self) -> Result<Vec<(String, String)>> {
        let data = self
            .request(
                Method::GET,
                &format!("/org/{}/domains", self.org_id),
                None,
            )
            .await?;
        Ok(unwrap_list(&data, "domains")
            .iter()
            .filter_map(|d| {
                let id = d.get("domainId")?.as_str()?.to_string();
                let base = d.get("baseDomain")?.as_str()?.to_string();
                Some((id, base))
            })
            .collect())
    }

    async fn list_sites(&self) -> Result<Vec<(i64, String)>> {
        let data = self
            .request(Method::GET, &format!("/org/{}/sites", self.org_id), None)
            .await?;
        Ok(unwrap_list(&data, "sites")
            .iter()
            .filter_map(|s| {
                let id = s.get("siteId")?.as_i64()?;
                let name = s.get("name")?.as_str()?.to_string();
                Some((id, name))
            })
            .collect())
    }

    async fn list_resources(&self) -> Result<Vec<ResourceRow>> {
        let data = self
            .request(
                Method::GET,
                &format!("/org/{}/resources", self.org_id),
                None,
            )
            .await?;
        Ok(unwrap_list(&data, "resources")
            .iter()
            .filter_map(|r| {
                Some(ResourceRow {
                    id: r.get("resourceId")?.as_i64()?,
                    name: r.get("name")?.as_str()?.to_string(),
                    subdomain: r
                        .get("subdomain")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    full_domain: r
                        .get("fullDomain")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                })
            })
            .collect())
    }

    async fn create_resource(
        &self,
        name: &str,
        subdomain: &str,
        domain_id: &str,
    ) -> Result<i64> {
        let data = self
            .request(
                Method::PUT,
                &format!("/org/{}/resource", self.org_id),
                Some(json!({
                    "name": name,
                    "http": true,
                    "subdomain": subdomain,
                    "domainId": domain_id,
                    "protocol": "tcp",
                })),
            )
            .await?;
        data.get("resourceId")
            .and_then(|v| v.as_i64())
            .context("create resource: missing resourceId")
    }

    async fn set_sso_off(&self, resource_id: i64) -> Result<()> {
        let _ = self
            .request(
                Method::POST,
                &format!("/resource/{resource_id}"),
                Some(json!({ "sso": false })),
            )
            .await;
        Ok(())
    }

    async fn list_targets(&self, resource_id: i64) -> Result<Vec<TargetRow>> {
        match self
            .request(Method::GET, &format!("/resource/{resource_id}/targets"), None)
            .await
        {
            Ok(data) => Ok(unwrap_list(&data, "targets")
                .iter()
                .filter_map(|t| {
                    Some(TargetRow {
                        id: t.get("targetId")?.as_i64()?,
                        site_id: t.get("siteId")?.as_i64()?,
                        ip: t.get("ip")?.as_str()?.to_string(),
                        port: t.get("port")?.as_u64()? as u16,
                    })
                })
                .collect()),
            Err(_) => Ok(vec![]),
        }
    }

    async fn create_target(
        &self,
        resource_id: i64,
        site_id: i64,
        ip: &str,
        port: u16,
    ) -> Result<()> {
        self.request(
            Method::PUT,
            &format!("/resource/{resource_id}/target"),
            Some(json!({
                "siteId": site_id,
                "ip": ip,
                "port": port,
                "method": "http",
            })),
        )
        .await?;
        Ok(())
    }

    async fn update_target(
        &self,
        target_id: i64,
        site_id: i64,
        ip: &str,
        port: u16,
    ) -> Result<()> {
        self.request(
            Method::POST,
            &format!("/target/{target_id}"),
            Some(json!({
                "siteId": site_id,
                "ip": ip,
                "port": port,
                "method": "http",
            })),
        )
        .await?;
        Ok(())
    }

    async fn delete_resource(&self, resource_id: i64) -> Result<()> {
        let url = format!("{}/resource/{resource_id}", self.base);
        let res = self
            .http
            .request(Method::DELETE, &url)
            .header("Authorization", format!("Bearer {}", self.key))
            .header("Accept", "application/json")
            .send()
            .await
            .with_context(|| format!("pangolin DELETE {url}"))?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(());
        }
        let status = res.status();
        let raw = res.text().await.unwrap_or_default();
        if !status.is_success() {
            bail!("Pangolin DELETE {status}: {raw}");
        }
        Ok(())
    }

    /// Ensure `https://<alias>.<domain>` routes to `guest_ip:port` on the worker site.
    pub async fn ensure(
        &self,
        alias: &str,
        worker_name: &str,
        guest_ip: &str,
        domain: &str,
        port: u16,
    ) -> Result<String> {
        if is_reserved_guest_subdomain(alias) {
            bail!("subdomain '{alias}' is reserved for hub services");
        }
        let domains = self.list_domains().await?;
        let domain_id = domains
            .iter()
            .find(|(_, base)| base == domain)
            .map(|(id, _)| id.clone())
            .with_context(|| format!("Pangolin domain '{domain}' not found"))?;

        let sites = self.list_sites().await?;
        let site_id = sites
            .iter()
            .find(|(_, name)| name == worker_name)
            .map(|(id, _)| *id)
            .with_context(|| format!("Pangolin Newt site '{worker_name}' not found"))?;

        let resource_name = guest_resource_name(alias);
        let resources = self.list_resources().await?;
        let mut resource_id = resources
            .iter()
            .find(|r| {
                r.name == resource_name
                    || r.subdomain.as_deref() == Some(alias)
                    || r.full_domain.as_deref() == Some(&format!("{alias}.{domain}"))
            })
            .map(|r| r.id);

        if resource_id.is_none() {
            resource_id = Some(
                self.create_resource(&resource_name, alias, &domain_id)
                    .await?,
            );
        }
        let resource_id = resource_id.unwrap();

        let _ = self.set_sso_off(resource_id).await;

        let targets = self.list_targets(resource_id).await?;
        if let Some(t) = targets
            .iter()
            .find(|t| t.site_id == site_id)
            .or_else(|| targets.first())
        {
            if t.site_id != site_id || t.ip != guest_ip || t.port != port {
                self.update_target(t.id, site_id, guest_ip, port).await?;
            }
        } else {
            self.create_target(resource_id, site_id, guest_ip, port)
                .await?;
        }

        Ok(guest_https_url(alias, domain))
    }

    pub async fn delete(&self, alias: &str, domain: &str) -> Result<()> {
        let resource_name = guest_resource_name(alias);
        let resources = self.list_resources().await?;
        let hit = resources.iter().find(|r| {
            r.name == resource_name
                || r.subdomain.as_deref() == Some(alias)
                || r.full_domain.as_deref() == Some(&format!("{alias}.{domain}"))
        });
        if let Some(r) = hit {
            self.delete_resource(r.id).await?;
        }
        Ok(())
    }
}

struct ResourceRow {
    id: i64,
    name: String,
    subdomain: Option<String>,
    full_domain: Option<String>,
}

struct TargetRow {
    id: i64,
    site_id: i64,
    ip: String,
    port: u16,
}

fn unwrap_list<'a>(data: &'a Value, key: &str) -> &'a [Value] {
    if let Some(arr) = data.as_array() {
        return arr.as_slice();
    }
    if let Some(arr) = data.get(key).and_then(|v| v.as_array()) {
        return arr.as_slice();
    }
    &[]
}

/// Best-effort load of Pangolin secrets from Ansible `secrets.yml`.
#[derive(Debug, Deserialize, Default)]
struct SecretsYaml {
    #[serde(default)]
    pangolin_api_key: Option<String>,
    #[serde(default)]
    pangolin_org_id: Option<String>,
    #[serde(default)]
    pangolin_api_base: Option<String>,
    #[serde(default)]
    pangolin_api_domain: Option<String>,
}

pub fn load_pangolin_from_secrets(path: &std::path::Path) -> Option<PangolinConfig> {
    let raw = std::fs::read_to_string(path).ok()?;
    let secrets: SecretsYaml = serde_yaml::from_str(&raw).ok()?;
    let api_key = secrets.pangolin_api_key?.trim().to_string();
    let org_id = secrets.pangolin_org_id?.trim().to_string();
    if api_key.is_empty() || org_id.is_empty() || api_key.starts_with("REPLACE_") {
        return None;
    }
    let api_base = secrets
        .pangolin_api_base
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            let host = secrets
                .pangolin_api_domain
                .unwrap_or_else(|| "api.exebox.dev".into());
            format!("https://{host}/v1")
        });
    Some(PangolinConfig {
        api_base,
        api_key,
        org_id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resource_name_and_url() {
        assert_eq!(guest_resource_name("mybox"), "guest-mybox");
        assert_eq!(
            guest_https_url("mybox", "exebox.dev"),
            "https://mybox.exebox.dev"
        );
    }

    #[test]
    fn reserved_subdomains() {
        assert!(is_reserved_guest_subdomain("app"));
        assert!(is_reserved_guest_subdomain("agent"));
        assert!(is_reserved_guest_subdomain("docs"));
        assert!(!is_reserved_guest_subdomain("mybox"));
    }

    #[test]
    fn parse_secrets_fixture() {
        let yaml = r#"
pangolin_server_secret: "abc"
pangolin_api_key: "key-123"
pangolin_org_id: "org-xyz"
"#;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.yml");
        std::fs::write(&path, yaml).unwrap();
        let cfg = load_pangolin_from_secrets(&path).unwrap();
        assert_eq!(cfg.api_key, "key-123");
        assert_eq!(cfg.org_id, "org-xyz");
        assert!(cfg.api_base.contains("api.exebox.dev"));
    }
}
