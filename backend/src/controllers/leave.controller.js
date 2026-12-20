import mongoose from 'mongoose';
import { Staff } from '../models/staff.model.js';
import { Branch } from '../models/branch.model.js';
import { LeaveSetting } from '../models/leaveSetting.model.js';
import { LeaveRequest } from '../models/leaveRequest.model.js';
import { OffDay } from '../models/offDay.model.js';
import { PatternOffDayException } from '../models/patternOffDayException.model.js';
import { Attendance } from '../models/attendance.model.js';
import { getHeadOfficeId } from '../services/stock.service.js';
import { logActivity } from '../services/activity.service.js';
import {
  notifyOne,
  notifyAdminsOfBranch,
} from '../services/notification.service.js';
import {
  DEFAULT_ANNUAL_LEAVE_DAYS,
  DEFAULT_SICK_LEAVE_DAYS,
  LEAVE_TYPES,
  LEAVE_TYPE_LABELS,
  WEEKDAY_NAMES,
  addDays,
  checkBalanceForRange,
  dayKey,
  daysInRange,
  findOverlappingRequest,
  getLeaveBalance,
  getDayStatus,
  getEffectiveSetting,
  getPatternExceptionKeys,
  parseDay,
  requestDays,
  startOfDay,
} from '../services/leave.service.js';
import { respondWithError } from '../utils/respondWithError.js';
import { parsePagination, paginationMeta } from '../utils/pagination.js';

/**
 * Leave & off days.
 *
 * Who may do what (permissions are `leave:manage` / `leave:apply`; the
 * permission names live in constants/permissions.js and the role defaults
 * in role.service.js — see the wiring note at the bottom of this file):
 * - Set allowances / off-day patterns: `leave:manage` (super admin/admin).
 *   Allowances are per leave type: annual (default 21) and sick
 *   (default 10); unpaid leave has no allowance. The legacy
 *   `annualDaysAllowed` field is kept in sync with `allowances.annual`.
 * - Approve / reject leave: `leave:manage`, branch-scoped — a
 *   `leave:manage` holder decides only requests from their own branch;
 *   only the system roles (super-admin / admin) decide any branch.
 *   The pending list is scoped the same way. Branch logins cannot
 *   approve (they hold no `leave:manage`).
 * - Apply for own leave, mark own off day: `leave:apply` (all staff).
 *   The controller additionally enforces "own record only" — naming
 *   another staff member's id is never honoured for a non-manager.
 *   A request is `type` annual | sick | unpaid (default annual) and may
 *   be a half-day (`halfDay` morning | afternoon, 0.5 days, one date).
 * - Withdraw: the requester (own request) or an in-scope admin may
 *   withdraw a pending request or an approved one that has not started
 *   yet. Cancel: an in-scope admin may cancel an approved request any
 *   time before its end date (including one that has started). Both
 *   free the dates, so the balance is restored automatically.
 * - Branch login: no leave of its own, cannot approve; it may view its
 *   branch's leave calendar and its branch's requests (read-only).
 *
 * Reading is scoped like reports (reportScope.service.js): scope wins
 * over the query string — an out-of-scope filter is ignored, never an
 * error and never a leak.
 */

const BRANCH_ROLE_KEY = 'branch';
const SUPER_ADMIN_ROLES = ['super-admin', 'admin'];
const MAX_CALENDAR_DAYS = 93;
const MAX_OFF_DAY_AHEAD_DAYS = 365;

const isSuperAdmin = (req) => SUPER_ADMIN_ROLES.includes(req.user?.role);
const hasPermission = (req, permission) =>
  (req.user?.permissions || []).includes(permission);
const canManageLeave = (req) => isSuperAdmin(req) || hasPermission(req, 'leave:manage');
const isBranchLogin = (req) => req.user?.role === BRANCH_ROLE_KEY;

async function ownBranchId(req) {
  if (req.user?.branchId) return String(req.user.branchId);
  return String(await getHeadOfficeId());
}

/**
 * The branch-scope rule for leave decisions (approve / reject /
 * withdraw-by-admin / cancel): the system roles (super-admin / admin)
 * decide any branch; a `leave:manage` holder decides only requests from
 * their own branch. Returns an error string naming the rule and both
 * branches, or null when the caller is in scope. A request with no
 * branch recorded falls back to the requester's branch.
 */
async function decisionScopeError(req, request) {
  if (isSuperAdmin(req)) return null;
  const requestBranchId = String(
    request.branchId?._id || request.branchId || request.staffId?.branchId || ''
  );
  const own = await ownBranchId(req);
  if (!requestBranchId || requestBranchId === own) return null;
  const [requestBranch, ownBranch] = await Promise.all([
    Branch.findById(requestBranchId).select('name').lean(),
    Branch.findById(own).select('name').lean(),
  ]);
  return (
    `Leave decisions are branch-scoped: you can only decide leave for your own branch ` +
    `(${ownBranch?.name || 'your branch'}). This request belongs to ` +
    `${requestBranch?.name || 'another branch'}.`
  );
}

/** In-app link for a leave request (see notification.model.js for the shape). */
function leaveLink(requestId) {
  return requestId
    ? `/dashboard?section=leave&requestId=${requestId}`
    : '/dashboard?section=leave';
}

