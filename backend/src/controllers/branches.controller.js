import bcrypt from 'bcryptjs';
import { Branch } from '../models/branch.model.js';
import { Stock } from '../models/stock.model.js';
import { Staff } from '../models/staff.model.js';
import { Order } from '../models/order.model.js';
import { Product } from '../models/product.model.js';
import { StockTransfer } from '../models/stockTransfer.model.js';
import { ensureHeadOffice } from '../services/stock.service.js';
import { ensureRoles, getRoleByKey } from '../services/role.service.js';
import { respondWithError } from '../utils/respondWithError.js';
import { logActivity } from '../services/activity.service.js';

/**
 * A branch login is an ordinary Staff account with role `branch` whose
 * `branchId` is the branch — it reuses staff auth and forgot-password
 * rather than a parallel credential store. It has NO POS passcode and is
 * never the seller of record: only staff assigned to that branch sell. The linkage is
 * therefore (role === 'branch' AND branchId === branch). If data ever holds
 * more than one such account for a branch (e.g. one created by hand on the
 * Staff screen), the earliest-created is the branch login and the rest are
 * left untouched.
 */
const BRANCH_ROLE_KEY = 'branch';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Same minimum as staff creation / password reset. */
const MIN_PASSWORD_LENGTH = 6;

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

/**
 * The public shape of a branch login. Never includes the password/PIN hash.
 * Login emails are only handed to the super admin: `branches:view`
 * is held by cashiers and branch logins themselves, and a login email is a
 * credential identifier, not location information.
 */
function toLoginInfo(staff) {
  if (!staff) return null;
  return {
    staffId: String(staff._id),
    email: staff.email ?? null,
    status: staff.status,
    enabled: staff.status === 'active',
  };
}

/**
 * Only a super admin may create, edit or delete a branch — editing a branch
 * includes managing its login credentials, so `branches:manage` alone (held
 * by Manager / Mid Admin / Admin defaults) is not enough. The two immutable
 * system roles are the super admins: `super-admin` and the legacy seeded
 * `admin` (System Admin), both holding every permission.
 */
const SUPER_ADMIN_ROLES = ['super-admin', 'admin'];
function isSuperAdmin(req) {
  return SUPER_ADMIN_ROLES.includes(req.user?.role);
}
function requireSuperAdmin(req, res) {
  if (isSuperAdmin(req)) return true;
  res.status(403).json({
    error: 'Only the super admin can add, edit or delete branches and branch logins',
  });
  return false;
}

function canSeeLogin(req) {
  // A login email is a credential identifier and only the super admin can
  // act on it, so only they are shown it.
  return isSuperAdmin(req);
}

/** Earliest branch-role staff account per branch id, in one query. */
async function findBranchLogins(branchIds) {
  const logins = new Map();
  if (branchIds.length === 0) return logins;
  const staff = await Staff.find({ role: BRANCH_ROLE_KEY, branchId: { $in: branchIds } })
    .select('email status branchId createdAt')
    .sort({ createdAt: 1, _id: 1 })
    .lean();
  for (const member of staff) {
    const key = String(member.branchId);
    if (!logins.has(key)) logins.set(key, member);
  }
  return logins;
}

async function findBranchLogin(branchId) {
  return Staff.findOne({ role: BRANCH_ROLE_KEY, branchId })
    .sort({ createdAt: 1, _id: 1 });
}

/** Attach `login` to a branch document/plain object for the response. */
/**
 * Branch manager, resolved from the linked staff record when the query
 * populated `managerId` (name only): `managerId` is the staff id (or
 * null), `managerName` the linked staff member's name (or null — the
 * client falls back to the legacy free-text `manager` string). The id
 * and name are branch facts, safe for every branch viewer.
 */
function withManager(plain) {
  const ref = plain.managerId;
  if (ref && typeof ref === 'object') {
    plain.managerId = String(ref._id);
    plain.managerName = ref.name ?? null;
  } else if (ref) {
    plain.managerId = String(ref);
    plain.managerName = plain.managerName ?? null;
  } else {
    plain.managerId = null;
    plain.managerName = null;
  }
  return plain;
}

