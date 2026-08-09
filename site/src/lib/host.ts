/** Base domain for app./docs. links on the marketing site. */
export function baseDomainFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return (
    env.NEXT_PUBLIC_EXEBOX_BASE_DOMAIN?.trim() ||
    env.EXEBOX_BASE_DOMAIN?.trim() ||
    "exebox.dev"
  );
}
