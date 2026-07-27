"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { GroupFilter } from "@/lib/groups/filter";

const STORAGE_KEY = "groupFilter";

type GroupFilterContextValue = {
  filter: GroupFilter;
  setFilter: (next: GroupFilter) => void;
};

const GroupFilterContext = createContext<GroupFilterContextValue | null>(null);

function readStored(): GroupFilter {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (!v || v === "all") return "all";
    return v;
  } catch {
    return "all";
  }
}

export function GroupFilterProvider({ children }: { children: ReactNode }) {
  const [filter, setFilterState] = useState<GroupFilter>("all");

  useEffect(() => {
    setFilterState(readStored());
  }, []);

  const setFilter = useCallback((next: GroupFilter) => {
    setFilterState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }, []);

  const value = useMemo(() => ({ filter, setFilter }), [filter, setFilter]);

  return (
    <GroupFilterContext.Provider value={value}>
      {children}
    </GroupFilterContext.Provider>
  );
}

export function useGroupFilter(): GroupFilterContextValue {
  const ctx = useContext(GroupFilterContext);
  if (!ctx) {
    throw new Error("useGroupFilter must be used within GroupFilterProvider");
  }
  return ctx;
}
