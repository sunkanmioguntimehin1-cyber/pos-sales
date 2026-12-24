/**
 * The application's permission catalog.
 *
 * A single source of truth for every capability a role can hold: the Role
 * model validates against it, the middleware checks a user's token against it,
 * and the Roles screen renders its checkbox list from it. Keys use `noun:verb`
 * so a UI can group them by noun and a route can demand one verb or the other.
 */
export const PERMISSIONS = {
  pos: 'Ring up sales (use the POS)',
  // Manager-level: switching tax on at the till (when selling prices
  // exclude tax) needs more trust than ringing the sale up. Enforced
  // server-side in createOrder against the signed-in user's token.
  // Discounts no longer use this permission: a discount now needs an
  // approved discount request (see `discounts:manage` below) — a till
  // can never switch one on by itself, whatever this permission says.
  'pos:discount': 'Add tax on top at POS (when selling prices exclude tax)',

  // Discounts by request: the till asks for a percentage for one sale
  // and a super admin / admin approves or rejects it. `discounts:manage`
  // is held by the system roles and the `administrator` role only —
  // managers do NOT hold it (see role.service.js). Enforced server-side
  // in the discount-requests controller and in createOrder, which only
  // applies a discount backed by an approved request.
  'discounts:manage': 'Approve or reject discount requests',

  // Requests module: one per-branch overview of every request and
  // approval in the app (leave, discount, transfer, role-delete, off
  // days). Viewing only — deciding still goes through each kind's own
  // endpoint and permission (see requests.controller.js). Held by the
  // system roles, `administrator` and `manager` (see role.service.js);
  // staff without it see only their own requests via the API, never
  // the module.
  'requests:view': 'View every request and approval per branch (Requests module)',
  // Selling from a location other than the branch on your staff record.
  // Without it the POS is locked to the assigned branch (enforced server-side
  // in createOrder and mirrored by the LocationSwitcher); managers/admins
  // hold it so they can cover any till. Distinct from the role's
  // `locationBound` flag, which only decides who appears in the POS staff
  // picker at a location.
  'pos:any-branch': 'Sell from any branch (not just your assigned branch)',

  'products:view': 'View products and categories',
  'products:manage': 'Create, edit and delete products and categories',
  'products:cost': 'View and edit product cost, overhead and operating costs',

  'stock:view': 'View inventory, stock levels and transfers',
  'stock:manage': 'Adjust stock and set per-branch stock targets',
  'stock:transfer': 'Create stock transfers between locations',
  // Asking another location to send stock to yours. Distinct from
  // `stock:transfer`: a branch login may request, but only a
  // `stock:transfer` holder (manager/admin, or source-branch staff with
  // that permission) approves — approval is what actually moves stock.
  // Holding it also unlocks read-only viewing of other branches' product
  // stock units, which is how the requester sees what can be asked for.
  'transfers:request': 'Request a stock transfer from another branch',

  'orders:view': 'View orders',
  'orders:manage': 'Update order status, cancel and refund orders',

  'customers:view': 'View customers',
  'customers:manage': 'Create, edit and delete customers',

  'branches:view': 'View branches and their locations',
  'branches:manage': 'Create, edit and delete branches',

  'staff:view': 'View the staff list and their locations',
  'staff:manage': 'Create, edit and delete staff and assign their roles',

  'roles:manage': 'Create, edit and delete roles and their permissions',

  'reports:view': 'View reports and dashboard analytics',

  // Accounting: the books live inside pos-sales. `accounting:view` opens
  // the Accounting screen (P&L, tax, cash & bank, journal — all scoped
  // server-side by branch/staff, like Reports). `accounting:manage`
  // renames/deletes chart accounts, runs the backfill and reverses
  // journal entries. `expenses:manage` records, edits and deletes
  // expenses (each edit/delete reverses its journal entry and is
  // activity-logged). Journal entries themselves are never edited.
  'accounting:view': 'View accounting, profit & loss, tax and journal',
  'accounting:manage': 'Manage the chart of accounts, backfill and reverse journal entries',
  'expenses:manage': 'Record, edit and delete expenses',

  // Clock in/out. `attendance:view` is scoped in the controller: staff see
  // their own records, a branch login sees its branch, and only
  // `attendance:manage` holders (manager/admin/super admin) see every
  // branch and may correct clock times (with a reason, audited).
  'attendance:view': 'View attendance (own records; branch login: its branch)',
  'attendance:manage': 'View all attendance and correct clock times',

  // The staff activity log is super-admin only: the controller also checks
  // the system role, so granting this to a custom role is not enough.
  'activity:view': 'View the staff activity log (super admin only)',

  'settings:manage': 'Edit store settings',

  // Support tickets: staff/branch reports and customer product requests.
  // `support:view-own` is branch-scoped server-side (own branch + own
  // tickets); `support:manage` (admin / super admin) sees every branch and
  // triages status/assignee. Creating and viewing are separate so a role
  // can be allowed to raise tickets without browsing the branch's queue.
  'support:create': 'Raise support tickets and product requests',
  'support:view-own': 'View support tickets for your branch',
  'support:manage': 'Manage support tickets for all branches (status, assignee)',

  // Leave & off days. `leave:manage` (super admin / admin) sets leave
  // allowances and weekly off-day patterns and approves/rejects leave;
  // `leave:apply` is every staff member applying for their own leave and
  // marking their own off days. A branch login holds neither: it can only
  // view its branch's leave calendar (enforced by role in the controller,
  // not by a permission). System roles hold both automatically because
  // they are granted ALL_PERMISSIONS on boot (see role.service.js).
  'leave:manage': 'Set leave allowances and off-day patterns; approve or reject leave',
  'leave:apply': 'Apply for own leave and mark own off days',
};

export const ALL_PERMISSIONS = Object.keys(PERMISSIONS);

/** Grouped by noun for the Roles screen's checkbox list. */
export const PERMISSION_GROUPS = [
  { label: 'Sales', permissions: ['pos', 'pos:discount', 'pos:any-branch'] },
  { label: 'Discounts', permissions: ['discounts:manage'] },
  { label: 'Products', permissions: ['products:view', 'products:manage', 'products:cost'] },
  { label: 'Stock & Inventory', permissions: ['stock:view', 'stock:manage', 'stock:transfer', 'transfers:request'] },
  { label: 'Orders', permissions: ['orders:view', 'orders:manage'] },
  { label: 'Customers', permissions: ['customers:view', 'customers:manage'] },
  { label: 'Branches', permissions: ['branches:view', 'branches:manage'] },
  { label: 'Staff', permissions: ['staff:view', 'staff:manage'] },
  { label: 'Roles', permissions: ['roles:manage'] },
  { label: 'Reports', permissions: ['reports:view'] },
  { label: 'Accounting', permissions: ['accounting:view', 'accounting:manage', 'expenses:manage'] },
  { label: 'Attendance & Activity', permissions: ['attendance:view', 'attendance:manage', 'activity:view'] },
  { label: 'Settings', permissions: ['settings:manage'] },
  { label: 'Leave & Off Days', permissions: ['leave:manage', 'leave:apply'] },
  { label: 'Support', permissions: ['support:create', 'support:view-own', 'support:manage'] },
];