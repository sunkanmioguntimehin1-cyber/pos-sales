import mongoose from 'mongoose';
import { Staff } from '../models/staff.model.js';
import { Branch } from '../models/branch.model.js';
import { DiscountRequest } from '../models/discountRequest.model.js';
import { getHeadOfficeId } from '../services/stock.service.js';
import { checkClockGate } from '../services/clockGate.service.js';
import { logActivity } from '../services/activity.service.js';
import {
  notifyOne,
  notifyBranchAdmins,
} from '../services/notification.service.js';
import { respondWithError } from '../utils/respondWithError.js';
import { parsePagination, paginationMeta } from '../utils/pagination.js';

/**
 * Discount requests — discounts by approval, never by toggle.
 *
 * The till asks for a percentage for one sale (typed per sale; the store
 * discount rate in Settings is only the suggested rate prefilled on the
 * form) and a super admin / admin approves or rejects it. createOrder
 * only discounts a sale backed by an approved, unexpired, unused request
 * for that branch, and spends the approval on the order — so a discount
 * can never be switched on at the till, reused on a second sale, or
 * applied after its hour runs out.
 *
 * Decisions are branch-scoped like leave (see decisionScopeError): the
 * system roles (super-admin / admin) decide any branch; a
 * `discounts:manage` holder (the `administrator` role) decides only
 * their own branch. Managers do not hold `discounts:manage`, so a
 * manager asks like everyone else. A branch login can request for its
 * till and view its branch's requests, but can never approve.
 *
 * Notifications follow the leave pattern: a new request fans out to the
 * branch admins / super admins (`discount.requested`, link opens the
 * Requests module with that request highlighted); the decision goes back
 * to the requester (`discount.approved` / `discount.rejected`).
 */

const BRANCH_ROLE_KEY = 'branch';
const SUPER_ADMIN_ROLES = ['super-admin', 'admin'];
/** An approval is good for one sale within one hour of being granted. */
const APPROVAL_WINDOW_MS = 60 * 60 * 1000;

const isSuperAdmin = (req) => SUPER_ADMIN_ROLES.includes(req.user?.role);
const hasPermission = (req, permission) =>
  (req.user?.permissions || []).includes(permission);
const canManageDiscounts = (req) => isSuperAdmin(req) || hasPermission(req, 'discounts:manage');
const isBranchLogin = (req) => req.user?.role === BRANCH_ROLE_KEY;

async function ownBranchId(req) {
  if (req.user?.branchId) return String(req.user.branchId);
  return String(await getHeadOfficeId());
}

/**
 * The branch-scope rule for discount decisions (approve / reject /
 * cancel-by-admin): the system roles decide any branch; a
 * `discounts:manage` holder decides only requests from their own branch.
 * Returns an error string naming the rule and both branches, or null
 * when the caller is in scope.
 */
async function decisionScopeError(req, request) {
  if (isSuperAdmin(req)) return null;
  const requestBranchId = String(request.branchId?._id || request.branchId || '');
  const own = await ownBranchId(req);
  if (!requestBranchId || requestBranchId === own) return null;
  const [requestBranch, ownBranch] = await Promise.all([
    Branch.findById(requestBranchId).select('name').lean(),
    Branch.findById(own).select('name').lean(),
  ]);
  return (
    `Discount decisions are branch-scoped: you can only decide discounts for your own branch ` +
    `(${ownBranch?.name || 'your branch'}). This request belongs to ` +
    `${requestBranch?.name || 'another branch'}.`
  );
}

/** In-app link for a discount request: the Requests module, with that request highlighted. */
function discountLink(requestId) {
  return requestId
    ? `/dashboard?section=requests&discountRequestId=${requestId}`
    : '/dashboard?section=requests';
}

function cleanText(value, max = 500) {
  if (value === undefined || value === null || value === '') return undefined;
  const text = String(value).trim().slice(0, max);
  return text || undefined;
}

function parseRate(value) {
  const rate = Number(value);
  if (!Number.isFinite(rate) || rate <= 0 || rate > 100) return null;
  return Math.round(rate * 100) / 100;
}

