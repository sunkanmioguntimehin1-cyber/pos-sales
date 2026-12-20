'use client';
import { useMemo, useState } from 'react';
import { IconPlus, IconEdit, IconTrash, IconShield, IconMapPin } from '@/components/ui/Icons';
import { SkeletonTable } from '@/components/ui/Skeleton';
import { Role } from '@/lib/api';
import { ALL_PERMISSIONS } from '@/lib/api/roles';
import { useRoles } from '@/lib/hooks';
import { useRoleDeleteRequests, useUpdateRole } from '@/lib/hooks/useRoles';
import { useCan } from '@/lib/auth/can';
import { RoleFormModal } from './RoleFormModal';
import { DeleteRoleModal } from './DeleteRoleModal';
import { RequestDeleteRoleModal } from './RequestDeleteRoleModal';
import { RoleDeleteRequestsSection } from './RoleDeleteRequestsSection';
import { SectionBar } from '@/components/shared/SectionBar';

/**
 * Permissions in the app catalogue that this role does not hold yet — the
 * "new permissions" warning. Two are deliberately excluded: `roles:manage`
 * and `activity:view` are super-admin-only by design (the Admin role must
 * never gain roles:manage, and the activity log additionally checks the
 * system role server-side, so granting activity:view to a custom role
 * would do nothing). Everything else a role lacks is listed with a
 * one-click Add, so a customised role never silently misses a permission
 * added after it was last set up. Nothing is granted automatically.
 */
function missingPermissions(role: Role) {
  const held = new Set(role.permissions);
  return ALL_PERMISSIONS.filter(
    (permission) =>
      !held.has(permission.key) &&
      permission.key !== 'roles:manage' &&
      permission.key !== 'activity:view'
  );
}