function withLogin(branch, loginStaff, req) {
  const plain = typeof branch.toObject === 'function' ? branch.toObject() : { ...branch };
  plain.login = canSeeLogin(req) ? toLoginInfo(loginStaff) : null;
  return withManager(plain);
}

/**
 * Validates a requested branch login and resolves the Branch role, without
 * writing anything — callers validate first so a bad login never leaves a
 * half-created branch (or a renamed branch with an unchanged login) behind.
 *
 * `existing` is the branch's current login staff doc, or null when the login
 * is being created. Returns `{ error, status }` or
 * `{ email, password, enabled }` where `email`/`password` are undefined when
 * unchanged/not supplied and `enabled` is undefined when not supplied.
 */
async function validateLoginRequest(req, login, existing) {
  if (!login || typeof login !== 'object' || Array.isArray(login)) {
    return { error: 'Branch login must be an object with email and password', status: 400 };
  }

  const email = login.email === undefined ? undefined : normalizeEmail(login.email);
  const password =
    login.password === undefined || login.password === '' ? undefined : login.password;
  const enabled = login.enabled === undefined ? undefined : login.enabled;

  if (enabled !== undefined && typeof enabled !== 'boolean') {
    return { error: 'Branch login enabled must be true or false', status: 400 };
  }

  if (!existing) {
    // Creating a login: both halves of the credential are required.
    if (!email) return { error: 'Branch login email is required', status: 400 };
    if (!password) return { error: 'Branch login password is required', status: 400 };
  } else if (email !== undefined && !email) {
    return { error: 'Branch login email cannot be empty', status: 400 };
  }

  if (email !== undefined && !EMAIL_PATTERN.test(email)) {
    return { error: 'Branch login email is not a valid email address', status: 400 };
  }

  if (password !== undefined) {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
      return {
        error: `Branch login password must be at least ${MIN_PASSWORD_LENGTH} characters`,
        status: 400,
      };
    }
    // The form sends both halves; a direct API call cannot skip the check.
    if (password !== login.confirmPassword) {
      return { error: 'Branch login passwords do not match', status: 400 };
    }
  }

  if (email !== undefined && email !== existing?.email) {
    const duplicate = await Staff.findOne({ email }).select('_id').lean();
    if (duplicate && String(duplicate._id) !== String(existing?._id)) {
      return { error: 'That email is already in use by another account', status: 409 };
    }
  }

  // The Branch role is seeded on boot; seed on demand too so a database that
  // predates the role (or had it deleted) still gets a working login.
  let role = await getRoleByKey(BRANCH_ROLE_KEY);
  if (!role) {
    await ensureRoles();
    role = await getRoleByKey(BRANCH_ROLE_KEY);
  }
  if (!role) {
    return { error: 'The Branch Login role is not available', status: 500 };
  }

  // Role ceiling, same as staff creation: creating/resetting a branch login
  // hands out the Branch role's permissions, so the caller must hold them.
  // (Every default `branches:manage` holder does; a custom role might not.)
  const callerPermissions = req.user?.permissions || [];
  if (!(role.permissions ?? []).every((permission) => callerPermissions.includes(permission))) {
    return {
      error: 'You cannot create a branch login with permissions you do not hold yourself',
      status: 403,
    };
  }

  return { email, password, enabled };
}

