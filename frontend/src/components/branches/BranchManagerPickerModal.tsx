'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { branchesApi, type Branch } from '@/lib/api/branches';
import { useStaff } from '@/lib/hooks';

/**
 * Pick the staff member who manages a branch.
 *
 * A label only, NOT a role and NOT a permission change — the manager's
 * permissions stay exactly what their staff role gives them. Only
 * active staff of this branch are listed (branch logins are people-less
 * till accounts, never managers). Super admin only — the caller hides
 * the button for everyone else, and the server enforces it too.
 */
export function BranchManagerPickerModal({
  isOpen,
  onClose,
  branch,
}: {
  isOpen: boolean;
  onClose: () => void;
  branch: Branch;
}) {
  const queryClient = useQueryClient();
  const [selectedStaffId, setSelectedStaffId] = useState<string | null>(null);
  const { data: staffList = [], isLoading } = useStaff({
    branchId: branch.id,
    status: 'active',
    limit: 1000,
    enabled: isOpen,
  });
  // Active, real people only: a branch login is a shared till account,
  // not a person who can manage a branch.
  const candidates = staffList.filter((s) => s.role !== 'branch' && s.status === 'active');

  const setManager = useMutation({
    mutationFn: (staffId: string | null) => branchesApi.setManager(branch.id, staffId),
    onSuccess: (updated, staffId) => {
      queryClient.invalidateQueries({ queryKey: ['branches'] });
      queryClient.invalidateQueries({ queryKey: ['branch-dashboard', branch.id] });
      queryClient.invalidateQueries({ queryKey: ['staff'] });
      toast.success(
        staffId
          ? `${updated.managerName ?? 'Staff member'} is now the branch manager of ${branch.name}`
          : `Branch manager removed from ${branch.name}`,
      );
      onClose();
    },
  });

  const selected = candidates.find((s) => s.id === selectedStaffId) ?? null;
  const currentId = branch.managerId ?? null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Branch manager — ${branch.name}`}
      width="md"
      footer={
        <>
          {currentId && (
            <button
              type="button"
              onClick={() => setManager.mutate(null)}
              disabled={setManager.isPending}
              className="mr-auto flex h-9 items-center rounded-lg border border-[color-mix(in_srgb,var(--danger)_40%,transparent)] bg-[var(--danger-soft)] px-4 text-[13px] font-semibold text-[var(--danger)] transition-all disabled:opacity-50"
            >
              Remove manager
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            disabled={setManager.isPending}
            className="flex h-9 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-4 text-[13px] font-semibold text-muted transition-all hover:text-[var(--text)] disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => selected && setManager.mutate(selected.id)}
            disabled={!selected || setManager.isPending}
            className="flex h-9 items-center rounded-lg bg-[var(--primary)] px-4 text-[13px] font-semibold text-white transition-all hover:bg-[var(--primary-hover)] disabled:opacity-50"
          >
            {setManager.isPending ? 'Saving…' : 'Confirm branch manager'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[12px] leading-relaxed text-muted">
          Pick one staff member of {branch.name} to show as its branch manager.
          This is a label, not a role — it changes no permissions. Setting a
          new manager replaces the current one.
        </p>

        {isLoading ? (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 text-[13px] text-subtle">
            Loading staff…
          </div>
        ) : candidates.length === 0 ? (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 text-[13px] text-subtle">
            No active staff at {branch.name} yet — add or move staff to this branch first.
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {candidates.map((staff) => {
              const isCurrent = staff.id === currentId;
              const isSelected = staff.id === selectedStaffId;
              return (
                <button
                  key={staff.id}
                  type="button"
                  onClick={() => setSelectedStaffId(staff.id)}
                  className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                    isSelected
                      ? 'border-[var(--primary)] bg-[var(--primary-soft)]'
                      : 'border-[var(--border)] bg-[var(--surface-2)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-[var(--primary)] text-[11px] font-extrabold text-white">
                    {staff.name.split(' ').map((n) => n[0]).join('').toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-semibold text-[var(--text)]">
                      {staff.name}
                    </div>
                    <div className="truncate text-[11px] text-subtle">
                      {staff.roleName ?? staff.role}
                    </div>
                  </div>
                  {isCurrent && (
                    <span className="inline-flex flex-shrink-0 rounded-full bg-[var(--primary-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--primary)]">
                      Current manager
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
