/**
 * Per-sandbox Pangolin HTTP: https://<alias>.<base> → guest IPv4:port on the
 * worker Newt site. SSO disabled (public like agent.<base>).
 */
import {
  createHttpResource,
  createResourceTarget,
  deleteResource,
  listOrgDomains,
  listOrgResources,
  listOrgSites,
  listResourceTargets,
  pangolinConfigured,
  updateResource,
  updateResourceTarget,
} from "./client";
import {
  baseDomain,
  guestHttpPort,
  guestHttpsUrl,
  guestResourceName,
  isReservedGuestSubdomain,
} from "./guest-names";

export {
  RESERVED_GUEST_SUBDOMAINS,
  baseDomain,
  guestHttpPort,
  guestHttpsUrl,
  guestResourceName,
  isReservedGuestSubdomain,
} from "./guest-names";

export type GuestHttpsResult =
  | { ok: true; skipped?: boolean; url?: string; resourceId?: number }
  | { ok: false; error: string };

/** Create or update the Pangolin HTTP resource for a sandbox. */
export async function ensureGuestHttps(opts: {
  alias: string;
  workerName: string;
  guestIp: string;
  port?: number;
  domain?: string;
}): Promise<GuestHttpsResult> {
  if (!pangolinConfigured()) {
    return { ok: true, skipped: true };
  }
  const alias = opts.alias.trim();
  if (!alias) return { ok: false, error: "alias is required" };
  if (isReservedGuestSubdomain(alias)) {
    return {
      ok: false,
      error: `subdomain '${alias}' is reserved for hub services`,
    };
  }
  const guestIp = opts.guestIp.trim();
  if (!guestIp) return { ok: false, error: "guest IP is required" };

  const domain = opts.domain?.trim() || baseDomain();
  const port = opts.port ?? guestHttpPort();
  const resourceName = guestResourceName(alias);

  const domains = await listOrgDomains();
  const domainHit = domains.find((d) => d.baseDomain === domain);
  if (!domainHit?.domainId) {
    return {
      ok: false,
      error: `Pangolin domain '${domain}' not found`,
    };
  }

  const sites = await listOrgSites();
  const site = sites.find((s) => s.name === opts.workerName);
  if (!site?.siteId) {
    return {
      ok: false,
      error: `Pangolin Newt site '${opts.workerName}' not found`,
    };
  }

  const resources = await listOrgResources();
  let resource = resources.find((r) => r.name === resourceName);
  if (!resource) {
    resource = resources.find(
      (r) =>
        r.subdomain === alias ||
        r.fullDomain === `${alias}.${domain}`,
    );
  }

  if (!resource) {
    resource = await createHttpResource({
      name: resourceName,
      subdomain: alias,
      domainId: domainHit.domainId,
    });
  }

  const resourceId = resource.resourceId;
  if (!resourceId) {
    return { ok: false, error: "Pangolin did not return resourceId" };
  }

  // Public guest HTTPS (no Pangolin SSO wall).
  try {
    await updateResource(resourceId, { sso: false });
  } catch {
    // Best-effort — older Pangolin builds may reject unknown fields.
  }

  const targets = await listResourceTargets(resourceId);
  const existing = targets.find((t) => t.siteId === site.siteId) ?? targets[0];
  if (existing?.targetId) {
    const needsUpdate =
      existing.siteId !== site.siteId ||
      existing.ip !== guestIp ||
      existing.port !== port;
    if (needsUpdate) {
      await updateResourceTarget({
        targetId: existing.targetId,
        siteId: site.siteId,
        ip: guestIp,
        port,
      });
    }
  } else {
    await createResourceTarget({
      resourceId,
      siteId: site.siteId,
      ip: guestIp,
      port,
    });
  }

  return {
    ok: true,
    url: guestHttpsUrl(alias, domain),
    resourceId,
  };
}

/** Remove the Pangolin HTTP resource for a sandbox (best-effort). */
export async function deleteGuestHttps(opts: {
  alias: string;
  domain?: string;
}): Promise<GuestHttpsResult> {
  if (!pangolinConfigured()) {
    return { ok: true, skipped: true };
  }
  const alias = opts.alias.trim();
  if (!alias) return { ok: false, error: "alias is required" };
  const domain = opts.domain?.trim() || baseDomain();
  const resourceName = guestResourceName(alias);

  const resources = await listOrgResources();
  const resource = resources.find(
    (r) =>
      r.name === resourceName ||
      r.subdomain === alias ||
      r.fullDomain === `${alias}.${domain}`,
  );
  if (!resource?.resourceId) {
    return { ok: true, skipped: true };
  }
  await deleteResource(resource.resourceId);
  return { ok: true, resourceId: resource.resourceId };
}