export async function getBranches(req, res) {
  try {
    // Never hand back an empty list: the POS and the transfer form both assume
    // a location exists to sell from / ship out of.
    await ensureHeadOffice();

    // Head office first so the location switcher and the POS default agree.
    const branches = await Branch.find()
      .populate('managerId', 'name')
      .sort({ type: 1, isDefault: -1, name: 1 });
    const logins = canSeeLogin(req)
      ? await findBranchLogins(branches.map((branch) => branch._id))
      : new Map();
    res.json({
      branches: branches.map((branch) => withLogin(branch, logins.get(String(branch._id)), req)),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get branches error', message: 'Failed to get branches' });
  }
}

export async function getBranch(req, res) {
  try {
    const { branchId } = req.params;

    const branch = await Branch.findById(branchId).populate('managerId', 'name');

    if (!branch) {
      res.status(404).json({ error: 'Branch not found' });
      return;
    }

    const login = canSeeLogin(req) ? await findBranchLogin(branch._id) : null;
    res.json({ branch: withLogin(branch, login, req) });
  } catch (error) {
    respondWithError(res, error, { context: 'Get branch error', message: 'Failed to get branch' });
  }
}

export async function createBranch(req, res) {
  try {
    if (!requireSuperAdmin(req, res)) return;
    const { name, address, phone, status, manager, login } = req.body;

    if (!name || typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'Name is required' });
      return;
    }

    // Validate the login (email shape, password length, duplicate email, role
    // ceiling) BEFORE creating the branch, so a rejected login leaves no
    // orphan branch behind. Manager name is optional and never required.
    let validatedLogin;
    if (login !== undefined && login !== null) {
      validatedLogin = await validateLoginRequest(req, login, null);
      if (validatedLogin.error) {
        res.status(validatedLogin.status).json({ error: validatedLogin.error });
        return;
      }
    }

    // Head office is provisioned once by ensureHeadOffice() and is never
    // created through this endpoint, so a client sending type: 'head_office'
    // just gets an ordinary branch. Otherwise the app could end up with two
    // head offices and stock would be booked into an arbitrary one.
    const branch = new Branch({
      name: name.trim(),
      address,
      phone,
      manager: manager?.trim() ? manager.trim() : undefined,
      status: status === 'inactive' ? 'inactive' : 'active',
      type: 'branch',
    });

    await branch.save();

    let loginStaff = null;
    if (validatedLogin) {
      try {
        loginStaff = await Staff.create({
          // The account is named for the branch so it reads clearly on the
          // Staff screen and in the POS attribution picker.
          name: branch.name,
          email: validatedLogin.email,
          phone: phone || undefined,
          passwordHash: await bcrypt.hash(validatedLogin.password, 10),
          role: BRANCH_ROLE_KEY,
          status: validatedLogin.enabled === false ? 'inactive' : 'active',
          branchId: branch._id,
        });
      } catch (staffError) {
        // Atomic-ish: the branch and its login are one request, so a failed
        // login creation rolls the branch back rather than stranding a
        // branch the caller believes failed to create.
        await Branch.findByIdAndDelete(branch._id).catch(() => {});
        throw staffError;
      }
    }

    await logActivity({
      req,
      branchId: branch._id,
      branchName: branch.name,
      type: 'branch.created',
      summary: `${req.user.name} created branch "${branch.name}"${loginStaff ? ' with a branch login' : ''}`,
      entityType: 'branch',
      entityId: branch._id,
      metadata: { name: branch.name, hasLogin: Boolean(loginStaff) },
    });

    await branch.populate('managerId', 'name');
    res.status(201).json({ branch: withLogin(branch, loginStaff, req) });
  } catch (error) {
    respondWithError(res, error, { context: 'Create branch error', message: 'Failed to create branch' });
  }
}

