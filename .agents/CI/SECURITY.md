# CI runners — security design

Assumption: **every job is hostile.** A dependency can be malicious, and the code may get root inside its sandbox. The
design limits what that code can reach and how long it lives.

## Containers compared with VMs

**A container is a weaker wall than a VM.** A job in a container talks directly to the worker's own Linux kernel. One
kernel bug that allows privilege escalation gives the job root on the whole machine: every other sandbox, the Newt
tunnel credentials and all of Incus. In a VM, the job has its own kernel and would also need a hypervisor bug. Linux
kernel bugs of this kind are found regularly; hypervisor escapes are much rarer. No container setting removes this risk.

| Sandbox | Use it on | What a successful escape reaches |
|---|---|---|
| VM | Any worker with KVM, and every worker that hosts something valuable | The worker, after a hypervisor bug |
| Container | Workers without KVM | The worker, its other sandboxes and its tunnel to the hub, after a kernel bug |

Keep nothing valuable on a worker that runs CI in containers, and install its kernel updates and reboot promptly. If that
is not acceptable, set its `slots` to 0.

Containers are hardened as far as Incus allows: unprivileged, each with its own user range, no nesting, no intercepted
or low-level settings, AppArmor required, limited CPU, memory and processes, and a disk pool of fixed size. The
Incus project refuses containers that lack the user-range setting.

## What protects what

| Threat | Control | Where |
|---|---|---|
| Fork pull request runs here | No setting allows it. The service gives fork jobs nothing, and offers no runner at all while one waits for our label | `policy.ts`, `controller.ts` |
| Fork run starts without review | Approval required for all external contributors | GitHub setting (you) |
| One job affects the next | One sandbox per job; the runner accepts one job | `controller.ts` |
| Job attacks other sandboxes, the hub, other workers or the Incus API | Separate network. Private ranges and the hub's and workers' addresses are dropped. CI sandboxes cannot reach each other | `worker-setup.sh` |
| Job reaches its own worker through its public address | `--public-ip` is blocked too, and required where the machine only knows a private address | `worker-setup.sh` |
| Job reads the cloud account's credentials (OCI metadata) | `169.254.0.0/16` is dropped | `worker-setup.sh` |
| Job starves the worker | CPU and memory limits, half CPU weight for containers, slots per worker, 30-minute limit | profile and project limits |
| Job fills the worker's disk | VM disks are 20 GiB. Containers share one fixed-size file | `worker-setup.sh` |
| Job sends spam or scans | Outbound TCP 80 and 443 only, plus DNS to two resolvers | network ACL |
| exebox-ci on the hub is taken over | Its certificate reaches only the `exebox-ci` project on each worker | restricted certificate |
| Forged or replayed webhook | HMAC-SHA256 on the raw body. A webhook only wakes the service; GitHub's API decides | `server.ts`, `controller.ts` |
| Impersonated Incus server steals a runner config | Fingerprint required per worker, checked before any request is sent | `incus.ts` |
| Telemetry token leaks | It can only read job and worker data. The hub stores only its hash | `server.ts` |
| Control token leaks | It can only switch listed workers on or off and prefer one: at worst CI stops, or runs on a machine you had switched off. It cannot add workers, raise slots or allow forks. Every change is logged | `server.ts`, `switches.ts` |
| Damaged switch file turns a machine back on | All workers are disabled until the user chooses again | `switches.ts` |
| Secrets in logs or sandboxes | Tokens and runner configs are never logged. The App key never leaves the hub | all |

## Known limits

- **Fork jobs: one short gap remains.** If a runner is already idle when an approved fork job asks for our label, GitHub
  can hand it over within moments. The service then deletes that sandbox: normally as soon as the webhook arrives, at
  worst after about 60 seconds. A fork can only ask for the label by editing the workflow in its pull request, so check
  workflow changes before approving a fork's run.
- **An approved fork job that asks for our label pauses CI** until it is cancelled. That is deliberate.
- **Anyone with write access can run code here**, since pushing a branch is enough.
- **Outbound HTTPS is open**, because npm and GitHub need it. Do not put secrets in workflows that use this label. The
  Claude review workflow holds a login token and stays elsewhere.
- **The dashboard can now change something here.** Whoever can use its CI switches, or read its server variables, can
  pause CI. The dashboard must check that the user is allowed to.
- **Disk and network speed are not limited**, so a heavy job can slow other sandboxes on the worker.
- **A container can still see some facts about the worker**, such as its kernel version.

## GitHub App permissions

| Permission | Level | Why |
|---|---|---|
| Organization → Self-hosted runners | Read and write | Create, read and remove JIT runners |
| Repository → Actions | Read | Receive `workflow_job`; look up jobs and runs |
| Repository → Metadata | Read | Always included |

Organization-level runners are used on purpose. The repository-level API needs `administration` write, which could
also change or delete the repository.
