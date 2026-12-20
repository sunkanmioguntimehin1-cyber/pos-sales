import bcrypt from 'bcryptjs';
import { Staff } from '../models/staff.model.js';
import { generateToken } from '../utils/jwt.js';
import { getRoleByKey } from '../services/role.service.js';
import { respondWithError } from '../utils/respondWithError.js';
import { createResetToken, hashResetToken } from '../utils/resetToken.js';
import { isEmailConfigured, sendPasswordResetEmail } from '../utils/mailer.js';
import { logActivity } from '../services/activity.service.js';

/** Attach the role the token itself could not hold (display name + permissions) onto a user payload. */
async function withRoleDetails(user) {
  // A staff record whose role key has been deleted (shouldn't happen — delete
  // is guarded) must still authenticate, so degrade to no permissions rather
  // than a hard 500.
  const role = await getRoleByKey(user.role);
  return {
    ...user,
    roleName: role?.name ?? user.role,
    permissions: role?.permissions ?? [],
    // Whether the role is tied to the staff member's assigned branch. The
    // POS combines this with `pos:any-branch` to lock the location switcher.
    locationBound: role?.locationBound ?? true,
  };
}

export async function login(req, res) {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }

    const staffMember = await Staff.findOne({ email: email.toLowerCase() });
    if (!staffMember) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    const isValid = await bcrypt.compare(password, staffMember.passwordHash || '');
    if (!isValid) {
      res.status(401).json({ error: 'Invalid credentials' });
      return;
    }

    // Checked only after the password proves identity, so the response does
    // not reveal account status to someone guessing passwords. An inactive
    // account must not get a fresh 7-day token.
    if (staffMember.status !== 'active') {
      res.status(403).json({ error: 'Account is inactive — contact your manager' });
      return;
    }

    const role = await getRoleByKey(staffMember.role);
    const permissions = role?.permissions ?? [];

    const token = generateToken({
      userId: staffMember._id.toString(),
      email: staffMember.email || '',
      name: staffMember.name,
      role: staffMember.role,
      // Token version at issue time: authMiddleware rejects this token the
      // moment a password change bumps the stored version, so a changed
      // password cancels existing logins instead of leaving them valid
      // for the token's remaining 7 days.
      tokenVersion: staffMember.tokenVersion ?? 0,
      // Snapshot for display/debugging only: authMiddleware re-reads status,
      // role, branch and permissions from the database on every request, so
      // deactivation or a permission change applies immediately, not when
      // this 7-day token expires.
      permissions,
    });

    // Activity log: who signed in (branch logins included — the branch
    // opening its till is exactly what the super admin wants to see).
    // Never the password; logActivity also strips credential-shaped keys.
    await logActivity({
      actorId: staffMember._id,
      actorName: staffMember.name,
      actorRole: staffMember.role,
      branchId: staffMember.branchId,
      type: 'auth.login',
      summary: `${staffMember.name} signed in`,
      entityType: 'staff',
      entityId: staffMember._id,
    });

    res.json({
      token,
      user: {
        id: staffMember._id,
        email: staffMember.email,
        name: staffMember.name,
        role: staffMember.role,
        roleName: role?.name ?? staffMember.role,
        permissions,
        branchId: staffMember.branchId ? String(staffMember.branchId) : null,
        locationBound: role?.locationBound ?? true,
        hasPin: Boolean(staffMember.pinHash),
      },
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Login error', message: 'Login failed' });
  }
}

export async function getMe(req, res) {
  try {
    if (!req.user) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }

    // Return the same shape as /login so the client can hydrate its store
    // without a second normalisation step.
    const staffMember = await Staff.findById(req.user.userId);

    if (!staffMember) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    // authMiddleware already rejects inactive accounts; this keeps getMe
    // correct even if it is ever mounted without that middleware.
    if (staffMember.status !== 'active') {
      res.status(403).json({ error: 'Account is inactive — contact your manager' });
      return;
    }

    const baseUser = {
      id: String(staffMember._id),
      email: staffMember.email,
      name: staffMember.name,
      role: staffMember.role,
      branchId: staffMember.branchId ? String(staffMember.branchId) : null,
      hasPin: Boolean(staffMember.pinHash),
    };
    const user = await withRoleDetails(baseUser);

    res.json({ user });
  } catch (error) {
    respondWithError(res, error, { context: 'Get me error', message: 'Failed to get user' });
  }
}

const FORGOT_PASSWORD_MESSAGE =
  'If an account exists for that email, a reset link has been sent.';

/**
 * The public frontend origin reset links point at. FRONTEND_URL may be a
 * comma-separated CORS list; the first entry is the canonical app origin.
 * Validated as a real http(s) URL so a malformed value cannot produce a
 * broken or attacker-shaped link. Outside production a missing/invalid
 * value falls back to the local dev frontend; in production it is an error
 * (fail honestly rather than emailing a localhost link to staff).
 */
function frontendOrigin() {
  const raw = (process.env.FRONTEND_URL || '').split(',')[0].trim().replace(/\/$/, '');
  if (raw) {
    try {
      const url = new URL(raw);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
    } catch { /* fall through */ }
  }
  if (process.env.NODE_ENV === 'production') return null;
  return 'http://localhost:3000';
}

