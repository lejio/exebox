import type {
  CreateOrResolveResult,
  ProviderAdapter,
  SharedJobFields,
} from "./types.js";

function requireString(params: Record<string, unknown>, key: string): string {
  const v = params[key];
  if (typeof v !== "string" || !v.trim()) {
    throw new Error(`${key} is required`);
  }
  return v.trim();
}

function isIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    const n = Number(p);
    return Number.isInteger(n) && n >= 0 && n <= 255 && String(n) === p;
  });
}

export async function resolveExistingHost(
  params: Record<string, unknown>,
  shared: SharedJobFields,
  opts: {
    machineClass: "vps" | "dedicated" | "bare_metal";
    providerMeta?: Record<string, unknown>;
  },
): Promise<CreateOrResolveResult> {
  const ip = requireString(params, "ip");
  if (!isIpv4(ip) && !ip.includes(":")) {
    // allow hostname or ipv6-ish; require non-empty already
  }
  if (isIpv4(ip) === false && !/^[a-zA-Z0-9.-]+$/.test(ip)) {
    throw new Error("ip must be a valid IPv4 or hostname");
  }
  const sshUser =
    (typeof params.ssh_user === "string" && params.ssh_user.trim()) ||
    shared.sshUser ||
    "exebox";
  const machineClass =
    opts.machineClass === "bare_metal"
      ? "bare_metal"
      : params.machine_class === "dedicated"
        ? "dedicated"
        : params.machine_class === "vps"
          ? "vps"
          : opts.machineClass;

  const meta: Record<string, unknown> = { ...(opts.providerMeta ?? {}) };
  if (typeof params.bmc_host === "string" && params.bmc_host.trim()) {
    meta.bmc_host = params.bmc_host.trim();
  }
  if (typeof params.notes === "string" && params.notes.trim()) {
    meta.notes = params.notes.trim();
  }

  return { ip, sshUser, machineClass, providerMeta: meta };
}

export function customAdapter(): ProviderAdapter {
  return {
    id: "custom",
    label: "Custom / SSH",
    capabilities: { create: false },
    formSchema: [
      { id: "ip", label: "Public IP or hostname", type: "string", required: true },
      {
        id: "ssh_user",
        label: "SSH user",
        type: "string",
        required: false,
        default: "exebox",
      },
      {
        id: "machine_class",
        label: "Machine class",
        type: "select",
        required: true,
        default: "vps",
        options: [
          { value: "vps", label: "VPS" },
          { value: "dedicated", label: "Dedicated" },
        ],
      },
    ],
    credentialStatus: () => "ok",
    createOrResolve: (params, shared) =>
      resolveExistingHost(params, shared, { machineClass: "vps" }),
  };
}

export function bareMetalAdapter(): ProviderAdapter {
  return {
    id: "bare_metal",
    label: "Bare metal",
    capabilities: { create: false },
    formSchema: [
      { id: "ip", label: "Public IP or hostname", type: "string", required: true },
      {
        id: "ssh_user",
        label: "SSH user",
        type: "string",
        required: false,
        default: "exebox",
      },
      {
        id: "bmc_host",
        label: "BMC / IPMI host (optional)",
        type: "string",
        required: false,
      },
      {
        id: "notes",
        label: "Notes (optional)",
        type: "string",
        required: false,
      },
    ],
    credentialStatus: () => "ok",
    createOrResolve: (params, shared) =>
      resolveExistingHost(params, shared, { machineClass: "bare_metal" }),
  };
}
