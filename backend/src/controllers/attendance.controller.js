import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { Attendance } from '../models/attendance.model.js';
import { Staff } from '../models/staff.model.js';
import { Branch } from '../models/branch.model.js';
import { getHeadOfficeId } from '../services/stock.service.js';
import { logActivity } from '../services/activity.service.js';
import {
  MAX_CLOCK_IN_AGE_HOURS,
  isStaleOpenRecord,
  presentClockStatus,
  staleReasonFor,
  startOfLocalDay,
} from '../services/clockGate.service.js';
import { checkDayUnavailable, getDayStatus, getDayStatusesByStaff } from '../services/leave.service.js';
import { notifyBranchAdmins } from '../services/notification.service.js';

/** "08:02" from a Date, for notification text. */
const clockTime = (date) =>
  new Date(date).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

/** "9h 29m" from a duration in minutes, for clock-out notifications. */
const workedLabel = (minutes) => {
  const total = Math.max(0, Math.round(minutes || 0));
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
};
import { respondWithError } from '../utils/respondWithError.js';
import { parsePagination, paginationMeta } from '../utils/pagination.js';
import {
  pinLockStatus,
  recordPinFailure,
  recordPinSuccess,
  pinLockedMessage,
} from '../utils/pinLockout.js';

/**
 * Attendance: clock in/out per staff member per branch.
 *
 * Two ways in, mirroring how sales are attributed:
 * - Self-service: a signed-in staff member clocks themselves in/out. Their
 *   login is the credential, so no passcode is asked.
 * - Branch till: the branch login (or any till login holding `pos`) selects
 *   a staff member of that branch and that person enters their own POS
 *   passcode. The branch login itself never clocks in — it is a shared till
 *   account, not a person.
 *
 * Guards: no double clock-in, no clock-out without a clock-in, staff only
 * clock IN at their assigned branch (a super admin may override with a
 * reason, which is recorded), inactive staff and branch-role accounts
 * cannot clock. Clocking OUT closes the open record wherever the person
 * presents their passcode — that is how a stale or wrong-branch clock-in
 * gets cleared at the till they are actually standing at.
 *
 * The state machine every surface renders (see clockGate.service.js):
 * an open record means the only clock action is Clock Out (with the
 * clocked-in-since time shown); no open record means only Clock In. An
 * open record from a previous day or older than 16 hours is stale: it
 * still blocks a fresh clock-in (409) and does not authorise sales today
 * until it is clocked out or corrected by an admin.
 *
 * Reading is scoped: `attendance:manage` (manager/admin/super admin) sees
 * every branch; a branch login with `attendance:view` sees its own branch;
 * everyone else sees only their own records. Corrections need
 * `attendance:manage` plus a reason and are audited on the record and in
 * the activity log.
 */

const BRANCH_ROLE_KEY = 'branch';
const SUPER_ADMIN_ROLES = ['super-admin', 'admin'];
/**
 * Still open after this long (or since a previous day) = the clock-out was
 * almost certainly forgotten. Shared with the sale gate so "missing
 * clock-out" on the board and "stale, cannot sell" always mean the same.
 */
const MISSING_CLOCK_OUT_HOURS = MAX_CLOCK_IN_AGE_HOURS;

const isSuperAdmin = (req) => SUPER_ADMIN_ROLES.includes(req.user?.role);
const hasPermission = (req, permission) =>
  (req.user?.permissions || []).includes(permission);

function scopeFor(req) {
  if (hasPermission(req, 'attendance:manage') || isSuperAdmin(req)) {
    return { kind: 'all' };
  }
  if (req.user?.role === BRANCH_ROLE_KEY && hasPermission(req, 'attendance:view')) {
    return { kind: 'branch', branchId: req.user.branchId };
  }
  return { kind: 'own', staffId: req.user?.userId };
}

/** Applies the caller's read scope to a query filter, in place. Returns an error string or null. */
async function applyScope(req, filter, { branchId, staffId } = {}) {
  const scope = scopeFor(req);

  if (scope.kind === 'own') {
    // Asking for someone else's records is not an error to leak over: the
    // scope simply wins and they get their own.
    filter.staffId = scope.staffId;
    if (branchId) filter.branchId = branchId;
    return null;
  }

  if (scope.kind === 'branch') {
    const ownBranchId = scope.branchId || String(await getHeadOfficeId());
    if (branchId && String(branchId) !== String(ownBranchId)) {
      return 'A branch login can only view attendance for its own branch';
    }
    filter.branchId = ownBranchId;
    if (staffId) filter.staffId = staffId;
    return null;
  }

  if (branchId) filter.branchId = branchId;
  if (staffId) filter.staffId = staffId;
  return null;
}

export function effectiveStatus(record, now = new Date()) {
  if (record.clockOutAt) return 'present';
  // Previous day counts even when under 16 hours (clocked in 23:00, still
  // open at 01:00): that is yesterday's forgotten clock-out, and the sale
  // gate treats it as stale — the board must say the same.
  return isStaleOpenRecord(record, now) ? 'missing-clock-out' : 'still-clocked-in';
}

