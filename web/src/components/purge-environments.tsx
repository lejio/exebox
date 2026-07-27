"use client";

import { useState } from "react";
import { Trash } from "@phosphor-icons/react";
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
import type { EnvironmentSnapshot } from "@/lib/incus/types";

type PurgeTarget =
  | { kind: "one"; env: EnvironmentSnapshot }
  | { kind: "all"; environments: EnvironmentSnapshot[] };

export function PurgeAllButton({
  environments,
}: {
  environments: EnvironmentSnapshot[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={environments.length === 0}
        onClick={() => setOpen(true)}
      >
        <Trash size={14} weight="bold" />
        Purge all
      </Button>
      <PurgeDialog
        open={open}
        onOpenChange={setOpen}
        target={
          open ? { kind: "all", environments } : null
        }
      />
    </>
  );
}

export function PurgeOneButton({ env }: { env: EnvironmentSnapshot }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex shrink-0 text-muted hover:text-foreground"
        aria-label={`Purge ${env.name}`}
      >
        <Trash size={14} weight="bold" />
      </button>
      <PurgeDialog
        open={open}
        onOpenChange={setOpen}
        target={open ? { kind: "one", env } : null}
      />
    </>
  );
}

function PurgeDialog({
  open,
  onOpenChange,
  target,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: PurgeTarget | null;
}) {
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isAll = target?.kind === "all";
  const count = isAll ? target.environments.length : target ? 1 : 0;
  const confirmWord = isAll ? "purge" : target?.kind === "one" ? target.env.name : "";
  const confirmMatches = Boolean(
    target && confirm.trim() === confirmWord,
  );

  async function onPurge() {
    if (!target || !confirmMatches || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (target.kind === "one") {
        const res = await fetch(
          `/api/environments/${encodeURIComponent(target.env.name)}`,
          { method: "DELETE" },
        );
        const data = (await res.json()) as { error?: string };
        if (!res.ok) throw new Error(data.error || "Failed to purge");
      } else {
        const res = await fetch("/api/environments/purge", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            confirm: "purge",
            names: target.environments.map((e) => e.name),
          }),
        });
        const data = (await res.json()) as {
          error?: string;
          purged?: number;
          failed?: number;
        };
        if (!res.ok) throw new Error(data.error || "Failed to purge");
        if (data.failed && data.failed > 0) {
          throw new Error(data.error || `${data.failed} purge(s) failed`);
        }
      }
      onOpenChange(false);
      setConfirm("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        onOpenChange(next);
        if (!next) {
          setConfirm("");
          setError(null);
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isAll ? "Purge all environments" : "Purge environment"}
          </DialogTitle>
          <DialogDescription>
            {isAll
              ? `Force-stop and delete ${count} Incus instance${count === 1 ? "" : "s"}. This matches \`exebox down\` and cannot be undone.`
              : target?.kind === "one"
                ? `Force-stop and delete "${target.env.name}" (${target.env.instanceId}) on ${target.env.worker}. Cannot be undone.`
                : null}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="purge-confirm">
            Type{" "}
            <span className="font-mono text-foreground">{confirmWord}</span> to
            confirm
          </Label>
          <Input
            id="purge-confirm"
            autoComplete="off"
            spellCheck={false}
            placeholder={confirmWord}
            value={confirm}
            disabled={busy}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </div>

        {error ? <p className="text-sm text-muted">{error}</p> : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={busy || !confirmMatches}
            onClick={onPurge}
          >
            {busy ? "Purging…" : isAll ? "Purge all" : "Purge"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
