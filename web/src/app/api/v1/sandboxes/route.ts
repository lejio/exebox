import { agentAuthResponse, requireAgentApiKey } from "@/lib/agent/auth";
import { createSandbox, listSandboxes } from "@/lib/agent/lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  const denied = agentAuthResponse(requireAgentApiKey(request));
  if (denied) return denied;

  try {
    const sandboxes = await listSandboxes();
    return Response.json({ sandboxes });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const denied = agentAuthResponse(requireAgentApiKey(request));
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }

  const result = await createSandbox({
    name: typeof body.name === "string" ? body.name : undefined,
    worker: typeof body.worker === "string" ? body.worker : undefined,
    image: typeof body.image === "string" ? body.image : undefined,
    from: typeof body.from === "string" ? body.from : undefined,
    type: typeof body.type === "string" ? body.type : undefined,
    memory: body.memory,
  });

  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.status });
  }
  return Response.json({ sandbox: result.sandbox }, { status: 201 });
}
