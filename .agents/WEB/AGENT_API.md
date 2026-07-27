# Web — Agent API

Token-authenticated sandbox lifecycle API for coding agents. Hosted on the Pangolin hub as **`agent.<base-domain>`** (no Pangolin SSO). The ops dashboard on `app.<base>` stays behind Badger.

## Auth

```http
Authorization: Bearer <api-key>
```

| Source | Use |
|--------|-----|
| `/etc/exebox/agent-api-keys` | Lines `sha256:<64hex>` (0600/0640). Created on first `--dashboard`. |
| `/root/exebox-agent-api-key` | Plaintext key written **once** for the operator (mode 0600). |
| `EXEBOX_AGENT_API_KEYS` | Comma-separated plaintext keys (local/dev). |
| `EXEBOX_AGENT_API_KEYS_FILE` | Override path to the hash file. |

Missing key → `401`. No keys configured → `503`.

## Base URL

| Environment | URL |
|-------------|-----|
| Production | `https://agent.<base>/api/v1` |
| Local simulation | `http://localhost:3000/api/v1` (key `local-dev-agent-key`) |

OpenAPI: `GET /api/v1/openapi.json` (unauthenticated).

## Routes

| Method | Path | Mirrors |
|--------|------|---------|
| `POST` | `/sandboxes` | `exebox up` — body `{ name, worker?, image?, from?, type? }` |
| `GET` | `/sandboxes` | `exebox ls` (assigned only; warm stock hidden) |
| `GET` | `/sandboxes/:name` | Resolve alias / instance id |
| `DELETE` | `/sandboxes/:name` | `exebox down` (purge) |
| `POST` | `/sandboxes/:name/exec` | Named `exebox execute` — `{ command: string[], timeout_sec? }` |
| `POST` | `/exec` | Ephemeral execute — claim/create → exec → delete |

Access is **Incus exec** (not guest SSH). Warm claim prefers ready pool stock; cold create uses profile `exebox` + `limits.memory=1GiB`. Pool refill relies on the worker `exebox-pool.timer` (~60s).

## Examples

```bash
export EXEBOX_AGENT_URL=https://agent.exebox.dev/api/v1
export EXEBOX_AGENT_KEY="$(sudo cat /root/exebox-agent-api-key)"

# Create
curl -sS -X POST "$EXEBOX_AGENT_URL/sandboxes" \
  -H "Authorization: Bearer $EXEBOX_AGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"agentbox"}'

# Exec
curl -sS -X POST "$EXEBOX_AGENT_URL/sandboxes/agentbox/exec" \
  -H "Authorization: Bearer $EXEBOX_AGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"command":["uname","-a"]}'

# Ephemeral
curl -sS -X POST "$EXEBOX_AGENT_URL/exec" \
  -H "Authorization: Bearer $EXEBOX_AGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"command":["python3","-c","print(2+2)"]}'

# Delete
curl -sS -X DELETE "$EXEBOX_AGENT_URL/sandboxes/agentbox" \
  -H "Authorization: Bearer $EXEBOX_AGENT_KEY"
```

## Deploy

`./infra/scripts/bootstrap.sh --dashboard` (or redeploy `exebox_web`):

1. Generates `/etc/exebox/agent-api-keys` + `/root/exebox-agent-api-key` when missing
2. Mounts the keys file into `exebox-web`
3. Creates Pangolin HTTP resource `exebox-agent` (subdomain `agent`) with **SSO disabled**

Set inventory `exebox_has_kvm: true` on KVM workers so cold creates prefer VMs; warm claims use the warm instance type either way.

## Code

| Piece | Path |
|-------|------|
| Routes | [`web/src/app/api/v1/`](../../web/src/app/api/v1/) |
| Auth / lifecycle / exec | [`web/src/lib/agent/`](../../web/src/lib/agent/) |
| Ansible | `roles/exebox_web` (`pangolin_agent_resource.yml`, agent key tasks) |

## Tests

`./tests/run.sh web` — `test_agent_api` (auth, names, warm claim config, placement, exec body, OpenAPI shape).
