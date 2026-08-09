"use client";

import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { Sidebar } from "@/components/shell/sidebar";
import { GroupFilterProvider } from "@/components/shell/group-filter-context";

const STORAGE_KEY = "sidebarCollapsed";

const collapsedListeners = new Set<() => void>();

function subscribeCollapsed(onStoreChange: () => void) {
  collapsedListeners.add(onStoreChange);
  window.addEventListener("storage", onStoreChange);
  return () => {
    collapsedListeners.delete(onStoreChange);
    window.removeEventListener("storage", onStoreChange);
  };
}

function getCollapsedSnapshot(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function getCollapsedServerSnapshot(): boolean {
  return false;
}

function writeCollapsed(next: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
  } catch {
    /* ignore */
  }
  collapsedListeners.forEach((l) => l());
}

export function AppShell({ children }: { children: ReactNode }) {
  const collapsed = useSyncExternalStore(
    subscribeCollapsed,
    getCollapsedSnapshot,
    getCollapsedServerSnapshot,
  );

  const onToggle = useCallback(() => {
    writeCollapsed(!getCollapsedSnapshot());
  }, []);

  return (
    <GroupFilterProvider>
      <div className="flex min-h-svh flex-1">
        <Sidebar collapsed={collapsed} onToggle={onToggle} />
        <main className="min-h-svh min-w-0 flex-1 overflow-x-auto">
          {children}
        </main>
      </div>
    </GroupFilterProvider>
  );
}