function presentRecord(record, now = new Date()) {
  const doc = record.toObject ? record.toObject({ virtuals: true }) : record;
  const staff = doc.staffId && typeof doc.staffId === 'object' ? doc.staffId : null;
  const branch = doc.branchId && typeof doc.branchId === 'object' ? doc.branchId : null;
  const editedBy = doc.editedBy && typeof doc.editedBy === 'object' ? doc.editedBy : null;
  const clockInAt = new Date(doc.clockInAt);
  const clockOutAt = doc.clockOutAt ? new Date(doc.clockOutAt) : null;
  const durationMinutes = clockOutAt
    ? (doc.durationMinutes ?? Math.round((clockOutAt - clockInAt) / 60_000))
    : Math.max(0, Math.round((now - clockInAt) / 60_000));

  return {
    id: String(doc._id),
    staffId: staff ? String(staff._id) : String(doc.staffId),
    staffName: staff?.name,
    staffRole: staff?.role,
    branchId: branch ? String(branch._id) : String(doc.branchId),
    branchName: branch?.name,
    clockInAt: clockInAt.toISOString(),
    clockOutAt: clockOutAt ? clockOutAt.toISOString() : null,
    durationMinutes,
    hoursWorked: Math.round((durationMinutes / 60) * 100) / 100,
    status: effectiveStatus(doc, now),
    isOpen: !clockOutAt,
    // Open but not counting for work/sales today (previous day, >16h, or a
    // future-dated manual entry): the UI shows only Clock Out for it and
    // says it must be closed/corrected before clocking in again.
    isStale: isStaleOpenRecord(doc, now),
    staleReason: staleReasonFor(doc, now),
    source: doc.source,
    clockOutSource: doc.clockOutSource,
    notes: doc.notes,
    editedBy: editedBy ? String(editedBy._id) : (doc.editedBy ? String(doc.editedBy) : undefined),
    editedByName: doc.editedByName || editedBy?.name,
    editReason: doc.editReason,
    corrections: doc.corrections || [],
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

const populateRecord = (query) =>
  query
    .populate('staffId', 'name role')
    .populate('branchId', 'name type')
    .populate('editedBy', 'name');

async function presentById(id) {
  return presentRecord(await populateRecord(Attendance.findById(id)));
}

/** Local-midnight bounds for a YYYY-MM-DD date (default: today, server time). */
function dayBounds(dateParam) {
  let start;
  if (dateParam) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) return { error: 'date must be YYYY-MM-DD' };
    const [year, month, day] = dateParam.split('-').map(Number);
    start = new Date(year, month - 1, day);
    if (start.getFullYear() !== year || start.getMonth() !== month - 1 || start.getDate() !== day) {
      return { error: 'date must be a real calendar date' };
    }
  } else {
    start = new Date();
    start.setHours(0, 0, 0, 0);
  }
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
}

function parseDateInput(value, field) {
  if (value === undefined) return { value: undefined };
  if (value === null || value === '') return { value: null };
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { error: `${field} must be a valid date/time` };
  return { value: date };
}

/**
 * Resolves who is clocking and proves it: self (own login, no staffId sent)
 * or till (a named staff member + their passcode). Naming a staffId is
 * always till mode — even when it names the signed-in user — because the
 * till surfaces ask for that person's passcode, and accepting any digits
 * (or none) for yourself there would make the passcode field a lie. To
 * clock yourself without a passcode, omit staffId (the self-service card).
 * Branch checks are separate because clock-out must be allowed to close
 * the branch the record was opened at.
 * Returns { target, source } or { status, error }.
 */
