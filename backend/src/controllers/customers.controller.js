import mongoose from 'mongoose';
import { Customer } from '../models/customer.model.js';
import { Order } from '../models/order.model.js';
import { Branch } from '../models/branch.model.js';
import { respondWithError } from '../utils/respondWithError.js';
import { parsePagination, paginationMeta } from '../utils/pagination.js';
import { logActivity } from '../services/activity.service.js';
import { resolveReportScope } from '../services/reportScope.service.js';

/**
 * Branch scoping for customers.
 *
 * A customer belongs to the branch where they were created / first served
 * (`Customer.branchId`). Callers locked to one branch — the branch login
 * and cashiers, i.e. anyone without `pos:any-branch` — only ever see,
 * create, edit and delete their own branch's customers; that includes the
 * POS customer picker, which reads this same list. `pos:any-branch`
 * holders (manager/admin) see everyone and may filter by branch.
 *
 * Legacy customers with no branchId are "unassigned": visible to
 * `pos:any-branch` holders only (filter `?branchId=unassigned`), never
 * guessed into a branch, until an admin assigns one via update.
 *
 * Out-of-scope detail/update/delete answer 404, not 403: whether another
 * branch has a customer with that id is not this caller's business.
 */
function isBranchScoped(req) {
  return !(req.user?.permissions || []).includes('pos:any-branch');
}

/**
 * The branch a scoped caller is locked to. An unassigned scoped caller
 * falls back to head office, matching createOrder / branch dashboard.
 */
async function scopedBranchId(req) {
  if (!isBranchScoped(req)) return null;
  if (req.user?.branchId) return String(req.user.branchId);
  const headOffice = await Branch.findOne({ type: 'head_office' }).select('_id').lean();
  return headOffice ? String(headOffice._id) : null;
}

/** True when this customer is outside the caller's branch scope. */
async function outOfScope(req, customer) {
  const own = await scopedBranchId(req);
  if (!own) return false;
  return String(customer.branchId ?? '') !== own;
}

/**
 * Builds a `customerId -> [branchName]` map from the orders each customer has
 * placed — the branch(es) they have bought from, which can differ from the
 * home branch on the customer record.
 */
async function getBranchesByCustomer(customerIds) {
  if (!customerIds.length) return new Map();

  const rows = await Order.aggregate([
    { $match: { customerId: { $in: customerIds }, branchId: { $ne: null } } },
    { $group: { _id: { customerId: '$customerId', branchId: '$branchId' } } },
    {
      $lookup: {
        from: 'branches',
        localField: '_id.branchId',
        foreignField: '_id',
        as: 'branch',
      },
    },
    { $unwind: '$branch' },
  ]);

  const map = new Map();
  for (const row of rows) {
    const customerId = String(row._id.customerId);
    const names = map.get(customerId) || [];
    if (row.branch?.name && !names.includes(row.branch.name)) {
      names.push(row.branch.name);
    }
    map.set(customerId, names);
  }
  return map;
}

/** Home-branch names for a page of customers, in one query. */
async function getBranchNames(customers) {
  const ids = [...new Set(customers.map((c) => c.branchId).filter(Boolean).map(String))];
  if (!ids.length) return new Map();
  const branches = await Branch.find({ _id: { $in: ids } }).select('name').lean();
  return new Map(branches.map((branch) => [String(branch._id), branch.name]));
}

function presentCustomer(customer, { branches = [], branchNames = new Map() } = {}) {
  const branchId = customer.branchId ? String(customer.branchId) : null;
  return {
    ...customer.toObject({ virtuals: true }),
    branchId,
    branchName: branchId ? branchNames.get(branchId) ?? null : null,
    branches,
  };
}

