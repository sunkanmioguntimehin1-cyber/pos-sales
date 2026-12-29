'use client';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import {
  attendanceApi, branchesApi, staffApi,
  type AttendanceRecord, type AttendanceStatus,
} from '@/lib/api';
import { useAuthStore } from '@/store/authStore';
import { can, isSuperAdmin } from '@/lib/auth/can';
import { SectionBar } from '@/components/shared/SectionBar';
import { LeavePanel } from './LeavePanel';
import { PasswordField } from '@/components/shared/PasswordField';
import { Modal } from '@/components/ui/Modal';
import { IconDownload, IconEdit, IconPlus, IconRefresh } from '@/components/ui/Icons';

/**
 * Attendance: who resumed, who has closed, and hours worked — per branch.
 *
 * Scope is the server's (attendance:manage = all branches, branch login =
 * its branch, staff = own records); this screen only hides controls the
 * caller cannot use. Clocking happens two ways: your own login, or the
 * branch till (select staff + their passcode). The branch login itself
 * never clocks in.
 *
 * Both clock cards render the same state machine the server enforces:
 * clocked in (including a stale previous-day/>16h record, shown with its
 * clocked-in-since time) offers only Clock out; not clocked in offers
 * only Clock in. A stale record does not count for sales today — clock
 * out or get an admin correction, then clock in again.
 */

const STATUS_LABELS: Record<AttendanceStatus | 'not-in' | 'off' | 'on-leave', string> = {
  present: 'Present',
  'still-clocked-in': 'In now',
  'missing-clock-out': 'Missing clock-out',
  'not-in': 'Not in yet',
  off: 'Off',
  'on-leave': 'On leave',
};

const STATUS_BADGE: Record<AttendanceStatus | 'not-in' | 'off' | 'on-leave', string> = {
  present: 'badge badge-success',
  'still-clocked-in': 'badge badge-primary',
  'missing-clock-out': 'badge badge-danger',
  'not-in': 'badge badge-neutral',
  off: 'badge badge-neutral',
  'on-leave': 'badge badge-warning',
};

const fmtTime = (iso?: string | null) =>
  iso
    ? new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : '—';

/** HH:MM (24h) for "clocked in since …" clock-state lines. */
const fmtClockTime = (iso?: string | null) =>
  iso
    ? new Date(iso).toLocaleTimeString(undefined, {
        hour: '2-digit', minute: '2-digit', hour12: false,
      })
    : '—';

/**
 * Clock-state line for a staff member, from the server-judged clock status
 * on the staff list (valid today at this branch / elsewhere / stale).
 */
function clockStateText(
  member: { name: string; clock?: import('@/lib/api').StaffClockStatus } | undefined,
  branchName?: string
): string {
  if (!member) return 'Select a staff member to see their clock state.';
  const clock = member.clock;
  if (!clock) return `${member.name}'s clock state will be checked by the server.`;
  switch (clock.status) {
    case 'clocked-in':
      return `${member.name} is clocked in since ${fmtClockTime(clock.clockInAt)}${clock.branchName ? ` at ${clock.branchName}` : ''}.`;
    case 'clocked-in-elsewhere':
      return `${member.name} is clocked in at ${clock.branchName || 'another branch'} since ${fmtClockTime(clock.clockInAt)} — clock out there first, then clock in at ${branchName || 'this branch'}.`;
    case 'stale-clock-in':
      return `${member.name} has a stale clock-in since ${fmtDateTime(clock.clockInAt)}${clock.branchName ? ` at ${clock.branchName}` : ''} — it does not count for today. Clock out (or ask an admin to correct it), then clock in again.`;
    case 'future-clock-in':
      return `${member.name}'s clock-in is dated in the future (${fmtDateTime(clock.clockInAt)}) — clock out or ask an admin to correct it, then clock in again.`;
    default:
      return `${member.name} is not clocked in.`;
  }
}

const fmtDateTime = (iso?: string | null) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
      })
    : '—';

const fmtHours = (record: AttendanceRecord) =>
  `${record.hoursWorked.toFixed(2)}h${record.isOpen ? ' so far' : ''}`;

