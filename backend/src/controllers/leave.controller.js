import mongoose from 'mongoose';
import { Staff } from '../models/staff.model.js';
import { Branch } from '../models/branch.model.js';
import { LeaveSetting } from '../models/leaveSetting.model.js';
import { LeaveRequest } from '../models/leaveRequest.model.js';
import { OffDay } from '../models/offDay.model.js';
import { Attendance } from '../models/attendance.model.js';
import { getHeadOfficeId } from '../services/stock.service.js';
import { logActivity } from '../services/activity.service.js';
import {
  DEFAULT_ANNUAL_LEAVE_DAYS,
  WEEKDAY_NAMES,
  addDays,
  checkBalanceForRange,
  dayKey,
  daysInRange,
  findOverlappingRequest,
  getLeaveBalance,
  getDayStatus,
  parseDay,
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
 * - Approve / reject leave: `leave:manage`.
 * - Apply for own leave, mark own off day: `leave:apply` (all staff).
 *   The controller additionally enforces "own record only" — naming
 *   another staff member's id is never honoured for a non-manager.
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
  return {
    id: setting._id ? String(setting._id) : undefined,
    staffId: staffIdValue ? String(staffIdValue) : null,
    staffName: staffName ?? (staffRef && typeof staffRef === 'object' ? staffRef.name : undefined) ?? (setting.staffId ? undefined : 'Store default'),
    annualDaysAllowed: setting.annualDaysAllowed,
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
 * per-staff override (staffId). At least one of annualDaysAllowed /
 * offDays must be supplied; omitted fields keep their current value.
 * Records who set it and when. `leave:manage` only (route-enforced).
 */
export async function setLeaveSetting(req, res) {
  try {
    const { staffId, annualDaysAllowed, offDays } = req.body || {};
    if (annualDaysAllowed === undefined && offDays === undefined) {
      res.status(400).json({ error: 'Provide annualDaysAllowed or offDays to set' });
      return;
    }
    if (
      annualDaysAllowed !== undefined &&
      (!Number.isInteger(annualDaysAllowed) || annualDaysAllowed < 0 || annualDaysAllowed > 365)
    ) {
      res.status(400).json({ error: 'annualDaysAllowed must be a whole number of days between 0 and 365' });
      return;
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
    const setting = await LeaveSetting.findOneAndUpdate(
      { staffId: staffId ? target._id : null },
      {
        $set: {
          ...(annualDaysAllowed !== undefined ? { annualDaysAllowed } : {}),
          ...(uniqueOffDays !== undefined ? { offDays: uniqueOffDays } : {}),
          setBy: req.user.userId,
          setByName: req.user.name,
          setAt: new Date(),
        },
        $setOnInsert: {
          staffId: staffId ? target._id : null,
          ...(annualDaysAllowed === undefined ? { annualDaysAllowed: DEFAULT_ANNUAL_LEAVE_DAYS } : {}),
          ...(uniqueOffDays === undefined ? { offDays: [] } : {}),
        },
      },
      { upsert: true, new: true }
    ).populate('staffId', 'name role');

    await logActivity({
      req,
      branchId: target?.branchId,
      type: 'leave.settings_updated',
      summary: target
        ? `${req.user.name} set leave rules for ${target.name}: ${setting.annualDaysAllowed} days/year` +
          (setting.offDays.length ? `, off ${setting.offDays.map((d) => WEEKDAY_NAMES[d]).join(', ')}` : ', no weekly off days')
        : `${req.user.name} set the store leave default: ${setting.annualDaysAllowed} days/year` +
          (setting.offDays.length ? `, off ${setting.offDays.map((d) => WEEKDAY_NAMES[d]).join(', ')}` : ', no weekly off days'),
      entityType: 'leave-setting',
      entityId: setting._id,
      metadata: {
        staffId: target ? String(target._id) : null,
        staffName: target?.name,
        annualDaysAllowed: setting.annualDaysAllowed,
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
 * DELETE /api/leave/off-days/:date — cancel an ad-hoc off day (own, or
 * any for `leave:manage`). Weekly-pattern days have no record to cancel:
 * the pattern itself is the rule, changed in Settings.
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

    const offDay = await OffDay.findOne({ staffId: target._id, date: parsed.date });
    if (!offDay) {
      const status = await getDayStatus(target._id, parsed.date);
      res.status(404).json({
        error:
          status?.kind === 'off'
            ? `${target.name} is off on ${parsed.key} by weekly pattern — change the pattern in Settings instead`
            : status?.kind === 'on-leave'
              ? `${target.name} is on approved leave on ${parsed.key} — cancel the leave request instead`
              : `${target.name} has no off day marked on ${parsed.key}`,
      });
      return;
    }
    await offDay.deleteOne();
    await logActivity({
      req,
      branchId: target.branchId,
      type: 'leave.off_day_cancelled',
      summary: `${req.user.name} cancelled ${target.name}'s off day on ${parsed.key}`,
      entityType: 'off-day',
      entityId: offDay._id,
      metadata: { staffId: String(target._id), staffName: target.name, date: parsed.key },
    });
    res.json({ cancelled: true, date: parsed.key });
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
 * Rejects: a start date in the past, days beyond the remaining balance,
 * overlap with another pending/approved request, and a start of today
 * when already clocked in.
 */
export async function applyForLeave(req, res) {
  try {
    const { startDate, days, reason } = req.body || {};
    if (isBranchLogin(req)) {
      res.status(403).json({ error: 'Branch logins cannot apply for leave' });
      return;
    }
    const parsed = parseDay(startDate);
    if (parsed.error) {
      res.status(400).json({ error: `startDate ${parsed.error}` });
      return;
    }
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      res.status(400).json({ error: 'days must be a whole number between 1 and 365' });
      return;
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
    const end = addDays(start, days - 1);

    // Already clocked in today and asking for leave from today: the day
    // is already being worked, so it cannot also be leave.
    if (start.getTime() === today.getTime()) {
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

    const overlap = await findOverlappingRequest(staff._id, start, end);
    if (overlap) {
      res.status(409).json({
        error:
          `This overlaps your ${overlap.status} leave ${dayKey(overlap.startDate)} to ` +
          `${dayKey(overlap.endDate)} — change the dates or cancel that request first`,
        code: 'overlapping-leave',
      });
      return;
    }

    const balanceCheck = await checkBalanceForRange(staff._id, start, end);
    if (!balanceCheck.ok) {
      const { year, overlap, balance } = balanceCheck;
      res.status(400).json({
        error:
          `Only ${balance.remaining} leave day${balance.remaining === 1 ? '' : 's'} remaining in ${year} ` +
          `(${balance.allowed} allowed − ${balance.used} taken − ${balance.planned} already requested) — ` +
          `this request needs ${overlap} day${overlap === 1 ? '' : 's'} in ${year}`,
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
      days,
      reason: cleanReason,
      status: 'pending',
    });

    await logActivity({
      req,
      branchId: staff.branchId,
      type: 'leave.applied',
      summary: `${staff.name} applied for ${days} day${days === 1 ? '' : 's'} of leave, ${dayKey(start)} to ${dayKey(end)}: ${cleanReason}`,
      entityType: 'leave-request',
      entityId: request._id,
      metadata: { staffId: String(staff._id), staffName: staff.name, startDate: dayKey(start), endDate: dayKey(end), days },
    });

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
    if (status && !['pending', 'approved', 'rejected'].includes(status)) {
      res.status(400).json({ error: 'status must be one of pending, approved, rejected' });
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
 * reason, not silently overdraw). `leave:manage` only (route-enforced).
 */
export async function approveLeaveRequest(req, res) {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).json({ error: 'Invalid leave request id' });
      return;
    }
    const request = await LeaveRequest.findById(id).populate('staffId', 'name branchId');
    if (!request) {
      res.status(404).json({ error: 'Leave request not found' });
      return;
    }
    if (request.status !== 'pending') {
      res.status(409).json({ error: `This leave request is already ${request.status}` });
      return;
    }
    // Balance without this request's own planned days: approving must
    // fit in what is left after other approved/planned leave, in every
    // year the request spans.
    const balanceCheck = await checkBalanceForRange(request.staffId._id, request.startDate, request.endDate, {
      excludeRequestId: request._id,
    });
    if (!balanceCheck.ok) {
      const { year, overlap, balance } = balanceCheck;
      res.status(409).json({
        error:
          `Cannot approve: only ${balance.remaining} leave day${balance.remaining === 1 ? '' : 's'} ` +
          `remaining for ${request.staffId.name} in ${year} (${balance.allowed} allowed − ${balance.used} taken − ` +
          `${balance.planned} already requested) — this request needs ${overlap} day${overlap === 1 ? '' : 's'} in ${year}`,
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
      summary: `${req.user.name} approved ${request.days} day${request.days === 1 ? '' : 's'} of leave for ${request.staffId.name}, ${dayKey(request.startDate)} to ${dayKey(request.endDate)}`,
      entityType: 'leave-request',
      entityId: request._id,
      metadata: { staffId: String(request.staffId._id), staffName: request.staffId.name, days: request.days },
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
 * is required: the staff member deserves to know why.
 * `leave:manage` only (route-enforced).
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
    const request = await LeaveRequest.findById(id).populate('staffId', 'name branchId');
    if (!request) {
      res.status(404).json({ error: 'Leave request not found' });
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
      summary: `${req.user.name} rejected ${request.days} day${request.days === 1 ? '' : 's'} of leave for ${request.staffId.name}, ${dayKey(request.startDate)} to ${dayKey(request.endDate)}: ${note}`,
      entityType: 'leave-request',
      entityId: request._id,
      metadata: { staffId: String(request.staffId._id), staffName: request.staffId.name, days: request.days, note },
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
    const [settings, leaves, offDays] = await Promise.all([
      LeaveSetting.find({ staffId: { $in: staffIds } }).select('staffId offDays').lean(),
      LeaveRequest.find({
        staffId: { $in: staffIds },
        status: 'approved',
        startDate: { $lte: to },
        endDate: { $gte: from },
      })
        .select('staffId startDate endDate reason')
        .lean(),
      OffDay.find({ staffId: { $in: staffIds }, date: { $gte: from, $lte: to } })
        .select('staffId date reason')
        .lean(),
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
          });
          continue;
        }
        const weekdays = offWeekdays.get(id) ?? defaultOffDays;
        if (weekdays.includes(cursor.getDay())) {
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
