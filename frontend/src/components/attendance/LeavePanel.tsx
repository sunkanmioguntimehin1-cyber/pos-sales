'use client';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  attendanceApi,
  leaveApi,
  LEAVE_TYPE_LABELS,
  type LeaveBalance,
  type LeaveRequest,
  type LeaveRequestType,
  type LeaveHalfDay,
  type LeaveDayStatus,
  type LeaveTypeBalance,
  WEEKDAYS,
} from '@/lib/api';
import { useAuthStore } from '@/store/authStore';
import { can, isSuperAdmin } from '@/lib/auth/can';
import { SectionBar } from '@/components/shared/SectionBar';

function errorMessage(error: unknown, fallback: string): string {
  const data = (error as { response?: { data?: { error?: string } } })?.response?.data;
  return data?.error || fallback;
}

/** Today's date as YYYY-MM-DD, in local time. */
const todayKey = () => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

const tomorrowInput = () => {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return date.toISOString().slice(0, 10);
};

/** Parse a YYYY-MM-DD key as a local date (never UTC-shifted). */
function parseKey(key: string): Date {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day);
}

/** "5 Jan" / "Sun 5 Jan" for a YYYY-MM-DD key. */
function shortDate(key: string, withWeekday = false): string {
  return parseKey(key).toLocaleDateString('en-GB', {
    weekday: withWeekday ? 'short' : undefined,
    day: 'numeric',
    month: 'short',
  });
}

const STATUS_BADGE: Record<string, string> = {
  pending: 'badge badge-warning',
  approved: 'badge badge-success',
  rejected: 'badge badge-danger',
  withdrawn: 'badge badge-neutral',
  cancelled: 'badge badge-neutral',
};

/** "1 day" / "0.5 days" / "3 days". */
function fmtDays(days: number): string {
  return `${days} day${days === 1 ? '' : 's'}`;
}

function halfDayLabel(halfDay: LeaveHalfDay | null | undefined): string | null {
  if (halfDay === 'morning') return 'Morning only';
  if (halfDay === 'afternoon') return 'Afternoon only';
  return null;
}

/**
 * One type's balance, tolerating a balance without `types` (older
 * backend): annual falls back to the top-level fields, other types
 * are then unknown.
 */
function typeBalance(balance: LeaveBalance | undefined, type: LeaveRequestType): LeaveTypeBalance | null {
  if (!balance) return null;
  if (balance.types?.[type]) return balance.types[type];
  if (type === 'annual') {
    return {
      allowed: balance.allowed,
      used: balance.used,
      planned: balance.planned,
      remaining: balance.remaining,
    };
  }
  return null;
}

type LeaveTab = 'mine' | 'requests' | 'calendar';

/**
 * Leave & off days, on the Attendance screen (no separate nav entry yet —
 * the sidebar entry is integrator wiring; see the wiring note in
 * backend/src/controllers/leave.controller.js).
 *
 * Three tabs, each doing one job:
 * - "My leave": balance, what today looks like, mark off today, apply.
 *   Admins also get "Who is off today" here: every staff member out
 *   today, with a Cancel per person.
 * - "Requests": my requests, and — for admins — leave waiting for approval.
 * - "Calendar": who is off or on leave in the next 30 days, grouped by date.
 *
 * Wording is split by viewer: the signed-in staff member reads their
 * own view ("You are off today…"); an admin looking at someone else
 * reads third person with the name ("Tolu Aja is off today…",
 * "Tolu Aja requested 5 days…").
 *
 * Leave RULES (the store default and per-staff overrides) do not live
 * here: they are in Settings → Leave, visible only to super admin /
 * admin with `leave:manage`.
 *
 * Branch login: the read-only calendar only.
 *
 * The server enforces every rule (own record only, balance, overlap,
 * approval); this panel only hides controls the caller cannot use.
 */
