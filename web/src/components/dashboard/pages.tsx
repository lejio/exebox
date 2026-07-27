"use client";

import { useMemo } from "react";
import { useDashboardStream } from "@/hooks/use-dashboard-stream";
import { useGroupFilter } from "@/components/shell/group-filter-context";
import {
  filterEnvironmentsByGroup,
  filterWorkersByGroup,
} from "@/lib/groups/filter";
import {
  EnvironmentsSection,
  GroupFilterSelect,
  PageFrame,
  PageHeader,
  PoolSection,
  WorkersSection,
} from "@/components/dashboard/sections";

export function OverviewPage() {
  const { workers, error } = useDashboardStream();
  const { filter } = useGroupFilter();
  const filtered = useMemo(
    () => filterWorkersByGroup(workers, filter),
    [workers, filter],
  );

  return (
    <PageFrame>
      <PageHeader
        title="Overview"
        description="Pool capacity across the sandbox fleet."
        error={error}
        actions={<GroupFilterSelect />}
      />
      <PoolSection workers={filtered} />
    </PageFrame>
  );
}

export function MachinesPage() {
  const { workers, hist, error } = useDashboardStream();
  const { filter } = useGroupFilter();
  const filtered = useMemo(
    () => filterWorkersByGroup(workers, filter),
    [workers, filter],
  );

  return (
    <PageFrame>
      <PageHeader
        title="Machines"
        description="Workers hosting Incus sandboxes."
        error={error}
        actions={<GroupFilterSelect />}
      />
      <WorkersSection workers={filtered} hist={hist} />
    </PageFrame>
  );
}

export function EnvironmentsPage() {
  const { workers, environments, error } = useDashboardStream();
  const { filter } = useGroupFilter();
  const filtered = useMemo(
    () => filterEnvironmentsByGroup(environments, workers, filter),
    [environments, workers, filter],
  );

  return (
    <PageFrame>
      <PageHeader
        title="Environments"
        description="Active Incus instances across the pool."
        error={error}
        actions={<GroupFilterSelect />}
      />
      <EnvironmentsSection environments={filtered} />
    </PageFrame>
  );
}
