import { LeaveSetting } from '../models/leaveSetting.model.js';
import { LeaveRequest } from '../models/leaveRequest.model.js';
import { OffDay } from '../models/offDay.model.js';

/**
 * Leave & off days — the shared rulebook.
 *
 * Three ways a staff member can be unavailable on a date, in precedence
 * order (leave wins over a weekly off day, which wins over nothing):
 *   1. Approved leave covering the date (a LeaveRequest, status approved).
 *   2. A weekly off day: the weekday is in their effective
 *      LeaveSetting.offDays (per-staff override, else the store default).
 *   3. An ad-hoc off day: an OffDay row for that date.
 *
 * Balance math (per calendar year):
 *   remaining = allowed − used − planned
 * where allowed is the effective annualDaysAllowed, used is the calendar
 * days of APPROVED leave overlapping the year, and planned is the same
 * for PENDING requests. Days are calendar days in the requested range,
 * weekly off days inside the range included — what is approved is
 * exactly what is deducted, so the balance can never drift from the
 * requests. A request may never start in the past, overlap another
 * pending/approved request, or exceed the remaining balance.
 *
 * Dates are server-local calendar days (YYYY-MM-DD, local midnight).
 * Leave never spans hours, so whole-day comparisons are exact.
 */

export const DEFAULT_ANNUAL_LEAVE_DAYS = 21;

export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

/** Local midnight at the start of `date`'s calendar day. */
export function startOfDay(date = new Date()) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  return start;
}

/** 'YYYY-MM-DD' for a date, in server-local time. */
export function dayKey(date = new Date()) {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Strict YYYY-MM-DD parse: rejects malformed strings and impossible
 * dates (2026-02-30). Returns `{ date, key }` or `{ error }`.
 */
export function parseDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return { error: 'date must be YYYY-MM-DD' };
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return { error: 'date must be a real calendar date' };
  }
  return { date, key: value };
}

export function addDays(date, count) {
  const next = startOfDay(date);
  next.setDate(next.getDate() + count);
  return next;
}

/** Inclusive calendar-day count of [start, end] (both local midnights). */
export function daysInRange(start, end) {
  return Math.round((startOfDay(end) - startOfDay(start)) / 86_400_000) + 1;
}

/** Calendar days of [start, end] that fall inside `year`. */
function overlapDaysInYear(start, end, year) {
  const yearStart = new Date(year, 0, 1);
  const yearEnd = new Date(year, 11, 31);
  const from = startOfDay(start) < yearStart ? yearStart : startOfDay(start);
  const to = startOfDay(end) > yearEnd ? yearEnd : startOfDay(end);
  if (to < from) return 0;
  return daysInRange(from, to);
}

/**
 * The setting that actually applies to a staff member: their override,
 * else the store default, else the documented fallback (21 days, no
 * weekly off days). Never null — callers can always read
 * `annualDaysAllowed` / `offDays` off it.
 */
export async function getEffectiveSetting(staffId) {
  const [override, storeDefault] = await Promise.all([
    staffId ? LeaveSetting.findOne({ staffId }).lean() : null,
    LeaveSetting.findOne({ staffId: null }).lean(),
  ]);
  const doc = override || storeDefault;
  return {
    staffId: doc?.staffId ? String(doc.staffId) : null,
    isOverride: Boolean(override),
    annualDaysAllowed: doc?.annualDaysAllowed ?? DEFAULT_ANNUAL_LEAVE_DAYS,
    offDays: doc?.offDays ?? [],
    setBy: doc?.setBy ? String(doc.setBy) : undefined,
    setByName: doc?.setByName,
    setAt: doc?.setAt,
  };
}

/**
 * Balance for a calendar year: allowed, approved (used), pending
 * (planned) and remaining. `excludeRequestId` lets approval re-check a
 * request without counting the request itself as planned.
 */
export async function getLeaveBalance(staffId, { year, excludeRequestId } = {}) {
  const targetYear = year ?? new Date().getFullYear();
  const setting = await getEffectiveSetting(staffId);
  const yearStart = new Date(targetYear, 0, 1);
  const yearEnd = new Date(targetYear, 11, 31);
  const filter = {
    staffId,
    status: { $in: ['approved', 'pending'] },
    startDate: { $lte: yearEnd },
    endDate: { $gte: yearStart },
  };
  if (excludeRequestId) filter._id = { $ne: excludeRequestId };
  const requests = await LeaveRequest.find(filter)
    .select('status startDate endDate')
    .lean();

  let used = 0;
  let planned = 0;
  for (const request of requests) {
    const days = overlapDaysInYear(request.startDate, request.endDate, targetYear);
    if (request.status === 'approved') used += days;
    else planned += days;
  }

  const allowed = setting.annualDaysAllowed;
  return {
    staffId: String(staffId),
    year: targetYear,
    allowed,
    used,
    planned,
    remaining: allowed - used - planned,
    offDays: setting.offDays,
  };
}

/**
 * Balance check for a whole date range, year by year: a request that
 * spans New Year is charged to each year for the days that fall in it,
 * and must fit every year's remaining balance. Returns `{ ok: true }`,
 * or `{ ok: false, year, overlap, balance }` for the first year it
 * does not fit. `excludeRequestId` lets approval re-check a request
 * without counting the request itself as planned.
 */
