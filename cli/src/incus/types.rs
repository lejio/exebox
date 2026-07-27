use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;

#[derive(Debug, Deserialize)]
#[allow(dead_code)]
pub struct ApiResponse<T> {
    #[serde(default)]
    pub type_: Option<String>,
    #[serde(rename = "type", default)]
    pub response_type: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub status_code: Option<i64>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub error_code: Option<i64>,
    pub metadata: T,
}

#[derive(Debug, Deserialize, Clone)]
#[allow(dead_code)]
pub struct Instance {
    pub name: String,
    #[serde(default)]
    pub r#type: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub architecture: Option<String>,
    #[serde(default)]
    pub config: Option<serde_json::Map<String, Value>>,
}

#[derive(Debug, Deserialize)]
#[allow(dead_code)]
pub struct InstanceState {
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub status_code: Option<i64>,
    #[serde(default)]
    pub processes: Option<i64>,
    #[serde(default)]
    pub network: Option<HashMap<String, NetworkState>>,
}

#[derive(Debug, Deserialize)]
pub struct NetworkState {
    #[serde(default)]
    pub addresses: Option<Vec<NetworkAddress>>,
}

#[derive(Debug, Deserialize)]
pub struct NetworkAddress {
    #[serde(default)]
    pub family: Option<String>,
    #[serde(default)]
    pub address: Option<String>,
    #[serde(default)]
    pub scope: Option<String>,
}

#[derive(Debug, Deserialize)]
#[allow(dead_code)]
pub struct Operation {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub status_code: Option<i64>,
    #[serde(default)]
    pub err: Option<String>,
    #[serde(default)]
    pub metadata: Option<Value>,
}

#[derive(Debug, Deserialize, Clone)]
#[allow(dead_code)]
pub struct ImageAlias {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Deserialize, Clone)]
#[allow(dead_code)]
pub struct Image {
    #[serde(default)]
    pub fingerprint: Option<String>,
    #[serde(default)]
    pub architecture: Option<String>,
    #[serde(default)]
    pub r#type: Option<String>,
    #[serde(default)]
    pub aliases: Option<Vec<ImageAlias>>,
    #[serde(default)]
    pub properties: Option<serde_json::Map<String, Value>>,
    #[serde(default)]
    pub public: Option<bool>,
    #[serde(default)]
    pub size: Option<i64>,
}

impl InstanceState {
    /// First globally-scoped IPv4 on a non-loopback interface.
    pub fn primary_ipv4(&self) -> Option<String> {
        let net = self.network.as_ref()?;
        for (iface, st) in net {
            if iface == "lo" || iface.starts_with("lo.") {
                continue;
            }
            if let Some(addrs) = &st.addresses {
                for a in addrs {
                    let family = a.family.as_deref().unwrap_or("");
                    let scope = a.scope.as_deref().unwrap_or("");
                    // Prefer global; skip link-local and host-local.
                    if family == "inet" && scope == "global" {
                        if let Some(addr) = &a.address {
                            if !addr.starts_with("127.") {
                                return Some(addr.clone());
                            }
                        }
                    }
                }
            }
        }
        // Some Incus builds report dhcp addresses without scope=global.
        for (iface, st) in net {
            if iface == "lo" {
                continue;
            }
            if let Some(addrs) = &st.addresses {
                for a in addrs {
                    if a.family.as_deref() == Some("inet") {
                        if let Some(addr) = &a.address {
                            if !addr.starts_with("127.") && a.scope.as_deref() != Some("link") {
                                return Some(addr.clone());
                            }
                        }
                    }
                }
            }
        }
        None
    }

    pub fn agent_ready(&self) -> bool {
        self.processes.unwrap_or(0) > 0
    }
}
