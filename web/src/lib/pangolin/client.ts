/**
 * Pangolin Integration API client for org users / invites / roles.
 * Env: PANGOLIN_API_BASE, PANGOLIN_API_KEY, PANGOLIN_ORG_ID
 */

export type PangolinRole = {
  roleId: number;
  name: string;
  description?: string;
  isAdmin?: boolean;
  isSuperAdmin?: boolean;
};

export type PangolinUser = {
  id: string;
  email?: string;
  username?: string;
  name?: string;
  roleId?: number;
  roleName?: string;
};

export type PangolinInvitation = {
  inviteId?: string;
  email?: string;
  expiresAt?: number | string;
  roleId?: number;
};

function pangolinConfig(): {
  base: string;
  key: string;
  orgId: string;
} {
  const base = (
    process.env.PANGOLIN_API_BASE?.trim() || "https://api.exebox.dev/v1"
  ).replace(/\/$/, "");
  const key = process.env.PANGOLIN_API_KEY?.trim() || "";
  const orgId = process.env.PANGOLIN_ORG_ID?.trim() || "";
  if (!key) throw new Error("PANGOLIN_API_KEY is not configured");
  if (!orgId) throw new Error("PANGOLIN_ORG_ID is not configured");
  return { base, key, orgId };
}

async function pangolinFetch<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const { base, key } = pangolinConfig();
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const raw = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    throw new Error(`Pangolin invalid JSON (${res.status}): ${raw.slice(0, 200)}`);
  }
  if (!res.ok || json.error === true) {
    const msg =
      (typeof json.message === "string" && json.message) ||
      (typeof json.error === "string" && json.error) ||
      `Pangolin request failed (${res.status})`;
    throw new Error(msg);
  }
  return json as T;
}

function unwrapData<T>(json: Record<string, unknown>): T {
  if (json.data !== undefined) return json.data as T;
  return json as T;
}

export function pangolinConfigured(): boolean {
  return Boolean(
    process.env.PANGOLIN_API_KEY?.trim() &&
      process.env.PANGOLIN_ORG_ID?.trim(),
  );
}

export async function listOrgUsers(): Promise<PangolinUser[]> {
  const { orgId } = pangolinConfig();
  const json = await pangolinFetch<Record<string, unknown>>(
    "GET",
    `/org/${encodeURIComponent(orgId)}/users`,
  );
  const data = unwrapData<Record<string, unknown> | PangolinUser[]>(json);
  const users = Array.isArray(data)
    ? data
    : ((data as { users?: PangolinUser[] }).users ?? []);
  return users.map((u) => ({
    id: String(u.id ?? (u as { userId?: string }).userId ?? ""),
    email: u.email,
    username: u.username,
    name: u.name,
    roleId: u.roleId,
    roleName: u.roleName,
  }));
}

export async function listOrgRoles(): Promise<PangolinRole[]> {
  const { orgId } = pangolinConfig();
  const json = await pangolinFetch<Record<string, unknown>>(
    "GET",
    `/org/${encodeURIComponent(orgId)}/roles`,
  );
  const data = unwrapData<Record<string, unknown> | PangolinRole[]>(json);
  const roles = Array.isArray(data)
    ? data
    : ((data as { roles?: PangolinRole[] }).roles ?? []);
  return roles.map((r) => ({
    roleId: Number(r.roleId),
    name: String(r.name ?? ""),
    description: r.description,
    isAdmin: Boolean(r.isAdmin),
    isSuperAdmin: Boolean(r.isSuperAdmin),
  }));
}

export async function listOrgInvitations(): Promise<PangolinInvitation[]> {
  const { orgId } = pangolinConfig();
  try {
    const json = await pangolinFetch<Record<string, unknown>>(
      "GET",
      `/org/${encodeURIComponent(orgId)}/invitations`,
    );
    const data = unwrapData<Record<string, unknown> | PangolinInvitation[]>(
      json,
    );
    const invites = Array.isArray(data)
      ? data
      : ((data as { invitations?: PangolinInvitation[] }).invitations ??
        (data as { invites?: PangolinInvitation[] }).invites ??
        []);
    return invites;
  } catch {
    return [];
  }
}

export async function createOrgInvite(input: {
  email: string;
  roleId: number;
  validHours?: number;
}): Promise<{ inviteLink: string; expiresAt?: number | string }> {
  const { orgId } = pangolinConfig();
  const validHours = input.validHours ?? 72;
  const json = await pangolinFetch<Record<string, unknown>>(
    "POST",
    `/org/${encodeURIComponent(orgId)}/create-invite`,
    {
      email: input.email.trim().toLowerCase(),
      roleId: input.roleId,
      validHours,
      sendEmail: false,
    },
  );
  const data = unwrapData<{
    inviteLink?: string;
    expiresAt?: number | string;
  }>(json);
  const inviteLink = data.inviteLink;
  if (!inviteLink) {
    throw new Error("Pangolin did not return inviteLink");
  }
  return { inviteLink, expiresAt: data.expiresAt };
}
