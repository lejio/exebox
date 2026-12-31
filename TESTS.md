# Exebox tests

Offline test catalog. Keep this file current whenever you add, change, or remove tests.

## How to run

```bash
./tests/run.sh              # all suites
./tests/run.sh scripts      # bootstrap.sh + deploy.sh unit tests
./tests/run.sh ansible      # playbook syntax-check
./tests/run.sh terraform    # fmt -check + validate
./tests/run.sh web          # Incus DTO mapping (node)
./tests/run.sh provisioner  # fleet / registry / workers-merge (node)
./tests/run.sh cli          # Rust exebox CLI (cargo test)
./tests/run.sh local        # local Docker simulation layout + mock Incus
./tests/run.sh ci           # GitHub Actions runner service against mock Incus
```

## Prerequisites

| Suite | Needs on PATH |
|------|----------------|
| `scripts` | `bash` only (stubs `terraform` / `ansible-playbook`) |
| `ansible` | `ansible-playbook` (skips if missing) |
| `terraform` | `terraform` ≥ 1.5 (skips if missing; `validate` downloads providers once) |
| `web` | `node` ≥ 22 preferred (`--experimental-strip-types`; skips if missing); `openssl` for the pinning test (skips if missing) |
| `provisioner` | `node` ≥ 22; builds `provisioner/dist` if needed |
| `cli` | `cargo` / `rustc` (skips cargo test if missing; layout asserts still run) |
| `local` | `bash` + `openssl`; `node` for mock Incus HTTP shape (skips if missing) |

| `ci` | `node` ≥ 22 + `openssl` (skips what is missing); first run does `npm ci` in `ci-runner/` |

No live OCI / Contabo / Ionos / GCP / AWS / Azure calls. Terraform cloud create modules default **off**; the validate fixture keeps all `enable_*` false. Integration against real hosts remains manual via `./infra/scripts/bootstrap.sh` or `./infra/scripts/deploy.sh`. Local Docker bring-up is manual via `./local/up.sh`.

## Layout

```
tests/
  run.sh
  lib/assert.sh
  lib/fixture_root.sh
  fixtures/
    inventory/hosts.yml      # ansible syntax-check inventory
    terraform.tfvars         # all enables false + placeholder creds
  scripts/bootstrap/
    test_bootstrap.sh
  scripts/deploy/
    test_deploy.sh
  ansible/
    test_syntax.sh
    fingerprints.yml         # local converge of the fingerprint tasks
  terraform/
    test_validate.sh
  web/
    test_web.sh
    test_incus_map.mts
    test_incus_pinning.mts
    test_arch.mts
    test_group_filter.mts
    test_mail.mts
    test_agent_api.mts
    test_guest_https.mts
  provisioner/
    test_provisioner.sh
    test_provisioner.mjs
  cli/
    test_cli.sh
  local/
    test_local.sh
    test_mock_incus_shape.mjs
    gen_temp_certs.mjs
  ci/
    test_ci.sh
    test_ci_unit.mjs
    test_ci_e2e.mjs
    test_add_worker.py
    fake_github.mjs
```

## Catalog

### `scripts` — `tests/scripts/bootstrap/test_bootstrap.sh`

Protects [`infra/scripts/bootstrap.sh`](infra/scripts/bootstrap.sh). Uses `EXEBOX_ROOT` fixture trees and PATH stubs (never touches real `terraform.tfvars` / secrets).

| Test | What it asserts |
|------|-----------------|
| `test_help_exits_0` | `--help` exits 0 and prints usage |
| `test_missing_tfvars_plan` | TF modes exit 1 when `terraform.tfvars` is missing; terraform stub not invoked |
| `test_ansible_only_missing_inventory` | `--ansible-only` exits 1 without inventory |
| `test_pangolin_missing_secrets` | `--pangolin` exits 1 without `group_vars/hubs/secrets.yml` |
| `test_plan_invokes_terraform_plan` | `--plan` runs `init` + `plan` only (no ansible) |
| `test_tf_only_invokes_apply` | `--tf-only` runs `apply -auto-approve` only |
| `test_ansible_only_invokes_site` | `--ansible-only` runs `site.yml` only |
| `test_pangolin_invokes_pangolin_playbook` | `--pangolin` runs `pangolin.yml` |
| `test_newt_missing_secrets` | `--newt` exits 1 without `secrets.yml` |
| `test_newt_missing_api_key` | `--newt` exits 1 when secrets lack `pangolin_api_key` |
| `test_newt_invokes_newt_playbook` | `--newt` runs `newt.yml` when API secrets present |
| `test_incus_missing_secrets` | `--incus` exits 1 without `secrets.yml` |
| `test_incus_missing_api_key` | `--incus` exits 1 when secrets lack `pangolin_api_key` |
| `test_incus_invokes_incus_playbook` | `--incus` runs `incus.yml` when API secrets present |
| `test_dashboard_missing_secrets` | `--dashboard` exits 1 without `secrets.yml` |
| `test_dashboard_missing_api_key` | `--dashboard` exits 1 when secrets lack `pangolin_api_key` |
| `test_dashboard_missing_incus_cert` | `--dashboard` exits 1 without Incus client cert/key |
| `test_dashboard_invokes_exebox_web_playbook` | `--dashboard` runs `exebox_web.yml` when secrets + cert present |
| `test_default_runs_tf_then_ansible` | default mode runs apply then `site.yml` |
| `test_extra_args_forwarded_to_terraform` | args after `--` are passed to terraform |

