import { getMetricHistory } from "@/lib/provisioner/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const worker = url.searchParams.get("worker") ?? undefined;
    const fromRaw = url.searchParams.get("from");
    const toRaw = url.searchParams.get("to");
    const limitRaw = url.searchParams.get("limit");
    const samples = await getMetricHistory({
      worker,
      from: fromRaw ? Number(fromRaw) : undefined,
      to: toRaw ? Number(toRaw) : undefined,
      limit: limitRaw ? Number(limitRaw) : 100,
    });
    return Response.json({ samples });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: message }, { status: 502 });
  }
}
