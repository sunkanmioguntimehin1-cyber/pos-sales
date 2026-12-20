import { Order } from '../models/order.model.js';
import { Branch } from '../models/branch.model.js';
import { SalesDigest } from '../models/salesDigest.model.js';
import {
  createNotification,
  findBranchAdminRecipients,
  getPreferences,
} from './notification.service.js';

/**
 * Hourly sales digest (notificationPreference.model.js).
 *
 * Admins on digest mode get no per-sale message. Instead, once a
 * Lagos clock hour is complete, they get ONE summary per branch:
 * sale count, total, payment breakdown, top seller, and any refunds
 * in that hour. Large sales and refunds still notify immediately
 * (see notifySaleCompleted), so the digest never hides those.
 *
 * Hours are Africa/Lagos wall-clock hours. Lagos is UTC+1 all year
 * (no daylight saving), so a wall-clock hour converts to a UTC
 * instant by subtracting one hour — but the conversion below goes
 * through Intl so the code stays correct if that ever changes.
 *
 * Idempotency: the SalesDigest row (unique branch+hour) is created
 * *before* sending, so a second run, a restart, or two overlapping
 * runs can never send the same branch-hour twice. Hours with no
 * completed sales are skipped (no empty digest), and hours with no
 * digest-mode admin are not claimed at all — an admin switching to
 * digest later still gets them, instead of the hour being silently
 * marked sent to nobody.
 *
 * The scheduler lives in server.js (every 5 minutes, one backend
 * instance only — see the deployment notes). `runSalesDigest` is
 * also callable directly, and via POST /api/notifications/digest/run
 * for testing and for the pilot.
 */

const LAGOS_TIME_ZONE = 'Africa/Lagos';
const MS_PER_HOUR = 3_600_000;

const lagosPartsFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: LAGOS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function lagosParts(date) {
  const parts = {};
  for (const part of lagosPartsFormatter.formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  // Intl can return hour 24 at midnight; normalise it to 00 of the next day.
  if (parts.hour === 24) {
    parts.hour = 0;
    const next = new Date(Date.UTC(parts.year, parts.month - 1, parts.day) + 86_400_000);
    parts.year = next.getUTCFullYear();
    parts.month = next.getUTCMonth() + 1;
    parts.day = next.getUTCDate();
  }
  return parts;
}

/** Start of the Lagos wall-clock hour containing `date`, as a UTC instant. */
export function lagosHourStart(date) {
  const p = lagosParts(date);
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, 0, 0);
  // Derive the Lagos offset from Intl instead of hard-coding UTC+1:
  // compare the Lagos wall-clock reading of the instant with its UTC
  // reading. (Lagos is UTC+1 year-round, so this is one hour.)
  const instant = new Date(date);
  const wallReading = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  const utcReading = Date.UTC(
    instant.getUTCFullYear(),
    instant.getUTCMonth(),
    instant.getUTCDate(),
    instant.getUTCHours(),
    instant.getUTCMinutes()
  );
  return new Date(wallAsUtc - (wallReading - utcReading));
}

