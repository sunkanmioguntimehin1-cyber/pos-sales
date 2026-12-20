'use client';
import { useState } from 'react';
import { IconPlus, IconEdit, IconTrash, IconCheck, IconX } from '@/components/ui/Icons';
import { PasswordField } from '@/components/shared/PasswordField';
import { Staff, StaffFormData } from '@/components/staff/types';

interface UsersAndRolesProps {
  staff: Staff[];
  onUpdate: (staff: Staff[]) => void;
}

const roleColors: Record<string, string> = {
  admin: 'bg-[var(--danger-soft)] text-[var(--danger)]',
  cashier: 'bg-[var(--success-soft)] text-[var(--success)]',
};

const roleLabels: Record<string, string> = {
  admin: 'Admin',
  cashier: 'Cashier',
  branch: 'Branch Login',
};

export function UsersAndRoles({ staff, onUpdate }: UsersAndRolesProps) {
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  // Confirm entry for the PIN below; kept outside formData because it is
  // never saved — it only has to match `pin` while one is being set.
  const [confirmPin, setConfirmPin] = useState('');
  const [formError, setFormError] = useState('');
  const [formData, setFormData] = useState<StaffFormData>({
    name: '',
    email: '',
    role: 'cashier',
    phone: '',
    pin: '',
    status: 'active',
  });

  const resetForm = () => {
    setFormData({
      name: '',
      email: '',
      role: 'cashier',
      phone: '',
      pin: '',
      status: 'active',
    });
    setConfirmPin('');
    setFormError('');
    setIsAdding(false);
    setEditingId(null);
  };

  /** A PIN being set must be typed twice and match; blank keeps the old one. */
  const pinMatches = () => {
    if (!formData.pin) return true;
    if (formData.pin !== confirmPin) {
      setFormError('Passcodes do not match');
      return false;
    }
    return true;
  };

  const handleAdd = () => {
    if (!formData.name || !formData.email) return;
    if (!pinMatches()) return;
    
    const newStaff: Staff = {
      id: String(Date.now()),
      name: formData.name,
      email: formData.email,
      role: formData.role,
      phone: formData.phone,
      status: formData.status,
      branchId: null,
    };
    onUpdate([...staff, newStaff]);
    resetForm();
  };

  const handleEdit = (id: string) => {
    const s = staff.find(st => st.id === id);
    if (!s) return;
    
    setFormData({
      name: s.name,
      email: s.email,
      role: s.role,
      phone: s.phone,
      status: s.status,
    });
    // PIN is never carried into the edit form; confirm goes with it.
    setConfirmPin('');
    setFormError('');
    setEditingId(id);
    setIsAdding(false);
  };

  const handleUpdate = () => {
    if (!editingId || !formData.name || !formData.email) return;
    if (!pinMatches()) return;
    
    onUpdate(staff.map(s => {
      if (s.id === editingId) {
        return {
          ...s,
          name: formData.name,
          email: formData.email,
          role: formData.role,
          phone: formData.phone,
          status: formData.status,
        };
      }
      return s;
    }));
    resetForm();
  };

  const handleDelete = (id: string) => {
    if (confirm('Are you sure you want to delete this user?')) {
      onUpdate(staff.filter(s => s.id !== id));
    }
  };

  const toggleStatus = (id: string) => {
    onUpdate(staff.map(s => {
      if (s.id === id) {
        return { ...s, status: s.status === 'active' ? 'inactive' : 'active' };
      }
      return s;
    }));
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-[15px] font-bold text-[var(--text)]">Users & Roles</h3>
          <p className="text-[12px] text-subtle mt-0.5">Manage staff accounts and their permissions</p>
        </div>
        {!isAdding && editingId === null && (
          <button
            onClick={() => setIsAdding(true)}
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all flex items-center gap-2"
          >
            <IconPlus size={14} /> Add User
          </button>
        )}
      </div>

      {(isAdding || editingId !== null) && (
        <div className="bg-[var(--surface-2)] border border-[color-mix(in_srgb,var(--primary)_35%,transparent)] rounded-xl p-4">
          <div className="text-[13px] font-bold text-[var(--text)] mb-4">
            {editingId !== null ? 'Edit User' : 'Add New User'}
          </div>
          <div className="grid grid-cols-2 gap-4 mb-4">
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-subtle mb-1.5">Full Name *</label>
              <input
                type="text"
                value={formData.name}
                onChange={e => setFormData({ ...formData, name: e.target.value })}
                className="w-full h-9 px-3 bg-[var(--card)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] outline-none focus:border-[var(--primary)]"
                placeholder="John Doe"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-subtle mb-1.5">Email *</label>
              <input
                type="email"
                value={formData.email}
                onChange={e => setFormData({ ...formData, email: e.target.value })}
                className="w-full h-9 px-3 bg-[var(--card)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] outline-none focus:border-[var(--primary)]"
                placeholder="john@example.com"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-subtle mb-1.5">Phone</label>
              <input
                type="tel"
                value={formData.phone}
                onChange={e => setFormData({ ...formData, phone: e.target.value })}
                className="w-full h-9 px-3 bg-[var(--card)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] outline-none focus:border-[var(--primary)]"
                placeholder="+31 6 1234 5678"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-subtle mb-1.5">Role</label>
              <select
                value={formData.role}
                onChange={e => setFormData({ ...formData, role: e.target.value as 'admin' | 'cashier' })}
                className="w-full h-9 px-3 bg-[var(--card)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] outline-none focus:border-[var(--primary)]"
              >
                <option value="admin">Admin</option>
                <option value="cashier">Cashier</option>
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-subtle mb-1.5">PIN {editingId !== null && '(leave blank to keep)'}</label>
              <PasswordField
                toggleLabel="passcode"
                maxLength={6}
                value={formData.pin}
                onChange={e => setFormData({ ...formData, pin: e.target.value })}
                className="w-full h-9 px-3 bg-[var(--card)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] outline-none focus:border-[var(--primary)]"
                placeholder="****"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-subtle mb-1.5">Confirm PIN</label>
              <PasswordField
                toggleLabel="passcode"
                maxLength={6}
                value={confirmPin}
                onChange={e => setConfirmPin(e.target.value)}
                className="w-full h-9 px-3 bg-[var(--card)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] outline-none focus:border-[var(--primary)]"
                placeholder="Re-enter PIN"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-subtle mb-1.5">Status</label>
              <select
                value={formData.status}
                onChange={e => setFormData({ ...formData, status: e.target.value as 'active' | 'inactive' })}
                className="w-full h-9 px-3 bg-[var(--card)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] outline-none focus:border-[var(--primary)]"
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>
          </div>
          {formError && (
            <div className="text-[12px] text-[var(--danger)] font-medium mb-4">{formError}</div>
          )}
          <div className="flex justify-end gap-2">
            <button
              onClick={resetForm}
              className="h-9 px-4 bg-[var(--input-bg)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all"
            >
              Cancel
            </button>
            <button
              onClick={editingId !== null ? handleUpdate : handleAdd}
              disabled={!formData.name || !formData.email}
              className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] disabled:opacity-50 text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
            >
              {editingId !== null ? 'Save Changes' : 'Add User'}
            </button>
          </div>
        </div>
      )}

      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden">
        <table className="w-full">
          <thead>
            <tr className="border-b border-[var(--border)]">
              <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">User</th>
              <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">Role</th>
              <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">Phone</th>
              <th className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle">Status</th>
              <th className="px-4 py-3 text-right text-[10px] font-bold uppercase tracking-widest text-subtle">Actions</th>
            </tr>
          </thead>
          <tbody>
            {staff.map(s => (
              <tr key={s.id} className="border-b border-[var(--border)] last:border-0 hover:bg-[var(--input-bg)]">
                <td className="px-4 py-3">
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[var(--primary)] to-[var(--accent)] flex items-center justify-center text-[11px] font-bold text-white">
                      {s.name.split(' ').map(n => n[0]).join('').toUpperCase()}
                    </div>
                    <div>
                      <div className="text-[13px] font-semibold text-[var(--text)]">{s.name}</div>
                      <div className="text-[11px] text-subtle">{s.email}</div>
                    </div>
                  </div>
                </td>
                <td className="px-4 py-3">
                  <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${roleColors[s.role]}`}>
                    {roleLabels[s.role]}
                  </span>
                </td>
                <td className="px-4 py-3 text-[12px] text-muted">{s.phone}</td>
                <td className="px-4 py-3">
                  <button
                    onClick={() => toggleStatus(s.id)}
                    className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold cursor-pointer transition-colors ${
                      s.status === 'active' 
                        ? 'bg-[var(--success-soft)] text-[var(--success)] hover:bg-[var(--success)]/25' 
                        : 'bg-[var(--input-bg)] text-muted hover:bg-[var(--input-bg)]'
                    }`}
                  >
                    {s.status === 'active' ? 'Active' : 'Inactive'}
                  </button>
                </td>
                <td className="px-4 py-3">
                  <div className="flex items-center justify-end gap-1">
                    <button
                      onClick={() => handleEdit(s.id)}
                      className="w-7 h-7 rounded-md flex items-center justify-center text-muted hover:text-[var(--warning)] hover:bg-[var(--warning-soft)] transition-all"
                    >
                      <IconEdit size={14} />
                    </button>
                    <button
                      onClick={() => handleDelete(s.id)}
                      className="w-7 h-7 rounded-md flex items-center justify-center text-muted hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-all"
                    >
                      <IconTrash size={14} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
