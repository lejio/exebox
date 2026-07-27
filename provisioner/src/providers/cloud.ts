import { existsSync } from "node:fs";
import {
  providerEnvPath,
  readEnvFile,
  type ProvisionerConfig,
} from "../config.js";
import type {
  CreateOrResolveResult,
  ProviderAdapter,
  SharedJobFields,
} from "./types.js";

type HttpFn = typeof fetch;

function requireCreds(
  cfg: ProvisionerConfig,
  id: string,
  keys: string[],
): Record<string, string> | null {
  const env = readEnvFile(providerEnvPath(cfg.providersDir, id));
  for (const k of keys) {
    if (!env[k]?.trim()) return null;
  }
  return env;
}

async function dryOrCreate(
  cfg: ProvisionerConfig,
  label: string,
  create: () => Promise<CreateOrResolveResult>,
): Promise<CreateOrResolveResult> {
  if (cfg.dryRun) {
    return {
      ip: "203.0.113.50",
      providerMeta: { dryRun: true, provider: label },
      sshUser: "exebox",
      machineClass: "vps",
    };
  }
  return create();
}

export function contaboAdapter(
  cfg: ProvisionerConfig,
  http: HttpFn = fetch,
): ProviderAdapter {
  const credKeys = [
    "CONTABO_CLIENT_ID",
    "CONTABO_CLIENT_SECRET",
    "CONTABO_API_USER",
    "CONTABO_API_PASSWORD",
  ];
  return {
    id: "contabo",
    label: "Contabo",
    capabilities: { create: true },
    formSchema: [
      {
        id: "product_id",
        label: "Product ID",
        type: "string",
        required: true,
        default: "V8",
      },
      {
        id: "region",
        label: "Region",
        type: "select",
        required: true,
        default: "EU",
        options: [
          { value: "EU", label: "EU" },
          { value: "US-central", label: "US Central" },
          { value: "US-east", label: "US East" },
          { value: "US-west", label: "US West" },
          { value: "SIN", label: "Singapore" },
        ],
      },
      {
        id: "display_name",
        label: "Display name override",
        type: "string",
        required: false,
      },
    ],
    credentialStatus: () =>
      requireCreds(cfg, "contabo", credKeys) ? "ok" : "missing",
    createOrResolve: async (params, shared) =>
      dryOrCreate(cfg, "contabo", async () => {
        const env = requireCreds(cfg, "contabo", credKeys);
        if (!env) throw new Error("Contabo credentials missing");
        const tokenRes = await http(
          "https://auth.contabo.com/auth/realms/contabo/protocol/openid-connect/token",
          {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              client_id: env.CONTABO_CLIENT_ID,
              client_secret: env.CONTABO_CLIENT_SECRET,
              username: env.CONTABO_API_USER,
              password: env.CONTABO_API_PASSWORD,
              grant_type: "password",
            }),
          },
        );
        if (!tokenRes.ok) {
          throw new Error(`Contabo auth failed: ${tokenRes.status}`);
        }
        const tokenJson = (await tokenRes.json()) as { access_token?: string };
        if (!tokenJson.access_token) {
          throw new Error("Contabo auth: no access_token");
        }
        const productId = String(params.product_id ?? "V8");
        const region = String(params.region ?? "EU");
        const displayName = String(
          params.display_name ?? shared.name,
        );
        const createRes = await http(
          "https://api.contabo.com/v1/compute/instances",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${tokenJson.access_token}`,
              "Content-Type": "application/json",
              "x-request-id": crypto.randomUUID(),
            },
            body: JSON.stringify({
              imageId: env.CONTABO_IMAGE_ID || undefined,
              productId,
              region,
              displayName,
              period: 1,
            }),
          },
        );
        if (!createRes.ok) {
          const body = await createRes.text();
          throw new Error(`Contabo create failed: ${createRes.status} ${body}`);
        }
        const created = (await createRes.json()) as {
          data?: Array<{ instanceId?: number; ipConfig?: { v4?: Array<{ ip?: string }> } }>;
        };
        const inst = created.data?.[0];
        const ip = inst?.ipConfig?.v4?.[0]?.ip;
        if (!ip) {
          // Contabo often assigns IP async — poll briefly
          const instanceId = inst?.instanceId;
          if (!instanceId) {
            throw new Error("Contabo create: no instanceId/IP yet");
          }
          const polled = await pollContaboIp(
            http,
            tokenJson.access_token,
            instanceId,
          );
          return {
            ip: polled,
            providerMeta: { instanceId, region, productId },
            sshUser: "root",
            machineClass: "vps",
          };
        }
        return {
          ip,
          providerMeta: { instanceId: inst?.instanceId, region, productId },
          sshUser: "root",
          machineClass: "vps",
        };
      }),
  };
}

async function pollContaboIp(
  http: HttpFn,
  token: string,
  instanceId: number,
  attempts = 30,
): Promise<string> {
  for (let i = 0; i < attempts; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const res = await http(
      `https://api.contabo.com/v1/compute/instances/${instanceId}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "x-request-id": crypto.randomUUID(),
        },
      },
    );
    if (!res.ok) continue;
    const json = (await res.json()) as {
      data?: Array<{ ipConfig?: { v4?: Array<{ ip?: string }> } }>;
    };
    const ip = json.data?.[0]?.ipConfig?.v4?.[0]?.ip;
    if (ip) return ip;
  }
  throw new Error(`Contabo instance ${instanceId}: timed out waiting for IP`);
}