export async function checkBalanceForRange(staffId, start, end, { excludeRequestId } = {}) {
  for (let year = startOfDay(start).getFullYear(); year <= startOfDay(end).getFullYear(); year++) {
    const balance = await getLeaveBalance(staffId, { year, excludeRequestId });
    const overlap = overlapDaysInYear(start, end, year);
    if (overlap > balance.remaining) {
      return { ok: false, year, overlap, balance };
    }
  }
  return { ok: true };
}

/** The approved leave request covering `date` for a staff member, or null. */
export async function approvedLeaveOn(staffId, date) {
  const day = startOfDay(date);
  return LeaveRequest.findOne({
    staffId,
    status: 'approved',
    startDate: { $lte: day },
    endDate: { $gte: day },
  })
    .select('_id startDate endDate reason')
    .lean();
}

/**
 * Why a staff member is unavailable on a date, or null when available.
 * Precedence: approved leave → weekly off day → ad-hoc off day.
 * Shape: `{ kind: 'on-leave' | 'off', source?: 'pattern' | 'adhoc',
 * reason, endDate?, requestId? }`.
 */
export async function getDayStatus(staffId, date = new Date()) {
  const day = startOfDay(date);
  const leave = await approvedLeaveOn(staffId, day);
  if (leave) {
    return {
      kind: 'on-leave',
      requestId: String(leave._id),
      reason: leave.reason || 'Approved leave',
      endDate: dayKey(leave.endDate),
    };
  }

  const setting = await getEffectiveSetting(staffId);
  if (setting.offDays.includes(day.getDay())) {
    return {
      kind: 'off',
      source: 'pattern',
      reason: `Weekly off day (${WEEKDAY_NAMES[day.getDay()]})`,
    };
  }

  const offDay = await OffDay.findOne({ staffId, date: day })
    .select('_id reason')
    .lean();
  if (offDay) {
    return {
      kind: 'off',
      source: 'adhoc',
      reason: offDay.reason || 'Off day',
      offDayId: String(offDay._id),
    };
  }

  return null;
}

/** Day statuses for a set of staff on one date, keyed by staff id. */
export async function getDayStatusesByStaff(staffIds, date = new Date()) {
  const day = startOfDay(date);
  const ids = [...new Set((staffIds || []).filter(Boolean).map(String))];
  const byStaff = new Map(ids.map((id) => [id, null]));
  if (ids.length === 0) return byStaff;

  const [overrides, storeDefault, leaves, offDays] = await Promise.all([
    LeaveSetting.find({ staffId: { $in: ids } }).select('staffId offDays').lean(),
    LeaveSetting.findOne({ staffId: null }).select('offDays').lean(),
    LeaveRequest.find({
      staffId: { $in: ids },
      status: 'approved',
      startDate: { $lte: day },
      endDate: { $gte: day },
    })
      .select('staffId startDate endDate reason')
      .lean(),
    OffDay.find({ staffId: { $in: ids }, date: day }).select('staffId reason').lean(),
  ]);

  const offWeekdays = new Map();
  for (const row of overrides) offWeekdays.set(String(row.staffId), row.offDays || []);
  const defaultOffDays = storeDefault?.offDays || [];

  for (const leave of leaves) {
    byStaff.set(String(leave.staffId), {
      kind: 'on-leave',
      requestId: String(leave._id),
      reason: leave.reason || 'Approved leave',
      endDate: dayKey(leave.endDate),
    });
  }

  for (const id of ids) {
    if (byStaff.get(id)) continue; // leave wins over an off day
    const weekdays = offWeekdays.get(id) ?? defaultOffDays;
    if (weekdays.includes(day.getDay())) {
      byStaff.set(id, {
        kind: 'off',
        source: 'pattern',
        reason: `Weekly off day (${WEEKDAY_NAMES[day.getDay()]})`,
      });
    }
  }

  for (const row of offDays) {
    const id = String(row.staffId);
    if (byStaff.get(id)) continue;
    byStaff.set(id, {
      kind: 'off',
      source: 'adhoc',
      reason: row.reason || 'Off day',
      offDayId: String(row._id),
    });
  }

  return byStaff;
}

/** A pending or approved request overlapping [start, end], or null. */
export async function findOverlappingRequest(staffId, start, end, { excludeId } = {}) {
  const filter = {
    staffId,
    status: { $in: ['pending', 'approved'] },
    startDate: { $lte: startOfDay(end) },
    endDate: { $gte: startOfDay(start) },
  };
  if (excludeId) filter._id = { $ne: excludeId };
  return LeaveRequest.findOne(filter).select('_id startDate endDate status reason').lean();
}

/**
 * The gate answer for "may this person clock in / sell on this date":
 * `{ unavailable: false }`, or `{ unavailable: true, kind, code, error }`
 * with a message naming the person and the reason. Shared by the clock-in
 * handler and the sale gate so the two can never disagree.
 */
export async function checkDayUnavailable(staffId, date = new Date(), staffName = 'This staff member') {
  const status = await getDayStatus(staffId, date);
  if (!status) return { unavailable: false, status: null };
  if (status.kind === 'on-leave') {
    return {
      unavailable: true,
      status,
      code: 'on-leave',
      error:
        `${staffName} is on approved leave until ${status.endDate} ` +
        `(${status.reason}) — they cannot clock in or sell until they are back`,
    };
  }
  return {
    unavailable: true,
    status,
    code: 'off-day',
    error:
      `${staffName} is off today (${status.reason}) — ` +
      `they cannot clock in or sell today`,
  };
}