export function LeavePanel({
  onGoToSettings,
  highlightLeaveRequestId,
}: {
  onGoToSettings?: () => void;
  /** From a notification link (?requestId=): open Requests and highlight that request. */
  highlightLeaveRequestId?: string | null;
}) {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const isBranchLogin = user?.role === 'branch';
  const canManage = can(user, 'leave:manage') || isSuperAdmin(user);
  const [tab, setTab] = useState<LeaveTab>(
    highlightLeaveRequestId ? 'requests' : isBranchLogin ? 'calendar' : 'mine'
  );

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['leave-balance'] });
    queryClient.invalidateQueries({ queryKey: ['leave-my-requests'] });
    queryClient.invalidateQueries({ queryKey: ['leave-pending'] });
    queryClient.invalidateQueries({ queryKey: ['leave-approved'] });
    queryClient.invalidateQueries({ queryKey: ['leave-settings'] });
    queryClient.invalidateQueries({ queryKey: ['leave-calendar'] });
    // Leave/off changes move the attendance board and the POS picker.
    queryClient.invalidateQueries({ queryKey: ['attendance-me'] });
    queryClient.invalidateQueries({ queryKey: ['attendance-today'] });
    queryClient.invalidateQueries({ queryKey: ['staff'] });
    // A cancel/decision notifies people: refresh the bell too, so the
    // badge and list show the new notification without waiting for the
    // minutely refetch.
    queryClient.invalidateQueries({ queryKey: ['notifications'] });
    queryClient.invalidateQueries({ queryKey: ['notifications-unread-count'] });
  };

  const tabs: { id: LeaveTab; label: string }[] = isBranchLogin
    ? [{ id: 'calendar', label: 'Calendar' }]
    : [
        { id: 'mine', label: 'My leave' },
        { id: 'requests', label: 'Requests' },
        { id: 'calendar', label: 'Calendar' },
      ];

  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Leave & off days" />
      <div className="flex flex-wrap gap-1">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            aria-pressed={tab === item.id}
            className={`rounded-full px-3 py-1.5 text-[12px] font-semibold transition-colors ${
              tab === item.id
                ? 'bg-[var(--primary)] text-white'
                : 'bg-[var(--surface-2)] text-muted'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      {tab === 'mine' && !isBranchLogin && (
        <MyLeaveTab onChanged={invalidate} onGoToSettings={onGoToSettings} canManage={canManage} />
      )}
      {tab === 'requests' && !isBranchLogin && (
        <RequestsTab
          onChanged={invalidate}
          canManage={canManage}
          highlightRequestId={highlightLeaveRequestId}
        />
      )}
      {tab === 'calendar' && <LeaveCalendarTab onChanged={invalidate} canManage={canManage} />}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* My leave: balance, today, apply                                     */
/* ------------------------------------------------------------------ */

function MyLeaveTab({
  onChanged,
  onGoToSettings,
  canManage,
}: {
  onChanged: () => void;
  onGoToSettings?: () => void;
  canManage: boolean;
}) {
  const [startDate, setStartDate] = useState(tomorrowInput());
  const [days, setDays] = useState(1);
  const [type, setType] = useState<LeaveRequestType>('annual');
  /** 'full' = whole day(s); otherwise a single half day (0.5 days). */
  const [halfDay, setHalfDay] = useState<'full' | LeaveHalfDay>('full');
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

  const balance = balanceQuery.data;
  const leaveStatus: LeaveDayStatus | null | undefined = mineQuery.data?.leaveStatus;
  const isClockedIn = Boolean(mineQuery.data?.open);

  const isHalfDay = halfDay !== 'full';
  const requestDays = isHalfDay ? 0.5 : days;
  const selectedBalance = typeBalance(balance, type);

  // Live preview, per type: "Sick, half day (morning): Fri 9 Jan,
  // 7.5 days left after this". Unpaid has no limit, so no count-down.
  const preview = useMemo(() => {
    if (!startDate || !requestDays || requestDays < 0.5) return null;
    const start = parseKey(startDate);
    if (Number.isNaN(start.getTime())) return null;
    const end = new Date(start);
    if (!isHalfDay) end.setDate(end.getDate() + requestDays - 1);
    const endKey = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`;
    const leftAfter =
      selectedBalance?.remaining !== null && selectedBalance?.remaining !== undefined
        ? selectedBalance.remaining - requestDays
        : null;
    return { days: requestDays, startKey: startDate, endKey, leftAfter, type, halfDay: isHalfDay ? halfDay : null };
  }, [startDate, requestDays, isHalfDay, halfDay, selectedBalance, type]);

  const apply = useMutation({
    mutationFn: () =>
      leaveApi.applyForLeave({
        startDate,
        days: requestDays,
        type,
        halfDay: isHalfDay ? halfDay : null,
        reason,
      }),
    onSuccess: (result) => {
      const half = result.request.halfDay ? ` (${halfDayLabel(result.request.halfDay)?.toLowerCase()})` : '';
      const remaining = result.balance.types?.[type]?.remaining ?? result.balance.remaining;
      toast.success(
        `Leave requested: ${LEAVE_TYPE_LABELS[type].toLowerCase()}, ${fmtDays(result.request.days)}${half} from ${result.request.startDate}` +
          (remaining !== null && remaining !== undefined
            ? ` — ${remaining} day${remaining === 1 ? '' : 's'} remaining`
            : ' — unpaid leave has no limit')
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
    mutationFn: () => leaveApi.cancelOffDay(todayKey()),
    onSuccess: (result) => {
      toast.success(
        result.source === 'pattern'
          ? `Off day on ${shortDate(todayKey(), true)} cancelled — you can clock in today. Your weekly off day stays as it is.`
          : "Today's off day cancelled — you can clock in again"
      );
      onChanged();
    },
    onError: (error) => toast.error(errorMessage(error, 'Could not cancel off day')),
  });

  const offToday = leaveStatus?.kind === 'off';
  const onLeaveToday = leaveStatus?.kind === 'on-leave';
  const todayLabel = shortDate(todayKey(), true);

  return (
    <div className="card p-4">
      {/* Balance hero */}
      {balanceQuery.isLoading ? (
        <p className="text-[12.5px] text-muted">Loading your leave balance…</p>
      ) : balance ? (
        <div>
          <p className="text-[15px] text-[var(--text)]">
            <span className="font-extrabold">{balance.remaining} days left</span>{' '}
            <span className="text-muted">of {balance.allowed} annual days this year</span>
          </p>
          <p className="mt-0.5 text-[12.5px] text-muted">
            {balance.used} taken
            {balance.planned > 0 ? `, ${balance.planned} requested and waiting` : ''}
            {balance.offDays.length > 0 && (
              <> · Weekly off day{balance.offDays.length === 1 ? '' : 's'}: {balance.offDays.map((d) => WEEKDAYS[d].label).join(', ')}</>
            )}
            .
          </p>
          {/* Per-type balance, so the type picker below is never a guess. */}
          <p className="mt-1 text-[12.5px] text-muted">
            {(['annual', 'sick', 'unpaid'] as const).map((t) => {
              const b = typeBalance(balance, t);
              const label =
                b === null
                  ? `${LEAVE_TYPE_LABELS[t]}: —`
                  : b.remaining === null
                    ? `${LEAVE_TYPE_LABELS[t]}: no limit`
                    : `${LEAVE_TYPE_LABELS[t]}: ${b.remaining} of ${b.allowed} left`;
              return label;
            }).join(' · ')}
          </p>
        </div>
      ) : (
        <p className="text-[12.5px] text-muted">Leave balance unavailable.</p>
      )}

      {/* Today, in plain words */}
      <div className="mt-4 rounded-lg bg-[var(--surface-2)] p-3">
        <div className="text-[12px] font-bold text-[var(--text)]">Today — {todayLabel}</div>
        {onLeaveToday ? (
          <p className="mt-1 text-[12.5px] text-muted">
            You are on approved leave until {leaveStatus?.endDate} ({leaveStatus?.reason}) — you
            cannot clock in or sell until you are back. To change this, cancel the leave request.
          </p>
        ) : offToday ? (
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <p className="flex-1 text-[12.5px] text-muted">
              You are off today ({leaveStatus?.reason}) — you cannot clock in or sell today.
              {leaveStatus?.source === 'pattern' &&
                ' This is your weekly off day; cancelling it only affects today.'}
            </p>
            <button
              className="btn btn-ghost btn-sm"
              disabled={cancelOff.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    `Cancel your off day for today (${todayLabel})? You will be able to clock in and work today instead.` +
                      (leaveStatus?.source === 'pattern'
                        ? ' Only today changes — your weekly off day stays.'
                        : '')
                  )
                ) {
                  cancelOff.mutate();
                }
              }}
            >
              {cancelOff.isPending ? 'Cancelling…' : 'Cancel off day — work today instead'}
            </button>
          </div>
        ) : (
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <p className="flex-1 text-[12.5px] text-muted">
              {isClockedIn
                ? 'You are clocked in and working today.'
                : 'You are working today. Not working? Mark yourself off for today (one tap, reason optional). Off means no clock-in and no sales today, and Attendance shows Off, not Absent.'}
            </p>
            {!isClockedIn && (
              <>
                <input
                  className="input"
                  value={offReason}
                  onChange={(e) => setOffReason(e.target.value)}
                  placeholder="Reason (optional)"
                  aria-label="Off day reason"
                />
                <button
                  className="btn btn-secondary btn-sm"
                  disabled={markOff.isPending}
                  onClick={() => markOff.mutate()}
                >
                  {markOff.isPending ? 'Marking off…' : 'Mark off today'}
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Who is off today (admins only): every staff member out today,
          with a Cancel per person — so an admin can cancel any staff
          member's off day without hunting the calendar. Third person
          throughout: this is someone else's day, never "you". */}
      {canManage && <WhoIsOffToday onChanged={onChanged} />}

      {/* Apply for leave, with a live preview */}
      <div className="mt-4 flex flex-col gap-2">
        <div className="text-[12px] font-bold text-[var(--text)]">Apply for leave</div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Leave type">
          {(['annual', 'sick', 'unpaid'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setType(t)}
              aria-pressed={type === t}
              className={`rounded-full px-3 py-1.5 text-[12px] font-semibold transition-colors ${
                type === t
                  ? 'bg-[var(--primary)] text-white'
                  : 'bg-[var(--surface-2)] text-muted'
              }`}
            >
              {LEAVE_TYPE_LABELS[t]}
            </button>
          ))}
          {type === 'unpaid' && (
            <span className="self-center text-[11.5px] text-subtle">
              No limit — approval still required
            </span>
          )}
        </div>
        {/* Half day: morning = before 12:00, afternoon = from 12:00. A
            half-day leave blocks only that half of the day. */}
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Full or half day">
          {(
            [
              ['full', 'Full day'],
              ['morning', 'Morning only'],
              ['afternoon', 'Afternoon only'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setHalfDay(value)}
              aria-pressed={halfDay === value}
              className={`rounded-full px-3 py-1.5 text-[12px] font-semibold transition-colors ${
                halfDay === value
                  ? 'bg-[var(--primary)] text-white'
                  : 'bg-[var(--surface-2)] text-muted'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="text-[11.5px] text-subtle">
          {halfDay === 'morning'
            ? 'Morning leave ends at 12:00 — you can clock in after 12:00.'
            : halfDay === 'afternoon'
              ? 'Afternoon leave starts at 12:00 — you can work the morning and clock in before 12:00.'
              : 'A half day covers only that half: morning ends at 12:00, afternoon starts at 12:00.'}
        </p>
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
              value={isHalfDay ? 0.5 : days}
              disabled={isHalfDay}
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
        {preview && (
          <p
            className={`text-[12.5px] ${
              preview.leftAfter !== null && preview.leftAfter < 0
                ? 'font-semibold text-[var(--danger,#dc2626)]'
                : 'text-muted'
            }`}
          >
            {LEAVE_TYPE_LABELS[preview.type]}
            {preview.halfDay ? `, half day (${preview.halfDay})` : ''}:{' '}
            {shortDate(preview.startKey, true)}
            {preview.halfDay ? '' : ` → ${shortDate(preview.endKey)}`}
            {` — ${preview.days} day${preview.days === 1 ? '' : 's'}`}
            {preview.leftAfter !== null &&
              (preview.leftAfter < 0
                ? ` — that is ${-preview.leftAfter} day${-preview.leftAfter === 1 ? '' : 's'} more than your ${selectedBalance?.remaining} days left`
                : `, ${preview.leftAfter} day${preview.leftAfter === 1 ? '' : 's'} left after this`)}
            {preview.leftAfter === null && type === 'unpaid' ? ', no limit on unpaid leave' : ''}
            .
          </p>
        )}
        <div>
          <button
            className="btn btn-primary btn-sm"
            disabled={
              !startDate ||
              !requestDays ||
              requestDays < 0.5 ||
              !reason.trim() ||
              (preview?.leftAfter ?? 0) < 0 ||
              apply.isPending
            }
            onClick={() => apply.mutate()}
          >
            {apply.isPending ? 'Requesting…' : 'Request leave'}
          </button>
        </div>
        <p className="text-[11.5px] text-subtle">
          Requests are checked against your remaining balance and cannot overlap another
          request. Approved leave blocks clock-in and selling on those dates
          (a half day blocks only that half).
        </p>
      </div>

      {canManage && onGoToSettings && (
        <p className="mt-4 text-[12.5px] text-muted">
          Leave rules are set in{' '}
          <button type="button" className="font-semibold text-[var(--primary)] underline" onClick={onGoToSettings}>
            Settings → Leave
          </button>
          .
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Who is off today: the admin's today roster                          */
/* ------------------------------------------------------------------ */

/**
 * Admin / super-admin only: who is off or on leave today, with a
 * Cancel button per person. This is the fix for "an admin cannot
 * cancel another staff member's off day for today" — the calendar
 * only offered future dates, and the Today box above is the viewer's
 * own day. Wording is third person with the name ("Tolu Aja is off
 * today (Off day)"), never the staff's own-view "You are off today".
 * Cancelling notifies the staff member and the branch's other admins
 * (server-side, best-effort) and invalidates the calendar, the
 * attendance board and the POS picker, so the change is visible at
 * once.
 */
function WhoIsOffToday({ onChanged }: { onChanged: () => void }) {
  const user = useAuthStore((s) => s.user);
  const today = todayKey();

  // One-day window: the calendar endpoint returns an entry per staff
  // member per date, so this is exactly today's roster.
  const calendarQuery = useQuery({
    queryKey: ['leave-calendar', today, today],
    queryFn: () => leaveApi.getCalendar({ from: today, to: today }),
  });
  const entries = useMemo(
    () => (calendarQuery.data?.entries ?? []).filter((entry) => entry.date === today),
    [calendarQuery.data, today]
  );

  const cancelOff = useMutation({
    mutationFn: ({ staffId }: { staffId: string }) =>
      leaveApi.cancelOffDay(today, staffId !== user?.id ? staffId : undefined),
    onSuccess: (result, variables) => {
      const name =
        entries.find((entry) => entry.staffId === variables.staffId)?.staffName ?? 'Staff member';
      toast.success(
        result.source === 'pattern'
          ? `${name}'s off day today cancelled — they can clock in today. Their weekly off day stays as it is.`
          : `${name}'s off day today cancelled — they can clock in today`
      );
      onChanged();
    },
    onError: (error) => toast.error(errorMessage(error, 'Could not cancel off day')),
  });

  return (
    <div className="mt-4 rounded-lg bg-[var(--surface-2)] p-3">
      <div className="text-[12px] font-bold text-[var(--text)]">
        Who is off today — {shortDate(today, true)}
      </div>
      {calendarQuery.isLoading && (
        <p className="mt-1 text-[12.5px] text-muted">Loading…</p>
      )}
      {!calendarQuery.isLoading && entries.length === 0 && (
        <p className="mt-1 text-[12.5px] text-muted">Nobody is off or on leave today.</p>
      )}
      {entries.map((entry) => (
        <div
          key={`${entry.staffId}-${entry.date}`}
          className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-[var(--card)] px-3 py-2 text-[12.5px]"
        >
          {entry.kind === 'on-leave' ? (
            <p className="flex-1 text-muted">
              <span className="font-semibold text-[var(--text)]">{entry.staffName}</span> is on
              approved leave until {entry.endDate} ({entry.reason}) — they cannot clock in or
              sell until they are back.
              {entry.halfDay && ` (${halfDayLabel(entry.halfDay)} only.)`}
            </p>
          ) : (
            <p className="flex-1 text-muted">
              <span className="font-semibold text-[var(--text)]">{entry.staffName}</span> is off
              today ({entry.reason}) — they cannot clock in or sell today.
              {entry.source === 'pattern' && ' This is their weekly off day; cancelling it only affects today.'}
            </p>
          )}
          {entry.branchName && <span className="text-subtle">{entry.branchName}</span>}
          {entry.kind === 'off' ? (
            <button
              className="btn btn-ghost btn-sm"
              disabled={cancelOff.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    `Cancel ${entry.staffName}'s off day for today (${shortDate(today, true)})? They will be able to clock in and work today instead.` +
                      (entry.source === 'pattern'
                        ? ' Only today changes — their weekly off day stays.'
                        : '')
                  )
                ) {
                  cancelOff.mutate({ staffId: entry.staffId });
                }
              }}
            >
              {cancelOff.isPending
                ? 'Cancelling…'
                : `Cancel ${entry.staffName}'s off day — work today instead`}
            </button>
          ) : (
            <span className="text-[11.5px] text-subtle">
              Cancel the leave request in the Requests tab to bring them back.
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Requests: mine, plus approvals for admins                           */
/* ------------------------------------------------------------------ */

function RequestsTab({
  onChanged,
  canManage,
  highlightRequestId,
}: {
  onChanged: () => void;
  canManage: boolean;
  /** From a notification link: open on this request and highlight its row. */
  highlightRequestId?: string | null;
}) {
  const user = useAuthStore((s) => s.user);
  const [rejectNotes, setRejectNotes] = useState<Record<string, string>>({});

  const myRequestsQuery = useQuery({
    queryKey: ['leave-my-requests'],
    queryFn: () => leaveApi.getRequests({ limit: 50 }),
  });
  const pendingQuery = useQuery({
    queryKey: ['leave-pending'],
    queryFn: () => leaveApi.getRequests({ status: 'pending', limit: 100 }),
    enabled: canManage,
  });
  // Approved leave in scope, so an admin can cancel it from here.
  const approvedQuery = useQuery({
    queryKey: ['leave-approved'],
    queryFn: () => leaveApi.getRequests({ status: 'approved', limit: 100 }),
    enabled: canManage,
  });

  const myRequests = useMemo(() => myRequestsQuery.data?.requests ?? [], [myRequestsQuery.data]);
  const pending: LeaveRequest[] = useMemo(
    () => pendingQuery.data?.requests ?? [],
    [pendingQuery.data]
  );
  const approved: LeaveRequest[] = useMemo(
    () => approvedQuery.data?.requests ?? [],
    [approvedQuery.data]
  );

  // A notification link lands here with ?requestId=: scroll the row
  // into view and ring it, so the bell opens the request it is about
  // instead of just the tab.
  useEffect(() => {
    if (!highlightRequestId) return;
    const el = document.getElementById(`leave-request-${highlightRequestId}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlightRequestId, myRequests, pending, approved]);

  const decide = useMutation({
    mutationFn: ({ request, action, note }: { request: LeaveRequest; action: 'approve' | 'reject'; note?: string }) =>
      action === 'approve'
        ? leaveApi.approveRequest(request.id, note)
        : leaveApi.rejectRequest(request.id, note ?? ''),
    onSuccess: (request) => {
      toast.success(
        request.status === 'approved'
          ? `Approved ${fmtDays(request.days)} of leave for ${request.staffName}`
          : `Rejected leave for ${request.staffName}`
      );
      onChanged();
    },
    onError: (error) => toast.error(errorMessage(error, 'Decision failed')),
  });

  const withdraw = useMutation({
    mutationFn: (request: LeaveRequest) => leaveApi.withdrawRequest(request.id),
    onSuccess: (request) => {
      toast.success(
        `Leave withdrawn — your ${fmtDays(request.days)} ${request.days === 1 ? 'is' : 'are'} back`
      );
      onChanged();
    },
    onError: (error) => toast.error(errorMessage(error, 'Could not withdraw leave')),
  });

  const cancel = useMutation({
    mutationFn: (request: LeaveRequest) => leaveApi.cancelRequest(request.id),
    onSuccess: (request) => {
      toast.success(
        `Cancelled ${request.staffName}'s leave — their ${fmtDays(request.days)} ${request.days === 1 ? 'is' : 'are'} back`
      );
      onChanged();
    },
    onError: (error) => toast.error(errorMessage(error, 'Could not cancel leave')),
  });

  const today = todayKey();
  /** Own request the caller may withdraw: pending, or approved and not started yet. */
  const canWithdraw = (request: LeaveRequest) =>
    request.staffId === user?.id &&
    (request.status === 'pending' || (request.status === 'approved' && request.startDate > today));

  /**
   * One request in plain words, with the subject split by viewer: an
   * admin looking at someone else's request reads "Tolu Aja requested
   * 5 days of annual leave, 21 Dec → 25 Dec"; the requester reads
   * "You requested 5 days…". The same split applies everywhere a
   * request is shown to someone other than its owner.
   */
  const requestLine = (request: LeaveRequest, subject: string) => (
    <>
      <span className="text-[var(--text)]">
        <span className="font-semibold">{subject}</span> requested {fmtDays(request.days)} of{' '}
        {LEAVE_TYPE_LABELS[request.type ?? 'annual'].toLowerCase()} leave,{' '}
        {shortDate(request.startDate)} → {shortDate(request.endDate)}
        {request.halfDay ? ` (${halfDayLabel(request.halfDay)?.toLowerCase()} only)` : ''}
      </span>
      <span className="text-muted">{request.reason}</span>
    </>
  );

  /** Ring the row a notification link pointed at, so it stands out. */
  const highlightStyle = (request: LeaveRequest) =>
    request.id === highlightRequestId
      ? { outline: '2px solid var(--primary)', outlineOffset: '2px' }
      : undefined;

  /**
   * The approved list is not branch-scoped server-side for managers
   * (only the pending list is), so a manager can see another branch's
   * approved leave — but deciding it is a 403. Hide the buttons
   * instead of offering a decision that fails. Super admins decide
   * any branch.
   */
  const inDecisionScope = (request: LeaveRequest) =>
    isSuperAdmin(user) || !request.branchId || request.branchId === user?.branchId;

  return (
    <div className="card p-4">
      {/* Approvals first for admins: these need an action. */}
      {canManage && (
        <div className="flex flex-col gap-1.5">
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
              id={`leave-request-${request.id}`}
              style={highlightStyle(request)}
              className="flex flex-col gap-2 rounded-lg bg-[var(--surface-2)] px-3 py-2"
            >
              <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                {requestLine(request, request.staffName ?? 'Staff member')}
              </div>
              {inDecisionScope(request) && (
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
              )}
            </div>
          ))}

          {/* Approved leave in scope: an admin can cancel it here. A
              withdrawn/cancelled request stops blocking dates, so the
              days go back to that member of staff. */}
          <div className="mt-4 text-[12px] font-bold text-[var(--text)]">
            Approved leave ({approved.length})
          </div>
          {approvedQuery.isLoading && <p className="text-[12.5px] text-muted">Loading…</p>}
          {approved.length === 0 && !approvedQuery.isLoading && (
            <p className="text-[12.5px] text-muted">No approved leave.</p>
          )}
          {approved.map((request) => (
            <div
              key={request.id}
              id={`leave-request-${request.id}`}
              style={highlightStyle(request)}
              className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-[12.5px]"
            >
              {requestLine(request, request.staffName ?? 'Staff member')}
              {inDecisionScope(request) && (
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={cancel.isPending}
                  onClick={() => {
                    if (
                      window.confirm(
                        `Cancel ${request.staffName}'s approved leave (${shortDate(request.startDate)} → ${shortDate(request.endDate)}, ${fmtDays(request.days)})? Their ${fmtDays(request.days)} will be restored and those dates stop blocking clock-in.`
                      )
                    ) {
                      cancel.mutate(request);
                    }
                  }}
                >
                  {cancel.isPending ? 'Cancelling…' : 'Cancel leave'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* My requests */}
      <div className={`flex flex-col gap-1.5 ${canManage ? 'mt-4' : ''}`}>
        <div className="text-[12px] font-bold text-[var(--text)]">My requests</div>
        {myRequestsQuery.isLoading && <p className="text-[12.5px] text-muted">Loading…</p>}
        {myRequests.length === 0 && !myRequestsQuery.isLoading && (
          <p className="text-[12.5px] text-muted">You have not requested any leave yet.</p>
        )}
        {myRequests.map((request) => (
          <div
            key={request.id}
            id={`leave-request-${request.id}`}
            style={highlightStyle(request)}
            className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-[12.5px]"
          >
            {requestLine(request, 'You')}
            <span className={STATUS_BADGE[request.status]}>{request.status}</span>
            {request.decisionNote && (
              <span className="text-muted">— {request.decisionNote}</span>
            )}
            {request.decidedByName && request.status !== 'pending' && (
              <span className="text-subtle">by {request.decidedByName}</span>
            )}
            {canWithdraw(request) && (
              <button
                className="btn btn-ghost btn-sm"
                disabled={withdraw.isPending}
                onClick={() => {
                  if (
                    window.confirm(
                      `Withdraw this leave request (${shortDate(request.startDate)} → ${shortDate(request.endDate)}, ${fmtDays(request.days)})? This restores your ${fmtDays(request.days)} and those dates stop blocking clock-in.`
                    )
                  ) {
                    withdraw.mutate(request);
                  }
                }}
              >
                {withdraw.isPending ? 'Withdrawing…' : 'Withdraw'}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Calendar: next 30 days, grouped by date                             */
/* ------------------------------------------------------------------ */

function LeaveCalendarTab({ onChanged, canManage }: { onChanged: () => void; canManage: boolean }) {
  const user = useAuthStore((s) => s.user);
  const isBranchLogin = user?.role === 'branch';
  const [from] = useState(() => todayKey());
  const calendarQuery = useQuery({
    queryKey: ['leave-calendar', from],
    queryFn: () =>
      leaveApi.getCalendar({
        from,
        to: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
      }),
  });
  const entries = useMemo(
    () => calendarQuery.data?.entries ?? [],
    [calendarQuery.data]
  );

  // Group by date, earliest first; each date lists who is out that day.
  const byDate = useMemo(() => {
    const groups = new Map<string, typeof entries>();
    for (const entry of entries) {
      const list = groups.get(entry.date) ?? [];
      list.push(entry);
      groups.set(entry.date, list);
    }
    return [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  }, [entries]);

  const cancelOff = useMutation({
    mutationFn: ({ date, staffId }: { date: string; staffId: string }) =>
      leaveApi.cancelOffDay(date, canManage && staffId !== user?.id ? staffId : undefined),
    onSuccess: (result) => {
      toast.success(
        result.source === 'pattern'
          ? `Off day on ${result.date} cancelled — this one date only, the weekly off day stays`
          : `Off day on ${result.date} cancelled`
      );
      onChanged();
    },
    onError: (error) => toast.error(errorMessage(error, 'Could not cancel off day')),
  });

  const today = todayKey();

  return (
    <div className="card p-4">
      <div className="text-[13px] font-bold text-[var(--text)]">
        Leave calendar — next 30 days{isBranchLogin ? ' (this branch, read-only)' : ''}
      </div>
      {calendarQuery.isLoading && <p className="mt-1 text-[12.5px] text-muted">Loading…</p>}
      {entries.length === 0 && !calendarQuery.isLoading && (
        <p className="mt-1 text-[12.5px] text-muted">
          Nobody is off or on leave in the next 30 days.
        </p>
      )}
      {byDate.length > 0 && (
        <div className="mt-2 flex flex-col gap-3">
          {byDate.map(([date, dayEntries]) => (
            <div key={date}>
              <div className="text-[12px] font-bold text-[var(--text)]">
                {shortDate(date, true)}
                {date === today ? ' (today)' : ''}
              </div>
              <div className="mt-1 flex flex-col gap-1.5">
                {dayEntries.map((entry, index) => {
                  // Only off days can be cancelled here, only for today
                  // or a future date, and only your own — unless you
                  // manage leave, in which case any entry in scope.
                  // Today is included: an admin cancelling another
                  // staff member's off day for today does it here (or
                  // from "Who is off today"), not just future dates.
                  // Approved leave is cancelled by cancelling the
                  // request, never from the calendar.
                  const cancellable =
                    !isBranchLogin &&
                    entry.kind === 'off' &&
                    date >= today &&
                    (canManage || entry.staffId === user?.id);
                  const isSomeoneElse = canManage && entry.staffId !== user?.id;
                  return (
                    <div
                      key={`${entry.staffId}-${entry.date}-${index}`}
                      className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-[12.5px]"
                    >
                      <span>{entry.staffName}</span>
                      <span
                        className={
                          entry.kind === 'on-leave' ? 'badge badge-warning' : 'badge badge-neutral'
                        }
                      >
                        {entry.kind === 'on-leave' ? 'On leave' : 'Off'}
                      </span>
                      {entry.kind === 'on-leave' && entry.type && (
                        <span className="badge badge-neutral">{LEAVE_TYPE_LABELS[entry.type]}</span>
                      )}
                      {entry.kind === 'on-leave' && entry.halfDay && (
                        <span className="badge badge-neutral">{halfDayLabel(entry.halfDay)}</span>
                      )}
                      <span className="text-muted">{entry.reason}</span>
                      {cancellable && (
                        <button
                          className="btn btn-ghost btn-sm"
                          disabled={cancelOff.isPending}
                          onClick={() => {
                            if (
                              window.confirm(
                                `Cancel ${entry.staffName}'s off day on ${shortDate(date, true)}? They will be able to clock in and work that day.` +
                                  (entry.source === 'pattern'
                                    ? ' Only that one date changes — their weekly off day stays.'
                                    : '')
                              )
                            ) {
                              cancelOff.mutate({ date, staffId: entry.staffId });
                            }
                          }}
                        >
                          {isSomeoneElse
                            ? `Cancel ${entry.staffName}'s off day`
                            : 'Cancel off day'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
