// Sending email (password resets). Uses Resend's HTTP API when RESEND_API_KEY is set; otherwise the message is
// written to the server log so the site owner can pass the link on by hand during the beta.
export interface Mail { to: string; subject: string; text: string; html: string }
export type Mailer = (m: Mail) => Promise<void>;

const viaResend: Mailer = async m => {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: process.env.EMAIL_FROM || 'Prizemate <onboarding@resend.dev>', to: [m.to], subject: m.subject, text: m.text, html: m.html }),
  });
  if (!r.ok) throw new Error(`Resend refused the email: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
};

const toLog: Mailer = async m => {
  console.log(`EMAIL (no email service set up; set RESEND_API_KEY to send it) to user's address, subject "${m.subject}":\n${m.text}`);
};

let override: Mailer | null = null;
/** Tests replace the mailer to read what would have been sent. */
export function setMailer(m: Mailer | null) { override = m; }
export const sendMail: Mailer = m => (override ?? (process.env.RESEND_API_KEY ? viaResend : toLog))(m);
export const emailConfigured = () => !!(override || process.env.RESEND_API_KEY);

/** The site's public address, for links in emails. Never taken from the request (a forged Host header could
 *  otherwise send reset links to someone else's site). Render sets RENDER_EXTERNAL_URL by itself. */
export const publicUrl = () => (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');

const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export function resetEmail(username: string, link: string): Omit<Mail, 'to'> {
  const text = `Hi ${username},

Someone asked to reset the password for your Prizemate account. To choose a new password, open this link within 1 hour:

${link}

If you didn't ask for this, you can ignore this email. Your password stays the same.

Prizemate`;
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:480px;margin:0 auto;color:#1c1b19;line-height:1.5">
<p style="font-family:Georgia,serif;font-size:22px;margin:0 0 16px">Prizemate</p>
<p>Hi ${esc(username)},</p>
<p>Someone asked to reset the password for your Prizemate account. To choose a new password, use the button below within 1 hour.</p>
<p style="margin:24px 0"><a href="${esc(link)}" style="background:#1c1b19;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block">Choose a new password</a></p>
<p style="font-size:13px;color:#6b6760">Or copy this link into your browser:<br><span style="word-break:break-all">${esc(link)}</span></p>
<p style="font-size:13px;color:#6b6760">If you didn't ask for this, you can ignore this email. Your password stays the same.</p>
</div>`;
  return { subject: 'Reset your Prizemate password', text, html };
}
