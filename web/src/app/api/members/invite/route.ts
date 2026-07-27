import { createOrgInvite, pangolinConfigured } from "@/lib/pangolin/client";
import { getMailConfig } from "@/lib/provisioner/client";
import { mailIsConfigured, sendInviteEmail } from "@/lib/mail/send";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    if (!pangolinConfigured()) {
      return Response.json(
        { error: "Pangolin API is not configured" },
        { status: 503 },
      );
    }
    const body = (await req.json()) as {
      email?: string;
      roleId?: number;
      validHours?: number;
    };
    const email = body.email?.trim().toLowerCase() ?? "";
    if (!email || !email.includes("@")) {
      return Response.json({ error: "valid email is required" }, { status: 400 });
    }
    const roleId = Number(body.roleId);
    if (!Number.isFinite(roleId) || roleId <= 0) {
      return Response.json({ error: "roleId is required" }, { status: 400 });
    }
    const validHours = body.validHours ?? 72;
    if (validHours < 1 || validHours > 168) {
      return Response.json(
        { error: "validHours must be between 1 and 168" },
        { status: 400 },
      );
    }

    const invite = await createOrgInvite({ email, roleId, validHours });

    let emailSent = false;
    let emailError: string | undefined;
    try {
      const { secret } = await getMailConfig();
      if (mailIsConfigured(secret)) {
        const result = await sendInviteEmail(secret, {
          to: email,
          inviteLink: invite.inviteLink,
          expiresAt: invite.expiresAt,
        });
        emailSent = result.sent;
        if (!result.sent) emailError = result.reason;
      }
    } catch (e) {
      emailError = e instanceof Error ? e.message : String(e);
    }

    return Response.json({
      inviteLink: invite.inviteLink,
      expiresAt: invite.expiresAt,
      emailSent,
      emailError,
      ts: Date.now(),
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return Response.json({ error: message }, { status: 502 });
  }
}
