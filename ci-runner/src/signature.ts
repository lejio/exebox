import { createHmac, timingSafeEqual } from "node:crypto";

/** Check GitHub's `X-Hub-Signature-256` header against the raw request body. */
export function verifySignature(
  secret: string,
  body: Buffer,
  header: string | undefined,
): boolean {
  if (!secret || !header || !/^sha256=[0-9a-f]{64}$/.test(header)) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(header.slice(7), "hex"));
}
