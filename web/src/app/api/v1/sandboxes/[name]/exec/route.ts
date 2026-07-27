import { agentAuthResponse, requireAgentApiKey } from "@/lib/agent/auth";
import { execOnInstance, parseExecBody } from "@/lib/agent/exec";
import { findSandbox } from "@/lib/agent/lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Ctx = { params: Promise<{ name: string }> };

export async function POST(request: Request, ctx: Ctx) {
  const denied = agentAuthResponse(requireAgentApiKey(request));
  if (denied) return denied;

  const { name } = await ctx.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }

  const parsed = parseExecBody(body);
  if ("error" in parsed) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }

  const sandbox = await findSandbox(decodeURIComponent(name));
  if (!sandbox.ok) {
    return Response.json({ error: sandbox.error }, { status: sandbox.status });
  }

  const result = await execOnInstance(
    sandbox.worker,
    sandbox.instanceId,
    parsed,
  );
  if (!result.ok) {
    return Response.json({ error: result.error }, { status: 502 });
  }
  return Response.json(result.result);
}
