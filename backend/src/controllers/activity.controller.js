import mongoose from 'mongoose';
import { ActivityLog } from '../models/activityLog.model.js';
import { ACTIVITY_TYPES } from '../services/activity.service.js';
import { respondWithError } from '../utils/respondWithError.js';
import { parsePagination, paginationMeta } from '../utils/pagination.js';

/**
 * The staff activity log, super-admin only.
 *
 * Decision: super admin (the system roles `super-admin` / `admin`) only —
 * not Admin/Manager. The log spans every branch and every staff member,
 * including logins and corrections, so it sits with the account that runs
 * the whole shop. The route requires `activity:view` and this controller
 * additionally checks the system role, so granting the permission to a
 * custom role (or a branch login) still does not open the log.
 */
const SUPER_ADMIN_ROLES = ['super-admin', 'admin'];

export async function getActivity(req, res) {
  try {
    if (!SUPER_ADMIN_ROLES.includes(req.user?.role)) {
      res.status(403).json({ error: 'The staff activity log is super-admin only' });
      return;
    }

    const pagination = parsePagination(req.query);
    if (pagination.error) {
      res.status(400).json({ error: pagination.error });
      return;
    }

    const { staffId, branchId, type, from, to, search } = req.query;
    const filter = {};

    if (staffId) {
      if (!mongoose.isValidObjectId(staffId)) {
        res.status(400).json({ error: 'staffId must be a valid staff id' });
        return;
      }
      filter.actorId = staffId;
    }
    if (branchId) {
      if (!mongoose.isValidObjectId(branchId)) {
        res.status(400).json({ error: 'branchId must be a valid branch id' });
        return;
      }
      filter.branchId = branchId;
    }
    if (type) {
      // Prefix match so `support.` or `attendance.` filters a whole family,
      // including types added later through logActivity.
      const escaped = String(type).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.type = { $regex: `^${escaped}` };
    }
    if (search) {
      const escaped = String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { summary: { $regex: escaped, $options: 'i' } },
        { actorName: { $regex: escaped, $options: 'i' } },
        { entityRef: { $regex: escaped, $options: 'i' } },
      ];
    }

    const createdAt = {};
    if (from) {
      const parsed = new Date(from);
      if (Number.isNaN(parsed.getTime())) {
        res.status(400).json({ error: 'from must be a valid date/time' });
        return;
      }
      createdAt.$gte = parsed;
    }
    if (to) {
      const parsed = new Date(to);
      if (Number.isNaN(parsed.getTime())) {
        res.status(400).json({ error: 'to must be a valid date/time' });
        return;
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(to)) parsed.setDate(parsed.getDate() + 1);
      createdAt.$lt = parsed;
    }
    if (Object.keys(createdAt).length) filter.createdAt = createdAt;

    const [entries, total] = await Promise.all([
      ActivityLog.find(filter)
        .sort({ createdAt: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit)
        .lean(),
      ActivityLog.countDocuments(filter),
    ]);

    res.json({
      activity: entries.map((entry) => ({
        id: String(entry._id),
        actorId: entry.actorId ? String(entry.actorId) : null,
        actorName: entry.actorName,
        actorRole: entry.actorRole,
        branchId: entry.branchId ? String(entry.branchId) : null,
        branchName: entry.branchName,
        type: entry.type,
        summary: entry.summary,
        entityType: entry.entityType,
        entityId: entry.entityId,
        entityRef: entry.entityRef,
        metadata: entry.metadata,
        createdAt: entry.createdAt,
      })),
      pagination: paginationMeta(pagination, total),
      types: ACTIVITY_TYPES,
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get activity error', message: 'Failed to load activity log' });
  }
}
