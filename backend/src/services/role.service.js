import { Role } from '../models/role.model.js';
import { ALL_PERMISSIONS } from '../constants/permissions.js';
import { logActivity } from './activity.service.js';

/**
 * Everything the store runs on, minus the ability to define roles and minus
 * the staff activity log, which is super-admin (system role) only.
 */
const ADMINISTRATOR_PERMISSIONS = ALL_PERMISSIONS.filter(
  (permission) => permission !== 'roles:manage' && permission !== 'activity:view'
);

/**
 * The day-to-day operating permissions a Mid Admin holds: the Manager set but
 * without the product-cost capability, so product creation is possible while
 * cost, overhead and operating costs stay hidden in the UI.
 */
const MID_ADMIN_PERMISSIONS = [
  'pos', 'pos:any-branch',
  'products:view', 'products:manage',
  'stock:view', 'stock:manage', 'stock:transfer', 'transfers:request',
  'orders:view', 'orders:manage',
  'customers:view', 'customers:manage',
  'branches:view', 'branches:manage',
  'staff:view',
  'reports:view',
  'attendance:view', 'attendance:manage',
  'leave:manage', 'leave:apply',
  // Raise/track support tickets for their branch; triage (all branches)
  // is admin/super-admin (`support:manage`) only.
  'support:create', 'support:view-own',
];

/**
 * The roles every installation starts from.
 *
 * `super-admin` and the legacy `admin` are system roles (immutable and always
 * holding every permission — the store must never reach a state where nobody
 * can administer it). `administrator`, `mid-admin`, `manager`, `cashier` and `branch` are
 * editable defaults so existing staff mapped onto them keep working but a store
 * can tune them.
 */
