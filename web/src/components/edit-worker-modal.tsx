"use client";

import { useEffect, useState } from "react";
import type { WorkerSnapshot } from "@/lib/incus/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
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
import { Textarea } from "@/components/ui/textarea";

type Props = {
  worker: WorkerSnapshot | null;
  open: boolean;
  onClose: () => void;
};

export function EditWorkerModal({ worker, open, onClose }: Props) {
  // Keep last worker while the close animation runs (parent may clear later).
  const [displayWorker, setDisplayWorker] = useState(worker);
  if (worker != null && worker !== displayWorker) {
    setDisplayWorker(worker);
  }

  const [label, setLabel] = useState("");
  const [notes, setNotes] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [groupId, setGroupId] = useState("");
  const [groups, setGroups] = useState<{ id: string; name: string }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [removing, setRemoving] = useState(false);
  const [formKey, setFormKey] = useState<{ open: boolean; name: string | null }>(
    { open: false, name: null },
  );

  const seedName = worker?.name ?? null;
  if (
    open &&
    seedName &&
    (!formKey.open || formKey.name !== seedName)
  ) {
    setFormKey({ open: true, name: seedName });
    setLabel(worker!.label === worker!.name ? "" : worker!.label);
    setNotes(worker!.notes ?? "");
    setEnabled(worker!.enabled);
    setGroupId(worker!.groupId ?? "");
    setError(null);
    setConfirmingRemove(false);
    setConfirmName("");
  } else if (!open && formKey.open) {
    setFormKey({ open: false, name: null });
  }

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/groups");
        if (!res.ok) return;
        const data = (await res.json()) as {
          groups?: { id: string; name: string }[];
        };
        if (!cancelled) setGroups(data.groups ?? []);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  const busy = submitting || removing;
  const active = displayWorker;
  const confirmMatches = Boolean(
    active && confirmName.trim() === active.name,
  );

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!active || confirmingRemove) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/workers/${encodeURIComponent(active.name)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            label: label.trim() || null,
            notes: notes.trim() || null,
            enabled,
            groupId: groupId.trim() || null,
          }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Failed to save");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function onRemove() {
    if (!active || !confirmMatches) return;
    setRemoving(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/workers/${encodeURIComponent(active.name)}`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ confirmName: confirmName.trim() }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error || "Failed to remove");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRemoving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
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
          <DialogTitle>Edit worker</DialogTitle>
          <DialogDescription>
            Change the display name and notes. Inventory hostname stays{" "}
            <span className="font-mono text-foreground">
              {active?.name ?? "—"}
            </span>
            .
          </DialogDescription>
        </DialogHeader>

        {active ? (
          <form className="flex flex-col gap-4" onSubmit={onSubmit}>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="worker-label">Display name</Label>
              <Input
                id="worker-label"
                maxLength={64}
                placeholder={active.name}
                value={label}
                disabled={busy || confirmingRemove}
                onChange={(e) => setLabel(e.target.value)}
              />
              <p className="text-xs text-muted">
                Leave blank to use the inventory hostname.
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="worker-notes">Notes</Label>
              <Textarea
                id="worker-notes"
                maxLength={500}
                rows={3}
                placeholder="Optional operator notes"
                value={notes}
                disabled={busy || confirmingRemove}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-3.5 accent-foreground"
                checked={enabled}
                disabled={busy || confirmingRemove}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              <span>
                <span className="text-foreground">Enabled</span>
                <span className="mt-0.5 block text-xs text-muted">
                  When off, the dashboard skips Incus polling for this worker.
                </span>
              </span>
            </label>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="worker-group">Group</Label>
              <Select
                value={groupId || "ungrouped"}
                onValueChange={(v) =>
                  setGroupId(!v || v === "ungrouped" ? "" : v)
                }
                disabled={busy || confirmingRemove}
              >
                <SelectTrigger id="worker-group" className="w-full" aria-label="Worker group">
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
            </div>

            <Separator />
            <div className="flex flex-col gap-3">
              <div>
                <p className="text-sm text-foreground">Remove worker</p>
                <p className="mt-1 text-xs text-muted">
                  {active.removable
                    ? "Drops this host from the fleet registry and frees its Incus proxy port. Does not destroy the machine."
                    : "Removes this host from the dashboard workers list. Does not destroy the machine."}
                </p>
              </div>
              {confirmingRemove ? (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="confirm-name">
                    Type{" "}
                    <span className="font-mono text-foreground">
                      {active.name}
                    </span>{" "}
                    to confirm
                  </Label>
                  <Input
                    id="confirm-name"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={active.name}
                    value={confirmName}
                    disabled={removing}
                    onChange={(e) => setConfirmName(e.target.value)}
                  />
                </div>
              ) : null}
            </div>

            {error ? <p className="text-sm text-muted">{error}</p> : null}

            <DialogFooter className="flex-col gap-2 sm:flex-row sm:justify-between">
              {confirmingRemove ? (
                <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={removing}
                    onClick={() => {
                      setConfirmingRemove(false);
                      setConfirmName("");
                      setError(null);
                    }}
                  >
                    Back
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={removing || !confirmMatches}
                    onClick={onRemove}
                  >
                    {removing ? "Removing…" : "Remove worker"}
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => {
                    setConfirmingRemove(true);
                    setError(null);
                  }}
                >
                  Remove worker
                </Button>
              )}
              {!confirmingRemove ? (
                <div className="flex w-full gap-2 sm:w-auto sm:justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={onClose}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" disabled={busy}>
                    {submitting ? "Saving…" : "Save"}
                  </Button>
                </div>
              ) : null}
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