export function ociAdapter(
  cfg: ProvisionerConfig,
  tenancy: "a" | "b",
  http: HttpFn = fetch,
): ProviderAdapter {
  const id = tenancy === "a" ? "oci" : `oci-${tenancy}`;
  // Single "oci" adapter with tenancy select uses oci-a / oci-b env files
  const label = tenancy === "a" ? "OCI" : `OCI (${tenancy.toUpperCase()})`;
  void http;
  return {
    id: tenancy === "a" ? "oci" : id,
    label,
    capabilities: { create: true },
    formSchema: [
      {
        id: "tenancy",
        label: "Tenancy",
        type: "select",
        required: true,
        default: "a",
        options: [
          { value: "a", label: "Tenancy A" },
          { value: "b", label: "Tenancy B" },
        ],
      },
      {
        id: "shape",
        label: "Shape",
        type: "string",
        required: true,
        default: "VM.Standard.A1.Flex",
      },
      {
        id: "ocpus",
        label: "OCPUs",
        type: "number",
        required: false,
        default: 2,
      },
      {
        id: "memory_gb",
        label: "Memory (GB)",
        type: "number",
        required: false,
        default: 12,
      },
    ],
    credentialStatus: () => {
      const a = requireCreds(cfg, "oci-a", [
        "OCI_TENANCY_OCID",
        "OCI_USER_OCID",
        "OCI_FINGERPRINT",
        "OCI_REGION",
      ]);
      const keyA = existsSync(
        providerEnvPath(cfg.providersDir, "oci-a").replace(
          /\.env$/,
          ".pem",
        ),
      ) || Boolean(readEnvFile(providerEnvPath(cfg.providersDir, "oci-a")).OCI_PRIVATE_KEY_PATH);
      const b = requireCreds(cfg, "oci-b", [
        "OCI_TENANCY_OCID",
        "OCI_USER_OCID",
        "OCI_FINGERPRINT",
        "OCI_REGION",
      ]);
      return a && (keyA || b) ? "ok" : a ? "ok" : "missing";
    },
    createOrResolve: async (params, shared) =>
      dryOrCreate(cfg, "oci", async () => {
        const t = String(params.tenancy ?? tenancy);
        const envId = t === "b" ? "oci-b" : "oci-a";
        const env = requireCreds(cfg, envId, [
          "OCI_TENANCY_OCID",
          "OCI_USER_OCID",
          "OCI_FINGERPRINT",
          "OCI_REGION",
        ]);
        if (!env) throw new Error(`OCI credentials missing for ${envId}`);
        // Full OCI signed requests need the private key; for v1 we require dry-run
        // unless EXEBOX_OCI_CREATE_HELPER is set to an external helper script.
        const helper = process.env.EXEBOX_OCI_CREATE_HELPER?.trim();
        if (!helper) {
          throw new Error(
            "OCI create requires EXEBOX_OCI_CREATE_HELPER (script that prints JSON {ip}) or dry-run. " +
              "Set provider env under providers/oci-a.env and a helper that uses the OCI CLI/SDK.",
          );
        }
        const { spawn } = await import("node:child_process");
        const ip = await new Promise<string>((resolve, reject) => {
          const child = spawn(helper, [JSON.stringify({ ...params, shared, envId })], {
            env: { ...process.env, ...env },
          });
          let out = "";
          let err = "";
          child.stdout.on("data", (d) => {
            out += String(d);
          });
          child.stderr.on("data", (d) => {
            err += String(d);
          });
          child.on("close", (code) => {
            if (code !== 0) {
              reject(new Error(`OCI helper failed: ${err || code}`));
              return;
            }
            try {
              const parsed = JSON.parse(out) as { ip?: string };
              if (!parsed.ip) reject(new Error("OCI helper missing ip"));
              else resolve(parsed.ip);
            } catch (e) {
              reject(e);
            }
          });
        });
        return {
          ip,
          providerMeta: { tenancy: t, shape: params.shape },
          sshUser: "ubuntu",
          machineClass: "vps",
        };
      }),
  };
}

