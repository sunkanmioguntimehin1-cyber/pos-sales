'use client';
import { useState, useMemo } from 'react';
import { IconPlus, IconSearch, IconEdit, IconEye, IconTrash, IconStore, IconLock } from '@/components/ui/Icons';
import { StaffFormData } from './types';
import { AddStaffModal } from './AddStaffModal';
import { EditStaffModal } from './EditStaffModal';
import { ViewStaffPanel } from './ViewStaffPanel';
import { DeleteStaffModal } from './DeleteStaffModal';
import { ResetStaffPinModal } from './ResetStaffPinModal';
import { SkeletonTable } from '@/components/ui/Skeleton';
import { useStaffPaged, useCreateStaff, useUpdateStaff, useDeleteStaff, useRoles, useBranches, useStore, Staff } from '@/lib/hooks';
import { SectionBar } from '@/components/shared/SectionBar';
import { Pagination } from '@/components/shared/Pagination';
import { useCan } from '@/lib/auth/can';

const selectCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-muted text-[13px] outline-none focus:border-[var(--primary)] transition-all appearance-none cursor-pointer pr-7 bg-[image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748B%22 stroke-width=%222%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-no-repeat bg-[position:right_10px_center]";

// Fallbacks only: the backend now attaches `roleName`/`roleColor` to every
// staff response, so the badge below prefers those and these maps exist purely
// for a still-cached or older response.
const roleColors: Record<string, string> = {
  admin: 'bg-[var(--danger-soft)] text-[var(--danger)]',
  manager: 'bg-[var(--primary-soft)] text-[var(--primary)]',
  cashier: 'bg-[var(--success-soft)] text-[var(--success)]',
};

const roleLabels: Record<string, string> = {
  admin: 'Admin',
  manager: 'Manager',
  cashier: 'Cashier',
  branch: 'Branch Login',
};

function roleBadge(member: Staff) {
  return {
    className: member.roleColor ?? roleColors[member.role] ?? 'bg-[var(--primary-soft)] text-[var(--primary)]',
    // A branch login is a shared location account, not a person — label it
    // as such wherever a staff row could show it.
    label: member.role === 'branch' ? 'Branch Login' : member.roleName ?? roleLabels[member.role] ?? member.role,
  };
}

const EMPTY_STAFF: Staff[] = [];

export function StaffScreen() {
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All');
  // Branch dashboard "View staff" lands here pre-filtered to that branch.
  const [branchFilter, setBranchFilter] = useState<string>(() => {
    try { return window.localStorage.getItem('staffBranchFilter') || 'All'; } catch { return 'All'; }
  });
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [selectedStaff, setSelectedStaff] = useState<Staff | null>(null);
  const [viewPanelStaff, setViewPanelStaff] = useState<Staff | null>(null);
  const [pinStaff, setPinStaff] = useState<Staff | null>(null);

  const { has, user } = useCan();
  const canManage = has('staff:manage');
  // Manager passcode resets: when the store toggle is ON, a manager may
  // reset passcodes for staff in their OWN branch only, never for admins.
  // This only decides whether the button shows — the server re-checks the
  // toggle, the branch and the target's role on every reset (including
  // custom roles holding staff:manage/roles:manage, which the button
  // cannot see from the row alone).
  const { data: store } = useStore();
  const managersMayResetPasscodes =
    store?.settings?.security?.managersMayResetPasscodes === true;
  const canResetPasscode = (member: Staff) =>
    canManage ||
    (managersMayResetPasscodes &&
      user?.role === 'manager' &&
      !!user?.branchId &&
      !!member.branchId &&
      String(member.branchId) === String(user.branchId) &&
      member.role !== 'administrator' &&
      member.role !== 'super-admin' &&
      member.role !== 'admin');

  const [page, setPage] = useState(1);
  const { data: paged, isLoading, isFetching } = useStaffPaged({
    role: roleFilter !== 'All' ? roleFilter : undefined,
    status: statusFilter !== 'All' ? statusFilter : undefined,
    branchId: branchFilter !== 'All' ? branchFilter : undefined,
    search: search || undefined,
    page,
    limit: 25,
  });
  const staff = useMemo(
    () =>
      // Branch logins are not staff members: the backend already excludes
      // role `branch` from this list by default, but drop any that slip
      // through (e.g. a stale cached page) so no Staff-page action — view,
      // passcode, edit or delete — can ever target a branch account.
      // Branch logins are managed from the Branches page only.
      (paged?.items ?? EMPTY_STAFF).filter((member) => member.role !== 'branch'),
    [paged?.items]
  );
  const pagination = paged?.pagination ?? { page, limit: 25, total: staff.length, pages: 1 };
  const { data: allRoles = [] } = useRoles();
  const roles = allRoles.filter((role) => role.key !== 'branch');
  const { data: branches = [] } = useBranches();

  const createStaff = useCreateStaff();
  const updateStaff = useUpdateStaff();
  const deleteStaff = useDeleteStaff();

  const activeCount = useMemo(() => staff.filter(s => s.status === 'active').length, [staff]);
  const inactiveCount = useMemo(() => staff.filter(s => s.status === 'inactive').length, [staff]);
  const rolesInUse = useMemo(() => roles.filter(role => role.memberCount > 0).length, [roles]);

  const filteredStaff = useMemo(() => {
    return staff.filter(member => {
      const matchesSearch = 
        member.name.toLowerCase().includes(search.toLowerCase()) ||
        (member.email?.toLowerCase().includes(search.toLowerCase()) ?? false);
      return matchesSearch;
    });
  }, [staff, search]);

  const handleAddStaff = (data: StaffFormData) => {
    createStaff.mutate({
      name: data.name,
      email: data.email,
      phone: data.phone,
      // Both are hashed server-side; an admin creating an account needs to
      // actually set them, otherwise the member can never sign in.
      password: data.password || undefined,
      confirmPassword: data.confirmPassword || undefined,
      pin: data.pin || undefined,
      confirmPin: data.confirmPin || undefined,
      role: data.role,
      status: data.status,
      // An empty select means "not chosen", which the backend reads as the
      // head office — the same place every other unassigned record lands.
      branchId: data.branchId || undefined,
    });
  };

  const handleEditStaff = (id: string, data: StaffFormData) => {
    const member = staff.find((s) => s.id === id);
    const fromBranchId = member?.branchId ?? branches.find((b) => b.type === 'head_office')?.id;
    const toBranchId = data.branchId || branches.find((b) => b.type === 'head_office')?.id;
    if (member && fromBranchId && toBranchId && fromBranchId !== toBranchId) {
      const fromName = branches.find((b) => b.id === fromBranchId)?.name ?? member.branchName ?? 'current branch';
      const toName = branches.find((b) => b.id === toBranchId)?.name ?? 'new branch';
      if (!window.confirm(
        `Move ${member.name} from ${fromName} to ${toName}? They will immediately stop appearing at ${fromName} and can only sell at ${toName}.`
      )) return;
    }
    updateStaff.mutate({
      staffId: id,
      data: {
        name: data.name,
        email: data.email,
        phone: data.phone,
        // Empty strings are dropped: sending '' would hash an empty password.
        ...(data.password ? { password: data.password, confirmPassword: data.confirmPassword } : {}),
        ...(data.pin ? { pin: data.pin, confirmPin: data.confirmPin } : {}),
        role: data.role,
        status: data.status,
        // Always sent, even when empty: this is how someone is moved back to
        // the head office, so omitting it would freeze their current branch.
        branchId: data.branchId || '',
      },
    });
  };

  const handleDeleteStaff = (id: string) => {
    deleteStaff.mutate(id);
  };

  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Staff members" />
      <p className="text-[12px] text-muted -mt-2">
        Staff here are people. A branch&apos;s shared login is managed under Branches — it is not a staff member.
      </p>
      <div className="grid grid-cols-4 gap-3">
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Total Staff</div>
          <div className="text-[26px] font-extrabold text-[var(--primary)]">{isLoading ? '...' : pagination.total}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Active (this page)</div>
          <div className="text-[26px] font-extrabold text-[var(--success)]">{isLoading ? '...' : activeCount}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Inactive (this page)</div>
          <div className="text-[26px] font-extrabold text-muted">{isLoading ? '...' : inactiveCount}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Roles In Use</div>
          <div className="text-[26px] font-extrabold text-[var(--primary)]">{isLoading ? '...' : rolesInUse}</div>
        </div>
      </div>

      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden">
        <div className="px-4 py-3 flex items-center gap-2.5 border-b border-[var(--border)] flex-wrap">
          <div className="relative flex-1">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
              <IconSearch size={14} />
            </span>
            <input
              className="w-full h-9 pl-8 pr-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all"
              placeholder="Search staff..."
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(1); }}
            />
          </div>
          <select className={selectCls} value={roleFilter} onChange={e => { setRoleFilter(e.target.value); setPage(1); }}>
            <option value="All">All Roles</option>
            {roles.map(role => (
              <option key={role.id} value={role.key}>{role.name}</option>
            ))}
          </select>
          <select className={selectCls} value={statusFilter} onChange={e => { setStatusFilter(e.target.value); setPage(1); }}>
            <option value="All">All Status</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
          <select
            className={selectCls}
            value={branchFilter}
            onChange={e => {
              setBranchFilter(e.target.value); setPage(1);
              try {
                if (e.target.value === 'All') window.localStorage.removeItem('staffBranchFilter');
                else window.localStorage.setItem('staffBranchFilter', e.target.value);
              } catch {}
            }}
          >
            <option value="All">All Branches</option>
            {branches.map(branch => (
              <option key={branch.id} value={branch.id}>
                {branch.name}{branch.type === 'head_office' ? ' (HQ)' : ''}
              </option>
            ))}
          </select>
          {canManage && (
            <button
              onClick={() => setIsAddModalOpen(true)}
              className="h-9 flex items-center gap-1.5 px-3.5 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
            >
              <IconPlus size={12} /> Add Staff
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          {isLoading ? (
            <div className="p-4">
              <SkeletonTable rows={5} cols={7} />
            </div>
          ) : (
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  {['Staff Member', 'Email', 'Role', 'Location', 'Phone', 'Status', 'Actions'].map(h => (
                    <th key={h} className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle border-b border-[var(--border)] bg-[var(--surface-2)] whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredStaff.map(member => (
                  <tr key={member.id} className="hover:bg-[var(--input-bg)] transition-colors">
                    <td className="px-4 py-3.5 border-b border-[var(--border)]">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[var(--primary)] to-[var(--accent)] flex items-center justify-center text-white text-xs font-bold">
                          {member.name.split(' ').map(n => n[0]).join('').toUpperCase()}
                        </div>
                        <span className="font-semibold text-[var(--text)] text-[13px]">{member.name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 border-b border-[var(--border)] text-[12px] text-muted">{member.email || '-'}</td>
                    <td className="px-4 py-3.5 border-b border-[var(--border)]">
                      <span className="inline-flex flex-wrap items-center gap-1">
                        <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${roleBadge(member).className}`}>
                          {roleBadge(member).label}
                        </span>
                        {branches.some((b) => b.managerId === member.id && member.branchId === b.id) && (
                          <span className="inline-flex rounded-full bg-[var(--primary-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--primary)]">
                            Branch manager
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 border-b border-[var(--border)]">
                      {/* A blank branch means a record that predates branch
                          assignment and has not been backfilled since — shown
                          as such rather than guessing a location. */}
                      <span className="inline-flex items-center gap-1.5 text-[12px] text-muted">
                        <IconStore size={12} className="text-subtle" />
                        {member.branchName ?? 'Unassigned'}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 border-b border-[var(--border)] text-[12px] text-muted">{member.phone || '-'}</td>
                    <td className="px-4 py-3.5 border-b border-[var(--border)]">
                      <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        member.status === 'active' 
                          ? 'bg-[var(--success-soft)] text-[var(--success)]' 
                          : 'bg-[var(--input-bg)] text-muted'
                      }`}>
                        {member.status === 'active' ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 border-b border-[var(--border)]">
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => setViewPanelStaff(member)}
                          className="w-7 h-7 flex items-center justify-center rounded-md text-muted hover:text-[var(--primary)] hover:bg-[var(--primary-soft)] transition-all"
                          title="View Details"
                        >
                          <IconEye size={14} />
                        </button>
                        {/* Labelled, not icon-only: this is the forgotten-
                            passcode recovery path, so it has to be
                            findable. "Set" when they have no passcode
                            yet, "Reset" when replacing one. The backend
                            re-checks authority and refuses anyone whose
                            role outranks the caller — and, for managers,
                            anyone outside their own branch or any admin.
                            Managers only see this button at all when the
                            store toggle is on (see canResetPasscode). */}
                        {canResetPasscode(member) && member.role !== 'branch' && (
                        <button
                          onClick={() => setPinStaff(member)}
                          className="h-7 flex items-center gap-1 px-2 rounded-md text-[11px] font-semibold text-muted hover:text-[var(--warning)] hover:bg-[var(--warning-soft)] transition-all whitespace-nowrap"
                          title={member.hasPin === false
                            ? `Set a POS passcode for ${member.name}`
                            : `Reset ${member.name}'s POS passcode`}
                        >
                          <IconLock size={12} />
                          {member.hasPin === false ? 'Set passcode' : 'Reset passcode'}
                        </button>
                        )}
                        {canManage && (
                          <>
                            <button
                              onClick={() => {
                                setSelectedStaff(member);
                                setIsEditModalOpen(true);
                              }}
                              className="w-7 h-7 flex items-center justify-center rounded-md text-muted hover:text-[var(--warning)] hover:bg-[var(--warning-soft)] transition-all"
                              title="Edit Staff"
                            >
                              <IconEdit size={14} />
                            </button>
                            <button
                              onClick={() => {
                                setSelectedStaff(member);
                                setIsDeleteModalOpen(true);
                              }}
                              className="w-7 h-7 flex items-center justify-center rounded-md text-muted hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-all"
                              title="Delete Staff"
                            >
                              <IconTrash size={14} />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <Pagination
          pagination={pagination}
          showing={filteredStaff.length}
          noun="staff members"
          onPageChange={setPage}
          isFetching={isFetching}
        />
      </div>

      <AddStaffModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        onAdd={handleAddStaff}
      />

      <EditStaffModal
        isOpen={isEditModalOpen}
        onClose={() => {
          setIsEditModalOpen(false);
          setSelectedStaff(null);
        }}
        onEdit={handleEditStaff}
        staff={selectedStaff}
      />

      <ViewStaffPanel
        isOpen={!!viewPanelStaff}
        onClose={() => setViewPanelStaff(null)}
        staff={viewPanelStaff}
      />

      <ResetStaffPinModal
        key={pinStaff?.id ?? 'none'}
        isOpen={!!pinStaff}
        onClose={() => setPinStaff(null)}
        staff={pinStaff}
      />

      <DeleteStaffModal
        isOpen={isDeleteModalOpen}
        onClose={() => {
          setIsDeleteModalOpen(false);
          setSelectedStaff(null);
        }}
        onDelete={handleDeleteStaff}
        staff={selectedStaff}
      />
    </div>
  );
}