Also covers bash 3.2 + `set -u` empty `TF_ARGS` handling (macOS `/bin/bash`).

### `scripts` — `tests/scripts/deploy/test_deploy.sh`

Protects [`infra/scripts/deploy.sh`](infra/scripts/deploy.sh) (full-stack wrapper over `bootstrap.sh`). Same `EXEBOX_ROOT` + PATH stub approach.

| Test | What it asserts |
|------|-----------------|
| `test_help_exits_0` | `--help` exits 0 and prints usage |
| `test_bad_from_exits_1` | unknown `--from` stage exits 1 |
| `test_yes_fails_without_api_secrets` | `--yes` runs through Pangolin then exits 1 without API key; does not run Newt |
| `test_full_deploy_invokes_all_stages` | `--yes` with secrets + cert runs site → pangolin → newt → incus → dashboard in order |
| `test_from_newt_skips_earlier_stages` | `--from newt` skips terraform / site / pangolin |
| `test_extra_args_forwarded_on_site_stage` | args after `--` reach terraform on the site stage |

### `ansible` — `tests/ansible/test_syntax.sh`

| Test | What it asserts |
|------|-----------------|
| `test_site_syntax` | `playbooks/site.yml` passes `--syntax-check` against fixture inventory |
| `test_pangolin_syntax` | `playbooks/pangolin.yml` passes `--syntax-check` against fixture inventory |
| `test_newt_syntax` | `playbooks/newt.yml` passes `--syntax-check` against fixture inventory |
| `test_incus_syntax` | `playbooks/incus.yml` passes `--syntax-check` against fixture inventory |
| `test_exebox_web_syntax` | `playbooks/exebox_web.yml` passes `--syntax-check` against fixture inventory |
| `test_pangolin_integration_api_templates` | Pangolin templates enable Integration API and route `api` host → port 3003 |
| `test_incus_preseed_template` | Incus preseed listens on `127.0.0.1:8443` with `dir` pool; `network.yml` UFW bridge↔uplink forward for guest egress |
| `test_incus_cli_prep` | Incus role adds `images:` remote, `exebox` profile with `limits.memory=1GiB` (no `limits.cpu`), `ssh_jump` metadata for CLI |
| `test_incus_pool_agent` | Warm-pool defaults (`incus_pool_*`, `incus_operator_pubkey*`), `pool.yml` + agent/service/timer + operator_pubkey task; `pool-agent.py --self-test` capacity math + warming reclaim / operator_pubkey parse / no guest apt openssh |
| `test_pangolin_raw_tcp_ports_template` | Gerbil compose publishes Incus raw TCP ports `9443`–`9452` (not `8443`); Traefik has `tcp-<port>` entrypoints |
| `test_pangolin_wildcard_acme_templates` | DNS-01 / `*.base` wildcard ACME: defaults HTTP-01, Traefik `dnsChallenge` + wildcard SAN, Pangolin `prefer_wildcard_cert`, compose DNS env, role assert + secrets example |
| `test_exebox_web_defaults` | Dashboard defaults: port 3080, subdomain `app`, Docker on `pangolin` network, fleet merge + worker-settings + compute-groups + mail paths + provisioner socket; Pangolin env in web.env; role-based SSO grant; `disable_user_create_org: true`; creates local Pangolin site; apex marketing is Vercel (`site/`), not a Pangolin landing resource |
| `test_exebox_web_fingerprints` | Converges `exebox_web/tasks/fingerprints.yml` + `incus-workers.json.j2` on local connections: valid worker fingerprint written; missing / malformed / unreachable workers omitted with a warning, or keep the pin already on the hub |
| `test_exebox_provisioner_role` | `exebox_provisioner` defaults (SQLite `db_path`, worker-settings/compute-groups migration paths, mail, `EXEBOX_DB_PATH` in env template) + playbook syntax-check |

Fixture inventory: [`tests/fixtures/inventory/hosts.yml`](tests/fixtures/inventory/hosts.yml) (worker + hub groups). Does not converge roles on live hosts (the fingerprint test uses local connections and a closed loopback port).

