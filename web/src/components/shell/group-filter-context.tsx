"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { GroupFilter } from "@/lib/groups/filter";

const STORAGE_KEY = "groupFilter";

type GroupFilterContextValue = {
  filter: GroupFilter;
  setFilter: (next: GroupFilter) => void;
};

const GroupFilterContext = createContext<GroupFilterContextValue | null>(null);

const filterListeners = new Set<() => void>();

function subscribeFilter(onStoreChange: () => void) {
  filterListeners.add(onStoreChange);
  window.addEventListener("storage", onStoreChange);
  return () => {
    filterListeners.delete(onStoreChange);
    window.removeEventListener("storage", onStoreChange);
  };
}

function readStored(): GroupFilter {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (!v || v === "all") return "all";
    return v;
  } catch {
    return "all";
  }
}

function getFilterServerSnapshot(): GroupFilter {
  return "all";
}

function writeFilter(next: GroupFilter) {
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* ignore */
  }
  filterListeners.forEach((l) => l());
}

export function GroupFilterProvider({ children }: { children: ReactNode }) {
  const filter = useSyncExternalStore(
    subscribeFilter,
    readStored,
    getFilterServerSnapshot,
  );

  const setFilter = useCallback((next: GroupFilter) => {
    writeFilter(next);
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