export async function updateBranch(req, res) {
  try {
    if (!requireSuperAdmin(req, res)) return;
    const { branchId } = req.params;
    const { name, address, phone, status, manager, type, login } = req.body;

    // Pick fields explicitly rather than forwarding the whole body, so a
    // client cannot overwrite `_id` or `createdAt`.
    const updates = {};
    if (name !== undefined) updates.name = typeof name === 'string' ? name.trim() : name;
    if (address !== undefined) updates.address = address;
    if (phone !== undefined) updates.phone = phone;
    if (status !== undefined) updates.status = status;
    // Manager name is optional: an empty string clears it.
    const clearManager = manager !== undefined && !manager?.trim();
    if (manager !== undefined && !clearManager) updates.manager = manager.trim();

    const current = await Branch.findById(branchId);
    if (!current) {
      res.status(404).json({ error: 'Branch not found' });
      return;
    }

    if (name !== undefined && !updates.name) {
      res.status(400).json({ error: 'Name is required' });
      return;
    }

    // `type` is deliberately not mutable: the head office is an invariant, not
    // a preference, and flipping it would orphan every Stock row pointing at
    // the branch.
    if (type !== undefined && type !== null && type !== current.type) {
      res.status(400).json({ error: 'A branch\'s type cannot be changed' });
      return;
    }

    // The head office is the only location new stock can be booked into, so
    // taking it offline would strand unsold inventory.
    if (status === 'inactive' && current.type === 'head_office') {
      res.status(400).json({ error: 'The head office cannot be deactivated' });
      return;
    }

    // Deactivating a branch that still has staff or stock would strand
    // both: staff could no longer sell anywhere sensible and stock would
    // sit at a closed location. Move/transfer first. (The branch login
    // itself does not block; it is disabled with the branch below.)
    if (status === 'inactive' && current.status !== 'inactive') {
      const [assignedStaff, stockRows] = await Promise.all([
        Staff.countDocuments({ branchId: current._id, role: { $ne: BRANCH_ROLE_KEY } }),
        Stock.find({ branchId: current._id }).select('quantity').lean(),
      ]);
      const stockUnits = stockRows.reduce((sum, row) => sum + (row.quantity || 0), 0);
      if (assignedStaff > 0 || stockUnits > 0) {
        const blockers = [];
        if (assignedStaff > 0) blockers.push(`${assignedStaff} staff member${assignedStaff === 1 ? '' : 's'} assigned`);
        if (stockUnits > 0) blockers.push(`${stockUnits} stock unit${stockUnits === 1 ? '' : 's'}`);
        res.status(409).json({
          error: `${current.name} still has ${blockers.join(' and ')}. Move the staff and transfer the stock before deactivating it.`,
        });
        return;
      }
    }

    const hasLoginUpdate = login !== undefined && login !== null;
    if (Object.keys(updates).length === 0 && !clearManager && !hasLoginUpdate) {
      res.status(400).json({ error: 'No updatable fields provided' });
      return;
    }

    // Resolve and validate the login change before writing anything, so a
    // duplicate email or short password rejects the whole update instead of
    // renaming the branch and silently keeping the old login.
    const existingLogin = await findBranchLogin(current._id);
    let validatedLogin;
    if (hasLoginUpdate) {
      validatedLogin = await validateLoginRequest(req, login, existingLogin);
      if (validatedLogin.error) {
        res.status(validatedLogin.status).json({ error: validatedLogin.error });
        return;
      }
    }

    // Snapshot for best-effort rollback if the second write fails.
    const branchSnapshot = {
      name: current.name,
      address: current.address,
      phone: current.phone,
      status: current.status,
      manager: current.manager,
    };
    const loginSnapshot = existingLogin
      ? {
          name: existingLogin.name,
          email: existingLogin.email,
          passwordHash: existingLogin.passwordHash,
          status: existingLogin.status,
        }
      : null;

    let branch = current;
    if (Object.keys(updates).length > 0 || clearManager) {
      branch = await Branch.findByIdAndUpdate(
        { _id: branchId },
        {
          ...(Object.keys(updates).length > 0 ? { $set: updates } : {}),
          ...(clearManager ? { $unset: { manager: '' } } : {}),
        },
        { new: true, runValidators: true }
      );
    }

    let loginStaff = existingLogin;
    if (status === 'inactive' && existingLogin && !hasLoginUpdate) {
      existingLogin.status = 'inactive';
      existingLogin.pinHash = undefined;
      await existingLogin.save();
    }
    if (hasLoginUpdate) {
      try {
        if (existingLogin) {
          // Branch logins have no POS passcode; clear any legacy one.
          existingLogin.pinHash = undefined;
          if (validatedLogin.email !== undefined) existingLogin.email = validatedLogin.email;
          if (validatedLogin.password !== undefined) {
            existingLogin.passwordHash = await bcrypt.hash(validatedLogin.password, 10);
            // A changed branch-login password cancels that login's existing
            // sessions, like any other password change (see authMiddleware).
            existingLogin.tokenVersion = (existingLogin.tokenVersion ?? 0) + 1;
          }
          if (validatedLogin.enabled !== undefined) {
            existingLogin.status = validatedLogin.enabled ? 'active' : 'inactive';
          }
          // Keep the account name in step with a branch rename, but only
          // while it still carries the old branch name — an admin who
          // renamed the account on the Staff screen keeps their name.
          if (updates.name && existingLogin.name === branchSnapshot.name) {
            existingLogin.name = updates.name;
          }
          await existingLogin.save();
        } else {
          // Add a login later to a branch that was created without one.
          loginStaff = await Staff.create({
            name: branch.name,
            email: validatedLogin.email,
            phone: branch.phone || undefined,
            passwordHash: await bcrypt.hash(validatedLogin.password, 10),
            role: BRANCH_ROLE_KEY,
            status: validatedLogin.enabled === false ? 'inactive' : 'active',
            branchId: branch._id,
          });
        }
      } catch (staffError) {
        // Roll the branch (and a partially-saved login) back so the request
        // either lands whole or not at all.
        const snapshotSet = Object.fromEntries(
          Object.entries(branchSnapshot).filter(([, value]) => value !== undefined)
        );
        const snapshotUnset = Object.fromEntries(
          Object.entries(branchSnapshot)
            .filter(([, value]) => value === undefined)
            .map(([key]) => [key, ''])
        );
        await Branch.findByIdAndUpdate(
          { _id: branchId },
          {
            $set: snapshotSet,
            ...(Object.keys(snapshotUnset).length > 0 ? { $unset: snapshotUnset } : {}),
          },
          { runValidators: true }
        ).catch(() => {});
        if (existingLogin && loginSnapshot) {
          Object.assign(existingLogin, loginSnapshot);
          await existingLogin.save().catch(() => {});
        }
        throw staffError;
      }
    }

    await logActivity({
      req,
      branchId: branch._id,
      branchName: branch.name,
      type: 'branch.updated',
      summary: `${req.user.name} edited branch "${branch.name}"`,
      entityType: 'branch',
      entityId: branch._id,
      metadata: {
        name: branch.name,
        status: branch.status,
        fields: ['name', 'address', 'phone', 'status', 'manager', 'login']
          .filter((field) => req.body[field] !== undefined),
      },
    });

    await branch.populate('managerId', 'name');
    res.json({ branch: withLogin(branch, loginStaff, req) });
  } catch (error) {
    respondWithError(res, error, { context: 'Update branch error', message: 'Failed to update branch' });
  }
}

