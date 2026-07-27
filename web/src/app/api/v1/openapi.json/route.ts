import { AGENT_OPENAPI } from "@/lib/agent/openapi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** OpenAPI document — unauthenticated so agents can discover the surface. */
export async function GET() {
  return Response.json(AGENT_OPENAPI);
}