export const DEFAULT_ROLES = [
  {
    key: 'super-admin',
    name: 'Super Admin',
    description: 'Unrestricted access to every feature, including roles',
    permissions: ALL_PERMISSIONS,
    locationBound: false,
    isSystem: true,
    color: 'bg-purple-500/15 text-purple-400',
  },
  {
    // Legacy system role kept for the lockout guarantee. Its display name was
    // "Admin"; it is renamed to "System Admin" so it is distinct from the
    // editable `administrator` role below.
    key: 'admin',
    name: 'System Admin',
    description: 'Full access to every feature',
    permissions: ALL_PERMISSIONS,
    locationBound: false,
    isSystem: true,
    color: 'bg-red-500/15 text-red-400',
  },
  {
    key: 'administrator',
    name: 'Admin',
    description: 'Runs the whole store but cannot edit roles and permissions',
    permissions: ADMINISTRATOR_PERMISSIONS,
    locationBound: false,
    isSystem: false,
    color: 'bg-orange-500/15 text-orange-400',
  },
  {
    key: 'mid-admin',
    name: 'Mid Admin',
    description: 'Manages products and stock but cannot see product costs',
    permissions: MID_ADMIN_PERMISSIONS,
    locationBound: false,
    isSystem: false,
    color: 'bg-cyan-500/15 text-cyan-400',
  },
  {
    key: 'manager',
    name: 'Manager',
    description: 'Runs the store day to day',
    permissions: [
      'pos', 'pos:discount', 'pos:any-branch',
      'products:view', 'products:manage', 'products:cost',
      'stock:view', 'stock:manage', 'stock:transfer', 'transfers:request',
      'orders:view', 'orders:manage',
      'customers:view', 'customers:manage',
      'branches:view', 'branches:manage',
      'staff:view',
      'reports:view',
      'accounting:view', 'expenses:manage',
      'attendance:view', 'attendance:manage',
      'leave:manage', 'leave:apply',
      'support:create', 'support:view-own',
    ],
    locationBound: false,
    isSystem: false,
    color: 'bg-blue-500/15 text-blue-400',
  },
  {
    key: 'cashier',
    name: 'Cashier',
    description: 'Processes sales at the till',
    // No `staff:view`: the POS attribution picker reaches the staff list via
    // `pos` instead, and that response strips email/phone for callers who
    // hold neither `staff:view` nor `staff:manage` (see staff.controller).
    // No `pos:discount` either: discounts and tax waivers are manager-level.
    permissions: [
      'pos',
      'products:view',
      'stock:view',
      // Ask another branch/HQ to send stock to this branch; approval
      // (which moves stock) stays with `stock:transfer` holders.
      'transfers:request',
      'orders:view',
      // Create/edit customers, server-scoped to this cashier's branch,
      // so the POS can add a customer at the till without seeing or
      // touching another branch's customers.
      'customers:view', 'customers:manage',
      'branches:view',
      // Own clock in/out and own attendance history (scoped server-side).
      'attendance:view',
      // Apply for own leave and mark own off days.
      'leave:apply',
      // Reports, scoped server-side to their own sales only (see
      // reportScope.service.js): a cashier's default view is "My report"
      // and they cannot select another member of staff or branch.
      'reports:view',
      // Own sales only in Accounting (server-scoped to self): a cashier's
      // P&L is their own sales less their own recorded expenses — they
      // hold no expenses:manage, so they record none.
      'accounting:view',
      // Report issues / customer product requests, and track the branch's
      // tickets (branch-scoped server-side).
      'support:create', 'support:view-own',
    ],
    locationBound: true,
    isSystem: false,
    color: 'bg-emerald-500/15 text-emerald-400',
  },
  {
    // A branch login: one shared Staff account per branch, created from the
    // Add/Edit Branch form and tied to that branch via `branchId`. It reuses
    // the ordinary staff auth (email/password, forgot-password; NO POS passcode) —
    // there is no parallel branch auth. Permissions are the cashier set:
    // sell at its own location, see its own branch's stock units,
    // transfers and customers, view other branches' units read-only and
    // request transfers from them. In particular no `pos:any-branch`, so
    // it is locked to its branch, no `stock:transfer`/`stock:manage`/
    // `products:manage`, so it cannot move or edit stock/products, and no
    // `pos:discount`, so discounts/tax waivers stay manager-level.
    key: 'branch',
    name: 'Branch Login',
    description: 'Shared login for one branch location, not a person — tied to that location',
    permissions: [
      'pos',
      'products:view',
      'stock:view',
      'transfers:request',
      'orders:view',
      // Own-branch customers only (server-scoped): create at the till,
      // never another branch's list.
      'customers:view', 'customers:manage',
      'branches:view',
      // This branch's attendance board/history, and clocking its staff
      // in/out at the till (staff select + their passcode). The branch
      // login itself never clocks in.
      'attendance:view',
      // Reports for its branch only, scoped server-side (see
      // reportScope.service.js): branch forced to its branch, staff
      // filter limited to staff of that branch.
      'reports:view',
      // Its branch's books only (server-scoped to its branch): P&L, tax,
      // cash & bank and journal for the branch. No expenses:manage — a
      // branch login records no expenses.
      'accounting:view',
      // Raise issues / customer product requests for this branch and track
      // them (only this branch's tickets are visible server-side).
      'support:create', 'support:view-own',
    ],
    locationBound: true,
    isSystem: false,
    color: 'bg-sky-500/15 text-sky-400',
  },
];

/**
 * Guarantees the built-in roles exist. Idempotent and safe on every boot:
 * `$setOnInsert` seeds a missing role with its defaults and leaves an existing
 * one untouched, so an admin who renamed or re-permissioned `cashier` keeps
 * their changes and a restart never undoes them.
 *
 * System roles are the exception: they are immutable, so their permission set
 * and location binding are re-applied on every boot. That is what grants a
 * system role permissions added later (e.g. `products:cost`) on a database that
 * was first seeded before those permissions existed.
 */
