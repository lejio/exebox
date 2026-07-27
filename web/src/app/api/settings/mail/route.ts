import { getMailConfig, putMailConfig } from "@/lib/provisioner/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { mail } = await getMailConfig();
    return Response.json({ mail, ts: Date.now() });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return Response.json({ error: message }, { status: 502 });
  }
}

export async function PUT(req: Request) {
  try {
    const body = (await req.json()) as {
      provider?: "none" | "resend";
      apiKey?: string | null;
      from?: string | null;
      replyTo?: string | null;
    };
    if (!body.provider) {
      return Response.json({ error: "provider is required" }, { status: 400 });
    }
    const mail = await putMailConfig({
      provider: body.provider,
      apiKey: body.apiKey,
      from: body.from,
      replyTo: body.replyTo,
    });
    return Response.json({ mail, ts: Date.now() });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const status = /required|must be|provider/i.test(message) ? 400 : 502;
    return Response.json({ error: message }, { status });
  }
}
