import { deleteGroup, patchGroup } from "@/lib/provisioner/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await ctx.params;
    if (!id) {
      return Response.json({ error: "id is required" }, { status: 400 });
    }
    const body = (await req.json()) as {
      name?: string;
      notes?: string | null;
    };
    const group = await patchGroup(decodeURIComponent(id), body);
    return Response.json({ group, ts: Date.now() });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    let status = 502;
    if (/not found/i.test(message)) status = 404;
    else if (/already exists|required|at most/i.test(message)) status = 400;
    return Response.json({ error: message }, { status });
  }
}

export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await ctx.params;
    if (!id) {
      return Response.json({ error: "id is required" }, { status: 400 });
    }
    await deleteGroup(decodeURIComponent(id));
    return Response.json({ id, deleted: true, ts: Date.now() });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const status = /not found/i.test(message) ? 404 : 502;
    return Response.json({ error: message }, { status });
  }
}
