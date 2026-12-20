import { LeaveSetting } from '../models/leaveSetting.model.js';
import { LeaveRequest } from '../models/leaveRequest.model.js';
import { OffDay } from '../models/offDay.model.js';
import { PatternOffDayException } from '../models/patternOffDayException.model.js';

/**
 * Leave & off days — the shared rulebook.
 *
 * Four ways a staff member can be unavailable on a date, in precedence
 * order:
 *   1. Approved leave covering the date (a LeaveRequest, status approved).
 *   2. A one-off pattern exception: the weekday is a weekly off day,
 *      but this one date was cancelled as an exception, so they WORK.
 *      An exception only ever beats the pattern — it never beats
 *      approved leave, and it never coexists with an ad-hoc OffDay row
 *      for the same date (marking an off day deletes the exception).
 *   3. A weekly off day: the weekday is in their effective
 *      LeaveSetting.offDays (per-staff override, else the store default).
 *   4. An ad-hoc off day: an OffDay row for that date.
 *
 * So the availability answer is: leave → exception (working) →
 * weekly pattern → ad-hoc off day → working.
 *
 * Leave types (`type` on a request): 'annual' and 'sick' each draw on
 * their own yearly allowance (`allowances.annual` / `allowances.sick`,
 * defaults 21 / 10); 'unpaid' has no allowance and is never
 * balance-checked, but still needs approval and blocks clock-in/selling
 * when approved. Requests created before types existed are 'annual'.
 *
 * Balance math (per calendar year, per type):
 *   remaining = allowed − used − planned
 * where allowed is the effective allowance for the type, used is the
 * days of APPROVED leave of that type overlapping the year, and planned
 * is the same for PENDING requests. Days are calendar days in the
 * requested range, weekly off days inside the range included — what is
 * approved is exactly what is deducted, so the balance can never drift
 * from the requests. A request may never start in the past, overlap
 * another pending/approved request, or exceed the remaining balance
 * of its type. Balance math runs in 0.5 units: a half-day deducts 0.5.
 *
 * Half-day leave (`halfDay` 'morning' | 'afternoon'): exactly 0.5 days
 * on a single date. Morning is before 12:00 local, afternoon from
 * 12:00 local, and a half-day blocks only its half — a morning-leave
 * staff member can clock in after 12:00, an afternoon-leave member can
 * work the morning. Overlap: morning + afternoon on the same date is
 * allowed (together a full day); the same half twice, or a full day over
 * a half-day, is rejected.
 *
 * Dates are server-local calendar days (YYYY-MM-DD, local midnight).
 * Leave never spans hours, so whole-day comparisons are exact — except
 * the half-day gate, which compares the current local time against
 * 12:00 (see halfDayBlocksNow).
 */

export const DEFAULT_ANNUAL_LEAVE_DAYS = 21;
export const DEFAULT_SICK_LEAVE_DAYS = 10;

/** Leave types, in the order balances are presented. */
export const LEAVE_TYPES = ['annual', 'sick', 'unpaid'];

export const LEAVE_TYPE_LABELS = {
  annual: 'annual leave',
  sick: 'sick leave',
  unpaid: 'unpaid leave',
};

/** The local hour a half-day turns over: morning ends, afternoon starts. */
export const HALF_DAY_CUTOFF_HOUR = 12;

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
 * Days of one request charged to `year`: 0.5 for a half-day whose date
 * falls in the year, otherwise the calendar days of its range inside
 * the year. The request's dates (plus its halfDay flag) are the source
 * of truth, not the stored `days` field.
 */
export function leaveDaysInYear(request, year) {
  if (request.halfDay) {
    return startOfDay(request.startDate).getFullYear() === year ? 0.5 : 0;
  }
  return overlapDaysInYear(request.startDate, request.endDate, year);
}

/** Total days a request charges: 0.5 for a half-day, else its calendar days. */
export function requestDays(request) {
  if (request.halfDay) return 0.5;
  return daysInRange(request.startDate, request.endDate);
}