export async function getCustomers(req, res) {
  try {
    const { tier, search, branchId } = req.query;

    const pagination = parsePagination(req.query);
    if (pagination.error) {
      res.status(400).json({ error: pagination.error });
      return;
    }

    const filter = {};

    // Branch scope first: a scoped caller asking for another branch (or
    // 'all'/'unassigned') still only gets their own — the parameter is a
    // filter for `pos:any-branch` holders, never a scope escape.
    const ownBranchId = await scopedBranchId(req);
    if (ownBranchId) {
      filter.branchId = ownBranchId;
    } else if (branchId && branchId !== 'all') {
      if (branchId === 'unassigned') {
        filter.$and = [{ $or: [{ branchId: null }, { branchId: { $exists: false } }] }];
      } else if (mongoose.isValidObjectId(branchId)) {
        filter.branchId = branchId;
      } else {
        res.status(400).json({ error: 'branchId must be a valid branch id, "all" or "unassigned"' });
        return;
      }
    }

    if (tier && tier !== 'all') {
      filter.tier = tier;
    }

    if (search) {
      const searchClause = {
        $or: [
          { name: { $regex: search, $options: 'i' } },
          { email: { $regex: search, $options: 'i' } },
          { phone: { $regex: search, $options: 'i' } },
        ],
      };
      // `$or` may already be spoken for by the unassigned-branch clause.
      filter.$and = [...(filter.$and || []), searchClause];
    }

    const [customers, total] = await Promise.all([
      Customer.find(filter)
        .sort({ totalSpent: -1 })
        .skip(pagination.skip)
        .limit(pagination.limit),
      Customer.countDocuments(filter),
    ]);
    const [branchesByCustomer, branchNames] = await Promise.all([
      getBranchesByCustomer(customers.map((c) => c._id)),
      getBranchNames(customers),
    ]);

    const withBranches = customers.map((customer) =>
      presentCustomer(customer, {
        branches: branchesByCustomer.get(String(customer._id)) || [],
        branchNames,
      })
    );

    res.json({ customers: withBranches, pagination: paginationMeta(pagination, total) });
  } catch (error) {
    respondWithError(res, error, { context: 'Get customers error', message: 'Failed to get customers' });
  }
}

/**
 * Customer Analytics staff split (Reports → Customer Analytics).
 *
 * Orders carry both `customerId` and `staffId`, so — unlike stock
 * valuation — a customer's spend CAN be attributed by seller: each
 * customer's lifetime spend (in scope) broken down per staff member.
 * The breakdown is aggregated over ALL matching orders, not the 1,000
 * rows the browser fetches, so for an any-branch caller the per-staff
 * figures sum exactly to the customer's `totalSpent` (spend counts
 * orders currently `pending` or `completed` — cancelled/refunded sales
 * are reversed out of `totalSpent` server-side, so they are excluded
 * here too). For a scoped caller the same rulebook applies as the rest
 * of Reports (`resolveReportScope`): staff see only their own slice,
 * branch logins only their branch's, super admin any branch/staff —
 * and the `?branchId=` / `?staffId=` filters narrow the breakdown the
 * same way they narrow the orders list, so the staff filter on the
 * report filters this breakdown too.
 *
 * Walk-in sales (no customer) have nobody to attribute to and are
 * excluded; legacy orders with no seller are kept under "Unknown" so
 * the breakdown still sums to the customer's total.
 */
