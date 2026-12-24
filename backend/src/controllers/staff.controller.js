import bcrypt from 'bcryptjs';
import { Staff } from '../models/staff.model.js';
import { Branch } from '../models/branch.model.js';
import { Role } from '../models/role.model.js';
import { Store } from '../models/store.model.js';
import { getHeadOfficeId } from '../services/stock.service.js';
import { getRoleByKey, getRolesMap } from '../services/role.service.js';
import { respondWithError } from '../utils/respondWithError.js';
import { parsePagination, paginationMeta } from '../utils/pagination.js';
import { logActivity } from '../services/activity.service.js';
import { getClockStatusesByStaff } from '../services/clockGate.service.js';
import { getDayStatusesByStaff } from '../services/leave.service.js';
import { hasAnyBranchAccess, ownBranchId } from '../services/reportScope.service.js';
import {
  pinLockStatus,
  recordPinFailure,
  recordPinSuccess,
  clearPinLockout,
  pinLockedMessage,
} from '../utils/pinLockout.js';

/**
 * The role ceiling: nobody can hand out, or take away, authority they do not
 * themselves hold.
 *
 * The caller's permissions ride in their JWT (see auth.middleware), so the
 * subset checks need no extra query. A caller holding every permission —
 * super-admin / system admin — passes every subset check by construction,
 * which is exactly the "unless super-admin-equivalent" exception.
 */
function callerPermissions(req) {
  return req.user?.permissions || [];
}

function isSubset(child, parent) {
  return child.every((permission) => parent.includes(permission));
}

/** Permissions a role key currently grants; a deleted role grants nothing. */
async function permissionsOfRole(roleKey) {
  const role = await getRoleByKey(roleKey);
  return role?.permissions ?? [];
}

/**
 * The store setting behind the manager passcode-reset path
 * (Settings → Security, admin only, default OFF). Read live on every
 * reset so flipping the toggle takes effect on the next request, not the
 * next login. A missing Store document or a document seeded before this
 * setting existed reads as OFF.
 */
async function managersMayResetPasscodes() {
  const store = await Store.findOne().select('settings.security').lean();
  return store?.settings?.security?.managersMayResetPasscodes === true;
}

/**
 * Whether removing this person from the admin pool would strand the store
 * with nobody able to administer roles.
 *
 * "Admin-capable" means holding `roles:manage` (the system roles hold every
 * permission, so they qualify). Only *active* holders count as able to
 * administer the store. The target is excluded, so this answers "is there
 * anyone else?".
 */
async function isLastRolesManager(staff) {
  if (staff.status !== 'active') return false;
  const targetPermissions = await permissionsOfRole(staff.role);
  if (!targetPermissions.includes('roles:manage')) return false;

  const managerRoles = await Role.find(
    { permissions: 'roles:manage' },
    { key: 1 }
  ).lean();
  const others = await Staff.countDocuments({
    role: { $in: managerRoles.map((role) => role.key) },
    status: 'active',
    _id: { $ne: staff._id },
  });
  return others === 0;
}

const LAST_ADMIN_ERROR =
  'This is the last active user who can manage roles — assign that permission to someone else first';

/** A POS passcode is 4-6 digits, as a string so a leading zero survives. */
function isValidPin(pin) {
  return typeof pin === 'string' && /^\d{4,6}$/.test(pin);
}

const PIN_FORMAT_ERROR = 'Passcode must be 4 to 6 digits';

/**
 * A branch login is a shared till account, not a person: it has no POS
 * passcode, never appears in the staff picker, and is never the seller of
 * record. Only staff assigned to that branch sell, attributed by their own
 * passcode. Branch logins are managed from Edit Branch (super admin only),
 * not from Staff management.
 */
export const BRANCH_ROLE_KEY = 'branch';
const BRANCH_LOGIN_ERROR =
  'Branch logins have no POS passcode — only staff assigned to that branch can sell. Manage the branch login from Edit Branch (super admin only).';

/**
 * Strip the password/PIN hashes before sending a staff record to a client.
 *
 * `branchId` arrives either as a raw id or as a populated `{ id, name, type }`
 * depending on whether the caller selected it, so it is normalised here rather
 * than at each call site. Staff with no branchId (a database that has not been
 * backfilled yet) report null rather than pretending they work everywhere.
 *
 * `rolesMap` also attaches the display name and badge colour for the role key
 * stored on the record, so the whole staff list is labelled in one pass.
 */