export async function ensureRoles() {
  let created = 0;
  for (const defaults of DEFAULT_ROLES) {
    if (defaults.isSystem) {
      const insert = {
        key: defaults.key,
        name: defaults.name,
        description: defaults.description,
        isSystem: true,
        color: defaults.color,
      };
      // Read first: the update below re-applies ALL_PERMISSIONS, so the
      // pre-update set is what tells us which permissions were actually
      // new for this system role (seeded before they existed).
      const before = await Role.findOne({ key: defaults.key }).select('permissions _id').lean();
      const result = await Role.updateOne(
        { key: defaults.key },
        {
          $set: { permissions: ALL_PERMISSIONS, locationBound: false },
          $setOnInsert: insert,
        },
        { upsert: true }
      );
      created += result.upsertedCount ?? 0;
      // A system role seeded before a permission existed gains it here;
      // log what was actually new so the activity log shows the grant.
      if (!result.upsertedCount) {
        const missing = ALL_PERMISSIONS.filter(
          (permission) => !(before?.permissions ?? []).includes(permission)
        );
        if (missing.length > 0) {
          await logActivity({
            actorName: 'System (boot)',
            actorRole: 'system',
            type: 'role.permissions_granted',
            summary: `Boot top-up: granted ${missing.join(', ')} to system role "${defaults.key}"`,
            entityType: 'role',
            entityId: before?._id,
            entityRef: defaults.key,
            metadata: { roleKey: defaults.key, permissions: missing, source: 'system-role' },
          });
        }
      }
      continue;
    }

    const result = await Role.updateOne(
      { key: defaults.key },
      { $setOnInsert: defaults },
      { upsert: true }
    );
    created += result.upsertedCount ?? 0;
  }

  // The legacy system role shipped as "Admin" and is now "System Admin" so it
  // is distinct from the editable `administrator` role. Only rename it while it
  // still carries the old default, so a store that renamed it keeps their name.
  await Role.updateOne({ key: 'admin', name: 'Admin' }, { $set: { name: 'System Admin' } });

  // The `branch` role shipped as "Branch" and is now "Branch Login" so the
  // role reads as a location login, not a person. Same guard as above: only
  // rename while it still carries the old default, so a store that renamed
  // it keeps their name. The description is updated likewise, but only
  // while it still carries the old default text.
  await Role.updateOne({ key: 'branch', name: 'Branch' }, { $set: { name: 'Branch Login' } });
  await Role.updateOne(
    { key: 'branch', description: 'Shared login for one branch, tied to that location' },
    { $set: { description: 'Shared login for one branch location, not a person — tied to that location' } }
  );

  await migrateUntouchedDefaultRoles();
  await grantSupportPermissions();
  await grantBranchScopingPermissions();
  await grantAttendancePermissions();
  await grantReportsPermissions();
  await grantAccountingPermissions();
  await grantLeavePermissions();
  await grantDiscountPermissions();
  await grantRequestsPermissions();

  return created;
}

/**
 * True when a stored permission set is still the known default for its
 * role: exactly the current DEFAULT_ROLES entry for that key. The
 * untouched-default migration runs before the grants, so a role seeded
 * by an older version that it covers has already been brought up to the
 * current default by the time this is asked. A role an admin has
 * customised on the Roles screen — any permission added or removed —
 * no longer matches, and the grants leave it alone.
 */
function isKnownDefaultSet(key, permissions) {
  const defaults = DEFAULT_ROLES.find((role) => role.key === key);
  return !!defaults && samePermissionSet(permissions, defaults.permissions);
}

/**
 * Applies one additive top-up (`$addToSet`, nothing else touched) and logs
 * what it actually granted to the staff activity log, so an admin can see
 * which permissions a built-in role gained at boot and when. Only roles
 * that were missing at least one of the permissions get an entry — a role
 * that already held them all is already up to date and there is nothing to
 * report. The actor is the boot process itself (`System (boot)`), not a
 * person; logActivity never throws, so a failed write cannot stop boot.
 *
 * Only a role that still holds its known default set is topped up, and a
 * role an admin has customised on the Roles screen is never topped up: the
 * `permissionsCustomised` flag is the durable record of that (the set
 * comparison is the backstop for roles customised before the flag existed).
 * Re-adding a permission they removed on every boot made the Roles screen
 * lie ("updated successfully" held only until the next restart), so
 * customised roles are skipped entirely.
 */
async function applyAdditiveGrants(grants, source) {
  for (const [key, permissions] of Object.entries(grants)) {
    if (permissions.length === 0) continue;
    const existing = await Role.findOne({ key })
      .select('permissions permissionsCustomised _id')
      .lean();
    if (!existing) continue;
    if (existing.permissionsCustomised) continue;
    if (!isKnownDefaultSet(key, existing.permissions)) continue;
    const missing = permissions.filter((permission) => !existing.permissions.includes(permission));
    if (missing.length === 0) continue;
    await Role.updateOne({ key }, { $addToSet: { permissions: { $each: missing } } });
    await logActivity({
      actorName: 'System (boot)',
      actorRole: 'system',
      type: 'role.permissions_granted',
      summary: `Boot top-up: granted ${missing.join(', ')} to role "${key}"`,
      entityType: 'role',
      entityId: existing._id,
      entityRef: key,
      metadata: { roleKey: key, permissions: missing, source },
    });
  }
}

