import { collectDashboardSnapshot } from "@/lib/incus/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const snapshot = await collectDashboardSnapshot();
  return Response.json({ workers: snapshot.workers, ts: snapshot.ts });
}
