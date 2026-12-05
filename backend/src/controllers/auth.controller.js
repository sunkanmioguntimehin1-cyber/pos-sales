import bcrypt from 'bcryptjs';
import { Staff } from '../models/staff.model.js';
import { generateToken } from '../utils/jwt.js';
import { getRoleByKey } from '../services/role.service.js';
import { respondWithError } from '../utils/respondWithError.js';
import { createResetToken, hashResetToken } from '../utils/resetToken.js';
import { sendPasswordResetEmail } from '../utils/mailer.js';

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
      // Snapshot for display/debugging only: authMiddleware re-reads status,
      // role, branch and permissions from the database on every request, so
      // deactivation or a permission change applies immediately, not when
      // this 7-day token expires.
      permissions,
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

export async function forgotPassword(req, res) {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';

    if (!email) {
      res.status(400).json({ error: 'Email is required' });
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

    const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:3000')
      .split(',')[0]
      .trim()
      .replace(/\/$/, '');
    const resetUrl = `${frontendUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;

    try {
      await sendPasswordResetEmail({
        to: staffMember.email,
        name: staffMember.name,
        resetUrl,
      });
    } catch (mailError) {
      // Don't leave a valid reset token behind if delivery failed.
      staffMember.resetPasswordToken = undefined;
      staffMember.resetPasswordExpires = undefined;
      await staffMember.save();
      console.error('Password reset email failed:', mailError);
      res.status(500).json({ error: 'Could not send reset email. Please try again later.' });
      return;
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

    if (!token || !password) {
      res.status(400).json({ error: 'Token and new password are required' });
      return;
    }

    if (password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters' });
      return;
    }

    const hashedToken = hashResetToken(token);
    const staffMember = await Staff.findOne({
      resetPasswordToken: hashedToken,
      resetPasswordExpires: { $gt: new Date() },
    });

    if (!staffMember) {
      res.status(400).json({ error: 'Reset link is invalid or has expired' });
      return;
    }

    if (staffMember.status !== 'active') {
      res.status(403).json({ error: 'Account is inactive — contact your manager' });
      return;
    }

    staffMember.passwordHash = await bcrypt.hash(password, 10);
    staffMember.resetPasswordToken = undefined;
    staffMember.resetPasswordExpires = undefined;
    await staffMember.save();

    res.json({ message: 'Password reset successfully. You can now sign in.' });
  } catch (error) {
    respondWithError(res, error, {
      context: 'Reset password error',
      message: 'Could not reset password',
    });
  }
}
