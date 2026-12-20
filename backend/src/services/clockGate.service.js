import { Attendance } from '../models/attendance.model.js';
import { Branch } from '../models/branch.model.js';
import { checkDayUnavailable } from './leave.service.js';

/**
 * The clock state machine behind selling (and refunding).
 *
 * A staff member counts as "in" for work at a branch only when ALL of these
 * hold for an OPEN attendance record (clockOutAt null):
 *   - it was opened at that branch (clocking in elsewhere never counts), and
 *   - it was opened today (server-local calendar day, the same day boundary
 *     the attendance board uses), and
 *   - it is at most 16 hours old, and
 *   - its clock-in time is not in the future.
 *
 * An open record that fails the day/age tests is STALE: yesterday's forgotten
 * clock-out, or a shift still open after 16 hours. A stale record does not
 * authorise a sale today — it must be clocked out (or corrected by an admin)
 * first, then the person clocks in again for today. That is deliberately
 * strict for a daytime shop: carrying yesterday's open record into today's
 * sales would make "who was actually in today" unanswerable.
 *
 * Every clocking surface (POS staff picker, attendance till card,
 * self-service card) reads the same status shape from here, and order
 * creation / refunds enforce it server-side, so the UI state and the server
 * gate cannot drift apart.
 */

export const MAX_CLOCK_IN_AGE_HOURS = 16;

const HOUR_MS = 3_600_000;

/** Server-local midnight at the start of `date`'s calendar day. */
export function startOfLocalDay(date = new Date()) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  return start;
}

function clockInTime(record) {
  return record?.clockInAt ? new Date(record.clockInAt) : null;
}

/**
 * Why an open record does not count for work today, or null when it does
 * (branch aside — wrong-branch is judged separately, against a named branch).
 * 'previous-day' wins over 'over-16-hours' when both apply: it is the more
 * useful explanation ("you forgot to clock out yesterday").
 */
export function staleReasonFor(record, now = new Date()) {
  if (!record || record.clockOutAt) return null;
  const clockInAt = clockInTime(record);
  if (!clockInAt || Number.isNaN(clockInAt.getTime())) return 'previous-day';
  if (clockInAt.getTime() > now.getTime()) return 'future-clock-in';
  if (clockInAt < startOfLocalDay(now)) return 'previous-day';
  if ((now - clockInAt) / HOUR_MS > MAX_CLOCK_IN_AGE_HOURS) return 'over-16-hours';
  return null;
}

export const isStaleOpenRecord = (record, now = new Date()) => {
  const reason = staleReasonFor(record, now);
  return reason === 'previous-day' || reason === 'over-16-hours';
};

/** Branch id of a record, whether or not branchId was populated. */
export function recordBranchId(record) {
  const branch = record?.branchId;
  if (!branch) return null;
  return String(branch._id ?? branch);
}

function recordBranchName(record) {
  const branch = record?.branchId;
  return branch && typeof branch === 'object' ? branch.name : undefined;
}

/**
 * True when this open record authorises work at `branchId` right now.
 * With no branchId named, any branch counts (legacy orders with no branch
 * recorded) — but the day/age rules still apply.
 */
export function isValidClockIn(record, { branchId, now = new Date() } = {}) {
  if (!record || record.clockOutAt) return false;
  if (staleReasonFor(record, now)) return false;
  if (branchId && recordBranchId(record) !== String(branchId)) return false;
  return true;
}

/**
 * The clock status every picker/card renders, derived from the person's open
 * record (or null). `branchId` is the branch the surface is selling/clocking
 * at, when it has one: validity and the elsewhere/stale distinction are
 * judged against it.
 *
 * status:
 *   'not-clocked-in'       no open record — only Clock In is offered
 *   'clocked-in'           open, today, ≤16h, at this branch — may sell;
 *                          the only clock action offered is Clock Out
 *   'clocked-in-elsewhere' open and fresh, but at another branch — sale
 *                          blocked; only Clock Out is offered, then clock
 *                          in here
 *   'stale-clock-in'       open from a previous day or >16h — sale blocked;
 *                          only Clock Out (or admin correction) is offered
 *   'future-clock-in'      open record starts in the future (bad manual
 *                          entry/correction) — sale blocked until corrected
 *                          or clocked out
 */
export function presentClockStatus(record, { branchId, now = new Date() } = {}) {
  if (!record || record.clockOutAt) {
    return {
      status: 'not-clocked-in',
      isClockedIn: false,
      isValidForSale: false,
      isStale: false,
      staleReason: null,
      clockInAt: null,
      branchId: null,
      branchName: undefined,
    };
  }

  const staleReason = staleReasonFor(record, now);
  const atBranch = !branchId || recordBranchId(record) === String(branchId);
  const isValidForSale = !staleReason && atBranch;

  return {
    status:
      staleReason === 'future-clock-in'
        ? 'future-clock-in'
        : staleReason
          ? 'stale-clock-in'
          : atBranch
            ? 'clocked-in'
            : 'clocked-in-elsewhere',
    isClockedIn: true,
    isValidForSale,
    isStale: staleReason === 'previous-day' || staleReason === 'over-16-hours',
    staleReason,
    clockInAt: clockInTime(record)?.toISOString() ?? null,
    branchId: recordBranchId(record),
    branchName: recordBranchName(record),
  };
}