function presentRequest(request) {
  const branchRef = request.branchId;
  const requesterRef = request.requestedBy;
  const deciderRef = request.decidedBy;
  const expired =
    request.status === 'approved' &&
    request.expiresAt &&
    new Date(request.expiresAt).getTime() <= Date.now();
  return {
    id: String(request._id),
    requestedBy: requesterRef && typeof requesterRef === 'object' ? String(requesterRef._id) : request.requestedBy ? String(request.requestedBy) : null,
    requestedByName:
      request.requestedByName ??
      (requesterRef && typeof requesterRef === 'object' ? requesterRef.name : undefined),
    branchId: branchRef && typeof branchRef === 'object' ? String(branchRef._id) : request.branchId ? String(request.branchId) : null,
    branchName: branchRef && typeof branchRef === 'object' ? branchRef.name : undefined,
    requestedRate: request.requestedRate,
    reason: request.reason,
    saleTotal: request.saleTotal,
    itemCount: request.itemCount,
    status: request.status,
    expired: !!expired,
    decidedBy: deciderRef && typeof deciderRef === 'object' ? String(deciderRef._id) : request.decidedBy ? String(request.decidedBy) : null,
    decidedByName:
      request.decidedByName ??
      (deciderRef && typeof deciderRef === 'object' ? deciderRef.name : undefined),
    decisionNote: request.decisionNote,
    decidedAt: request.decidedAt,
    expiresAt: request.expiresAt,
    usedByOrderId: request.usedByOrderId ? String(request.usedByOrderId) : undefined,
    createdAt: request.createdAt,
    updatedAt: request.updatedAt,
  };
}

async function loadRequest(req) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) return { status: 400, error: 'Invalid discount request id' };
  const request = await DiscountRequest.findById(id)
    .populate('requestedBy', 'name branchId')
    .populate('branchId', 'name')
    .populate('decidedBy', 'name');
  if (!request) return { status: 404, error: 'Discount request not found' };
  return { request };
}

/** Can the caller see this request at all (list / read scoping)? */
async function visibleTo(req, request) {
  if (isSuperAdmin(req)) return true;
  const requestBranchId = String(request.branchId?._id || request.branchId || '');
  if (canManageDiscounts(req)) {
    return requestBranchId === (await ownBranchId(req));
  }
  if (isBranchLogin(req)) {
    return requestBranchId === (await ownBranchId(req));
  }
  // Everyone else: only their own requests.
  const requesterId = String(request.requestedBy?._id || request.requestedBy || '');
  return requesterId === String(req.user?.userId);
}

/**
 * POST /api/discount-requests — ask for a discount for the open sale.
 *
 * The request must name the staff member asking for it, verified by
 * their passcode at the till (the modal verifies the PIN via
 * /api/staff/verify-pin first; a wrong passcode never reaches this
 * endpoint). `staffId` is therefore required: the till login alone is
 * not enough, so the approvals panel and the Requests module can show
 * exactly who asked. The staff member must also pass the same sale
 * clock-gate as a seller — clocked in at this branch today, not off
 * and not on leave — judged by checkClockGate, the same check
 * createOrder uses, so the till and the server can never disagree.
 * Rate must be > 0 and ≤ 100. A new request supersedes the
 * requester's earlier pending/approved ones for the branch — they are
 * cancelled, so only one live request per till.
 */
