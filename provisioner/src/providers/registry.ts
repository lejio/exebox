import type { ProvisionerConfig } from "../config.js";
import {
  awsAdapter,
  azureAdapter,
  contaboAdapter,
  gcpAdapter,
  ociUnifiedAdapter,
} from "./cloud.js";
import { bareMetalAdapter, customAdapter } from "./custom.js";
import type { ProviderAdapter, ProviderPublic } from "./types.js";

export function buildRegistry(cfg: ProvisionerConfig): ProviderAdapter[] {
  return [
    customAdapter(),
    bareMetalAdapter(),
    contaboAdapter(cfg),
    ociUnifiedAdapter(cfg),
    gcpAdapter(cfg),
    awsAdapter(cfg),
    azureAdapter(cfg),
  ];
}

export function listProviders(adapters: ProviderAdapter[]): ProviderPublic[] {
  return adapters.map((a) => ({
    id: a.id,
    label: a.label,
    capabilities: a.capabilities,
    credentialStatus: a.credentialStatus(),
    formSchema: a.formSchema,
  }));
}

export function getAdapter(
  adapters: ProviderAdapter[],
  id: string,
): ProviderAdapter {
  const a = adapters.find((x) => x.id === id);
  if (!a) throw new Error(`Unknown provider: ${id}`);
  return a;
}
