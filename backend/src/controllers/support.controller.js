import mongoose from 'mongoose';
import {
  SupportTicket,
  SUPPORT_TYPES,
  SUPPORT_STATUSES,
  SUPPORT_PRIORITIES,
} from '../models/supportTicket.model.js';
import { Branch } from '../models/branch.model.js';
import { Staff } from '../models/staff.model.js';
import { Role } from '../models/role.model.js';
import { getHeadOfficeId } from '../services/stock.service.js';
import { logActivity } from '../services/activity.service.js';
import { respondWithError } from '../utils/respondWithError.js';
import { parsePagination, paginationMeta } from '../utils/pagination.js';

/**
 * Support tickets: staff/branch reports and customer product requests.
 *
 * Visibility rule (server-enforced on every read/write):
 *  - `support:manage` (admin / super admin by default) sees and manages
 *    every branch's tickets: status, assignee, priority, comments.
 *  - Everyone else with `support:view-own` sees tickets from their own
 *    branch, plus any ticket they created or were named reporter on (so a
 *    staff member who moves branch keeps their own thread). A branch login
 *    therefore only ever sees its own branch's tickets.
 *  - A ticket outside that scope is a 404, not a 403 — its existence is
 *    not leaked to another branch.
 *
 * Attribution: the signed-in account is always `createdBy`. A personal
 * login is also the reporter. A shared branch login (no passcode) may
 * optionally name the staff member raising it (`reportedByStaffId`),
 * validated to be active staff of that same branch; without one the ticket
 * is attributed to the branch itself. This is attribution, never
 * authentication — nothing here verifies a passcode.
 */

/**
 * Activity-log wiring (shared helper from the attendance/activity work —
 * never throws, so it cannot fail the ticket write it describes).
 * Customer phone is deliberately kept out of the log metadata.
 */
async function noteSupportActivity(req, type, summary, ticket, metadata = {}) {
  await logActivity({
    req,
    type,
    summary,
    entityType: 'supportTicket',
    entityId: ticket._id,
    branchId: ticket.branchId?._id ?? ticket.branchId,
    branchName: ticket.branchName,
    metadata: { ticketType: ticket.type, status: ticket.status, priority: ticket.priority, ...metadata },
  });
}

const BRANCH_ROLE_KEY = 'branch';

function canonicalId(value) {
  if (typeof value !== 'string' || !mongoose.isValidObjectId(value)) return null;
  return value.toLowerCase();
}

/** Trimmed string field, '' when absent; null when present but not text/too long. */
function cleanText(value, maxLength) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length <= maxLength ? trimmed : null;
}

function canManage(req) {
  return (req.user?.permissions || []).includes('support:manage');
}

/** Mongo filter for everything this caller may see. */
function visibilityFilter(req) {
  if (canManage(req)) return {};
  const or = [{ createdBy: req.user.userId }, { reportedByStaffId: req.user.userId }];
  if (req.user.branchId) or.push({ branchId: req.user.branchId });
  return { $or: or };
}

function canSeeTicket(req, ticket) {
  if (canManage(req)) return true;
  const userId = String(req.user.userId);
  if (String(ticket.createdBy?._id ?? ticket.createdBy) === userId) return true;
  if (ticket.reportedByStaffId && String(ticket.reportedByStaffId?._id ?? ticket.reportedByStaffId) === userId) {
    return true;
  }
  return Boolean(req.user.branchId) && String(ticket.branchId?._id ?? ticket.branchId) === String(req.user.branchId);
}

async function populateTicket(ticket) {
  await ticket.populate([
    { path: 'branchId', select: 'name type' },
    { path: 'createdBy', select: 'name role' },
    { path: 'reportedByStaffId', select: 'name role' },
    { path: 'assigneeId', select: 'name role' },
  ]);
  return ticket;
}

/**
 * Resolves the optional reporter named by a branch login. Returns
 * { staff } | { error } | {} (no reporter named). Only a branch login may
 * name someone else, and only active staff of its own branch — the same
 * exact-branch rule the POS picker enforces for selling.
 */