/** "10:00–11:00" for a Lagos hour starting at `hourStart` (a UTC instant). */
export function lagosHourLabel(hourStart) {
  const start = lagosParts(hourStart);
  const end = new Date(hourStart.getTime() + MS_PER_HOUR);
  const endParts = lagosParts(end);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(start.hour)}:00–${pad(endParts.hour)}:00`;
}

const formatNaira = (naira) =>
  `₦${Number(naira).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function paymentBreakdownOf(orders) {
  const breakdown = { cash: 0, transfer: 0, pos: 0 };
  for (const order of orders) {
    for (const payment of order.payments || []) {
      const method = payment.method;
      if (!breakdown.hasOwnProperty(method)) continue;
      // Cash is net of change given; transfer/POS lines pay exactly.
      const net = method === 'cash'
        ? Math.max(0, Number(payment.amount || 0) - Number(payment.changeDue || 0))
        : Number(payment.amount || 0);
      breakdown[method] += net;
    }
  }
  return breakdown;
}

/**
 * Send the digest for one branch-hour. Returns the created digest
 * record, or null when there was nothing to send (no sales, hour not
 * complete yet, already sent, or no digest-mode admin to send to).
 * Never throws.
 */
export async function sendDigestForBranchHour(branchId, hourStart) {
  const hourEnd = new Date(hourStart.getTime() + MS_PER_HOUR);
  try {
    const [sales, refunds, branch] = await Promise.all([
      Order.find({ branchId, status: 'completed', createdAt: { $gte: hourStart, $lt: hourEnd } })
        .populate('staffId', 'name')
        .lean(),
      // A refund is an order whose status flipped to refunded during
      // the hour; updatedAt is stamped by that status change.
      Order.find({ branchId, status: 'refunded', updatedAt: { $gte: hourStart, $lt: hourEnd } })
        .lean(),
      Branch.findById(branchId).select('name').lean(),
    ]);
    if (sales.length === 0) return null;

    const total = sales.reduce((sum, order) => sum + Number(order.total || 0), 0);
    const breakdown = paymentBreakdownOf(sales);
    const bySeller = new Map();
    for (const order of sales) {
      const name = order.staffId?.name || 'Unattributed';
      const entry = bySeller.get(name) || { name, count: 0, total: 0 };
      entry.count += 1;
      entry.total += Number(order.total || 0);
      bySeller.set(name, entry);
    }
    const topSeller = [...bySeller.values()].sort(
      (a, b) => b.count - a.count || b.total - a.total
    )[0];
    const refundTotal = refunds.reduce((sum, order) => sum + Number(order.total || 0), 0);

    // Digest goes only to admins who chose digest mode and left
    // sales on; immediate-mode admins already got each sale. Work
    // out who that is BEFORE claiming the hour: claiming first
    // would mark the hour "sent" even when nobody is on digest mode,
    // and an admin switching to digest later would never see it.
    const recipients = await findBranchAdminRecipients(branchId);
    const preferences = await getPreferences(recipients.map((r) => r._id));
    const digestRecipients = recipients.filter((recipient) => {
      const preference = preferences.get(String(recipient._id));
      return preference && preference.toggles.sales !== false && preference.salesMode === 'digest';
    });
    if (digestRecipients.length === 0) return null;

    // Claim the hour first: the unique index makes a re-run a no-op.
    let digest;
    try {
      digest = await SalesDigest.create({
        branchId,
        hourStart,
        saleCount: sales.length,
        total,
        paymentBreakdown: breakdown,
        topSellerName: topSeller?.name,
        topSellerSales: topSeller?.count || 0,
        refundCount: refunds.length,
        refundTotal,
      });
    } catch (error) {
      if (error?.code === 11000) return null; // already sent
      throw error;
    }

    const branchName = branch?.name || 'a branch';
    const label = lagosHourLabel(hourStart);
    const bodyLines = [
      `${sales.length} sale${sales.length === 1 ? '' : 's'}, ${formatNaira(total)} — ` +
        `Cash ${formatNaira(breakdown.cash)}, Transfer ${formatNaira(breakdown.transfer)}, POS ${formatNaira(breakdown.pos)}`,
    ];
    if (topSeller) {
      bodyLines.push(`Top seller ${topSeller.name} (${topSeller.count} sale${topSeller.count === 1 ? '' : 's'})`);
    }
    if (refunds.length > 0) {
      bodyLines.push(`Refunds: ${refunds.length} refund${refunds.length === 1 ? '' : 's'}, ${formatNaira(refundTotal)}`);
    }

    const seen = new Set();
    for (const recipient of digestRecipients) {
      const id = String(recipient._id);
      if (seen.has(id)) continue;
      seen.add(id);
      await createNotification({
        recipientId: recipient._id,
        branchId,
        type: 'sales.digest',
        title: `Sales summary ${label} at ${branchName}`,
        body: bodyLines.join(' · '),
        link: '/dashboard?section=orders',
        entityType: 'sales-digest',
        entityId: `${String(branchId)}:${hourStart.toISOString()}`,
      });
    }
    return digest;
  } catch (error) {
    console.error('Sales digest failed:', error.message);
    return null;
  }
}

/**
 * Send every due digest: all completed Lagos clock hours with sales
 * that have not been digested yet. `branchId` limits the run to one
 * branch; `hourStart` digests one specific hour (must be complete).
 * Looks back 48 hours so a restart never re-sends old hours twice
 * and never churns through ancient history. Returns the digests sent.
 * Never throws.
 */
export async function runSalesDigest({ branchId, hourStart } = {}) {
  try {
    const now = new Date();
    const currentHour = lagosHourStart(now);
    if (hourStart) {
      const hour = new Date(hourStart);
      if (Number.isNaN(hour.getTime()) || hour >= currentHour) return [];
      const branches = branchId
        ? [branchId]
        : (await Order.distinct('branchId', { status: 'completed', createdAt: { $gte: hour, $lt: new Date(hour.getTime() + MS_PER_HOUR) } }));
      const sent = [];
      for (const id of branches) {
        const digest = await sendDigestForBranchHour(id, hour);
        if (digest) sent.push(digest);
      }
      return sent;
    }

    const since = new Date(now.getTime() - 48 * MS_PER_HOUR);
    const filter = { status: 'completed', createdAt: { $gte: since, $lt: currentHour } };
    if (branchId) filter.branchId = branchId;
    const orders = await Order.find(filter).select('branchId createdAt').lean();
    const hours = new Map(); // "branchId|hourISO" -> { branchId, hourStart }
    for (const order of orders) {
      if (!order.branchId) continue;
      const hour = lagosHourStart(order.createdAt);
      if (hour >= currentHour) continue;
      const key = `${String(order.branchId)}|${hour.toISOString()}`;
      if (!hours.has(key)) hours.set(key, { branchId: order.branchId, hourStart: hour });
    }
    const sent = [];
    for (const { branchId: id, hourStart: hour } of [...hours.values()].sort(
      (a, b) => a.hourStart - b.hourStart
    )) {
      const digest = await sendDigestForBranchHour(id, hour);
      if (digest) sent.push(digest);
    }
    return sent;
  } catch (error) {
    console.error('Sales digest run failed:', error.message);
    return [];
  }
}
