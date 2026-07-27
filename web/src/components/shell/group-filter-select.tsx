"use client";

import { useEffect, useState } from "react";
import { useGroupFilter } from "@/components/shell/group-filter-context";
import type { GroupFilter } from "@/lib/groups/filter";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type ComputeGroup = {
  id: string;
  name: string;
  notes?: string;
  createdAt?: string;
};

export function GroupFilterSelect() {
  const { filter, setFilter } = useGroupFilter();
  const [groups, setGroups] = useState<ComputeGroup[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/groups");
        if (!res.ok) return;
        const data = (await res.json()) as { groups?: ComputeGroup[] };
        if (!cancelled) setGroups(data.groups ?? []);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-muted">Group</span>
      <Select
        value={filter}
        onValueChange={(v) => setFilter((v ?? "all") as GroupFilter)}
      >
        <SelectTrigger className="h-8 w-[11rem]" aria-label="Filter by group">
          <SelectValue placeholder="All" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All</SelectItem>
          <SelectItem value="ungrouped">Ungrouped</SelectItem>
          {groups.map((g) => (
            <SelectItem key={g.id} value={g.id}>
              {g.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
