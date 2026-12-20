import mongoose from 'mongoose';
import { Branch } from '../models/branch.model.js';
import { Staff } from '../models/staff.model.js';
import { getHeadOfficeId } from './stock.service.js';

/**
 * Report scoping — the single rulebook for the branch + staff dimensions
 * on every report (Reports screen, Sales list, and any future report feed).
 *
 * One shop, multiple branches, not SaaS. Roles:
 * - Super admin (`super-admin` / legacy `admin` system roles) and any
 *   manager/admin holding `pos:any-branch`: full access — any branch, any
 *   staff, or all of either. "Staff reports" and "Branch reports" are just
 *   filter choices for them; compare branch vs branch / staff vs staff
 *   wherever the report supports it.
 * - Manager/admin WITHOUT `pos:any-branch` (a customised role, or a role
 *   edited on the Roles screen): same as any other branch-scoped caller —
 *   own branch only, staff filter limited to that branch. The permission,
 *   not the role name, decides; no role-name special case is needed.
 * - Branch login (role `branch`, a Staff record pinned to one branch):
 *   branch forced to its branch; staff filter may pick staff of that
 *   branch only (or all staff of the branch). It never sells itself, so
 *   its own id as a staff filter simply matches no sales.
 * - Staff without `pos:any-branch` (cashier and any scoped custom role):
 *   branch forced to their branch AND staff forced to themselves. The
 *   default view is "My report". A staff filter naming anyone else is
 *   ignored — scope wins, the same precedent as getOrders/getCustomers
 *   (a scoped caller asking for another branch gets their own branch's
 *   data, never the other branch's) and the attendance "own" scope.
 *
 * Scope always wins over the query string: an out-of-scope filter is
 * ignored and the enforced scope applied, never an error and never a
 * leak. The resolved scope is returned so callers can echo it in the
 * response (`scope` meta) and the UI can show what was actually applied.
 * Unknown branch/staff ids are the one exception — they 400/404, because
 * a filter naming a record that does not exist is a caller bug, not a
 * scope question (same as the products read scope 404ing an unknown
 * branch).
 *
 * Reports with no staff attribution in the model have no staff dimension
 * at all and must say so in the UI rather than inventing staff splits:
 * stock valuation / low stock (Stock rows are product+branch+size, no
 * seller) and customer analytics (a Customer carries a home branchId
 * only; lifetime spend is not split per seller). Orders carry both
 * branchId and staffId (seller), so sales/product/staff reports support
 * both dimensions.
 *
 * Transfers are shop-wide by design and are not a report feed here.
 */
export function hasAnyBranchAccess(req) {
  return (req.user?.permissions || []).includes('pos:any-branch');
}

export function isBranchLogin(req) {
  return req.user?.role === 'branch';
}

/**
 * The one branch a scoped caller is locked to. A caller with no branch
 * on their staff record falls back to head office, matching createOrder
 * and the customers/orders scoping. Returns null for any-branch callers.
 */
export async function ownBranchId(req) {
  if (hasAnyBranchAccess(req)) return null;
  if (req.user?.branchId) return String(req.user.branchId);
  return String(await getHeadOfficeId());
}

/**
 * Resolves `?branchId=` + `?staffId=` into the effective report scope.
 *
 * `branchId`/`staffId` accept the UI sentinels 'all' (no filter) and —
 * for staffId only — 'me' (the caller). Returns `{ scope }` on success
 * or `{ status, error }` for a 400/404. `scope` is:
 * `{ branchId: string|null, staffId: string|null,
 *    branchForced: boolean, staffForced: boolean }`
 * where null means "all" for that dimension.
 */
export async function resolveReportScope(req, { branchId, staffId } = {}) {
  const anyBranch = hasAnyBranchAccess(req);
  const branchLogin = isBranchLogin(req);

  // Normalise sentinels: 'all'/'' = no filter. 'me' = the caller.
  const requestedBranch = branchId && branchId !== 'all' ? String(branchId) : null;
  let requestedStaff = staffId && staffId !== 'all' ? String(staffId) : null;
  if (requestedStaff === 'me') requestedStaff = req.user?.userId ? String(req.user.userId) : null;

  // Validate ids before they reach a query (an invalid id cast would
  // otherwise 500 inside Mongoose instead of answering 400).
  if (requestedBranch && !mongoose.isValidObjectId(requestedBranch)) {
    return { status: 400, error: 'branchId must be a valid branch id or "all"' };
  }
  if (requestedStaff && !mongoose.isValidObjectId(requestedStaff)) {
    return { status: 400, error: 'staffId must be a valid staff id, "all" or "me"' };
  }

  // An unknown branch/staff is a caller bug, not a scope question.
  let requestedBranchDoc = null;
  if (requestedBranch) {
    requestedBranchDoc = await Branch.findById(requestedBranch).select('_id').lean();
    if (!requestedBranchDoc) return { status: 404, error: 'Branch not found' };
  }
  let requestedStaffDoc = null;
  if (requestedStaff) {
    requestedStaffDoc = await Staff.findById(requestedStaff)
      .select('_id branchId role')
      .lean();
    if (!requestedStaffDoc) return { status: 404, error: 'Staff member not found' };
  }

  // Staff without pos:any-branch: branch AND staff both forced. The
  // default view is "My report"; any other staff filter is ignored.
  if (!anyBranch && !branchLogin) {
    return {
      scope: {
        branchId: await ownBranchId(req),
        staffId: req.user?.userId ? String(req.user.userId) : null,
        branchForced: true,
        staffForced: true,
      },
    };
  }

  // Branch login: branch forced to its branch; staff limited to staff of
  // that branch (or all of them). A staff member assigned elsewhere is
  // outside this login's scope, so the filter is ignored, not honoured.
  if (branchLogin) {
    const own = await ownBranchId(req);
    let staffIdOut = null;
    let staffForced = false;
    if (requestedStaffDoc) {
      const staffBranch = requestedStaffDoc.branchId ? String(requestedStaffDoc.branchId) : null;
      if (!staffBranch || staffBranch === own) {
        staffIdOut = String(requestedStaffDoc._id);
      } else {
        staffForced = true; // out-of-branch staff filter ignored; whole branch shown
      }
    }
    return { scope: { branchId: own, staffId: staffIdOut, branchForced: true, staffForced } };
  }

  // Any-branch caller (super admin / manager / admin with pos:any-branch):
  // any branch, any staff, or all. A branch+staff pair must agree — a
  // seller only counts for the branch they work at (staff with no branch
  // on record are legacy rows; the check only applies when one is set).
  if (requestedStaffDoc && requestedBranch) {
    const staffBranch = requestedStaffDoc.branchId ? String(requestedStaffDoc.branchId) : null;
    if (staffBranch && staffBranch !== requestedBranch) {
      return { status: 400, error: 'That staff member does not work at the selected branch' };
    }
  }
  return {
    scope: {
      branchId: requestedBranch,
      staffId: requestedStaff ? String(requestedStaffDoc._id) : null,
      branchForced: false,
      staffForced: false,
    },
  };
}
