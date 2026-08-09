"use client";

import { useCallback, useEffect, useState } from "react";
import {
  PageFrame,
  PageHeader,
} from "@/components/dashboard/sections";
import { Button } from "@/components/ui/button";

type AuditEvent = {
  id: number;
  ts: number;
  kind: string;
  subject: string | null;
  payload: Record<string, unknown> | null;
};

function formatKind(kind: string): string {
  return kind.replace(/\./g, " · ");
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "medium",
    });
  } catch {
    return String(ts);
  }
}

export function ActivityPage() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/events?limit=100");
      const data = (await res.json()) as {
        events?: AuditEvent[];
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Failed to load activity");
      setEvents(data.events ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/events?limit=100");
        const data = (await res.json()) as {
          events?: AuditEvent[];
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) throw new Error(data.error || "Failed to load activity");
        setEvents(data.events ?? []);
        setError(null);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <PageFrame>
      <PageHeader
        title="Activity"
        description="Recent ops events from the hub (groups, workers, jobs, mail)."
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void refresh()}
          >
            Refresh
          </Button>
        }
      />
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {events.length === 0 && !error ? (
        <p className="text-sm text-muted">No events yet.</p>
      ) : (
        <ul className="divide-y divide-border border border-border">
          {events.map((ev) => (
            <li
              key={ev.id}
              className="flex flex-col gap-0.5 px-3 py-2.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">
                  {formatKind(ev.kind)}
                  {ev.subject ? (
                    <span className="ml-2 font-normal text-muted">
                      {ev.subject}
                    </span>
                  ) : null}
                </p>
                {ev.payload && Object.keys(ev.payload).length > 0 ? (
                  <p className="truncate font-mono text-xs text-muted">
                    {JSON.stringify(ev.payload)}
                  </p>
                ) : null}
              </div>
              <time
                className="shrink-0 text-xs text-muted"
                dateTime={new Date(ev.ts).toISOString()}
              >
                {formatTime(ev.ts)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </PageFrame>
  );
}
