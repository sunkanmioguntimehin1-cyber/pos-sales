import { Resend } from 'resend';

function getResendClient() {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return null;
  return new Resend(apiKey);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function sendPasswordResetEmail({ to, name, resetUrl }) {
  const from = process.env.MAIL_FROM || 'RetailCore POS <onboarding@resend.dev>';
  const subject = 'Reset your RetailCore POS password';
  const safeName = escapeHtml(name || 'there');
  const safeResetUrl = escapeHtml(resetUrl);

  const text = [
    `Hi ${name || 'there'},`,
    '',
    'We received a request to reset your RetailCore POS password.',
    'Use the link below to set a new password. This link expires in 1 hour and can only be used once.',
    '',
    resetUrl,
    '',
    'If you did not request a password reset, you can safely ignore this email.',
  ].join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; line-height: 1.6; color: #111827; max-width: 560px; margin: 0 auto; padding: 24px;">
      <h2 style="margin: 0 0 16px; font-size: 20px;">Reset your password</h2>
      <p style="margin: 0 0 12px;">Hi ${safeName},</p>
      <p style="margin: 0 0 12px;">We received a request to reset your RetailCore POS password.</p>
      <p style="margin: 0 0 20px;">Use the button below to set a new password. This link expires in <strong>1 hour</strong> and can only be used once.</p>
      <p style="margin: 0 0 24px;">
        <a href="${safeResetUrl}" style="display: inline-block; background: #2563eb; color: #ffffff; text-decoration: none; padding: 12px 18px; border-radius: 8px; font-weight: 600;">Reset password</a>
      </p>
      <p style="margin: 0 0 8px; font-size: 13px; color: #4b5563;">If the button doesn't work, copy and paste this link into your browser:</p>
      <p style="margin: 0 0 20px; font-size: 13px; word-break: break-all;"><a href="${safeResetUrl}" style="color: #2563eb;">${safeResetUrl}</a></p>
      <p style="margin: 0; font-size: 13px; color: #6b7280;">If you did not request a password reset, you can safely ignore this email.</p>
    </div>
  `;

  const resend = getResendClient();
  if (!resend) {
    console.log('[password-reset] RESEND_API_KEY not set; reset email not sent.');
    console.log(`[password-reset] To: ${to}`);
    console.log(`[password-reset] Reset link: ${resetUrl}`);
    return { delivered: false, reason: 'logged' };
  }

  const { error } = await resend.emails.send({
    from,
    to,
    subject,
    text,
    html,
  });

  if (error) {
    throw new Error(error.message || 'Failed to send reset email');
  }

  return { delivered: true };
}