### `terraform` — `tests/terraform/test_validate.sh`

| Test | What it asserts |
|------|-----------------|
| `test_fmt_check` | all `infra/terraform/**/*.tf` are `terraform fmt`-clean (ignores local `.tfvars`) |
| `test_validate` | `terraform init -backend=false` + `validate` with [`tests/fixtures/terraform.tfvars`](tests/fixtures/terraform.tfvars) (all cloud enables false) |

No `apply`. Work dir is a temp copy so the real tree is not polluted.

### `web` — `tests/web/test_web.sh`

| Test | What it asserts |
|------|-----------------|
| `test_incus_map` | `map.ts` DTO helpers (memory/disk ratios, `diskFromPoolResources`, worker/env mapping + alias/`instanceId`/`startedAt`/`formatUptime`, `isAssignableEnvironment` / registry filter by instance id, filters warm-pool instances, `poolTotals` skips disabled, label/notes, formatters) via `node --experimental-strip-types` |
| `test_incus_pinning` | `http.ts` against a local TLS server with a self-signed cert: wrong fingerprint refused before any request byte arrives; right one accepted (with or without colons) and its connection reused, but not for another pin; no fingerprint accepted with one warning; stalled handshake times out |
| `test_arch_labels` | `arch.ts` maps `amd64`/`arm64` to display labels `x86` / `ARM` |
| `test_group_filter` | `groups/filter.ts` filters workers/environments by all / ungrouped / group id |
| `test_mail_template` | Exebox invite email subject/HTML/text include Accept invitation + invite link |
| `test_agent_api` | Agent API helpers: Bearer auth accept/reject/503, reserved aliases (incl. hub subdomains), warm claim PATCH config, placement prefer-warm/kvm→vm, memory parse (1/2/4GiB + warm skip), exec body + record-output shape, netalloc, OpenAPI paths |
| `test_guest_https` | Guest HTTPS helpers: `guest-<alias>` resource name, URL shape, reserved subdomains (`app`/`agent`/…) rejected by `validateAlias`; `docs` allowed for public docs sandbox |
| `test_host_routing` | Apex vs `app.` host classification, Host header parsing, dashboard path redirects from marketing |
| `test_brand_assets` | Light/dark logo SVGs exist; tab `icon.svg` matches light-mode (black) mark; full-height sidebar (`h-svh`) with collapse in header and theme at bottom; collapsed nav icons centered in square hit targets; shadcn Textarea + mail Select; dashboard routes under `(app)/`; hub `/site` preview + Vercel `site/` landing at `/` + middleware + large SVG isometric warehouse hero + GitHub CTA; Fumadocs `docs/` package + `exebox.toml` public + Next `output: "standalone"`; metrics history + events APIs; Edit worker modal + PATCH route present; environment purge UI + DELETE/purge API routes; Agent API `/api/v1` routes + auth + Pangolin agent resource (apex landing is Vercel, not Pangolin); guest HTTPS helper wired into lifecycle + purge |

### `provisioner` — `tests/provisioner/test_provisioner.sh`

| Test | What it asserts |
|------|-----------------|
| `test_provisioner_units` | Port allocator skips reserved 9443–9445; fleet save/load + inventory YAML; workers JSON merge preserves existing; fingerprint file validated, merged and kept; worker-settings patch/clear + `groupId`; compute-groups CRUD; mail.json save/redact; removeHost + removeWorkerEntry frees port; registry lists all v1 adapters; unknown provider rejected; custom/bare_metal resolve; create adapters dry-run; SQLite open/WAL schema; groups + worker-settings DB round-trip; metrics insert/history/prune; audit events; **environments upsert/reconcile with `instanceId` (scoped + full)/delete**; one-time JSON → DB migration (`tests/provisioner/test_provisioner.mjs` against `provisioner/dist`) |

### `cli` — `tests/cli/test_cli.sh`

