# Local Docker simulation — dashboard + mock Incus (+ optional Pangolin hub)

Offline stand-in for the Exebox fleet so you can exercise the ops dashboard
before pushing to production hosts.

## Quick start

```bash
./local/up.sh                 # mocks + dashboard
open http://localhost:3000

./local/up.sh --with-hub      # also Pangolin / Gerbil / Traefik
./local/down.sh
```

## What runs

| Service | Role |
|---------|------|
| `mock-incus-contabo` / `oci-a` / `oci-b` | HTTPS Incus API mocks (mTLS) with seeded Running VMs |
| `exebox-web` | Next.js dashboard on `:3080` (host `:3000`) |
| `pangolin` / `gerbil` / `traefik` | Optional hub profile (`--with-hub`) |

Worker endpoints use Docker DNS (`https://mock-incus-*:8443`), not Gerbil raw TCP.
Host-published mock ports: `18443` / `18444` / `18445` for `npm run dev` on the laptop.

## Host-native Next.js (hot reload)

```bash
./local/up.sh   # start mocks (you can stop exebox-web if you want)
cd web
INCUS_WORKERS_FILE=../local/workers.host.json \
INCUS_CLIENT_CERT=../local/certs/exebox-web.crt \
INCUS_CLIENT_KEY=../local/certs/exebox-web.key \
npm run dev
```

## Hub profile

Add to `/etc/hosts`:

```
127.0.0.1 app.exebox.local pangolin.exebox.local api.exebox.local
```

Then open `https://app.exebox.local` (self-signed cert — accept the warning).
Daily UI work: prefer `http://localhost:3000`. Hub profile is for Traefik/compose smoke.

## Layout

```
local/
  up.sh / down.sh / gen-certs.sh
  docker-compose.yml
  workers.json / workers.host.json
  mock-incus/          # Node HTTPS mock
  certs/               # generated (gitignored)
  pangolin/            # local hub config (no Let's Encrypt)
  web.Dockerfile
```

Agent docs: [`.agents/LOCAL/OVERVIEW.md`](../.agents/LOCAL/OVERVIEW.md).
