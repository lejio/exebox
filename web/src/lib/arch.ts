/** Wire arch values used by fleet / Ansible / Newt. */
export type ExeboxArch = "amd64" | "arm64";

export const ARCH_OPTIONS: Array<{ value: ExeboxArch; label: string }> = [
  { value: "amd64", label: "x86" },
  { value: "arm64", label: "ARM" },
];

export function formatArchLabel(arch: string | undefined): string {
  if (!arch) return "unknown";
  const hit = ARCH_OPTIONS.find((o) => o.value === arch);
  return hit?.label ?? arch;
}
