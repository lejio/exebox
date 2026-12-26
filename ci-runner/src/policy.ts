export type Run = {
  id: number;
  event: string;
  path: string;
  /** Repository the code comes from; null when a fork was deleted. */
  headRepo: string | null;
};

export type Policy = {
  repo: string;
  workflows: string[];
  events: string[];
};

/** Labels of a runner on a worker with this architecture. */
export function runnerLabels(label: string, arch: string): string[] {
  return ["self-hosted", "linux", arch, label];
}

/** Whether a runner with `labels` could take the job. `label` is required. */
export function matchesLabels(
  jobLabels: string[],
  labels: string[],
  label: string,
): boolean {
  const wanted = jobLabels.map((l) => l.toLowerCase());
  return wanted.includes(label) && wanted.every((l) => labels.includes(l));
}

export function isFork(run: Run, repo: string): boolean {
  return run.headRepo?.toLowerCase() !== repo.toLowerCase();
}

/** Why this run must not get a sandbox, or null when it may. */
export function denyReason(run: Run, policy: Policy): string | null {
  if (isFork(run, policy.repo)) return "code comes from a fork";
  if (!policy.events.includes(run.event)) {
    return `event '${run.event}' is not allowed`;
  }
  // GitHub can append the ref: ".github/workflows/ci.yml@refs/heads/main".
  const path = run.path.split("@")[0]!;
  if (!policy.workflows.includes(path)) {
    return `workflow '${path}' is not allowed`;
  }
  return null;
}
