# Marketing site (`exebox.dev`)

Public landing for **execute sandbox**. Deployed on **Vercel** at the apex domain.

| Hostname | Host |
|----------|------|
| `exebox.dev` / `www` | This app (Vercel) |
| `docs.exebox.dev` | Fumadocs app in [`docs/`](../docs/) via `exebox deploy` (sandbox); Vercel later |
| `app.` / `agent.` / guests | Pangolin hub (`web/`) |

## Local

```bash
cd site
npm install
npm run dev   # http://localhost:3001
```

Optional: `NEXT_PUBLIC_EXEBOX_BASE_DOMAIN=exebox.dev` (default).

## Vercel

1. Import the GitHub repo → set **Root Directory** to `site`.
2. Add domains: `exebox.dev`, `www.exebox.dev`. Docs currently ship as a public sandbox (`exebox deploy --dir docs`); attach `docs.exebox.dev` to Vercel when you cut over.
3. In Cloudflare DNS: apex `@` and `www` → Vercel (their A/CNAME targets). Leave `app`, `agent`, `*`, etc. on the hub.

Hub `web/` still has `/site` as a local preview of the same landing; production apex is this app.
