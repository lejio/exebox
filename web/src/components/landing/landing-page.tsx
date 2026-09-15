import { IsoSandboxStack } from "@/components/landing/iso-sandbox-stack";
import { Button } from "@/components/ui/button";
import { baseDomainFromEnv } from "@/lib/host";

const GITHUB_URL = "https://github.com/lejio/exebox";

export function LandingPage() {
  const base = baseDomainFromEnv();
  const appUrl = `https://app.${base}`;
  const docsUrl = `https://docs.${base}`;

  return (
    <>
      <section className="relative flex min-h-[calc(100svh-4.5rem)] flex-col overflow-hidden lg:flex-row lg:items-center">
        {/* Dominant isometric plane — top-right */}
        <div
          className="pointer-events-none absolute inset-0 flex items-start justify-end pt-0 pr-2 sm:pr-6 lg:pr-10 xl:pr-16"
          aria-hidden
        >
          <div className="w-full max-w-[min(100%,640px)] -translate-y-3 translate-x-4 opacity-95 sm:-translate-y-6 sm:translate-x-6 lg:max-w-[min(100%,720px)] lg:-translate-y-8 lg:translate-x-8">
            <IsoSandboxStack />
          </div>
        </div>

        {/* Subtle mono wash so copy stays readable */}
        <div
          className="pointer-events-none absolute inset-0 bg-linear-to-b from-background via-background/80 to-background/30 lg:bg-linear-to-r lg:from-background lg:via-background/85 lg:to-transparent"
          aria-hidden
        />

        <div className="relative z-10 flex w-full max-w-xl flex-col justify-center gap-8 px-6 py-16 sm:px-10 lg:py-24">
          <div className="flex flex-col gap-4">
            <p className="text-sm font-medium uppercase tracking-wider text-muted">
              Self-hosted sandbox pool
            </p>
            <h1 className="text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
              execute sandbox
            </h1>
            <p className="max-w-md text-base leading-relaxed text-muted sm:text-lg">
              Self-hosted pooling of compute — your personal cloud, open source,
              built to repurpose the machines you already have.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button asChild size="lg">
              <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer">
                View on GitHub
              </a>
            </Button>
            <Button asChild variant="outline" size="lg">
              <a href={appUrl}>Open app</a>
            </Button>
          </div>
        </div>
      </section>

      <section className="relative z-10 border-t border-border px-6 py-16 sm:px-10">
        <div className="mx-auto grid max-w-5xl gap-10 sm:grid-cols-3">
          <Feature
            title="Warm pool"
            body="Pre-booted stock on workers. Claims rename into your sandbox without a cold create."
          />
          <Feature
            title="Agent API"
            body="Bearer-keyed sandbox lifecycle and exec at agent.<base> — built for coding agents."
          />
          <Feature
            title="Guest HTTPS"
            body="Each environment gets https://<name>.<base> through Pangolin, SSO off."
          />
        </div>
        <p className="mx-auto mt-12 max-w-5xl text-sm text-muted">
          Ops dashboard at{" "}
          <a
            href={appUrl}
            className="text-foreground underline-offset-4 hover:underline"
          >
            app.{base}
          </a>
          . Docs at{" "}
          <a
            href={docsUrl}
            className="text-foreground underline-offset-4 hover:underline"
          >
            docs.{base}
          </a>
          .
        </p>
      </section>
    </>
  );
}

function Feature({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-sm font-medium uppercase tracking-wider text-muted">
        {title}
      </h2>
      <p className="text-sm leading-relaxed text-foreground">{body}</p>
    </div>
  );
}
