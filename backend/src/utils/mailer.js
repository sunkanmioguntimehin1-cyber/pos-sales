import { Resend } from 'resend';

/**
 * Email via Resend (free tier is fine for one shop).
 *
 * Configuration is environment-only — never put a key in code:
 *   RESEND_API_KEY  Resend API key. Unset = email features are off and
 *                   callers must say so honestly instead of faking success.
 *   MAIL_FROM       Sender, e.g. "My Shop <receipts@yourdomain.com>".
 *
 * Free-tier sender reality: the default `onboarding@resend.dev` sender can
 * only deliver to the Resend account owner's own email address. To email
 * staff/customers generally, verify a domain in Resend (Domains → Add
 * domain, add the DNS records) and set MAIL_FROM to an address on it.
 * Free-tier volume limits also apply; receipt email is manual-send only.
 */

export function isEmailConfigured() {
  return Boolean(process.env.RESEND_API_KEY);
}

function getResendClient() {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return null;
  return new Resend(apiKey);
}

function mailFrom() {
  return process.env.MAIL_FROM || 'RetailCore POS <onboarding@resend.dev>';
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const formatNaira = (naira) =>
  `₦${Number(naira || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function sendEmail({ to, subject, text, html }) {
  const resend = getResendClient();
  if (!resend) {
    const error = new Error('Email is not configured (RESEND_API_KEY is not set)');
    error.code = 'EMAIL_NOT_CONFIGURED';
    throw error;
  }
  const { error } = await resend.emails.send({ from: mailFrom(), to, subject, text, html });
  if (error) {
    throw new Error(error.message || 'Failed to send email');
  }
  return { delivered: true };
}

export async function sendPasswordResetEmail({ to, name, resetUrl }) {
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

  if (!isEmailConfigured()) {
    // Local development convenience ONLY: with no Resend key the reset link
    // is printed to the server console so the flow can be tested end to end.
    // In production this must never happen — a reset link in logs is a
    // credential — so production fails honestly instead.
    if (process.env.NODE_ENV === 'production') {
      const error = new Error('Email is not configured (RESEND_API_KEY is not set)');
      error.code = 'EMAIL_NOT_CONFIGURED';
      throw error;
    }
    console.log('[password-reset] RESEND_API_KEY not set; reset email not sent (dev only).');
    console.log(`[password-reset] To: ${to}`);
    console.log(`[password-reset] Reset link: ${resetUrl}`);
    return { delivered: false, reason: 'logged-dev-only' };
  }

  return sendEmail({ to, subject, text, html });
}

/**
 * Customer receipt for one order. `order` is the stored order (server
 * totals + recorded payments[]), so the email shows server truth. Old
 * orders without payments[] fall back to their paymentMethod label.
 */
export async function sendReceiptEmail({ to, storeName, order, taxRate, taxIncluded, showTax = true }) {
  const branchName = order.branchId?.name || '';
  const customerName = order.customerId?.name || '';
  const staffName = order.staffId?.name || '';
  const date = order.createdAt ? new Date(order.createdAt) : new Date();
  const dateText = date.toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });

  const itemLabel = (item) =>
    item.size ? `${item.productName} (Size ${item.size})` : item.productName;
  const itemLines = (order.items || []).map(
    (item) => `${itemLabel(item)} × ${item.quantity} — ${formatNaira(item.totalPrice)}`
  );
  const paymentLines = Array.isArray(order.payments) && order.payments.length > 0
    ? order.payments.map((p) => {
        const name = p.method === 'transfer' ? ` (${p.bankName})` : p.method === 'pos' ? ` (${p.terminalName})` : '';
        const ref = p.reference ? ` · Ref ${p.reference}` : '';
        const change = p.changeDue > 0 ? ` · Change ${formatNaira(p.changeDue)}` : '';
        return `${p.method === 'pos' ? 'POS Machine' : p.method[0].toUpperCase() + p.method.slice(1)}${name}: ${formatNaira(p.amount)}${ref}${change}`;
      })
    : [order.paymentMethod || 'Payment recorded at till'];

  // Display-only: when the shop hides tax from customer receipts, the
  // subtotal shows the selling prices and the tax line is left out. The
  // recorded tax on the order is untouched.
  const displaySubtotal = showTax && taxIncluded ? order.subtotal - order.tax : order.subtotal;
  const totalsLines = [
    `${showTax && taxIncluded ? 'Subtotal (excl. tax)' : 'Subtotal'}: ${formatNaira(displaySubtotal)}`,
    ...(showTax
      ? [`Tax${taxRate !== undefined ? ` (${Number(taxRate).toFixed(2)}%${taxIncluded ? ', included' : ''})` : ''}: ${formatNaira(order.tax)}`]
      : []),
    ...(order.discount > 0 ? [`Discount: -${formatNaira(order.discount)}`] : []),
    `Total: ${formatNaira(order.total)}`,
  ];

  const text = [
    storeName,
    branchName ? `Branch: ${branchName}` : null,
    `Order ${order.orderNumber} · ${dateText}`,
    customerName ? `Customer: ${customerName}` : null,
    staffName ? `Served by: ${staffName}` : null,
    '',
    ...itemLines,
    '',
    ...totalsLines,
    '',
    'Payment:',
    ...paymentLines,
    '',
    'Thank you for shopping with us!',
  ].filter((line) => line !== null).join('\n');

  const row = (left, right, bold = false) =>
    `<tr><td style="padding:4px 0;${bold ? 'font-weight:700;' : ''}">${escapeHtml(left)}</td>` +
    `<td style="padding:4px 0;text-align:right;${bold ? 'font-weight:700;' : ''}">${escapeHtml(right)}</td></tr>`;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; line-height: 1.6; color: #111827; max-width: 560px; margin: 0 auto; padding: 24px;">
      <h2 style="margin: 0 0 4px; font-size: 20px;">${escapeHtml(storeName)}</h2>
      ${branchName ? `<p style="margin:0;color:#4b5563;font-size:13px;">${escapeHtml(branchName)}</p>` : ''}
      <p style="margin: 8px 0 16px; color: #4b5563; font-size: 13px;">
        Order ${escapeHtml(order.orderNumber)} · ${escapeHtml(dateText)}
        ${customerName ? `<br>Customer: ${escapeHtml(customerName)}` : ''}
        ${staffName ? `<br>Served by: ${escapeHtml(staffName)}` : ''}
      </p>
      <table style="width:100%;border-collapse:collapse;font-size:14px;">
        ${(order.items || []).map((item) => row(`${itemLabel(item)} × ${item.quantity}`, formatNaira(item.totalPrice))).join('')}
      </table>
      <hr style="border:none;border-top:1px solid #e5e7eb;margin:12px 0;">
      <table style="width:100%;border-collapse:collapse;font-size:14px;">
        ${row(showTax && taxIncluded ? 'Subtotal (excl. tax)' : 'Subtotal', formatNaira(displaySubtotal))}
        ${showTax ? row(`Tax${taxRate !== undefined ? ` (${Number(taxRate).toFixed(2)}%${taxIncluded ? ', included' : ''})` : ''}`, formatNaira(order.tax)) : ''}
        ${order.discount > 0 ? row('Discount', `-${formatNaira(order.discount)}`) : ''}
        ${row('Total', formatNaira(order.total), true)}
      </table>
      <hr style="border:none;border-top:1px solid #e5e7eb;margin:12px 0;">
      <p style="margin:0 0 4px;font-weight:600;font-size:14px;">Payment</p>
      ${paymentLines.map((line) => `<p style="margin:0;font-size:14px;">${escapeHtml(line)}</p>`).join('')}
      <p style="margin: 20px 0 0;">Thank you for shopping with us!</p>
    </div>
  `;

  return sendEmail({
    to,
    subject: `Your receipt from ${storeName} — ${order.orderNumber}`,
    text,
    html,
  });
}
