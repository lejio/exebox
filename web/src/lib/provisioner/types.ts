export type FormField = {
  id: string;
  label: string;
  type: "string" | "select" | "secret" | "number";
  required?: boolean;
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  default?: string | number;
};

export type ProviderInfo = {
  id: string;
  label: string;
  capabilities: { create: boolean };
  credentialStatus: "ok" | "missing";
  formSchema: FormField[];
};

export type JobStepState = {
  id: string;
  status: "pending" | "running" | "ok" | "error" | "skipped";
  error?: string;
};

export type ProvisionJob = {
  id: string;
  status: "queued" | "running" | "ok" | "error";
  provider: string;
  shared: {
    name: string;
    role: string;
    arch: string;
  };
  params: Record<string, unknown>;
  steps: JobStepState[];
  error?: string;
  result?: {
    ip?: string;
    proxyPort?: number;
    hostName?: string;
  };
};
