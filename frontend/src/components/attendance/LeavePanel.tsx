'use client';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  attendanceApi, leaveApi, staffApi,
  type LeaveRequest, type LeaveDayStatus, WEEKDAYS,
} from '@/lib/api';
import { useAuthStore } from '@/store/authStore';
import { can, isSuperAdmin } from '@/lib/auth/can';
import { SectionBar } from '@/components/shared/SectionBar';

function errorMessage(error: unknown, fallback: string): string {
  const data = (error as { response?: { data?: { error?: string } } })?.response?.data;
  return data?.error || fallback;
}

const tomorrowInput = () => {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return date.toISOString().slice(0, 10);
};

const STATUS_BADGE: Record<string, string> = {
  pending: 'badge badge-warning',
  approved: 'badge badge-success',
  rejected: 'badge badge-danger',
};

/**
 * Leave & off days, on the Attendance screen (no separate nav entry yet —
 * the sidebar entry is integrator wiring; see the wiring note in
 * backend/src/controllers/leave.controller.js).
 *
 * - Every staff member: their leave balance, "Mark off today", apply for
 *   leave, and their own requests.
 * - Super admin / admin (`leave:manage`): pending approvals, the store
 *   leave default and per-staff overrides.
 * - Branch login: its branch's leave calendar, read-only.
 *
 * The server enforces every rule (own record only, balance, overlap,
 * approval); this panel only hides controls the caller cannot use.
 */
export function LeavePanel() {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const isBranchLogin = user?.role === 'branch';
  const canManage = can(user, 'leave:manage') || isSuperAdmin(user);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['leave-balance'] });
    queryClient.invalidateQueries({ queryKey: ['leave-my-requests'] });
    queryClient.invalidateQueries({ queryKey: ['leave-pending'] });
    queryClient.invalidateQueries({ queryKey: ['leave-settings'] });
    queryClient.invalidateQueries({ queryKey: ['leave-calendar'] });
    // Leave/off changes move the attendance board and the POS picker.
    queryClient.invalidateQueries({ queryKey: ['attendance-me'] });
    queryClient.invalidateQueries({ queryKey: ['attendance-today'] });
    queryClient.invalidateQueries({ queryKey: ['staff'] });
  };

  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Leave & off days" />
      <div className="grid gap-4 lg:grid-cols-2">
        {!isBranchLogin && <MyLeaveCard onChanged={invalidate} />}
        {canManage && <ManageLeaveCard onChanged={invalidate} />}
        {(isBranchLogin || canManage) && <LeaveCalendarCard />}
      </div>
    </div>
  );
}

