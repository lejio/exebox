# CI runners — telemetry API

Read-only JSON for the CI tab in the Carbonide agents dashboard. Served by `exebox-ci` on the hub, through Pangolin.

- Base URL: `https://ci.<base-domain>/telemetry/v1`
- Header: `Authorization: Bearer <telemetry token>`
- Only `GET`. The token cannot change anything, and it is not used for anything else.
- Call it from the server side only. There are no CORS headers, and the token must not reach the browser.
- Data changes every 15 seconds at most. Poll no faster than that.

| Path | Returns |
|---|---|
| `/overview` | Workers and job counts |
| `/jobs?limit=50` | Newest jobs first, without samples. `limit` is 1 to 200 |
| `/jobs/<id>` | One job with its samples |

Errors are `{"error": "<text>"}` with status 400, 401, 404 or 405. If the service has no token configured, every path is
a plain-text 404.

**Show branch and job names as plain text, never as HTML.** They come from GitHub, and a fork can choose them.

## Conventions

- `schema` is `1`. It is raised only for a change that breaks readers. New fields may appear at any time.
- Times are ISO 8601 in UTC. Sizes are bytes. Durations are whole seconds.
- CPU is a percentage of **one** core: 200 means two cores fully used.
- `null` means unknown or not yet.

## `GET /overview`

```json
{
  "schema": 1,
  "generated_at": "2026-12-25T10:00:30.000Z",
  "preferred": null,
  "workers": [
    {
      "name": "exebox-oci-a",
      "arch": "arm64",
      "isolation": "container",
      "enabled": true,
      "online": true,
      "last_seen_at": "2026-12-25T10:00:02.000Z",
      "paused_until": null,
      "slots": { "total": 1, "used": 1, "free": 0 },
      "load": {
        "cpus": 4,
        "load_1m": 0.5,
        "memory_total_bytes": 25769803776,
        "memory_used_bytes": 8589934592
      }
    }
  ],
  "counts": { "queued": 0, "running": 1, "denied": 0 }
}
```

| Field | Meaning |
|---|---|
| `arch` | `x64` or `arm64` |
| `isolation` | `container` or `virtual-machine` |
| `preferred` | Worker tried first, or `null` for automatic. Changed through [CONTROL.md](CONTROL.md) |
| `enabled` | `false` when the user switched the worker off. `slots.free` does not take this into account |
| `last_seen_at` | Last time the worker answered. `null` if it has not since the service started |
| `paused_until` | Set while the worker is skipped after a failed create |
| `slots.used` | Sandboxes that exist, including starting ones. `null` when offline |
| `load` | `null` when offline or not yet read. `load_1m` can be `null` |
| `counts.denied` | Queued jobs that will never run here. The reason is in the job |

## `GET /jobs` and `GET /jobs/<id>`

`/jobs` returns `{ "schema", "generated_at", "jobs": [<job>, ...] }`.
`/jobs/<id>` returns `{ "schema", "generated_at", "job": <job> }`, where the job also has `samples`.

```json
{
  "id": 159931480131,
  "name": "ci",
  "run_id": 51734681682,
  "run_attempt": 1,
  "url": "https://github.com/carbon-ide/carbonide-app/actions/runs/51734681682/job/159931480131",
  "workflow": ".github/workflows/ci.yml",
  "event": "pull_request",
  "branch": "feat/example",
  "sha": "abc123",
  "status": "completed",
  "result": "success",
  "denied_reason": null,
  "worker": "exebox-oci-a",
  "runner": "ci-1a2b3c4d",
  "queued_at": "2026-12-25T09:58:00Z",
  "started_at": "2026-12-25T09:58:20Z",
  "completed_at": "2026-12-25T09:59:50Z",
  "queue_seconds": 20,
  "duration_seconds": 90,
  "usage": {
    "samples": 5,
    "cpu_percent_avg": 145.2,
    "cpu_percent_max": 198.7,
    "memory_bytes_max": 1610612736
  },
  "samples": [
    { "at": "2026-12-25T09:58:45.000Z", "cpu_percent": 151.3, "memory_bytes": 1288490188 }
  ]
}
```

| Field | Meaning |
|---|---|
| `status` | GitHub's job status: `queued`, `in_progress`, `completed`, and rarely `waiting`, `pending` or `requested` |
| `result` | GitHub's conclusion once completed: `success`, `failure`, `cancelled`, `timed_out` and others |
| `denied_reason` | Why the job gets no sandbox, such as `code comes from a fork`. Otherwise `null` |
| `queue_seconds` | Time until a runner took the job, still counting while it waits. Includes creating the sandbox |
| `duration_seconds` | Still counting while the job runs. `null` before it starts |
| `usage` | `null` until the first sample. Jobs under about 30 seconds may have none |
| `samples` | One per 15 seconds, at most the last 240. Measures the whole sandbox |

## Limits

- Keeps the newest 200 jobs, only for this service's label. Older ones are dropped.
- History survives a restart. CPU and memory from while the service was down are missing.
- A job's end is seen when its webhook arrives, or within about 60 seconds.
