"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  PageFrame,
  PageHeader,
} from "@/components/dashboard/sections";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type Role = { roleId: number; name: string; isAdmin?: boolean };
type User = {
  id: string;
  email?: string;
  username?: string;
  name?: string;
  roleName?: string;
};
type Invitation = { email?: string; expiresAt?: number | string };

export function MembersPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [mailConfigured, setMailConfigured] = useState(false);
  const [configured, setConfigured] = useState(true);
  const [email, setEmail] = useState("");
  const [roleId, setRoleId] = useState<number | "">("");
  const [validHours, setValidHours] = useState(72);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [emailSent, setEmailSent] = useState<boolean | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const refresh = useCallback(async () => {
    const res = await fetch("/api/members");
    const data = (await res.json()) as {
      configured?: boolean;
      mailConfigured?: boolean;
      users?: User[];
      invitations?: Invitation[];
      roles?: Role[];
      error?: string;
    };
    if (res.status === 503) {
      setConfigured(false);
      setError(data.error || "Pangolin API not configured");
      return;
    }
    if (!res.ok) throw new Error(data.error || "Failed to load members");
    setConfigured(true);
    setUsers(data.users ?? []);
    setInvitations(data.invitations ?? []);
    setRoles(data.roles ?? []);
    setMailConfigured(Boolean(data.mailConfigured));
    const preferred =
      data.roles?.find(
        (r) => r.name.toLowerCase() === "member" && !r.isAdmin,
      ) ?? data.roles?.find((r) => !r.isAdmin) ?? data.roles?.[0];
    if (preferred) setRoleId(preferred.roleId);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/members");
        const data = (await res.json()) as {
          configured?: boolean;
          mailConfigured?: boolean;
          users?: User[];
          invitations?: Invitation[];
          roles?: Role[];
          error?: string;
        };
        if (cancelled) return;
        if (res.status === 503) {
          setConfigured(false);
          setError(data.error || "Pangolin API not configured");
          return;
        }
        if (!res.ok) throw new Error(data.error || "Failed to load members");
        setConfigured(true);
        setUsers(data.users ?? []);
        setInvitations(data.invitations ?? []);
        setRoles(data.roles ?? []);
        setMailConfigured(Boolean(data.mailConfigured));
        const preferred =
          data.roles?.find(
            (r) => r.name.toLowerCase() === "member" && !r.isAdmin,
          ) ?? data.roles?.find((r) => !r.isAdmin) ?? data.roles?.[0];
        if (preferred) setRoleId(preferred.roleId);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function onInvite(e: React.FormEvent) {
    e.preventDefault();
    if (roleId === "") return;
    setBusy(true);
    setError(null);
    setInviteLink(null);
    setEmailSent(null);
    setEmailError(null);
    setCopied(false);
    try {
      const res = await fetch("/api/members/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          roleId,
          validHours,
        }),
      });
      const data = (await res.json()) as {
        inviteLink?: string;
        emailSent?: boolean;
        emailError?: string;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Invite failed");
      setInviteLink(data.inviteLink ?? null);
      setEmailSent(data.emailSent ?? false);
      setEmailError(data.emailError ?? null);
      setEmail("");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function copyLink() {
    if (!inviteLink) return;
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <PageFrame>
      <PageHeader
        title="Members"
        description="Invite operators via Pangolin. Exebox emails the invite link when Mail is configured."
        error={error}
      />

      {!configured ? (
        <p className="text-sm text-muted">
          Set <code className="font-mono text-xs">PANGOLIN_API_KEY</code> and{" "}
          <code className="font-mono text-xs">PANGOLIN_ORG_ID</code> in{" "}
          <code className="font-mono text-xs">web.env</code>.
        </p>
      ) : (
        <>
          <section className="flex flex-col gap-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-medium uppercase tracking-wider text-muted">
                Invite
              </h2>
              {!mailConfigured ? (
                <p className="text-xs text-muted">
                  Email off —{" "}
                  <Link
                    href="/settings/mail"
                    className="underline underline-offset-2 hover:text-foreground"
                  >
                    configure Mail
                  </Link>{" "}
                  to send automatically.
                </p>
              ) : (
                <p className="text-xs text-muted">Mail provider ready</p>
              )}
            </div>
            <form
              onSubmit={onInvite}
              className="flex max-w-md flex-col gap-3 border-y border-border py-4"
            >
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="invite-email">Email</Label>
                <Input
                  id="invite-email"
                  type="email"
                  required
                  value={email}
                  disabled={busy}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="invite-role">Role</Label>
                <Select
                  value={roleId === "" ? undefined : String(roleId)}
                  onValueChange={(v) => setRoleId(Number(v))}
                  disabled={busy || roles.length === 0}
                >
                  <SelectTrigger
                    id="invite-role"
                    className="w-full"
                    aria-label="Invite role"
                  >
                    <SelectValue
                      placeholder={roles.length === 0 ? "No roles" : "Select role"}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {roles.map((r) => (
                      <SelectItem key={r.roleId} value={String(r.roleId)}>
                        {r.name}
                        {r.isAdmin ? " (admin)" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="invite-hours">Valid hours</Label>
                <Input
                  id="invite-hours"
                  type="number"
                  min={1}
                  max={168}
                  value={validHours}
                  disabled={busy}
                  onChange={(e) => setValidHours(Number(e.target.value) || 72)}
                />
              </div>
              <Button type="submit" disabled={busy || roleId === ""}>
                {busy ? "Inviting…" : "Create invite"}
              </Button>
            </form>

            {inviteLink ? (
              <div className="flex max-w-xl flex-col gap-2 border border-border p-4">
                <p className="text-sm text-foreground">
                  {emailSent
                    ? "Invite created and email sent."
                    : "Invite created. Copy the link to share."}
                </p>
                {emailError ? (
                  <p className="text-xs text-muted">Email: {emailError}</p>
                ) : null}
                <code className="break-all font-mono text-xs text-muted">
                  {inviteLink}
                </code>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-fit"
                  onClick={copyLink}
                >
                  {copied ? "Copied" : "Copy link"}
                </Button>
              </div>
            ) : null}
          </section>

          <section className="flex flex-col gap-4">
            <h2 className="text-sm font-medium uppercase tracking-wider text-muted">
              Members
            </h2>
            {users.length === 0 ? (
              <p className="text-sm text-muted">No org users yet.</p>
            ) : (
              <ul className="divide-y divide-border border-y border-border">
                {users.map((u) => (
                  <li key={u.id} className="py-3">
                    <p className="font-medium text-foreground">
                      {u.email || u.username || u.name || u.id}
                    </p>
                    <p className="text-xs text-muted">
                      {[u.roleName, u.username && u.email ? u.username : null]
                        .filter(Boolean)
                        .join(" · ") || u.id}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {invitations.length > 0 ? (
            <section className="flex flex-col gap-4">
              <h2 className="text-sm font-medium uppercase tracking-wider text-muted">
                Pending invitations
              </h2>
              <ul className="divide-y divide-border border-y border-border">
                {invitations.map((inv, i) => (
                  <li key={`${inv.email ?? "inv"}-${i}`} className="py-3">
                    <p className="font-medium text-foreground">
                      {inv.email ?? "Unknown"}
                    </p>
                    {inv.expiresAt ? (
                      <p className="text-xs text-muted">
                        Expires {String(inv.expiresAt)}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </PageFrame>
  );
}
