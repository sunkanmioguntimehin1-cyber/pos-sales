import mongoose from 'mongoose';
import {
  LeaveRequest,
  DiscountRequest,
  TransferRequest,
  RoleDeleteRequest,
  OffDay,
  PatternOffDayException,
  Staff,
} from '../models/index.js';
import { getHeadOfficeId } from '../services/stock.service.js';
import { respondWithError } from '../utils/respondWithError.js';
import { parsePagination, paginationMeta } from '../utils/pagination.js';

/**
 * Requests module — every request and approval in one place, per branch.
 *
 * One unified, read-only overview aggregating the request/approval
 * lifecycles that already exist: LeaveRequest, DiscountRequest,
 * TransferRequest, RoleDeleteRequest, plus OffDay records (marks, not
 * approvals) and PatternOffDayException rows (a pattern off day an
 * admin/staff member cancelled for one date). This module decides
 * NOTHING itself: approving or rejecting from here calls the existing
 * endpoints for each kind, with their existing permission and
 * branch-scope checks — the server there is still the enforcer, and a
 * 403 from it is shown, not hidden.
 *
 * Scoping follows the Reports rulebook:
 * - super admin (system roles): every branch;
 * - general admin / manager / branch login: their own branch only
 *   (a branchId filter for another branch is ignored, never an error
 *   and never a leak);
 * - everyone else (staff/cashier): only their own requests.
 * Role-delete requests have no branch, so non-super-admins see them
 * only when they are the requester. Off days are view-only records.
 *
 * One record per kind, normalised to:
 *   { id, kind, kindLabel, branchId, branchName, requestedBy,
 *     requestedByName, summary, status, createdAt, decidedBy,
 *     decidedByName, decidedAt, note, entityId, link, expired?,
 *     decideBranchId? }
 * `decideBranchId` is the branch whose admin decides the item (the
 * source branch for a transfer — the destination branch is shown as
 * branchName); it is only present where it differs from branchId, so
 * the UI can hide decide buttons it knows the viewer cannot use
 * without guessing at each kind's rule. The decide endpoints still
 * re-check everything server-side.
 * `id` is prefixed with the kind so it is unique across kinds;
 * `entityId` is the underlying record's id (what the decide endpoints
 * take). Off-day rows carry status 'active'; a cancelled pattern off
 * day carries status 'cancelled' with the canceller as decidedBy.
 *
 * Pagination is applied AFTER merging (pending first, then newest):
 * each kind is fetched bounded (PER_KIND_CAP) and the merged list is
 * sliced. Request volumes are small, and a cross-collection page can
 * never be sliced correctly at the database — the cap is named here
 * so the trade-off is visible.
 */

const SUPER_ADMIN_ROLES = ['super-admin', 'admin'];
const BRANCH_ROLE_KEY = 'branch';
/** Bounded per-kind fetch before the in-memory merge + page slice. */
const PER_KIND_CAP = 200;

const KIND_LABELS = {
  leave: 'Leave',
  discount: 'Discount',
  transfer: 'Transfer',
  'role-delete': 'Role deletion',
  'off-day': 'Off day',
};

const LEAVE_TYPE_LABELS = { annual: 'Annual', sick: 'Sick', unpaid: 'Unpaid' };

const isSuperAdmin = (req) => SUPER_ADMIN_ROLES.includes(req.user?.role);
const isBranchLogin = (req) => req.user?.role === BRANCH_ROLE_KEY;

async function ownBranchId(req) {
  if (req.user?.branchId) return String(req.user.branchId);
  return String(await getHeadOfficeId());
}

