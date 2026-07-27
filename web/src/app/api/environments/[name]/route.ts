import { purgeEnvironment } from "@/lib/incus/purge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ name: string }> },
) {
  try {
    const { name } = await ctx.params;
    if (!name?.trim()) {
      return Response.json({ error: "name is required" }, { status: 400 });
    }
    const result = await purgeEnvironment(decodeURIComponent(name));
    if (!result.ok) {
      const status = /not found/i.test(result.error ?? "") ? 404 : 502;
      return Response.json(
        { error: result.error ?? "purge failed", ...result },
        { status },
      );
    }
    return Response.json({ ...result, deleted: true, ts: Date.now() });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return Response.json({ error: message }, { status: 502 });
  }
}