function cloudAdapter(
  cfg: ProvisionerConfig,
  id: string,
  label: string,
  credKeys: string[],
  formSchema: ProviderAdapter["formSchema"],
  createFn: (
    env: Record<string, string>,
    params: Record<string, unknown>,
    shared: SharedJobFields,
    http: HttpFn,
  ) => Promise<CreateOrResolveResult>,
  http: HttpFn = fetch,
): ProviderAdapter {
  return {
    id,
    label,
    capabilities: { create: true },
    formSchema,
    credentialStatus: () =>
      requireCreds(cfg, id, credKeys) ? "ok" : "missing",
    createOrResolve: async (params, shared) =>
      dryOrCreate(cfg, id, async () => {
        const env = requireCreds(cfg, id, credKeys);
        if (!env) throw new Error(`${label} credentials missing`);
        return createFn(env, params, shared, http);
      }),
  };
}

export function gcpAdapter(
  cfg: ProvisionerConfig,
  http: HttpFn = fetch,
): ProviderAdapter {
  return cloudAdapter(
    cfg,
    "gcp",
    "GCP",
    ["GCP_PROJECT", "GCP_SA_JSON_PATH"],
    [
      {
        id: "zone",
        label: "Zone",
        type: "string",
        required: true,
        default: "us-central1-a",
      },
      {
        id: "machine_type",
        label: "Machine type",
        type: "string",
        required: true,
        default: "e2-standard-2",
      },
      {
        id: "image_family",
        label: "Image family",
        type: "string",
        required: false,
        default: "ubuntu-2204-lts",
      },
    ],
    async (env, params, shared) => {
      const helper = process.env.EXEBOX_GCP_CREATE_HELPER?.trim();
      if (!helper) {
        throw new Error(
          "GCP create requires EXEBOX_GCP_CREATE_HELPER (prints JSON {ip}) or dry-run",
        );
      }
      void http;
      const { spawn } = await import("node:child_process");
      const ip = await runHelper(helper, { env, params, shared });
      return {
        ip,
        providerMeta: {
          project: env.GCP_PROJECT,
          zone: params.zone,
          machine_type: params.machine_type,
        },
        sshUser: "exebox",
        machineClass: "vps",
      };
    },
    http,
  );
}