/**
 * Support is a baseline capability — every staff/branch login must be able
 * to report an issue or a customer product request, and admin must be able
 * to triage — so the built-in roles are topped up additively on boot
 * (`$addToSet`, nothing else touched), but only while a role still holds
 * its default set (see applyAdditiveGrants). This is what grants the
 * permissions on a database seeded before Support existed. Custom roles
 * are never modified, and removing a support permission from a built-in
 * role on the Roles screen now sticks — it is not re-added at boot.
 * System roles already hold every permission via ALL_PERMISSIONS.
 */
async function grantSupportPermissions() {
  const grants = {
    cashier: ['support:create', 'support:view-own'],
    branch: ['support:create', 'support:view-own'],
    manager: ['support:create', 'support:view-own'],
    'mid-admin': ['support:create', 'support:view-own'],
    administrator: ['support:create', 'support:view-own', 'support:manage'],
  };
  await applyAdditiveGrants(grants, 'support');
}

/**
 * Branch-scoping baseline, topped up additively on boot like Support:
 * a branch login / cashier must be able to request a transfer from
 * another branch and to create its own branch's customers at the till
 * (both server-scoped to its branch), and managers must be able to
 * request on a branch's behalf. This grants the permissions on a
 * database seeded before they existed, but only while a role still
 * holds its default set (see applyAdditiveGrants). Custom roles are
 * never modified.
 * Approving a request needs no new permission: it is `stock:transfer`,
 * which manager/admin/mid-admin already hold.
 */
async function grantBranchScopingPermissions() {
  const grants = {
    cashier: ['transfers:request', 'customers:manage'],
    branch: ['transfers:request', 'customers:manage'],
    manager: ['transfers:request'],
    'mid-admin': ['transfers:request'],
    administrator: ['transfers:request'],
  };
  await applyAdditiveGrants(grants, 'branch-scoping');
}

/**
 * Attendance is likewise a baseline capability — every staff member clocks
 * in/out and sees their own record, a branch login sees its branch board,
 * and manager/admin correct times — so the built-in roles are topped up
 * additively on boot, exactly like Support above, but only while a role
 * still holds its default set (see applyAdditiveGrants). This is what
 * grants the permissions on a database seeded before Attendance existed.
 * Custom roles are never modified, and removing an attendance permission
 * from a built-in role on the Roles screen now sticks as far as this
 * grant is concerned. `activity:view` is deliberately NOT granted here:
 * the staff activity log stays super-admin (system role) only.
 */
async function grantAttendancePermissions() {
  const grants = {
    cashier: ['attendance:view'],
    branch: ['attendance:view'],
    manager: ['attendance:view', 'attendance:manage'],
    'mid-admin': ['attendance:view', 'attendance:manage'],
    administrator: ['attendance:view', 'attendance:manage'],
  };
  await applyAdditiveGrants(grants, 'attendance');
}

/**
 * Reports are a baseline capability — a cashier needs their own sales
 * report and a branch login its branch report — so the built-in roles
 * are topped up additively on boot, exactly like Support/Attendance
 * above, but only while a role still holds its default set (see
 * applyAdditiveGrants). This grants `reports:view` on a database seeded
 * before Reports were opened to those roles. Custom roles are never
 * modified, and removing `reports:view` from a built-in role on the
 * Roles screen now sticks — it is not re-added at boot.
 * The permission only opens the Reports screen: every report's data is
 * still scoped server-side (see reportScope.service.js), so a cashier
 * sees only their own sales and a branch login only its branch.
 */
async function grantReportsPermissions() {
  const grants = {
    cashier: ['reports:view'],
    branch: ['reports:view'],
  };
  await applyAdditiveGrants(grants, 'reports');
}

/**
 * Accounting is likewise a baseline capability — a manager records
 * expenses and reads the books, a branch login reads its branch's books,
 * a cashier reads only their own sales — so the built-in roles are topped
 * up additively on boot, exactly like Support/Attendance above, but only
 * while a role still holds its default set (see applyAdditiveGrants).
 * This grants the permissions on a database seeded before Accounting
 * existed. Custom roles are never modified; `accounting:manage` (chart
 * renames/deletes, backfill, journal reversals) stays with admin /
 * super admin only — it is in ALL_PERMISSIONS, so the system roles and
 * `administrator` hold it and it is never granted here.
 */
