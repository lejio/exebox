import {
  createGroup,
  deleteGroup,
  listGroups,
  patchGroup,
} from "@/lib/provisioner/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const groups = await listGroups();
    return Response.json({ groups, ts: Date.now() });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return Response.json({ error: message }, { status: 502 });
  }
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { name?: string; notes?: string };
    if (!body.name?.trim()) {
      return Response.json({ error: "name is required" }, { status: 400 });
    }
    const group = await createGroup({
      name: body.name.trim(),
      notes: body.notes?.trim() || undefined,
    });
    return Response.json({ group, ts: Date.now() }, { status: 201 });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const status = /already exists|required|at most/i.test(message) ? 400 : 502;
    return Response.json({ error: message }, { status });
  }
}