export function RolesScreen() {
  const { data: roles = [], isLoading } = useRoles();
  const { has, isSuperAdmin } = useCan();
  const canManage = has('roles:manage');
  const updateRole = useUpdateRole();
  // Same query the requests section below uses (deduped by react-query):
  // a super admin sees every pending request, an admin their own — either
  // way the card can show that a deletion is already waiting.
  const { data: deleteRequests } = useRoleDeleteRequests(canManage);
  const pendingRoleIds = useMemo(
    () =>
      new Set(
        (deleteRequests?.requests ?? [])
          .filter((request) => request.status === 'pending')
          .map((request) => request.roleId)
      ),
    [deleteRequests]
  );

  const [formRole, setFormRole] = useState<Role | null | 'new'>(null);
  const [deleteRole, setDeleteRole] = useState<Role | null>(null);
  const [requestDeleteRole, setRequestDeleteRole] = useState<Role | null>(null);

  const systemCount = useMemo(() => roles.filter((role) => role.isSystem).length, [roles]);
  const customRoles = useMemo(() => roles.filter((role) => !role.isSystem), [roles]);
  const totalMembers = useMemo(() => roles.reduce((sum, role) => sum + role.memberCount, 0), [roles]);

  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Roles & permissions" />
      <div className="grid grid-cols-4 gap-3">
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Total Roles</div>
          <div className="text-[26px] font-extrabold text-[var(--primary)]">{isLoading ? '...' : roles.length}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Custom Roles</div>
          <div className="text-[26px] font-extrabold text-[var(--success)]">{isLoading ? '...' : customRoles.length}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Built-in</div>
          <div className="text-[26px] font-extrabold text-[var(--warning)]">{isLoading ? '...' : systemCount}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Members Assigned</div>
          <div className="text-[26px] font-extrabold text-muted">{isLoading ? '...' : totalMembers}</div>
        </div>
      </div>

      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden">
        <div className="px-4 py-3 flex items-center gap-2.5 border-b border-[var(--border)]">
          <div className="flex-1">
            <p className="text-[10px] font-bold uppercase tracking-widest text-subtle mb-0.5">Permissions</p>
            <p className="text-[12px] text-muted">
              Roles bundle the actions your staff can take. Change a role and every holder picks it up on their next login.
            </p>
            {!canManage && (
              <p className="mt-1.5 text-[12px] font-semibold text-[var(--warning)]">
                Only the super admin can edit roles — you are viewing them read-only.
              </p>
            )}
          </div>
          {canManage && (
            <button
              onClick={() => setFormRole('new')}
              className="h-9 flex items-center gap-1.5 px-3.5 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
            >
              <IconPlus size={12} /> Add Role
            </button>
          )}
        </div>

        {isLoading ? (
          <div className="p-4">
            <SkeletonTable rows={3} cols={4} />
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 p-4">
            {roles.map((role) => {
              const missing = missingPermissions(role);
              return (
              <div
                key={role.id}
                className="flex flex-col gap-3 rounded-xl border border-[var(--border-strong)] p-4 bg-[var(--surface-2)] hover:border-[var(--border)] transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap ${role.color || 'bg-[var(--primary-soft)] text-[var(--primary)]'}`}>
                        {role.key === 'branch' ? 'Branch Login' : role.name}
                      </span>
                      {role.isSystem && (
                        <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-subtle">
                          <IconShield size={10} /> Built-in
                        </span>
                      )}
                      {pendingRoleIds.has(role.id) && (
                        <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap bg-[var(--warning-soft)] text-[var(--warning)]">
                          Delete requested
                        </span>
                      )}
                    </div>
                    <div className="mt-1 truncate text-[11px] text-subtle">{role.key}</div>
                  </div>
                  {canManage && (
                    <div className="flex items-center gap-0.5 flex-shrink-0">
                      <button
                        onClick={() => setFormRole(role)}
                        className="w-7 h-7 flex items-center justify-center rounded-md text-muted hover:text-[var(--warning)] hover:bg-[var(--warning-soft)] transition-all"
                        title="Edit Role"
                      >
                        <IconEdit size={14} />
                      </button>
                      {isSuperAdmin ? (
                        <button
                          onClick={() => setDeleteRole(role)}
                          disabled={role.isSystem || role.memberCount > 0}
                          className="w-7 h-7 flex items-center justify-center rounded-md text-muted hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] disabled:opacity-30 disabled:hover:text-muted disabled:hover:bg-transparent transition-all"
                          title={role.isSystem ? 'Built-in roles cannot be deleted' : role.memberCount > 0 ? 'Role is in use' : 'Delete Role'}
                        >
                          <IconTrash size={14} />
                        </button>
                      ) : (
                        // Admins cannot delete a role — they request it and
                        // a super admin approves. In-use does not block the
                        // request (approval is what waits for reassignment);
                        // an already-pending request does.
                        <button
                          onClick={() => setRequestDeleteRole(role)}
                          disabled={role.isSystem || pendingRoleIds.has(role.id)}
                          className="w-7 h-7 flex items-center justify-center rounded-md text-muted hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] disabled:opacity-30 disabled:hover:text-muted disabled:hover:bg-transparent transition-all"
                          title={
                            role.isSystem
                              ? 'Built-in roles cannot be deleted'
                              : pendingRoleIds.has(role.id)
                                ? 'Delete already requested — waiting for a super admin'
                                : 'Request delete (a super admin approves)'
                          }
                        >
                          <IconTrash size={14} />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {role.description && <p className="text-[12.5px] text-muted line-clamp-2">{role.description}</p>}
                {/* The seeded description alone reads like a location, so say
                    plainly what the account is. Role key stays 'branch'. */}
                {role.key === 'branch' && (
                  <p className="text-[12.5px] text-muted -mt-2">Login for a branch location, not a person.</p>
                )}

                {/* New permissions: the role's set predates permissions that
                    have since been added to the app. Nothing is granted
                    automatically — a roles:manage holder adds them one by
                    one (or all at once) from here. Read-only viewers see
                    the list without the buttons. */}
                {missing.length > 0 && (
                  <div className="rounded-lg border border-[var(--warning)]/40 bg-[var(--warning-soft)] p-3">
                    <p className="text-[12px] font-bold text-[var(--text)]">
                      New permissions — this role doesn&apos;t have {missing.length} yet
                    </p>
                    <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted">
                      Added to the app after this role was last set up
                      {role.updatedAt
                        ? ` (${new Date(role.updatedAt).toLocaleDateString()})`
                        : ''}
                      . Add the ones this role should have.
                    </p>
                    <ul className="mt-2 flex flex-col gap-1.5">
                      {missing.map((permission) => (
                        <li key={permission.key} className="flex items-center justify-between gap-2">
                          <span className="text-[12px] text-muted">
                            <span className="font-semibold text-[var(--text)]">{permission.label}</span>
                            {' '}· <span className="font-mono text-[11px]">{permission.key}</span>
                          </span>
                          {canManage && (
                            <button
                              onClick={() =>
                                updateRole.mutate({
                                  roleId: role.id,
                                  data: { permissions: [...role.permissions, permission.key] },
                                })
                              }
                              disabled={updateRole.isPending}
                              className="flex-shrink-0 h-6 px-2 rounded-md bg-[var(--primary)] text-white text-[11px] font-semibold disabled:opacity-40"
                            >
                              Add
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                    {canManage && missing.length > 1 && (
                      <button
                        onClick={() =>
                          updateRole.mutate({
                            roleId: role.id,
                            data: {
                              permissions: [
                                ...role.permissions,
                                ...missing.map((permission) => permission.key),
                              ],
                            },
                          })
                        }
                        disabled={updateRole.isPending}
                        className="mt-2 h-7 px-3 rounded-md border border-[var(--primary)] text-[var(--primary)] text-[12px] font-semibold disabled:opacity-40"
                      >
                        Add all {missing.length}
                      </button>
                    )}
                  </div>
                )}

                <div className="flex items-center gap-3 text-[11px] text-subtle flex-wrap">
                  <span className="inline-flex items-center gap-1">
                    <IconMapPin size={11} className={role.locationBound ? '' : 'text-[var(--success)]'} />
                    {role.locationBound ? 'Works at their branch' : 'Any location'}
                  </span>
                  <span className="inline-flex items-center gap-1">{role.permissions.length} permission{role.permissions.length === 1 ? '' : 's'}</span>
                  <span className="ml-auto">{role.memberCount} member{role.memberCount === 1 ? '' : 's'}</span>
                </div>
              </div>
              );
            })}
          </div>
        )}
      </div>

      {canManage && <RoleDeleteRequestsSection isSuperAdmin={isSuperAdmin} />}

      {canManage && (
        <>
          <RoleFormModal
            key={formRole === 'new' ? '__new__' : formRole?.id ?? 'closed'}
            isOpen={formRole !== null}
            onClose={() => setFormRole(null)}
            role={formRole === 'new' ? null : formRole}
          />
          {isSuperAdmin ? (
            <DeleteRoleModal
              isOpen={!!deleteRole}
              onClose={() => setDeleteRole(null)}
              role={deleteRole}
            />
          ) : (
            <RequestDeleteRoleModal
              key={requestDeleteRole?.id ?? 'closed'}
              isOpen={!!requestDeleteRole}
              onClose={() => setRequestDeleteRole(null)}
              role={requestDeleteRole}
            />
          )}
        </>
      )}
    </div>
  );
}