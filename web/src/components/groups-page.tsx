"use client";

import { useCallback, useEffect, useState } from "react";
import { useDashboardStream } from "@/hooks/use-dashboard-stream";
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
import type { ComputeGroup } from "@/components/shell/group-filter-select";

export function GroupsPage() {
  const { workers } = useDashboardStream();
  const [groups, setGroups] = useState<ComputeGroup[]>([]);
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [assigning, setAssigning] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const res = await fetch("/api/groups");
    const data = (await res.json()) as {
      groups?: ComputeGroup[];
      error?: string;
    };
    if (!res.ok) throw new Error(data.error || "Failed to load groups");
    setGroups(data.groups ?? []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/groups");
        const data = (await res.json()) as {
          groups?: ComputeGroup[];
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) throw new Error(data.error || "Failed to load groups");
        setGroups(data.groups ?? []);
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

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          notes: notes.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Failed to create");
      setName("");
      setNotes("");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(id: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Failed to delete");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function assignWorker(workerName: string, groupId: string | null) {
    setAssigning(workerName);
    setError(null);
    try {
      const res = await fetch(
        `/api/workers/${encodeURIComponent(workerName)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ groupId }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Failed to assign");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAssigning(null);
    }
  }

  return (
    <PageFrame>
      <PageHeader
        title="Groups"
        description="Named compute groups for filtering machines and pool capacity."
        error={error}
      />

      <section className="flex flex-col gap-4">
        <h2 className="text-sm font-medium uppercase tracking-wider text-muted">
          Create group
        </h2>
        <form
          onSubmit={onCreate}
          className="flex max-w-md flex-col gap-3 border-y border-border py-4"
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="group-name">Name</Label>
            <Input
              id="group-name"
              maxLength={64}
              value={name}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="group-notes">Notes</Label>
            <Input
              id="group-notes"
              maxLength={500}
              value={notes}
              disabled={busy}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={busy || !name.trim()}>
            {busy ? "Saving…" : "Create"}
          </Button>
        </form>
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-sm font-medium uppercase tracking-wider text-muted">
          Groups
        </h2>
        {groups.length === 0 ? (
          <p className="text-sm text-muted">No groups yet.</p>
        ) : (
          <ul className="divide-y divide-border border-y border-border">
            {groups.map((g) => {
              const count = workers.filter((w) => w.groupId === g.id).length;
              return (
                <li
                  key={g.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-foreground">{g.name}</p>
                    <p className="text-xs text-muted">
                      {count} machine{count === 1 ? "" : "s"}
                      {g.notes ? ` · ${g.notes}` : ""}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => onDelete(g.id)}
                  >
                    Delete
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="text-sm font-medium uppercase tracking-wider text-muted">
          Assign machines
        </h2>
        {workers.length === 0 ? (
          <p className="text-sm text-muted">No machines to assign.</p>
        ) : (
          <ul className="divide-y divide-border border-y border-border">
            {workers.map((w) => (
              <li
                key={w.name}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{w.label}</p>
                  <p className="text-xs text-muted">{w.name}</p>
                </div>
                <Select
                  value={w.groupId || "ungrouped"}
                  onValueChange={(v) => {
                    void assignWorker(
                      w.name,
                      !v || v === "ungrouped" ? null : v,
                    );
                  }}
                  disabled={assigning === w.name}
                >
                  <SelectTrigger
                    className="h-8 w-[11rem]"
                    aria-label={`Group for ${w.label}`}
                  >
                    <SelectValue placeholder="Ungrouped" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ungrouped">Ungrouped</SelectItem>
                    {groups.map((g) => (
                      <SelectItem key={g.id} value={g.id}>
                        {g.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </li>
            ))}
          </ul>
        )}
      </section>
    </PageFrame>
  );
}
