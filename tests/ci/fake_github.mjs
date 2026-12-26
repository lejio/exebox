/** Stand-in for the GitHub endpoints that ci-runner calls. */
import { createHmac, verify } from "node:crypto";
import http from "node:http";

export class FakeGitHub {
  runs = new Map();
  jobs = new Map();
  runners = new Map();
  /** Problems a real GitHub would reject; tests assert this stays empty. */
  violations = [];
  tokenRequests = [];
  down = false;
  #nextId = 100;

  constructor({ repo, publicKey, secret }) {
    Object.assign(this, { repo, publicKey, secret });
  }

  async start() {
    this.server = http.createServer((req, res) => this.#handle(req, res));
    await new Promise((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${this.server.address().port}`;
  }

  stop() {
    this.server.closeAllConnections();
    this.server.close();
  }

  queueJob({
    headRepo = this.repo,
    event = "pull_request",
    path = ".github/workflows/ci.yml",
    labels = ["exebox"],
  } = {}) {
    const run = {
      id: this.#nextId++,
      status: "queued",
      event,
      path,
      head_repository: headRepo && { full_name: headRepo },
    };
    const job = {
      id: this.#nextId++,
      run_id: run.id,
      status: "queued",
      labels,
      runner_name: null,
      name: "ci",
      conclusion: null,
      run_attempt: 1,
      html_url: `https://github.com/${this.repo}/actions/runs/${run.id}`,
      head_branch: "main",
      head_sha: "abc123",
      created_at: new Date().toISOString(),
      started_at: null,
      completed_at: null,
    };
    this.runs.set(run.id, run);
    this.jobs.set(job.id, job);
    return job;
  }

  /** What GitHub does when a runner connects and there is a queued job. */
  assign(job, encodedJitConfig) {
    const runner = [...this.runners.values()].find((r) => r.jit === encodedJitConfig);
    if (!runner) throw new Error("no runner has this JIT config");
    if (runner.used) throw new Error("a JIT runner takes only one job");
    runner.used = runner.busy = true;
    job.status = this.runs.get(job.run_id).status = "in_progress";
    job.runner_name = runner.name;
    job.started_at = new Date().toISOString();
    return runner;
  }

  finish(job) {
    job.conclusion = "success";
    job.completed_at = new Date().toISOString();
    job.status = this.runs.get(job.run_id).status = "completed";
    for (const [id, r] of this.runners) {
      if (r.name === job.runner_name) this.runners.delete(id);
    }
  }

  async webhook(port, job, { secret = this.secret, event = "workflow_job", repo = this.repo } = {}) {
    const body = JSON.stringify({
      action: job.status,
      workflow_job: job,
      repository: { full_name: repo },
    });
    const res = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GitHub-Event": event,
        "X-Hub-Signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
      },
      body,
    });
    return res.status;
  }

  async #handle(req, res) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
    const url = new URL(req.url, "http://x");
    const send = (status, json) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(json === undefined ? undefined : JSON.stringify(json));
    };
    if (this.down) return send(503, {});
    const token = (req.headers.authorization || "").replace("Bearer ", "");
    const route = `${req.method} ${url.pathname}`;

    if (route === "POST /app/installations/42/access_tokens") {
      const [h, p, sig] = token.split(".");
      const ok = verify("RSA-SHA256", Buffer.from(`${h}.${p}`), this.publicKey, Buffer.from(sig, "base64url"));
      const claims = JSON.parse(Buffer.from(p, "base64url"));
      if (!ok || claims.iss !== "7" || claims.exp - claims.iat > 600) {
        this.violations.push("bad App JWT");
        return send(401, {});
      }
      this.tokenRequests.push(body);
      return send(201, {
        token: "installation-token",
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      });
    }
    if (token !== "installation-token") {
      this.violations.push(`no token on ${route}`);
      return send(401, {});
    }

    const runs = `/repos/${this.repo}/actions/runs`;
    if (route === `GET ${runs}`) {
      const status = url.searchParams.get("status");
      return send(200, { workflow_runs: [...this.runs.values()].filter((r) => r.status === status) });
    }
    const one = url.pathname.startsWith(`${runs}/`) && url.pathname.slice(runs.length + 1).split("/");
    if (one && req.method === "GET") {
      const run = this.runs.get(Number(one[0]));
      if (!run) return send(404, {});
      if (one[1] !== "jobs") return send(200, run);
      return send(200, { jobs: [...this.jobs.values()].filter((j) => j.run_id === run.id) });
    }

    const org = `/orgs/${this.repo.split("/")[0]}/actions/runners`;
    if (route === `POST ${org}/generate-jitconfig`) {
      const id = this.#nextId++;
      const jit = `jit-secret-${id}`;
      this.runners.set(id, { id, jit, name: body.name, labels: body.labels, busy: false, used: false });
      return send(201, { runner: { id, name: body.name }, encoded_jit_config: jit });
    }
    if (url.pathname.startsWith(`${org}/`)) {
      const id = Number(url.pathname.slice(org.length + 1));
      const runner = this.runners.get(id);
      if (!runner) return send(404, {});
      if (req.method === "GET") return send(200, { id, busy: runner.busy });
      if (req.method === "DELETE") {
        if (runner.busy) return send(422, {});
        this.runners.delete(id);
        return send(204);
      }
    }
    this.violations.push(`unexpected call ${route}`);
    return send(404, {});
  }
}
