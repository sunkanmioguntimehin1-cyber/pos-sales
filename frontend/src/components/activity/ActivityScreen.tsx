'use client';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  activityApi, branchesApi, staffApi, ACTIVITY_TYPE_LABELS,
} from '@/lib/api';
import { SectionBar } from '@/components/shared/SectionBar';
import { IconRefresh, IconSearch } from '@/components/ui/Icons';

/**
 * Staff activity log — super-admin only (the sidebar hides it from everyone
 * else and the API enforces it). Sign-ins, clock in/out, sales, refunds,
 * stock, transfers, product/customer/staff/branch changes and support
 * tickets, across every branch.
 */

const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });

export function ActivityScreen() {
  const [staffId, setStaffId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [type, setType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const branchesQuery = useQuery({
    queryKey: ['branches'],
    queryFn: () => branchesApi.getAll(),
    staleTime: 60_000,
  });
  const staffQuery = useQuery({
    queryKey: ['activity-staff-filter'],
    queryFn: () => staffApi.getAll({ limit: 500 }),
    staleTime: 60_000,
  });

  const params = useMemo(
    () => ({
      staffId: staffId || undefined,
      branchId: branchId || undefined,
      type: type || undefined,
      from: from || undefined,
      to: to || undefined,
      search: search || undefined,
      page,
      limit: 50,
    }),
    [staffId, branchId, type, from, to, search, page]
  );

  const activityQuery = useQuery({
    queryKey: ['activity', params],
    queryFn: () => activityApi.getAll(params),
  });
  const data = activityQuery.data;

  const resetPage = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value);
    setPage(1);
  };

  return (
    <div className="flex flex-col gap-4">
      <SectionBar
        title="Staff activity — super admin only"
        action={
          <button
            className="btn btn-ghost btn-sm"
            onClick={() => activityQuery.refetch()}
            aria-label="Refresh activity log"
          >
            <IconRefresh size={14} />
          </button>
        }
      />

      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[200px] flex-1">
          <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle">
            <IconSearch size={14} />
          </span>
          <input
            className="input w-full pl-8"
            placeholder="Search activity, staff or order ref…"
            value={search}
            onChange={(e) => resetPage(setSearch)(e.target.value)}
            aria-label="Search activity"
          />
        </div>
        <select
          className="input"
          value={staffId}
          onChange={(e) => resetPage(setStaffId)(e.target.value)}
          aria-label="Filter by staff member"
        >
          <option value="">All staff</option>
          {(staffQuery.data ?? []).map((member) => (
            <option key={member.id} value={member.id}>{member.name}</option>
          ))}
        </select>
        <select
          className="input"
          value={branchId}
          onChange={(e) => resetPage(setBranchId)(e.target.value)}
          aria-label="Filter by branch"
        >
          <option value="">All branches</option>
          {(branchesQuery.data ?? []).map((branch) => (
            <option key={branch.id} value={branch.id}>{branch.name}</option>
          ))}
        </select>
        <select
          className="input"
          value={type}
          onChange={(e) => resetPage(setType)(e.target.value)}
          aria-label="Filter by activity type"
        >
          <option value="">All activity</option>
          <optgroup label="Families">
            <option value="auth.">Sign-ins</option>
            <option value="attendance.">Attendance</option>
            <option value="sale.">Sales</option>
            <option value="order.">Orders / refunds</option>
            <option value="stock.">Stock</option>
            <option value="transfer.">Transfers</option>
            <option value="product.">Products</option>
            <option value="customer.">Customers</option>
            <option value="staff.">Staff</option>
            <option value="branch.">Branches</option>
            <option value="support.">Support</option>
          </optgroup>
          <optgroup label="Exact type">
            {(data?.types ?? []).map((known) => (
              <option key={known} value={known}>
                {ACTIVITY_TYPE_LABELS[known] || known}
              </option>
            ))}
          </optgroup>
        </select>
        <label className="flex items-center gap-2 text-[12.5px] text-muted">
          From
          <input
            type="date"
            className="input"
            value={from}
            onChange={(e) => resetPage(setFrom)(e.target.value)}
            aria-label="Activity from date"
          />
        </label>
        <label className="flex items-center gap-2 text-[12.5px] text-muted">
          To
          <input
            type="date"
            className="input"
            value={to}
            onChange={(e) => resetPage(setTo)(e.target.value)}
            aria-label="Activity to date"
          />
        </label>
      </div>

      <div className="card overflow-x-auto">
        <table className="table w-full">
          <thead>
            <tr>
              <th>When</th>
              <th>Staff</th>
              <th>Branch</th>
              <th>Activity</th>
              <th>Detail</th>
              <th>Ref</th>
            </tr>
          </thead>
          <tbody>
            {activityQuery.isLoading && (
              <tr>
                <td colSpan={6} className="py-8 text-center text-muted">Loading activity…</td>
              </tr>
            )}
            {activityQuery.isError && (
              <tr>
                <td colSpan={6} className="py-8 text-center text-muted">
                  The activity log is super-admin only.
                </td>
              </tr>
            )}
            {data && data.activity.length === 0 && (
              <tr>
                <td colSpan={6} className="py-8 text-center text-muted">
                  No activity matches these filters yet.
                </td>
              </tr>
            )}
            {(data?.activity ?? []).map((entry) => (
              <tr key={entry.id}>
                <td className="whitespace-nowrap">{fmtDateTime(entry.createdAt)}</td>
                <td>
                  <span className="font-semibold text-[var(--text)]">
                    {entry.actorName || '—'}
                  </span>
                  {entry.actorRole && (
                    <span className="block text-[11px] capitalize text-muted">
                      {entry.actorRole.replace(/-/g, ' ')}
                    </span>
                  )}
                </td>
                <td>{entry.branchName || '—'}</td>
                <td>
                  <span className="badge badge-neutral">
                    {ACTIVITY_TYPE_LABELS[entry.type] || entry.type}
                  </span>
                </td>
                <td className="max-w-[420px]">{entry.summary}</td>
                <td>{entry.entityRef || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {data && data.pagination.pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-[12.5px] text-muted">
          <span>
            Page {data.pagination.page} of {data.pagination.pages} ({data.pagination.total} entries)
          </span>
          <button
            className="btn btn-secondary btn-sm"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
          >
            Previous
          </button>
          <button
            className="btn btn-secondary btn-sm"
            disabled={page >= data.pagination.pages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
