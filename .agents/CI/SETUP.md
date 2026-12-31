# CI runners — what you must set up

The order matters: **one worker and one test job first**, and `ci.yml` last. Do not paste any
key, token or secret into a chat or commit.

Read "Containers compared with VMs" in [SECURITY.md](SECURITY.md) before you start.

## Part A. One test job on exebox-oci-a

### Who does what, and how to undo it

"Claude" means a Claude session over SSH, **only after you approve that step**.

| Step | Who | What it changes | Undo |
|---|---|---|---|
| A1 Update and reboot the worker | Claude | Installs updates; the machine is offline for a few minutes | None. Updates stay |
| A2 GitHub settings and App | **You** | Fork approval setting, a GitHub App, runner group access | Delete the App; set both settings back |
| A3.1 Certificate on the hub | Claude | Creates `/etc/exebox/ci` with a new key and certificate | Delete that folder |
| A3.2 Worker setup | Claude | Adds an Incus project, network, ACL, disk pool, certificate and two UFW rules. Sets the firewall start order. May install `btrfs-progs` | `worker-remove.sh --yes`; the start order and package stay |
| A3.3 Image build | Claude | Adds an image of a few GB; keeps the CPUs busy for some minutes | Same |
| A3.4 Isolation check | Claude | Nothing lasting: one sandbox, deleted afterwards | Not needed |
| A4.1 Settings on the hub | Claude | Adds `ci.env` and `workers.json` to `/etc/exebox/ci` | Delete them |
| A4.2 Secrets on the hub | **You** | App private key, webhook secret, two token hashes | Delete the files, and revoke the key in the App |
| A4.3 Start the service | Claude | Builds an image on the hub and runs one container, limited to 192 MiB | `docker compose -f ci-runner/deploy/docker-compose.yml down -v --rmi local` |
| A4.4 Pangolin resource | **You** | Makes `ci.<base-domain>` public | Delete the resource |
| A5 Test branch | Either | One branch on `carbonide-app` | Delete the branch |

You do A2, A4.2 and A4.4 because they need your logins or secrets, which Claude must not see.

### A1. Update the worker

Containers rely on the worker's kernel, so update and reboot **before** it runs CI. One machine at a time, and at a time
when its other services may go down for a few minutes (`--with-new-pkgs` matters: without it, new kernels are held back):

```bash
sudo apt-get update && sudo apt-get upgrade --with-new-pkgs
```
```bash
sudo reboot
```

Have your provider's console at hand in case the machine does not come back.

**Firewall start order.** Oracle's images load their own rules next to UFW, ending in "reject all forwarding". Both start
at the same moment, and if Oracle's come first, no sandbox on the machine has internet, warm-pool ones included.
`worker-setup.sh` makes UFW start first from then on, and refuses to run while the order is wrong.

### A2. GitHub

You need owner rights on the `carbon-ide` organization. Keep the webhook secret and private key in a password manager
until A4. GitHub shows the first webhook delivery as failed, because nothing answers at that address before A4.

1. `carbonide-app` → Settings → Actions → General → "Approval for running fork pull request workflows from
   contributors" → **Require approval for all external contributors**.
2. Create a GitHub App owned by `carbon-ide` (Organization settings → Developer settings → GitHub Apps):

   | Field | Value |
   |---|---|
   | Webhook | **Active** |
   | Webhook URL | `https://ci.<base-domain>/webhook` |
   | Webhook secret | Output of `openssl rand -hex 32` |
   | Repository permission | Actions: **Read-only** |
   | Organization permission | Self-hosted runners: **Read and write** |
   | Subscribe to events | **Workflow job** |
   | Where can it be installed | Only on this account |

3. Generate a private key for the App. Note the **App ID**.
4. Install the App **only** on `carbonide-app`. The number at the end of the installation page's URL is the
   **installation ID**.
5. Organization settings → Actions → Runner groups: limit the group to `carbonide-app` and turn on **Allow public
   repositories**. The default group works on every plan and normally has ID 1;
   its page URL shows the ID. Public repositories are off by default, and without this no job ever starts.

### A3. Certificate and worker