async function resolveClockingStaff(req, { staffId, pin }) {
  const selfMode = !staffId;

  if (selfMode && req.user?.role === BRANCH_ROLE_KEY) {
    return {
      status: 403,
      error: 'A branch login cannot clock in — select a staff member of this branch and enter their passcode',
    };
  }

  const targetId = selfMode ? req.user?.userId : staffId;
  if (!mongoose.isValidObjectId(targetId)) {
    return { status: 400, error: 'staffId must be a valid staff id' };
  }

  const target = await Staff.findById(targetId);
  if (!target) return { status: 404, error: 'Staff not found' };

  if (target.role === BRANCH_ROLE_KEY) {
    return { status: 403, error: 'Branch logins cannot clock in or out — only staff members can' };
  }
  if (target.status !== 'active') {
    return { status: 403, error: 'Inactive staff cannot clock in or out' };
  }

  if (!selfMode) {
    const isCaller = String(target._id) === String(req.user?.userId);
    const canUseTill =
      isCaller ||
      req.user?.role === BRANCH_ROLE_KEY ||
      hasPermission(req, 'pos') ||
      hasPermission(req, 'attendance:view') ||
      hasPermission(req, 'attendance:manage');
    if (!canUseTill) {
      return { status: 403, error: 'You cannot clock another staff member in or out' };
    }
    if (!pin) {
      return { status: 400, error: 'Enter the staff member\'s passcode to clock them in or out at the till' };
    }
    if (!target.pinHash) {
      return {
        status: 400,
        error: isCaller
          ? 'You have no passcode set — use the My clock card to clock yourself, or set a passcode in Settings → Security'
          : 'This staff member has no passcode set — an admin can set one from Staff management',
      };
    }
    // Same passcode-guessing lockout as POS verify-pin (utils/pinLockout.js):
    // shared counter, so clock in/out cannot be used to guess a passcode
    // that is locked at the till, or vice versa.
    const lock = pinLockStatus(target._id);
    if (lock.locked) {
      return { status: 429, error: pinLockedMessage(lock.retryAfterSeconds) };
    }
    if (!(await bcrypt.compare(String(pin), target.pinHash))) {
      const afterFailure = recordPinFailure(target._id);
      if (afterFailure.locked) {
        return { status: 429, error: pinLockedMessage(afterFailure.retryAfterSeconds) };
      }
      return { status: 401, error: 'Invalid passcode' };
    }
    recordPinSuccess(target._id);
  }

  return { target, source: selfMode ? 'self' : 'till' };
}

async function assignedBranchId(target) {
  return target.branchId ? String(target.branchId) : String(await getHeadOfficeId());
}

/**
 * The branch a clock-in lands at, with the wrong-branch guard. A super
 * admin may override to another branch, but only with a reason (recorded
 * in the activity log); everyone else clocks at their assigned branch.
 */
async function resolveClockBranch(req, target, { branchId, overrideReason }) {
  const assigned = await assignedBranchId(target);
  const callerBranchId = req.user?.branchId ? String(req.user.branchId) : null;
  const requested = branchId
    ? String(branchId)
    : req.user?.role === BRANCH_ROLE_KEY && callerBranchId
      ? callerBranchId
      : assigned;

  if (!mongoose.isValidObjectId(requested)) {
    return { status: 400, error: 'branchId must be a valid branch id' };
  }
  const branch = await Branch.findById(requested).select('_id name status').lean();
  if (!branch) return { status: 404, error: 'Branch not found' };
  if (branch.status === 'inactive') {
    return { status: 403, error: 'Cannot clock in or out at an inactive branch' };
  }

  if (req.user?.role === BRANCH_ROLE_KEY && callerBranchId && requested !== callerBranchId) {
    return { status: 403, error: 'A branch login can only clock staff in or out at its own branch' };
  }

  if (requested !== assigned) {
    if (!isSuperAdmin(req)) {
      return {
        status: 403,
        error: 'Staff can only clock in or out at their assigned branch',
      };
    }
    if (!overrideReason || !String(overrideReason).trim()) {
      return {
        status: 400,
        error: 'Clocking at a branch other than the assigned branch needs an override reason',
      };
    }
  }

  return { branchId: requested, branchName: branch.name, assignedBranchId: assigned };
}

function cleanNotes(notes) {
  if (notes === undefined || notes === null || notes === '') return undefined;
  return String(notes).trim().slice(0, 500) || undefined;
}

/**
 * The double clock-in 409, worded by WHY the existing open record blocks a
 * fresh one: a valid clock-in here, a clock-in at another branch, or a
 * stale/future record that must be closed or corrected first. Carries the
 * record and the shared clock status so clients can flip straight to
 * "only Clock Out" without a refetch.
 */
async function respondAlreadyClockedIn(res, target, branchId) {
  const open = await populateRecord(
    Attendance.findOne({ staffId: target._id, clockOutAt: null }).sort({ clockInAt: -1 })
  );
  if (!open) {
    res.status(409).json({ error: `${target.name} is already clocked in — clock out first` });
    return;
  }
  const presented = presentRecord(open);
  const clock = presentClockStatus(open, { branchId });
  const since = new Date(presented.clockInAt).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const at = presented.branchName ? ` at ${presented.branchName}` : '';
  const error =
    clock.status === 'stale-clock-in'
      ? `${target.name} has a stale clock-in${at} since ${since} — clock out or ask an admin to correct that record first, then clock in again`
      : clock.status === 'future-clock-in'
        ? `${target.name}'s clock-in${at} is dated in the future (${since}) — clock out or ask an admin to correct that record first, then clock in again`
        : clock.status === 'clocked-in-elsewhere'
          ? `${target.name} is already clocked in${at} since ${since} — clock out there first, then clock in here`
          : `${target.name} is already clocked in${at} since ${since} — clock out first`;
  res.status(409).json({ error, code: 'already-clocked-in', record: presented, clock });
}

