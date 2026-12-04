'use client';
import { SidePanel } from '@/components/ui/SidePanel';
import { SectionBar } from '@/components/shared/SectionBar';

interface CategoryDisplay {
  id: string;
  name: string;
  description?: string;
  color?: string;
  productCount: number;
}

interface ViewCategoryPanelProps {
  isOpen: boolean;
  onClose: () => void;
  category: CategoryDisplay | null;
  onEdit: (category: CategoryDisplay) => void;
  onDelete: (category: CategoryDisplay) => void;
}

export function ViewCategoryPanel({ isOpen, onClose, category, onEdit, onDelete }: ViewCategoryPanelProps) {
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
          <div className="w-full h-40 bg-[var(--surface-2)] border border-[var(--border)] rounded-xl flex items-center justify-center" style={{ backgroundColor: category.color || 'var(--surface-2)' }}>
            <span className="text-7xl">{category.name.charAt(0).toUpperCase()}</span>
          </div>

          <SectionBar title="Category details" />
          <h3 className="text-[18px] font-bold text-[var(--text)]">{category.name}</h3>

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
          </div>

        </div>
      )}
    </SidePanel>
  );
}