/**
 * Name one staff member the branch manager of this branch.
 *
 * A label only, NOT a role and NOT a permission change: the manager's
 * permissions stay exactly what their staff role gives them. One
 * manager per branch — setting a new one replaces the old. Super-admin
 * only, like every other branch edit. `{ staffId: null }` clears it.
 * The staff member must be active and work at this branch; a branch
 * login (a shared till account, not a person) can never be a manager.
 */
export async function setBranchManager(req, res) {
  try {
    if (!requireSuperAdmin(req, res)) return;
    const { branchId } = req.params;
    const { staffId } = req.body ?? {};

    const branch = await Branch.findById(branchId);
    if (!branch) {
      res.status(404).json({ error: 'Branch not found' });
      return;
    }

    if (staffId === null || staffId === undefined || staffId === '') {
      branch.managerId = null;
      await branch.save();
      await branch.populate('managerId', 'name');
      await logActivity({
        req,
        branchId: branch._id,
        branchName: branch.name,
        type: 'branch.manager_cleared',
        summary: `${req.user.name} removed the branch manager of "${branch.name}"`,
        entityType: 'branch',
        entityId: branch._id,
        metadata: { name: branch.name },
      });
      res.json({ branch: withLogin(branch, null, req) });
      return;
    }

    const staff = await Staff.findById(staffId);
    if (!staff) {
      res.status(400).json({ error: 'Staff member not found' });
      return;
    }
    if (staff.role === BRANCH_ROLE_KEY) {
      res.status(400).json({ error: 'A branch login is a shared till account, not a person — pick a staff member' });
      return;
    }
    if (staff.status !== 'active') {
      res.status(400).json({ error: `${staff.name} is not active — only an active staff member can manage a branch` });
      return;
    }
    if (String(staff.branchId) !== String(branch._id)) {
      res.status(400).json({ error: `${staff.name} works at another branch — only staff of ${branch.name} can manage it` });
      return;
    }

    branch.managerId = staff._id;
    await branch.save();
    await branch.populate('managerId', 'name');
    await logActivity({
      req,
      branchId: branch._id,
      branchName: branch.name,
      type: 'branch.manager_set',
      summary: `${req.user.name} made ${staff.name} the branch manager of "${branch.name}"`,
      entityType: 'branch',
      entityId: branch._id,
      metadata: { name: branch.name, managerId: String(staff._id), managerName: staff.name },
    });
    res.json({ branch: withLogin(branch, null, req) });
  } catch (error) {
    respondWithError(res, error, { context: 'Set branch manager error', message: 'Failed to set branch manager' });
  }
}

