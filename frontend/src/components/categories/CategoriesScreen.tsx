'use client';
import { useState } from 'react';
import { IconSearch, IconPlus, IconEdit, IconTrash, IconDownload } from '@/components/ui/Icons';
import { AddCategoryModal } from './AddCategoryModal';
import { EditCategoryModal } from './EditCategoryModal';
import { ViewCategoryPanel } from './ViewCategoryPanel';
import { DeleteCategoryModal } from './DeleteCategoryModal';
import { SkeletonTable } from '@/components/ui/Skeleton';
import { useCategories, useProducts, useCreateCategory, useUpdateCategory, useDeleteCategory, getProductCategoryId } from '@/lib/hooks';
import { SectionBar } from '@/components/shared/SectionBar';
import { Pagination } from '@/components/shared/Pagination';
import { downloadCsv, datedCsvName } from '@/lib/utils/csv';
import { useCan } from '@/lib/auth/can';

interface CategoryDisplay {
  id: string;
  name: string;
  description?: string;
  color?: string;
  productCount: number;
}

export function CategoriesScreen() {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const { has } = useCan();
  const canManage = has('products:manage');

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isViewPanelOpen, setIsViewPanelOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<CategoryDisplay | null>(null);

  const { data: apiCategories = [], isLoading } = useCategories();
  // Real per-category product counts (the old screen hard-coded 0). Capped at
  // 1000 products, which covers this shop's catalogue; counts are labelled
  // as catalogue counts, not a server aggregate.
  const { data: allProducts = [] } = useProducts({ limit: 1000 });
  const createCategory = useCreateCategory();
  const updateCategory = useUpdateCategory();
  const deleteCategory = useDeleteCategory();

  const categories: CategoryDisplay[] = apiCategories.map(c => ({
    id: c.id,
    name: c.name,
    description: c.description,
    color: c.color,
    productCount: allProducts.filter(p => getProductCategoryId(p) === c.id).length,
  }));

  const existingNames = categories.map(c => c.name.toLowerCase());

  const filtered = categories.filter(c =>
    c.name.toLowerCase().includes(search.toLowerCase()) ||
    (c.description?.toLowerCase().includes(search.toLowerCase()) ?? false)
  );
  // Categories are not server-paginated, so page the filtered list here.
  const PAGE_SIZE = 10;
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pagedCategories = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const handleExportCsv = () => {
    downloadCsv(
      datedCsvName('categories'),
      ['Category', 'Description', 'Products'],
      filtered.map(c => [c.name, c.description ?? '', c.productCount]),
    );
  };

  const handleAddCategory = (data: { name: string; description?: string; color?: string }) => {
    createCategory.mutate(data);
  };

  const handleUpdateCategory = (id: string, data: { name: string; description?: string; color?: string }) => {
    updateCategory.mutate({ categoryId: id, data });
  };

  const handleDeleteCategory = () => {
    if (selectedCategory) {
      deleteCategory.mutate(selectedCategory.id);
      setSelectedCategory(null);
    }
  };

  const openViewPanel = (category: CategoryDisplay) => {
    setSelectedCategory(category);
    setIsViewPanelOpen(true);
  };

  const openEditModal = (category: CategoryDisplay) => {
    setSelectedCategory(category);
    setIsViewPanelOpen(false);
    setIsEditModalOpen(true);
  };

  const openDeleteConfirm = (category: CategoryDisplay) => {
    setSelectedCategory(category);
    setIsDeleteConfirmOpen(true);
  };

  const closeViewPanel = () => {
    setIsViewPanelOpen(false);
    setSelectedCategory(null);
  };

  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Categories" />
      <div className="grid grid-cols-4 gap-3">
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Total Categories</div>
          <div className="text-[26px] font-extrabold tabular-nums text-[var(--primary)]">{isLoading ? '...' : categories.length}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">With Products</div>
          <div className="text-[26px] font-extrabold tabular-nums text-[var(--success)]">{isLoading ? '...' : categories.filter(c => c.productCount > 0).length}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Empty</div>
          <div className="text-[26px] font-extrabold tabular-nums text-muted">{isLoading ? '...' : categories.filter(c => c.productCount === 0).length}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Categorised Products</div>
          <div className="text-[26px] font-extrabold tabular-nums text-[var(--warning)]">{isLoading ? '...' : categories.reduce((s, c) => s + c.productCount, 0)}</div>
        </div>
      </div>

      <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden">
        <div className="px-4 py-3 flex items-center gap-2.5 border-b border-[var(--border)] flex-wrap">
          <div className="relative max-w-[280px] flex-1">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
              <IconSearch size={14} />
            </span>
            <input 
              className="w-full h-9 pl-8 pr-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-all" 
              placeholder="Search categories..." 
              value={search} 
              onChange={e => { setSearch(e.target.value); setPage(1); }} 
            />
          </div>
          <div className="flex-1" />
          <button
            onClick={handleExportCsv}
            disabled={filtered.length === 0}
            title="Download the categories currently shown as CSV"
            className="h-9 flex items-center gap-1.5 px-3.5 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] hover:bg-[var(--input-bg)] rounded-lg text-[13px] font-semibold transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <IconDownload size={12} /> Export CSV
          </button>
          {canManage && (
            <button
              onClick={() => setIsAddModalOpen(true)}
              className="h-9 flex items-center gap-1.5 px-3.5 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
            >
              <IconPlus size={12} /> Add Category
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          {isLoading ? (
            <div className="p-4">
              <SkeletonTable rows={3} cols={5} />
            </div>
          ) : (
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  {['Category', 'Description', 'Products', ''].map(h => (
                    <th key={h} className="px-3.5 py-2.5 text-left text-[10px] font-bold uppercase tracking-widest text-subtle border-b border-[var(--border)] bg-[var(--surface-2)] whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pagedCategories.map(c => (
                  <tr key={c.id} className="hover:bg-[var(--input-bg)] transition-colors cursor-pointer" onClick={() => openViewPanel(c)}>
                    <td className="px-3.5 py-3 border-b border-[var(--border)]">
                      <div className="flex items-center gap-2.5">
                        <div className="w-10 h-10 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] flex items-center justify-center text-xl flex-shrink-0" style={{ backgroundColor: c.color || '#1E2535' }}>
                          {c.name.charAt(0).toUpperCase()}
                        </div>
                        <div>
                          <div className="font-semibold text-[var(--text)] text-[13px]">{c.name}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)]">
                      <span className="text-xs text-muted line-clamp-1 max-w-[300px] block">{c.description || 'No description'}</span>
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)]">
                      <span className="font-bold tabular-nums text-[var(--text)]">{c.productCount}</span>
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)]" onClick={e => e.stopPropagation()}>
                      {canManage && (
                      <div className="flex gap-1">
                        <button onClick={() => openEditModal(c)} className="w-7 h-7 flex items-center justify-center rounded-md bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] transition-all"><IconEdit size={11} /></button>
                        <button onClick={() => openDeleteConfirm(c)} className="w-7 h-7 flex items-center justify-center rounded-md bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--danger)] transition-all"><IconTrash size={11} /></button>
                      </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <Pagination
          pagination={{ page: safePage, limit: PAGE_SIZE, total: filtered.length, pages: pageCount }}
          showing={pagedCategories.length}
          noun="categories"
          onPageChange={setPage}
        />
      </div>

      <AddCategoryModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        onAdd={handleAddCategory}
        existingNames={existingNames}
      />

      <EditCategoryModal
        isOpen={isEditModalOpen}
        onClose={() => {
          setIsEditModalOpen(false);
          setSelectedCategory(null);
        }}
        category={selectedCategory}
        onUpdate={handleUpdateCategory}
        existingNames={existingNames}
      />

      <ViewCategoryPanel
        isOpen={isViewPanelOpen}
        onClose={closeViewPanel}
        category={selectedCategory}
        onEdit={openEditModal}
        onDelete={openDeleteConfirm}
      />

      <DeleteCategoryModal
        isOpen={isDeleteConfirmOpen}
        onClose={() => {
          setIsDeleteConfirmOpen(false);
          setSelectedCategory(null);
        }}
        category={selectedCategory}
        onConfirm={handleDeleteCategory}
      />
    </div>
  );
}