async function resolveReporter(req, rawReporterId, branchId) {
  if (rawReporterId === undefined || rawReporterId === null || rawReporterId === '') return {};
  if (req.user.role !== BRANCH_ROLE_KEY) {
    return { error: 'Only a branch login can name another staff member as the reporter' };
  }
  const reporterId = canonicalId(rawReporterId);
  if (!reporterId) return { error: 'reportedByStaffId must be a valid staff id' };
  const staff = await Staff.findById(reporterId).select('name role status branchId').lean();
  if (!staff || staff.status !== 'active' || staff.role === BRANCH_ROLE_KEY) {
    return { error: 'Reporter must be an active staff member of this branch' };
  }
  if (!staff.branchId || String(staff.branchId) !== String(branchId)) {
    return { error: 'Reporter must be a staff member of this branch' };
  }
  return { staff };
}

export async function getSupportTickets(req, res) {
  try {
    const { status, type, branchId, priority, search } = req.query;
    const pagination = parsePagination(req.query);
    if (pagination.error) {
      res.status(400).json({ error: pagination.error });
      return;
    }

    const conditions = [visibilityFilter(req)];

    if (status && status !== 'all') {
      if (!SUPPORT_STATUSES.includes(status)) {
        res.status(400).json({ error: `status must be one of ${SUPPORT_STATUSES.join(', ')}` });
        return;
      }
      conditions.push({ status });
    }
    if (type && type !== 'all') {
      if (!SUPPORT_TYPES.includes(type)) {
        res.status(400).json({ error: `type must be one of ${SUPPORT_TYPES.join(', ')}` });
        return;
      }
      conditions.push({ type });
    }
    if (priority && priority !== 'all') {
      if (!SUPPORT_PRIORITIES.includes(priority)) {
        res.status(400).json({ error: `priority must be one of ${SUPPORT_PRIORITIES.join(', ')}` });
        return;
      }
      conditions.push({ priority });
    }
    if (branchId && branchId !== 'all') {
      const canonicalBranchId = canonicalId(branchId);
      if (!canonicalBranchId) {
        res.status(400).json({ error: 'branchId must be a valid branch id' });
        return;
      }
      // ANDed with the visibility scope, so a branch login filtering by
      // another branch simply gets an empty list — never that branch's tickets.
      conditions.push({ branchId: canonicalBranchId });
    }
    if (search && String(search).trim()) {
      const term = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = { $regex: term, $options: 'i' };
      conditions.push({
        $or: [
          { title: regex },
          { description: regex },
          { customerName: regex },
          { customerPhone: regex },
          { reportedByName: regex },
          { createdByName: regex },
          { 'productRequest.productName': regex },
        ],
      });
    }

    const filter = conditions.length === 1 ? conditions[0] : { $and: conditions };
    const [tickets, total] = await Promise.all([
      SupportTicket.find(filter)
        .populate('branchId', 'name type')
        .populate('createdBy', 'name role')
        .populate('reportedByStaffId', 'name role')
        .populate('assigneeId', 'name role')
        .sort({ updatedAt: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      SupportTicket.countDocuments(filter),
    ]);

    res.json({ tickets, pagination: paginationMeta(pagination, total) });
  } catch (error) {
    respondWithError(res, error, { context: 'Get support tickets error', message: 'Failed to get support tickets' });
  }
}

/** Scoped counts for the sidebar badge / screen summary. */
export async function getSupportCounts(req, res) {
  try {
    const rows = await SupportTicket.aggregate([
      { $match: visibilityFilter(req) },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]);
    const byStatus = Object.fromEntries(SUPPORT_STATUSES.map((status) => [status, 0]));
    for (const row of rows) byStatus[row._id] = row.count;
    res.json({
      counts: byStatus,
      // "Needs attention" for the badge: not yet resolved or closed.
      openCount: byStatus.open + byStatus.in_progress,
      canManage: canManage(req),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get support counts error', message: 'Failed to get support counts' });
  }
}

/** Staff who can be assigned a ticket: active holders of `support:manage`. */
export async function getSupportAssignees(req, res) {
  try {
    const managerRoles = await Role.find({ permissions: 'support:manage' }, { key: 1, name: 1 }).lean();
    const roleNames = new Map(managerRoles.map((role) => [role.key, role.name]));
    const staff = await Staff.find({
      role: { $in: [...roleNames.keys()] },
      status: 'active',
    })
      .select('name role')
      .sort({ name: 1 })
      .lean();
    res.json({
      assignees: staff.map((member) => ({
        id: String(member._id),
        name: member.name,
        role: member.role,
        roleName: roleNames.get(member.role) ?? member.role,
      })),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get support assignees error', message: 'Failed to get support assignees' });
  }
}

export async function getSupportTicket(req, res) {
  try {
    const ticketId = canonicalId(req.params.ticketId);
    if (!ticketId) {
      res.status(400).json({ error: 'Invalid support ticket id' });
      return;
    }
    const ticket = await SupportTicket.findById(ticketId);
    if (!ticket || !canSeeTicket(req, ticket)) {
      res.status(404).json({ error: 'Support ticket not found' });
      return;
    }
    res.json({ ticket: await populateTicket(ticket) });
  } catch (error) {
    respondWithError(res, error, { context: 'Get support ticket error', message: 'Failed to get support ticket' });
  }
}

export async function createSupportTicket(req, res) {
  try {
    const body = req.body ?? {};

    const type = body.type === undefined ? 'issue' : body.type;
    if (!SUPPORT_TYPES.includes(type)) {
      res.status(400).json({ error: `type must be one of ${SUPPORT_TYPES.join(', ')}` });
      return;
    }
    const priority = body.priority === undefined ? 'normal' : body.priority;
    if (!SUPPORT_PRIORITIES.includes(priority)) {
      res.status(400).json({ error: `priority must be one of ${SUPPORT_PRIORITIES.join(', ')}` });
      return;
    }

    const title = cleanText(body.title, 200);
    const description = cleanText(body.description, 4000);
    const customerName = cleanText(body.customerName, 120);
    const customerPhone = cleanText(body.customerPhone, 40);
    if (title === null || description === null || customerName === null || customerPhone === null) {
      res.status(400).json({ error: 'Title, description and customer details must be text within their length limits' });
      return;
    }

    // Product-request details are only stored for that type; sending them
    // on an issue is ignored rather than half-recorded.
    let productRequest;
    if (type === 'product_request') {
      const raw = body.productRequest ?? {};
      const productName = cleanText(raw.productName, 200);
      const categorySuggestion = cleanText(raw.categorySuggestion, 120);
      const sizeStoneNotes = cleanText(raw.sizeStoneNotes, 500);
      if (productName === null || categorySuggestion === null || sizeStoneNotes === null) {
        res.status(400).json({ error: 'Product request fields must be text within their length limits' });
        return;
      }
      if (!productName) {
        res.status(400).json({ error: 'A product request needs the product name the customer asked for' });
        return;
      }
      let quantityWanted;
      if (raw.quantityWanted !== undefined && raw.quantityWanted !== null && raw.quantityWanted !== '') {
        quantityWanted = Number(raw.quantityWanted);
        if (!Number.isInteger(quantityWanted) || quantityWanted < 1 || quantityWanted > 100000) {
          res.status(400).json({ error: 'Quantity wanted must be a whole number of at least 1' });
          return;
        }
      }
      if (raw.customerWaiting !== undefined && typeof raw.customerWaiting !== 'boolean') {
        res.status(400).json({ error: 'customerWaiting must be true or false' });
        return;
      }
      productRequest = {
        productName,
        categorySuggestion: categorySuggestion || undefined,
        sizeStoneNotes: sizeStoneNotes || undefined,
        quantityWanted,
        customerWaiting: raw.customerWaiting === true,
      };
    }

    const finalTitle = title || (productRequest ? `New product request: ${productRequest.productName}` : '');
    if (!finalTitle) {
      res.status(400).json({ error: 'A title is required' });
      return;
    }
    if (type !== 'product_request' && !description) {
      res.status(400).json({ error: 'A description is required' });
      return;
    }

    // Branch is auto-filled from the creator. Only `support:manage`
    // holders may raise a ticket for a different branch (e.g. admin
    // logging a phone report from a branch); anyone else naming another
    // branch is rejected rather than silently re-filed.
    let branchId = req.user.branchId || null;
    if (body.branchId !== undefined && body.branchId !== null && body.branchId !== '') {
      const requestedBranchId = canonicalId(body.branchId);
      if (!requestedBranchId) {
        res.status(400).json({ error: 'branchId must be a valid branch id' });
        return;
      }
      if (!canManage(req) && branchId && requestedBranchId !== String(branchId)) {
        res.status(403).json({ error: 'You can only raise support tickets for your own branch' });
        return;
      }
      branchId = requestedBranchId;
    }
    if (!branchId) branchId = String(await getHeadOfficeId());

    const branch = await Branch.findById(branchId).select('name status').lean();
    if (!branch) {
      res.status(400).json({ error: 'Branch not found' });
      return;
    }

    const reporter = await resolveReporter(req, body.reportedByStaffId, branchId);
    if (reporter.error) {
      res.status(400).json({ error: reporter.error });
      return;
    }
    // Personal login: the creator is the reporter. Branch login with no
    // pick: attributed to the branch (reportedBy stays empty).
    const reportedBy = reporter.staff
      ?? (req.user.role === BRANCH_ROLE_KEY ? null : { _id: req.user.userId, name: req.user.name });

    const ticket = await SupportTicket.create({
      type,
      title: finalTitle,
      description: description || undefined,
      priority,
      status: 'open',
      branchId,
      branchName: branch.name,
      createdBy: req.user.userId,
      createdByName: req.user.name,
      createdByRole: req.user.role,
      reportedByStaffId: reportedBy?._id,
      reportedByName: reportedBy?.name,
      customerName: customerName || undefined,
      customerPhone: customerPhone || undefined,
      productRequest,
    });

    await noteSupportActivity(req, 'support.ticket_created', `Opened support ticket "${ticket.title}"`, ticket);
    res.status(201).json({ ticket: await populateTicket(ticket) });
  } catch (error) {
    respondWithError(res, error, { context: 'Create support ticket error', message: 'Failed to create support ticket' });
  }
}

export async function addSupportComment(req, res) {
  try {
    const ticketId = canonicalId(req.params.ticketId);
    if (!ticketId) {
      res.status(400).json({ error: 'Invalid support ticket id' });
      return;
    }
    const bodyText = cleanText(req.body?.body, 4000);
    if (bodyText === null || !bodyText) {
      res.status(400).json({ error: 'A comment is required' });
      return;
    }

    const ticket = await SupportTicket.findById(ticketId);
    if (!ticket || !canSeeTicket(req, ticket)) {
      res.status(404).json({ error: 'Support ticket not found' });
      return;
    }
    if (ticket.status === 'closed') {
      res.status(409).json({ error: 'This ticket is closed — an admin must reopen it before new comments' });
      return;
    }

    const reporter = await resolveReporter(req, req.body?.reportedByStaffId, ticket.branchId);
    if (reporter.error) {
      res.status(400).json({ error: reporter.error });
      return;
    }

    ticket.comments.push({
      authorId: req.user.userId,
      authorName: req.user.name,
      authorRole: req.user.role,
      reportedByStaffId: reporter.staff?._id,
      reportedByName: reporter.staff?.name,
      body: bodyText,
    });
    await ticket.save();

    await noteSupportActivity(req, 'support.ticket_updated', `Commented on support ticket "${ticket.title}"`, ticket, { action: 'comment' });
    res.status(201).json({ ticket: await populateTicket(ticket) });
  } catch (error) {
    respondWithError(res, error, { context: 'Add support comment error', message: 'Failed to add comment' });
  }
}

/** Admin-only triage: status, assignee, priority, resolution note. */
export async function updateSupportTicket(req, res) {
  try {
    const ticketId = canonicalId(req.params.ticketId);
    if (!ticketId) {
      res.status(400).json({ error: 'Invalid support ticket id' });
      return;
    }
    const body = req.body ?? {};
    const ticket = await SupportTicket.findById(ticketId);
    if (!ticket) {
      res.status(404).json({ error: 'Support ticket not found' });
      return;
    }

    const previousStatus = ticket.status;

    if (body.priority !== undefined) {
      if (!SUPPORT_PRIORITIES.includes(body.priority)) {
        res.status(400).json({ error: `priority must be one of ${SUPPORT_PRIORITIES.join(', ')}` });
        return;
      }
      ticket.priority = body.priority;
    }

    if (body.assigneeId !== undefined) {
      if (body.assigneeId === null || body.assigneeId === '') {
        ticket.assigneeId = undefined;
        ticket.assigneeName = undefined;
      } else {
        const assigneeId = canonicalId(body.assigneeId);
        if (!assigneeId) {
          res.status(400).json({ error: 'assigneeId must be a valid staff id' });
          return;
        }
        const assignee = await Staff.findById(assigneeId).select('name role status').lean();
        if (!assignee || assignee.status !== 'active') {
          res.status(400).json({ error: 'Assignee must be an active staff member' });
          return;
        }
        const assigneeRole = await Role.findOne({ key: assignee.role }).select('permissions').lean();
        if (!assigneeRole?.permissions?.includes('support:manage')) {
          res.status(400).json({ error: 'Assignee must be an admin who can manage support tickets' });
          return;
        }
        ticket.assigneeId = assignee._id;
        ticket.assigneeName = assignee.name;
      }
    }

    let resolutionNote;
    if (body.resolutionNote !== undefined) {
      resolutionNote = cleanText(body.resolutionNote, 4000);
      if (resolutionNote === null) {
        res.status(400).json({ error: 'Resolution note must be text of at most 4000 characters' });
        return;
      }
    }

    if (body.status !== undefined) {
      if (!SUPPORT_STATUSES.includes(body.status)) {
        res.status(400).json({ error: `status must be one of ${SUPPORT_STATUSES.join(', ')}` });
        return;
      }
      // Resolving must say what was done, so the branch/customer follow-up
      // does not depend on chasing the admin. Closing (duplicate / no
      // longer needed) may carry a note but does not require one.
      if (body.status === 'resolved' && !resolutionNote && !ticket.resolutionNote) {
        res.status(400).json({ error: 'Add a resolution note saying what was done before marking this resolved' });
        return;
      }
      ticket.status = body.status;
      if (body.status === 'resolved') {
        ticket.resolvedAt = new Date();
        ticket.closedAt = undefined;
      } else if (body.status === 'closed') {
        ticket.closedAt = new Date();
      } else {
        // Reopened / back in progress: no longer resolved or closed.
        ticket.resolvedAt = undefined;
        ticket.closedAt = undefined;
      }
    }

    if (resolutionNote !== undefined) {
      ticket.resolutionNote = resolutionNote || undefined;
    }

    await ticket.save();
    if (ticket.status !== previousStatus) {
      await noteSupportActivity(
        req,
        ticket.status === 'resolved' ? 'support.ticket_resolved' : 'support.ticket_updated',
        `Support ticket "${ticket.title}" moved from ${previousStatus} to ${ticket.status}`,
        ticket,
        { action: 'status_change', fromStatus: previousStatus, toStatus: ticket.status }
      );
    } else if (body.assigneeId !== undefined) {
      await noteSupportActivity(
        req,
        'support.ticket_updated',
        `Support ticket "${ticket.title}" assigned to ${ticket.assigneeName ?? 'nobody'}`,
        ticket,
        { action: 'assign' }
      );
    }
    res.json({ ticket: await populateTicket(ticket) });
  } catch (error) {
    respondWithError(res, error, { context: 'Update support ticket error', message: 'Failed to update support ticket' });
  }
}
