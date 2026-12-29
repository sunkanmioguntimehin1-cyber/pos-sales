import { Role } from '../models/role.model.js';
import { RoleDeleteRequest } from '../models/roleDeleteRequest.model.js';
import { Staff } from '../models/staff.model.js';
import { ALL_PERMISSIONS } from '../constants/permissions.js';
import { logActivity } from '../services/activity.service.js';
import { respondWithError } from '../utils/respondWithError.js';

/**
 * Super admin = the two immutable system roles (`super-admin` and the
 * legacy seeded `admin`), the same definition the branches, attendance
 * and activity controllers use. Deleting a role is super-admin only:
 * holding `roles:manage` (the Admin/Manager defaults) lets an admin create
 * and edit roles and *request* a deletion, but the delete itself — direct
 * or by approving a request — is the super admin's call.
 */
const SUPER_ADMIN_ROLES = ['super-admin', 'admin'];
const isSuperAdmin = (req) => SUPER_ADMIN_ROLES.includes(req.user?.role);

function toPublicRole(role, memberCount) {
  return {
    id: String(role._id),
    key: role.key,
    name: role.name,
    description: role.description,
    permissions: role.permissions,
    locationBound: role.locationBound,
    isSystem: role.isSystem,
    color: role.color,
    createdAt: role.createdAt,
    // When the role was last edited: the "New permissions" warning on the
    // Roles screen compares against ALL_PERMISSIONS, and this date tells
    // the admin how stale the role's set may be.
    updatedAt: role.updatedAt,
    memberCount,
  };
}

/** Validates a permission list and returns { bad } when it contains unknown keys. */
function invalidPermissions(permissions) {
  return (permissions || []).filter((permission) => !ALL_PERMISSIONS.includes(permission));
}

/**
 * The role ceiling, applied to role definitions as well as assignments:
 * a `roles:manage` holder who does not hold every permission must not be
 * able to mint a more powerful role — or edit their own role upwards — and
 * then step into it. Callers holding every permission pass by construction.
 */
function exceedsCallerCeiling(req, permissions) {
  const granted = req.user?.permissions || [];
  return (permissions || []).some((permission) => !granted.includes(permission));
}