export async function clockIn(req, res) {
  try {
    const { staffId, pin, branchId, notes, overrideReason } = req.body || {};

    const resolved = await resolveClockingStaff(req, { staffId, pin });
    if (resolved.error) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }
    const { target, source } = resolved;

    const branch = await resolveClockBranch(req, target, { branchId, overrideReason });
    if (branch.error) {
      res.status(branch.status).json({ error: branch.error });
      return;
    }

    // Leave / off day: approved leave and off days block clocking in
    // (and, via the sale gate, selling) on those dates. Checked before
    // the open-record check so the answer names the real reason. `now`
    // is passed as both the date and the current time so a half-day
    // leave blocks only its half.
    const now = new Date();
    const unavailable = await checkDayUnavailable(target._id, now, target.name, now);
    if (unavailable.unavailable) {
      res.status(403).json({ error: unavailable.error, code: unavailable.code });
      return;
    }

    const open = await Attendance.findOne({ staffId: target._id, clockOutAt: null })
      .sort({ clockInAt: -1 });
    if (open) {
      await respondAlreadyClockedIn(res, target, branch.branchId);
      return;
    }

    let record;
    try {
      record = await Attendance.create({
        staffId: target._id,
        branchId: branch.branchId,
        clockInAt: new Date(),
        clockOutAt: null,
        status: 'still-clocked-in',
        source,
        notes: cleanNotes(notes),
      });
    } catch (error) {
      // The partial unique index (one open record per staff member) caught
      // a concurrent clock-in that slipped past the check above: same 409,
      // not a 500.
      if (error?.code === 11000) {
        await respondAlreadyClockedIn(res, target, branch.branchId);
        return;
      }
      throw error;
    }

    await logActivity({
      req,
      actorId: target._id,
      actorName: target.name,
      actorRole: target.role,
      branchId: branch.branchId,
      branchName: branch.branchName,
      type: 'attendance.clock_in',
      summary: `${target.name} clocked in at ${branch.branchName}`,
      entityType: 'attendance',
      entityId: record._id,
      metadata: {
        source,
        ...(source === 'till' ? { viaName: req.user?.name, viaRole: req.user?.role } : {}),
        ...(branch.branchId !== branch.assignedBranchId
          ? { overrideReason: String(overrideReason).trim() }
          : {}),
      },
    });

    // Notify the branch admins / super admins that this staff member
    // clocked in. Best-effort (notifyBranchAdmins never throws) and
    // after the record is saved, so a notification failure can never
    // lose a clock-in. The actor never notifies themselves.
    await notifyBranchAdmins(
      branch.branchId,
      {
        type: 'attendance.clock_in',
        title: `${target.name} clocked in`,
        body: `${target.name} clocked in at ${branch.branchName} — ${clockTime(record.clockInAt)}`,
        link: '/dashboard?section=attendance',
        entityType: 'attendance',
        entityId: String(record._id),
      },
      { excludeStaffId: target._id }
    );

    const presented = await presentById(record._id);
    res.status(201).json({
      record: presented,
      clock: presentClockStatus(
        { ...presented, branchId: { _id: presented.branchId, name: presented.branchName } },
        { branchId: branch.branchId }
      ),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Clock in error', message: 'Failed to clock in' });
  }
}

export async function clockOut(req, res) {
  try {
    // No overrideReason: clocking out needs no branch override (see below).
    const { staffId, pin, branchId, notes } = req.body || {};

    const resolved = await resolveClockingStaff(req, { staffId, pin });
    if (resolved.error) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }
    const { target, source } = resolved;

    const open = await Attendance.findOne({ staffId: target._id, clockOutAt: null })
      .sort({ clockInAt: -1 });
    if (!open) {
      res.status(409).json({
        error: `${target.name} is not clocked in — clock in first`,
        code: 'not-clocked-in',
        clock: presentClockStatus(null, { branchId }),
      });
      return;
    }

    // Clocking OUT closes the open record wherever the person proves who
    // they are (own login, or their passcode at a till) — including a
    // stale record from yesterday or one opened at another branch. That
    // cleanup path is what unblocks today's clock-in and sale; forcing a
    // trip back to the opening branch (or an admin correction) for every
    // forgotten clock-out would strand people. The record keeps the branch
    // it was opened at, and the activity log notes the till branch when it
    // differs. Clocking IN stays assigned-branch strict (above).
    //
    // The one scope kept: a branch login may only close records for its
    // own branch's staff, or records opened at its branch — it cannot
    // reach into another branch's roster.
    if (req.user?.role === BRANCH_ROLE_KEY && req.user?.branchId) {
      const callerBranchId = String(req.user.branchId);
      const assigned = await assignedBranchId(target);
      if (assigned !== callerBranchId && String(open.branchId) !== callerBranchId) {
        res.status(403).json({
          error: 'A branch login can only clock its own branch\'s staff in or out',
        });
        return;
      }
      if (branchId && String(branchId) !== callerBranchId) {
        res.status(403).json({
          error: 'A branch login can only clock staff in or out at its own branch',
        });
        return;
      }
    }
    // A named till branch must at least be a real branch (it is recorded
    // in the activity log when it differs from the record's branch).
    let tillBranchName;
    if (branchId) {
      if (!mongoose.isValidObjectId(branchId)) {
        res.status(400).json({ error: 'branchId must be a valid branch id' });
        return;
      }
      const tillBranch = await Branch.findById(branchId).select('name').lean();
      if (!tillBranch) {
        res.status(404).json({ error: 'Branch not found' });
        return;
      }
      tillBranchName = tillBranch.name;
    }


    open.clockOutAt = new Date();
    open.durationMinutes = Math.max(
      0,
      Math.round((open.clockOutAt - open.clockInAt) / 60_000)
    );
    open.status = 'present';
    open.clockOutSource = source;
    if (cleanNotes(notes)) {
      open.notes = open.notes ? `${open.notes}\n${cleanNotes(notes)}` : cleanNotes(notes);
    }
    await open.save();

    const presented = await presentById(open._id);
    await logActivity({
      req,
      actorId: target._id,
      actorName: target.name,
      actorRole: target.role,
      branchId: open.branchId,
      branchName: presented.branchName,
      type: 'attendance.clock_out',
      summary: `${target.name} clocked out at ${presented.branchName || 'their branch'} (${presented.hoursWorked}h worked)`,
      entityType: 'attendance',
      entityId: open._id,
      metadata: {
        source,
        durationMinutes: open.durationMinutes,
        ...(source === 'till' ? { viaName: req.user?.name, viaRole: req.user?.role } : {}),
        // Closed at a different till than it was opened at (stale or
        // wrong-branch cleanup): keep both branches on the record of it.
        ...(branchId && String(branchId) !== String(open.branchId)
          ? { clockedOutAtBranchId: String(branchId), clockedOutAtBranchName: tillBranchName }
          : {}),
      },
    });

    // Notify the branch admins / super admins, with the hours worked.
    // Best-effort and after the record is saved — same guarantee as
    // clock-in above. Manual corrections do not notify: only a staff
    // member's own clock in/out is an event worth telling admins about.
    await notifyBranchAdmins(
      open.branchId,
      {
        type: 'attendance.clock_out',
        title: `${target.name} clocked out`,
        body: `${target.name} clocked out at ${presented.branchName || 'their branch'} — ${clockTime(open.clockOutAt)} (${workedLabel(open.durationMinutes)} worked)`,
        link: '/dashboard?section=attendance',
        entityType: 'attendance',
        entityId: String(open._id),
      },
      { excludeStaffId: target._id }
    );

    res.json({ record: presented, clock: presentClockStatus(null, { branchId }) });
  } catch (error) {
    respondWithError(res, error, { context: 'Clock out error', message: 'Failed to clock out' });
  }
}

