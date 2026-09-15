# Marketing site — overview

Public **execute sandbox** landing for the apex domain. Lives in [`site/`](../../site/), not on the Pangolin hub. Product docs live in [`docs/`](../../docs/) (Fumadocs).

## Domains

| Purpose | Hostname | Host |
|---------|----------|------|
| Marketing | `<base>` / `www.<base>` | **Vercel** (`site/`) |
| Docs | `docs.<base>` | **Sandbox guest** today (`exebox deploy` from `docs/`); **Vercel** later |
| Dashboard | `app.<base>` | Hub Next.js (`web/`) |
| Agent API | `agent.<base>` | Hub |
| Guests | `<name>.<base>` | Hub / Pangolin |

DNS: apex + `www` → Vercel; `docs` / `app` / `agent` / `pangolin` / `api` / `*` → hub (wildcard covers the docs sandbox). See [`site/README.md`](../../site/README.md).

## App

- Product name: **execute sandbox** (IBM Plex Mono + ExeBox marks; see [`web/DESIGN.md`](../../web/DESIGN.md) Marketing section)
- Route `/` is the landing (isometric hero + GitHub CTA)
- Local: `cd site && npm run dev` → http://localhost:3001
- Hub `web/` keeps `/site` as an optional preview of the same UI; production apex is Vercel

## Docs (`docs/`)

Fumadocs (Next.js + MDX), IBM Plex Mono, `output: "standalone"`, `exebox.toml` (`name = "docs"`, `memory = 4`, `public = true`; build uses `NODE_OPTIONS=--max-old-space-size=3072`).

```bash
cd docs && npm ci && npm run dev          # http://localhost:3000/docs
cargo install --path cli && exebox init
exebox deploy --dir docs --public         # https://docs.<base>
```

## Deploy (marketing)

Vercel project with **Root Directory** `site`. Attach custom domains `exebox.dev` / `www.exebox.dev`.
