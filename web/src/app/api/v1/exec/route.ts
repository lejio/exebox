import { agentAuthResponse, requireAgentApiKey } from "@/lib/agent/auth";
import { execOnInstance, parseExecBody } from "@/lib/agent/exec";
import { destroyInstance, provisionEphemeral } from "@/lib/agent/lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request) {
  const denied = agentAuthResponse(requireAgentApiKey(request));
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }

  const parsed = parseExecBody(body);
  if ("error" in parsed) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }

  const provisioned = await provisionEphemeral({
    worker: typeof body.worker === "string" ? body.worker : undefined,
    image: typeof body.image === "string" ? body.image : undefined,
    from: typeof body.from === "string" ? body.from : undefined,
    type: typeof body.type === "string" ? body.type : undefined,
    memory: body.memory,
  });
  if (!provisioned.ok) {
    return Response.json(
      { error: provisioned.error },
      { status: provisioned.status },
    );
  }

  try {
    const result = await execOnInstance(
      provisioned.worker,
      provisioned.instanceId,
      parsed,
    );
    if (!result.ok) {
      return Response.json({ error: result.error }, { status: 502 });
    }
    return Response.json(result.result);
  } finally {
    await destroyInstance(provisioned.worker, provisioned.instanceId);
  }
}