/** The signed-in user's own open record + today's records (self-service card). */
export async function getMyAttendance(req, res) {
  try {
    if (req.user?.role === BRANCH_ROLE_KEY) {
      res.json({
        isBranchLogin: true,
        open: null,
        today: [],
        clock: presentClockStatus(null),
      });
      return;
    }
    const { start, end } = dayBounds();
    const [open, today, leaveStatus] = await Promise.all([
      populateRecord(
        Attendance.findOne({ staffId: req.user.userId, clockOutAt: null }).sort({ clockInAt: -1 })
      ),
      populateRecord(
        Attendance.find({ staffId: req.user.userId, clockInAt: { $gte: start, $lt: end } })
          .sort({ clockInAt: -1 })
      ),
      getDayStatus(req.user.userId, new Date()),
    ]);
    res.json({
      isBranchLogin: false,
      open: open ? presentRecord(open) : null,
      today: today.map((record) => presentRecord(record)),
      // Today's leave/off state for the My clock card: off or on leave
      // means no clock-in is offered (the server blocks it anyway).
      leaveStatus,
      // The self-service state machine in one field: clocked-in (incl.
      // stale) => only Clock Out; not-clocked-in => only Clock In.
      clock: presentClockStatus(open || null),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'My attendance error', message: 'Failed to load attendance' });
  }
}

/**
 * The today board: records for the day plus anyone still clocked in from
 * before it (missing clock-outs must not disappear at midnight), and a
 * roster of who should be in so "not in yet" is visible too.
 */