/** ISO -> value for <input type="datetime-local"> in local time. */
function toLocalInput(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const todayInput = () => toLocalInput(new Date().toISOString()).slice(0, 10);

function errorMessage(error: unknown, fallback: string): string {
  const data = (error as { response?: { data?: { error?: string } } })?.response?.data;
  return data?.error || fallback;
}

export function AttendanceScreen({
  onGoToSettings,
  highlightLeaveRequestId,
  leaveOnly,
}: {
  onGoToSettings?: () => void;
  /** From a notification link (?requestId=): highlight that leave request in the Leave panel. */
  highlightLeaveRequestId?: string | null;
  /**
   * Leave & Off Days mode: renders ONLY the Leave panel — no till
   * clocking, no today board, no history. Staff keep applying for leave
   * through the Leave tab while the Attendance tab (and its board) stays
   * limited to branch logins, super admins and general admins.
   */
  leaveOnly?: boolean;
} = {}) {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const isBranchLogin = user?.role === 'branch';
  const canManage = can(user, 'attendance:manage') || isSuperAdmin(user);
  const canUseTill = isBranchLogin || can(user, 'pos');

  const [date, setDate] = useState(todayInput());
  const [branchFilter, setBranchFilter] = useState('');
  const [staffFilter, setStaffFilter] = useState('');

  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | AttendanceStatus>('');
  const [page, setPage] = useState(1);

  // Till clocking
  const [tillBranchId, setTillBranchId] = useState('');
  const [tillStaffId, setTillStaffId] = useState('');
  const [tillPin, setTillPin] = useState('');

  const [correcting, setCorrecting] = useState<AttendanceRecord | null>(null);
  const [manualOpen, setManualOpen] = useState(false);

  const branchesQuery = useQuery({
    queryKey: ['branches'],
    queryFn: () => branchesApi.getAll(),
    staleTime: 60_000,
    enabled: !leaveOnly,
  });
  const branches = branchesQuery.data ?? [];

  const effectiveTillBranchId =
    tillBranchId || user?.branchId || branches.find((b) => b.type === 'head_office')?.id || branches[0]?.id || '';

  const tillStaffQuery = useQuery({
    queryKey: ['attendance-till-staff', effectiveTillBranchId],
    queryFn: () =>
      staffApi.getAll({ branchId: effectiveTillBranchId, status: 'active', limit: 200 }),
    enabled: canUseTill && Boolean(effectiveTillBranchId) && !leaveOnly,
  });

  const staffFilterQuery = useQuery({
    queryKey: ['attendance-staff-filter'],
    queryFn: () => staffApi.getAll({ status: 'active', limit: 500 }),
    enabled: canManage && !leaveOnly,
  });

  const mineQuery = useQuery({
    queryKey: ['attendance-me'],
    queryFn: () => attendanceApi.getMine(),
    enabled: !isBranchLogin && !leaveOnly,
  });

  const todayQuery = useQuery({
    queryKey: ['attendance-today', date, branchFilter, staffFilter],
    queryFn: () =>
      attendanceApi.getToday({
        date,
        branchId: branchFilter || undefined,
        staffId: staffFilter || undefined,
      }),
    enabled: !leaveOnly,
  });

  const historyParams = useMemo(
    () => ({
      from: from || undefined,
      to: to || undefined,
      branchId: branchFilter || undefined,
      staffId: staffFilter || undefined,
      status: statusFilter || undefined,
      page,
      limit: 50,
    }),
    [from, to, branchFilter, staffFilter, statusFilter, page]
  );

  const historyQuery = useQuery({
    queryKey: ['attendance-history', historyParams],
    queryFn: () => attendanceApi.getHistory(historyParams),
    enabled: !leaveOnly,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['attendance-me'] });
    queryClient.invalidateQueries({ queryKey: ['attendance-today'] });
    queryClient.invalidateQueries({ queryKey: ['attendance-history'] });
    // Clock state also rides on the staff list (till dropdown here, POS
    // picker): refresh it so the offered clock action flips immediately.
    queryClient.invalidateQueries({ queryKey: ['attendance-till-staff'] });
    queryClient.invalidateQueries({ queryKey: ['staff'] });
  };

  const selfClock = useMutation({
    mutationFn: (action: 'in' | 'out') =>
      action === 'in' ? attendanceApi.clockIn() : attendanceApi.clockOut(),
    onSuccess: (record, action) => {
      toast.success(
        action === 'in'
          ? `Clocked in at ${fmtTime(record.clockInAt)}`
          : `Clocked out — ${record.hoursWorked.toFixed(2)}h worked`
      );
      invalidate();
    },
    onError: (error) => toast.error(errorMessage(error, 'Clock action failed')),
  });

  const tillClock = useMutation({
    mutationFn: (action: 'in' | 'out') => {
      const data = { staffId: tillStaffId, pin: tillPin, branchId: effectiveTillBranchId };
      return action === 'in' ? attendanceApi.clockIn(data) : attendanceApi.clockOut(data);
    },
    onSuccess: (record, action) => {
      toast.success(
        `${record.staffName || 'Staff member'} clocked ${action} at ${fmtTime(
          action === 'in' ? record.clockInAt : record.clockOutAt
        )}`
      );
      setTillPin('');
      invalidate();
    },
    onError: (error) => {
      setTillPin('');
      toast.error(errorMessage(error, 'Clock action failed'));
      invalidate();
    },
  });

  const exportCsv = async () => {
    try {
      const { records } = await attendanceApi.getHistory({
        ...historyParams,
        page: 1,
        limit: 1000,
      });
      const escape = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;
      const lines = [
        ['Staff', 'Branch', 'Date', 'Resume (clock in)', 'Close (clock out)', 'Hours worked', 'Status', 'Source', 'Notes', 'Edited by', 'Edit reason']
          .map(escape)
          .join(','),
        ...records.map((record) =>
          [
            record.staffName || '',
            record.branchName || '',
            record.clockInAt.slice(0, 10),
            new Date(record.clockInAt).toLocaleString(),
            record.clockOutAt ? new Date(record.clockOutAt).toLocaleString() : '',
            record.hoursWorked.toFixed(2),
            STATUS_LABELS[record.status],
            record.source,
            record.notes || '',
            record.editedByName || '',
            record.editReason || '',
          ]
            .map(escape)
            .join(',')
        ),
      ];
      const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `attendance-${from || 'all'}-to-${to || todayInput()}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(errorMessage(error, 'CSV export failed'));
    }
  };

  const today = todayQuery.data;
  const history = historyQuery.data;
  const myOpen = mineQuery.data?.open;
  const myClock = mineQuery.data?.clock;
  const tillMember = (tillStaffQuery.data ?? []).find((member) => member.id === tillStaffId);
  const tillBranchName = branches.find((branch) => branch.id === effectiveTillBranchId)?.name;
  const tillClockedIn = tillMember?.clock?.isClockedIn ?? false;

  // Leave & Off Days mode (see the `leaveOnly` prop above): staff keep
  // the Leave panel and nothing else — the till clocking, My clock card,
  // board and history never render (and their queries above never fire).
  if (leaveOnly) {
    return (
      <div className="flex flex-col gap-4">
        <LeavePanel onGoToSettings={onGoToSettings} highlightLeaveRequestId={highlightLeaveRequestId} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <SectionBar
        title={
          isBranchLogin
            ? 'Attendance — this branch'
            : canManage
              ? 'Attendance — all branches'
              : 'My attendance'
        }
        action={
          <div className="flex items-center gap-2">
            {canManage && (
              <button className="btn btn-secondary btn-sm" onClick={() => setManualOpen(true)}>
                <IconPlus size={14} /> Manual entry
              </button>
            )}
            <button
              className="btn btn-ghost btn-sm"
              onClick={invalidate}
              aria-label="Refresh attendance"
            >
              <IconRefresh size={14} />
            </button>
          </div>
        }
      />

      {/* Clock cards */}
      <div className="grid gap-4 lg:grid-cols-2">
        {!isBranchLogin && (
          <div className="card p-4">
            <div className="text-[13px] font-bold text-[var(--text)]">My clock</div>
            <p className="mt-1 text-[12.5px] text-muted">
              {mineQuery.isLoading
                ? 'Loading your clock state…'
                : mineQuery.data?.leaveStatus?.kind === 'on-leave'
                  ? `You are on approved leave until ${mineQuery.data.leaveStatus.endDate} (${mineQuery.data.leaveStatus.reason}) — you cannot clock in or sell until you are back.`
                  : mineQuery.data?.leaveStatus?.kind === 'off'
                    ? `You are off today (${mineQuery.data.leaveStatus.reason}) — you cannot clock in or sell today.`
                    : myOpen
                  ? myOpen.isStale || myClock?.status === 'stale-clock-in'
                    ? `You have a stale clock-in since ${fmtDateTime(myOpen.clockInAt)}${myOpen.branchName ? ` at ${myOpen.branchName}` : ''} — it does not count for today or for sales. Clock out (or ask an admin to correct it), then clock in again.`
                    : myClock?.status === 'future-clock-in'
                      ? `Your clock-in is dated in the future (${fmtDateTime(myOpen.clockInAt)}) and does not count. Clock out or ask an admin to correct it, then clock in again.`
                      : `You are clocked in since ${fmtClockTime(myOpen.clockInAt)}${myOpen.branchName ? ` at ${myOpen.branchName}` : ''} — ${fmtHours(myOpen)}.`
                  : 'You are not clocked in. Clock in when you resume work — sales cannot be attributed to you until you do.'}
            </p>
            {/* State machine: clocked in (incl. stale) => only Clock out;
                not clocked in => only Clock in. Off / on leave => neither:
                the server blocks clock-in on those days. */}
            {!mineQuery.isLoading && (
              <div className="mt-3 flex gap-2">
                {myOpen ? (
                  <button
                    className="btn btn-secondary"
                    disabled={selfClock.isPending}
                    onClick={() => selfClock.mutate('out')}
                  >
                    {selfClock.isPending ? 'Clocking out…' : 'Clock out'}
                  </button>
                ) : !mineQuery.data?.leaveStatus ? (
                  <button
                    className="btn btn-primary"
                    disabled={selfClock.isPending}
                    onClick={() => selfClock.mutate('in')}
                  >
                    {selfClock.isPending ? 'Clocking in…' : 'Clock in'}
                  </button>
                ) : null}
              </div>
            )}
          </div>
        )}

        {canUseTill && (
          <div className="card p-4">
            <div className="text-[13px] font-bold text-[var(--text)]">
              Till clock — staff passcode
            </div>
            <p className="mt-1 text-[12.5px] text-muted">
              Select a staff member of this branch; they enter their own passcode to resume or
              close. {isBranchLogin && 'The branch login itself never clocks in.'}{' '}
              {clockStateText(tillMember, tillBranchName)}
              {tillMember?.leaveStatus?.kind === 'on-leave' &&
                ` ${tillMember.name} is on approved leave until ${tillMember.leaveStatus.endDate} — they cannot clock in.`}
              {tillMember?.leaveStatus?.kind === 'off' &&
                ` ${tillMember.name} is off today (${tillMember.leaveStatus.reason}) — they cannot clock in.`}
              {tillMember?.hasPin === false &&
                ' They have no passcode set, so they cannot clock at the till — an admin can set one from Staff management, or they can use their own My clock card.'}
            </p>
            <div className="mt-3 grid gap-2 sm:grid-cols-3">
              {!isBranchLogin && (
                <select
                  className="input"
                  value={effectiveTillBranchId}
                  onChange={(e) => {
                    setTillBranchId(e.target.value);
                    setTillStaffId('');
                  }}
                  aria-label="Till branch"
                >
                  {branches.map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.name}
                    </option>
                  ))}
                </select>
              )}
              <select
                className="input"
                value={tillStaffId}
                onChange={(e) => {
                  setTillStaffId(e.target.value);
                  setTillPin('');
                }}
                aria-label="Staff member"
              >
                <option value="">Select staff…</option>
                {(tillStaffQuery.data ?? []).map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                    {member.leaveStatus?.kind === 'on-leave'
                      ? ` — on leave until ${member.leaveStatus.endDate}`
                      : member.leaveStatus?.kind === 'off'
                        ? ' — off today'
                        : member.clock?.status === 'clocked-in'
                          ? ` — in since ${fmtClockTime(member.clock.clockInAt)}`
                          : member.clock?.status === 'clocked-in-elsewhere'
                            ? ` — in at ${member.clock.branchName || 'another branch'} since ${fmtClockTime(member.clock.clockInAt)}`
                            : member.clock?.isClockedIn
                              ? ' — stale clock-in'
                              : ' — not clocked in'}
                    {member.hasPin === false ? ' (no passcode)' : ''}
                  </option>
                ))}
              </select>
              <PasswordField
                className="input"
                toggleLabel="passcode"
                inputMode="numeric"
                autoComplete="off"
                placeholder="Passcode"
                value={tillPin}
                disabled={!tillMember || tillMember.hasPin === false}
                onChange={(e) => setTillPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                aria-label="Staff passcode"
              />
            </div>
            {/* State machine: an open record (here, elsewhere, or stale)
                offers only Clock out; no open record offers only Clock in;
                nobody selected offers neither. */}
            {tillMember && (
              <div className="mt-3 flex gap-2">
                {tillClockedIn ? (
                  <button
                    className="btn btn-secondary"
                    disabled={!tillPin || tillMember.hasPin === false || tillClock.isPending}
                    onClick={() => tillClock.mutate('out')}
                  >
                    {tillClock.isPending ? 'Clocking out…' : `Clock out ${tillMember.name.split(' ')[0]}`}
                  </button>
                ) : (
                  <button
                    className="btn btn-primary"
                    disabled={!tillPin || tillMember.hasPin === false || !!tillMember.leaveStatus || tillClock.isPending}
                    onClick={() => tillClock.mutate('in')}
                  >
                    {tillClock.isPending ? 'Clocking in…' : `Clock in ${tillMember.name.split(' ')[0]}`}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <label className="flex items-center gap-2 text-[12.5px] text-muted">
          Day
          <input
            type="date"
            className="input"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            aria-label="Board date"
          />
        </label>
        {canManage && (
          <>
            <select
              className="input"
              value={branchFilter}
              onChange={(e) => {
                setBranchFilter(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by branch"
            >
              <option value="">All branches</option>
              {branches.map((branch) => (
                <option key={branch.id} value={branch.id}>
                  {branch.name}
                </option>
              ))}
            </select>
            <select
              className="input"
              value={staffFilter}
              onChange={(e) => {
                setStaffFilter(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by staff member"
            >
              <option value="">All staff</option>
              {(staffFilterQuery.data ?? []).map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </select>
          </>
        )}
        {today && (
          <div className="ml-auto flex flex-wrap gap-2 text-[12px]">
            <span className="badge badge-primary">{today.summary.inNow} in now</span>
            <span className="badge badge-success">{today.summary.present} closed</span>
            {today.summary.missingClockOut > 0 && (
              <span className="badge badge-danger">
                {today.summary.missingClockOut} missing clock-out
              </span>
            )}
            <span className="badge badge-neutral">{today.summary.notIn} not in yet</span>
            {today.summary.off > 0 && (
              <span className="badge badge-neutral">{today.summary.off} off</span>
            )}
            {today.summary.onLeave > 0 && (
              <span className="badge badge-warning">{today.summary.onLeave} on leave</span>
            )}
          </div>
        )}
      </div>

      {/* Leave & off days */}
      <LeavePanel onGoToSettings={onGoToSettings} highlightLeaveRequestId={highlightLeaveRequestId} />

      {/* Today board */}
      <div className="card overflow-x-auto">
        <table className="table w-full">
          <thead>
            <tr>
              <th>Staff</th>
              <th>Branch</th>
              <th>Status</th>
              <th>Resume</th>
              <th>Close</th>
              <th className="num">Hours</th>
              <th>Via</th>
              {canManage && <th aria-label="Actions" />}
            </tr>
          </thead>
          <tbody>
            {todayQuery.isLoading && (
              <tr>
                <td colSpan={8} className="py-8 text-center text-muted">Loading attendance…</td>
              </tr>
            )}
            {today && today.roster.length === 0 && today.records.length === 0 && (
              <tr>
                <td colSpan={8} className="py-8 text-center text-muted">
                  No attendance for this day.
                </td>
              </tr>
            )}
            {(today?.roster ?? []).map((entry) => (
              <tr key={entry.staffId}>
                <td className="font-semibold text-[var(--text)]">{entry.staffName}</td>
                <td>{entry.record?.branchName || entry.branchName || '—'}</td>
                <td>
                  <span className={STATUS_BADGE[entry.status]}>{STATUS_LABELS[entry.status]}</span>
                </td>
                <td>
                  {entry.record
                    ? entry.record.isStale
                      ? fmtDateTime(entry.record.clockInAt)
                      : fmtClockTime(entry.record.clockInAt)
                    : '—'}
                </td>
                <td>{entry.record ? fmtTime(entry.record.clockOutAt) : '—'}</td>
                <td className="num">{entry.record ? fmtHours(entry.record) : '—'}</td>
                <td className="capitalize">{entry.record?.source || '—'}</td>
                {canManage && (
                  <td>
                    {entry.record && (
                      <button
                        className="btn btn-ghost btn-sm"
                        onClick={() => setCorrecting(entry.record)}
                        aria-label={`Correct ${entry.staffName}'s attendance`}
                      >
                        <IconEdit size={14} /> Correct
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* History */}
      <SectionBar
        title="History"
        action={
          <button className="btn btn-secondary btn-sm" onClick={exportCsv}>
            <IconDownload size={14} /> Export CSV
          </button>
        }
      />
      <div className="flex flex-wrap items-center gap-2.5">
        <label className="flex items-center gap-2 text-[12.5px] text-muted">
          From
          <input
            type="date"
            className="input"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              setPage(1);
            }}
            aria-label="History from date"
          />
        </label>
        <label className="flex items-center gap-2 text-[12.5px] text-muted">
          To
          <input
            type="date"
            className="input"
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setPage(1);
            }}
            aria-label="History to date"
          />
        </label>
        <select
          className="input"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as '' | AttendanceStatus);
            setPage(1);
          }}
          aria-label="Filter history by status"
        >
          <option value="">All statuses</option>
          <option value="present">Present</option>
          <option value="still-clocked-in">In now</option>
          <option value="missing-clock-out">Missing clock-out</option>
        </select>
      </div>

      <div className="card overflow-x-auto">
        <table className="table w-full">
          <thead>
            <tr>
              <th>Staff</th>
              <th>Branch</th>
              <th>Resume</th>
              <th>Close</th>
              <th className="num">Hours</th>
              <th>Status</th>
              <th>Notes / correction</th>
              {canManage && <th aria-label="Actions" />}
            </tr>
          </thead>
          <tbody>
            {historyQuery.isLoading && (
              <tr>
                <td colSpan={8} className="py-8 text-center text-muted">Loading history…</td>
              </tr>
            )}
            {history && history.records.length === 0 && (
              <tr>
                <td colSpan={8} className="py-8 text-center text-muted">
                  No attendance records in this range.
                </td>
              </tr>
            )}
            {(history?.records ?? []).map((record) => (
              <tr key={record.id}>
                <td className="font-semibold text-[var(--text)]">{record.staffName || '—'}</td>
                <td>{record.branchName || '—'}</td>
                <td>{fmtDateTime(record.clockInAt)}</td>
                <td>{fmtDateTime(record.clockOutAt)}</td>
                <td className="num">{fmtHours(record)}</td>
                <td>
                  <span className={STATUS_BADGE[record.status]}>{STATUS_LABELS[record.status]}</span>
                </td>
                <td className="max-w-[220px] text-[12px] text-muted">
                  {record.notes}
                  {record.editReason && (
                    <span className="block">
                      Corrected by {record.editedByName || 'admin'}: {record.editReason}
                    </span>
                  )}
                </td>
                {canManage && (
                  <td>
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() => setCorrecting(record)}
                      aria-label={`Correct ${record.staffName || 'staff'} attendance`}
                    >
                      <IconEdit size={14} /> Correct
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {history && history.pagination.pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-[12.5px] text-muted">
          <span>
            Page {history.pagination.page} of {history.pagination.pages} ({history.pagination.total}{' '}
            records)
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
            disabled={page >= history.pagination.pages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      )}

      {correcting && (
        <CorrectionModal
          record={correcting}
          onClose={() => setCorrecting(null)}
          onSaved={() => {
            setCorrecting(null);
            invalidate();
          }}
        />
      )}
      {manualOpen && (
        <ManualEntryModal
          branches={branches}
          staff={staffFilterQuery.data ?? []}
          onClose={() => setManualOpen(false)}
          onSaved={() => {
            setManualOpen(false);
            invalidate();
          }}
        />
      )}
    </div>
  );
}

function CorrectionModal({
  record,
  onClose,
  onSaved,
}: {
  record: AttendanceRecord;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [clockInAt, setClockInAt] = useState(toLocalInput(record.clockInAt));
  const [clockOutAt, setClockOutAt] = useState(toLocalInput(record.clockOutAt));
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState(record.notes || '');

  const save = useMutation({
    mutationFn: () =>
      attendanceApi.correct(record.id, {
        clockInAt: clockInAt ? new Date(clockInAt).toISOString() : undefined,
        clockOutAt: clockOutAt ? new Date(clockOutAt).toISOString() : null,
        reason,
        notes,
      }),
    onSuccess: () => {
      toast.success('Attendance corrected');
      onSaved();
    },
    onError: (error) => toast.error(errorMessage(error, 'Correction failed')),
  });

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Correct attendance — ${record.staffName || 'staff member'}`}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button
            className="btn btn-primary"
            disabled={!reason.trim() || save.isPending}
            onClick={() => save.mutate()}
          >
            Save correction
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[12.5px] text-muted">
          Corrections are audited: your name, the reason and the previous times stay on the
          record. Leave clock-out empty to keep the record open.
        </p>
        <label className="flex flex-col gap-1 text-[12.5px] text-muted">
          Resume (clock in)
          <input
            type="datetime-local"
            className="input"
            value={clockInAt}
            onChange={(e) => setClockInAt(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-[12.5px] text-muted">
          Close (clock out)
          <input
            type="datetime-local"
            className="input"
            value={clockOutAt}
            onChange={(e) => setClockOutAt(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-[12.5px] text-muted">
          Reason (required)
          <input
            className="input"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Forgot to clock out; closed at 6pm per manager"
          />
        </label>
        <label className="flex flex-col gap-1 text-[12.5px] text-muted">
          Notes
          <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {record.corrections.length > 0 && (
          <div className="rounded-lg bg-[var(--surface-2)] p-3 text-[12px] text-muted">
            {record.corrections.map((correction, index) => (
              <div key={index}>
                {fmtDateTime(correction.at)} — {correction.editedByName || 'Admin'}:{' '}
                {correction.reason}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

function ManualEntryModal({
  branches,
  staff,
  onClose,
  onSaved,
}: {
  branches: { id: string; name: string }[];
  staff: { id: string; name: string; branchId: string | null }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [staffId, setStaffId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [clockInAt, setClockInAt] = useState('');
  const [clockOutAt, setClockOutAt] = useState('');
  const [reason, setReason] = useState('');

  const save = useMutation({
    mutationFn: () =>
      attendanceApi.createManual({
        staffId,
        branchId: branchId || undefined,
        clockInAt: new Date(clockInAt).toISOString(),
        clockOutAt: clockOutAt ? new Date(clockOutAt).toISOString() : undefined,
        reason,
      }),
    onSuccess: () => {
      toast.success('Manual attendance entry added');
      onSaved();
    },
    onError: (error) => toast.error(errorMessage(error, 'Manual entry failed')),
  });

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Manual attendance entry"
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button
            className="btn btn-primary"
            disabled={!staffId || !clockInAt || !reason.trim() || save.isPending}
            onClick={() => save.mutate()}
          >
            Add entry
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[12.5px] text-muted">
          For a forgotten clock-in. The branch defaults to the staff member&apos;s assigned
          branch; the entry is audited with your name and reason.
        </p>
        <label className="flex flex-col gap-1 text-[12.5px] text-muted">
          Staff member
          <select className="input" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">Select staff…</option>
            {staff.map((member) => (
              <option key={member.id} value={member.id}>{member.name}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12.5px] text-muted">
          Branch
          <select className="input" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">Assigned branch</option>
            {branches.map((branch) => (
              <option key={branch.id} value={branch.id}>{branch.name}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12.5px] text-muted">
          Resume (clock in)
          <input
            type="datetime-local"
            className="input"
            value={clockInAt}
            onChange={(e) => setClockInAt(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-[12.5px] text-muted">
          Close (clock out, optional)
          <input
            type="datetime-local"
            className="input"
            value={clockOutAt}
            onChange={(e) => setClockOutAt(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-[12.5px] text-muted">
          Reason (required)
          <input
            className="input"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Till was offline at opening"
          />
        </label>
      </div>
    </Modal>
  );
}
