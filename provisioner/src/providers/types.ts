/** Provider adapter contract for the Exebox hub provisioner. */

export type FieldType = "string" | "select" | "secret" | "number";

export type FormField = {
  id: string;
  label: string;
  type: FieldType;
  required?: boolean;
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  default?: string | number;
};

export type ProviderCapabilities = {
  create: boolean;
};

export type CredentialStatus = "ok" | "missing";

export type CreateOrResolveResult = {
  ip: string;
  providerMeta?: Record<string, unknown>;
  sshUser?: string;
  machineClass?: "vps" | "dedicated" | "bare_metal";
};

export type ProviderAdapter = {
  id: string;
  label: string;
  capabilities: ProviderCapabilities;
  formSchema: FormField[];
  credentialStatus: () => CredentialStatus;
  createOrResolve: (
    params: Record<string, unknown>,
    shared: SharedJobFields,
  ) => Promise<CreateOrResolveResult>;
};

export type SharedJobFields = {
  name: string;
  role: "hub" | "worker" | "utility";
  arch: "amd64" | "arm64";
  machineClass?: "vps" | "dedicated" | "bare_metal";
  sshUser?: string;
};

export type ProviderPublic = {
  id: string;
  label: string;
  capabilities: ProviderCapabilities;
  credentialStatus: CredentialStatus;
  formSchema: FormField[];
};

export type FleetHost = {
  name: string;
  ip: string;
  role: string;
  arch: string;
  machine_class: string;
  provider: string;
  provider_meta: Record<string, unknown>;
  proxy_port: number;
  ssh_user: string;
};

export type FleetRegistry = {
  hosts: FleetHost[];
  next_proxy_port: number;
};

export type JobStep =
  | "create"
  | "register"
  | "base"
  | "newt"
  | "incus"
  | "dashboard_merge";

export type JobStepState = {
  id: JobStep;
  status: "pending" | "running" | "ok" | "error" | "skipped";
  error?: string;
  startedAt?: string;
  finishedAt?: string;
};

export type ProvisionJob = {
  id: string;
  status: "queued" | "running" | "ok" | "error";
  provider: string;
  shared: SharedJobFields;
  params: Record<string, unknown>;
  steps: JobStepState[];
  error?: string;
  createdAt: string;
  updatedAt: string;
  result?: {
    ip?: string;
    proxyPort?: number;
    hostName?: string;
  };
};