/**
 * Leave & off days is a baseline capability — every staff member must be
 * able to apply for their own leave and mark their own off days, and
 * admin/manager must be able to set allowances and approve/reject — so
 * the built-in roles are topped up additively on boot (`$addToSet`,
 * nothing else touched), but only while a role still holds its default
 * set (see applyAdditiveGrants). This grants the permissions on a
 * database seeded before Leave existed. Custom roles are never modified;
 * `leave:manage` stays with admin / super admin / manager only — it is
 * in ALL_PERMISSIONS, so the system roles and `administrator` hold it
 * and it is never granted here beyond the built-in manager/mid-admin
 * defaults.
 */
async function grantLeavePermissions() {
  const grants = {
    cashier: ['leave:apply'],
    manager: ['leave:manage', 'leave:apply'],
    'mid-admin': ['leave:manage', 'leave:apply'],
    administrator: ['leave:manage', 'leave:apply'],
  };
  await applyAdditiveGrants(grants, 'leave');
}

async function grantAccountingPermissions() {
  const grants = {
    cashier: ['accounting:view'],
    branch: ['accounting:view'],
    manager: ['accounting:view', 'expenses:manage'],
    'mid-admin': [],
    administrator: ['accounting:view', 'accounting:manage', 'expenses:manage'],
  };
  await applyAdditiveGrants(grants, 'accounting');
}

/**
 * Discount approvals are super admin / admin only — a manager must ask
 * just like a cashier — so only the `administrator` role is topped up
 * here. System roles already hold every permission via ALL_PERMISSIONS
 * (see ensureRoles). Managers, mid-admins and cashiers never gain it
 * from this grant; giving it to a custom role is the admin's call on
 * the Roles screen.
 */
async function grantDiscountPermissions() {
  const grants = {
    administrator: ['discounts:manage'],
  };
  await applyAdditiveGrants(grants, 'discounts');
}

/**
 * Requests module: the per-branch overview of every request and
 * approval. Super admin holds it via ALL_PERMISSIONS; `administrator`
 * and `manager` are topped up here so they can open the module for
 * their own branch (the list endpoint still scopes them). Cashiers and
 * branch logins never gain it from this grant — they keep using their
 * own Leave / Discount screens, and the API scopes them to their own
 * requests. Viewing only: deciding still needs each kind's own
 * permission (leave:manage, discounts:manage, stock:transfer,
 * roles:manage), enforced by those endpoints.
 */
async function grantRequestsPermissions() {
  const grants = {
    manager: ['requests:view'],
    administrator: ['requests:view'],
  };
  await applyAdditiveGrants(grants, 'requests');
}

function samePermissionSet(a, b) {
  return a.length === b.length && a.every((permission) => b.includes(permission));
}

/**
 * Brings editable default roles seeded by older versions up to the current
 * defaults — but only while they still hold the *exact* old default set
 * AND have never been customised on the Roles screen. The
 * `permissionsCustomised` flag is the durable record: a flagged role is
 * admin-owned, never "untouched", even if stripping a permission lands its
 * set exactly on a historical `from` set (e.g. Cashier minus only
 * `attendance:view` is a historical pre-attendance set). The exact-set
 * comparison is the backstop for roles customised before the flag existed.
 *
 * `$setOnInsert` seeding alone would leave an existing installation's
 * cashiers holding `staff:view` forever and its managers unable to apply a
 * discount (`pos:discount` did not exist when their role was seeded). A role
 * an admin has customised — any difference from the old default — is left
 * completely alone; granting or revoking a permission there is their call,
 * made on the Roles screen.
 */
