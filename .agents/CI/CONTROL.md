# CI runners — control API

Lets the Carbonide agents dashboard choose which machines CI runs on. Served by `exebox-ci` on the hub, through Pangolin.

- Base URL: `https://ci.<base-domain>/control/v1`
- Header: `Authorization: Bearer <control token>`. This is not the telemetry token, and neither works in place of the other.
- Call it from the server side only, and only for a signed-in user who may change CI.
- Without a configured control token, every `/control` path is 404.

| Request | Body |
|---|---|
| `PUT /control/v1/workers/<name>` | `{"enabled": true}` or `{"enabled": false}` |
| `PUT /control/v1/preferred` | `{"worker": "<name>"}`, or `{"worker": null}` for automatic |

Success is 200 with the same JSON as `GET /telemetry/v1/overview`, already showing the change. The body must hold exactly
the field shown and be at most 1 KiB.

| Error | When |
|---|---|
| 400 | Bad or oversized body |
| 401 | Missing or wrong token |
| 404 | Unknown worker or path |
| 405 | Any method but `PUT` |
| 500 | The choice could not be saved. Nothing changed |

Errors are `{"error": "<text>"}`, except the 404 when no control token is configured, which is plain text.

## What the switches do

- **Disabled worker:** gets no new sandbox. Its idle runners are removed from GitHub and deleted, and a sandbox still
  being created is dropped. A running job finishes, so `slots.used` can stay above 0 for a while.
- **Preferred worker:** gets the next sandbox if it is enabled, online, not paused, has a free slot and fits the job's
  labels. Otherwise the worker with the most free slots does. An idle runner elsewhere is still used first.
- **All workers disabled:** jobs stay queued. GitHub fails a job that has been queued for 24 hours.

The API cannot add workers, change slots, or change the fork rules.

## Where choices are kept

In `switches.json`, next to the telemetry history. With no file, every worker is enabled and none is preferred. Workers
missing from `workers.json` are ignored.

**If the file is damaged, every worker is disabled** until someone enables it again, and the log says so. Otherwise a
machine you had switched off could start running jobs. The damaged file is kept as `switches.json.broken-<time>` at the
next change.
