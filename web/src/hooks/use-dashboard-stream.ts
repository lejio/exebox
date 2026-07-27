"use client";

import { useEffect, useMemo, useState } from "react";
import type {
  DashboardSnapshot,
  EnvironmentSnapshot,
  WorkerSnapshot,
} from "@/lib/incus/types";

const HISTORY = 100;

export type Hist = Record<string, { ram: number[]; disk: number[] }>;

function pushHist(prev: Hist, workers: WorkerSnapshot[]): Hist {
  const next: Hist = { ...prev };
  for (const w of workers) {
    const cur = next[w.name] ?? { ram: [], disk: [] };
    const ram = [...cur.ram, w.memory?.usedRatio ?? 0].slice(-HISTORY);
    const disk = [...cur.disk, w.disk?.usedRatio ?? 0].slice(-HISTORY);
    next[w.name] = { ram, disk };
  }
  return next;
}

function histFromSamples(
  samples: Array<{
    worker: string;
    ramRatio: number | null;
    diskRatio: number | null;
  }>,
): Hist {
  const next: Hist = {};
  for (const s of samples) {
    const cur = next[s.worker] ?? { ram: [], disk: [] };
    cur.ram.push(s.ramRatio ?? 0);
    cur.disk.push(s.diskRatio ?? 0);
    next[s.worker] = cur;
  }
  for (const name of Object.keys(next)) {
    next[name] = {
      ram: next[name].ram.slice(-HISTORY),
      disk: next[name].disk.slice(-HISTORY),
    };
  }
  return next;
}

export function useDashboardStream() {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [hist, setHist] = useState<Hist>({});
  const [error, setError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/metrics/history?limit=100");
        if (!res.ok) return;
        const data = (await res.json()) as {
          samples?: Array<{
            worker: string;
            ramRatio: number | null;
            diskRatio: number | null;
          }>;
        };
        if (cancelled || !data.samples?.length) return;
        setHist(histFromSamples(data.samples));
      } catch {
        /* history optional */
      } finally {
        if (!cancelled) setHydrated(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const es = new EventSource("/api/stream");
    es.onopen = () => {
      setError(null);
    };
    es.onerror = () => {
      setError("Stream disconnected — retrying…");
    };
    es.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data) as DashboardSnapshot & {
          error?: string;
        };
        if (data.error) setError(data.error);
        else setError(null);
        setSnapshot(data);
        setHist((h) => pushHist(h, data.workers ?? []));
      } catch {
        setError("Invalid stream payload");
      }
    };
    return () => es.close();
  }, []);

  const workers = useMemo(() => snapshot?.workers ?? [], [snapshot]);
  const environments = useMemo(
    () => snapshot?.environments ?? [],
    [snapshot],
  );

  return { snapshot, workers, environments, hist, error, hydrated };
}

export type { WorkerSnapshot, EnvironmentSnapshot };
