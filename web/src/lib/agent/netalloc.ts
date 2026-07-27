/** Parse Incus `ipv4.address` like `10.77.195.1/24` into (gateway, prefix_len). */
export function parseGatewayCidr(cidr: string): {
  gateway: string;
  prefix: number;
  network: number;
  maxHosts: number;
} {
  const [addr, prefixStr] = cidr.split("/");
  if (!addr || !prefixStr) {
    throw new Error("expected gateway CIDR like 10.0.0.1/24");
  }
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 1 || prefix > 30) {
    throw new Error(`invalid or too-small prefix /${prefixStr}`);
  }
  const gw = ipv4ToInt(addr);
  const hostBits = 32 - prefix;
  const maxHosts = (1 << hostBits) - 2;
  if (maxHosts < 2) throw new Error("subnet too small");
  const netMask = hostBits === 32 ? 0 : (~0 << hostBits) >>> 0;
  const network = (gw & netMask) >>> 0;
  return { gateway: addr, prefix, network, maxHosts };
}

export function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new Error(`invalid IPv4: ${ip}`);
  }
  return (
    ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0
  );
}

export function intToIpv4(n: number): string {
  return [
    (n >>> 24) & 0xff,
    (n >>> 16) & 0xff,
    (n >>> 8) & 0xff,
    n & 0xff,
  ].join(".");
}

/** Pick a stable host address in the subnet from the sandbox name. */
export function allocateGuestIp(
  gatewayCidr: string,
  name: string,
  used: Set<string>,
): string {
  const { gateway, network, maxHosts } = parseGatewayCidr(gatewayCidr);
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  const start = 2 + (hash % (maxHosts - 1));

  for (let offset = 0; offset < maxHosts; offset++) {
    const host = 2 + ((start - 2 + offset) % (maxHosts - 1));
    const ip = intToIpv4((network + host) >>> 0);
    if (ip === gateway) continue;
    if (!used.has(ip)) return ip;
  }
  throw new Error(`no free IPv4 addresses in ${gatewayCidr}`);
}

export function staticNetworkConfig(
  guestIp: string,
  gateway: string,
  prefix: number,
): string {
  return `version: 2
ethernets:
  id0:
    match:
      name: "en*"
    dhcp4: false
    dhcp6: false
    addresses: [${guestIp}/${prefix}]
    routes:
      - to: default
        via: ${gateway}
    nameservers:
      addresses: [${gateway}, 1.1.1.1]
  id1:
    match:
      name: "eth*"
    dhcp4: false
    dhcp6: false
    addresses: [${guestIp}/${prefix}]
    routes:
      - to: default
        via: ${gateway}
    nameservers:
      addresses: [${gateway}, 1.1.1.1]
`;
}

/** Minimal cloud-init for agent sandboxes (exec via Incus; no openssh required). */
export function agentUserData(hostname: string): string {
  return `#cloud-config
hostname: ${hostname}
fqdn: ${hostname}
manage_etc_hosts: true
manage_resolv_conf: true
resolv_conf:
  nameservers: ['1.1.1.1', '8.8.8.8']
`;
}
