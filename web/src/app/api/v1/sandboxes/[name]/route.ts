import { agentAuthResponse, requireAgentApiKey } from "@/lib/agent/auth";
import { findSandbox } from "@/lib/agent/lifecycle";
import { purgeEnvironment } from "@/lib/incus/purge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Ctx = { params: Promise<{ name: string }> };

export async function GET(request: Request, ctx: Ctx) {
  const denied = agentAuthResponse(requireAgentApiKey(request));
  if (denied) return denied;

  const { name } = await ctx.params;
  const result = await findSandbox(decodeURIComponent(name));
  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.status });
  }
  return Response.json({ sandbox: result.sandbox });
}

export async function DELETE(request: Request, ctx: Ctx) {
  const denied = agentAuthResponse(requireAgentApiKey(request));
  if (denied) return denied;

  const { name } = await ctx.params;
  const decoded = decodeURIComponent(name);
  const result = await purgeEnvironment(decoded);
  if (!result.ok) {
    const status = /not found/i.test(result.error ?? "") ? 404 : 502;
    return Response.json(
      { error: result.error ?? "delete failed" },
      { status },
    );
  }
  return Response.json({
    deleted: true,
    name: result.name,
    instance_id: result.instanceId,
    worker: result.worker,
  });
}
