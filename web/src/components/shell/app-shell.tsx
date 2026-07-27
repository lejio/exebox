"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Sidebar } from "@/components/shell/sidebar";
import { GroupFilterProvider } from "@/components/shell/group-filter-context";

const STORAGE_KEY = "sidebarCollapsed";

export function AppShell({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(STORAGE_KEY) === "1");
    } catch {
      /* ignore */
    }
  }, []);

  function onToggle() {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }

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