/** "3 days of annual leave, 2026-12-21 to 2026-12-23" — for logs and notifications. */
function describeRequest(request) {
  const days = requestDays(request);
  const dayText = `${days} day${days === 1 ? '' : 's'}`;
  const halfText = request.halfDay ? ` (${request.halfDay} half-day)` : '';
  return `${dayText} of ${LEAVE_TYPE_LABELS[request.type || 'annual'] || 'annual leave'}${halfText}, ${dayKey(request.startDate)} to ${dayKey(request.endDate)}`;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Sun 20 Dec" for a date — the label notifications use for an off day. */
function shortDateLabel(date) {
  const day = startOfDay(date);
  return `${WEEKDAY_NAMES[day.getDay()].slice(0, 3)} ${day.getDate()} ${MONTH_SHORT[day.getMonth()]}`;
}

function cleanText(value, max = 500) {
  if (value === undefined || value === null || value === '') return undefined;
  const text = String(value).trim().slice(0, max);
  return text || undefined;
}

/** Resolves the staff member a request/off-day is about, or an error response. */
async function resolveTargetStaff(req, { staffId, allowOtherForManager }) {
  const targetId = staffId || req.user?.userId;
  if (!mongoose.isValidObjectId(targetId)) {
    return { status: 400, error: 'staffId must be a valid staff id' };
  }
  if (staffId && String(staffId) !== String(req.user?.userId) && !allowOtherForManager) {
    return { status: 403, error: 'You can only manage your own leave and off days' };
  }
  const target = await Staff.findById(targetId);
  if (!target) return { status: 404, error: 'Staff not found' };
  if (target.role === BRANCH_ROLE_KEY) {
    return { status: 403, error: 'Branch logins do not have leave or off days' };
  }
  return { target };
}

function presentSetting(setting, staffName) {
  // staffId may be a raw id or a populated { _id, name, ... } document.
  const staffRef = setting.staffId;
  const staffIdValue =
    staffRef && typeof staffRef === 'object' ? staffRef._id : staffRef;
  const allowances = setting.allowances || {};
  const annual =
    allowances.annual ?? setting.annualDaysAllowed ?? DEFAULT_ANNUAL_LEAVE_DAYS;
  return {
    id: setting._id ? String(setting._id) : undefined,
    staffId: staffIdValue ? String(staffIdValue) : null,
    staffName: staffName ?? (staffRef && typeof staffRef === 'object' ? staffRef.name : undefined) ?? (setting.staffId ? undefined : 'Store default'),
    annualDaysAllowed: annual,
    allowances: {
      annual,
      sick: allowances.sick ?? DEFAULT_SICK_LEAVE_DAYS,
    },
    offDays: setting.offDays || [],
    offDayNames: (setting.offDays || []).map((day) => WEEKDAY_NAMES[day]),
    setBy: setting.setBy ? String(setting.setBy) : undefined,
    setByName: setting.setByName,
    setAt: setting.setAt,
    updatedAt: setting.updatedAt,
  };
}

function presentRequest(request) {
  const doc = request.toObject ? request.toObject({ virtuals: true }) : request;
  const staff = doc.staffId && typeof doc.staffId === 'object' ? doc.staffId : null;
  const branch = doc.branchId && typeof doc.branchId === 'object' ? doc.branchId : null;
  const decidedBy = doc.decidedBy && typeof doc.decidedBy === 'object' ? doc.decidedBy : null;
  return {
    id: String(doc._id),
    staffId: staff ? String(staff._id) : String(doc.staffId),
    staffName: staff?.name,
    branchId: branch ? String(branch._id) : doc.branchId ? String(doc.branchId) : undefined,
    branchName: branch?.name,
    startDate: dayKey(doc.startDate),
    endDate: dayKey(doc.endDate),
    days: doc.days,
    type: doc.type || 'annual',
    halfDay: doc.halfDay || null,
    reason: doc.reason,
    status: doc.status,
    decidedBy: decidedBy ? String(decidedBy._id) : doc.decidedBy ? String(doc.decidedBy) : undefined,
    decidedByName: doc.decidedByName || decidedBy?.name,
    decisionNote: doc.decisionNote,
    decidedAt: doc.decidedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function presentOffDay(offDay) {
  const doc = offDay.toObject ? offDay.toObject({ virtuals: true }) : offDay;
  const staff = doc.staffId && typeof doc.staffId === 'object' ? doc.staffId : null;
  const branch = doc.branchId && typeof doc.branchId === 'object' ? doc.branchId : null;
  return {
    id: String(doc._id),
    staffId: staff ? String(staff._id) : String(doc.staffId),
    staffName: staff?.name,
    branchId: branch ? String(branch._id) : doc.branchId ? String(doc.branchId) : undefined,
    branchName: branch?.name,
    date: dayKey(doc.date),
    reason: doc.reason,
    source: doc.source,
    createdByName: doc.createdByName,
    createdAt: doc.createdAt,
  };
}

/** Applies the caller's read scope to a request/off-day filter, in place. */
async function applyReadScope(req, filter, { staffId, branchId } = {}) {
  if (isBranchLogin(req)) {
    const own = await ownBranchId(req);
    if (branchId && String(branchId) !== own) {
      return 'A branch login can only view leave for its own branch';
    }
    filter.branchId = own;
    if (staffId) filter.staffId = staffId;
    return null;
  }
  if (!canManageLeave(req)) {
    // Staff see only their own leave. Asking for someone else's is not
    // an error to leak over: the scope simply wins.
    filter.staffId = req.user?.userId;
    return null;
  }
  if (branchId) filter.branchId = branchId;
  if (staffId) filter.staffId = staffId;
  return null;
}

/* ------------------------------------------------------------------ */
/* Settings: allowances + weekly off-day patterns                      */
/* ------------------------------------------------------------------ */

/**
 * GET /api/leave/settings — every rule on file: the store default plus
 * each per-staff override. `leave:manage` only (route-enforced).
 */
export async function getLeaveSettings(req, res) {
  try {
    const settings = await LeaveSetting.find()
      .populate('staffId', 'name role')
      .sort({ staffId: 1 })
      .lean();
    const storeDefault = settings.find((s) => !s.staffId);
    const overrides = settings.filter((s) => s.staffId);
    res.json({
      storeDefault: storeDefault
        ? presentSetting(storeDefault)
        : {
            staffId: null,
            staffName: 'Store default',
            annualDaysAllowed: DEFAULT_ANNUAL_LEAVE_DAYS,
            allowances: {
              annual: DEFAULT_ANNUAL_LEAVE_DAYS,
              sick: DEFAULT_SICK_LEAVE_DAYS,
            },
            offDays: [],
            offDayNames: [],
          },
      overrides: overrides.map((s) => presentSetting(s, s.staffId?.name)),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get leave settings error', message: 'Failed to load leave settings' });
  }
}

/**
 * PUT /api/leave/settings — set the store default (no staffId) or a
 * per-staff override (staffId). At least one of `allowances`,
 * `annualDaysAllowed` / `offDays` must be supplied; omitted fields keep
 * their current value. `allowances` is per-type: `{ annual, sick }`
 * (each a whole number of days, 0–365). The legacy `annualDaysAllowed`
 * sets `allowances.annual` too — when both are given, `allowances.annual`
 * wins — and both are written, so the two stay in sync. Records who set
 * it and when. `leave:manage` only (route-enforced).
 */
export async function setLeaveSetting(req, res) {
  try {
    const { staffId, annualDaysAllowed, allowances, offDays } = req.body || {};
    const allowancesInput =
      allowances && typeof allowances === 'object' ? allowances : undefined;
    // The new per-type field wins over the legacy one when both are given.
    const annualInput =
      allowancesInput?.annual !== undefined ? allowancesInput.annual : annualDaysAllowed;
    const sickInput = allowancesInput?.sick;
    if (annualInput === undefined && sickInput === undefined && offDays === undefined) {
      res.status(400).json({ error: 'Provide allowances, annualDaysAllowed or offDays to set' });
      return;
    }
    for (const [name, value] of [
      ['allowances.annual', annualInput],
      ['allowances.sick', sickInput],
    ]) {
      if (
        value !== undefined &&
        (!Number.isInteger(value) || value < 0 || value > 365)
      ) {
        res.status(400).json({ error: `${name} must be a whole number of days between 0 and 365` });
        return;
      }
    }
    if (
      offDays !== undefined &&
      (!Array.isArray(offDays) ||
        offDays.some((day) => !Number.isInteger(day) || day < 0 || day > 6))
    ) {
      res.status(400).json({ error: 'offDays must be weekday numbers 0 (Sunday) to 6 (Saturday)' });
      return;
    }

    let target = null;
    if (staffId) {
      if (!mongoose.isValidObjectId(staffId)) {
        res.status(400).json({ error: 'staffId must be a valid staff id' });
        return;
      }
      target = await Staff.findById(staffId);
      if (!target) {
        res.status(404).json({ error: 'Staff not found' });
        return;
      }
      if (target.role === BRANCH_ROLE_KEY) {
        res.status(403).json({ error: 'Branch logins do not have leave or off days' });
        return;
      }
    }

    const uniqueOffDays = offDays === undefined ? undefined : [...new Set(offDays)].sort();
    // Write both the legacy field and the per-type allowance so the two
    // stay in sync (see the model's pre-save hook for direct saves).
    const setting = await LeaveSetting.findOneAndUpdate(
      { staffId: staffId ? target._id : null },
      {
        $set: {
          ...(annualInput !== undefined
            ? { annualDaysAllowed: annualInput, 'allowances.annual': annualInput }
            : {}),
          ...(sickInput !== undefined ? { 'allowances.sick': sickInput } : {}),
          ...(uniqueOffDays !== undefined ? { offDays: uniqueOffDays } : {}),
          setBy: req.user.userId,
          setByName: req.user.name,
          setAt: new Date(),
        },
        $setOnInsert: {
          staffId: staffId ? target._id : null,
          ...(annualInput === undefined
            ? {
                annualDaysAllowed: DEFAULT_ANNUAL_LEAVE_DAYS,
                'allowances.annual': DEFAULT_ANNUAL_LEAVE_DAYS,
              }
            : {}),
          ...(sickInput === undefined ? { 'allowances.sick': DEFAULT_SICK_LEAVE_DAYS } : {}),
          ...(uniqueOffDays === undefined ? { offDays: [] } : {}),
        },
      },
      { upsert: true, new: true }
    ).populate('staffId', 'name role');

    const allowanceText =
      `${setting.allowances?.annual ?? setting.annualDaysAllowed} annual / ` +
      `${setting.allowances?.sick ?? DEFAULT_SICK_LEAVE_DAYS} sick days per year`;
    await logActivity({
      req,
      branchId: target?.branchId,
      type: 'leave.settings_updated',
      summary: target
        ? `${req.user.name} set leave rules for ${target.name}: ${allowanceText}` +
          (setting.offDays.length ? `, off ${setting.offDays.map((d) => WEEKDAY_NAMES[d]).join(', ')}` : ', no weekly off days')
        : `${req.user.name} set the store leave default: ${allowanceText}` +
          (setting.offDays.length ? `, off ${setting.offDays.map((d) => WEEKDAY_NAMES[d]).join(', ')}` : ', no weekly off days'),
      entityType: 'leave-setting',
      entityId: setting._id,
      metadata: {
        staffId: target ? String(target._id) : null,
        staffName: target?.name,
        annualDaysAllowed: setting.annualDaysAllowed,
        allowances: {
          annual: setting.allowances?.annual ?? setting.annualDaysAllowed,
          sick: setting.allowances?.sick ?? DEFAULT_SICK_LEAVE_DAYS,
        },
        offDays: setting.offDays,
      },
    });

    res.json({ setting: presentSetting(setting, target?.name) });
  } catch (error) {
    respondWithError(res, error, { context: 'Set leave setting error', message: 'Failed to save leave settings' });
  }
}

/* ------------------------------------------------------------------ */
/* Balances                                                            */
/* ------------------------------------------------------------------ */

/** GET /api/leave/balance — the signed-in staff member's own balance. */
export async function getMyLeaveBalance(req, res) {
  try {
    if (isBranchLogin(req)) {
      res.status(403).json({ error: 'Branch logins do not have leave' });
      return;
    }
    const year = req.query.year ? Number(req.query.year) : undefined;
    if (year !== undefined && (!Number.isInteger(year) || year < 2000 || year > 2100)) {
      res.status(400).json({ error: 'year must be a valid year' });
      return;
    }
    res.json({ balance: await getLeaveBalance(req.user.userId, { year }) });
  } catch (error) {
    respondWithError(res, error, { context: 'Get leave balance error', message: 'Failed to load leave balance' });
  }
}

/**
 * GET /api/leave/balance/:staffId — one staff member's balance. Own
 * balance, or any staff for `leave:manage`; a branch login may only ask
 * for staff of its own branch.
 */
export async function getLeaveBalanceForStaff(req, res) {
  try {
    const { staffId } = req.params;
    if (!mongoose.isValidObjectId(staffId)) {
      res.status(400).json({ error: 'staffId must be a valid staff id' });
      return;
    }
    const target = await Staff.findById(staffId).select('_id name role branchId status');
    if (!target) {
      res.status(404).json({ error: 'Staff not found' });
      return;
    }
    if (target.role === BRANCH_ROLE_KEY) {
      res.status(403).json({ error: 'Branch logins do not have leave' });
      return;
    }
    if (!canManageLeave(req) && String(staffId) !== String(req.user?.userId)) {
      if (!isBranchLogin(req)) {
        res.status(403).json({ error: 'You can only view your own leave balance' });
        return;
      }
      const own = await ownBranchId(req);
      const targetBranch = target.branchId ? String(target.branchId) : own;
      if (targetBranch !== own) {
        res.status(403).json({ error: 'A branch login can only view leave for its own branch' });
        return;
      }
    }
    const year = req.query.year ? Number(req.query.year) : undefined;
    if (year !== undefined && (!Number.isInteger(year) || year < 2000 || year > 2100)) {
      res.status(400).json({ error: 'year must be a valid year' });
      return;
    }
    res.json({
      balance: await getLeaveBalance(staffId, { year }),
      staff: { id: String(target._id), name: target.name },
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get leave balance error', message: 'Failed to load leave balance' });
  }
}

/* ------------------------------------------------------------------ */
/* Off days: "Off today"                                               */
/* ------------------------------------------------------------------ */

/**
 * POST /api/leave/off-days — mark an off day. Own record only, unless
 * `leave:manage` names a staffId. `date` defaults to today; it must be
 * today or in the future (at most a year ahead). A day already off by
 * weekly pattern needs no record and is answered as already-off; a day
 * already on approved leave, or a day the person is already clocked in
 * for, is rejected with the reason.
 */
export async function markOffDay(req, res) {
  try {
    const { date, reason, staffId } = req.body || {};
    const manage = canManageLeave(req);
    const resolved = await resolveTargetStaff(req, { staffId, allowOtherForManager: manage });
    if (resolved.error) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }
    const { target } = resolved;

    const parsed = date === undefined ? { date: startOfDay(new Date()), key: dayKey() } : parseDay(date);
    if (parsed.error) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const day = parsed.date;
    const today = startOfDay(new Date());
    if (day < today) {
      res.status(400).json({ error: 'An off day cannot be in the past' });
      return;
    }
    if (day > addDays(today, MAX_OFF_DAY_AHEAD_DAYS)) {
      res.status(400).json({ error: `An off day cannot be more than ${MAX_OFF_DAY_AHEAD_DAYS} days ahead` });
      return;
    }

    const existingStatus = await getDayStatus(target._id, day);
    if (existingStatus?.kind === 'on-leave') {
      res.status(409).json({
        error: `${target.name} is already on approved leave on ${parsed.key} (until ${existingStatus.endDate}) — no off day is needed`,
        code: 'on-leave',
      });
      return;
    }
    if (existingStatus?.kind === 'off' && existingStatus.source === 'pattern') {
      // Already off by weekly pattern: nothing to record, but answer
      // with the status so the caller can show "Off" either way.
      res.json({ offDay: null, alreadyOff: true, status: existingStatus, date: parsed.key });
      return;
    }

    // Clocked in today already? Marking today off after resuming makes
    // no sense — and would strand the open record.
    if (day.getTime() === today.getTime()) {
      const open = await Attendance.findOne({ staffId: target._id, clockOutAt: null })
        .sort({ clockInAt: -1 })
        .lean();
      if (open) {
        res.status(409).json({
          error: `${target.name} is already clocked in today — clock out first, or ask an admin to correct the record`,
          code: 'already-clocked-in',
        });
        return;
      }
    }

    // An exception for this date said "work that day instead" — the
    // new off-day choice supersedes it, so remove it first. (An
    // exception and an OffDay row never coexist for one staff member
    // and date; see PatternOffDayException.)
    await PatternOffDayException.deleteOne({ staffId: target._id, date: day });

    let offDay;
    try {
      offDay = await OffDay.create({
        staffId: target._id,
        branchId: target.branchId || (await getHeadOfficeId()),
        date: day,
        reason: cleanText(reason),
        source: manage && String(target._id) !== String(req.user?.userId) ? 'admin' : 'self',
        createdBy: req.user.userId,
        createdByName: req.user.name,
      });
    } catch (error) {
      if (error?.code === 11000) {
        res.status(409).json({
          error: `${target.name} is already marked off on ${parsed.key}`,
          code: 'already-off',
        });
        return;
      }
      throw error;
    }

    await logActivity({
      req,
      branchId: target.branchId,
      type: 'leave.off_day_marked',
      summary: `${req.user.name} marked ${target.name} off on ${parsed.key}${offDay.reason ? `: ${offDay.reason}` : ''}`,
      entityType: 'off-day',
      entityId: offDay._id,
      metadata: { staffId: String(target._id), staffName: target.name, date: parsed.key },
    });

    const populated = await OffDay.findById(offDay._id)
      .populate('staffId', 'name')
      .populate('branchId', 'name');
    res.status(201).json({
      offDay: presentOffDay(populated),
      status: await getDayStatus(target._id, day),
      date: parsed.key,
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Mark off day error', message: 'Failed to mark off day' });
  }
}

/**
 * DELETE /api/leave/off-days/:date — cancel an off day for today or a
 * future date (own, or any staff in scope for `leave:manage`, via
 * `?staffId=`). Two cases:
 * - Ad-hoc off day (an OffDay row): the row is deleted.
 * - Weekly-pattern off day: there is no row to delete, so a one-off
 *   PatternOffDayException is recorded for this date only — the staff
 *   member works this one day, and the same weekday next week is
 *   still off. The pattern itself is never changed here.
 * An approved-leave day can never be cancelled this way (cancel the
 * leave request instead), and a past off day cannot be cancelled.
 * Every cancel writes an activity log entry and notifies the people
 * affected: an admin cancelling someone else's off day notifies that
 * staff member and the branch's other admins; a staff member
 * cancelling their own off day notifies the branch's admins.
 * Super admin and any `leave:manage` holder (including the
 * `administrator` general-admin role, which the boot grant gives
 * `leave:manage` even on older databases) may cancel any staff
 * member's off day via `?staffId=` — there is no branch scoping on
 * off-day cancels, matching the task: any staff, any branch.
 */
export async function cancelOffDay(req, res) {
  try {
    const parsed = parseDay(req.params.date);
    if (parsed.error) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const { staffId } = req.query;
    const manage = canManageLeave(req);
    const resolved = await resolveTargetStaff(req, { staffId, allowOtherForManager: manage });
    if (resolved.error) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }
    const { target } = resolved;

    const day = parsed.date;
    const today = startOfDay(new Date());
    if (day < today) {
      res.status(400).json({ error: 'An off day in the past cannot be cancelled' });
      return;
    }

    const status = await getDayStatus(target._id, day);
    if (status?.kind === 'on-leave') {
      res.status(409).json({
        error:
          `${target.name} is on approved leave on ${parsed.key} (until ${status.endDate}) — ` +
          'cancel the leave request instead',
        code: 'on-leave',
      });
      return;
    }
    if (status?.kind !== 'off') {
      res.status(404).json({ error: `${target.name} has no off day marked on ${parsed.key}` });
      return;
    }

    // An ad-hoc row for the date, if one exists, is deleted. (A pattern
    // day usually has no row — but a row can exist if the pattern was
    // set after the day was marked off; deleting it alone would still
    // leave the pattern, so the exception below covers that too.)
    const offDay = await OffDay.findOne({ staffId: target._id, date: day });
    if (offDay) await offDay.deleteOne();

    // Still off by weekly pattern? Record a one-off exception for this
    // date only — they work this one day; the pattern is unchanged.
    const setting = await getEffectiveSetting(target._id);
    const patternApplies = setting.offDays.includes(day.getDay());
    let exception = null;
    if (patternApplies) {
      exception = await PatternOffDayException.findOneAndUpdate(
        { staffId: target._id, date: day },
        {
          $setOnInsert: {
            branchId: target.branchId || (await getHeadOfficeId()),
            reason: cleanText(req.body?.reason),
            cancelledBy: req.user.userId,
            cancelledByName: req.user.name,
          },
        },
        { upsert: true, new: true }
      );
    }

    await logActivity({
      req,
      branchId: target.branchId,
      type: 'leave.off_day_cancelled',
      summary: patternApplies
        ? `${req.user.name} cancelled ${target.name}'s weekly off day on ${parsed.key} — this one date only, the pattern is unchanged`
        : `${req.user.name} cancelled ${target.name}'s off day on ${parsed.key}`,
      entityType: 'off-day',
      entityId: offDay?._id ?? exception?._id,
      metadata: {
        staffId: String(target._id),
        staffName: target.name,
        date: parsed.key,
        source: patternApplies ? 'pattern' : 'adhoc',
      },
    });

    // Everyone affected must SEE the cancel (best-effort: the
    // notification helpers never throw, so a failed send cannot fail
    // the cancel itself):
    // - an admin cancelling someone else's off day notifies that staff
    //   member ("Your off day … was cancelled by … — you can clock in
    //   and sell today") AND the branch's other admins;
    // - a staff member cancelling their own off day notifies the
    //   branch's admins (excluding the actor).
    const dateLabel = shortDateLabel(day);
    const actorIsTarget = String(target._id) === String(req.user?.userId);
    const patternNote = patternApplies ? ' — only this one date changes, the weekly off day stays' : '';
    if (!actorIsTarget) {
      await notifyOne({
        recipientId: target._id,
        branchId: target.branchId,
        type: 'leave.off_day_cancelled',
        title: 'Your off day was cancelled',
        body: `Your off day on ${dateLabel} was cancelled by ${req.user.name} — you can clock in and sell today${patternNote}`,
        link: '/dashboard?section=leave',
        entityType: 'off-day',
        entityId: offDay ? String(offDay._id) : undefined,
      });
    }
    await notifyAdminsOfBranch(
      target.branchId,
      {
        type: 'leave.off_day_cancelled',
        title: actorIsTarget
          ? `${target.name} cancelled their off day`
          : `${target.name}'s off day was cancelled`,
        body: actorIsTarget
          ? `${target.name} cancelled their off day on ${dateLabel} — they can clock in and sell today${patternNote}`
          : `${req.user.name} cancelled ${target.name}'s off day on ${dateLabel} — ${target.name} can clock in and sell today${patternNote}`,
        link: '/dashboard?section=leave',
        entityType: 'off-day',
        entityId: offDay ? String(offDay._id) : undefined,
      },
      { excludeStaffId: req.user.userId }
    );
    res.json({ cancelled: true, date: parsed.key, source: patternApplies ? 'pattern' : 'adhoc' });
  } catch (error) {
    respondWithError(res, error, { context: 'Cancel off day error', message: 'Failed to cancel off day' });
  }
}

/** GET /api/leave/off-days — ad-hoc off days in scope (filters: staffId, branchId, from, to). */
export async function getOffDays(req, res) {
  try {
    const pagination = parsePagination(req.query);
    if (pagination.error) {
      res.status(400).json({ error: pagination.error });
      return;
    }
    const { staffId, branchId, from, to } = req.query;
    if (staffId && !mongoose.isValidObjectId(staffId)) {
      res.status(400).json({ error: 'staffId must be a valid staff id' });
      return;
    }
    if (branchId && !mongoose.isValidObjectId(branchId)) {
      res.status(400).json({ error: 'branchId must be a valid branch id' });
      return;
    }
    const filter = {};
    const dateRange = {};
    if (from) {
      const parsed = parseDay(from);
      if (parsed.error) {
        res.status(400).json({ error: `from ${parsed.error}` });
        return;
      }
      dateRange.$gte = parsed.date;
    }
    if (to) {
      const parsed = parseDay(to);
      if (parsed.error) {
        res.status(400).json({ error: `to ${parsed.error}` });
        return;
      }
      dateRange.$lte = parsed.date;
    }
    if (Object.keys(dateRange).length) filter.date = dateRange;

    const scopeError = await applyReadScope(req, filter, { staffId, branchId });
    if (scopeError) {
      res.status(403).json({ error: scopeError });
      return;
    }

    const [offDays, total] = await Promise.all([
      OffDay.find(filter)
        .populate('staffId', 'name')
        .populate('branchId', 'name')
        .sort({ date: 1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      OffDay.countDocuments(filter),
    ]);
    res.json({ offDays: offDays.map(presentOffDay), pagination: paginationMeta(pagination, total) });
  } catch (error) {
    respondWithError(res, error, { context: 'Get off days error', message: 'Failed to load off days' });
  }
}

/* ------------------------------------------------------------------ */
/* Leave requests                                                      */
/* ------------------------------------------------------------------ */

/**
 * POST /api/leave/requests — apply for leave. Own record only (staff
 * apply for themselves; a manager applies for themselves the same way).
 * Body: `{ startDate, days, reason, type?, halfDay? }` — `type` is
 * 'annual' (default), 'sick' or 'unpaid'; `halfDay` is 'morning' |
 * 'afternoon' for a 0.5-day request on a single date (pass `days: 0.5`
 * or omit it). Rejects: a start date in the past, days beyond the
 * remaining balance of the request's type (unpaid is never checked),
 * overlap with another pending/approved request (same-half twice, or a
 * full day over a half-day; morning + afternoon on one date is allowed),
 * a morning half-day for today requested after 12:00, and a start of
 * today when already clocked in (except an afternoon half-day — the
 * morning is being worked). On success the branch's leave managers and
 * the super admins are notified in-app.
 */
export async function applyForLeave(req, res) {
  try {
    const { startDate, days, reason, type, halfDay } = req.body || {};
    if (isBranchLogin(req)) {
      res.status(403).json({ error: 'Branch logins cannot apply for leave' });
      return;
    }
    const leaveType = type === undefined ? 'annual' : type;
    if (!LEAVE_TYPES.includes(leaveType)) {
      res.status(400).json({ error: "type must be one of 'annual', 'sick', 'unpaid'" });
      return;
    }
    const half = halfDay === undefined || halfDay === null ? null : halfDay;
    if (half !== null && half !== 'morning' && half !== 'afternoon') {
      res.status(400).json({ error: "halfDay must be 'morning' or 'afternoon'" });
      return;
    }
    const parsed = parseDay(startDate);
    if (parsed.error) {
      res.status(400).json({ error: `startDate ${parsed.error}` });
      return;
    }
    let requestDaysValue;
    if (half) {
      if (days !== undefined && days !== 0.5) {
        res.status(400).json({ error: 'A half-day request is 0.5 days on a single date — pass days: 0.5 with halfDay' });
        return;
      }
      requestDaysValue = 0.5;
    } else if (!Number.isInteger(days) || days < 1 || days > 365) {
      res.status(400).json({ error: 'days must be a whole number between 1 and 365' });
      return;
    } else {
      requestDaysValue = days;
    }
    const cleanReason = cleanText(reason);
    if (!cleanReason) {
      res.status(400).json({ error: 'A reason is required for leave' });
      return;
    }

    const staff = await Staff.findById(req.user.userId);
    if (!staff) {
      res.status(404).json({ error: 'Staff not found' });
      return;
    }
    if (staff.role === BRANCH_ROLE_KEY) {
      res.status(403).json({ error: 'Branch logins cannot apply for leave' });
      return;
    }

    const start = parsed.date;
    const today = startOfDay(new Date());
    if (start < today) {
      res.status(400).json({ error: 'Leave cannot start in the past' });
      return;
    }
    const end = half ? start : addDays(start, requestDaysValue - 1);
    const now = new Date();

    // A morning half-day for today requested after 12:00: the morning
    // is already over, so there is nothing left to take.
    if (half === 'morning' && start.getTime() === today.getTime() && now.getHours() >= 12) {
      res.status(400).json({
        error: 'The morning is already over — a morning half-day for today must be requested before 12:00',
        code: 'half-day-passed',
      });
      return;
    }

    // Already clocked in today and asking for leave from today: the day
    // is already being worked, so it cannot also be leave — except an
    // afternoon half-day, whose morning is the shift being worked.
    if (start.getTime() === today.getTime() && (!half || half === 'morning')) {
      const open = await Attendance.findOne({ staffId: staff._id, clockOutAt: null })
        .sort({ clockInAt: -1 })
        .lean();
      if (open) {
        res.status(409).json({
          error: 'You are already clocked in today — leave cannot start today; pick tomorrow or later',
          code: 'already-clocked-in',
        });
        return;
      }
    }

    const overlap = await findOverlappingRequest(staff._id, start, end, { halfDay: half });
    if (overlap) {
      const overlapHalf = overlap.halfDay ? ` (${overlap.halfDay} half-day)` : '';
      res.status(409).json({
        error:
          `This overlaps your ${overlap.status} leave ${dayKey(overlap.startDate)} to ` +
          `${dayKey(overlap.endDate)}${overlapHalf} — change the dates or cancel that request first`,
        code: 'overlapping-leave',
      });
      return;
    }

    const balanceCheck = await checkBalanceForRange(staff._id, start, end, {
      type: leaveType,
      halfDay: half,
    });
    if (!balanceCheck.ok) {
      const { year, overlap: needed, balance, typeBalance } = balanceCheck;
      const typeBalanceValue = typeBalance || balance;
      res.status(400).json({
        error:
          `Only ${typeBalanceValue.remaining} ${LEAVE_TYPE_LABELS[leaveType]} day${typeBalanceValue.remaining === 1 ? '' : 's'} remaining in ${year} ` +
          `(${typeBalanceValue.allowed} allowed − ${typeBalanceValue.used} taken − ${typeBalanceValue.planned} already requested) — ` +
          `this request needs ${needed} day${needed === 1 ? '' : 's'} in ${year}`,
        code: 'insufficient-balance',
        balance,
      });
      return;
    }
    const balance = await getLeaveBalance(staff._id, { year: start.getFullYear() });

    const request = await LeaveRequest.create({
      staffId: staff._id,
      branchId: staff.branchId || (await getHeadOfficeId()),
      startDate: start,
      endDate: end,
      days: requestDaysValue,
      type: leaveType,
      halfDay: half,
      reason: cleanReason,
      status: 'pending',
    });

    await logActivity({
      req,
      branchId: staff.branchId,
      type: 'leave.applied',
      summary: `${staff.name} applied for ${describeRequest(request)}: ${cleanReason}`,
      entityType: 'leave-request',
      entityId: request._id,
      metadata: {
        staffId: String(staff._id),
        staffName: staff.name,
        startDate: dayKey(start),
        endDate: dayKey(end),
        days: requestDaysValue,
        type: leaveType,
        halfDay: half,
      },
    });

    await notifyAdminsOfBranch(
      staff.branchId || (await getHeadOfficeId()),
      {
        type: 'leave.requested',
        title: `New leave request from ${staff.name}`,
        body: `${staff.name} requested ${describeRequest(request)}: ${cleanReason}`,
        link: leaveLink(request._id),
        entityType: 'leave-request',
        entityId: String(request._id),
      },
      { excludeStaffId: staff._id }
    );

    const populated = await LeaveRequest.findById(request._id)
      .populate('staffId', 'name')
      .populate('branchId', 'name');
    res.status(201).json({ request: presentRequest(populated), balance });
  } catch (error) {
    respondWithError(res, error, { context: 'Apply for leave error', message: 'Failed to apply for leave' });
  }
}

/** GET /api/leave/requests — leave requests in scope (filters: status, staffId, branchId, from, to). */
export async function getLeaveRequests(req, res) {
  try {
    const pagination = parsePagination(req.query);
    if (pagination.error) {
      res.status(400).json({ error: pagination.error });
      return;
    }
    const { status, staffId, branchId, from, to } = req.query;
    if (status && !['pending', 'approved', 'rejected', 'withdrawn', 'cancelled'].includes(status)) {
      res.status(400).json({ error: 'status must be one of pending, approved, rejected, withdrawn, cancelled' });
      return;
    }
    if (staffId && !mongoose.isValidObjectId(staffId)) {
      res.status(400).json({ error: 'staffId must be a valid staff id' });
      return;
    }
    if (branchId && !mongoose.isValidObjectId(branchId)) {
      res.status(400).json({ error: 'branchId must be a valid branch id' });
      return;
    }
    const filter = {};
    if (status) filter.status = status;
    const range = {};
    if (from) {
      const parsed = parseDay(from);
      if (parsed.error) {
        res.status(400).json({ error: `from ${parsed.error}` });
        return;
      }
      range.$gte = parsed.date;
    }
    if (to) {
      const parsed = parseDay(to);
      if (parsed.error) {
        res.status(400).json({ error: `to ${parsed.error}` });
        return;
      }
      range.$lte = parsed.date;
    }
    // A request counts if its range touches the window, not only if it
    // starts inside it.
    if (Object.keys(range).length) {
      filter.$and = [
        ...(range.$gte ? [{ endDate: { $gte: range.$gte } }] : []),
        ...(range.$lte ? [{ startDate: { $lte: range.$lte } }] : []),
      ];
    }

    const scopeError = await applyReadScope(req, filter, { staffId, branchId });
    if (scopeError) {
      res.status(403).json({ error: scopeError });
      return;
    }

    // The pending list is branch-scoped for non-system approvers: a
    // manager sees only their own branch's pending requests (the ones
    // they may decide); super admin sees all. A branchId filter asking
    // for another branch is overridden, never an error and never a leak.
    if (status === 'pending' && canManageLeave(req) && !isSuperAdmin(req) && !isBranchLogin(req)) {
      filter.branchId = await ownBranchId(req);
    }

    const [requests, total] = await Promise.all([
      LeaveRequest.find(filter)
        .populate('staffId', 'name')
        .populate('branchId', 'name')
        .populate('decidedBy', 'name')
        .sort({ createdAt: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      LeaveRequest.countDocuments(filter),
    ]);
    res.json({
      requests: requests.map(presentRequest),
      pagination: paginationMeta(pagination, total),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get leave requests error', message: 'Failed to load leave requests' });
  }
}

/** GET /api/leave/requests/:id — one request, in scope. */
export async function getLeaveRequest(req, res) {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).json({ error: 'Invalid leave request id' });
      return;
    }
    const request = await LeaveRequest.findById(id)
      .populate('staffId', 'name')
      .populate('branchId', 'name')
      .populate('decidedBy', 'name');
    if (!request) {
      res.status(404).json({ error: 'Leave request not found' });
      return;
    }
    if (!canManageLeave(req) && !isBranchLogin(req) && String(request.staffId?._id || request.staffId) !== String(req.user?.userId)) {
      res.status(403).json({ error: 'You can only view your own leave requests' });
      return;
    }
    if (isBranchLogin(req)) {
      const own = await ownBranchId(req);
      if (String(request.branchId?._id || request.branchId) !== own) {
        res.status(403).json({ error: 'A branch login can only view leave for its own branch' });
        return;
      }
    }
    res.json({ request: presentRequest(request) });
  } catch (error) {
    respondWithError(res, error, { context: 'Get leave request error', message: 'Failed to load leave request' });
  }
}

/**
 * POST /api/leave/requests/:id/approve — approve a pending request.
 * Re-checks the balance at decision time (two pending requests can
 * together exceed the allowance; the second approval must fail with the
 * reason, not silently overdraw). Branch-scoped: a `leave:manage`
 * holder decides only their own branch's requests; only the system
 * roles decide any branch (403 otherwise). The requesting staff member
 * is notified in-app. `leave:manage` only (route-enforced).
 */
export async function approveLeaveRequest(req, res) {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).json({ error: 'Invalid leave request id' });
      return;
    }
    const request = await LeaveRequest.findById(id)
      .populate('staffId', 'name branchId')
      .populate('branchId', 'name');
    if (!request) {
      res.status(404).json({ error: 'Leave request not found' });
      return;
    }
    const scopeError = await decisionScopeError(req, request);
    if (scopeError) {
      res.status(403).json({ error: scopeError });
      return;
    }
    if (request.status !== 'pending') {
      res.status(409).json({ error: `This leave request is already ${request.status}` });
      return;
    }
    // Balance without this request's own planned days: approving must
    // fit in what is left after other approved/planned leave, in every
    // year the request spans, for the request's own type.
    const balanceCheck = await checkBalanceForRange(request.staffId._id, request.startDate, request.endDate, {
      type: request.type || 'annual',
      halfDay: request.halfDay || null,
      excludeRequestId: request._id,
    });
    if (!balanceCheck.ok) {
      const { year, overlap, balance, typeBalance } = balanceCheck;
      const typeBalanceValue = typeBalance || balance;
      res.status(409).json({
        error:
          `Cannot approve: only ${typeBalanceValue.remaining} ${LEAVE_TYPE_LABELS[request.type || 'annual']} day${typeBalanceValue.remaining === 1 ? '' : 's'} ` +
          `remaining for ${request.staffId.name} in ${year} (${typeBalanceValue.allowed} allowed − ${typeBalanceValue.used} taken − ` +
          `${typeBalanceValue.planned} already requested) — this request needs ${overlap} day${overlap === 1 ? '' : 's'} in ${year}`,
        code: 'insufficient-balance',
        balance,
      });
      return;
    }

    request.status = 'approved';
    request.decidedBy = req.user.userId;
    request.decidedByName = req.user.name;
    request.decisionNote = cleanText(req.body?.note);
    request.decidedAt = new Date();
    await request.save();

    await logActivity({
      req,
      branchId: request.staffId.branchId,
      type: 'leave.approved',
      summary: `${req.user.name} approved ${describeRequest(request)} for ${request.staffId.name}`,
      entityType: 'leave-request',
      entityId: request._id,
      metadata: { staffId: String(request.staffId._id), staffName: request.staffId.name, days: request.days, type: request.type, halfDay: request.halfDay },
    });

    await notifyOne({
      recipientId: request.staffId._id,
      branchId: request.branchId,
      type: 'leave.approved',
      title: 'Your leave request was approved',
      body:
        `Your ${describeRequest(request)} was approved by ${req.user.name}` +
        (request.decisionNote ? ` — ${request.decisionNote}` : ''),
      link: leaveLink(request._id),
      entityType: 'leave-request',
      entityId: String(request._id),
    });

    const populated = await LeaveRequest.findById(request._id)
      .populate('staffId', 'name')
      .populate('branchId', 'name')
      .populate('decidedBy', 'name');
    res.json({ request: presentRequest(populated) });
  } catch (error) {
    respondWithError(res, error, { context: 'Approve leave error', message: 'Failed to approve leave' });
  }
}

/**
 * POST /api/leave/requests/:id/reject — reject a pending request. A note
 * is required: the staff member deserves to know why. Branch-scoped
 * like approve (see decisionScopeError). The requesting staff member is
 * notified in-app, with the note. `leave:manage` only (route-enforced).
 */
export async function rejectLeaveRequest(req, res) {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).json({ error: 'Invalid leave request id' });
      return;
    }
    const note = cleanText(req.body?.note);
    if (!note) {
      res.status(400).json({ error: 'A note is required to reject leave — the staff member needs to know why' });
      return;
    }
    const request = await LeaveRequest.findById(id)
      .populate('staffId', 'name branchId')
      .populate('branchId', 'name');
    if (!request) {
      res.status(404).json({ error: 'Leave request not found' });
      return;
    }
    const scopeError = await decisionScopeError(req, request);
    if (scopeError) {
      res.status(403).json({ error: scopeError });
      return;
    }
    if (request.status !== 'pending') {
      res.status(409).json({ error: `This leave request is already ${request.status}` });
      return;
    }
    request.status = 'rejected';
    request.decidedBy = req.user.userId;
    request.decidedByName = req.user.name;
    request.decisionNote = note;
    request.decidedAt = new Date();
    await request.save();

    await logActivity({
      req,
      branchId: request.staffId.branchId,
      type: 'leave.rejected',
      summary: `${req.user.name} rejected ${describeRequest(request)} for ${request.staffId.name}: ${note}`,
      entityType: 'leave-request',
      entityId: request._id,
      metadata: { staffId: String(request.staffId._id), staffName: request.staffId.name, days: request.days, type: request.type, halfDay: request.halfDay, note },
    });

    await notifyOne({
      recipientId: request.staffId._id,
      branchId: request.branchId,
      type: 'leave.rejected',
      title: 'Your leave request was rejected',
      body: `Your ${describeRequest(request)} was rejected by ${req.user.name} — ${note}`,
      link: leaveLink(request._id),
      entityType: 'leave-request',
      entityId: String(request._id),
    });

    const populated = await LeaveRequest.findById(request._id)
      .populate('staffId', 'name')
      .populate('branchId', 'name')
      .populate('decidedBy', 'name');
    res.json({ request: presentRequest(populated) });
  } catch (error) {
    respondWithError(res, error, { context: 'Reject leave error', message: 'Failed to reject leave' });
  }
}

/**
 * POST /api/leave/requests/:id/withdraw — withdraw a leave request.
 * Who may: the requesting staff member (own request only), or an
 * in-scope admin (`leave:manage`, own branch — or super admin, any
 * branch). What may be withdrawn: a pending request, or an approved
 * request that has not started yet (startDate in the future). An
 * approved request that has already started cannot be withdrawn — an
 * admin cancels it instead (see cancelLeaveRequest). Withdrawing a
 * rejected / withdrawn / cancelled request is a 409. Withdrawing frees
 * the dates, so the balance is restored automatically — only
 * approved/pending requests count. A staff-initiated withdrawal
 * notifies the branch's leave managers (including the admin who
 * approved it); an admin-initiated withdrawal notifies the staff
 * member. No route-level permission: the controller enforces
 * own-or-admin-in-scope, so a branch login (neither) is refused.
 */
export async function withdrawLeaveRequest(req, res) {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).json({ error: 'Invalid leave request id' });
      return;
    }
    const request = await LeaveRequest.findById(id)
      .populate('staffId', 'name branchId')
      .populate('branchId', 'name');
    if (!request) {
      res.status(404).json({ error: 'Leave request not found' });
      return;
    }
    const isOwn = String(request.staffId?._id || request.staffId) === String(req.user?.userId);
    const isAdmin = canManageLeave(req);
    if (!isOwn && !isAdmin) {
      res.status(403).json({ error: 'You can only withdraw your own leave requests' });
      return;
    }
    if (isAdmin && !isOwn) {
      const scopeError = await decisionScopeError(req, request);
      if (scopeError) {
        res.status(403).json({ error: scopeError });
        return;
      }
    }
    if (['rejected', 'withdrawn', 'cancelled'].includes(request.status)) {
      res.status(409).json({ error: `This leave request is already ${request.status} — it cannot be withdrawn` });
      return;
    }
    if (request.status === 'approved') {
      const today = startOfDay(new Date());
      if (startOfDay(request.startDate) <= today) {
        res.status(409).json({
          error:
            'This leave has already started — it cannot be withdrawn. ' +
            'An admin can cancel it instead',
          code: 'leave-started',
        });
        return;
      }
    }

    const note = cleanText(req.body?.note);
    request.status = 'withdrawn';
    request.decidedBy = req.user.userId;
    request.decidedByName = req.user.name;
    request.decisionNote = note;
    request.decidedAt = new Date();
    await request.save();

    await logActivity({
      req,
      branchId: request.staffId.branchId,
      type: 'leave.withdrawn',
      summary: isOwn
        ? `${request.staffId.name} withdrew ${describeRequest(request)}`
        : `${req.user.name} withdrew ${describeRequest(request)} for ${request.staffId.name}`,
      entityType: 'leave-request',
      entityId: request._id,
      metadata: { staffId: String(request.staffId._id), staffName: request.staffId.name, days: request.days, type: request.type, halfDay: request.halfDay, note },
    });

    if (isOwn) {
      await notifyAdminsOfBranch(
        request.branchId || request.staffId.branchId,
        {
          type: 'leave.withdrawn',
          title: `${request.staffId.name} withdrew a leave request`,
          body: `${request.staffId.name} withdrew ${describeRequest(request)}${note ? ` — ${note}` : ''}`,
          link: leaveLink(request._id),
          entityType: 'leave-request',
          entityId: String(request._id),
        },
        { excludeStaffId: request.staffId._id }
      );
    } else {
      await notifyOne({
        recipientId: request.staffId._id,
        branchId: request.branchId,
        type: 'leave.withdrawn',
        title: 'Your leave request was withdrawn',
        body:
          `Your ${describeRequest(request)} was withdrawn by ${req.user.name}` +
          (note ? ` — ${note}` : ''),
        link: leaveLink(request._id),
        entityType: 'leave-request',
        entityId: String(request._id),
      });
      // An admin withdrawing someone else's request also tells the
      // branch's other admins — the requester is not the only one
      // who needs to know the dates are free again.
      await notifyAdminsOfBranch(
        request.branchId || request.staffId.branchId,
        {
          type: 'leave.withdrawn',
          title: `${request.staffId.name}'s leave request was withdrawn`,
          body:
            `${req.user.name} withdrew ${request.staffId.name}'s ${describeRequest(request)}` +
            (note ? ` — ${note}` : ''),
          link: leaveLink(request._id),
          entityType: 'leave-request',
          entityId: String(request._id),
        },
        { excludeStaffId: req.user.userId }
      );
    }

    const populated = await LeaveRequest.findById(request._id)
      .populate('staffId', 'name')
      .populate('branchId', 'name')
      .populate('decidedBy', 'name');
    res.json({ request: presentRequest(populated) });
  } catch (error) {
    respondWithError(res, error, { context: 'Withdraw leave error', message: 'Failed to withdraw leave' });
  }
}

/**
 * POST /api/leave/requests/:id/cancel — an admin cancels an approved
 * leave request. Allowed any time before the request's end date — so
 * it covers approved leave that has already started, which withdraw
 * refuses. The whole request is cancelled (partial-day cancel is out
 * of scope) and all its dates are freed, so the balance is restored
 * for the whole request. A pending request is withdrawn instead, and
 * a rejected / withdrawn / cancelled request cannot be cancelled.
 * Branch-scoped like approve/reject. The staff member is notified
 * in-app. `leave:manage` only (route-enforced).
 */
export async function cancelLeaveRequest(req, res) {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).json({ error: 'Invalid leave request id' });
      return;
    }
    const request = await LeaveRequest.findById(id)
      .populate('staffId', 'name branchId')
      .populate('branchId', 'name');
    if (!request) {
      res.status(404).json({ error: 'Leave request not found' });
      return;
    }
    const scopeError = await decisionScopeError(req, request);
    if (scopeError) {
      res.status(403).json({ error: scopeError });
      return;
    }
    if (request.status === 'pending') {
      res.status(409).json({
        error: 'This request is still pending — withdraw it instead of cancelling it',
        code: 'not-approved',
      });
      return;
    }
    if (request.status !== 'approved') {
      res.status(409).json({ error: `This leave request is already ${request.status} — it cannot be cancelled` });
      return;
    }
    const today = startOfDay(new Date());
    if (startOfDay(request.endDate) < today) {
      res.status(409).json({
        error: 'This leave has already ended — it cannot be cancelled',
        code: 'leave-ended',
      });
      return;
    }

    const note = cleanText(req.body?.note);
    request.status = 'cancelled';
    request.decidedBy = req.user.userId;
    request.decidedByName = req.user.name;
    request.decisionNote = note;
    request.decidedAt = new Date();
    await request.save();

    await logActivity({
      req,
      branchId: request.staffId.branchId,
      type: 'leave.cancelled',
      summary: `${req.user.name} cancelled ${describeRequest(request)} for ${request.staffId.name} — the whole request is cancelled and the balance restored`,
      entityType: 'leave-request',
      entityId: request._id,
      metadata: { staffId: String(request.staffId._id), staffName: request.staffId.name, days: request.days, type: request.type, halfDay: request.halfDay, note },
    });

    await notifyOne({
      recipientId: request.staffId._id,
      branchId: request.branchId,
      type: 'leave.cancelled',
      title: 'Your approved leave was cancelled',
      body:
        `Your approved ${describeRequest(request)} was cancelled by ${req.user.name} — ` +
        `the whole request is cancelled and the days are back in your balance` +
        (note ? ` — ${note}` : ''),
      link: leaveLink(request._id),
      entityType: 'leave-request',
      entityId: String(request._id),
    });

    // The branch's other admins need to know too — the dates are free
    // again and the balance is restored.
    await notifyAdminsOfBranch(
      request.branchId || request.staffId.branchId,
      {
        type: 'leave.cancelled',
        title: `${request.staffId.name}'s approved leave was cancelled`,
        body:
          `${req.user.name} cancelled ${request.staffId.name}'s approved ${describeRequest(request)} — ` +
          `the whole request is cancelled and the days are back in their balance` +
          (note ? ` — ${note}` : ''),
        link: leaveLink(request._id),
        entityType: 'leave-request',
        entityId: String(request._id),
      },
      { excludeStaffId: req.user.userId }
    );

    const populated = await LeaveRequest.findById(request._id)
      .populate('staffId', 'name')
      .populate('branchId', 'name')
      .populate('decidedBy', 'name');
    res.json({ request: presentRequest(populated) });
  } catch (error) {
    respondWithError(res, error, { context: 'Cancel leave error', message: 'Failed to cancel leave' });
  }
}

