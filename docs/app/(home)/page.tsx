import Link from 'next/link';

export default function HomePage() {
  return (
    <div className="flex flex-1 flex-col justify-center px-6 py-16 text-center">
      <p className="mb-3 text-sm font-medium uppercase tracking-wider text-fd-muted-foreground">
        Documentation
      </p>
      <h1 className="mb-4 text-3xl font-semibold tracking-tight sm:text-4xl">
        execute sandbox
      </h1>
      <p className="mx-auto mb-8 max-w-lg text-fd-muted-foreground">
        Self-hosted sandbox pool for coding agents and operators — warm Incus
        environments, agent API, and guest HTTPS.
      </p>
      <p>
        <Link
          href="/docs"
          className="font-medium underline underline-offset-4 hover:text-fd-foreground"
        >
          Open the docs
        </Link>
      </p>
    </div>
  );
}