1. On the **hub**, create the certificate, so that its key never leaves the hub:

   ```bash
   sudo install -d -m 0750 -o root -g 10090 /etc/exebox/ci
   ```
   ```bash
   sudo openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-384 -nodes -days 730 -subj /CN=exebox-ci -keyout /etc/exebox/ci/exebox-ci.key -out /etc/exebox/ci/exebox-ci.crt
   ```

   Then let the service's group read both files. The key is otherwise readable by root only, and the service cannot start:

   ```bash
   sudo chown root:10090 /etc/exebox/ci/exebox-ci.key /etc/exebox/ci/exebox-ci.crt && sudo chmod 0640 /etc/exebox/ci/exebox-ci.key /etc/exebox/ci/exebox-ci.crt
   ```

2. Copy `exebox-ci.crt` (not the key) and `ci-runner/deploy` and `ci-runner/image` to **exebox-oci-a**, then run there.
   The public addresses are in Pangolin's site list:

   ```bash
   sudo ci-runner/deploy/worker-setup.sh --isolation container --slots 1 --memory-gib 8 --disk-gib 15 --public-ip <exebox-oci-a IP> --hub-ip <hub IP> --block <exebox-oci-b IP> --block <exebox-contabo IP> --cert exebox-ci.crt
   ```

   `--public-ip` matters: an Oracle machine only knows its private address, so its public one would not be blocked. Note
   the Incus fingerprint that this prints.
3. Build the image:

   ```bash
   sudo ci-runner/image/build-image.sh
   ```
4. Check what a job can reach. **Stop if it prints `FAIL`.**

   ```bash
   sudo ci-runner/deploy/verify-isolation.sh <hub IP> <exebox-oci-a IP> <exebox-oci-b IP> <exebox-contabo IP>
   ```

### A4. Hub

All files go in `/etc/exebox/ci/`, owned `root:10090` with mode `0640`.

1. Settings, no secrets:

   | File | Content |
   |---|---|
   | `workers.json` | Only the exebox-oci-a entry of `ci-runner/deploy/workers.example.json`, with its fingerprint |
   | `ci.env` | Copy of `ci-runner/deploy/ci.env.example` with the IDs filled in, plus `EXEBOX_CI_WORKFLOWS=.github/workflows/exebox-test.yml` |

2. Secrets, which **you** put there yourself:

   | File | Content |
   |---|---|
   | `github-app.pem` | App private key |
   | `webhook-secret` | The webhook secret |
   | `telemetry-token`, `control-token` | `sha256:` followed by the hash of each token; see part D |

3. Check that no sandbox is named `ci`, then start the service on the hub:

   ```bash
   sudo docker compose -f ci-runner/deploy/docker-compose.yml up -d --build
   ```
4. In Pangolin, add an HTTP resource `exebox-ci`: subdomain `ci`, target `http://exebox-ci:3090`, SSO **off**, same site as
   the existing `exebox-agent` resource. `https://ci.<base-domain>/health` must answer `ok`.

### A5. The test job

Push a branch named `ci/exebox-test` to `carbonide-app` with one new file, `.github/workflows/exebox-test.yml`. It needs
no pull request and changes nothing on `main`:

```yaml
name: exebox test
on:
  push:
    branches: [ci/exebox-test]
permissions:
  contents: read
jobs:
  test:
    runs-on: [exebox, arm64]
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: '22'
          cache: npm
      - run: npm ci
      - run: npm test
      - run: npm run typecheck
      - run: npm run build
```

It worked if the job passes, `incus list --project exebox-ci` on the worker shows one container during the job and none a
minute later, and the log (`docker logs exebox-ci`) shows how long the runner took to start.

## Part B. The other two workers

1. Repeat A3 steps 2 to 4 on **exebox-oci-b** with the same options, and on **exebox-contabo** with
   `--isolation virtual-machine` and without `--memory-gib` and `--disk-gib`. Each time, `--public-ip` is that machine and `--block` the other two.
2. Add both to `workers.json` and restart the service with `docker restart exebox-ci`.
3. Repeat the test job with `runs-on: [exebox, x64]`, then with `runs-on: exebox`.
4. Restart one worker's Incus during a quiet moment and check that jobs go to the others.

## Add another machine

Once the hub service runs, one command adds any Ubuntu machine. Run it on your own machine, which needs SSH keys for the
hub and the new machine, `sudo` without a password on both, and the exebox CLI's config (for Pangolin):

```bash
ci-runner/deploy/add-worker.sh exebox-beelink me@192.168.1.50 --slots 1 --cpus 8 --memory-gib 16
```

It installs Incus, the firewall and the tunnel client, connects the tunnel, creates the isolated project, builds the image,
checks the isolation, and only then adds the machine to `workers.json` and restarts the service. Running jobs go on.

