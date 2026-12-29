import mongoose from 'mongoose';
import { verifyToken } from '../utils/jwt.js';
import { Staff } from '../models/staff.model.js';
import { getRoleByKey } from '../services/role.service.js';

/**
 * Authenticates the bearer token AND re-validates the account against the
 * database on every request.
 *
 * The JWT lives for 7 days and carries a snapshot of role/permissions from
 * login. Trusting that snapshot alone meant deactivating a staff member,
 * demoting them, or trimming their role's permissions had no effect until
 * the token expired — a fired cashier kept a working till login for a week.
 * So the token now only proves identity (userId); status, role, branch and
 * permissions are read fresh here, and an inactive or deleted account is
 * rejected immediately.
 *
 * Trade-off: two small indexed queries per authenticated request (staff by
 * _id, role by key) instead of a pure token check. For one shop with a
 * handful of tills that is negligible next to the queries the handlers
 * themselves run, and it buys prompt revocation with no cache to invalidate.
 * If this ever serves many shops, cache the role lookup briefly — but never
 * the staff status check, which is the revocation that matters.
 *
 * Token version: the JWT carries the `tokenVersion` it was issued at, and
 * every login-password change bumps the stored version (see the password
 * paths in auth/staff/branches controllers). A token whose version no longer
 * matches is rejected here, so a changed password signs out every other
 * session at once. Tokens issued before versioning existed carry no claim
 * and compare as version 0, which is the stored default for accounts whose
 * password has never been changed since — they keep working until the next
 * password change, exactly as intended.
 */
export async function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'No token provided' });
    return;
  }

  const token = authHeader.split(' ')[1];
  const claims = verifyToken(token);

  if (!claims?.userId || !mongoose.isValidObjectId(claims.userId)) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  try {
    const staffMember = await Staff.findById(claims.userId)
      .select('email name role status branchId tokenVersion')
      .lean();

    if (!staffMember) {
      res.status(401).json({ error: 'Account no longer exists' });
      return;
    }

    if (staffMember.status !== 'active') {
      res.status(401).json({ error: 'Account is inactive — contact your manager' });
      return;
    }

    // A password change since this token was issued bumps the stored
    // version; the token is from before the change and must not work.
    // Tokens issued before versioning carry no claim and compare as 0.
    if ((claims.tokenVersion ?? 0) !== (staffMember.tokenVersion ?? 0)) {
      res.status(401).json({ error: 'Your password changed — please sign in again' });
      return;
    }

    // A role key that has been deleted (delete is guarded, so this should
    // not happen) degrades to no permissions rather than a 500, matching
    // the login/getMe behaviour.
    const role = await getRoleByKey(staffMember.role);

    req.user = {
      userId: String(staffMember._id),
      email: staffMember.email || '',
      name: staffMember.name,
      role: staffMember.role,
      roleName: role?.name ?? staffMember.role,
      permissions: role?.permissions ?? [],
      // The branch this person is assigned to (null until backfilled to
      // head office) and whether their role is tied to it. createOrder uses
      // these with `pos:any-branch` to lock selling to the assigned branch.
      branchId: staffMember.branchId ? String(staffMember.branchId) : null,
      locationBound: role?.locationBound ?? true,
    };
    next();
  } catch (error) {
    // A database failure must not silently fall back to trusting the token
    // snapshot — that would reopen the stale-permission hole exactly when
    // nobody is watching. Fail closed.
    console.error('Auth re-validation error:', error);
    res.status(500).json({ error: 'Authentication check failed' });
  }
}

/**
 * Requires the signed-in user to hold every named permission.
 *
 * `req.user.permissions` is read fresh from the database by authMiddleware
 * on this very request, so a permission change takes effect on the next
 * request — not at the next login.
 */
export function requirePermission(...required) {
  return (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    const granted = req.user.permissions || [];
    const missing = required.filter((permission) => !granted.includes(permission));
    if (missing.length > 0) {
      const grantedStr = granted.length > 0 ? granted.join(', ') : 'none';
      res.status(403).json({
        error: `Insufficient permissions — requires ${required.join(', ')} (you have ${grantedStr})`,
      });
      return;
    }

    next();
  };
}

/**
 * Like requirePermission, but any ONE of the named permissions is enough.
 *
 * Used where two different jobs legitimately reach the same endpoint — e.g.
 * the staff list backs both the Staff screen (`staff:view`) and the POS
 * staff-attribution picker (`pos`, with contact fields stripped by the
 * controller for callers who only hold `pos`).
 */
export function requireAnyPermission(...anyOf) {
  return (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    const granted = req.user.permissions || [];
    if (!anyOf.some((permission) => granted.includes(permission))) {
      const grantedStr = granted.length > 0 ? granted.join(', ') : 'none';
      res.status(403).json({
        error: `Insufficient permissions — requires one of ${anyOf.join(', ')} (you have ${grantedStr})`,
      });
      return;
    }

    next();
  };
}

/**
 * Roles that may open the till (POS Terminal) and the attendance board:
 * the two system roles, the general admin (`administrator`), and the
 * shared branch login. Every other staff account — cashier, manager,
 * any custom role — is hidden from both screens whatever permissions
 * its role holds. The frontend rule lives in `canOpenTill`
 * (frontend/src/lib/auth/can.tsx) and mirrors this list.
 */
export const TILL_ATTENDANCE_ROLES = ['super-admin', 'admin', 'administrator', 'branch'];

export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: 'Insufficient permissions' });
      return;
    }

    next();
  };
}