/**
 * The setting that actually applies to a staff member: their override,
 * else the store default, else the documented fallback (21 annual days,
 * 10 sick days, no weekly off days). Never null — callers can always
 * read `allowances` / `offDays` off it. The annual allowance is read
 * from `allowances.annual` with a fallback to the legacy
 * `annualDaysAllowed` field, so settings written before per-type
 * allowances keep working.
 */
export async function getEffectiveSetting(staffId) {
  const [override, storeDefault] = await Promise.all([
    staffId ? LeaveSetting.findOne({ staffId }).lean() : null,
    LeaveSetting.findOne({ staffId: null }).lean(),
  ]);
  const doc = override || storeDefault;
  const annual =
    doc?.allowances?.annual ?? doc?.annualDaysAllowed ?? DEFAULT_ANNUAL_LEAVE_DAYS;
  return {
    staffId: doc?.staffId ? String(doc.staffId) : null,
    isOverride: Boolean(override),
    annualDaysAllowed: annual,
    allowances: {
      annual,
      sick: doc?.allowances?.sick ?? DEFAULT_SICK_LEAVE_DAYS,
    },
    offDays: doc?.offDays ?? [],
    setBy: doc?.setBy ? String(doc.setBy) : undefined,
    setByName: doc?.setByName,
    setAt: doc?.setAt,
  };
}

/**
 * Balance for a calendar year, per leave type: allowed, approved
 * (used), pending (planned) and remaining. Unpaid leave has no
 * allowance, so its allowed/remaining are null — it is tracked, never
 * limited. `excludeRequestId` lets approval re-check a request without
 * counting the request itself as planned.
 *
 * The legacy top-level annual fields (allowed/used/planned/remaining)
 * are kept alongside `types` so existing callers keep working.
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
    .select('status startDate endDate type halfDay')
    .lean();

  const types = {
    annual: { allowed: setting.allowances.annual, used: 0, planned: 0, remaining: null },
    sick: { allowed: setting.allowances.sick, used: 0, planned: 0, remaining: null },
    unpaid: { allowed: null, used: 0, planned: 0, remaining: null },
  };
  for (const request of requests) {
    const type = LEAVE_TYPES.includes(request.type) ? request.type : 'annual';
    const days = leaveDaysInYear(request, targetYear);
    if (request.status === 'approved') types[type].used += days;
    else types[type].planned += days;
  }
  for (const type of ['annual', 'sick']) {
    types[type].remaining = types[type].allowed - types[type].used - types[type].planned;
  }

  const annual = types.annual;
  return {
    staffId: String(staffId),
    year: targetYear,
    // Legacy top-level annual fields (compat): the annual type's balance.
    allowed: annual.allowed,
    used: annual.used,
    planned: annual.planned,
    remaining: annual.remaining,
    types,
    offDays: setting.offDays,
  };
}

/**
 * Balance check for a whole date range, year by year: a request that
 * spans New Year is charged to each year for the days that fall in it,
 * and must fit every year's remaining balance for its type. Returns
 * `{ ok: true }`, or `{ ok: false, year, overlap, balance, type,
 * typeBalance }` for the first year it does not fit (`balance` is the
 * full per-type balance, `typeBalance` the failing type's slice).
 * Unpaid leave is never balance-checked and always passes.
 * `excludeRequestId` lets approval re-check a request without counting
 * the request itself as planned.
 */
