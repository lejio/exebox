/** Exebox invite email — monochrome ops tone. */

export function inviteEmailSubject(): string {
  return "You're invited to ExeBox";
}

export function inviteEmailHtml(args: {
  inviteLink: string;
  expiresAt?: number | string;
}): { html: string; text: string } {
  const expires =
    args.expiresAt !== undefined
      ? formatExpiry(args.expiresAt)
      : null;
  const html = `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#fafafa;color:#111;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width:480px;border:1px solid #e5e5e5;background:#fff;">
          <tr>
            <td style="padding:24px 24px 8px;font-size:18px;font-weight:600;letter-spacing:-0.02em;">ExeBox</td>
          </tr>
          <tr>
            <td style="padding:8px 24px 16px;font-size:14px;line-height:1.5;color:#737373;">
              You've been invited to access the ExeBox dashboard. Accept the invitation to create your account and sign in.
            </td>
          </tr>
          <tr>
            <td style="padding:8px 24px 24px;">
              <a href="${escapeAttr(args.inviteLink)}" style="display:inline-block;padding:10px 16px;background:#111;color:#fafafa;text-decoration:none;font-size:13px;font-weight:500;">Accept invitation</a>
            </td>
          </tr>
          ${
            expires
              ? `<tr><td style="padding:0 24px 24px;font-size:12px;color:#737373;">This invite expires ${escapeHtml(expires)}.</td></tr>`
              : ""
          }
          <tr>
            <td style="padding:0 24px 24px;font-size:11px;line-height:1.5;color:#a3a3a3;word-break:break-all;">
              If the button does not work, open:<br/>${escapeHtml(args.inviteLink)}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    "You're invited to ExeBox",
    "",
    "Accept your invitation:",
    args.inviteLink,
    expires ? `` : null,
    expires ? `This invite expires ${expires}.` : null,
  ]
    .filter((line) => line !== null)
    .join("\n");

  return { html, text };
}

function formatExpiry(expiresAt: number | string): string {
  const ms =
    typeof expiresAt === "number"
      ? expiresAt
      : Number.isFinite(Number(expiresAt))
        ? Number(expiresAt)
        : Date.parse(expiresAt);
  if (!Number.isFinite(ms)) return String(expiresAt);
  try {
    return new Date(ms).toUTCString();
  } catch {
    return String(expiresAt);
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/'/g, "&#39;");
}