export async function getRoles(req, res) {
  try {
    const roles = await Role.find().sort({ isSystem: -1, name: 1 }).lean();

    const counts = await Staff.aggregate([
      { $match: { role: { $exists: true, $ne: null } } },
      { $group: { _id: '$role', count: { $sum: 1 } } },
    ]);
    const byKey = new Map(counts.map((entry) => [entry._id, entry.count]));

    res.json({
      roles: roles.map((role) => toPublicRole(role, byKey.get(role.key) ?? 0)),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get roles error', message: 'Failed to get roles' });
  }
}

export async function getRole(req, res) {
  try {
    const { roleId } = req.params;

    const role = await Role.findById(roleId).lean();
    if (!role) {
      res.status(404).json({ error: 'Role not found' });
      return;
    }

    const memberCount = await Staff.countDocuments({ role: role.key });
    res.json({ role: toPublicRole(role, memberCount) });
  } catch (error) {
    respondWithError(res, error, { context: 'Get role error', message: 'Failed to get role' });
  }
}

export async function createRole(req, res) {
  try {
    const { key, name, description, permissions, locationBound, color } = req.body;

    if (!key || !name) {
      res.status(400).json({ error: 'Role key and name are required' });
      return;
    }

    const bad = invalidPermissions(permissions);
    if (bad.length > 0) {
      res.status(400).json({ error: `Unknown permission${bad.length === 1 ? '' : 's'}: ${bad.join(', ')}` });
      return;
    }

    if (exceedsCallerCeiling(req, permissions)) {
      res.status(403).json({
        error: 'You cannot create a role with permissions you do not hold yourself',
      });
      return;
    }

    const normalizedKey = key.trim().toLowerCase();
    const existing = await Role.findOne({ key: normalizedKey });
    if (existing) {
      res.status(409).json({ error: `A role with the key "${normalizedKey}" already exists` });
      return;
    }

    const role = await Role.create({
      key: normalizedKey,
      name: name.trim(),
      description,
      permissions: permissions || [],
      locationBound: locationBound !== false,
      color,
    });

    res.status(201).json({ role: toPublicRole(role, 0) });
  } catch (error) {
    respondWithError(res, error, { context: 'Create role error', message: 'Failed to create role' });
  }
}

export async function updateRole(req, res) {
  try {
    const { roleId } = req.params;
    const { key, name, description, permissions, locationBound, color } = req.body;

    const role = await Role.findById(roleId);
    if (!role) {
      res.status(404).json({ error: 'Role not found' });
      return;
    }

    // The built-in Admin role is what guarantees the store can never end up
    // with nobody able to administer it, so its identity, permission set and
    // location binding are locked. Cosmetic fields stay editable.
    if (role.isSystem && (key !== undefined || permissions !== undefined || locationBound !== undefined)) {
      res.status(400).json({ error: 'The system Admin role cannot have its identity, permissions or location binding changed' });
      return;
    }

    const bad = invalidPermissions(permissions);
    if (bad.length > 0) {
      res.status(400).json({ error: `Unknown permission${bad.length === 1 ? '' : 's'}: ${bad.join(', ')}` });
      return;
    }

    if (permissions !== undefined && exceedsCallerCeiling(req, permissions)) {
      res.status(403).json({
        error: 'You cannot grant a role permissions you do not hold yourself',
      });
      return;
    }

    // Last-admin guard, role-definition edition: stripping `roles:manage`
    // from a role must not strand the store with nobody holding it. (System
    // roles are immutable above, so this only bites custom roles.)
    if (
      permissions !== undefined &&
      role.permissions.includes('roles:manage') &&
      !permissions.includes('roles:manage')
    ) {
      const otherManagerRoles = await Role.find(
        { permissions: 'roles:manage', _id: { $ne: role._id } },
        { key: 1 }
      ).lean();
      const otherHolders = await Staff.countDocuments({
        role: { $in: otherManagerRoles.map((other) => other.key) },
        status: 'active',
      });
      if (otherHolders === 0) {
        res.status(409).json({
          error:
            'This role holds the last active users who can manage roles — ' +
            'assign that permission to someone else first',
        });
        return;
      }
    }

    if (key !== undefined) {
      const normalizedKey = key.trim().toLowerCase();
      const existing = await Role.findOne({ key: normalizedKey, _id: { $ne: role._id } });
      if (existing) {
        res.status(409).json({ error: `A role with the key "${normalizedKey}" already exists` });
        return;
      }
      role.key = normalizedKey;
    }
    if (name !== undefined) role.name = name.trim();
    if (description !== undefined) role.description = description;
    if (permissions !== undefined) {
      // A changed permission set makes this role admin-owned: boot-time
      // top-ups and the untouched-default migration must never re-add a
      // permission the admin removed (or undo one they added), even if the
      // new set happens to match a historical default. Saving the same set
      // unchanged does not flag the role.
      const changed =
        role.permissions.length !== permissions.length ||
        permissions.some((permission) => !role.permissions.includes(permission));
      if (changed) role.permissionsCustomised = true;
      role.permissions = permissions;
    }
    if (locationBound !== undefined) role.locationBound = Boolean(locationBound);
    if (color !== undefined) role.color = color;

    await role.save();

    const memberCount = await Staff.countDocuments({ role: role.key });
    res.json({ role: toPublicRole(role.toObject(), memberCount) });
  } catch (error) {
    respondWithError(res, error, { context: 'Update role error', message: 'Failed to update role' });
  }
}

/**
 * The guards every role deletion passes, however it was triggered (super
 * admin deleting directly, or approving an admin's request). Returns an
 * { status, error } refusal, or null when the role may be deleted. The
 * in-use check runs at deletion time, never only at request time: staff
 * may be assigned to — or reassigned away from — the role while a request
 * is waiting.
 */
async function roleDeletionRefusal(role) {
  if (role.isSystem) {
    return { status: 400, error: 'Cannot delete a system role' };
  }

  // Removing a role that is still assigned would leave staff pointing at a
  // key nobody has permissions for — invisible on every POS and locked out of
  // the store until someone re-files them manually.
  const inUse = await Staff.countDocuments({ role: role.key });
  if (inUse > 0) {
    return {
      status: 409,
      error: `${role.name} is assigned to ${inUse} staff member${inUse === 1 ? '' : 's'}. Reassign them first.`,
    };
  }

  return null;
}

export async function deleteRole(req, res) {
  try {
    // Super-admin only, enforced here as well as by the route's
    // `roles:manage`: an admin holding that permission gets a 403 and
    // must request the deletion instead (see createRoleDeleteRequest).
    if (!isSuperAdmin(req)) {
      res.status(403).json({
        error: 'Only a super admin can delete a role. Request the deletion and a super admin will review it.',
      });
      return;
    }

    const { roleId } = req.params;

    const role = await Role.findById(roleId);
    if (!role) {
      res.status(404).json({ error: 'Role not found' });
      return;
    }

    const refusal = await roleDeletionRefusal(role);
    if (refusal) {
      res.status(refusal.status).json({ error: refusal.error });
      return;
    }

    await Role.findByIdAndDelete(roleId);

    // A pending request for this role is answered by the deletion itself:
    // close it as approved so the requester sees the outcome instead of a
    // request that waits forever for a role that no longer exists.
    const resolved = await RoleDeleteRequest.updateMany(
      { roleId: role._id, status: 'pending' },
      {
        status: 'approved',
        reviewedBy: req.user.userId,
        reviewedByName: req.user.name,
        reviewNote: 'Role deleted directly by a super admin',
        reviewedAt: new Date(),
      }
    );

    await logActivity({
      req,
      type: 'role.deleted',
      summary: `Deleted role "${role.name}"`,
      entityType: 'role',
      entityId: role._id,
      entityRef: role.key,
      metadata: { roleName: role.name, pendingRequestsResolved: resolved.modifiedCount },
    });

    res.json({ message: 'Role deleted successfully' });
  } catch (error) {
    respondWithError(res, error, { context: 'Delete role error', message: 'Failed to delete role' });
  }
}

function toPublicDeleteRequest(request, memberCount) {
  return {
    id: String(request._id),
    roleId: String(request.roleId),
    roleKey: request.roleKey,
    roleName: request.roleName,
    requestedBy: String(request.requestedBy),
    requestedByName: request.requestedByName,
    reason: request.reason,
    status: request.status,
    reviewedBy: request.reviewedBy ? String(request.reviewedBy) : undefined,
    reviewedByName: request.reviewedByName,
    reviewNote: request.reviewNote,
    reviewedAt: request.reviewedAt,
    // Live assignment count (when the role still exists) so a super admin
    // can see whether approval would currently be blocked as in-use.
    memberCount,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
  };
}

/**
 * The delete-request queue. A super admin sees every request (pending
 * first — that is their work list); an admin sees only their own, which is
 * how they learn the outcome. Both need `roles:manage` (the route).
 */
export async function getRoleDeleteRequests(req, res) {
  try {
    const { status } = req.query;
    if (status !== undefined && !['pending', 'approved', 'rejected'].includes(status)) {
      res.status(400).json({ error: 'status must be pending, approved or rejected' });
      return;
    }

    const filter = {};
    if (!isSuperAdmin(req)) filter.requestedBy = req.user.userId;
    if (status) filter.status = status;

    const requests = await RoleDeleteRequest.find(filter)
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    // Pending first for the reviewer; newest first within each status.
    const rank = { pending: 0, approved: 1, rejected: 1 };
    requests.sort((a, b) => rank[a.status] - rank[b.status]);

    const counts = await Staff.aggregate([
      { $match: { role: { $in: [...new Set(requests.map((request) => request.roleKey))] } } },
      { $group: { _id: '$role', count: { $sum: 1 } } },
    ]);
    const byKey = new Map(counts.map((entry) => [entry._id, entry.count]));

    res.json({
      requests: requests.map((request) =>
        toPublicDeleteRequest(request, byKey.get(request.roleKey) ?? 0)
      ),
      pendingCount: requests.filter((request) => request.status === 'pending').length,
    });
  } catch (error) {
    respondWithError(res, error, {
      context: 'Get role delete requests error',
      message: 'Failed to get role delete requests',
    });
  }
}

/**
 * An admin asking a super admin to delete a role. The role may still be
 * in use — reassignment can happen while the request waits, and approval
 * re-checks — but a system role can never be requested, and a role can
 * have only one pending request at a time.
 */
export async function createRoleDeleteRequest(req, res) {
  try {
    if (isSuperAdmin(req)) {
      res.status(400).json({ error: 'A super admin deletes roles directly — no request needed' });
      return;
    }

    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!reason) {
      res.status(400).json({ error: 'Give a reason for deleting this role' });
      return;
    }
    if (reason.length > 500) {
      res.status(400).json({ error: 'Reason must be 500 characters or fewer' });
      return;
    }

    const role = await Role.findById(req.params.roleId);
    if (!role) {
      res.status(404).json({ error: 'Role not found' });
      return;
    }
    if (role.isSystem) {
      res.status(400).json({ error: 'Built-in roles cannot be deleted' });
      return;
    }

    const pending = await RoleDeleteRequest.findOne({ roleId: role._id, status: 'pending' }).lean();
    if (pending) {
      res.status(409).json({
        error: `A delete request for ${role.name} is already waiting for a super admin`,
      });
      return;
    }

    let request;
    try {
      request = await RoleDeleteRequest.create({
        roleId: role._id,
        roleKey: role.key,
        roleName: role.name,
        requestedBy: req.user.userId,
        requestedByName: req.user.name,
        reason,
      });
    } catch (error) {
      // The partial unique index caught a race with another admin's request.
      if (error?.code === 11000) {
        res.status(409).json({
          error: `A delete request for ${role.name} is already waiting for a super admin`,
        });
        return;
      }
      throw error;
    }

    const memberCount = await Staff.countDocuments({ role: role.key });

    await logActivity({
      req,
      type: 'role.delete_requested',
      summary: `Requested deletion of role "${role.name}"`,
      entityType: 'roleDeleteRequest',
      entityId: request._id,
      entityRef: role.key,
      metadata: { roleName: role.name, reason, memberCount },
    });

    res.status(201).json({ request: toPublicDeleteRequest(request.toObject(), memberCount) });
  } catch (error) {
    respondWithError(res, error, {
      context: 'Create role delete request error',
      message: 'Failed to request role deletion',
    });
  }
}

/** Loads a still-pending request for review, or answers the refusal. */
async function pendingRequestOrRefuse(req, res) {
  const request = await RoleDeleteRequest.findById(req.params.requestId);
  if (!request) {
    res.status(404).json({ error: 'Delete request not found' });
    return null;
  }
  if (request.status !== 'pending') {
    res.status(409).json({ error: `This request was already ${request.status}` });
    return null;
  }
  return request;
}

function reviewNoteFrom(req) {
  const note = req.body?.reviewNote ?? req.body?.reason;
  return typeof note === 'string' ? note.trim() : '';
}

/**
 * Super admin approves: the role is deleted under the same guards as a
 * direct delete, re-checked now. If the role is in use the approval is
 * refused with the reason and the request stays pending, so it can be
 * approved once the staff are reassigned (or rejected instead).
 */
export async function approveRoleDeleteRequest(req, res) {
  try {
    if (!isSuperAdmin(req)) {
      res.status(403).json({ error: 'Only a super admin can approve a role deletion' });
      return;
    }

    const reviewNote = reviewNoteFrom(req);
    if (reviewNote.length > 500) {
      res.status(400).json({ error: 'Review note must be 500 characters or fewer' });
      return;
    }

    const request = await pendingRequestOrRefuse(req, res);
    if (!request) return;

    const role = await Role.findById(request.roleId);
    if (role) {
      const refusal = await roleDeletionRefusal(role);
      if (refusal) {
        res.status(refusal.status).json({ error: refusal.error });
        return;
      }
      await Role.findByIdAndDelete(role._id);
    }
    // No role: it was already deleted, so the request's goal is met and
    // approving simply closes the record.

    request.status = 'approved';
    request.reviewedBy = req.user.userId;
    request.reviewedByName = req.user.name;
    request.reviewNote = reviewNote || (role ? undefined : 'Role was already deleted');
    request.reviewedAt = new Date();
    await request.save();

    await logActivity({
      req,
      type: 'role.delete_approved',
      summary: `Approved deletion of role "${request.roleName}" requested by ${request.requestedByName || 'an admin'}`,
      entityType: 'roleDeleteRequest',
      entityId: request._id,
      entityRef: request.roleKey,
      metadata: { roleName: request.roleName, requestedBy: String(request.requestedBy), reviewNote: reviewNote || undefined },
    });
    if (role) {
      await logActivity({
        req,
        type: 'role.deleted',
        summary: `Deleted role "${role.name}" (approved delete request)`,
        entityType: 'role',
        entityId: role._id,
        entityRef: role.key,
        metadata: { roleName: role.name, deleteRequestId: String(request._id) },
      });
    }

    res.json({ request: toPublicDeleteRequest(request.toObject(), 0), message: 'Role deleted' });
  } catch (error) {
    respondWithError(res, error, {
      context: 'Approve role delete request error',
      message: 'Failed to approve role deletion',
    });
  }
}

/** Super admin rejects, with a reason the requester sees. The role stays. */
export async function rejectRoleDeleteRequest(req, res) {
  try {
    if (!isSuperAdmin(req)) {
      res.status(403).json({ error: 'Only a super admin can reject a role deletion' });
      return;
    }

    const reviewNote = reviewNoteFrom(req);
    if (!reviewNote) {
      res.status(400).json({ error: 'Give a reason for rejecting this request' });
      return;
    }
    if (reviewNote.length > 500) {
      res.status(400).json({ error: 'Reason must be 500 characters or fewer' });
      return;
    }

    const request = await pendingRequestOrRefuse(req, res);
    if (!request) return;

    request.status = 'rejected';
    request.reviewedBy = req.user.userId;
    request.reviewedByName = req.user.name;
    request.reviewNote = reviewNote;
    request.reviewedAt = new Date();
    await request.save();

    await logActivity({
      req,
      type: 'role.delete_rejected',
      summary: `Rejected deletion of role "${request.roleName}" requested by ${request.requestedByName || 'an admin'}`,
      entityType: 'roleDeleteRequest',
      entityId: request._id,
      entityRef: request.roleKey,
      metadata: { roleName: request.roleName, requestedBy: String(request.requestedBy), reviewNote },
    });

    const memberCount = await Staff.countDocuments({ role: request.roleKey });
    res.json({ request: toPublicDeleteRequest(request.toObject(), memberCount) });
  } catch (error) {
    respondWithError(res, error, {
      context: 'Reject role delete request error',
      message: 'Failed to reject role deletion',
    });
  }
}