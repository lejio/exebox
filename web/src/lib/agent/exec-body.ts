export type ExecRequest = {
  command: string[];
  timeout_sec?: number;
};

export type ExecResult = {
  exit_code: number;
  stdout: string;
  stderr: string;
};

export type ExecOpLike = {
  return?: number;
  metadata?: Record<string, unknown>;
};

export function parseExecBody(body: unknown): ExecRequest | { error: string } {
  if (!body || typeof body !== "object") {
    return { error: "JSON body required" };
  }
  const raw = body as Record<string, unknown>;
  const command = raw.command;
  if (!Array.isArray(command) || command.length === 0) {
    return { error: "command must be a non-empty string array" };
  }
  if (!command.every((c) => typeof c === "string")) {
    return { error: "command must be a non-empty string array" };
  }
  let timeout_sec: number | undefined;
  if (raw.timeout_sec !== undefined) {
    const n = Number(raw.timeout_sec);
    if (!Number.isFinite(n) || n < 1 || n > 600) {
      return { error: "timeout_sec must be between 1 and 600" };
    }
    timeout_sec = Math.floor(n);
  }
  return { command: command as string[], timeout_sec };
}

export function exitCodeFromOp(op: ExecOpLike): number {
  if (typeof op.return === "number") return op.return;
  const meta = op.metadata;
  if (meta && typeof meta.return === "number") return meta.return;
  return 0;
}

/** Build Incus exec POST body (for tests / callers). */
export function execRequestBody(command: string[]): Record<string, unknown> {
  return {
    command,
    "wait-for-websocket": false,
    interactive: false,
    "record-output": true,
  };
}

/** Map operation metadata to ExecResult (for tests). */
export function mapExecResult(
  op: ExecOpLike,
  stdout = "",
  stderr = "",
): ExecResult {
  return {
    exit_code: exitCodeFromOp(op),
    stdout,
    stderr,
  };
}
