'use client';
import { SidePanel } from '@/components/ui/SidePanel';
import { SectionBar } from '@/components/shared/SectionBar';
import { CategoryDisplay } from './types';
import { sizeProfileLabel } from '@/lib/api/products';

interface ViewCategoryPanelProps {
  isOpen: boolean;
  onClose: () => void;
  category: CategoryDisplay | null;
  /** Subcategory names, when viewing a top-level category. */
  childNames?: string[];
  canManage?: boolean;
  onEdit: (category: CategoryDisplay) => void;
  onDelete: (category: CategoryDisplay) => void;
  onAddChild?: (category: CategoryDisplay) => void;
}

export function ViewCategoryPanel({ isOpen, onClose, category, childNames = [], canManage = true, onEdit, onDelete, onAddChild }: ViewCategoryPanelProps) {
  const sizeLabel = category ? sizeProfileLabel({ requiresSize: category.effectiveRequiresSize, sizeProfile: category.effectiveSizeProfile }) : null;

  return (
    <SidePanel
      isOpen={isOpen}
      onClose={onClose}
      title="Category Details"
      footer={
        canManage ? (
          <>
            <button
              onClick={() => category && onDelete(category)}
              className="h-9 px-4 bg-[var(--danger-soft)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] text-[var(--danger)] hover:bg-[var(--danger)] hover:text-white rounded-lg text-[13px] font-semibold transition-all"
            >
              Delete
            </button>
            {category && !category.parentId && onAddChild && (
              <button
                onClick={() => onAddChild(category)}
                className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all"
              >
                Add Subcategory
              </button>
            )}
            <button
              onClick={() => category && onEdit(category)}
              className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
            >
              Edit Category
            </button>
          </>
        ) : undefined
      }
    >
      {category && (
        <div className="space-y-5">
          <div className="w-full h-40 bg-[var(--surface-2)] border border-[var(--border)] rounded-xl flex items-center justify-center" style={{ backgroundColor: category.color || 'var(--surface-2)' }}>
            <span className="text-7xl">{category.name.charAt(0).toUpperCase()}</span>
          </div>

          <SectionBar title="Category details" />
          <div>
            {category.parentName && (
              <div className="text-[11px] text-subtle font-semibold uppercase tracking-widest">{category.parentName} ›</div>
            )}
            <h3 className="text-[18px] font-bold text-[var(--text)]">{category.name}</h3>
            <div className="flex flex-wrap gap-1.5 mt-2">
              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--input-bg)] text-muted">
                {category.parentId ? 'Subcategory' : 'Top-level category'}
              </span>
              {sizeLabel ? (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--primary)]/10 text-[var(--primary)]">
                  Needs a size · {sizeLabel}{category.sizeInherited ? ` (inherited from ${category.parentName ?? 'parent'})` : ''}
                </span>
              ) : (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--input-bg)] text-muted">
                  No sizes — counted as single units
                </span>
              )}
              {category.effectiveHasStones ? (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--primary)]/10 text-[var(--primary)]">
                  Has stones{category.stonesInherited ? ` (inherited from ${category.parentName ?? 'parent'})` : ''}
                </span>
              ) : (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--input-bg)] text-muted">
                  No stones
                </span>
              )}
            </div>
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
              <div className="text-[24px] font-extrabold text-[var(--primary)]">{category.totalProductCount}</div>
              {category.childCount > 0 && (
                <div className="text-[11px] text-subtle mt-0.5">{category.productCount} directly in {category.name}, rest in subcategories</div>
              )}
            </div>
            {!category.parentId && (
              <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-lg p-4">
                <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1">Subcategories</div>
                <div className="text-[24px] font-extrabold text-[var(--primary)]">{category.childCount}</div>
                {childNames.length > 0 && (
                  <div className="text-[11px] text-subtle mt-0.5">{childNames.join(', ')}</div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </SidePanel>
  );
}
