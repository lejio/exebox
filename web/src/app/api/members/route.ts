import {
  createOrgInvite,
  listOrgInvitations,
  listOrgRoles,
  listOrgUsers,
  pangolinConfigured,
} from "@/lib/pangolin/client";
import { getMailConfig } from "@/lib/provisioner/client";
import { mailIsConfigured, sendInviteEmail } from "@/lib/mail/send";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    if (!pangolinConfigured()) {
      return Response.json(
        {
          error:
            "Pangolin API is not configured (set PANGOLIN_API_KEY and PANGOLIN_ORG_ID)",
          configured: false,
        },
        { status: 503 },
      );
    }
    const [users, invitations, roles] = await Promise.all([
      listOrgUsers(),
      listOrgInvitations(),
      listOrgRoles(),
    ]);
    let mailConfigured = false;
    try {
      const { secret } = await getMailConfig();
      mailConfigured = mailIsConfigured(secret);
    } catch {
      mailConfigured = false;
    }
    return Response.json({
      configured: true,
      mailConfigured,
      users,
      invitations,
      roles,
      ts: Date.now(),
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return Response.json({ error: message }, { status: 502 });
  }
}
