# Web — provisioner (Add Server)

Hub-side job runner that registers and bootstraps one host at a time from the ops dashboard. Does **not** run Terraform or touch TF-managed workers.

## Components

| Piece | Path / unit |
|-------|-------------|
| Source | [`provisioner/`](../../provisioner/) |
| Systemd | `exebox-provisioner` on the hub |
| Socket | `/run/exebox/provisioner.sock` (mounted into `exebox-web`) |
| SQLite DB | `/var/lib/exebox/exebox.db` (`EXEBOX_DB_PATH`) — groups, worker overlays, usage samples, audit events, environments registry |
| Fleet registry | `/etc/exebox/fleet/hosts.json` |
| Fleet inventory overlay | `/etc/exebox/fleet/hosts.yml` |
| Provider secrets | `/etc/exebox/provisioner/providers/<id>.env` |
| Ansible role | `infra/ansible/roles/exebox_provisioner/` |

Deployed with `--dashboard` (playbook runs provisioner then `exebox_web`).

## SQLite (Phase 4.5)

- Engine: Node built-in `node:sqlite` (`DatabaseSync`), WAL mode.
- On startup: if tables empty and legacy JSON exists, import then rename to `*.migrated`.
- Usage samples retained **14 days** (hourly prune).
- **Environments registry:** BFF reconciles assignable Incus instances into `environments` on each dashboard poll (scoped deletes so offline workers keep rows). See [INCUS/POOL.md](../INCUS/POOL.md).
- Mail, fleet, and job JSON files stay on disk (not migrated).

## Isolation

1. Ansible always `--limit <new_host>` (plus dual `-i` TF inventory + fleet overlay).
2. `incus-workers.json` is merge/append; failed jobs leave the previous file intact.
3. Proxy ports allocated from **9443–9452** (9443–9445 reserved when optional TF workers use conventional names `exebox-contabo` / `exebox-oci-a` / `exebox-oci-b`). Never 8443. Freed fleet ports are reusable (allocator scans low→high).
4. Per-host mutex only for port allocation / workers JSON — does not reconfigure other workers.
5. UI-added hosts are **fleet-owned**, not `static_hosts` / Terraform.

## Provider registry

Adapters implement `ProviderAdapter` (`id`, `label`, `capabilities`, `formSchema`, `credentialStatus`, `createOrResolve`).

| id | Label | Kind |
|----|-------|------|
| `custom` | Custom / SSH | Resolve existing IP |
| `bare_metal` | Bare metal | Resolve (forces `machine_class: bare_metal`) |
| `contabo` | Contabo | Create via Contabo API |
| `oci` | OCI | Create (helper script or dry-run; tenancy A/B) |
| `gcp` | GCP | Create via helper / dry-run |
| `aws` | AWS | Create via helper / dry-run |
| `azure` | Azure | Create via helper / dry-run |

Missing provider env → `credentialStatus: missing` (create disabled in UI). `EXEBOX_PROVISIONER_DRY_RUN=1` returns a fake IP for create adapters (tests / safe demos).

Cloud create helpers (optional): `EXEBOX_OCI_CREATE_HELPER`, `EXEBOX_GCP_CREATE_HELPER`, `EXEBOX_AWS_CREATE_HELPER`, `EXEBOX_AZURE_CREATE_HELPER` — scripts that read JSON on stdin (or argv) and print `{ "ip": "…" }`.

### Adding a provider

1. Implement `ProviderAdapter` under `provisioner/src/providers/`.
2. Register in `buildRegistry()`.
3. Document creds file `providers/<id>.env`.
4. Add a mark in `web/src/components/provider-mark.tsx`.
5. Modal stays schema-driven — no form fork required.

