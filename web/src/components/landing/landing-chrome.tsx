import { BrandMark } from "@/components/brand-mark";
import { ThemeToggle } from "@/components/theme-toggle";
import { baseDomainFromEnv } from "@/lib/host";

export function LandingChrome({ children }: { children: React.ReactNode }) {
  const appUrl = `https://app.${baseDomainFromEnv()}`;

  return (
    <div className="flex min-h-svh flex-col">
      <header className="relative z-20 flex items-center justify-between gap-4 border-b border-border px-6 py-4">
        <BrandMark label="execute sandbox" stacked />
        <div className="flex items-center gap-3">
          <a
            href={appUrl}
            className="hidden text-sm text-muted transition-colors hover:text-foreground sm:inline"
          >
            Open app
          </a>
          <ThemeToggle />
        </div>
      </header>
      <main className="relative flex flex-1 flex-col">{children}</main>
    </div>
  );
}