function fmtDate(value) {
  if (!value) return '';
  return new Date(value).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function fmtMoney(value) {
  return `₦${Number(value).toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function refId(ref) {
  if (!ref) return null;
  return typeof ref === 'object' ? String(ref._id || ref) : String(ref);
}

function refName(ref, fallback) {
  if (ref && typeof ref === 'object' && ref.name) return ref.name;
  return fallback;
}

function baseItem(kind, record, overrides) {
  return {
    id: `${kind}:${String(record._id)}`,
    kind,
    kindLabel: KIND_LABELS[kind],
    entityId: String(record._id),
    createdAt: record.createdAt,
    ...overrides,
  };
}

function leaveSummary(request) {
  const type = LEAVE_TYPE_LABELS[request.type || 'annual'] || 'Annual';
  const days = request.days;
  const dayWord = `${days} day${days === 1 ? '' : 's'}`;
  const half = request.halfDay ? ` (${request.halfDay})` : '';
  return `${type} leave, ${dayWord}${half}, ${fmtDate(request.startDate)} → ${fmtDate(request.endDate)}`;
}

function discountSummary(request) {
  const sale =
    request.saleTotal !== undefined && request.saleTotal !== null
      ? ` — ${fmtMoney(request.saleTotal)} sale`
      : '';
  return `Discount ${request.requestedRate}%${sale}`;
}

function transferSummary(request) {
  const from = refName(request.fromBranchId, 'a branch');
  const to = refName(request.toBranchId, 'a branch');
  const size = request.size ? ` (Size ${request.size})` : '';
  return `Transfer ${request.quantity}× ${request.productName}${size} — ${from} → ${to}`;
}

export async function getRequests(req, res) {
  try {
    const pagination = parsePagination(req.query);
    if (pagination.error) {
      res.status(400).json({ error: pagination.error });
      return;
    }
    const { page, limit, skip } = pagination;
    const typeFilter = req.query?.type ? String(req.query.type) : null;
    const statusFilter = req.query?.status ? String(req.query.status) : null;
    const search = req.query?.search ? String(req.query.search).trim() : '';
    const branchFilter =
      req.query?.branchId && mongoose.isValidObjectId(req.query.branchId)
        ? String(req.query.branchId)
        : null;

    const superAdmin = isSuperAdmin(req);
    const ownBranch = await ownBranchId(req);
    // Which branch the caller may see: super admin any (or the filter),
    // branch-scoped viewers their own branch, staff no branch filter —
    // their own requests only, across branches they have worked in.
    const visibleBranchId = superAdmin ? branchFilter : ownBranch;
    const ownOnly = !superAdmin && !isBranchLogin(req) && !['administrator', 'manager', 'mid-admin'].includes(req.user?.role);
    const userId = String(req.user?.userId || '');

    const searchRegex = search ? new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null;
    // Name search needs staff ids: several kinds store the requester
    // only as an ObjectId, with the name on the Staff record.
    let nameStaffIds = [];
    if (searchRegex) {
      nameStaffIds = (await Staff.find({ name: searchRegex }).select('_id').lean()).map((s) => s._id);
    }

    const wants = (kind) => !typeFilter || typeFilter === kind;
    // Off days are view-only records: an OffDay row is 'active', a
    // cancelled pattern day is 'cancelled'. Other kinds carry their own
    // status field; a status filter only fetches kinds that can hold it.
    const statusApplies = (kind, statuses) =>
      !statusFilter || statuses.includes(statusFilter);

    const items = [];

    // --- Leave -------------------------------------------------------
    if (wants('leave') && statusApplies('leave', ['pending', 'approved', 'rejected', 'withdrawn', 'cancelled'])) {
      const filter = {};
      if (statusFilter) filter.status = statusFilter;
      if (visibleBranchId) filter.branchId = visibleBranchId;
      if (ownOnly) filter.staffId = userId;
      if (searchRegex) {
        filter.$or = [
          { staffId: { $in: nameStaffIds } },
          { reason: searchRegex },
          { decisionNote: searchRegex },
        ];
      }
      const rows = await LeaveRequest.find(filter)
        .sort({ createdAt: -1 })
        .limit(PER_KIND_CAP)
        .populate('staffId', 'name branchId')
        .populate('branchId', 'name')
        .populate('decidedBy', 'name')
        .lean();
      for (const row of rows) {
        items.push(baseItem('leave', row, {
          branchId: refId(row.branchId),
          branchName: refName(row.branchId),
          requestedBy: refId(row.staffId),
          requestedByName: refName(row.staffId),
          summary: leaveSummary(row),
          status: row.status,
          decidedBy: refId(row.decidedBy),
          decidedByName: refName(row.decidedBy),
          decidedAt: row.decidedAt,
          note: row.decisionNote || row.reason,
          link: `/dashboard?section=leave&requestId=${String(row._id)}`,
        }));
      }
    }

    // --- Discount ----------------------------------------------------
    if (wants('discount') && statusApplies('discount', ['pending', 'approved', 'rejected', 'cancelled', 'used'])) {
      const filter = {};
      if (statusFilter) filter.status = statusFilter;
      if (visibleBranchId) filter.branchId = visibleBranchId;
      if (ownOnly) filter.requestedBy = userId;
      if (searchRegex) {
        filter.$or = [
          { requestedBy: { $in: nameStaffIds } },
          { requestedByName: searchRegex },
          { reason: searchRegex },
          { decisionNote: searchRegex },
        ];
      }
      const rows = await DiscountRequest.find(filter)
        .sort({ createdAt: -1 })
        .limit(PER_KIND_CAP)
        .populate('requestedBy', 'name branchId')
        .populate('branchId', 'name')
        .populate('decidedBy', 'name')
        .lean();
      for (const row of rows) {
        const expired =
          row.status === 'approved' &&
          row.expiresAt &&
          new Date(row.expiresAt).getTime() <= Date.now();
        items.push(baseItem('discount', row, {
          branchId: refId(row.branchId),
          branchName: refName(row.branchId),
          requestedBy: refId(row.requestedBy),
          requestedByName: refName(row.requestedBy, row.requestedByName),
          summary: discountSummary(row),
          status: row.status,
          expired: !!expired,
          decidedBy: refId(row.decidedBy),
          decidedByName: refName(row.decidedBy, row.decidedByName),
          decidedAt: row.decidedAt,
          note: row.decisionNote || row.reason,
          link: `/dashboard?section=requests&discountRequestId=${String(row._id)}`,
        }));
      }
    }

    // --- Transfer ----------------------------------------------------
    if (wants('transfer') && statusApplies('transfer', ['pending', 'approved', 'rejected', 'cancelled'])) {
      const filter = {};
      if (statusFilter) filter.status = statusFilter;
      // A transfer belongs to two branches: a branch-scoped viewer sees
      // it when EITHER end is their branch (they asked for it, or it was
      // asked of them).
      if (visibleBranchId) {
        filter.$or = [{ fromBranchId: visibleBranchId }, { toBranchId: visibleBranchId }];
      }
      if (ownOnly) {
        filter.requestedBy = userId;
      }
      if (searchRegex) {
        const textOr = [
          { requestedBy: { $in: nameStaffIds } },
          { productName: searchRegex },
          { note: searchRegex },
          { rejectionReason: searchRegex },
        ];
        filter.$and = [{ $or: filter.$or || [{}] }, { $or: textOr }];
        delete filter.$or;
      }
      const rows = await TransferRequest.find(filter)
        .sort({ createdAt: -1 })
        .limit(PER_KIND_CAP)
        .populate('requestedBy', 'name branchId')
        .populate('fromBranchId', 'name')
        .populate('toBranchId', 'name')
        .populate('decidedBy', 'name')
        .lean();
      for (const row of rows) {
        items.push(baseItem('transfer', row, {
          branchId: refId(row.toBranchId),
          branchName: refName(row.toBranchId),
          decideBranchId: refId(row.fromBranchId),
          requestedBy: refId(row.requestedBy),
          requestedByName: refName(row.requestedBy),
          summary: transferSummary(row),
          status: row.status,
          decidedBy: refId(row.decidedBy),
          decidedByName: refName(row.decidedBy),
          decidedAt: row.decidedAt,
          note: row.rejectionReason || row.note,
          link: '/dashboard?section=transfers',
        }));
      }
    }

    // --- Role deletion -----------------------------------------------
    if (wants('role-delete') && statusApplies('role-delete', ['pending', 'approved', 'rejected'])) {
      const filter = {};
      if (statusFilter) filter.status = statusFilter;
      // No branch on a role request: super admin sees all; everyone
      // else only their own. A branch filter hides the kind entirely.
      if (branchFilter && !superAdmin) {
        // Non-super-admin with a branch filter: nothing to show here.
      } else if (!superAdmin) {
        filter.requestedBy = userId;
      }
      if (searchRegex) {
        filter.$or = [
          { requestedBy: { $in: nameStaffIds } },
          { requestedByName: searchRegex },
          { reviewedByName: searchRegex },
          { roleName: searchRegex },
          { reason: searchRegex },
        ];
      }
      const rows =
        branchFilter && !superAdmin
          ? []
          : await RoleDeleteRequest.find(filter)
              .sort({ createdAt: -1 })
              .limit(PER_KIND_CAP)
              .populate('requestedBy', 'name branchId')
              .populate('reviewedBy', 'name')
              .lean();
      for (const row of rows) {
        items.push(baseItem('role-delete', row, {
          branchId: null,
          branchName: undefined,
          requestedBy: refId(row.requestedBy),
          requestedByName: refName(row.requestedBy, row.requestedByName),
          summary: `Delete role "${row.roleName}"`,
          status: row.status,
          decidedBy: refId(row.reviewedBy),
          decidedByName: refName(row.reviewedBy, row.reviewedByName),
          decidedAt: row.reviewedAt,
          note: row.reviewNote || row.reason,
          link: '/dashboard?section=roles',
        }));
      }
    }

    // --- Off days (view-only records) --------------------------------
    if (wants('off-day')) {
      if (!statusFilter || statusFilter === 'active') {
        const filter = {};
        if (visibleBranchId) filter.branchId = visibleBranchId;
        if (ownOnly) filter.staffId = userId;
        if (searchRegex) {
          filter.$or = [{ staffId: { $in: nameStaffIds } }, { reason: searchRegex }];
        }
        const rows = await OffDay.find(filter)
          .sort({ createdAt: -1 })
          .limit(PER_KIND_CAP)
          .populate('staffId', 'name branchId')
          .populate('branchId', 'name')
          .populate('createdBy', 'name')
          .lean();
        for (const row of rows) {
          items.push(baseItem('off-day', row, {
            branchId: refId(row.branchId),
            branchName: refName(row.branchId),
            requestedBy: refId(row.staffId),
            requestedByName: refName(row.staffId),
            summary: `Off day — ${fmtDate(row.date)}${row.reason ? ` (${row.reason})` : ''}`,
            status: 'active',
            decidedBy: refId(row.createdBy),
            decidedByName: refName(row.createdBy, row.createdByName),
            decidedAt: row.createdAt,
            note: row.reason,
            link: '/dashboard?section=leave',
          }));
        }
      }
      // A pattern off day cancelled for one date: the exception row is
      // the record that it was cancelled, and by whom.
      if (!statusFilter || statusFilter === 'cancelled') {
        const filter = {};
        if (visibleBranchId) filter.branchId = visibleBranchId;
        if (ownOnly) filter.staffId = userId;
        if (searchRegex) {
          filter.$or = [{ staffId: { $in: nameStaffIds } }, { reason: searchRegex }];
        }
        const rows = await PatternOffDayException.find(filter)
          .sort({ createdAt: -1 })
          .limit(PER_KIND_CAP)
          .populate('staffId', 'name branchId')
          .populate('branchId', 'name')
          .populate('cancelledBy', 'name')
          .lean();
        for (const row of rows) {
          items.push(baseItem('off-day', row, {
            branchId: refId(row.branchId),
            branchName: refName(row.branchId),
            requestedBy: refId(row.staffId),
            requestedByName: refName(row.staffId),
            summary: `Off day cancelled — ${fmtDate(row.date)} (works instead)${row.reason ? ` (${row.reason})` : ''}`,
            status: 'cancelled',
            decidedBy: refId(row.cancelledBy),
            decidedByName: refName(row.cancelledBy, row.cancelledByName),
            decidedAt: row.createdAt,
            note: row.reason,
            link: '/dashboard?section=leave',
          }));
        }
      }
    }

    // Pending first, then newest. (Off-day 'active' rows sort with the
    // rest by date; pending approvals always surface first.)
    const pendingRank = (status) => (status === 'pending' ? 0 : 1);
    items.sort((a, b) => {
      const rank = pendingRank(a.status) - pendingRank(b.status);
      if (rank !== 0) return rank;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    const total = items.length;
    const pageItems = items.slice(skip, skip + limit);
    res.json({
      requests: pageItems,
      pagination: paginationMeta(pagination, total),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get requests error', message: 'Failed to get requests' });
  }
}
