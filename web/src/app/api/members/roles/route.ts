import { listOrgRoles, pangolinConfigured } from "@/lib/pangolin/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    if (!pangolinConfigured()) {
      return Response.json(
        { error: "Pangolin API is not configured", roles: [] },
        { status: 503 },
      );
    }
    const roles = await listOrgRoles();
    return Response.json({ roles, ts: Date.now() });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return Response.json({ error: message }, { status: 502 });
  }
}
