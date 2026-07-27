import { Resend } from "resend";
import type { MailConfigSecret } from "@/lib/provisioner/client";
import {
  inviteEmailHtml,
  inviteEmailSubject,
} from "@/lib/mail/invite-template";

export type SendInviteResult =
  | { sent: true; id?: string }
  | { sent: false; reason: string };

export async function sendInviteEmail(
  config: MailConfigSecret,
  args: {
    to: string;
    inviteLink: string;
    expiresAt?: number | string;
  },
): Promise<SendInviteResult> {
  if (config.provider === "none" || !config.provider) {
    return { sent: false, reason: "Mail provider is not configured" };
  }
  if (config.provider !== "resend") {
    return {
      sent: false,
      reason: `Unsupported mail provider: ${config.provider}`,
    };
  }
  if (!config.apiKey) {
    return { sent: false, reason: "Resend API key is missing" };
  }
  if (!config.from) {
    return { sent: false, reason: "Mail from address is missing" };
  }

  const { html, text } = inviteEmailHtml({
    inviteLink: args.inviteLink,
    expiresAt: args.expiresAt,
  });

  const resend = new Resend(config.apiKey);
  const { data, error } = await resend.emails.send({
    from: config.from,
    to: args.to,
    subject: inviteEmailSubject(),
    html,
    text,
    ...(config.replyTo ? { replyTo: config.replyTo } : {}),
  });

  if (error) {
    return {
      sent: false,
      reason: error.message || "Resend send failed",
    };
  }
  return { sent: true, id: data?.id };
}

export function mailIsConfigured(config: MailConfigSecret): boolean {
  return (
    config.provider === "resend" &&
    Boolean(config.apiKey?.trim()) &&
    Boolean(config.from?.trim())
  );
}
