import { readFileSync, renameSync, writeFileSync } from "node:fs";

/** Which machines the user lets CI use. */
export interface Choices {
  enabled(worker: string): boolean;
  /** Worker to try first, or null for automatic placement. */
  preferred(): string | null;
}

export const ALL_ENABLED: Choices = {
  enabled: () => true,
  preferred: () => null,
};

type State = { disabled: string[]; preferred: string | null };

function parse(text: string): State {
  const saved = JSON.parse(text) as Record<string, unknown> | null;
  const { version, disabled, preferred } = saved ?? {};
  if (
    version !== 1 ||
    !Array.isArray(disabled) ||
    !disabled.every((n) => typeof n === "string") ||
    (preferred !== null && typeof preferred !== "string")
  ) {
    throw new Error("unexpected content");
  }
  return { disabled, preferred };
}

/**
 * The user's machine choices, kept in a file.
 *
 * With no file, every machine is enabled. If the file cannot be read, every
 * machine is disabled: a machine the user switched off must not start running
 * jobs because of a damaged file, and jobs wait in GitHub meanwhile.
 */
export class Switches implements Choices {
  private state: State = { disabled: [], preferred: null };
  private broken = false;

  constructor(
    private readonly file: string,
    private readonly workers: string[],
    private readonly log: (message: string) => void = console.log,
    private readonly now: () => number = Date.now,
  ) {
    try {
      this.state = parse(readFileSync(file, "utf8"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      this.broken = true;
      this.state = { disabled: [...workers], preferred: null };
      this.log(
        `switches: cannot use ${file} (${(err as Error).message}). ` +
          "All workers are DISABLED until you enable them again",
      );
    }
  }

  has(worker: string): boolean {
    return this.workers.includes(worker);
  }

  enabled(worker: string): boolean {
    return !this.state.disabled.includes(worker);
  }

  preferred(): string | null {
    const { preferred } = this.state;
    return preferred !== null && this.has(preferred) ? preferred : null;
  }

  setEnabled(worker: string, enabled: boolean): void {
    if (this.enabled(worker) === enabled) return;
    const others = this.state.disabled.filter((n) => n !== worker);
    this.save({
      ...this.state,
      disabled: enabled ? others : [...others, worker],
    });
    this.log(`switches: ${worker} ${enabled ? "enabled" : "disabled"}`);
  }

  setPreferred(worker: string | null): void {
    if (this.preferred() === worker) return;
    this.save({ ...this.state, preferred: worker });
    this.log(`switches: preferred worker is ${worker ?? "automatic"}`);
  }

  /** Throws, changing nothing, when the choice cannot be stored. */
  private save(next: State): void {
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify({ version: 1, ...next }));
    if (this.broken) {
      const kept = `${this.file}.broken-${this.now()}`;
      renameSync(this.file, kept);
      this.broken = false;
      this.log(`switches: kept the unusable file as ${kept}`);
    }
    renameSync(temp, this.file);
    this.state = next;
  }
}