## HTTP API (Unix socket)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/providers` | Registry + form schemas |
| POST | `/jobs` | Enqueue onboard job |
| GET | `/jobs/:id` | Job status / steps |
| GET | `/workers/settings` | Per-worker UI overlays |
| PATCH | `/workers/:name` | Update label / notes / enabled / groupId |
| DELETE | `/workers/:name` | Remove worker from dashboard (`confirmName` must match) |
| GET | `/groups` | List compute groups |
| POST | `/groups` | Create compute group |
| PATCH | `/groups/:id` | Rename / notes |
| DELETE | `/groups/:id` | Delete group (clears worker groupIds) |
| POST | `/metrics/samples` | Batch insert usage samples (from BFF SSE) |
| GET | `/metrics/history` | Query usage samples (`worker?`, `from`, `to`, `limit`) |
| GET | `/events` | Recent audit events |
| GET | `/environments` | Registered user environments (SQLite) |
| PUT | `/environments/:name` | Upsert `{ instanceId, worker, instanceType? }` |
| DELETE | `/environments/:name` | Remove registry row |
| POST | `/environments/reconcile` | Upsert desired set (`name` + `instanceId`); delete stale for `scopeWorkers` (BFF poll) |
| GET | `/mail` | Mail config (redacted + `_secret` for BFF) |
| PUT | `/mail` | Save mail provider config |
| GET | `/health` | Liveness |

Dashboard BFF proxies:

- `GET /api/providers`
- `POST /api/servers`
- `GET /api/servers/jobs/:id`
- `PATCH /api/workers/:name`
- `DELETE /api/workers/:name`
- `GET|POST /api/groups`, `PATCH|DELETE /api/groups/:id`
- `GET /api/metrics/history`
- `GET /api/events`
- `GET /api/environments`
- `DELETE /api/environments/:name` — purge one (Incus stop+delete + registry)
- `POST /api/environments/purge` — purge many (`{ confirm: "purge", names?: string[] }`)
- `GET|PUT /api/settings/mail`
- `GET /api/members`, `POST /api/members/invite`

Environments registry is updated internally by the BFF on each SSE/poll via provisioner `POST /environments/reconcile` (not a separate public dashboard form). `GET /api/environments` returns the filtered live set. Dashboard **Purge** / **Purge all** destroy the Incus instance (force stop + delete) then best-effort `DELETE /environments/:name` on the provisioner.

Job steps: `create` → `register` → `base` → `newt` → `incus` → `dashboard_merge`.

The `incus` step passes `incus_fingerprint_export_path=<jobsDir>/<jobId>.fingerprint`, and `dashboard_merge` writes that value as the worker's `fingerprint` so the BFF pins its certificate. If the file is missing or malformed, the job still succeeds and logs a warning.

Compute groups and worker UI overlays live in SQLite (`/var/lib/exebox/exebox.db`). Mail: `/etc/exebox/mail.json` (mode 0600). Legacy JSON paths remain for one-time migration only.

`DELETE /workers/:name` requires JSON `{ "confirmName": "<inventory hostname>" }` matching exactly. Removes the host from `incus-workers.json` + worker settings. If the host is **fleet-owned**, also drops it from the fleet registry (proxy port reusable).

## CPU architecture

Fleet / inventory store only two Linux ISA values (Newt/Incus asset maps):

| Wire value | UI label | Synonyms |
|------------|----------|----------|
| `amd64` | x86 | x86_64, Intel / AMD |
| `arm64` | ARM | aarch64, Apple Silicon, Graviton, Ampere |

Apple Silicon is **arm64** — not a separate stored value. Labels live in [`web/src/lib/arch.ts`](../../web/src/lib/arch.ts); the Add Dialog (shadcn) and worker list use them for display.

## Fleet schema

```json
{
  "hosts": [{
    "name": "exebox-hetzner-1",
    "ip": "1.2.3.4",
    "role": "worker",
    "arch": "amd64",
    "machine_class": "vps",
    "provider": "custom",
    "provider_meta": {},
    "proxy_port": 9446,
    "ssh_user": "exebox"
  }],
  "next_proxy_port": 9447
}
```