/* ------------------------------------------------------------------ */
/* Calendar                                                            */
/* ------------------------------------------------------------------ */

/**
 * GET /api/leave/calendar — who is off / on leave, per day, for a date
 * window (default: today → +30 days, max 93 days). Each entry is one
 * staff member on one date: approved leave, a weekly off day, or an
 * ad-hoc off day. Branch logins see only their branch (read-only);
 * staff see only themselves; `leave:manage` sees all or a branch.
 */
export async function getLeaveCalendar(req, res) {
  try {
    const fromParsed = req.query.from ? parseDay(req.query.from) : { date: startOfDay(new Date()) };
    if (fromParsed.error) {
      res.status(400).json({ error: `from ${fromParsed.error}` });
      return;
    }
    const toParsed = req.query.to ? parseDay(req.query.to) : { date: addDays(fromParsed.date, 30) };
    if (toParsed.error) {
      res.status(400).json({ error: `to ${toParsed.error}` });
      return;
    }
    const { from, to } = { from: fromParsed.date, to: toParsed.date };
    if (to < from) {
      res.status(400).json({ error: 'to must be on or after from' });
      return;
    }
    if (daysInRange(from, to) > MAX_CALENDAR_DAYS) {
      res.status(400).json({ error: `Calendar window is at most ${MAX_CALENDAR_DAYS} days` });
      return;
    }

    const { staffId, branchId } = req.query;
    if (staffId && !mongoose.isValidObjectId(staffId)) {
      res.status(400).json({ error: 'staffId must be a valid staff id' });
      return;
    }
    if (branchId && !mongoose.isValidObjectId(branchId)) {
      res.status(400).json({ error: 'branchId must be a valid branch id' });
      return;
    }

    // Staff in scope: active people, never branch logins.
    const staffFilter = { status: 'active', role: { $ne: BRANCH_ROLE_KEY } };
    if (isBranchLogin(req)) {
      staffFilter.branchId = await ownBranchId(req);
    } else if (!canManageLeave(req)) {
      staffFilter._id = req.user?.userId;
    } else if (branchId) {
      staffFilter.branchId = branchId;
    }
    if (staffId) {
      if (!canManageLeave(req) && !isBranchLogin(req) && String(staffId) !== String(req.user?.userId)) {
        res.status(403).json({ error: 'You can only view your own leave calendar' });
        return;
      }
      staffFilter._id = staffId;
    }
    const staff = await Staff.find(staffFilter)
      .select('name role branchId')
      .populate('branchId', 'name')
      .sort({ name: 1 })
      .lean();
    if (staff.length === 0) {
      res.json({ from: dayKey(from), to: dayKey(to), entries: [] });
      return;
    }

    const staffIds = staff.map((member) => member._id);
    const [settings, leaves, offDays, exceptionKeys] = await Promise.all([
      LeaveSetting.find({ staffId: { $in: staffIds } }).select('staffId offDays').lean(),
      LeaveRequest.find({
        staffId: { $in: staffIds },
        status: 'approved',
        startDate: { $lte: to },
        endDate: { $gte: from },
      })
        .select('staffId startDate endDate reason type halfDay')
        .lean(),
      OffDay.find({ staffId: { $in: staffIds }, date: { $gte: from, $lte: to } })
        .select('staffId date reason')
        .lean(),
      // A cancelled pattern day shows as working, not off.
      getPatternExceptionKeys(staffIds, from, to),
    ]);
    const storeDefault = await LeaveSetting.findOne({ staffId: null }).select('offDays').lean();
    const offWeekdays = new Map(settings.map((s) => [String(s.staffId), s.offDays || []]));
    const defaultOffDays = storeDefault?.offDays || [];
    const byStaff = new Map(staff.map((m) => [String(m._id), m]));

    const entries = [];
    const leaveByStaff = new Map();
    for (const leave of leaves) {
      const key = String(leave.staffId);
      if (!leaveByStaff.has(key)) leaveByStaff.set(key, []);
      leaveByStaff.get(key).push(leave);
    }
    const offDayByStaffDate = new Map();
    for (const row of offDays) {
      offDayByStaffDate.set(`${row.staffId}:${dayKey(row.date)}`, row);
    }

    for (let cursor = startOfDay(from); cursor <= to; cursor = addDays(cursor, 1)) {
      const key = dayKey(cursor);
      for (const member of staff) {
        const id = String(member._id);
        const coveringLeave = (leaveByStaff.get(id) || []).find(
          (leave) => startOfDay(leave.startDate) <= cursor && startOfDay(leave.endDate) >= cursor
        );
        if (coveringLeave) {
          entries.push({
            staffId: id,
            staffName: member.name,
            branchId: member.branchId ? String(member.branchId._id || member.branchId) : null,
            branchName: member.branchId?.name,
            date: key,
            kind: 'on-leave',
            reason: coveringLeave.reason || 'Approved leave',
            requestId: String(coveringLeave._id),
            endDate: dayKey(coveringLeave.endDate),
            type: coveringLeave.type || 'annual',
            halfDay: coveringLeave.halfDay || null,
          });
          continue;
        }
        const weekdays = offWeekdays.get(id) ?? defaultOffDays;
        if (weekdays.includes(cursor.getDay()) && !exceptionKeys.has(`${id}:${key}`)) {
          entries.push({
            staffId: id,
            staffName: member.name,
            branchId: member.branchId ? String(member.branchId._id || member.branchId) : null,
            branchName: member.branchId?.name,
            date: key,
            kind: 'off',
            source: 'pattern',
            reason: `Weekly off day (${WEEKDAY_NAMES[cursor.getDay()]})`,
          });
          continue;
        }
        const adHoc = offDayByStaffDate.get(`${id}:${key}`);
        if (adHoc) {
          entries.push({
            staffId: id,
            staffName: member.name,
            branchId: member.branchId ? String(member.branchId._id || member.branchId) : null,
            branchName: member.branchId?.name,
            date: key,
            kind: 'off',
            source: 'adhoc',
            reason: adHoc.reason || 'Off day',
            offDayId: String(adHoc._id),
          });
        }
      }
    }

    res.json({ from: dayKey(from), to: dayKey(to), entries });
  } catch (error) {
    respondWithError(res, error, { context: 'Get leave calendar error', message: 'Failed to load leave calendar' });
  }
}

