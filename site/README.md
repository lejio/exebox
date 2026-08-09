# Marketing site (`exebox.dev`)

Public landing for **execute sandbox**. Deployed on **Vercel** at the apex domain.

| Hostname | Host |
|----------|------|
| `exebox.dev` / `www` | This app (Vercel) |
| `docs.exebox.dev` | Same Vercel project later (or a second project) |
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
2. Add domains: `exebox.dev`, `www.exebox.dev` (and later `docs.exebox.dev`).
3. In Cloudflare DNS: apex `@` and `www` → Vercel (their A/CNAME targets). Leave `app`, `agent`, `*`, etc. on the hub.

Hub `web/` still has `/site` as a local preview of the same landing; production apex is this app.