/**
 * Open records for a set of staff, keyed by staff id. Normally at most one
 * open record per person (clock-in 409s and a partial unique index guard
 * it); if legacy duplicates exist, a record valid at `branchId` wins so the
 * gate and the picker agree, otherwise the latest clock-in is the one
 * diagnosed.
 */
export async function getOpenRecordsByStaff(staffIds, { branchId, now = new Date() } = {}) {
  const ids = [...new Set((staffIds || []).filter(Boolean).map(String))];
  const byStaff = new Map();
  if (ids.length === 0) return byStaff;

  const open = await Attendance.find({ staffId: { $in: ids }, clockOutAt: null })
    .populate('branchId', 'name')
    .sort({ clockInAt: -1 })
    .lean();

  for (const record of open) {
    const key = String(record.staffId);
    const current = byStaff.get(key);
    if (!current) {
      byStaff.set(key, record);
    } else if (
      isValidClockIn(record, { branchId, now }) &&
      !isValidClockIn(current, { branchId, now })
    ) {
      byStaff.set(key, record);
    }
  }
  return byStaff;
}

/** Clock statuses (presentClockStatus shape) for a set of staff, by staff id. */
export async function getClockStatusesByStaff(staffIds, options = {}) {
  const records = await getOpenRecordsByStaff(staffIds, options);
  const statuses = new Map();
  for (const id of staffIds || []) {
    const key = String(id);
    if (!statuses.has(key)) {
      statuses.set(key, presentClockStatus(records.get(key) || null, options));
    }
  }
  return statuses;
}

const fmtDateTime = (iso) =>
  new Date(iso).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

/**
 * The sale/refund gate. Resolves to { ok: true, record, clock } when the
 * person has a valid open clock-in at the branch, or
 * { ok: false, status: 403, code, error, clock } with a message naming the
 * person and the branch and saying exactly what to do next.
 *
 * `action` is the gerund phrase the message ends with, e.g.
 * 'completing this sale' or 'processing this refund'.
 */
export async function checkClockGate({
  staffId,
  staffName,
  branchId,
  branchName,
  action = 'completing this sale',
  now = new Date(),
}) {
  const name = staffName || 'This staff member';
  let resolvedBranchName = branchName;
  if (branchId && !resolvedBranchName) {
    const branch = await Branch.findById(branchId).select('name').lean();
    resolvedBranchName = branch?.name;
  }
  const atBranch = resolvedBranchName ? ` at ${resolvedBranchName}` : '';

  const records = await getOpenRecordsByStaff([staffId], { branchId, now });
  const record = records.get(String(staffId)) || null;
  const clock = presentClockStatus(record, { branchId, now });

  // Leave / off day beats the clock state: approved leave and off days
  // block clocking in AND selling on those dates, even for someone who
  // somehow still holds an open record. The clock-in handler enforces
  // the same rule (see attendance.controller.js), so the gate and the
  // picker can never disagree. `now` is passed as both the date and the
  // current time so a half-day leave blocks only its half.
  const unavailable = await checkDayUnavailable(staffId, now, name, now);
  if (unavailable.unavailable) {
    return { ok: false, status: 403, code: unavailable.code, error: unavailable.error, clock };
  }

  if (clock.isValidForSale) {
    return { ok: true, record, clock };
  }

  let code;
  let error;
  if (!record) {
    code = 'not-clocked-in';
    error = `${name} is not clocked in${atBranch} — clock in${atBranch} before ${action}`;
  } else if (clock.staleReason === 'future-clock-in') {
    code = 'future-clock-in';
    error =
      `${name}'s clock-in${clock.branchName ? ` at ${clock.branchName}` : ''} is dated in the future ` +
      `(${fmtDateTime(clock.clockInAt)}) and does not count — clock out or ask an admin to correct ` +
      `that record, then clock in${atBranch} before ${action}`;
  } else if (clock.isStale) {
    code = 'stale-clock-in';
    const why =
      clock.staleReason === 'previous-day'
        ? 'from a previous day'
        : `more than ${MAX_CLOCK_IN_AGE_HOURS} hours old`;
    error =
      `${name} has a stale clock-in${clock.branchName ? ` at ${clock.branchName}` : ''} ` +
      `since ${fmtDateTime(clock.clockInAt)} (${why}) — it does not count for today. ` +
      `Clock out or ask an admin to correct that record first, then clock in${atBranch} ` +
      `before ${action}`;
  } else {
    // Fresh open record, but at another branch: it never counts here.
    code = 'clocked-in-elsewhere';
    error =
      `${name} is clocked in${clock.branchName ? ` at ${clock.branchName}` : ' at another branch'} ` +
      `since ${fmtDateTime(clock.clockInAt)}, not${atBranch} — clock out there and clock in` +
      `${atBranch} before ${action}`;
  }

  return { ok: false, status: 403, code, error, clock };
}