export async function deleteBranch(req, res) {
  try {
    if (!requireSuperAdmin(req, res)) return;
    const { branchId } = req.params;

    const branch = await Branch.findById(branchId);
    if (!branch) {
      res.status(404).json({ error: 'Branch not found' });
      return;
    }

    // Deleting the head office would leave products with nowhere to be booked
    // in, and would orphan every Stock row pointing at it.
    if (branch.type === 'head_office' || branch.isDefault) {
      res.status(400).json({ error: 'Cannot delete the head office' });
      return;
    }

    // Deleting a branch that still holds stock used to orphan its Stock rows.
    // Nothing could then reach those units — no POS, transfer or adjustment
    // can name a branch that no longer exists — while `syncProductStockTotal`
    // kept summing them, so the quantity leaked out of every location view and
    // stayed in the company total forever. Likewise, staff assigned here would
    // be left pointing at nothing and would vanish from every till. The branch
    // login is staff assigned here, so it blocks deletion the same way until
    // it is reassigned or removed on the Staff screen.
    const [heldStock, assignedStaff] = await Promise.all([
      Stock.countDocuments({ branchId: branch._id }),
      // The branch login does not block: it belongs to the branch and is
      // deleted with it (super admin only, checked above).
      Staff.countDocuments({ branchId: branch._id, role: { $ne: BRANCH_ROLE_KEY } }),
    ]);

    if (heldStock > 0 || assignedStaff > 0) {
      const blockers = [];
      if (heldStock > 0) {
        blockers.push(
          `stock in ${heldStock} product${heldStock === 1 ? '' : 's'}`
        );
      }
      if (assignedStaff > 0) {
        blockers.push(
          `${assignedStaff} staff member${assignedStaff === 1 ? '' : 's'} assigned`
        );
      }

      res.status(409).json({
        error: `${branch.name} still has ${blockers.join(' and ')}. Transfer the stock away and move the staff to another branch first.`,
      });
      return;
    }

    await Staff.deleteMany({ branchId: branch._id, role: BRANCH_ROLE_KEY });
    await Branch.findByIdAndDelete(branchId);

    await logActivity({
      req,
      branchName: branch.name,
      type: 'branch.deleted',
      summary: `${req.user.name} deleted branch "${branch.name}"`,
      entityType: 'branch',
      entityId: branch._id,
      metadata: { name: branch.name },
    });

    res.json({ message: 'Branch deleted successfully' });
  } catch (error) {
    respondWithError(res, error, { context: 'Delete branch error', message: 'Failed to delete branch' });
  }
}