export async function getCustomerSpendByStaff(req, res) {
  try {
    const { branchId, staffId } = req.query;
    const { scope, error, status } = await resolveReportScope(req, { branchId, staffId });
    if (error) {
      res.status(status).json({ error });
      return;
    }

    const match = {
      customerId: { $ne: null },
      status: { $in: ['pending', 'completed'] },
    };
    if (scope.branchId) match.branchId = new mongoose.Types.ObjectId(scope.branchId);
    if (scope.staffId) match.staffId = new mongoose.Types.ObjectId(scope.staffId);

    const groups = await Order.aggregate([
      { $match: match },
      {
        $group: {
          _id: { customerId: '$customerId', staffId: '$staffId' },
          sales: { $sum: 1 },
          revenue: { $sum: '$total' },
        },
      },
      {
        $lookup: {
          from: 'customers',
          localField: '_id.customerId',
          foreignField: '_id',
          as: 'customer',
        },
      },
      { $unwind: '$customer' },
      {
        $lookup: {
          from: 'staffs',
          localField: '_id.staffId',
          foreignField: '_id',
          as: 'seller',
        },
      },
      { $unwind: { path: '$seller', preserveNullAndEmptyArrays: true } },
      { $sort: { revenue: -1 } },
    ]);

    const round2 = (value) => Math.round(value * 100) / 100;
    const byCustomer = new Map();
    for (const group of groups) {
      const customerId = String(group._id.customerId);
      const row = byCustomer.get(customerId) || {
        customerId,
        customerName: group.customer?.name ?? 'Unknown',
        totalSpent: 0,
        sales: 0,
        byStaff: [],
      };
      row.totalSpent = round2(row.totalSpent + group.revenue);
      row.sales += group.sales;
      row.byStaff.push({
        staffId: group._id.staffId ? String(group._id.staffId) : null,
        staffName: group.seller?.name ?? 'Unknown',
        sales: group.sales,
        revenue: round2(group.revenue),
      });
      byCustomer.set(customerId, row);
    }

    const rows = [...byCustomer.values()].sort((a, b) => b.totalSpent - a.totalSpent);
    res.json({ rows, scope });
  } catch (error) {
    respondWithError(res, error, { context: 'Get customer spend by staff error', message: 'Failed to get customer spend by staff' });
  }
}

