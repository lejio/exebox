import { collectDashboardSnapshot } from "@/lib/incus/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const snapshot = await collectDashboardSnapshot();
  return Response.json({
    environments: snapshot.environments,
    ts: snapshot.ts,
  });
}
