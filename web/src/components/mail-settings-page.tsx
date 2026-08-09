"use client";

import { useEffect, useState } from "react";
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
import type { MailConfigPublic } from "@/lib/provisioner/client";

export function MailSettingsPage() {
  const [mail, setMail] = useState<MailConfigPublic | null>(null);
  const [provider, setProvider] = useState<"none" | "resend">("none");
  const [apiKey, setApiKey] = useState("");
  const [from, setFrom] = useState("");
  const [replyTo, setReplyTo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/settings/mail");
        const data = (await res.json()) as {
          mail?: MailConfigPublic;
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) throw new Error(data.error || "Failed to load mail settings");
        const m = data.mail!;
        setMail(m);
        setProvider(m.provider);
        setFrom(m.from);
        setReplyTo(m.replyTo);
        setApiKey("");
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

  async function onSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const body: Record<string, unknown> = {
        provider,
        from: from.trim() || null,
        replyTo: replyTo.trim() || null,
      };
      if (apiKey.trim()) body.apiKey = apiKey.trim();
      else if (provider === "none") body.apiKey = null;

      const res = await fetch("/api/settings/mail", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as {
        mail?: MailConfigPublic;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Failed to save");
      setMail(data.mail ?? null);
      setApiKey("");
      setSaved(true);
      if (data.mail) {
        setProvider(data.mail.provider);
        setFrom(data.mail.from);
        setReplyTo(data.mail.replyTo);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <PageFrame>
      <PageHeader
        title="Mail"
        description="Third-party email for member invitations (Resend). Pangolin only creates the invite link."
        error={error}
      />

      <form
        onSubmit={onSave}
        className="flex max-w-md flex-col gap-4 border-y border-border py-6"
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="mail-provider">Provider</Label>
          <Select
            value={provider}
            onValueChange={(v) =>
              setProvider(v === "resend" ? "resend" : "none")
            }
            disabled={busy}
          >
            <SelectTrigger id="mail-provider" className="w-full" aria-label="Mail provider">
              <SelectValue placeholder="Select provider" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">None (copy invite links only)</SelectItem>
              <SelectItem value="resend">Resend</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {provider === "resend" ? (
          <>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mail-key">API key</Label>
              <Input
                id="mail-key"
                type="password"
                autoComplete="off"
                placeholder={
                  mail?.apiKeyConfigured
                    ? `Configured (…${mail.apiKeyLast4}) — leave blank to keep`
                    : "re_…"
                }
                value={apiKey}
                disabled={busy}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mail-from">From</Label>
              <Input
                id="mail-from"
                placeholder="ExeBox <noreply@exebox.dev>"
                value={from}
                disabled={busy}
                onChange={(e) => setFrom(e.target.value)}
                required
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mail-reply">Reply-to (optional)</Label>
              <Input
                id="mail-reply"
                value={replyTo}
                disabled={busy}
                onChange={(e) => setReplyTo(e.target.value)}
              />
            </div>
          </>
        ) : null}

        {saved ? (
          <p className="text-sm text-muted">Saved.</p>
        ) : null}

        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </form>
    </PageFrame>
  );
}