async function migrateUntouchedDefaultRoles() {
  const byKey = new Map(DEFAULT_ROLES.map((role) => [role.key, role]));

  const upgrades = [
    // Cashier loses staff:view (attribution now goes through `pos`).
    { key: 'cashier', from: [...byKey.get('cashier').permissions, 'staff:view'] },
    // Manager gains pos:discount.
    { key: 'manager', from: byKey.get('manager').permissions.filter((p) => p !== 'pos:discount') },
    // Administrator is "everything except roles:manage", which now includes
    // pos:discount; the old stored set is that minus the new permission.
    {
      key: 'administrator',
      from: ALL_PERMISSIONS.filter((p) => p !== 'roles:manage' && p !== 'pos:discount'),
    },
    // pos:any-branch (sell from any branch, not just the assigned one):
    // untouched manager / mid-admin / administrator defaults gain it so
    // existing installs keep managers covering any till, while cashiers —
    // who never held it — become locked to their assigned branch. A
    // customised role (any difference from the old default) is left alone
    // and needs the permission granted manually on the Roles screen.
    {
      key: 'manager',
      from: byKey.get('manager').permissions.filter((p) => p !== 'pos:any-branch'),
    },
    {
      key: 'mid-admin',
      from: byKey.get('mid-admin').permissions.filter((p) => p !== 'pos:any-branch'),
    },
    {
      key: 'administrator',
      from: ALL_PERMISSIONS.filter((p) => p !== 'roles:manage' && p !== 'pos:any-branch'),
    },
    // Pre-pos:discount administrator that also predates pos:any-branch.
    {
      key: 'administrator',
      from: ALL_PERMISSIONS.filter(
        (p) => p !== 'roles:manage' && p !== 'pos:discount' && p !== 'pos:any-branch'
      ),
    },
    // Pre-pos:discount manager that also predates pos:any-branch.
    {
      key: 'manager',
      from: byKey.get('manager').permissions.filter(
        (p) => p !== 'pos:discount' && p !== 'pos:any-branch'
      ),
    },
  ];

  // Attendance (attendance:view / attendance:manage) and the super-admin
  // activity log: untouched defaults seeded before those permissions existed
  // gain the attendance set for their role (cashier/branch: view, scoped
  // server-side; manager/mid-admin/administrator: view + manage). Nobody
  // gains activity:view here — it stays with the system roles. Each role's
  // pre-attendance set also varies by which earlier upgrades it had already
  // received (pos:discount / pos:any-branch / cashier staff:view), so every
  // combination is listed; a customised role matches none and is left alone.
  const without = (permissions, ...drop) => permissions.filter((p) => !drop.includes(p));
  const attendance = ['attendance:view', 'attendance:manage'];
  upgrades.push(
    { key: 'cashier', from: without(byKey.get('cashier').permissions, 'attendance:view') },
    {
      key: 'cashier',
      from: [...without(byKey.get('cashier').permissions, 'attendance:view'), 'staff:view'],
    },
    { key: 'branch', from: without(byKey.get('branch').permissions, 'attendance:view') },
    { key: 'manager', from: without(byKey.get('manager').permissions, ...attendance) },
    {
      key: 'manager',
      from: without(byKey.get('manager').permissions, ...attendance, 'pos:discount'),
    },
    {
      key: 'manager',
      from: without(byKey.get('manager').permissions, ...attendance, 'pos:any-branch'),
    },
    {
      key: 'manager',
      from: without(
        byKey.get('manager').permissions, ...attendance, 'pos:discount', 'pos:any-branch'
      ),
    },
    { key: 'mid-admin', from: without(byKey.get('mid-admin').permissions, ...attendance) },
    {
      key: 'mid-admin',
      from: without(byKey.get('mid-admin').permissions, ...attendance, 'pos:any-branch'),
    },
    // Administrator was "everything except roles:manage"; the activity log
    // is now also excluded, so its old sets are that minus attendance (and
    // minus whichever of pos:discount / pos:any-branch it predates).
    ...[[], ['pos:discount'], ['pos:any-branch'], ['pos:discount', 'pos:any-branch']].flatMap(
      (extra) =>
        // With and without transfers:request, which arrived in the same
        // release: an install seeded before both lacks it too.
        [[], ['transfers:request']].map((also) => ({
          key: 'administrator',
          from: without(
            ALL_PERMISSIONS, 'roles:manage', 'activity:view', ...attendance, ...extra, ...also
          ),
        }))
    )
  );

  for (const { key, from } of upgrades) {
    const existing = await Role.findOne({ key })
      .select('permissions permissionsCustomised')
      .lean();
    if (!existing || existing.permissionsCustomised) continue;
    if (!samePermissionSet(existing.permissions, from)) continue;
    await Role.updateOne(
      { key },
      { $set: { permissions: byKey.get(key).permissions } }
    );
    console.log(`Updated untouched default role "${key}" to current default permissions`);
  }
}

export async function getRoleByKey(key) {
  return Role.findOne({ key }).lean();
}

/** The role keys whose holders can work at any location (the POS picker includes them everywhere). */
export async function getNonLocationBoundRoleKeys() {
  const roles = await Role.find({ locationBound: false }, { key: 1 }).lean();
  return roles.map((role) => role.key);
}

/** key -> role, for attaching roleName/roleColor/permissions to staff responses in one pass. */
export async function getRolesMap() {
  const roles = await Role.find().lean();
  return new Map(roles.map((role) => [role.key, role]));
}