export function awsAdapter(
  cfg: ProvisionerConfig,
  http: HttpFn = fetch,
): ProviderAdapter {
  return cloudAdapter(
    cfg,
    "aws",
    "AWS",
    ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_DEFAULT_REGION"],
    [
      {
        id: "region",
        label: "Region",
        type: "string",
        required: true,
        default: "us-east-1",
      },
      {
        id: "instance_type",
        label: "Instance type",
        type: "string",
        required: true,
        default: "t3.medium",
      },
      {
        id: "ami",
        label: "AMI (optional)",
        type: "string",
        required: false,
      },
    ],
    async (env, params, shared) => {
      const helper = process.env.EXEBOX_AWS_CREATE_HELPER?.trim();
      if (!helper) {
        throw new Error(
          "AWS create requires EXEBOX_AWS_CREATE_HELPER (prints JSON {ip}) or dry-run",
        );
      }
      void http;
      const ip = await runHelper(helper, { env, params, shared });
      return {
        ip,
        providerMeta: {
          region: params.region ?? env.AWS_DEFAULT_REGION,
          instance_type: params.instance_type,
        },
        sshUser: "ubuntu",
        machineClass: "vps",
      };
    },
    http,
  );
}

export function azureAdapter(
  cfg: ProvisionerConfig,
  http: HttpFn = fetch,
): ProviderAdapter {
  return cloudAdapter(
    cfg,
    "azure",
    "Azure",
    [
      "AZURE_TENANT_ID",
      "AZURE_CLIENT_ID",
      "AZURE_CLIENT_SECRET",
      "AZURE_SUBSCRIPTION_ID",
    ],
    [
      {
        id: "region",
        label: "Region",
        type: "string",
        required: true,
        default: "eastus",
      },
      {
        id: "size",
        label: "VM size",
        type: "string",
        required: true,
        default: "Standard_D2s_v5",
      },
      {
        id: "image",
        label: "Image URN (optional)",
        type: "string",
        required: false,
      },
    ],
    async (env, params, shared) => {
      const helper = process.env.EXEBOX_AZURE_CREATE_HELPER?.trim();
      if (!helper) {
        throw new Error(
          "Azure create requires EXEBOX_AZURE_CREATE_HELPER (prints JSON {ip}) or dry-run",
        );
      }
      void http;
      const ip = await runHelper(helper, { env, params, shared });
      return {
        ip,
        providerMeta: {
          region: params.region,
          size: params.size,
          subscription: env.AZURE_SUBSCRIPTION_ID,
        },
        sshUser: "exebox",
        machineClass: "vps",
      };
    },
    http,
  );
}

function runHelper(
  helper: string,
  payload: unknown,
): Promise<string> {
  return new Promise((resolve, reject) => {
    import("node:child_process").then(({ spawn }) => {
      const child = spawn(helper, [], {
        env: process.env,
        stdio: ["pipe", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => {
        out += String(d);
      });
      child.stderr.on("data", (d) => {
        err += String(d);
      });
      child.on("close", (code) => {
        if (code !== 0) {
          reject(new Error(`helper failed: ${err || code}`));
          return;
        }
        try {
          const parsed = JSON.parse(out) as { ip?: string };
          if (!parsed.ip) reject(new Error("helper missing ip"));
          else resolve(parsed.ip);
        } catch (e) {
          reject(e);
        }
      });
      child.stdin.write(JSON.stringify(payload));
      child.stdin.end();
    });
  });
}

/** Prefer a single OCI adapter that selects tenancy in the form. */
export function ociUnifiedAdapter(
  cfg: ProvisionerConfig,
  http: HttpFn = fetch,
): ProviderAdapter {
  const base = ociAdapter(cfg, "a", http);
  return {
    ...base,
    id: "oci",
    label: "OCI",
    credentialStatus: () => {
      const a = requireCreds(cfg, "oci-a", [
        "OCI_TENANCY_OCID",
        "OCI_USER_OCID",
        "OCI_FINGERPRINT",
        "OCI_REGION",
      ]);
      const b = requireCreds(cfg, "oci-b", [
        "OCI_TENANCY_OCID",
        "OCI_USER_OCID",
        "OCI_FINGERPRINT",
        "OCI_REGION",
      ]);
      return a || b ? "ok" : "missing";
    },
  };
}
