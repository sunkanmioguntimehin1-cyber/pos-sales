'use client';
import { useState } from 'react';
import { IconPlus, IconSearch, IconEdit, IconEye, IconTrash, IconStore } from '@/components/ui/Icons';
import { BranchFormData } from './types';
import { AddBranchModal } from './AddBranchModal';
import { EditBranchModal } from './EditBranchModal';
import { BranchDashboardPanel } from './BranchDashboardPanel';
import { DeleteBranchModal } from './DeleteBranchModal';
import { SkeletonTable } from '@/components/ui/Skeleton';
import { useBranches, useCreateBranch, useUpdateBranch, useDeleteBranch, Branch } from '@/lib/hooks';
import { useCan } from '@/lib/auth/can';
import { SectionBar } from '@/components/shared/SectionBar';

const selectCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-muted text-[13px] outline-none focus:border-[var(--primary)] transition-all appearance-none cursor-pointer pr-7 bg-[image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748B%22 stroke-width=%222%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-no-repeat bg-[position:right_10px_center]";

export function BranchesScreen({
  onNavigate,
}: {
  onNavigate?: (tab: string, branchId: string) => void;
} = {}) {
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [selectedBranch, setSelectedBranch] = useState<Branch | null>(null);
  const [viewPanelBranch, setViewPanelBranch] = useState<Branch | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  const { data: branches = [], isLoading } = useBranches();
  const createBranch = useCreateBranch();
  const updateBranch = useUpdateBranch();
  const deleteBranch = useDeleteBranch();
  const { has, user, isSuperAdmin } = useCan();
  // Add/Edit/Delete branch (incl. branch login credentials) is super-admin
  // only, matching the backend. Viewing stays branches:view — including
  // another branch's dashboard, which the server returns read-only/redacted
  // for branch-scoped logins.
  const canManage = isSuperAdmin;

  // Panel quick actions navigate with the viewed branch id, which the shell
  // stores as the active location. For a branch-scoped login viewing
  // ANOTHER branch (read-only) that would silently move their till
  // location to a branch they cannot sell from, so keep them on their own
  // branch (head office when unassigned, matching the server's fallback).
  const handlePanelNavigate = (tab: string, branchId: string) => {
    if (!onNavigate) return;
    if (has('pos:any-branch')) {
      onNavigate(tab, branchId);
      return;
    }
    const ownBranchId =
      user?.branchId ?? branches.find((b) => b.type === 'head_office')?.id ?? branchId;
    onNavigate(tab, ownBranchId);
  };

  const activeCount = branches.filter(b => b.status === 'active').length;
  const inactiveCount = branches.filter(b => b.status === 'inactive').length;

  const filteredBranches = branches.filter(branch => {
    const matchesSearch =
      branch.name.toLowerCase().includes(search.toLowerCase()) ||
      (branch.address?.toLowerCase().includes(search.toLowerCase()) ?? false) ||
      (branch.manager?.toLowerCase().includes(search.toLowerCase()) ?? false) ||
      (branch.login?.email?.toLowerCase().includes(search.toLowerCase()) ?? false);
    const matchesStatus = statusFilter === 'all' || branch.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  const handleAddBranch = async (data: BranchFormData) => {
    await createBranch.mutateAsync({
      name: data.name,
      address: data.address || undefined,
      phone: data.phone || undefined,
      status: data.status,
      // Manager name is optional.
      manager: data.manager.trim() || undefined,
      login: data.createLogin
        ? {
            email: data.loginEmail.trim(),
            password: data.loginPassword,
            confirmPassword: data.loginConfirmPassword,
            enabled: data.loginEnabled,
          }
        : undefined,
    });
  };

  const handleEditBranch = async (id: string, data: BranchFormData) => {
    const branch = branches.find((b) => b.id === id);
    // The head office cannot be deactivated; the backend rejects the request,
    // so don't offer to send it.
    await updateBranch.mutateAsync({
      branchId: id,
      data: {
        name: data.name,
        address: data.address,
        phone: data.phone,
        status: branch?.type === 'head_office' ? 'active' : data.status,
        manager: data.manager.trim(),
        // Existing login: edit email/enabled, password only when a new one
        // was typed. No login yet: only sent when the add-login toggle is on.
        login:
          data.hasLogin || data.createLogin
            ? {
                email: data.loginEmail.trim(),
                password: data.loginPassword || undefined,
                confirmPassword: data.loginConfirmPassword || undefined,
                enabled: data.loginEnabled,
              }
            : undefined,
      },
    });
  };

  const handleDeleteBranch = (id: string) => {
    deleteBranch.mutate(id);
  };

  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Locations" />
      <div className="grid grid-cols-3 gap-3">
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Total Locations</div>
          <div className="text-[26px] font-extrabold text-[var(--primary)]">{isLoading ? '...' : branches.length}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Active</div>
          <div className="text-[26px] font-extrabold text-[var(--success)]">{isLoading ? '...' : activeCount}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Inactive</div>
          <div className="text-[26px] font-extrabold text-muted">{isLoading ? '...' : inactiveCount}</div>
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
              placeholder="Search branches..."
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
          <select className={selectCls} value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
            <option value="all">All Status</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
          {canManage && (
          <button
            onClick={() => setIsAddModalOpen(true)}
            className="h-9 flex items-center gap-1.5 px-3.5 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
          >
            <IconPlus size={12} /> Add Branch
          </button>
        )}
        </div>

        <div className="overflow-x-auto">
          {isLoading ? (
            <div className="p-4">
              <SkeletonTable rows={3} cols={7} />
            </div>
          ) : (
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  {['Location', 'Manager', 'Branch login (not a staff member)', 'Address', 'Phone', 'Status', 'Actions'].map(h => (
                    <th key={h} className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle border-b border-[var(--border)] bg-[var(--surface-2)] whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredBranches.map(branch => (
                  <tr key={branch.id} className="hover:bg-[var(--input-bg)] transition-colors">
                    <td className="px-4 py-3.5 border-b border-[var(--border)]">
                      <div className="flex items-center gap-2.5">
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                          branch.type === 'head_office'
                            ? 'bg-violet-500/10 text-violet-400'
                            : 'bg-[var(--primary-soft)] text-[var(--primary)]'
                        }`}>
                          <IconStore size={14} />
                        </div>
                        <div className="flex items-center gap-1.5 min-w-0">
                          <button
                            onClick={() => setViewPanelBranch(branch)}
                            className="font-semibold text-[var(--text)] text-[13px] truncate hover:text-[var(--primary)] hover:underline text-left"
                            title={`Open ${branch.name} dashboard`}
                          >
                            {branch.name}
                          </button>
                          {branch.type === 'head_office' && (
                            <span className="px-1.5 py-0.5 rounded-full bg-violet-500/15 text-violet-400 text-[9px] font-bold whitespace-nowrap">
                              HQ
                            </span>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 border-b border-[var(--border)] text-[12px] text-muted">{branch.managerName || branch.manager || '-'}</td>
                    <td className="px-4 py-3.5 border-b border-[var(--border)] text-[12px] text-muted">
                      {branch.login?.email ? (
                        <span className="inline-flex items-center gap-1.5">
                          <span className="truncate max-w-[180px]">{branch.login.email}</span>
                          {!branch.login.enabled && (
                            <span className="px-1.5 py-0.5 rounded-full bg-[var(--danger-soft)] text-[var(--danger)] text-[9px] font-bold whitespace-nowrap">
                              Disabled
                            </span>
                          )}
                        </span>
                      ) : (
                        <span className="text-subtle">No login</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 border-b border-[var(--border)] text-[12px] text-muted max-w-[200px] truncate">{branch.address || '-'}</td>
                    <td className="px-4 py-3.5 border-b border-[var(--border)] text-[12px] text-muted">{branch.phone || '-'}</td>
                    <td className="px-4 py-3.5 border-b border-[var(--border)]">
                      <span className="inline-flex items-center gap-1.5">
                        <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          branch.status === 'active'
                            ? 'bg-[var(--success-soft)] text-[var(--success)]'
                            : 'bg-[var(--input-bg)] text-muted'
                        }`}>
                          {branch.status === 'active' ? 'Active' : 'Inactive'}
                        </span>
                        {branch.isDefault && (
                          <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--primary-soft)] text-[var(--primary)]">
                            Default
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 border-b border-[var(--border)]">
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => setViewPanelBranch(branch)}
                          className="w-7 h-7 flex items-center justify-center rounded-md text-muted hover:text-[var(--primary)] hover:bg-[var(--primary-soft)] transition-all"
                          title="View Details"
                        >
                          <IconEye size={14} />
                        </button>
                        {canManage && (
                        <>
                          <button
                            onClick={() => {
                              setSelectedBranch(branch);
                              setIsEditModalOpen(true);
                            }}
                            className="w-7 h-7 flex items-center justify-center rounded-md text-muted hover:text-[var(--warning)] hover:bg-[var(--warning-soft)] transition-all"
                            title="Edit Branch"
                          >
                            <IconEdit size={14} />
                          </button>
                          <button
                            onClick={() => {
                              setSelectedBranch(branch);
                              setIsDeleteModalOpen(true);
                            }}
                            disabled={branch.type === 'head_office'}
                            className="w-7 h-7 flex items-center justify-center rounded-md text-muted hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-all disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-muted"
                            title={branch.type === 'head_office' ? 'The head office cannot be deleted' : 'Delete Branch'}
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

        <div className="px-4 py-2.5 border-t border-[var(--border)] bg-[var(--surface-2)]">
          <span className="text-xs text-subtle">
            Showing {filteredBranches.length} of {branches.length} locations
          </span>
        </div>
      </div>

      <AddBranchModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        onAdd={handleAddBranch}
        withLogin
      />

      <EditBranchModal
        isOpen={isEditModalOpen}
        onClose={() => {
          setIsEditModalOpen(false);
          setSelectedBranch(null);
        }}
        onEdit={handleEditBranch}
        branch={selectedBranch}
      />

      <BranchDashboardPanel
        // Remount per branch so panel-local state (product search) never
        // carries over from the previously viewed branch.
        key={viewPanelBranch?.id ?? 'none'}
        isOpen={!!viewPanelBranch}
        onClose={() => setViewPanelBranch(null)}
        branch={viewPanelBranch}
        onEdit={(branch) => {
          setViewPanelBranch(null);
          setSelectedBranch(branch);
          setIsEditModalOpen(true);
        }}
        onNavigate={onNavigate ? handlePanelNavigate : undefined}
      />

      <DeleteBranchModal
        isOpen={isDeleteModalOpen}
        onClose={() => {
          setIsDeleteModalOpen(false);
          setSelectedBranch(null);
        }}
        onDelete={handleDeleteBranch}
        branch={selectedBranch}
      />
    </div>
  );
}