export async function checkBalanceForRange(
  staffId,
  start,
  end,
  { type = 'annual', halfDay = null, excludeRequestId } = {}
) {
  if (type === 'unpaid') return { ok: true };
  for (let year = startOfDay(start).getFullYear(); year <= startOfDay(end).getFullYear(); year++) {
    const balance = await getLeaveBalance(staffId, { year, excludeRequestId });
    const typeBalance = balance.types[type] ?? balance.types.annual;
    const overlap = halfDay ? 0.5 : overlapDaysInYear(start, end, year);
    if (overlap > typeBalance.remaining) {
      return { ok: false, year, overlap, balance, type, typeBalance };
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
    .select('_id startDate endDate reason type halfDay')
    .lean();
}

/**
 * Whether a half-day blocks work at `now`: morning blocks before 12:00
 * local, afternoon from 12:00 local. A full day always blocks.
 */
export function halfDayBlocksNow(halfDay, now = new Date()) {
  if (halfDay === 'morning') return now.getHours() < HALF_DAY_CUTOFF_HOUR;
  if (halfDay === 'afternoon') return now.getHours() >= HALF_DAY_CUTOFF_HOUR;
  return true;
}

/**
 * Whether an approved leave request blocks work on `date` at `now`.
 * A full day always blocks. A half-day blocks only its half — and only
 * when `date` is today: for any other date the leave is shown as
 * covering the whole day (the gate only ever asks about today, and the
 * calendar shows the leave either way).
 */
export function isLeaveBlockingOnDate(leave, date, now = new Date()) {
  if (!leave) return false;
  if (!leave.halfDay) return true;
  if (dayKey(date) !== dayKey(now)) return true;
  return halfDayBlocksNow(leave.halfDay, now);
}

/**
 * Why a staff member is unavailable on a date, or null when available.
 * Precedence: approved leave → pattern exception (working) → weekly
 * off day → ad-hoc off day. `now` is the current time: a half-day
 * leave only counts while its half is running, so a morning-leave
 * member reads as available after 12:00 and an afternoon-leave member
 * reads as available in the morning. The off-day checks below it still
 * apply when the half has passed (a weekly off day is still an off day).
 * Shape: `{ kind: 'on-leave' | 'off', source?: 'pattern' | 'adhoc',
 * reason, endDate?, requestId?, type?, halfDay? }`.
 */
export async function getDayStatus(staffId, date = new Date(), now = new Date()) {
  const day = startOfDay(date);
  const leave = await approvedLeaveOn(staffId, day);
  if (leave && isLeaveBlockingOnDate(leave, day, now)) {
    return {
      kind: 'on-leave',
      requestId: String(leave._id),
      reason: leave.reason || 'Approved leave',
      endDate: dayKey(leave.endDate),
      type: leave.type || 'annual',
      halfDay: leave.halfDay || null,
    };
  }

  // A cancelled pattern day for this one date: they work, even though
  // the weekday is a weekly off day.
  if (await hasPatternException(staffId, day)) return null;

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

/** True when a pattern exception says this staff member works on `date`. */
export async function hasPatternException(staffId, date) {
  const day = startOfDay(date);
  return Boolean(
    await PatternOffDayException.findOne({ staffId, date: day }).select('_id').lean()
  );
}

/**
 * Pattern exceptions for a set of staff over a date window, as
 * `staffId:YYYY-MM-DD` keys — the bulk lookup the calendar and the
 * bulk status check share, so one query covers a whole window.
 */
export async function getPatternExceptionKeys(staffIds, from, to) {
  const rows = await PatternOffDayException.find({
    staffId: { $in: staffIds },
    date: { $gte: startOfDay(from), $lte: startOfDay(to) },
  })
    .select('staffId date')
    .lean();
  return new Set(rows.map((row) => `${row.staffId}:${dayKey(row.date)}`));
}

/** Day statuses for a set of staff on one date, keyed by staff id. */
export async function getDayStatusesByStaff(staffIds, date = new Date(), now = new Date()) {
  const day = startOfDay(date);
  const ids = [...new Set((staffIds || []).filter(Boolean).map(String))];
  const byStaff = new Map(ids.map((id) => [id, null]));
  if (ids.length === 0) return byStaff;

  const [overrides, storeDefault, leaves, offDays, exceptions] = await Promise.all([
    LeaveSetting.find({ staffId: { $in: ids } }).select('staffId offDays').lean(),
    LeaveSetting.findOne({ staffId: null }).select('offDays').lean(),
    LeaveRequest.find({
      staffId: { $in: ids },
      status: 'approved',
      startDate: { $lte: day },
      endDate: { $gte: day },
    })
      .select('staffId startDate endDate reason type halfDay')
      .lean(),
    OffDay.find({ staffId: { $in: ids }, date: day }).select('staffId reason').lean(),
    // A cancelled pattern day for this one date: they work, so the
    // pattern must not mark them off here (or in the POS picker).
    PatternOffDayException.find({ staffId: { $in: ids }, date: day }).select('staffId').lean(),
  ]);

  const offWeekdays = new Map();
  for (const row of overrides) offWeekdays.set(String(row.staffId), row.offDays || []);
  const defaultOffDays = storeDefault?.offDays || [];
  const excepted = new Set(exceptions.map((row) => String(row.staffId)));

  for (const leave of leaves) {
    // A half-day only marks the person off during its half (see
    // getDayStatus): outside it they are available, and the pattern /
    // ad-hoc checks below still apply.
    if (!isLeaveBlockingOnDate(leave, day, now)) continue;
    byStaff.set(String(leave.staffId), {
      kind: 'on-leave',
      requestId: String(leave._id),
      reason: leave.reason || 'Approved leave',
      endDate: dayKey(leave.endDate),
      type: leave.type || 'annual',
      halfDay: leave.halfDay || null,
    });
  }

  for (const id of ids) {
    if (byStaff.get(id)) continue; // leave wins over an off day
    if (excepted.has(id)) continue; // cancelled pattern day: working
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
    if (excepted.has(id)) continue; // exception beats an ad-hoc row too
    byStaff.set(id, {
      kind: 'off',
      source: 'adhoc',
      reason: row.reason || 'Off day',
      offDayId: String(row._id),
    });
  }

  return byStaff;
}

/**
 * Whether `candidate` (a pending/approved request) overlaps the new
 * [start, end] request. A full day on either side overlaps any
 * half-day on its dates; two half-days overlap only when they are the
 * same half on the same date (morning + afternoon together is a full
 * day and is allowed).
 */
function overlapsRequest(candidate, start, end, halfDay) {
  const from = startOfDay(start);
  const to = startOfDay(end);
  const candidateFrom = startOfDay(candidate.startDate);
  const candidateTo = startOfDay(candidate.endDate);
  if (candidateTo < from || candidateFrom > to) return false;
  if (!halfDay || !candidate.halfDay) return true;
  return candidate.halfDay === halfDay && dayKey(candidate.startDate) === dayKey(start);
}

/**
 * A pending or approved request overlapping [start, end], or null.
 * `halfDay` is the new request's half ('morning' | 'afternoon' | null):
 * same-half requests on the same date overlap, opposite halves do not.
 */
export async function findOverlappingRequest(
  staffId,
  start,
  end,
  { excludeId, halfDay = null } = {}
) {
  const filter = {
    staffId,
    status: { $in: ['pending', 'approved'] },
    startDate: { $lte: startOfDay(end) },
    endDate: { $gte: startOfDay(start) },
  };
  if (excludeId) filter._id = { $ne: excludeId };
  const candidates = await LeaveRequest.find(filter)
    .select('_id startDate endDate status reason type halfDay')
    .lean();
  for (const candidate of candidates) {
    if (overlapsRequest(candidate, start, end, halfDay)) return candidate;
  }
  return null;
}

/**
 * The gate answer for "may this person clock in / sell on this date":
 * `{ unavailable: false }`, or `{ unavailable: true, kind, code, error }`
 * with a message naming the person and the reason. Shared by the clock-in
 * handler and the sale gate so the two can never disagree. `now` is the
 * current time: a half-day leave blocks only its half, so callers must
 * pass the time of the attempt (clock-in and the sale gate both do).
 */
export async function checkDayUnavailable(
  staffId,
  date = new Date(),
  staffName = 'This staff member',
  now = new Date()
) {
  const status = await getDayStatus(staffId, date, now);
  if (!status) return { unavailable: false, status: null };
  if (status.kind === 'on-leave') {
    if (status.halfDay) {
      const halfText =
        status.halfDay === 'morning' ? 'this morning (until 12:00)' : 'this afternoon (from 12:00)';
      return {
        unavailable: true,
        status,
        code: 'on-leave',
        error:
          `${staffName} is on approved leave ${halfText} (${status.reason}) — ` +
          `they cannot clock in or sell during that half of the day`,
      };
    }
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
