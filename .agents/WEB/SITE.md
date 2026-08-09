# Marketing site — overview

Public **execute sandbox** landing (and later docs) for the apex domain. Lives in [`site/`](../../site/), not on the Pangolin hub.

## Domains

| Purpose | Hostname | Host |
|---------|----------|------|
| Marketing | `<base>` / `www.<base>` | **Vercel** (`site/`) |
| Docs (future) | `docs.<base>` | **Vercel** (same or second project) |
| Dashboard | `app.<base>` | Hub Next.js (`web/`) |
| Agent API | `agent.<base>` | Hub |
| Guests | `<name>.<base>` | Hub / Pangolin |

DNS: apex + `www` (+ later `docs`) → Vercel; `app` / `agent` / `pangolin` / `api` / `*` → hub. See [`site/README.md`](../../site/README.md).

## App

- Product name: **execute sandbox** (IBM Plex Mono + ExeBox marks; see [`web/DESIGN.md`](../../web/DESIGN.md) Marketing section)
- Route `/` is the landing (isometric hero + GitHub CTA)
- Local: `cd site && npm run dev` → http://localhost:3001
- Hub `web/` keeps `/site` as an optional preview of the same UI; production apex is Vercel

## Deploy

Vercel project with **Root Directory** `site`. Attach custom domains `exebox.dev` / `www.exebox.dev`.
