"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  SquaresFour,
  HardDrives,
  Cube,
  Folders,
  Users,
  EnvelopeSimple,
  CaretLeft,
  CaretRight,
  Pulse,
} from "@phosphor-icons/react";
import { BrandMark } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type NavItem = {
  href: string;
  label: string;
  icon: typeof SquaresFour;
};

type NavGroup = {
  label: string;
  items: NavItem[];
};

const NAV: NavGroup[] = [
  {
    label: "Compute",
    items: [
      { href: "/", label: "Overview", icon: SquaresFour },
      { href: "/machines", label: "Machines", icon: HardDrives },
      { href: "/environments", label: "Environments", icon: Cube },
    ],
  },
  {
    label: "Organization",
    items: [
      { href: "/groups", label: "Groups", icon: Folders },
      { href: "/members", label: "Members", icon: Users },
      { href: "/activity", label: "Activity", icon: Pulse },
    ],
  },
  {
    label: "Settings",
    items: [{ href: "/settings/mail", label: "Mail", icon: EnvelopeSimple }],
  },
];

type Props = {
  collapsed: boolean;
  onToggle: () => void;
};

export function Sidebar({ collapsed, onToggle }: Props) {
  const pathname = usePathname();

  return (
    <aside
      className={cn(
        "sticky top-0 flex h-svh shrink-0 flex-col overflow-hidden border-r border-border bg-background",
        "transition-[width] duration-300 ease-in-out",
        collapsed ? "w-14" : "w-56",
      )}
    >
      <div className="flex h-14 shrink-0 items-center overflow-hidden border-b border-border px-2">
        <Link
          href="/"
          className={cn(
            "flex min-w-0 items-center overflow-hidden whitespace-nowrap transition-[flex-grow,opacity,margin] duration-300 ease-in-out",
            collapsed
              ? "pointer-events-none mr-0 max-w-0 flex-none opacity-0"
              : "mr-1 max-w-full flex-1 opacity-100",
          )}
          tabIndex={collapsed ? -1 : undefined}
          aria-hidden={collapsed}
        >
          <BrandMark className="[&>span:last-child]:text-lg" />
        </Link>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onToggle}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className={cn(
            "shrink-0 transition-[margin] duration-300 ease-in-out",
            collapsed && "mx-auto",
          )}
        >
          {collapsed ? (
            <CaretRight size={16} weight="bold" />
          ) : (
            <CaretLeft size={16} weight="bold" />
          )}
        </Button>
      </div>

      <nav className="flex flex-1 flex-col gap-6 overflow-x-hidden overflow-y-auto px-2 py-4">
        {NAV.map((group) => (
          <div key={group.label} className="flex flex-col gap-1">
            <p
              className={cn(
                "overflow-hidden px-2 text-[10px] font-medium uppercase tracking-wider text-muted whitespace-nowrap transition-[max-height,opacity,padding,margin] duration-300 ease-in-out",
                collapsed
                  ? "pointer-events-none mb-0 max-h-0 pb-0 opacity-0"
                  : "mb-0 max-h-6 pb-1 opacity-100",
              )}
              aria-hidden={collapsed}
            >
              {group.label}
            </p>
            {group.items.map((item) => {
              const active =
                item.href === "/"
                  ? pathname === "/"
                  : pathname === item.href ||
                    pathname.startsWith(`${item.href}/`);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  title={item.label}
                  className={cn(
                    "flex items-center overflow-hidden whitespace-nowrap rounded-none py-2 text-sm transition-colors",
                    collapsed
                      ? "h-9 w-9 justify-center gap-0 self-center px-0"
                      : "gap-2.5 px-2",
                    active
                      ? "bg-secondary text-foreground"
                      : "text-muted hover:bg-accent hover:text-foreground",
                  )}
                >
                  <Icon
                    size={18}
                    weight={active ? "bold" : "regular"}
                    className="shrink-0"
                  />
                  <span
                    className={cn(
                      "truncate transition-[opacity,max-width] duration-300 ease-in-out",
                      collapsed
                        ? "pointer-events-none max-w-0 opacity-0"
                        : "max-w-[12rem] opacity-100",
                    )}
                    aria-hidden={collapsed}
                  >
                    {item.label}
                  </span>
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      <div
        className={cn(
          "flex shrink-0 border-t border-border p-2 transition-[justify-content] duration-300 ease-in-out",
          collapsed ? "justify-center" : "justify-end",
        )}
      >
        <ThemeToggle />
      </div>
    </aside>
  );
}
