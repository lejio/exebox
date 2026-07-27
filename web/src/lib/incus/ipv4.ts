import type { IncusInstanceState } from "./types";

type Addr = {
  family?: string;
  address?: string;
  scope?: string;
};

type NetIface = {
  addresses?: Addr[];
};

/** First globally-scoped IPv4 on a non-loopback interface. */
export function primaryIpv4(state: IncusInstanceState | undefined): string | undefined {
  const net = state?.network as Record<string, NetIface> | undefined;
  if (!net) return undefined;

  for (const [iface, st] of Object.entries(net)) {
    if (iface === "lo" || iface.startsWith("lo.")) continue;
    for (const a of st.addresses ?? []) {
      const family = a.family ?? "";
      const scope = a.scope ?? "";
      if (family === "inet" && scope === "global" && a.address) {
        if (!a.address.startsWith("127.")) return a.address;
      }
    }
  }

  for (const [iface, st] of Object.entries(net)) {
    if (iface === "lo") continue;
    for (const a of st.addresses ?? []) {
      if (a.family === "inet" && a.address) {
        if (!a.address.startsWith("127.") && a.scope !== "link") {
          return a.address;
        }
      }
    }
  }
  return undefined;
}
