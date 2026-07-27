use anyhow::{bail, Context, Result};
use std::collections::HashSet;
use std::net::Ipv4Addr;

/// Parse Incus `ipv4.address` like `10.77.195.1/24` into (gateway, prefix_len).
pub fn parse_gateway_cidr(cidr: &str) -> Result<(Ipv4Addr, u8)> {
    let (addr, prefix) = cidr
        .split_once('/')
        .context("expected gateway CIDR like 10.0.0.1/24")?;
    let gw: Ipv4Addr = addr.parse().context("parse gateway IPv4")?;
    let prefix: u8 = prefix.parse().context("parse prefix length")?;
    if prefix > 30 {
        bail!("prefix /{prefix} too small for guest allocation");
    }
    Ok((gw, prefix))
}

/// Pick a stable host address in the subnet from the sandbox name.
pub fn allocate_guest_ip(gateway_cidr: &str, name: &str, used: &HashSet<Ipv4Addr>) -> Result<Ipv4Addr> {
    let (gw, prefix) = parse_gateway_cidr(gateway_cidr)?;
    let host_bits = 32 - prefix;
    let max_hosts = (1u32 << host_bits) - 2; // exclude network & broadcast
    if max_hosts < 2 {
        bail!("subnet too small");
    }

    let gw_u = u32::from(gw);
    let net_mask = u32::MAX << host_bits;
    let network = gw_u & net_mask;

    // Prefer a stable slot from the name; walk forward on collision.
    let mut hash = 0u32;
    for b in name.as_bytes() {
        hash = hash.wrapping_mul(31).wrapping_add(u32::from(*b));
    }
    let start = 2 + (hash % (max_hosts - 1)); // 2 .. max_hosts

    for offset in 0..max_hosts {
        let host = 2 + ((start - 2 + offset) % (max_hosts - 1));
        let ip = Ipv4Addr::from(network + host);
        if ip == gw {
            continue;
        }
        if !used.contains(&ip) {
            return Ok(ip);
        }
    }
    bail!("no free IPv4 addresses in {gateway_cidr}");
}

pub fn static_network_config(guest_ip: Ipv4Addr, gateway: Ipv4Addr, prefix: u8) -> String {
    format!(
        r#"version: 2
ethernets:
  id0:
    match:
      name: "en*"
    dhcp4: false
    dhcp6: false
    addresses: [{guest_ip}/{prefix}]
    routes:
      - to: default
        via: {gateway}
    nameservers:
      addresses: [{gateway}, 1.1.1.1]
  id1:
    match:
      name: "eth*"
    dhcp4: false
    dhcp6: false
    addresses: [{guest_ip}/{prefix}]
    routes:
      - to: default
        via: {gateway}
    nameservers:
      addresses: [{gateway}, 1.1.1.1]
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allocates_in_subnet() {
        let used = HashSet::new();
        let ip = allocate_guest_ip("10.77.195.1/24", "test", &used).unwrap();
        let u = u32::from(ip);
        assert!((u32::from(Ipv4Addr::new(10, 77, 195, 2))
            ..=u32::from(Ipv4Addr::new(10, 77, 195, 254)))
            .contains(&u));
        assert_ne!(ip, Ipv4Addr::new(10, 77, 195, 1));
    }

    #[test]
    fn skips_used() {
        let mut used = HashSet::new();
        let first = allocate_guest_ip("10.0.0.1/24", "a", &used).unwrap();
        used.insert(first);
        let second = allocate_guest_ip("10.0.0.1/24", "a", &used).unwrap();
        assert_ne!(first, second);
    }
}
