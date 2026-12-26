# Local simulation — overview

Docker-based stand-in for the Exebox fleet so the ops dashboard can be exercised
offline (no OCI / Contabo / Ionos). Orchestrated by [`local/up.sh`](../../local/up.sh).

## Scope (v1)

| Included | Skipped |
|----------|---------|
| Mock Incus HTTPS (mTLS) for 3 workers | Real Incus / KVM / Newt tunnels |
| Seeded Running “VMs” + piecewise-hold stats; stop/delete for purge | CLI `up` / `ssh` / `down` |
| Next.js dashboard (`exebox-web`) + Agent API env key `local-dev-agent-key` | Provisioner / Add Server |
| Optional real Pangolin + Gerbil + Traefik | Let’s Encrypt / prod DNS / Badger SSO |

## Architecture

```
Browser → :3000 → exebox-web → https://mock-incus-*:8443 (mTLS)
                ↘ (optional hub) Traefik :443 Host(app.exebox.local)
```

The mock also accepts create, start, exec, file push and delete for instances made over the API, with projects and an
instance limit (`MOCK_PROJECT_LIMITS`, `MOCK_BOOT_MS`; `MOCK_DEBUG=1` adds `/__mock/*` test routes). [CI](../CI/OVERVIEW.md)
tests use this; the seeded instances behave as before.

BFF contract: dashboard GETs plus instance stop/delete for environment purge — see [INCUS/OVERVIEW.md](../INCUS/OVERVIEW.md)
and [`web/src/lib/incus/client.ts`](../../web/src/lib/incus/client.ts) / [`purge.ts`](../../web/src/lib/incus/purge.ts).

## Commands

```bash
./local/up.sh              # mocks + web → http://localhost:3000
./local/up.sh --with-hub   # + Pangolin stack → https://app.exebox.local
./local/down.sh
./local/gen-certs.sh       # idempotent; --force regenerates
```

## Files

| Path | Purpose |
|------|---------|
| [`local/docker-compose.yml`](../../local/docker-compose.yml) | Services + `hub` profile |
| [`local/mock-incus/`](../../local/mock-incus/) | Node HTTPS mock |
| [`local/workers.json`](../../local/workers.json) | In-compose worker endpoints |
| [`local/workers.host.json`](../../local/workers.host.json) | Host `npm run dev` endpoints |
| [`local/certs/`](../../local/certs/) | CA + `exebox-web` client + server PEMs (gitignored) |
| [`local/pangolin/`](../../local/pangolin/) | Local hub Traefik/config (file TLS, `*.exebox.local`) |

## Hub profile notes

- Copy [`config.yml.example`](../../local/pangolin/config/config.yml.example) → `config.yml` (done by `up.sh`); secret is local-only.
- `/etc/hosts`: `127.0.0.1 app.exebox.local pangolin.exebox.local api.exebox.local`
- Traefik routes `app.exebox.local` → `http://exebox-web:3080` without Badger (SSO best-effort via Pangolin UI separately).
- Raw TCP ports `9443`–`9445` are published for compose parity but **not** used for local Incus (mocks are direct).

## Secrets / gitignore

Never commit: `local/certs/*` (except `.gitkeep`), `local/pangolin/config/config.yml`, Gerbil `key`.
See root [`.gitignore`](../../.gitignore) and [`scripts/git-hooks/forbid-secrets.sh`](../../scripts/git-hooks/forbid-secrets.sh).

## Tests

Offline suite: `./tests/run.sh local` — see [TESTS.md](../../TESTS.md).