/**
 * WIRING NOTE (for the integrator — do not move this into role.service.js
 * from here; the file is owned by the parallel accounting work):
 *
 * 1. backend/src/server.js — mount these routes (leave.routes.js already
 *    exists; only the two lines are missing):
 *      import leaveRoutes from './routes/leave.routes.js';
 *      app.use('/api/leave', leaveRoutes);
 *    Put the import with the other route imports and the mount next to
 *    `app.use('/api/attendance', attendanceRoutes);`.
 *
 * 2. backend/src/services/role.service.js — DEFAULT_ROLES still needs the
 *    new permissions on the non-system roles (system roles already get
 *    them: they are granted ALL_PERMISSIONS, which now includes both):
 *      - 'administrator', 'mid-admin', 'manager': add 'leave:manage'
 *      - 'administrator', 'mid-admin', 'manager', 'cashier': add 'leave:apply'
 *    (and any custom role that should manage or apply for leave).
 *    Existing installs only pick these up for newly created roles — a
 *    store that already has these roles must add the permissions on the
 *    Roles screen, where they now appear under "Leave & Off Days".
 *
 * 3. Sidebar — add a "Leave & Off Days" entry under Staff/Attendance
 *    pointing at the Attendance screen's Leave panel (or its own route),
 *    visible to holders of `leave:apply` / `leave:manage` (branch logins
 *    see the read-only calendar).
 */
