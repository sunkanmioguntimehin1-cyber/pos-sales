'use client';
import { SidePanel } from '@/components/ui/SidePanel';

interface CategoryDisplay {
  id: string;
  name: string;
  description?: string;
  color?: string;
  productCount: number;
  isActive: boolean;
  createdAt: string;
}

interface ViewCategoryPanelProps {
  isOpen: boolean;
  onClose: () => void;
  category: CategoryDisplay | null;
  onEdit: (category: CategoryDisplay) => void;
  onDelete: (category: CategoryDisplay) => void;
}

export function ViewCategoryPanel({ isOpen, onClose, category, onEdit, onDelete }: ViewCategoryPanelProps) {
  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  };

  const statusBadge = (isActive: boolean) => {
    if (isActive) return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--success-soft)] text-[var(--success)]">Active</span>;
    return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--input-bg)] text-muted">Inactive</span>;
  };

  const handleClose = () => {
    onClose();
  };

  return (
    <SidePanel
      isOpen={isOpen}
      onClose={handleClose}
      title="Category Details"
      footer={
        <>
          <button 
            onClick={() => category && onDelete(category)} 
            className="h-9 px-4 bg-[var(--danger-soft)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] text-[var(--danger)] hover:bg-[var(--danger)] hover:text-white rounded-lg text-[13px] font-semibold transition-all"
          >
            Delete
          </button>
          <button 
            onClick={() => category && onEdit(category)} 
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
          >
            Edit Category
          </button>
        </>
      }
    >
      {category && (
        <div className="space-y-5">
          <div className="w-full h-40 bg-[var(--surface-2)] border border-[var(--border)] rounded-xl flex items-center justify-center" style={{ backgroundColor: category.color || '#1E2535' }}>
            <span className="text-7xl">{category.name.charAt(0).toUpperCase()}</span>
          </div>

          <div className="flex items-center justify-between">
            <h3 className="text-[18px] font-bold text-[var(--text)]">{category.name}</h3>
            {statusBadge(category.isActive)}
          </div>

          {category.description && (
            <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-4">
              <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-2">Description</div>
              <p className="text-[13px] text-muted leading-relaxed">{category.description}</p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-4">
              <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1">Products</div>
              <div className="text-[24px] font-extrabold text-[var(--primary)]">{category.productCount}</div>
            </div>
            <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-4">
              <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1">Status</div>
              <div className={`text-[16px] font-bold ${category.isActive ? 'text-[var(--success)]' : 'text-muted'}`}>
                {category.isActive ? 'Active' : 'Inactive'}
              </div>
            </div>
          </div>

          <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-4">
            <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1">Created</div>
            <div className="text-[13px] text-muted">{formatDate(category.createdAt)}</div>
          </div>
        </div>
      )}
    </SidePanel>
  );
}