- `--cpus`, `--memory-gib` and `--disk-gib` are **per job**. `--slots` is the number of jobs at once.
  Keep slots times CPUs at or below the machine's threads. With 3 jobs of 10 CPUs on 16 threads, a test with a time limit failed;
  with 3 of 5 all passed.
- `--prefer` makes jobs try this machine first.
- With KVM, jobs run in VMs, else in containers. `--isolation` overrides that; read [SECURITY.md](SECURITY.md) first.
- The machine connects out to the hub, so a home router needs no open port.
- List the public addresses of the other workers in `~/.config/exebox/ci-blocked-ips`, one per line. Jobs cannot reach them.
- If the firewall is off and the machine offers other services, it stops and names their ports. Allow the ones you need,
  then add `--enable-firewall`.
- It is safe to run again, for example after a failure or with other limits. A job running there can make the isolation
  check fail, because it needs a free slot. `--rebuild-image` makes a new image.

To take a machine out: remove it from `workers.json`, restart the service, run `worker-remove.sh --yes` on it, and delete its
site and its `incus-<name>` resource in Pangolin.

## Part C. Switch Carbonide's CI

Only after part B works. This makes the choice between GitHub and exebox a variable that you change on GitHub. In
`carbonide-app`'s `ci.yml`:

```yaml
runs-on: ${{ (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) && vars.CI_RUNNER || 'ubuntu-26.04' }}
timeout-minutes: 15
```

| `CI_RUNNER` | Pushes and your own pull requests | Fork pull requests |
|---|---|---|
| Not set | GitHub (`ubuntu-26.04`) | GitHub |
| `exebox` | exebox | GitHub |

1. Remove the `EXEBOX_CI_WORKFLOWS` line from `ci.env`, which allows `ci.yml` again, and recreate the container with the
   command in A4. Redeploy the exebox dashboard and update the CLI, so that no sandbox can be named `ci`.
2. Merge the `ci.yml` change. Nothing moves yet, because the variable is not set.
3. In `carbonide-app` → Settings → Secrets and variables → Actions → **Variables** → New repository variable, add
   `CI_RUNNER` with the value `exebox`. Check the spelling: with a wrong label, jobs wait until GitHub fails them after 24 hours.

If arm64 failed in part A, switch both OCI machines off in the dashboard, which leaves Contabo.

**To go back to GitHub's runner:** delete the variable. New runs use GitHub at once. Cancel any run still waiting for
exebox and push again.

GitHub's docs confirm that `vars` works in `runs-on` and that an unset variable is an empty string. The expression was
checked with GitHub's own `@actions/expressions` library for pushes, own, fork and deleted-fork pull requests, not on GitHub itself.

## Part D. Tokens for the dashboard

The dashboard uses two tokens: one only reads, the other changes the machine switches. For each:

1. Create it with `openssl rand -hex 32`. Store it in the Vercel project of the agents dashboard as a sensitive,
   server-only variable. The two must be different, or the service will not start.
2. Put only its hash on the hub. Each command asks for the token without showing it.

   Telemetry token:

   ```bash
   read -rsp 'Telemetry token: ' T && printf 'sha256:%s\n' "$(printf %s "$T" | sha256sum | cut -d' ' -f1)" | sudo tee /etc/exebox/ci/telemetry-token >/dev/null; unset T
   ```

   Control token:

   ```bash
   read -rsp 'Control token: ' T && printf 'sha256:%s\n' "$(printf %s "$T" | sha256sum | cut -d' ' -f1)" | sudo tee /etc/exebox/ci/control-token >/dev/null; unset T
   ```

To run without the switches, remove the `EXEBOX_CI_CONTROL_TOKEN_FILE` line from `ci.env`. Earlier choices still hold.

The formats are in [TELEMETRY.md](TELEMETRY.md) and [CONTROL.md](CONTROL.md).

## Upkeep

- Rebuild the image on every worker monthly, while no job runs, after updating the versions and checksums in
  `ci-runner/image/provision.sh`. GitHub stops giving jobs to a runner more than 63 days behind a newer release.
- Install kernel updates on every worker that uses containers promptly, and reboot.
- To drain a worker, switch it off in the agents dashboard, or set its `slots` to 0 in `workers.json` and restart.
- The Incus client certificate lasts 730 days.

## Remove everything

Delete the `CI_RUNNER` variable, stop the hub service, and remove the Pangolin resource and the App. On each worker,
run `sudo ci-runner/deploy/worker-remove.sh --yes`. It deletes only what the setup made, and stops any running job.
