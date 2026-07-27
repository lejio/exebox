"use client";

import type { ReactNode } from "react";
import {
  Circle,
  Cpu,
  HardDrives,
  Memory,
  Cube,
  PencilSimple,
  WarningCircle,
} from "@phosphor-icons/react";
import { AddServer } from "@/components/add-server-modal";
import { EditWorkerModal } from "@/components/edit-worker-modal";
import {
  PurgeAllButton,
  PurgeOneButton,
} from "@/components/purge-environments";
import { ProviderMark } from "@/components/provider-mark";
import { Sparkline } from "@/components/sparkline";
import { GroupFilterSelect } from "@/components/shell/group-filter-select";
import { formatArchLabel } from "@/lib/arch";
import {
  formatBytes,
  formatPercent,
  formatUptime,
  poolTotals,
} from "@/lib/incus/map";
import type {
  EnvironmentSnapshot,
  WorkerSnapshot,
} from "@/lib/incus/types";
import type { Hist } from "@/hooks/use-dashboard-stream";
import { useState } from "react";

export function PageHeader({
  title,
  description,
  error,
  actions,
}: {
  title: string;
  description?: string;
  error?: string | null;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-2 border-b border-border pb-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold tracking-tight text-foreground">
          {title}
        </h1>
        <div className="flex flex-wrap items-center gap-3">{actions}</div>
      </div>
      {description ? (
        <p className="max-w-xl text-sm text-muted">{description}</p>
      ) : null}
      {error ? (
        <p className="flex items-center gap-1.5 text-sm text-muted">
          <WarningCircle size={14} weight="bold" />
          {error}
        </p>
      ) : null}
    </header>
  );
}

export function PageFrame({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-6 py-10">
      {children}
    </div>
  );
}

export function PoolSection({ workers }: { workers: WorkerSnapshot[] }) {
  const totals = poolTotals(workers);
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-sm font-medium uppercase tracking-wider text-muted">
        Pool
      </h2>
      <dl className="grid grid-cols-1 gap-6 border-y border-border py-4 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <dt className="flex items-center gap-1.5 text-xs text-muted">
            <Cpu size={14} weight="bold" />
            vCPU
          </dt>
          <dd className="font-mono text-sm text-foreground">
            {totals.cpuCount > 0 ? totals.cpuCount : "—"}
          </dd>
        </div>
        <div className="flex flex-col gap-1">
          <dt className="flex items-center gap-1.5 text-xs text-muted">
            <Memory size={14} weight="bold" />
            RAM
          </dt>
          <dd className="font-mono text-sm text-foreground">
            {totals.memoryTotalBytes > 0
              ? `${formatBytes(totals.memoryUsedBytes)} / ${formatBytes(totals.memoryTotalBytes)}`
              : "—"}
          </dd>
        </div>
        <div className="flex flex-col gap-1">
          <dt className="flex items-center gap-1.5 text-xs text-muted">
            <HardDrives size={14} weight="bold" />
            SSD
          </dt>
          <dd className="font-mono text-sm text-foreground">
            {totals.diskTotalBytes > 0
              ? `${formatBytes(totals.diskUsedBytes)} / ${formatBytes(totals.diskTotalBytes)}`
              : "—"}
          </dd>
        </div>
      </dl>
    </section>
  );
}

