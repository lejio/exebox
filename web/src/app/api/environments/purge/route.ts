import { purgeEnvironments } from "@/lib/incus/purge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PurgeBody = {
  /** Must be the literal string `purge`. */
  confirm?: string;
  /** When set, only these aliases are destroyed. When omitted, all live environments. */
  names?: string[];
};

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as PurgeBody;
    if (body.confirm?.trim() !== "purge") {
      return Response.json(
        { error: 'confirm must be the string "purge"' },
        { status: 400 },
      );
    }
    const names = Array.isArray(body.names)
      ? body.names.map((n) => String(n ?? "").trim()).filter(Boolean)
      : undefined;
    const { results, ts } = await purgeEnvironments(
      names && names.length > 0 ? { names } : undefined,
    );
    const failed = results.filter((r) => !r.ok);
    const purged = results.filter((r) => r.ok);
    return Response.json({
      ts,
      purged: purged.length,
      failed: failed.length,
      results,
      ...(failed.length > 0
        ? {
            error:
              failed.length === results.length
                ? "all purges failed"
                : `${failed.length} of ${results.length} purges failed`,
          }
        : {}),
    }, { status: failed.length > 0 && purged.length === 0 ? 502 : 200 });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return Response.json({ error: message }, { status: 502 });
  }
}