export async function createDiscountRequest(req, res) {
  try {
    const rate = parseRate(req.body?.requestedRate);
    if (rate === null) {
      res.status(400).json({ error: 'Discount must be more than 0% and at most 100%' });
      return;
    }
    const staffId = req.body?.staffId;
    if (!staffId || !mongoose.isValidObjectId(staffId)) {
      res.status(400).json({
        error: 'Select the staff member requesting this discount and enter their passcode first',
      });
      return;
    }
    const branchId = req.body?.branchId || (await ownBranchId(req));
    if (!mongoose.isValidObjectId(branchId)) {
      res.status(400).json({ error: 'branchId must be a valid branch id' });
      return;
    }
    const branch = await Branch.findById(branchId).select('name').lean();
    if (!branch) {
      res.status(400).json({ error: 'Branch not found' });
      return;
    }
    const staff = await Staff.findOne({ _id: staffId, status: 'active' }).select('name branchId role').lean();
    if (!staff) {
      res.status(400).json({ error: 'Staff member not found' });
      return;
    }
    if (staff.role === BRANCH_ROLE_KEY) {
      res.status(403).json({ error: 'A branch login cannot request a discount — a staff member of this branch must ask for it' });
      return;
    }
    // Same gate as selling: clocked in at this branch today, not off
    // and not on approved leave. A staff member who cannot sell cannot
    // ask for a discount on a sale either.
    const gate = await checkClockGate({
      staffId: String(staff._id),
      staffName: staff.name,
      branchId: String(branchId),
      branchName: branch.name,
      action: 'requesting this discount',
    });
    if (!gate.ok) {
      res.status(gate.status || 403).json({ error: gate.error, code: gate.code });
      return;
    }
    // The till is one open sale: a fresh request replaces any earlier
    // live one from the same staff member, so an old approval can never
    // be spent on a different sale by mistake.
    await DiscountRequest.updateMany(
      { requestedBy: staff._id, branchId, status: { $in: ['pending', 'approved'] } },
      {
        $set: {
          status: 'cancelled',
          decidedBy: req.user.userId,
          decidedByName: req.user.name,
          decisionNote: 'Superseded by a new discount request',
          decidedAt: new Date(),
        },
      }
    );

    const request = await DiscountRequest.create({
      requestedBy: staff._id,
      requestedByName: staff.name,
      branchId,
      requestedRate: rate,
      reason: cleanText(req.body?.reason),
      saleTotal:
        typeof req.body?.saleTotal === 'number' && req.body.saleTotal >= 0
          ? Math.round(req.body.saleTotal * 100) / 100
          : undefined,
      itemCount:
        typeof req.body?.itemCount === 'number' && req.body.itemCount >= 0
          ? Math.floor(req.body.itemCount)
          : undefined,
    });

    await logActivity({
      req,
      branchId,
      type: 'discount.requested',
      summary: `${staff.name} requested a ${rate}% discount at ${branch.name}`,
      entityType: 'discount-request',
      entityId: request._id,
      metadata: { requestedRate: rate, saleTotal: request.saleTotal, itemCount: request.itemCount },
    });

    await notifyBranchAdmins(branchId, {
      type: 'discount.requested',
      title: `Discount requested — ${rate}% at ${branch.name}`,
      body:
        `${staff.name} asked for a ${rate}% discount` +
        (request.saleTotal !== undefined
          ? ` on a sale of ₦${Number(request.saleTotal).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
          : '') +
        (request.reason ? ` — ${request.reason}` : '') +
        '. Approve or reject it in Requests.',
      link: discountLink(request._id),
      entityType: 'discount-request',
      entityId: String(request._id),
    }, { excludeStaffId: req.user.userId });

    const populated = await DiscountRequest.findById(request._id)
      .populate('requestedBy', 'name branchId')
      .populate('branchId', 'name');
    res.status(201).json({ request: presentRequest(populated) });
  } catch (error) {
    respondWithError(res, error, { context: 'Create discount request error', message: 'Failed to request a discount' });
  }
}

/**
 * GET /api/discount-requests — list in scope. Super admin: every branch
 * (optional branchId / status filters). `discounts:manage` holders:
 * own branch only (a branch filter for another branch is ignored, never
 * an error and never a leak). Branch logins: their branch. Everyone
 * else: only their own requests.
 */
export async function getDiscountRequests(req, res) {
  try {
    const { page, limit, skip } = parsePagination(req.query);
    const filter = {};
    if (req.query?.status) filter.status = String(req.query.status);
    if (isSuperAdmin(req)) {
      if (req.query?.branchId && mongoose.isValidObjectId(req.query.branchId)) {
        filter.branchId = req.query.branchId;
      }
    } else if (canManageDiscounts(req) || isBranchLogin(req)) {
      filter.branchId = await ownBranchId(req);
    } else {
      filter.requestedBy = req.user.userId;
    }
    const [requests, total] = await Promise.all([
      DiscountRequest.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('requestedBy', 'name branchId')
        .populate('branchId', 'name')
        .populate('decidedBy', 'name')
        .lean(),
      DiscountRequest.countDocuments(filter),
    ]);
    res.json({
      requests: requests.map(presentRequest),
      pagination: paginationMeta(total, page, limit),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get discount requests error', message: 'Failed to get discount requests' });
  }
}

/** GET /api/discount-requests/:id — one request, for status polling at the till. */
export async function getDiscountRequest(req, res) {
  try {
    const loaded = await loadRequest(req);
    if (loaded.error) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    if (!(await visibleTo(req, loaded.request))) {
      res.status(403).json({ error: 'This discount request is not available for your branch or role' });
      return;
    }
    res.json({ request: presentRequest(loaded.request) });
  } catch (error) {
    respondWithError(res, error, { context: 'Get discount request error', message: 'Failed to get discount request' });
  }
}

/**
 * POST /api/discount-requests/:id/approve — approve a pending request.
 * Branch-scoped like leave (see decisionScopeError). The approval is
 * good for one sale within the next hour (`expiresAt`).
 * `discounts:manage` only (route-enforced).
 */
export async function approveDiscountRequest(req, res) {
  try {
    const loaded = await loadRequest(req);
    if (loaded.error) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    const { request } = loaded;
    const scopeError = await decisionScopeError(req, request);
    if (scopeError) {
      res.status(403).json({ error: scopeError });
      return;
    }
    if (request.status !== 'pending') {
      res.status(409).json({ error: `This discount request is already ${request.status}` });
      return;
    }
    const now = new Date();
    request.status = 'approved';
    request.decidedBy = req.user.userId;
    request.decidedByName = req.user.name;
    request.decisionNote = cleanText(req.body?.note);
    request.decidedAt = now;
    request.expiresAt = new Date(now.getTime() + APPROVAL_WINDOW_MS);
    await request.save();

    await logActivity({
      req,
      branchId: request.branchId,
      type: 'discount.approved',
      summary: `${req.user.name} approved a ${request.requestedRate}% discount for ${request.requestedByName || 'the till'}`,
      entityType: 'discount-request',
      entityId: request._id,
      metadata: { requestedRate: request.requestedRate },
    });

    await notifyOne({
      recipientId: request.requestedBy?._id || request.requestedBy,
      branchId: request.branchId,
      type: 'discount.approved',
      title: `Discount approved — ${request.requestedRate}%`,
      body:
        `${req.user.name} approved your ${request.requestedRate}% discount request` +
        (request.decisionNote ? ` — ${request.decisionNote}` : '') +
        '. It is good for this sale for the next hour.',
      link: '/dashboard?section=pos',
      entityType: 'discount-request',
      entityId: String(request._id),
    });

    const populated = await DiscountRequest.findById(request._id)
      .populate('requestedBy', 'name branchId')
      .populate('branchId', 'name')
      .populate('decidedBy', 'name');
    res.json({ request: presentRequest(populated) });
  } catch (error) {
    respondWithError(res, error, { context: 'Approve discount request error', message: 'Failed to approve discount request' });
  }
}

/**
 * POST /api/discount-requests/:id/reject — reject a pending request.
 * A note is required: the staff member at the till deserves to know
 * why. Branch-scoped like approve. `discounts:manage` only.
 */
export async function rejectDiscountRequest(req, res) {
  try {
    const loaded = await loadRequest(req);
    if (loaded.error) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    const { request } = loaded;
    const note = cleanText(req.body?.note);
    if (!note) {
      res.status(400).json({ error: 'A note is required to reject a discount — the staff member needs to know why' });
      return;
    }
    const scopeError = await decisionScopeError(req, request);
    if (scopeError) {
      res.status(403).json({ error: scopeError });
      return;
    }
    if (request.status !== 'pending') {
      res.status(409).json({ error: `This discount request is already ${request.status}` });
      return;
    }
    request.status = 'rejected';
    request.decidedBy = req.user.userId;
    request.decidedByName = req.user.name;
    request.decisionNote = note;
    request.decidedAt = new Date();
    await request.save();

    await logActivity({
      req,
      branchId: request.branchId,
      type: 'discount.rejected',
      summary: `${req.user.name} rejected a ${request.requestedRate}% discount for ${request.requestedByName || 'the till'} — ${note}`,
      entityType: 'discount-request',
      entityId: request._id,
      metadata: { requestedRate: request.requestedRate, note },
    });

    await notifyOne({
      recipientId: request.requestedBy?._id || request.requestedBy,
      branchId: request.branchId,
      type: 'discount.rejected',
      title: `Discount rejected — ${request.requestedRate}%`,
      body: `${req.user.name} rejected your ${request.requestedRate}% discount request — ${note}`,
      link: '/dashboard?section=pos',
      entityType: 'discount-request',
      entityId: String(request._id),
    });

    const populated = await DiscountRequest.findById(request._id)
      .populate('requestedBy', 'name branchId')
      .populate('branchId', 'name')
      .populate('decidedBy', 'name');
    res.json({ request: presentRequest(populated) });
  } catch (error) {
    respondWithError(res, error, { context: 'Reject discount request error', message: 'Failed to reject discount request' });
  }
}

/**
 * POST /api/discount-requests/:id/cancel — withdraw a pending (or still
 * live approved) request. The requester, or an in-scope admin. The till
 * calls this when the cart is cleared or the sale completes without the
 * discount, so a live approval never carries over to the next sale.
 */
export async function cancelDiscountRequest(req, res) {
  try {
    const loaded = await loadRequest(req);
    if (loaded.error) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    const { request } = loaded;
    const isRequester =
      String(request.requestedBy?._id || request.requestedBy) === String(req.user?.userId);
    if (!isRequester) {
      if (!canManageDiscounts(req)) {
        res.status(403).json({ error: 'Only the staff member who requested this discount, or an admin for this branch, can cancel it' });
        return;
      }
      const scopeError = await decisionScopeError(req, request);
      if (scopeError) {
        res.status(403).json({ error: scopeError });
        return;
      }
    }
    if (request.status !== 'pending' && request.status !== 'approved') {
      res.status(409).json({ error: `This discount request is already ${request.status} and cannot be cancelled` });
      return;
    }
    request.status = 'cancelled';
    request.decidedBy = req.user.userId;
    request.decidedByName = req.user.name;
    request.decisionNote = cleanText(req.body?.note) || 'Cancelled';
    request.decidedAt = new Date();
    await request.save();

    const populated = await DiscountRequest.findById(request._id)
      .populate('requestedBy', 'name branchId')
      .populate('branchId', 'name')
      .populate('decidedBy', 'name');
    res.json({ request: presentRequest(populated) });
  } catch (error) {
    respondWithError(res, error, { context: 'Cancel discount request error', message: 'Failed to cancel discount request' });
  }
}