function toPublicStaff(s, rolesMap, { includeContact = true, clock, leaveStatus } = {}) {
  const branch = s.branchId && typeof s.branchId === 'object' && s.branchId.name
    ? s.branchId
    : null;
  const role = s.role ? rolesMap.get(s.role) : undefined;

  return {
    id: String(s._id),
    name: s.name,
    // Contact details are stripped for POS-only callers (the attribution
    // picker needs a name, role and hasPin — not everyone's email/phone).
    // `hasPin` stays: it is a boolean the picker needs to block a sale by
    // someone with no passcode, not a credential.
    email: includeContact ? s.email : undefined,
    phone: includeContact ? s.phone : undefined,
    role: s.role,
    roleName: role?.name ?? s.role,
    roleColor: role?.color ?? 'bg-[var(--input-bg)] text-muted',
    status: s.status,
    branchId: branch ? branch.id : (s.branchId ? String(s.branchId) : null),
    branchName: branch ? branch.name : undefined,
    branchType: branch ? branch.type : undefined,
    // Whether a POS passcode exists, without ever exposing the hash. The POS
    // uses this to block a sale by a staff member who has not set one yet.
    hasPin: Boolean(s.pinHash),
    // Current clock state (clockGate.service.js shape), attached by the
    // list/member reads: the POS picker and attendance till render
    // clocked-in-since / not-clocked-in / stale from it and offer only the
    // matching clock action. Undefined on write responses, which do not
    // read attendance.
    ...(clock ? { clock } : {}),
    // Today's leave/off state (leave.service.js shape): approved leave
    // or an off day. The POS picker treats it as not selectable even
    // when the clock state would otherwise allow a sale, and the server
    // sale gate blocks it too. Undefined on write responses.
    ...(leaveStatus ? { leaveStatus } : {}),
    createdAt: s.createdAt,
  };
}

/**
 * Resolves a requested branch to a real, existing id, or fails.
 *
 * Falling back to head office for an unknown id would silently file someone at
 * the wrong location, so a caller that names a branch must name a real one.
 */
async function resolveBranchId(requested) {
  if (!requested) return getHeadOfficeId();

  const branch = await Branch.findById(requested).select('_id').lean();
  if (!branch) return { error: `Branch ${requested} not found` };

  return branch._id;
}

/**
 * Resolves a requested role key, or fails.
 *
 * The schema defaults to 'cashier' when the field is omitted, but an explicit
 * unknown key must be a client error rather than a doc with a role nobody has
 * permissions for.
 */
async function resolveRoleKey(requested) {
  const role = await getRoleByKey(requested || 'cashier');
  if (!role) return { error: `Unknown role "${requested}"` };
  // The whole role, not just the key: the ceiling check needs its permissions.
  return role;
}