function MyLeaveCard({ onChanged }: { onChanged: () => void }) {
  const [startDate, setStartDate] = useState(tomorrowInput());
  const [days, setDays] = useState(1);
  const [reason, setReason] = useState('');
  const [offReason, setOffReason] = useState('');

  const balanceQuery = useQuery({
    queryKey: ['leave-balance'],
    queryFn: () => leaveApi.getMyBalance(),
  });
  const mineQuery = useQuery({
    queryKey: ['attendance-me'],
    queryFn: () => attendanceApi.getMine(),
  });
  const myRequestsQuery = useQuery({
    queryKey: ['leave-my-requests'],
    queryFn: () => leaveApi.getRequests({ limit: 50 }),
  });

  const balance = balanceQuery.data;
  const leaveStatus: LeaveDayStatus | null | undefined = mineQuery.data?.leaveStatus;
  const isClockedIn = Boolean(mineQuery.data?.open);
  const myRequests = myRequestsQuery.data?.requests ?? [];

  const apply = useMutation({
    mutationFn: () => leaveApi.applyForLeave({ startDate, days, reason }),
    onSuccess: (result) => {
      toast.success(
        `Leave requested: ${result.request.days} day${result.request.days === 1 ? '' : 's'} from ${result.request.startDate} — ${result.balance.remaining} day${result.balance.remaining === 1 ? '' : 's'} remaining`
      );
      setReason('');
      onChanged();
    },
    onError: (error) => toast.error(errorMessage(error, 'Leave request failed')),
  });

  const markOff = useMutation({
    mutationFn: () => leaveApi.markOffDay({ reason: offReason || undefined }),
    onSuccess: (result) => {
      toast.success(
        result.alreadyOff
          ? `Today is already your off day (${result.status.reason})`
          : 'Marked off for today — you cannot clock in or sell today'
      );
      setOffReason('');
      onChanged();
    },
    onError: (error) => toast.error(errorMessage(error, 'Could not mark off day')),
  });

  const cancelOff = useMutation({
    mutationFn: () => leaveApi.cancelOffDay(new Date().toISOString().slice(0, 10)),
    onSuccess: () => {
      toast.success("Today's off day cancelled");
      onChanged();
    },
    onError: (error) => toast.error(errorMessage(error, 'Could not cancel off day')),
  });

  const offToday = leaveStatus?.kind === 'off';
  const onLeaveToday = leaveStatus?.kind === 'on-leave';

  return (
    <div className="card p-4">
      <div className="text-[13px] font-bold text-[var(--text)]">My leave</div>
      {balanceQuery.isLoading ? (
        <p className="mt-1 text-[12.5px] text-muted">Loading your leave balance…</p>
      ) : balance ? (
        <p className="mt-1 text-[12.5px] text-muted">
          <span className="font-semibold text-[var(--text)]">{balance.remaining} days left</span>{' '}
          of {balance.allowed} allowed this year ({balance.used} taken
          {balance.planned > 0 ? `, ${balance.planned} requested and waiting` : ''}).
          {balance.offDays.length > 0 && (
            <> Weekly off day{ balance.offDays.length === 1 ? '' : 's'}: {balance.offDays.map((d) => WEEKDAYS[d].label).join(', ')}.</>
          )}
        </p>
      ) : (
        <p className="mt-1 text-[12.5px] text-muted">Leave balance unavailable.</p>
      )}

      {/* Today: off / on leave state, or the one-tap "Off today". */}
      <div className="mt-3 rounded-lg bg-[var(--surface-2)] p-3">
        {onLeaveToday ? (
          <p className="text-[12.5px] text-muted">
            You are on approved leave until {leaveStatus?.endDate} ({leaveStatus?.reason}) — you
            cannot clock in or sell until you are back.
          </p>
        ) : offToday ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="flex-1 text-[12.5px] text-muted">
              You are off today ({leaveStatus?.reason}) — you cannot clock in or sell today.
            </p>
            {leaveStatus?.source === 'adhoc' && (
              <button
                className="btn btn-ghost btn-sm"
                disabled={cancelOff.isPending}
                onClick={() => cancelOff.mutate()}
              >
                Cancel off day
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <p className="flex-1 text-[12.5px] text-muted">
              {isClockedIn
                ? 'You are clocked in — an off day cannot start after you have resumed.'
                : 'Not working today? Mark yourself off for today (one tap, reason optional). Off means no clock-in and no sales today, and Attendance shows Off, not Absent.'}
            </p>
            <input
              className="input"
              value={offReason}
              onChange={(e) => setOffReason(e.target.value)}
              placeholder="Reason (optional)"
              aria-label="Off day reason"
            />
            <button
              className="btn btn-secondary btn-sm"
              disabled={isClockedIn || markOff.isPending}
              onClick={() => markOff.mutate()}
            >
              {markOff.isPending ? 'Marking off…' : 'Mark off today'}
            </button>
          </div>
        )}
      </div>

      {/* Apply for leave */}
      <div className="mt-3 flex flex-col gap-2">
        <div className="text-[12px] font-bold text-[var(--text)]">Apply for leave</div>
        <div className="grid gap-2 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            From
            <input
              type="date"
              className="input"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              aria-label="Leave start date"
            />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            Days
            <input
              type="number"
              className="input"
              min={1}
              max={365}
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              aria-label="Number of leave days"
            />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-muted">
            Reason
            <input
              className="input"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Family trip"
              aria-label="Leave reason"
            />
          </label>
        </div>
        <div>
          <button
            className="btn btn-primary btn-sm"
            disabled={!startDate || !days || days < 1 || !reason.trim() || apply.isPending}
            onClick={() => apply.mutate()}
          >
            {apply.isPending ? 'Requesting…' : 'Request leave'}
          </button>
        </div>
        <p className="text-[11.5px] text-subtle">
          Requests are checked against your remaining balance and cannot overlap another
          request. Approved leave blocks clock-in and selling on those dates.
        </p>
      </div>

      {/* My requests */}
      {myRequests.length > 0 && (
        <div className="mt-3 flex flex-col gap-1.5">
          <div className="text-[12px] font-bold text-[var(--text)]">My requests</div>
          {myRequests.map((request) => (
            <div
              key={request.id}
              className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-[12.5px]"
            >
              <span className="font-semibold text-[var(--text)]">
                {request.startDate} → {request.endDate} ({request.days}d)
              </span>
              <span className="text-muted">{request.reason}</span>
              <span className={STATUS_BADGE[request.status]}>{request.status}</span>
              {request.decisionNote && (
                <span className="text-muted">— {request.decisionNote}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ManageLeaveCard({ onChanged }: { onChanged: () => void }) {
  const [storeAnnual, setStoreAnnual] = useState(21);
  const [storeOffDays, setStoreOffDays] = useState<number[]>([]);
  const [overrideStaffId, setOverrideStaffId] = useState('');
  const [overrideAnnual, setOverrideAnnual] = useState(21);
  const [overrideOffDays, setOverrideOffDays] = useState<number[]>([]);
  const [rejectNotes, setRejectNotes] = useState<Record<string, string>>({});
  const [initialised, setInitialised] = useState(false);

  const settingsQuery = useQuery({
    queryKey: ['leave-settings'],
    queryFn: () => leaveApi.getSettings(),
  });
  const pendingQuery = useQuery({
    queryKey: ['leave-pending'],
    queryFn: () => leaveApi.getRequests({ status: 'pending', limit: 100 }),
  });
  const staffQuery = useQuery({
    queryKey: ['leave-staff-list'],
    queryFn: () => staffApi.getAll({ status: 'active', limit: 500 }),
  });

  const settings = settingsQuery.data;
  const pending: LeaveRequest[] = pendingQuery.data?.requests ?? [];
  const staff = staffQuery.data ?? [];

  // Seed the store-default form once, from the server.
  if (settings && !initialised) {
    setInitialised(true);
    setStoreAnnual(settings.storeDefault.annualDaysAllowed);
    setStoreOffDays(settings.storeDefault.offDays);
  }

  const saveStoreDefault = useMutation({
    mutationFn: () =>
      leaveApi.setSetting({ annualDaysAllowed: storeAnnual, offDays: storeOffDays }),
    onSuccess: (setting) => {
      toast.success(
        `Store leave default saved: ${setting.annualDaysAllowed} days/year` +
          (setting.offDays.length
            ? `, off ${setting.offDayNames.join(', ')}`
            : ', no weekly off days')
      );
      onChanged();
    },
    onError: (error) => toast.error(errorMessage(error, 'Could not save leave settings')),
  });

  const saveOverride = useMutation({
    mutationFn: () =>
      leaveApi.setSetting({
        staffId: overrideStaffId,
        annualDaysAllowed: overrideAnnual,
        offDays: overrideOffDays,
      }),
    onSuccess: (setting) => {
      toast.success(
        `Leave rules saved for ${setting.staffName}: ${setting.annualDaysAllowed} days/year` +
          (setting.offDays.length ? `, off ${setting.offDayNames.join(', ')}` : '')
      );
      onChanged();
    },
    onError: (error) => toast.error(errorMessage(error, 'Could not save leave rules')),
  });

  const decide = useMutation({
    mutationFn: ({ request, action, note }: { request: LeaveRequest; action: 'approve' | 'reject'; note?: string }) =>
      action === 'approve'
        ? leaveApi.approveRequest(request.id, note)
        : leaveApi.rejectRequest(request.id, note ?? ''),
    onSuccess: (request) => {
      toast.success(
        request.status === 'approved'
          ? `Approved ${request.days} day${request.days === 1 ? '' : 's'} of leave for ${request.staffName}`
          : `Rejected leave for ${request.staffName}`
      );
      onChanged();
    },
    onError: (error) => toast.error(errorMessage(error, 'Decision failed')),
  });

  const toggleDay = (days: number[], day: number, set: (next: number[]) => void) =>
    set(days.includes(day) ? days.filter((d) => d !== day) : [...days, day].sort());

  const overrides = useMemo(
    () => settings?.overrides ?? [],
    [settings]
  );

  return (
    <div className="card p-4">
      <div className="text-[13px] font-bold text-[var(--text)]">Manage leave — admin</div>
      <p className="mt-1 text-[12.5px] text-muted">
        Set the store default and per-staff overrides. Approved leave blocks clock-in and
        selling on those dates and deducts from the balance.
      </p>

      {/* Pending approvals */}
      <div className="mt-3 flex flex-col gap-1.5">
        <div className="text-[12px] font-bold text-[var(--text)]">
          Waiting for approval ({pending.length})
        </div>
        {pendingQuery.isLoading && <p className="text-[12.5px] text-muted">Loading…</p>}
        {pending.length === 0 && !pendingQuery.isLoading && (
          <p className="text-[12.5px] text-muted">No leave requests waiting.</p>
        )}
        {pending.map((request) => (
          <div
            key={request.id}
            className="flex flex-col gap-2 rounded-lg bg-[var(--surface-2)] px-3 py-2"
          >
            <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
              <span className="font-semibold text-[var(--text)]">{request.staffName}</span>
              <span>
                {request.startDate} → {request.endDate} ({request.days}d)
              </span>
              <span className="text-muted">{request.reason}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                className="input flex-1"
                value={rejectNotes[request.id] ?? ''}
                onChange={(e) =>
                  setRejectNotes((prev) => ({ ...prev, [request.id]: e.target.value }))
                }
                placeholder="Note (required to reject, optional to approve)"
                aria-label="Decision note"
              />
              <button
                className="btn btn-primary btn-sm"
                disabled={decide.isPending}
                onClick={() => decide.mutate({ request, action: 'approve', note: rejectNotes[request.id] })}
              >
                Approve
              </button>
              <button
                className="btn btn-ghost btn-sm"
                disabled={!rejectNotes[request.id]?.trim() || decide.isPending}
                onClick={() => decide.mutate({ request, action: 'reject', note: rejectNotes[request.id] })}
              >
                Reject
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Store default */}
      <div className="mt-4 flex flex-col gap-2">
        <div className="text-[12px] font-bold text-[var(--text)]">Store default</div>
        <label className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
          Annual leave days allowed
          <input
            type="number"
            className="input w-20"
            min={0}
            max={365}
            value={storeAnnual}
            onChange={(e) => setStoreAnnual(Number(e.target.value))}
            aria-label="Store default annual leave days"
          />
        </label>
        <div className="flex flex-wrap gap-1.5">
          {WEEKDAYS.map((day) => (
            <button
              key={day.value}
              type="button"
              onClick={() => toggleDay(storeOffDays, day.value, setStoreOffDays)}
              aria-pressed={storeOffDays.includes(day.value)}
              className={`rounded-full px-2.5 py-1 text-[11.5px] font-semibold transition-colors ${
                storeOffDays.includes(day.value)
                  ? 'bg-[var(--primary)] text-white'
                  : 'bg-[var(--surface-2)] text-muted'
              }`}
            >
              {day.label.slice(0, 3)}
            </button>
          ))}
          <span className="self-center text-[11.5px] text-subtle">weekly off day(s)</span>
        </div>
        <div>
          <button
            className="btn btn-secondary btn-sm"
            disabled={saveStoreDefault.isPending}
            onClick={() => saveStoreDefault.mutate()}
          >
            {saveStoreDefault.isPending ? 'Saving…' : 'Save store default'}
          </button>
        </div>
        {settings?.storeDefault.setByName && (
          <p className="text-[11.5px] text-subtle">
            Last set by {settings.storeDefault.setByName}
            {settings.storeDefault.setAt
              ? ` on ${new Date(settings.storeDefault.setAt).toLocaleDateString()}`
              : ''}
            .
          </p>
        )}
      </div>

      {/* Per-staff override */}
      <div className="mt-4 flex flex-col gap-2">
        <div className="text-[12px] font-bold text-[var(--text)]">Per-staff override</div>
        <div className="grid gap-2 sm:grid-cols-3">
          <select
            className="input"
            value={overrideStaffId}
            onChange={(e) => setOverrideStaffId(e.target.value)}
            aria-label="Staff member for leave override"
          >
            <option value="">Select staff…</option>
            {staff.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-2 text-[12.5px] text-muted">
            Days
            <input
              type="number"
              className="input w-20"
              min={0}
              max={365}
              value={overrideAnnual}
              onChange={(e) => setOverrideAnnual(Number(e.target.value))}
              aria-label="Override annual leave days"
            />
          </label>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {WEEKDAYS.map((day) => (
            <button
              key={day.value}
              type="button"
              onClick={() => toggleDay(overrideOffDays, day.value, setOverrideOffDays)}
              aria-pressed={overrideOffDays.includes(day.value)}
              className={`rounded-full px-2.5 py-1 text-[11.5px] font-semibold transition-colors ${
                overrideOffDays.includes(day.value)
                  ? 'bg-[var(--primary)] text-white'
                  : 'bg-[var(--surface-2)] text-muted'
              }`}
            >
              {day.label.slice(0, 3)}
            </button>
          ))}
          <span className="self-center text-[11.5px] text-subtle">weekly off day(s)</span>
        </div>
        <div>
          <button
            className="btn btn-secondary btn-sm"
            disabled={!overrideStaffId || saveOverride.isPending}
            onClick={() => saveOverride.mutate()}
          >
            {saveOverride.isPending ? 'Saving…' : 'Save override'}
          </button>
        </div>
        {overrides.length > 0 && (
          <div className="flex flex-col gap-1 text-[12.5px] text-muted">
            {overrides.map((override) => (
              <div key={override.id}>
                <span className="font-semibold text-[var(--text)]">{override.staffName}</span> —{' '}
                {override.annualDaysAllowed} days/year
                {override.offDays.length > 0 && `, off ${override.offDayNames.join(', ')}`}
                {override.setByName && ` (set by ${override.setByName})`}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function LeaveCalendarCard() {
  const [from] = useState(() => new Date().toISOString().slice(0, 10));
  const calendarQuery = useQuery({
    queryKey: ['leave-calendar', from],
    queryFn: () => leaveApi.getCalendar({ from, to: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10) }),
  });
  const entries = calendarQuery.data?.entries ?? [];
  const user = useAuthStore((s) => s.user);
  const isBranchLogin = user?.role === 'branch';

  return (
    <div className="card p-4 lg:col-span-2">
      <div className="text-[13px] font-bold text-[var(--text)]">
        Leave calendar — next 30 days{isBranchLogin ? ' (this branch, read-only)' : ''}
      </div>
      {calendarQuery.isLoading && <p className="mt-1 text-[12.5px] text-muted">Loading…</p>}
      {entries.length === 0 && !calendarQuery.isLoading && (
        <p className="mt-1 text-[12.5px] text-muted">
          Nobody is off or on leave in the next 30 days.
        </p>
      )}
      {entries.length > 0 && (
        <div className="mt-2 flex flex-col gap-1.5">
          {entries.map((entry, index) => (
            <div
              key={`${entry.staffId}-${entry.date}-${index}`}
              className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-[12.5px]"
            >
              <span className="font-semibold text-[var(--text)]">{entry.date}</span>
              <span>{entry.staffName}</span>
              <span
                className={
                  entry.kind === 'on-leave' ? 'badge badge-warning' : 'badge badge-neutral'
                }
              >
                {entry.kind === 'on-leave' ? 'On leave' : 'Off'}
              </span>
              <span className="text-muted">{entry.reason}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