export async function getCustomer(req, res) {
  try {
    const { customerId } = req.params;

    const customer = await Customer.findById(customerId);

    if (!customer || (await outOfScope(req, customer))) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }

    const [branchesByCustomer, branchNames] = await Promise.all([
      getBranchesByCustomer([customer._id]),
      getBranchNames([customer]),
    ]);

    res.json({
      customer: presentCustomer(customer, {
        branches: branchesByCustomer.get(String(customer._id)) || [],
        branchNames,
      }),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Get customer error', message: 'Failed to get customer' });
  }
}

export async function createCustomer(req, res) {
  try {
    const { name, email, phone, address, notes, weddingAnniversary, proposalAnniversary } = req.body;

    if (!name) {
      res.status(400).json({ error: 'Name is required' });
      return;
    }

    if (!email) {
      res.status(400).json({ error: 'Email is required' });
      return;
    }

    // Home branch: a scoped caller (branch login at its till, cashier)
    // always creates into its own branch — a body branchId naming another
    // branch is ignored, so a customer created during a sale attaches to
    // the branch that served them. A `pos:any-branch` caller may name the
    // branch (e.g. a manager covering another till, whose POS sends the
    // till's branch); without one it is the caller's own branch, falling
    // back to head office.
    let branchId = await scopedBranchId(req);
    if (!branchId) {
      const requested = req.body.branchId;
      if (requested !== undefined && requested !== null && requested !== '') {
        if (!mongoose.isValidObjectId(requested)) {
          res.status(400).json({ error: 'branchId must be a valid branch id' });
          return;
        }
        const branch = await Branch.findById(requested).select('_id').lean();
        if (!branch) {
          res.status(400).json({ error: 'Branch not found' });
          return;
        }
        branchId = String(branch._id);
      } else if (req.user?.branchId) {
        branchId = String(req.user.branchId);
      } else {
        const headOffice = await Branch.findOne({ type: 'head_office' }).select('_id').lean();
        branchId = headOffice ? String(headOffice._id) : null;
      }
    }

    const customer = new Customer({
      name,
      email: email.toLowerCase(),
      phone,
      address,
      notes,
      weddingAnniversary: weddingAnniversary || undefined,
      proposalAnniversary: proposalAnniversary || undefined,
      ...(branchId ? { branchId } : {}),
    });

    await customer.save();

    const branchNames = await getBranchNames([customer]);

    await logActivity({
      req,
      branchId: customer.branchId,
      type: 'customer.created',
      summary: `${req.user.name} added customer "${customer.name}"`,
      entityType: 'customer',
      entityId: customer._id,
      metadata: { name: customer.name },
    });

    res.status(201).json({ customer: presentCustomer(customer, { branchNames }) });
  } catch (error) {
    respondWithError(res, error, { context: 'Create customer error', message: 'Failed to create customer' });
  }
}

export async function updateCustomer(req, res) {
  try {
    const { customerId } = req.params;

    const existing = await Customer.findById(customerId);
    if (!existing || (await outOfScope(req, existing))) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }

    // Allowlist rather than spreading req.body (same pattern as products and
    // branches): `tier`, `totalSpent`, `visitCount` and `lastVisit` are
    // earned through orders, not settable by whoever edits the record, and
    // immutable fields (_id, createdAt) stay immutable.
    const MUTABLE_FIELDS = [
      'name', 'email', 'phone', 'address', 'notes',
      'weddingAnniversary', 'proposalAnniversary',
    ];
    const updates = {};
    for (const field of MUTABLE_FIELDS) {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    }

    // Moving a customer to another branch (or assigning a legacy
    // unassigned one) is a `pos:any-branch` decision; a scoped caller
    // cannot re-home its customers, so branchId is simply not mutable
    // for them.
    if (!isBranchScoped(req) && req.body.branchId !== undefined) {
      if (req.body.branchId === null || req.body.branchId === '') {
        updates.branchId = null;
      } else if (!mongoose.isValidObjectId(req.body.branchId)) {
        res.status(400).json({ error: 'branchId must be a valid branch id' });
        return;
      } else {
        const branch = await Branch.findById(req.body.branchId).select('_id').lean();
        if (!branch) {
          res.status(400).json({ error: 'Branch not found' });
          return;
        }
        updates.branchId = branch._id;
      }
    }

    if (Object.keys(updates).length === 0) {
      res.status(400).json({ error: 'No updatable fields provided' });
      return;
    }

    if (updates.email !== undefined) {
      if (!String(updates.email).trim()) {
        res.status(400).json({ error: 'Email is required' });
        return;
      }
      updates.email = String(updates.email).toLowerCase();
    }

    if (updates.weddingAnniversary === '') updates.weddingAnniversary = undefined;
    if (updates.proposalAnniversary === '') updates.proposalAnniversary = undefined;

    const customer = await Customer.findByIdAndUpdate(
      { _id: customerId },
      { $set: updates },
      { new: true, runValidators: true }
    );

    if (!customer) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }

    const [branchesByCustomer, branchNames] = await Promise.all([
      getBranchesByCustomer([customer._id]),
      getBranchNames([customer]),
    ]);

    await logActivity({
      req,
      branchId: customer.branchId,
      type: 'customer.updated',
      summary: `${req.user.name} edited customer "${customer.name}"`,
      entityType: 'customer',
      entityId: customer._id,
      metadata: { name: customer.name, fields: Object.keys(updates) },
    });

    res.json({
      customer: presentCustomer(customer, {
        branches: branchesByCustomer.get(String(customer._id)) || [],
        branchNames,
      }),
    });
  } catch (error) {
    respondWithError(res, error, { context: 'Update customer error', message: 'Failed to update customer' });
  }
}

export async function deleteCustomer(req, res) {
  try {
    const { customerId } = req.params;

    const existing = await Customer.findById(customerId);
    if (!existing || (await outOfScope(req, existing))) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }

    await Customer.findByIdAndDelete({ _id: customerId });

    await logActivity({
      req,
      branchId: existing.branchId,
      type: 'customer.deleted',
      summary: `${req.user.name} deleted customer "${existing.name}"`,
      entityType: 'customer',
      entityId: existing._id,
      metadata: { name: existing.name },
    });

    res.json({ message: 'Customer deleted successfully' });
  } catch (error) {
    respondWithError(res, error, { context: 'Delete customer error', message: 'Failed to delete customer' });
  }
}
