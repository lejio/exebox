import { spawn } from "node:child_process";
import type { ProvisionerConfig } from "./config.js";

export type AnsibleRunResult = {
  code: number;
  stdout: string;
  stderr: string;
};

export async function runPlaybook(
  cfg: ProvisionerConfig,
  playbook: string,
  limit: string,
  extraArgs: string[] = [],
): Promise<AnsibleRunResult> {
  if (cfg.dryRun) {
    return {
      code: 0,
      stdout: `[dry-run] ansible-playbook ${playbook} --limit ${limit}\n`,
      stderr: "",
    };
  }
  const args = [
    playbook,
    "-i",
    cfg.ansibleInventoryTf,
    "-i",
    cfg.fleetInventoryPath,
    "--limit",
    limit,
    ...extraArgs,
  ];
  return new Promise((resolve) => {
    const child = spawn("ansible-playbook", args, {
      cwd: cfg.ansibleDir,
      env: process.env,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}