export async function forgotPassword(req, res) {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';

    if (!email) {
      res.status(400).json({ error: 'Email is required' });
      return;
    }

    // Configuration is checked before any account lookup, so this response
    // is identical for known and unknown emails (no enumeration), and a
    // production deploy without Resend says so instead of faking a send.
    // In development without a key the mailer logs the link to the server
    // console instead (see mailer.js), so the flow stays testable.
    if (!isEmailConfigured() && process.env.NODE_ENV === 'production') {
      res.status(503).json({
        error: 'Password reset email is not set up on the server yet. Please contact your manager.',
      });
      return;
    }
    const origin = frontendOrigin();
    if (!origin) {
      console.error('FRONTEND_URL is missing or invalid; cannot build a password reset link.');
      res.status(503).json({
        error: 'Password reset email is not set up on the server yet. Please contact your manager.',
      });
      return;
    }

    const staffMember = await Staff.findOne({ email });

    // Always return the same message to avoid revealing which emails exist.
    if (!staffMember || staffMember.status !== 'active') {
      res.json({ message: FORGOT_PASSWORD_MESSAGE });
      return;
    }

    const { rawToken, hashedToken, expiresAt } = createResetToken();
    staffMember.resetPasswordToken = hashedToken;
    staffMember.resetPasswordExpires = expiresAt;
    await staffMember.save();

    const resetUrl = `${origin}/reset-password?token=${encodeURIComponent(rawToken)}`;

    try {
      await sendPasswordResetEmail({
        to: staffMember.email,
        name: staffMember.name,
        resetUrl,
      });
    } catch (mailError) {
      // Delivery failed: the token must not stay usable. Clear only the
      // token we just issued (a newer request may have replaced it).
      await Staff.updateOne(
        { _id: staffMember._id, resetPasswordToken: hashedToken },
        { $unset: { resetPasswordToken: '', resetPasswordExpires: '' } }
      );
      console.error('Password reset email failed:', mailError.message);
      // Still the generic message: a delivery failure must not reveal that
      // this email has an account.
    }

    res.json({ message: FORGOT_PASSWORD_MESSAGE });
  } catch (error) {
    respondWithError(res, error, {
      context: 'Forgot password error',
      message: 'Could not process password reset request',
    });
  }
}

export async function verifyResetToken(req, res) {
  try {
    const token = typeof req.query?.token === 'string' ? req.query.token : '';
    if (!token) {
      res.json({ valid: false, error: 'Reset token is required' });
      return;
    }

    const hashedToken = hashResetToken(token);
    const staffMember = await Staff.findOne({
      resetPasswordToken: hashedToken,
      resetPasswordExpires: { $gt: new Date() },
      status: 'active',
    }).select('_id');

    if (!staffMember) {
      res.json({ valid: false, error: 'Reset link is invalid or has expired' });
      return;
    }

    res.json({ valid: true });
  } catch (error) {
    respondWithError(res, error, {
      context: 'Verify reset token error',
      message: 'Could not verify reset link',
    });
  }
}

export async function resetPassword(req, res) {
  try {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const confirmPassword = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';

    if (!token || !password) {
      res.status(400).json({ error: 'Token and new password are required' });
      return;
    }

    // Same minimum as staff creation / admin password change (6 characters).
    if (password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters' });
      return;
    }

    if (password !== confirmPassword) {
      res.status(400).json({ error: 'Passwords do not match' });
      return;
    }

    const hashedToken = hashResetToken(token);
    const passwordHash = await bcrypt.hash(password, 10);

    // Claim the token atomically: the filter pins the exact token hash,
    // expiry and active status, and the same update sets the new password
    // and unsets the token. Of two concurrent resets with one link, exactly
    // one matches and succeeds; the other finds no token and is rejected.
    // Single-use is therefore enforced by the database, not by timing.
    // The token version is bumped in the same write, so every JWT issued
    // before this reset stops working (see authMiddleware).
    const updated = await Staff.findOneAndUpdate(
      {
        resetPasswordToken: hashedToken,
        resetPasswordExpires: { $gt: new Date() },
        status: 'active',
      },
      {
        $set: { passwordHash },
        $inc: { tokenVersion: 1 },
        $unset: { resetPasswordToken: '', resetPasswordExpires: '' },
      },
      { new: true }
    ).select('_id');

    if (!updated) {
      // Invalid, expired, already used, or the account is inactive. If a
      // token row still exists for an inactive account, clear it so it can
      // never become usable if the account is reactivated later.
      await Staff.updateOne(
        { resetPasswordToken: hashedToken, status: { $ne: 'active' } },
        { $unset: { resetPasswordToken: '', resetPasswordExpires: '' } }
      );
      res.status(400).json({ error: 'Reset link is invalid or has expired' });
      return;
    }

    res.json({ message: 'Password reset successfully. You can now sign in.' });
  } catch (error) {
    respondWithError(res, error, {
      context: 'Reset password error',
      message: 'Could not reset password',
    });
  }
}
