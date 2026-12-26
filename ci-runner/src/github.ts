import { createSign } from "node:crypto";
import type { Config } from "./config.js";
import type { Run } from "./policy.js";

export type Job = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  attempt: number;
  url: string;
  branch: string | null;
  sha: string;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  labels: string[];
  runnerName: string | null;
  run: Run;
};

export type JitRunner = { id: number; jitConfig: string };

export interface GitHub {
  /** Jobs of all queued and running runs, plus the runs in `runIds`. */
  jobs(runIds: number[]): Promise<Job[]>;
  createJitRunner(name: string, labels: string[]): Promise<JitRunner>;
  /** Null when GitHub no longer knows the runner, i.e. its job is over. */
  getRunner(id: number): Promise<{ busy: boolean } | null>;
  /** False when GitHub refuses, which it does while the runner has a job. */
  removeRunner(id: number): Promise<boolean>;
}

type RawRun = {
  id: number;
  event: string;
  path: string;
  head_repository: { full_name: string } | null;
};

type RawJob = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  html_url: string;
  head_branch: string | null;
  head_sha: string;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  labels: string[];
  runner_name: string | null;
};

const TIMEOUT_MS = 15_000;

/** Signed login for the GitHub App; valid for 9 minutes. */
export function appJwt(appId: string, privateKey: string, nowMs: number): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(nowMs / 1000);
  // `iat` is set back a minute so a slightly fast clock is still accepted.
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    iat: now - 60,
    exp: now + 540,
    iss: appId,
  })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(privateKey);
  return `${unsigned}.${signature.toString("base64url")}`;
}

export class GitHubClient implements GitHub {
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private readonly cfg: Config) {}

  async jobs(runIds: number[]): Promise<Job[]> {
    const repo = `/repos/${this.cfg.repo}/actions/runs`;
    const runs = new Map<number, RawRun>();
    for (const status of ["queued", "in_progress"]) {
      const page = await this.get<{ workflow_runs: RawRun[] }>(
        `${repo}?status=${status}&per_page=100`,
      );
      for (const run of page?.workflow_runs ?? []) runs.set(run.id, run);
    }
    for (const id of runIds) {
      if (runs.has(id)) continue;
      const run = await this.get<RawRun>(`${repo}/${id}`);
      if (run) runs.set(id, run);
    }

    const out: Job[] = [];
    for (const raw of runs.values()) {
      const page = await this.get<{ jobs: RawJob[] }>(
        `${repo}/${raw.id}/jobs?filter=latest&per_page=100`,
      );
      const run: Run = {
        id: raw.id,
        event: raw.event,
        path: raw.path,
        headRepo: raw.head_repository?.full_name ?? null,
      };
      for (const job of page?.jobs ?? []) {
        out.push({
          id: job.id,
          name: job.name,
          status: job.status,
          conclusion: job.conclusion,
          attempt: job.run_attempt,
          url: job.html_url,
          branch: job.head_branch,
          sha: job.head_sha,
          createdAt: job.created_at,
          startedAt: job.started_at,
          completedAt: job.completed_at,
          labels: job.labels,
          runnerName: job.runner_name || null,
          run,
        });
      }
    }
    return out;
  }

  async createJitRunner(name: string, labels: string[]): Promise<JitRunner> {
    const res = await this.request("POST", `${this.runners()}/generate-jitconfig`, {
      name,
      runner_group_id: this.cfg.github.runnerGroupId,
      labels,
      work_folder: "_work",
    });
    if (res.status !== 201) throw failure("create JIT runner", res);
    const body = (await res.json()) as {
      runner: { id: number };
      encoded_jit_config: string;
    };
    return { id: body.runner.id, jitConfig: body.encoded_jit_config };
  }

  getRunner(id: number): Promise<{ busy: boolean } | null> {
    return this.get<{ busy: boolean }>(`${this.runners()}/${id}`);
  }

  async removeRunner(id: number): Promise<boolean> {
    const res = await this.request("DELETE", `${this.runners()}/${id}`);
    if (res.status === 204 || res.status === 404) return true;
    if (res.status === 422) return false;
    throw failure("remove runner", res);
  }

  private runners(): string {
    return `/orgs/${this.cfg.org}/actions/runners`;
  }

  /** GET that maps 404 to null. */
  private async get<T>(path: string): Promise<T | null> {
    const res = await this.request("GET", path);
    if (res.status === 404) return null;
    if (!res.ok) throw failure(`GET ${path}`, res);
    return (await res.json()) as T;
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    return this.send(method, path, await this.installationToken(), body);
  }

  private async installationToken(): Promise<string> {
    if (this.token && this.token.expiresAt - Date.now() > 5 * 60_000) {
      return this.token.value;
    }
    const { appId, installationId, privateKey } = this.cfg.github;
    const res = await this.send(
      "POST",
      `/app/installations/${installationId}/access_tokens`,
      appJwt(appId, privateKey, Date.now()),
      // Ask for no more than this service uses, even if the App has more.
      {
        repositories: [this.cfg.repo.split("/")[1]],
        permissions: {
          actions: "read",
          organization_self_hosted_runners: "write",
        },
      },
    );
    if (res.status !== 201) throw failure("get installation token", res);
    const json = (await res.json()) as { token: string; expires_at: string };
    this.token = { value: json.token, expiresAt: Date.parse(json.expires_at) };
    return json.token;
  }

  private send(
    method: string,
    path: string,
    token: string,
    body?: unknown,
  ): Promise<Response> {
    return fetch(`${this.cfg.github.apiUrl}${path}`, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "User-Agent": "exebox-ci-runner",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }
}

/** Status only: response bodies could hold tokens. */
function failure(what: string, res: Response): Error {
  return new Error(`GitHub: ${what} failed with HTTP ${res.status}`);
}