export function WorkersSection({
  workers,
  hist,
}: {
  workers: WorkerSnapshot[];
  hist: Hist;
}) {
  const [editWorker, setEditWorker] = useState<WorkerSnapshot | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const onlineCount = workers.filter((w) => w.online).length;

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-sm font-medium uppercase tracking-wider text-muted">
          Machines
        </h2>
        <div className="flex items-center gap-3">
          <AddServer />
          <p className="text-xs text-muted">
            {onlineCount}/{workers.length || "—"} online
          </p>
        </div>
      </div>
      <EditWorkerModal
        worker={editWorker}
        open={editOpen}
        onClose={() => setEditOpen(false)}
      />
      {workers.length === 0 ? (
        <p className="text-sm text-muted">
          No workers configured. Set{" "}
          <code className="font-mono text-xs">INCUS_WORKERS</code> on the hub.
        </p>
      ) : (
        <ul className="divide-y divide-border border-y border-border">
          {workers.map((w) => (
            <WorkerRow
              key={w.name}
              worker={w}
              hist={hist[w.name]}
              onEdit={() => {
                setEditWorker(w);
                setEditOpen(true);
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

export function EnvironmentsSection({
  environments,
}: {
  environments: EnvironmentSnapshot[];
}) {
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-sm font-medium uppercase tracking-wider text-muted">
          Environments
        </h2>
        <div className="flex items-center gap-3">
          <PurgeAllButton environments={environments} />
          <p className="text-xs text-muted">{environments.length} active</p>
        </div>
      </div>
      {environments.length === 0 ? (
        <p className="text-sm text-muted">
          No running instances. Environments appear here when Incus containers
          or VMs are started.
        </p>
      ) : (
        <ul className="divide-y divide-border border-y border-border">
          {environments.map((env) => (
            <EnvironmentRow key={`${env.worker}:${env.name}`} env={env} />
          ))}
        </ul>
      )}
    </section>
  );
}

export { GroupFilterSelect };

function WorkerRow({
  worker,
  hist,
  onEdit,
}: {
  worker: WorkerSnapshot;
  hist?: { ram: number[]; disk: number[] };
  onEdit: () => void;
}) {
  const showHostname = worker.label !== worker.name;
  return (
    <li className="grid grid-cols-1 gap-3 py-4 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)] sm:items-center">
      <div className="flex min-w-0 items-start gap-3">
        <ProviderMark
          provider={worker.provider}
          className="mt-0.5 h-5 w-5 shrink-0 text-foreground"
        />
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1.5">
            <p className="min-w-0 truncate font-medium text-foreground">
              {worker.label}
            </p>
            <StatusDot online={worker.online} enabled={worker.enabled} />
            <button
              type="button"
              onClick={onEdit}
              className="inline-flex shrink-0 text-muted hover:text-foreground"
              aria-label={`Edit ${worker.label}`}
            >
              <PencilSimple size={13} weight="bold" />
            </button>
          </div>
          <p className="text-xs text-muted">
            {showHostname ? `${worker.name} · ` : ""}
            {formatArchLabel(worker.arch)}
            {worker.cpuCount ? ` · ${worker.cpuCount} CPU` : ""}
            {` · ${worker.runningCount}/${worker.instanceCount} running`}
            {!worker.enabled ? " · paused" : ""}
          </p>
          {worker.notes ? (
            <p className="mt-1 truncate text-xs text-muted">{worker.notes}</p>
          ) : null}
          {worker.error && worker.enabled ? (
            <p className="mt-1 truncate text-xs text-muted">{worker.error}</p>
          ) : null}
        </div>
      </div>

      <Metric
        icon={<Memory size={14} weight="bold" />}
        label="RAM"
        value={
          worker.memory
            ? `${formatBytes(worker.memory.usedBytes)} / ${formatBytes(worker.memory.totalBytes)}`
            : "—"
        }
        pct={formatPercent(worker.memory?.usedRatio)}
        spark={hist?.ram}
      />

      <Metric
        icon={<HardDrives size={14} weight="bold" />}
        label="SSD"
        value={
          worker.disk
            ? `${formatBytes(worker.disk.usedBytes)} / ${formatBytes(worker.disk.totalBytes)}`
            : "—"
        }
        pct={formatPercent(worker.disk?.usedRatio)}
        spark={hist?.disk}
      />
    </li>
  );
}

function EnvironmentRow({ env }: { env: EnvironmentSnapshot }) {
  return (
    <li className="grid grid-cols-1 gap-2 py-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.8fr)_auto] sm:items-center">
      <div className="flex min-w-0 items-center gap-2">
        <Cube size={16} weight="bold" className="shrink-0 text-foreground" />
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{env.name}</p>
          <p className="truncate text-xs text-muted">
            {env.worker} · {env.type}
            {env.architecture ? ` · ${env.architecture}` : ""}
          </p>
        </div>
      </div>
      <p className="text-sm text-muted">
        RAM{" "}
        <span className="text-foreground">
          {env.memory
            ? `${formatBytes(env.memory.usedBytes)}${env.memory.totalBytes ? ` / ${formatBytes(env.memory.totalBytes)}` : ""}`
            : "—"}
        </span>
      </p>
      <p className="text-sm text-muted">
        Uptime{" "}
        <span className="text-foreground">{formatUptime(env.startedAt)}</span>
      </p>
      <div className="flex justify-end sm:pl-2">
        <PurgeOneButton env={env} />
      </div>
    </li>
  );
}

function Metric({
  icon,
  label,
  value,
  pct,
  spark,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  pct: string;
  spark?: number[];
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5 text-xs text-muted">
        {icon}
        <span>{label}</span>
        <span className="ml-auto font-mono text-foreground">{pct}</span>
      </div>
      <p className="font-mono text-xs text-foreground">{value}</p>
      {spark && spark.length > 1 ? (
        <Sparkline values={spark} className="h-7 w-full" />
      ) : (
        <div className="h-7" />
      )}
    </div>
  );
}

function StatusDot({
  online,
  enabled,
}: {
  online: boolean;
  enabled: boolean;
}) {
  const label = !enabled ? "Paused" : online ? "Reachable" : "Unreachable";
  return (
    <span
      className="inline-flex items-center"
      title={label}
      aria-label={label}
    >
      <Circle
        size={8}
        weight="fill"
        className={
          !enabled
            ? "text-muted"
            : online
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-red-600 dark:text-red-400"
        }
      />
    </span>
  );
}
