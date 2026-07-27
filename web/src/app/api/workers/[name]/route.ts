import { patchWorkerSettings, removeWorker } from "@/lib/provisioner/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PatchBody = {
  label?: string | null;
  notes?: string | null;
  enabled?: boolean;
  groupId?: string | null;
};

type DeleteBody = {
  confirmName?: string;
};

export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ name: string }> },
) {
  try {
    const { name } = await ctx.params;
    if (!name) {
      return Response.json({ error: "name is required" }, { status: 400 });
    }
    const body = (await req.json()) as PatchBody;
    const result = await patchWorkerSettings(decodeURIComponent(name), body);
    return Response.json({ ...result, ts: Date.now() });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const status = /not found/i.test(message) ? 404 : 502;
    return Response.json({ error: message }, { status });
  }
}

export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ name: string }> },
) {
  try {
    const { name } = await ctx.params;
    if (!name) {
      return Response.json({ error: "name is required" }, { status: 400 });
    }
    const body = (await req.json()) as DeleteBody;
    if (!body.confirmName?.trim()) {
      return Response.json(
        { error: "confirmName is required" },
        { status: 400 },
      );
    }
    const result = await removeWorker(
      decodeURIComponent(name),
      body.confirmName.trim(),
    );
    return Response.json({ ...result, ts: Date.now() });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    let status = 502;
    if (/not found/i.test(message)) status = 404;
    else if (/confirmName/i.test(message)) status = 400;
    return Response.json({ error: message }, { status });
  }
}
