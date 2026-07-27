import { createServerJob } from "@/lib/provisioner/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      provider?: string;
      shared?: Record<string, unknown>;
      params?: Record<string, unknown>;
    };
    if (!body.provider || !body.shared) {
      return Response.json(
        { error: "provider and shared are required" },
        { status: 400 },
      );
    }
    const job = await createServerJob({
      provider: body.provider,
      shared: body.shared,
      params: body.params ?? {},
    });
    return Response.json({ job, ts: Date.now() }, { status: 202 });
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 502 },
    );
  }
}