export async function getStaff(req, res) {
  try {
    const { role, status, search, branchId } = req.query;

    const pagination = parsePagination(req.query);
    if (pagination.error) {
      res.status(400).json({ error: pagination.error });
      return;
    }

    const filter = {};

    if (role && role !== 'all') {
      filter.role = role;
    } else {
      // Branch logins are not staff members: keep them out of the Staff
      // list, its counts and the POS picker. They are shown as the login
      // on their branch instead. (Explicitly filtering role=branch still
      // returns them for admin diagnostics.)
      filter.role = { $ne: BRANCH_ROLE_KEY };
    }

    if (status && status !== 'all') {
      filter.status = status;
    }

    if (branchId && branchId !== 'all') {
      // Exactly the staff who work at this location. The POS picker uses
      // this filter: only staff of the selling branch can be attributed a
      // sale there, whatever their role — a manager or super admin based
      // elsewhere must pick a staff member of this branch. Legacy records
      // with no branchId are filed at head office on boot, so an exact
      // match is correct once backfilled.
      filter.branchId = branchId;
    }

    // Branch scoping for the staff list itself (Reports staff picker,
    // POS attribution picker, Dashboard headcount): a caller without
    // `pos:any-branch` — cashier, branch login, scoped custom role —
    // only ever sees staff of their own branch. Without this, a branch
    // login asking for the Reports staff picker could enumerate every
    // other branch's staff by name. Scope wins over the query: asking
    // for another branch still returns only the caller's own branch.
    // Any-branch callers (manager/admin/super admin) are unaffected.
    if (!hasAnyBranchAccess(req)) {
      filter.branchId = await ownBranchId(req);
    }

    if (search) {
      const nameOrEmail = [
        { name: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
      ];
      // A name/email search and a location filter are both `$or` queries, so
      // they cannot both live at the top level — the second would overwrite the
      // first. `$and` keeps them independent.
      filter.$and = [...(filter.$and ?? []), { $or: nameOrEmail }];
    }

    const rolesMap = await getRolesMap();
    const [staff, total] = await Promise.all([
      Staff.find(filter)
        .populate('branchId', 'name type')
        .sort({ createdAt: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      Staff.countDocuments(filter),
    ]);

    // The list is reachable with `staff:view` (Staff screen) or `pos` (POS
    // attribution picker). A caller with only `pos` gets names/roles/hasPin
    // for attribution, without contact details.
    const permissions = callerPermissions(req);
    const includeContact =
      permissions.includes('staff:view') || permissions.includes('staff:manage');

    // Clock status per person, in one query. When the list is narrowed to
    // a branch (POS picker, attendance till) validity is judged against
    // that branch — clocked in elsewhere or stale reads as such, and only
    // Clock Out is offered for them. Unfiltered, a fresh open record at
    // any branch reads as clocked in, with the branch named.
    const clockByStaff = await getClockStatusesByStaff(
      staff.map((member) => member._id),
      { branchId: branchId && branchId !== 'all' ? branchId : undefined }
    );

    // Today's leave/off state per person, in one query — the POS picker
    // shows Off / On leave and disables those rows, and the attendance
    // till does the same for clock-in.
    const leaveByStaff = await getDayStatusesByStaff(
      staff.map((member) => member._id),
      new Date()
    );

    res.json({
      staff: staff.map((member) =>
        toPublicStaff(member, rolesMap, {
          includeContact,
          clock: clockByStaff.get(String(member._id)),
          leaveStatus: leaveByStaff.get(String(member._id)) || undefined,
        })
      ),
      pagination: paginationMeta(pagination, total),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get staff error', message: 'Failed to get staff' });
  }
}

export async function getStaffMember(req, res) {
  try {
    const { staffId } = req.params;

    const staff = await Staff.findById(staffId).populate('branchId', 'name type');

    if (!staff || staff.role === BRANCH_ROLE_KEY) {
      // Branch logins are not staff members and are managed from the
      // Branches page, so they are not retrievable as staff either
      // (consistent with the list exclusion in getStaff).
      res.status(404).json({ error: 'Staff not found' });
      return;
    }

    const rolesMap = await getRolesMap();
    const clockByStaff = await getClockStatusesByStaff([staff._id], {
      branchId: staff.branchId?._id || staff.branchId || undefined,
    });
    const leaveByStaff = await getDayStatusesByStaff([staff._id], new Date());
    res.json({
      staff: toPublicStaff(staff, rolesMap, {
        clock: clockByStaff.get(String(staff._id)),
        leaveStatus: leaveByStaff.get(String(staff._id)) || undefined,
      }),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get staff member error', message: 'Failed to get staff' });
  }
}

export async function createStaff(req, res) {
  try {
    const { name, email, phone, password, confirmPassword, pin, confirmPin, role, status, branchId } = req.body;

    if (!name || !role) {
      res.status(400).json({ error: 'Name and role are required' });
      return;
    }

    if (role === BRANCH_ROLE_KEY) {
      res.status(400).json({
        error: 'Branch logins are created from Add Branch (super admin only), not Staff management',
      });
      return;
    }

    if (pin && !isValidPin(pin)) {
      res.status(400).json({ error: PIN_FORMAT_ERROR });
      return;
    }

    // A password/PIN is only accepted when typed twice and matching — the
    // form sends both halves, and a direct API call cannot skip the check.
    if (password) {
      if (typeof password !== 'string' || password.length < 6) {
        res.status(400).json({ error: 'Password must be at least 6 characters' });
        return;
      }
      if (password !== confirmPassword) {
        res.status(400).json({ error: 'Passwords do not match' });
        return;
      }
    }
    if (pin && pin !== confirmPin) {
      res.status(400).json({ error: 'Passcodes do not match' });
      return;
    }

    // No branch named means the head office — the central store every
    // business starts from — rather than "works at all locations".
    const resolvedBranch = await resolveBranchId(branchId);
    if (resolvedBranch.error) {
      res.status(400).json({ error: resolvedBranch.error });
      return;
    }

    const resolvedRole = await resolveRoleKey(role);
    if (resolvedRole.error) {
      res.status(400).json({ error: resolvedRole.error });
      return;
    }

    // Role ceiling: you cannot create an account more powerful than yourself.
    if (!isSubset(resolvedRole.permissions ?? [], callerPermissions(req))) {
      res.status(403).json({
        error: 'You cannot assign a role with permissions you do not hold yourself',
      });
      return;
    }

    if (email) {
      const existing = await Staff.findOne({ email: email.toLowerCase() });
      if (existing) {
        res.status(400).json({ error: 'Email already in use' });
        return;
      }
    }

    const staff = new Staff({
      name,
      email: email?.toLowerCase(),
      phone,
      passwordHash: password ? await bcrypt.hash(password, 10) : undefined,
      pinHash: pin ? await bcrypt.hash(pin, 10) : undefined,
      role: resolvedRole.key,
      status: status || 'active',
      branchId: resolvedBranch,
    });

    await staff.save();
    await staff.populate('branchId', 'name type');

    await logActivity({
      req,
      branchId: staff.branchId?._id || staff.branchId,
      type: 'staff.created',
      summary: `${req.user.name} added staff member "${staff.name}" (${staff.role})`,
      entityType: 'staff',
      entityId: staff._id,
      metadata: { name: staff.name, role: staff.role },
    });

    const rolesMap = await getRolesMap();
    res.status(201).json({ staff: toPublicStaff(staff, rolesMap) });
  } catch (error) {
    respondWithError(res, error, { context: 'Create staff error', message: 'Failed to create staff' });
  }
}

export async function updateStaff(req, res) {
  try {
    const { staffId } = req.params;
    const { name, email, phone, password, confirmPassword, pin, confirmPin, role, status, branchId } = req.body;

    if (pin && !isValidPin(pin)) {
      res.status(400).json({ error: PIN_FORMAT_ERROR });
      return;
    }

    // Same confirm rule as creation, but only for a credential actually
    // being changed — a blank edit leaves the current one alone.
    if (password) {
      if (typeof password !== 'string' || password.length < 6) {
        res.status(400).json({ error: 'Password must be at least 6 characters' });
        return;
      }
      if (password !== confirmPassword) {
        res.status(400).json({ error: 'Passwords do not match' });
        return;
      }
    }
    if (pin && pin !== confirmPin) {
      res.status(400).json({ error: 'Passcodes do not match' });
      return;
    }

    const staff = await Staff.findById(staffId);
    if (!staff) {
      res.status(404).json({ error: 'Staff not found' });
      return;
    }

    if (staff.role === BRANCH_ROLE_KEY) {
      res.status(403).json({ error: BRANCH_LOGIN_ERROR });
      return;
    }
    if (role === BRANCH_ROLE_KEY) {
      res.status(400).json({
        error: 'A staff member cannot be turned into a branch login — branch logins are created from Add Branch (super admin only)',
      });
      return;
    }

    // Role ceiling: a user whose role grants anything you do not hold
    // outranks you and is not yours to edit (a caller holding every
    // permission passes this by construction).
    const targetPermissions = await permissionsOfRole(staff.role);
    if (!isSubset(targetPermissions, callerPermissions(req))) {
      res.status(403).json({
        error: 'You cannot edit a staff member whose role outranks yours',
      });
      return;
    }

    // Deactivating yourself is how a store locks itself out by accident;
    // another admin can do it deliberately.
    const isSelf = String(req.user?.userId) === String(staff._id);
    if (isSelf && status === 'inactive' && staff.status !== 'inactive') {
      res.status(403).json({ error: 'You cannot deactivate your own account' });
      return;
    }

    // Only re-resolve when a branch is actually named, so an update that omits
    // the field leaves an existing assignment alone.
    let resolvedBranch;
    if (branchId !== undefined) {
      resolvedBranch = await resolveBranchId(branchId);
      if (resolvedBranch.error) {
        res.status(400).json({ error: resolvedBranch.error });
        return;
      }
    }

    let resolvedRole;
    if (role !== undefined && role !== staff.role) {
      resolvedRole = await resolveRoleKey(role);
      if (resolvedRole.error) {
        res.status(400).json({ error: resolvedRole.error });
        return;
      }
      // Role ceiling on the way in, too: no promoting anyone (including
      // yourself) above your own permissions.
      if (!isSubset(resolvedRole.permissions ?? [], callerPermissions(req))) {
        res.status(403).json({
          error: 'You cannot assign a role with permissions you do not hold yourself',
        });
        return;
      }
    }

    // Last-admin guard: deactivating or demoting the final roles manager
    // would leave nobody able to administer roles.
    const deactivating = status === 'inactive' && staff.status !== 'inactive';
    const demoting =
      resolvedRole !== undefined &&
      targetPermissions.includes('roles:manage') &&
      !(resolvedRole.permissions ?? []).includes('roles:manage');
    if ((deactivating || demoting) && (await isLastRolesManager(staff))) {
      res.status(409).json({ error: LAST_ADMIN_ERROR });
      return;
    }

    // A branch manager who moves branch or is deactivated stops managing
    // their old branch: clear the link best-effort after the save, never
    // failing the staff change itself over it.
    const wasBranchId = staff.branchId ? String(staff.branchId._id ?? staff.branchId) : null;
    const willLoseManagerPost =
      deactivating ||
      (resolvedBranch && wasBranchId && String(resolvedBranch) !== wasBranchId);

    if (name) staff.name = name;
    if (email !== undefined) staff.email = email?.toLowerCase();
    if (phone !== undefined) staff.phone = phone;
    if (resolvedRole) staff.role = resolvedRole.key;
    if (status) staff.status = status;
    if (password) {
      staff.passwordHash = await bcrypt.hash(password, 10);
      // An admin-set password is a password change like any other: every
      // JWT issued before it stops working (see authMiddleware).
      staff.tokenVersion = (staff.tokenVersion ?? 0) + 1;
    }
    if (pin) staff.pinHash = await bcrypt.hash(pin, 10);
    if (resolvedBranch) staff.branchId = resolvedBranch;

    await staff.save();
    if (willLoseManagerPost) {
      await Branch.updateMany({ managerId: staff._id }, { $unset: { managerId: '' } }).catch(() => {});
    }
    // An admin-set passcode starts unlocked, same as the reset endpoint.
    if (pin) clearPinLockout(staff._id);
    await staff.populate('branchId', 'name type');

    // Field names only — never the password/passcode values themselves.
    await logActivity({
      req,
      branchId: staff.branchId?._id || staff.branchId,
      type: 'staff.updated',
      summary: `${req.user.name} edited staff member "${staff.name}" (${staff.role})`,
      entityType: 'staff',
      entityId: staff._id,
      metadata: {
        name: staff.name,
        role: staff.role,
        status: staff.status,
        fields: ['name', 'email', 'phone', 'role', 'status', 'branchId']
          .filter((field) => req.body[field] !== undefined),
        loginCredentialChanged: Boolean(password),
        tillCredentialChanged: Boolean(pin),
      },
    });

    const rolesMap = await getRolesMap();
    res.json({ staff: toPublicStaff(staff, rolesMap) });
  } catch (error) {
    respondWithError(res, error, { context: 'Update staff error', message: 'Failed to update staff' });
  }
}

/**
 * Admin passcode reset: a `staff:manage` holder sets (first passcode) or
 * resets (forgotten passcode) another staff member's POS passcode — or their
 * own, which is how a super admin who forgot theirs gets back in without
 * knowing the current one.
 *
 * The current passcode is deliberately NOT required: recovering a forgotten
 * one is the whole point, and the route's permission check plus the role
 * ceiling below are the authority. The ceiling is the same one updateStaff
 * and deleteStaff apply — you cannot reset someone whose role grants a
 * permission you do not hold, so a manager cannot take over a super admin's
 * POS identity. Resetting yourself passes by construction (your own role's
 * permissions are a subset of the permissions you hold), and a super admin
 * holding every permission passes for everyone.
 *
 * Manager path (no `staff:manage` needed): when the store setting
 * "Managers may reset staff passcodes" is ON (Settings → Security, admin
 * only, default OFF), a manager may reset passcodes for staff in their OWN
 * branch only — never for an admin/super admin, never cross-branch, and
 * never for anyone whose role can manage staff or roles. The route carries
 * no permission guard for this reason: this controller is the authority for
 * both paths, and the toggle is read from the Store on every call.
 *
 * Replacing `pinHash` is the invalidation: verifyPin compares against this
 * single hash, so the old passcode stops working the moment this saves.
 * There are no passcode sessions/tokens to revoke, and a passcode reset
 * does NOT bump `tokenVersion` — a PIN is not a JWT login, so resetting
 * one must not sign anyone out. A reset also clears any passcode-guessing
 * lockout (utils/pinLockout.js) — it is the recovery path for a locked
 * passcode. The response carries the public staff record (`hasPin: true`)
 * and never the PIN or its hash.
 */
export async function resetStaffPin(req, res) {
  try {
    const { staffId } = req.params;
    const { pin, confirmPin } = req.body;

    if (!isValidPin(pin)) {
      res.status(400).json({ error: PIN_FORMAT_ERROR });
      return;
    }

    if (pin !== confirmPin) {
      res.status(400).json({ error: 'Passcodes do not match' });
      return;
    }

    // Which authority is this caller resetting under? `staff:manage`
    // (admin path) or the manager toggle (manager path, checked below).
    // Anyone else is refused here, before any staff record is read.
    const hasStaffManage = callerPermissions(req).includes('staff:manage');
    const isManagerPath = !hasStaffManage && req.user?.role === 'manager';
    if (!hasStaffManage && !isManagerPath) {
      res.status(403).json({
        error: 'Insufficient permissions — requires staff:manage (you have ' +
          `${(callerPermissions(req).join(', ') || 'none')})`,
      });
      return;
    }
    if (isManagerPath && !(await managersMayResetPasscodes())) {
      res.status(403).json({
        error: 'Managers cannot reset passcodes — an admin must switch on "Managers may reset staff passcodes" in Settings → Security first',
      });
      return;
    }

    const staff = await Staff.findById(staffId);
    if (!staff) {
      res.status(404).json({ error: 'Staff not found' });
      return;
    }

    if (staff.role === BRANCH_ROLE_KEY) {
      res.status(403).json({ error: BRANCH_LOGIN_ERROR });
      return;
    }

    if (hasStaffManage) {
      const targetPermissions = await permissionsOfRole(staff.role);
      if (!isSubset(targetPermissions, callerPermissions(req))) {
        res.status(403).json({
          error: 'You cannot reset the passcode of a staff member whose role outranks yours',
        });
        return;
      }
    } else {
      // Manager path: own branch only, and never for anyone whose role
      // could manage staff/roles or is an admin account. A manager with
      // no branch assigned resets nobody (fail closed, never "everywhere").
      const targetPermissions = await permissionsOfRole(staff.role);
      const targetIsAdmin =
        ['super-admin', 'admin', 'administrator'].includes(staff.role) ||
        targetPermissions.includes('roles:manage') ||
        targetPermissions.includes('staff:manage');
      const ownBranch =
        req.user?.branchId &&
        staff.branchId &&
        String(staff.branchId) === String(req.user.branchId);
      if (targetIsAdmin || !ownBranch) {
        res.status(403).json({
          error: 'Managers can only reset passcodes for staff in their own branch, never for admins',
        });
        return;
      }
    }

    staff.pinHash = await bcrypt.hash(pin, 10);
    await staff.save();
    // Recovery path for a locked passcode: a fresh passcode starts unlocked.
    clearPinLockout(staff._id);
    await staff.populate('branchId', 'name type');

    await logActivity({
      req,
      branchId: staff.branchId?._id || staff.branchId,
      type: 'staff.passcode_reset',
      summary: `${req.user.name} set/reset the POS passcode for "${staff.name}"`,
      entityType: 'staff',
      entityId: staff._id,
      metadata: { name: staff.name },
    });

    const rolesMap = await getRolesMap();
    res.json({ success: true, staff: toPublicStaff(staff, rolesMap) });
  } catch (error) {
    respondWithError(res, error, { context: 'Reset staff PIN error', message: 'Failed to reset passcode' });
  }
}

export async function deleteStaff(req, res) {
  try {
    const { staffId } = req.params;

    const staff = await Staff.findById(staffId);
    if (!staff) {
      res.status(404).json({ error: 'Staff not found' });
      return;
    }

    if (staff.role === BRANCH_ROLE_KEY) {
      res.status(403).json({ error: BRANCH_LOGIN_ERROR });
      return;
    }

    if (String(req.user?.userId) === String(staff._id)) {
      res.status(403).json({ error: 'You cannot delete your own account' });
      return;
    }

    // Role ceiling: deleting someone more powerful than you is still
    // exercising authority over them.
    const targetPermissions = await permissionsOfRole(staff.role);
    if (!isSubset(targetPermissions, callerPermissions(req))) {
      res.status(403).json({
        error: 'You cannot delete a staff member whose role outranks yours',
      });
      return;
    }

    if (await isLastRolesManager(staff)) {
      res.status(409).json({ error: LAST_ADMIN_ERROR });
      return;
    }

    await Staff.findByIdAndDelete(staff._id);
    // A deleted manager stops managing: clear the link best-effort.
    await Branch.updateMany({ managerId: staff._id }, { $unset: { managerId: '' } }).catch(() => {});
    clearPinLockout(staff._id);

    await logActivity({
      req,
      branchId: staff.branchId,
      type: 'staff.deleted',
      summary: `${req.user.name} deleted staff member "${staff.name}" (${staff.role})`,
      entityType: 'staff',
      entityId: staff._id,
      metadata: { name: staff.name, role: staff.role },
    });

    res.json({ message: 'Staff deleted successfully' });
  } catch (error) {
    respondWithError(res, error, { context: 'Delete staff error', message: 'Failed to delete staff' });
  }
}

export async function verifyPin(req, res) {
  try {
    const { staffId, pin, branchId } = req.body;

    if (!staffId || !pin) {
      res.status(400).json({ error: 'Staff ID and PIN required' });
      return;
    }

    const staff = await Staff.findOne({ _id: staffId, status: 'active' });
    if (!staff) {
      res.status(404).json({ error: 'Staff not found' });
      return;
    }

    if (staff.role === BRANCH_ROLE_KEY) {
      res.status(403).json({ error: BRANCH_LOGIN_ERROR });
      return;
    }

    // When the till names its branch, only staff assigned to that branch
    // may be verified for a sale there (legacy null branch = head office).
    if (branchId) {
      const staffBranchId = staff.branchId
        ? String(staff.branchId)
        : String(await getHeadOfficeId());
      if (staffBranchId !== String(branchId)) {
        res.status(403).json({
          error: 'Only staff assigned to this branch can sell here — select a staff member of this branch',
        });
        return;
      }
    }

    if (!staff.pinHash) {
      res.status(400).json({ error: 'Staff has no PIN set' });
      return;
    }

    // Passcode guessing lockout (utils/pinLockout.js): 5 failures within
    // 15 minutes locks this staff member's passcode for 15 minutes, across
    // every till session. Checked before the compare so a locked passcode
    // refuses even the correct PIN until the lock expires or an admin
    // resets the passcode.
    const lock = pinLockStatus(staff._id);
    if (lock.locked) {
      res.set('Retry-After', String(lock.retryAfterSeconds));
      res.status(429).json({
        error: pinLockedMessage(lock.retryAfterSeconds),
        retryAfterSeconds: lock.retryAfterSeconds,
      });
      return;
    }

    const isValid = await bcrypt.compare(String(pin), staff.pinHash);
    if (!isValid) {
      const afterFailure = recordPinFailure(staff._id);
      if (afterFailure.locked) {
        res.set('Retry-After', String(afterFailure.retryAfterSeconds));
        res.status(429).json({
          error: pinLockedMessage(afterFailure.retryAfterSeconds),
          retryAfterSeconds: afterFailure.retryAfterSeconds,
        });
        return;
      }
      res.status(401).json({ error: 'Invalid PIN' });
      return;
    }
    recordPinSuccess(staff._id);

    const role = await getRoleByKey(staff.role);

    res.json({
      success: true,
      staff: {
        id: String(staff._id),
        name: staff.name,
        role: staff.role,
        roleName: role?.name ?? staff.role,
        permissions: role?.permissions ?? [],
      },
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Verify PIN error', message: 'Failed to verify PIN' });
  }
}

/**
 * Self-service passcode: a signed-in staff member sets their own POS passcode.
 *
 * Unlike updateStaff this deliberately requires no `staff:manage` permission —
 * the whole point is that any staff can secure their own account. If a passcode
 * already exists the current one must be supplied, so possession of a live
 * session alone is not enough to overwrite it. Someone who has forgotten theirs
 * goes through resetStaffPin instead: a `staff:manage` holder (including a
 * super admin resetting their own) sets a new one from Staff management.
 */
export async function setMyPin(req, res) {
  try {
    const { pin, currentPin, confirmPin } = req.body;

    if (!isValidPin(pin)) {
      res.status(400).json({ error: PIN_FORMAT_ERROR });
      return;
    }

    if (pin !== confirmPin) {
      res.status(400).json({ error: 'Passcodes do not match' });
      return;
    }

    const staff = await Staff.findById(req.user.userId);
    if (!staff) {
      res.status(404).json({ error: 'Staff not found' });
      return;
    }

    if (staff.role === BRANCH_ROLE_KEY) {
      res.status(403).json({ error: BRANCH_LOGIN_ERROR });
      return;
    }

    if (staff.pinHash) {
      if (!currentPin) {
        res.status(400).json({ error: 'Current passcode is required' });
        return;
      }
      // Same guessing lockout as verify-pin: this checks the same credential,
      // so it shares the counter (utils/pinLockout.js).
      const lock = pinLockStatus(staff._id);
      if (lock.locked) {
        res.set('Retry-After', String(lock.retryAfterSeconds));
        res.status(429).json({
          error: pinLockedMessage(lock.retryAfterSeconds),
          retryAfterSeconds: lock.retryAfterSeconds,
        });
        return;
      }
      const isCurrent = await bcrypt.compare(String(currentPin), staff.pinHash);
      if (!isCurrent) {
        const afterFailure = recordPinFailure(staff._id);
        if (afterFailure.locked) {
          res.set('Retry-After', String(afterFailure.retryAfterSeconds));
          res.status(429).json({
            error: pinLockedMessage(afterFailure.retryAfterSeconds),
            retryAfterSeconds: afterFailure.retryAfterSeconds,
          });
          return;
        }
        res.status(401).json({ error: 'Current passcode is incorrect' });
        return;
      }
      recordPinSuccess(staff._id);
    }

    staff.pinHash = await bcrypt.hash(pin, 10);
    await staff.save();
    clearPinLockout(staff._id);

    res.json({ success: true });
  } catch (error) {
    respondWithError(res, error, { context: 'Set my PIN error', message: 'Failed to update passcode' });
  }
}

/**
 * Self-service login password: a signed-in staff member changes the initial
 * password an admin assigned them. Requires the current password, so holding a
 * live session alone cannot be used to take over the account.
 */
export async function changeMyPassword(req, res) {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body;

    if (typeof newPassword !== 'string' || newPassword.length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters' });
      return;
    }

    if (newPassword !== confirmPassword) {
      res.status(400).json({ error: 'Passwords do not match' });
      return;
    }

    if (newPassword === currentPassword) {
      res.status(400).json({ error: 'New password must be different from the current one' });
      return;
    }

    const staff = await Staff.findById(req.user.userId);
    if (!staff) {
      res.status(404).json({ error: 'Staff not found' });
      return;
    }

    if (!staff.passwordHash) {
      res.status(400).json({ error: 'No password is set on this account' });
      return;
    }

    const isCurrent = await bcrypt.compare(currentPassword ?? '', staff.passwordHash);
    if (!isCurrent) {
      res.status(401).json({ error: 'Current password is incorrect' });
      return;
    }

    staff.passwordHash = await bcrypt.hash(newPassword, 10);
    // Changing the login password cancels every other session at once:
    // tokens issued before this change carry the old version and
    // authMiddleware rejects them. The caller's own token is revoked too —
    // the frontend signs in again with the new password.
    staff.tokenVersion = (staff.tokenVersion ?? 0) + 1;
    await staff.save();

    res.json({ success: true });
  } catch (error) {
    respondWithError(res, error, { context: 'Change my password error', message: 'Failed to update password' });
  }
}