/**
 * Stock position of one branch: units, value, low-stock lines and the
 * products stocked there (name/code/size/quantity only — no prices, so the
 * list is safe to show a branch login checking whether another branch has
 * a product). Shared by the full and read-only dashboard payloads.
 */
async function loadBranchStockSummary(branchId) {
  const stockRows = await Stock.find({ branchId }).lean();
  const productIds = [...new Set(stockRows.map((row) => String(row.productId)))];
  const products = productIds.length
    ? await Product.find({ _id: { $in: productIds } })
        .select('name sku barcode price lowStockThreshold')
        .lean()
    : [];
  const productById = new Map(products.map((product) => [String(product._id), product]));

  let stockUnits = 0;
  let stockValue = 0;
  const lowStock = [];
  const stockedProducts = [];
  for (const row of stockRows) {
    const product = productById.get(String(row.productId));
    const quantity = row.quantity || 0;
    stockUnits += quantity;
    stockValue += quantity * (product?.price || 0);
    const line = {
      productId: String(row.productId),
      name: product?.name || 'Unknown product',
      code: product?.sku || product?.barcode || '',
      size: row.size || '',
      quantity,
    };
    stockedProducts.push(line);
    const threshold = row.minQuantity ?? product?.lowStockThreshold ?? 0;
    if (quantity <= threshold) {
      lowStock.push({ ...line, threshold });
    }
  }
  lowStock.sort((a, b) => a.quantity - b.quantity || a.name.localeCompare(b.name));
  stockedProducts.sort(
    (a, b) => a.name.localeCompare(b.name) || String(a.size).localeCompare(String(b.size))
  );

  return { stockUnits, stockValue, lowStock, stockedProducts, productCount: productIds.length };
}

/**
 * Branch dashboard: everything about one location in one scoped payload —
 * header facts, today's trading, stock position, recent sales/transfers
 * and who works there.
 *
 * Branch-scoped callers (branch/cashier logins, who lack
 * `pos:any-branch`) get the full payload for their own branch and a
 * REDACTED read-only payload for any other branch, so they can check
 * whether another branch has a product without seeing its sales, staff,
 * login email or customers. Editing/deleting a branch and managing its
 * login stay super-admin only (see updateBranch/deleteBranch).
 * Admin/manager roles holding `pos:any-branch` get the full payload for
 * any branch, unchanged.
 */
