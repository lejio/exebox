"use client";

import { useEffect, useMemo, useState } from "react";
import { Plus } from "@phosphor-icons/react";
import { ARCH_OPTIONS } from "@/lib/arch";
import type {
  FormField,
  ProvisionJob,
  ProviderInfo,
} from "@/lib/provisioner/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";

const SHARED_DEFAULTS = {
  name: "",
  role: "worker",
  arch: "amd64",
};

/** Workers “Add” control — shadcn Dialog + form primitives. */
export function AddServer() {
  const [open, setOpen] = useState(false);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [providerId, setProviderId] = useState("custom");
  const [shared, setShared] = useState(SHARED_DEFAULTS);
  const [params, setParams] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [job, setJob] = useState<ProvisionJob | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const selected = useMemo(
    () => providers.find((p) => p.id === providerId),
    [providers, providerId],
  );

  const busy =
    job?.status === "queued" || job?.status === "running" || submitting;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/providers");
        const data = (await res.json()) as {
          providers?: ProviderInfo[];
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || "Failed to load providers");
        if (cancelled) return;
        const list = data.providers ?? [];
        setProviders(list);
        setLoadError(null);
        const first =
          list.find((p) => p.id === "custom") ??
          list.find(
            (p) => p.credentialStatus === "ok" || !p.capabilities.create,
          ) ??
          list[0];
        if (first) {
          setProviderId(first.id);
          applyDefaults(first.formSchema);
        }
      } catch (e) {
        if (!cancelled) {
          setLoadError(e instanceof Error ? e.message : String(e));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!job || job.status === "ok" || job.status === "error") return;
    const t = setInterval(async () => {
      try {
        const res = await fetch(`/api/servers/jobs/${job.id}`);
        const data = (await res.json()) as {
          job?: ProvisionJob;
          error?: string;
        };
        if (data.job) setJob(data.job);
      } catch {
        /* keep polling */
      }
    }, 1500);
    return () => clearInterval(t);
  }, [job]);

  function applyDefaults(schema: FormField[]) {
    const next: Record<string, string> = {};
    for (const f of schema) {
      if (f.default !== undefined) next[f.id] = String(f.default);
    }
    setParams(next);
  }

  function openDialog() {
    setJob(null);
    setSubmitError(null);
    setShared(SHARED_DEFAULTS);
    setParams({});
    setOpen(true);
  }

  function onProviderChange(id: string) {
    setProviderId(id);
    const p = providers.find((x) => x.id === id);
    if (p) applyDefaults(p.formSchema);
  }

  function close() {
    if (!busy) setOpen(false);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError(null);
    try {
      const bodyParams: Record<string, unknown> = { ...params };
      for (const f of selected?.formSchema ?? []) {
        if (f.type === "number" && bodyParams[f.id] !== undefined) {
          bodyParams[f.id] = Number(bodyParams[f.id]);
        }
      }
      const res = await fetch("/api/servers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: providerId,
          shared,
          params: bodyParams,
        }),
      });
      const data = (await res.json()) as {
        job?: ProvisionJob;
        error?: string;
      };
      if (!res.ok || !data.job) {
        throw new Error(data.error || "Failed to start job");
      }
      setJob(data.job);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  const createDisabled =
    selected?.capabilities.create && selected.credentialStatus === "missing";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) openDialog();
        else close();
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-auto gap-1 px-0 py-0 text-xs text-muted hover:bg-transparent hover:text-foreground"
        >
          <Plus size={14} weight="bold" />
          Add
        </Button>
      </DialogTrigger>

      <DialogContent
        showClose={!busy}
        onPointerDownOutside={(e) => {
          if (busy) e.preventDefault();
        }}
        onEscapeKeyDown={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>Add</DialogTitle>
          <DialogDescription>
            Register an existing host or create cloud compute, then onboard with
            Newt and Incus.
          </DialogDescription>
        </DialogHeader>

        {loadError ? (
          <p className="text-sm text-muted">{loadError}</p>
        ) : (
          <form className="flex flex-col gap-4" onSubmit={onSubmit}>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="provider">Provider</Label>
              <Select
                value={providerId}
                onValueChange={onProviderChange}
                disabled={Boolean(job)}
              >
                <SelectTrigger id="provider">
                  <SelectValue placeholder="Select provider" />
                </SelectTrigger>
                <SelectContent>
                  {providers.map((p) => (
                    <SelectItem
                      key={p.id}
                      value={p.id}
                      disabled={
                        p.capabilities.create &&
                        p.credentialStatus === "missing"
                      }
                    >
                      {p.label}
                      {p.capabilities.create &&
                      p.credentialStatus === "missing"
                        ? " (credentials missing)"
                        : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="hostname">Hostname</Label>
              <Input
                id="hostname"
                required
                pattern="[a-z0-9][a-z0-9-]*"
                placeholder="exebox-hetzner-1"
                value={shared.name}
                disabled={Boolean(job)}
                onChange={(e) =>
                  setShared((s) => ({ ...s, name: e.target.value.trim() }))
                }
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="role">Role</Label>
                <Select
                  value={shared.role}
                  onValueChange={(role) =>
                    setShared((s) => ({ ...s, role }))
                  }
                  disabled={Boolean(job)}
                >
                  <SelectTrigger id="role">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="worker">worker</SelectItem>
                    <SelectItem value="utility">utility</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="arch">Arch</Label>
                <Select
                  value={shared.arch}
                  onValueChange={(arch) =>
                    setShared((s) => ({ ...s, arch }))
                  }
                  disabled={Boolean(job)}
                >
                  <SelectTrigger id="arch">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ARCH_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {(selected?.formSchema ?? []).map((f) => (
              <div key={f.id} className="flex flex-col gap-1.5">
                <Label htmlFor={f.id}>{f.label}</Label>
                {f.type === "select" ? (
                  <Select
                    value={params[f.id] ?? ""}
                    onValueChange={(v) =>
                      setParams((p) => ({ ...p, [f.id]: v }))
                    }
                    disabled={Boolean(job)}
                  >
                    <SelectTrigger id={f.id}>
                      <SelectValue placeholder="Select…" />
                    </SelectTrigger>
                    <SelectContent>
                      {(f.options ?? []).map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    id={f.id}
                    type={
                      f.type === "secret"
                        ? "password"
                        : f.type === "number"
                          ? "number"
                          : "text"
                    }
                    required={f.required}
                    placeholder={f.placeholder}
                    value={params[f.id] ?? ""}
                    disabled={Boolean(job)}
                    onChange={(e) =>
                      setParams((p) => ({ ...p, [f.id]: e.target.value }))
                    }
                  />
                )}
              </div>
            ))}

            {submitError ? (
              <p className="text-sm text-muted">{submitError}</p>
            ) : null}

            {job ? (
              <div className="flex flex-col gap-3">
                <Separator />
                <p className="text-xs font-medium uppercase tracking-wider text-muted">
                  Job · {job.status}
                </p>
                <ul className="flex flex-col gap-1.5 text-sm">
                  {job.steps.map((s) => (
                    <li
                      key={s.id}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="font-mono text-xs">{s.id}</span>
                      <span
                        className={cn(
                          "text-xs",
                          s.status === "ok" && "text-foreground",
                          s.status === "error" && "text-muted",
                          s.status === "running" && "text-foreground",
                          (s.status === "pending" || s.status === "skipped") &&
                            "text-muted",
                        )}
                      >
                        {s.status}
                        {s.error ? ` — ${s.error}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
                {job.error ? (
                  <p className="text-sm text-muted">{job.error}</p>
                ) : null}
                {job.status === "ok" ? (
                  <p className="text-sm">
                    Onboarded {job.result?.hostName} ({job.result?.ip}:
                    {job.result?.proxyPort}).
                  </p>
                ) : null}
              </div>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                {job?.status === "ok" || job?.status === "error"
                  ? "Close"
                  : "Cancel"}
              </Button>
              {!job ? (
                <Button
                  type="submit"
                  disabled={submitting || Boolean(createDisabled)}
                >
                  {submitting ? "Starting…" : "Add"}
                </Button>
              ) : null}
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