| Test | What it asserts |
|------|-----------------|
| `test_cli_crate_layout` | `cli/Cargo.toml` + `src/main.rs` exist; package name `exebox` |
| `test_cli_agents_doc` | `.agents/CLI/OVERVIEW.md` documents ProxyCommand SSH, container fallback, 1GiB default RAM + optional 2/4GiB via `--memory`, shared CPU, `execute` / `Executing`+`Finished` status, `exebox/base/` aliases, ephemeral, warm pool / `ssh_ready` / parallel discovery, guest HTTPS; `.agents/INCUS/POOL.md` exists with `operator_pubkey` |
| `test_cli_execute_bases_layout` | `execute`/`save`/`bases`/`guest_exec`/`base_alias`/`pangolin`/`https` modules exist; main wires subcommands; client has local image + ephemeral; `wait_ready` tolerates first-boot `Stopped`; execute uses `ephemeral: false`; execute status (`Executing on` / `Finished`) + ssh `-q`; `up` has `--from`; up/down/`https`/`deploy`/`share` wire guest HTTPS |
| `test_cli_warm_pool_bits` | `capacity`/`pool`/`resolve`/`discover` modules; `up` + ephemeral `execute` claim warm (`claim_warm`) without rename + `ebx-` cold create; shared parallel `discover_worker` (`JoinSet`); `ssh_ready` / `guest_ipv4` / inject-once / detached pool kick; `warm-`/`ebx-` reserved; pool agent creates `ebx-` + `ssh_ready` |
| `test_incus_cli_ansible_bits` | Incus role has `images` remote, `exebox` profile `limits.memory=1GiB`, CLI create sets `opts.limits_memory` (default 1GiB; `--memory` 2/4); `ssh_jump` metadata |
| `test_cli_unit` | `cargo test` — name/SSH/placement/`instance_type_for`/warm prefer + capacity/pool markers/`ssh_ready`/alias resolve/guest authorized_keys + inject-once + unlock verify/`lock_passwd: false`/init parse/`create_instance_body` memory (1/2/4GiB) + alias vs id / local/ephemeral/base alias/guest_exec quoting / Pangolin guest-HTTPS helpers / Visibility / deploy toml+detect / `parse_limits_memory`; shell asserts first-boot `Stopped` tolerance |

### `local` — `tests/local/test_local.sh`

Protects [`local/`](local/) Docker simulation (mock Incus + optional Pangolin hub). Does **not** require Docker for CI/offline asserts.

| Test | What it asserts |
|------|-----------------|
| `test_layout` | Required scripts, compose, mock-incus, pangolin configs, `.agents/LOCAL` exist |
| `test_compose_services` | 3 mocks + `exebox-web`; hub profile uses real Pangolin images; no Let's Encrypt; `:3000→3080` |
| `test_workers_json` | Docker DNS endpoints vs host-published `18443`–`18445` |
| `test_pangolin_local_tls` | File TLS certs, `app.exebox.local` → `exebox-web:3080`, example secret placeholder |
| `test_mock_incus_routes` | Mock implements dashboard GETs + instance DELETE + mTLS flags |
| `test_gen_certs` | `gen-certs.sh --force` writes CA/client/server PEMs; idempotent without `--force` |
| `test_mock_incus_http_shape` | Live mock process returns Incus envelopes for resources/pools/instances/state; stop+delete removes an instance; rejects missing client cert |

### `ci` — `tests/ci/test_ci.sh`

Protects [`ci-runner/`](ci-runner/). GitHub is a local stand-in and Incus is `local/mock-incus`, run as a process. Real
sandboxes, network rules and GitHub are **not** covered; check those by hand (`ci-runner/deploy/verify-isolation.sh`).

| Test | What it asserts |
|------|-----------------|
| `test_scripts_parse` | Worker and image scripts parse with `bash -n` |
| `test_worker_setup` | With stubbed commands, for VMs and containers: ACL drops hub, workers, private and metadata addresses; restricted project and limits; unprivileged isolated containers on a fixed-size pool; restricted certificate; `incusbr0` untouched; public address behind NAT; half CPU weight; bad arguments, missing AppArmor or btrfs, or too little disk create nothing; `worker-remove.sh` removes only what was made |
| `test_guest_contract` | JIT path, uid and unit agree between the service and the image; ARM build; time limit and power-off |
| `test_add_worker.py` | With a stand-in for SSH, Pangolin and the hub's tools: a new machine gets its site, port, project, image and hub entry; the tunnel secret is never printed; running again creates nothing twice; a failed isolation check or a tunnel that is offline never reaches the hub; a site whose secret is lost is removed; bad arguments change nothing; a failed restart brings back the old worker list |
| `test_ci_unit.mjs` | Signature, label, policy and workers-file checks; one sandbox per job; cap per worker; placement by free slots and architecture; a worker down or failing; fork jobs denied and runners withdrawn; idle, age and orphan clean-up; GitHub outage; restart; telemetry values and history; machine switches, preferred worker, disabling during a create, broken or unwritable switch file |
| `test_ci_e2e.mjs` | Built service over real HTTP/mTLS with one worker always down: full job lifecycle, cap, bad and replayed webhooks, restart, wrong fingerprint, connect timeout, arm64 container job on a second worker, telemetry auth and content, control API auth, errors and restart, least-privilege token request |

## Convention (agents and humans)

When you change code:

1. Add or update the matching suite under `tests/`.
2. Update this catalog (table rows + layout if needed).
3. Update `.agents/*` docs for the area you touched.
4. Prefer offline tests; do not require cloud credentials to pass `./tests/run.sh`.