export async function getBranchDashboard(req, res) {
  try {
    const { branchId } = req.params;
    const branch = await Branch.findById(branchId).populate('managerId', 'name');
    if (!branch) {
      res.status(404).json({ error: 'Branch not found' });
      return;
    }

    const permissions = req.user?.permissions || [];
    let readOnly = false;
    if (!permissions.includes('pos:any-branch')) {
      let ownBranchId = req.user?.branchId || null;
      if (!ownBranchId) {
        const headOffice = await Branch.findOne({ type: 'head_office' }).select('_id').lean();
        ownBranchId = headOffice ? String(headOffice._id) : null;
      }
      readOnly = String(branch._id) !== ownBranchId;
    }

    if (readOnly) {
      // Other branch, read-only: branch facts + stock only. Orders, staff,
      // transfers and the branch login are not even queried, so nothing
      // sensitive can leak through a forgotten field below. The branch
      // object is built field by field for the same reason (no login).
      const { stockUnits, lowStock, stockedProducts, productCount } =
        await loadBranchStockSummary(branch._id);
      res.json({
        dashboard: {
          readOnly: true,
          redacted: true,
          branch: {
            id: String(branch._id),
            _id: String(branch._id),
            name: branch.name,
            type: branch.type,
            status: branch.status,
            isDefault: branch.isDefault,
            address: branch.address,
            phone: branch.phone,
            manager: branch.manager,
            managerId: branch.managerId ? String(branch.managerId._id ?? branch.managerId) : null,
            managerName: branch.managerId?.name ?? null,
            createdAt: branch.createdAt,
            login: null,
          },
          kpis: {
            stockUnits,
            lowStockCount: lowStock.length,
            productCount,
          },
          stockedProducts,
          lowStock: lowStock.slice(0, 10),
          canViewStaff: false,
        },
      });
      return;
    }

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const [todayOrders, recentOrders, stockSummary, staff, transfers, login] = await Promise.all([
      Order.find({ branchId: branch._id, status: 'completed', createdAt: { $gte: startOfToday } })
        .select('total')
        .lean(),
      Order.find({ branchId: branch._id })
        .sort({ createdAt: -1 })
        .limit(10)
        .select('orderNumber status total paymentMethod createdAt staffId items')
        .lean(),
      loadBranchStockSummary(branch._id),
      // Real staff only: the branch login is shown in the header, not
      // counted or listed as a staff member.
      Staff.find({ branchId: branch._id, role: { $ne: BRANCH_ROLE_KEY } })
        .select('name email role status')
        .sort({ name: 1 })
        .lean(),
      StockTransfer.find({ $or: [{ fromBranchId: branch._id }, { toBranchId: branch._id }] })
        .sort({ createdAt: -1 })
        .limit(10)
        .lean(),
      canSeeLogin(req) ? findBranchLogin(branch._id) : null,
    ]);

    const { stockUnits, stockValue, lowStock, stockedProducts, productCount } = stockSummary;

    const otherBranchIds = [
      ...new Set(
        transfers.flatMap((transfer) => [String(transfer.fromBranchId), String(transfer.toBranchId)])
      ),
    ].filter((id) => id !== String(branch._id));
    const otherBranches = otherBranchIds.length
      ? await Branch.find({ _id: { $in: otherBranchIds } }).select('name').lean()
      : [];
    const branchNameById = new Map(otherBranches.map((b) => [String(b._id), b.name]));
    branchNameById.set(String(branch._id), branch.name);

    const todayRevenue = todayOrders.reduce((sum, order) => sum + (order.total || 0), 0);
    const canViewStaff = permissions.includes('staff:view') || permissions.includes('staff:manage');

    res.json({
      dashboard: {
        readOnly: false,
        redacted: false,
        branch: withLogin(branch, login, req),
        kpis: {
          todayRevenue,
          todayTransactions: todayOrders.length,
          todayAverageBasket: todayOrders.length ? todayRevenue / todayOrders.length : 0,
          stockUnits,
          stockValue,
          lowStockCount: lowStock.length,
          staffCount: staff.length,
          productCount,
        },
        stockedProducts,
        recentOrders: recentOrders.map((order) => ({
          id: String(order._id),
          orderNumber: order.orderNumber,
          status: order.status,
          total: order.total,
          paymentMethod: order.paymentMethod || '',
          itemCount: (order.items || []).reduce((sum, item) => sum + (item.quantity || 0), 0),
          createdAt: order.createdAt,
        })),
        lowStock: lowStock.slice(0, 10),
        recentTransfers: transfers.map((transfer) => ({
          id: String(transfer._id),
          direction: String(transfer.toBranchId) === String(branch._id) ? 'in' : 'out',
          otherBranchName:
            branchNameById.get(
              String(
                String(transfer.toBranchId) === String(branch._id)
                  ? transfer.fromBranchId
                  : transfer.toBranchId
              )
            ) || 'Unknown branch',
          status: transfer.status,
          itemCount: (transfer.items || []).reduce((sum, item) => sum + (item.quantity || 0), 0),
          items: (transfer.items || []).map((item) => ({
            productName: item.productName,
            size: item.size || '',
            quantity: item.quantity,
          })),
          createdAt: transfer.createdAt,
        })),
        staff: canViewStaff
          ? staff.map((member) => ({
              id: String(member._id),
              name: member.name,
              email: member.email || '',
              role: member.role,
              status: member.status,
            }))
          : [],
        canViewStaff,
      },
    });
  } catch (error) {
    respondWithError(res, error, {
      context: 'Get branch dashboard error',
      message: 'Failed to load branch dashboard',
    });
  }
}