export async function getAttendanceToday(req, res) {
  try {
    const bounds = dayBounds(req.query.date);
    if (bounds.error) {
      res.status(400).json({ error: bounds.error });
      return;
    }
    const { start, end } = bounds;
    const { branchId, staffId } = req.query;
    if (branchId && !mongoose.isValidObjectId(branchId)) {
      res.status(400).json({ error: 'branchId must be a valid branch id' });
      return;
    }
    if (staffId && !mongoose.isValidObjectId(staffId)) {
      res.status(400).json({ error: 'staffId must be a valid staff id' });
      return;
    }

    const filter = {
      $or: [
        { clockInAt: { $gte: start, $lt: end } },
        // Still open from before the day started: on the board until closed.
        { clockInAt: { $lt: start }, clockOutAt: null },
      ],
    };
    const scopeError = await applyScope(req, filter, { branchId, staffId });
    if (scopeError) {
      res.status(403).json({ error: scopeError });
      return;
    }

    const records = await populateRecord(Attendance.find(filter).sort({ clockInAt: 1 }));
    const presented = records.map((record) => presentRecord(record));

    // Roster: active, non-branch staff in the same scope.
    const scope = scopeFor(req);
    const rosterFilter = { status: 'active', role: { $ne: BRANCH_ROLE_KEY } };
    if (scope.kind === 'own') rosterFilter._id = scope.staffId;
    else if (scope.kind === 'branch') {
      rosterFilter.branchId = scope.branchId || String(await getHeadOfficeId());
    } else if (branchId) rosterFilter.branchId = branchId;
    if (staffId && scope.kind === 'all') rosterFilter._id = staffId;

    const rosterStaff = await Staff.find(rosterFilter)
      .select('name role branchId')
      .populate('branchId', 'name')
      .sort({ name: 1 })
      .lean();

    // Leave / off-day state for the board date, in one query: approved
    // leave and off days are roster statuses of their own, not absences.
    const leaveByStaff = await getDayStatusesByStaff(
      rosterStaff.map((member) => member._id),
      start
    );

    const latestByStaff = new Map();
    const openByStaff = new Map();
    for (const record of presented) {
      latestByStaff.set(record.staffId, record);
      if (record.isOpen) openByStaff.set(record.staffId, record);
    }

    const roster = rosterStaff.map((member) => {
      const openRecord = openByStaff.get(String(member._id)) || null;
      // An open record is the person's current state and wins over a
      // closed record from earlier today — otherwise a stale open record
      // from yesterday would hide behind today's closed one and the board
      // would read "present" while the sale gate (correctly) blocks them.
      const record = openRecord || latestByStaff.get(String(member._id)) || null;
      const memberBranchId = member.branchId
        ? String(member.branchId._id || member.branchId)
        : null;
      // Leave / off beats "not in yet": someone on approved leave or
      // off today is not absent — they are On leave / Off, and they do
      // not count in the not-in total. A record still wins (they did
      // clock in, e.g. leave starting tomorrow).
      const leaveStatus = leaveByStaff.get(String(member._id)) || null;
      const status = !record
        ? leaveStatus
          ? leaveStatus.kind === 'on-leave'
            ? 'on-leave'
            : 'off'
          : 'not-in'
        : record.isOpen
          ? record.status
          : 'present';
      return {
        staffId: String(member._id),
        staffName: member.name,
        staffRole: member.role,
        branchId: memberBranchId,
        branchName: member.branchId?.name,
        status,
        leaveStatus,
        record,
        // Current clock state vs their assigned branch (an open record
        // elsewhere / stale shows as such, not as "in").
        clock: presentClockStatus(
          openRecord
            ? {
                ...openRecord,
                branchId: { _id: openRecord.branchId, name: openRecord.branchName },
              }
            : null,
          { branchId: memberBranchId }
        ),
      };
    });

    res.json({
      date: start.toISOString().slice(0, 10),
      records: presented,
      roster,
      summary: {
        inNow: presented.filter((r) => r.isOpen && r.status === 'still-clocked-in').length,
        present: presented.filter((r) => !r.isOpen).length,
        missingClockOut: presented.filter((r) => r.status === 'missing-clock-out').length,
        // Leave/off days are excluded from the absence count: they have
        // their own totals, so "not in yet" means "expected and absent".
        notIn: roster.filter((entry) => entry.status === 'not-in').length,
        off: roster.filter((entry) => entry.status === 'off').length,
        onLeave: roster.filter((entry) => entry.status === 'on-leave').length,
      },
      scope: scope.kind,
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Attendance today error', message: 'Failed to load attendance' });
  }
}

/** Date-range history, scoped like the today board. Filters: from, to, branchId, staffId, status. */
export async function getAttendanceHistory(req, res) {
  try {
    const pagination = parsePagination(req.query);
    if (pagination.error) {
      res.status(400).json({ error: pagination.error });
      return;
    }
    const { from, to, branchId, staffId, status } = req.query;
    if (branchId && !mongoose.isValidObjectId(branchId)) {
      res.status(400).json({ error: 'branchId must be a valid branch id' });
      return;
    }
    if (staffId && !mongoose.isValidObjectId(staffId)) {
      res.status(400).json({ error: 'staffId must be a valid staff id' });
      return;
    }
    if (status && !['present', 'still-clocked-in', 'missing-clock-out'].includes(status)) {
      res.status(400).json({
        error: 'status must be one of present, still-clocked-in, missing-clock-out',
      });
      return;
    }

    const filter = {};
    const clockInAt = {};
    if (from) {
      const parsed = parseDateInput(from, 'from');
      if (parsed.error) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      clockInAt.$gte = parsed.value;
    }
    if (to) {
      const parsed = parseDateInput(to, 'to');
      if (parsed.error) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      // A bare date means "through that day", not "up to its first minute".
      if (/^\d{4}-\d{2}-\d{2}$/.test(to)) parsed.value.setDate(parsed.value.getDate() + 1);
      clockInAt.$lt = parsed.value;
    }
    if (Object.keys(clockInAt).length) filter.clockInAt = clockInAt;

    if (status === 'present') filter.clockOutAt = { $ne: null };
    if (status === 'still-clocked-in' || status === 'missing-clock-out') {
      filter.clockOutAt = null;
      // Stale = opened before today OR more than 16h ago, i.e. before the
      // later of those two bounds; still-in is the complement. Merge with
      // any from/to range instead of clobbering it.
      const now = new Date();
      const staleBefore = new Date(
        Math.max(
          startOfLocalDay(now).getTime(),
          now.getTime() - MISSING_CLOCK_OUT_HOURS * 3_600_000
        )
      );
      const range = { ...(filter.clockInAt || {}) };
      if (status === 'missing-clock-out') {
        range.$lt = range.$lt && range.$lt < staleBefore ? range.$lt : staleBefore;
      } else {
        range.$gte = range.$gte && range.$gte > staleBefore ? range.$gte : staleBefore;
      }
      filter.clockInAt = range;
    }

    const scopeError = await applyScope(req, filter, { branchId, staffId });
    if (scopeError) {
      res.status(403).json({ error: scopeError });
      return;
    }

    const [records, total] = await Promise.all([
      populateRecord(
        Attendance.find(filter)
          .sort({ clockInAt: -1 })
          .skip(pagination.skip)
          .limit(pagination.limit)
      ),
      Attendance.countDocuments(filter),
    ]);

    res.json({
      records: records.map((record) => presentRecord(record)),
      pagination: paginationMeta(pagination, total),
      scope: scopeFor(req).kind,
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Attendance history error', message: 'Failed to load attendance history' });
  }
}

function validateTimes(clockInAt, clockOutAt) {
  const now = Date.now();
  const fiveMinutes = 5 * 60_000;
  if (clockInAt && clockInAt.getTime() > now + fiveMinutes) {
    return 'Clock-in time cannot be in the future';
  }
  if (clockOutAt && clockOutAt.getTime() > now + fiveMinutes) {
    return 'Clock-out time cannot be in the future';
  }
  if (clockInAt && clockOutAt && clockOutAt <= clockInAt) {
    return 'Clock-out must be after clock-in';
  }
  return null;
}

/** Admin correction of clock times. Reason required; audited on the record + activity log. */
export async function correctAttendance(req, res) {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).json({ error: 'Invalid attendance id' });
      return;
    }
    const { reason, notes } = req.body || {};
    if (!reason || !String(reason).trim()) {
      res.status(400).json({ error: 'A reason is required to correct attendance' });
      return;
    }

    const record = await Attendance.findById(id);
    if (!record) {
      res.status(404).json({ error: 'Attendance record not found' });
      return;
    }

    const inParsed = parseDateInput(req.body.clockInAt, 'clockInAt');
    const outParsed = parseDateInput(req.body.clockOutAt, 'clockOutAt');
    if (inParsed.error || outParsed.error) {
      res.status(400).json({ error: inParsed.error || outParsed.error });
      return;
    }
    if (inParsed.value === undefined && outParsed.value === undefined && notes === undefined) {
      res.status(400).json({ error: 'Provide clockInAt, clockOutAt or notes to correct' });
      return;
    }
    if (inParsed.value === null) {
      res.status(400).json({ error: 'Clock-in time cannot be cleared' });
      return;
    }

    const previousClockInAt = record.clockInAt;
    const previousClockOutAt = record.clockOutAt;
    const nextClockInAt = inParsed.value ?? record.clockInAt;
    const nextClockOutAt = outParsed.value === undefined ? record.clockOutAt : outParsed.value;

    const timeError = validateTimes(nextClockInAt, nextClockOutAt);
    if (timeError) {
      res.status(400).json({ error: timeError });
      return;
    }

    // Reopening a record (clearing clock-out) must not create a second
    // open record for the same person.
    if (!nextClockOutAt && previousClockOutAt) {
      const otherOpen = await Attendance.findOne({
        staffId: record.staffId,
        clockOutAt: null,
        _id: { $ne: record._id },
      });
      if (otherOpen) {
        res.status(409).json({
          error: 'This staff member already has an open clock-in — close that one first',
        });
        return;
      }
    }

    record.clockInAt = nextClockInAt;
    record.clockOutAt = nextClockOutAt;
    record.durationMinutes = nextClockOutAt
      ? Math.round((nextClockOutAt - nextClockInAt) / 60_000)
      : null;
    record.status = nextClockOutAt ? 'present' : effectiveStatus(record);
    if (notes !== undefined) record.notes = cleanNotes(notes);
    record.editedBy = req.user.userId;
    record.editedByName = req.user.name;
    record.editReason = String(reason).trim().slice(0, 500);
    record.corrections.push({
      editedBy: req.user.userId,
      editedByName: req.user.name,
      reason: record.editReason,
      previousClockInAt,
      previousClockOutAt,
      clockInAt: nextClockInAt,
      clockOutAt: nextClockOutAt,
      at: new Date(),
    });
    await record.save();

    const presented = await presentById(record._id);
    await logActivity({
      req,
      branchId: record.branchId,
      branchName: presented.branchName,
      type: 'attendance.corrected',
      summary: `${req.user.name} corrected ${presented.staffName || 'a staff member'}'s attendance: ${record.editReason}`,
      entityType: 'attendance',
      entityId: record._id,
      metadata: {
        staffId: String(record.staffId),
        staffName: presented.staffName,
        reason: record.editReason,
        previousClockInAt: previousClockInAt?.toISOString(),
        previousClockOutAt: previousClockOutAt?.toISOString() ?? null,
        clockInAt: nextClockInAt.toISOString(),
        clockOutAt: nextClockOutAt?.toISOString() ?? null,
      },
    });

    res.json({ record: presented });
  } catch (error) {
    respondWithError(res, error, { context: 'Correct attendance error', message: 'Failed to correct attendance' });
  }
}

/** Admin manual entry for a forgotten clock-in/out pair. Reason required; audited. */
export async function createManualAttendance(req, res) {
  try {
    const { staffId, branchId, reason, notes } = req.body || {};
    if (!reason || !String(reason).trim()) {
      res.status(400).json({ error: 'A reason is required for a manual attendance entry' });
      return;
    }
    if (!staffId || !mongoose.isValidObjectId(staffId)) {
      res.status(400).json({ error: 'staffId must be a valid staff id' });
      return;
    }
    const inParsed = parseDateInput(req.body.clockInAt, 'clockInAt');
    const outParsed = parseDateInput(req.body.clockOutAt, 'clockOutAt');
    if (inParsed.error || outParsed.error || !inParsed.value) {
      res.status(400).json({ error: inParsed.error || outParsed.error || 'clockInAt is required' });
      return;
    }
    const timeError = validateTimes(inParsed.value, outParsed.value);
    if (timeError) {
      res.status(400).json({ error: timeError });
      return;
    }

    const target = await Staff.findById(staffId);
    if (!target) {
      res.status(404).json({ error: 'Staff not found' });
      return;
    }
    if (target.role === BRANCH_ROLE_KEY) {
      res.status(403).json({ error: 'Branch logins cannot have attendance records' });
      return;
    }
    if (target.status !== 'active') {
      res.status(403).json({ error: 'Inactive staff cannot have new attendance records' });
      return;
    }

    const branch = await resolveClockBranch(req, target, {
      branchId,
      overrideReason: reason,
    });
    if (branch.error) {
      res.status(branch.status).json({ error: branch.error });
      return;
    }

    const rangeEnd = outParsed.value || new Date();
    const overlap = await Attendance.findOne({
      staffId: target._id,
      clockInAt: { $lt: rangeEnd },
      $or: [{ clockOutAt: null }, { clockOutAt: { $gt: inParsed.value } }],
    });
    if (overlap) {
      res.status(409).json({
        error: 'This overlaps an existing attendance record for that staff member',
        record: await presentById(overlap._id),
      });
      return;
    }

    const record = await Attendance.create({
      staffId: target._id,
      branchId: branch.branchId,
      clockInAt: inParsed.value,
      clockOutAt: outParsed.value || null,
      durationMinutes: outParsed.value
        ? Math.round((outParsed.value - inParsed.value) / 60_000)
        : null,
      status: outParsed.value ? 'present' : 'still-clocked-in',
      source: 'admin',
      clockOutSource: outParsed.value ? 'admin' : undefined,
      notes: cleanNotes(notes),
      editedBy: req.user.userId,
      editedByName: req.user.name,
      editReason: String(reason).trim().slice(0, 500),
    });

    await logActivity({
      req,
      branchId: branch.branchId,
      branchName: branch.branchName,
      type: 'attendance.manual_entry',
      summary: `${req.user.name} added a manual attendance entry for ${target.name}: ${record.editReason}`,
      entityType: 'attendance',
      entityId: record._id,
      metadata: { staffId: String(target._id), staffName: target.name, reason: record.editReason },
    });

    res.status(201).json({ record: await presentById(record._id) });
  } catch (error) {
    respondWithError(res, error, { context: 'Manual attendance error', message: 'Failed to add attendance entry' });
  }
}
