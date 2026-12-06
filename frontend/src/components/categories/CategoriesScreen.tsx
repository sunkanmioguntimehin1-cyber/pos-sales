'use client';
import { useState } from 'react';
import { IconSearch, IconPlus, IconEdit, IconTrash, IconDownload } from '@/components/ui/Icons';
import { AddCategoryModal } from './AddCategoryModal';
import { EditCategoryModal } from './EditCategoryModal';
import { ViewCategoryPanel } from './ViewCategoryPanel';
import { DeleteCategoryModal } from './DeleteCategoryModal';
import { CategoryDisplay } from './types';
import { SkeletonTable } from '@/components/ui/Skeleton';
import { useCategories, useProducts, useCreateCategory, useUpdateCategory, useDeleteCategory, getProductCategoryId } from '@/lib/hooks';
import {
  categoryTreeRows, childCategories, topLevelCategories, sizeProfileLabel, effectiveSizeRequirement, effectiveStoneRequirement,
  type CreateCategoryData, type UpdateCategoryData,
} from '@/lib/api/products';
import { SectionBar } from '@/components/shared/SectionBar';
import { Pagination } from '@/components/shared/Pagination';
import { downloadCsv, datedCsvName } from '@/lib/utils/csv';
import { useCan } from '@/lib/auth/can';

export function CategoriesScreen() {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const { has } = useCan();
  const canManage = has('products:manage');

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [addParentId, setAddParentId] = useState<string | null>(null);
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

  const directCount = (id: string) => allProducts.filter(p => getProductCategoryId(p) === id).length;
  const categories: CategoryDisplay[] = apiCategories.map(c => {
    const children = childCategories(apiCategories, c.id);
    const productCount = directCount(c.id);
    const effective = effectiveSizeRequirement(apiCategories, c);
    const stones = effectiveStoneRequirement(apiCategories, c);
    return {
      ...c,
      effectiveRequiresSize: effective.requiresSize,
      effectiveSizeProfile: effective.sizeProfile,
      sizeInherited: effective.inherited,
      effectiveHasStones: stones.hasStones,
      stonesInherited: stones.inherited,
      productCount,
      childCount: children.length,
      totalProductCount: productCount + children.reduce((sum, child) => sum + directCount(child.id), 0),
      parentName: c.parentId ? apiCategories.find(p => p.id === c.parentId)?.name : undefined,
    };
  });
  const byId = new Map(categories.map(c => [c.id, c]));
  const parents = topLevelCategories(categories);

  // Search keeps tree context: a matching child keeps its parent row, and a
  // matching parent keeps its children.
  const term = search.trim().toLowerCase();
  const matches = (c: CategoryDisplay) =>
    !term ||
    c.name.toLowerCase().includes(term) ||
    (c.parentName?.toLowerCase().includes(term) ?? false) ||
    (c.description?.toLowerCase().includes(term) ?? false);
  const visibleIds = new Set<string>();
  for (const c of categories) {
    if (!matches(c)) continue;
    visibleIds.add(c.id);
    if (c.parentId) visibleIds.add(c.parentId);
    for (const child of childCategories(categories, c.id)) visibleIds.add(child.id);
  }
  const visibleParents = parents.filter(p => visibleIds.has(p.id));

  // Page by top-level category so a parent never splits from its children.
  const PAGE_SIZE = 10;
  const pageCount = Math.max(1, Math.ceil(visibleParents.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pagedParentIds = new Set(
    visibleParents.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE).map(p => p.id),
  );
  const pagedRows = categoryTreeRows(categories).filter(({ category, depth }) =>
    visibleIds.has(category.id) &&
    (depth === 0 ? pagedParentIds.has(category.id) : pagedParentIds.has(category.parentId ?? '')),
  );

  const handleExportCsv = () => {
    const rows = categoryTreeRows(categories).filter(({ category }) => visibleIds.has(category.id));
    downloadCsv(
      datedCsvName('categories'),
      ['Category', 'Parent', 'Description', 'Needs a size', 'Size type', 'Has stones', 'Products'],
      rows.map(({ category }) => {
        const c = byId.get(category.id);
        return [
          c?.parentName ? `${c.parentName} › ${c.name}` : category.name,
          c?.parentName ?? '',
          category.description ?? '',
          c?.effectiveRequiresSize ? 'yes' : 'no',
          c ? (sizeProfileLabel({ requiresSize: c.effectiveRequiresSize, sizeProfile: c.effectiveSizeProfile }) ?? '') : '',
          c?.effectiveHasStones ? 'yes' : 'no',
          c?.totalProductCount ?? 0,
        ];
      }),
    );
  };

  // mutateAsync so the modals can stay open and show the server's error
  // (e.g. delete blocked by subcategories/products).
  const handleAddCategory = (data: CreateCategoryData) => createCategory.mutateAsync(data);
  const handleUpdateCategory = (id: string, data: UpdateCategoryData) =>
    updateCategory.mutateAsync({ categoryId: id, data });
  const handleDeleteCategory = async () => {
    if (!selectedCategory) return;
    await deleteCategory.mutateAsync(selectedCategory.id);
    setSelectedCategory(null);
    setIsViewPanelOpen(false);
  };

  const openAddModal = (parentId: string | null) => {
    setAddParentId(parentId);
    setIsViewPanelOpen(false);
    setIsAddModalOpen(true);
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

  const stats = [
    { label: 'Top-Level Categories', value: parents.length, cls: 'text-[var(--primary)]' },
    { label: 'Subcategories', value: categories.length - parents.length, cls: 'text-[var(--success)]' },
    { label: 'Need a Size', value: categories.filter(c => c.effectiveRequiresSize).length, cls: 'text-[var(--warning)]' },
    { label: 'Categorised Products', value: categories.reduce((s, c) => s + c.productCount, 0), cls: 'text-muted' },
  ];

  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Categories" />
      <div className="grid grid-cols-4 gap-3">
        {stats.map(stat => (
          <div key={stat.label} className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
            <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">{stat.label}</div>
            <div className={`text-[26px] font-extrabold tabular-nums ${stat.cls}`}>{isLoading ? '...' : stat.value}</div>
          </div>
        ))}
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
            disabled={visibleIds.size === 0}
            title="Download the categories currently shown as CSV"
            className="h-9 flex items-center gap-1.5 px-3.5 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] hover:bg-[var(--input-bg)] rounded-lg text-[13px] font-semibold transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <IconDownload size={12} /> Export CSV
          </button>
          {canManage && (
            <button
              onClick={() => openAddModal(null)}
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
                  {['Category', 'Description', 'Sizes', 'Products', ''].map(h => (
                    <th key={h} className="px-3.5 py-2.5 text-left text-[10px] font-bold uppercase tracking-widest text-subtle border-b border-[var(--border)] bg-[var(--surface-2)] whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pagedRows.map(({ category, depth }) => {
                  const c = byId.get(category.id) ?? { ...category, productCount: 0, childCount: 0, totalProductCount: 0, effectiveRequiresSize: category.requiresSize, effectiveSizeProfile: category.sizeProfile, sizeInherited: false, effectiveHasStones: category.hasStones, stonesInherited: false };
                  const sizeLabel = sizeProfileLabel({ requiresSize: c.effectiveRequiresSize, sizeProfile: c.effectiveSizeProfile });
                  return (
                    <tr key={c.id} className="hover:bg-[var(--input-bg)] transition-colors cursor-pointer" onClick={() => openViewPanel(c)}>
                      <td className="px-3.5 py-3 border-b border-[var(--border)]">
                        <div className={`flex items-center gap-2.5 ${depth === 1 ? 'pl-8' : ''}`}>
                          {depth === 1 && <span className="text-subtle text-[13px] -ml-5 w-3 text-center" aria-hidden>›</span>}
                          <div
                            className={`${depth === 1 ? 'w-8 h-8 text-base' : 'w-10 h-10 text-xl'} rounded-lg bg-[var(--surface-2)] border border-[var(--border)] flex items-center justify-center flex-shrink-0`}
                            style={{ backgroundColor: c.color || '#1E2535' }}
                          >
                            {c.name.charAt(0).toUpperCase()}
                          </div>
                          <div>
                            <div className={`font-semibold text-[var(--text)] ${depth === 1 ? 'text-[12px]' : 'text-[13px]'}`}>{c.name}</div>
                            {depth === 0 && c.childCount > 0 && (
                              <div className="text-[10px] text-subtle mt-px">{c.childCount} subcategor{c.childCount > 1 ? 'ies' : 'y'}</div>
                            )}
                            {depth === 0 && c.childCount === 0 && (
                              <div className="text-[10px] text-[var(--warning)] font-semibold mt-px">
                                No subcategories — add one before products can go here
                              </div>
                            )}
                            {depth === 0 && c.productCount > 0 && (
                              <div className="text-[10px] text-[var(--warning)] font-semibold mt-px">
                                {c.productCount} product{c.productCount > 1 ? 's' : ''} directly in this parent category — edit each product to move it to a subcategory
                              </div>
                            )}
                            {depth === 1 && c.parentName && (
                              <div className="text-[10px] text-subtle mt-px">under {c.parentName}</div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-3.5 py-3 border-b border-[var(--border)]">
                        <span className="text-xs text-muted line-clamp-1 max-w-[300px] block">{c.description || 'No description'}</span>
                      </td>
                      <td className="px-3.5 py-3 border-b border-[var(--border)] whitespace-nowrap">
                        <div className="flex flex-wrap gap-1">
                          {sizeLabel && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--primary)]/10 text-[var(--primary)]">
                              Needs size · {sizeLabel}{c.sizeInherited ? ' (from parent)' : ''}
                            </span>
                          )}
                          {c.effectiveHasStones && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--primary)]/10 text-[var(--primary)]">
                              Has stones{c.stonesInherited ? ' (from parent)' : ''}
                            </span>
                          )}
                          {!sizeLabel && !c.effectiveHasStones && (
                            <span className="text-xs text-subtle">—</span>
                          )}
                        </div>
                      </td>
                      <td className="px-3.5 py-3 border-b border-[var(--border)]">
                        <span
                          className="font-bold tabular-nums text-[var(--text)]"
                          title={c.childCount > 0 ? `${c.productCount} directly in ${c.name}, ${c.totalProductCount} including subcategories` : undefined}
                        >
                          {c.totalProductCount}
                        </span>
                      </td>
                      <td className="px-3.5 py-3 border-b border-[var(--border)]" onClick={e => e.stopPropagation()}>
                        {canManage && (
                          <div className="flex gap-1 items-center">
                            {depth === 0 && (
                              <button
                                onClick={() => openAddModal(c.id)}
                                title={`Add a subcategory under ${c.name}`}
                                className="h-7 flex items-center gap-1 px-2 rounded-md bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] text-[11px] font-semibold transition-all whitespace-nowrap"
                              >
                                <IconPlus size={10} /> Subcategory
                              </button>
                            )}
                            <button onClick={() => openEditModal(c)} title="Edit category" className="w-7 h-7 flex items-center justify-center rounded-md bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] transition-all"><IconEdit size={11} /></button>
                            <button onClick={() => openDeleteConfirm(c)} title="Delete category" className="w-7 h-7 flex items-center justify-center rounded-md bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--danger)] transition-all"><IconTrash size={11} /></button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {pagedRows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3.5 py-8 text-center text-[13px] text-muted border-b border-[var(--border)]">
                      {term ? `No categories match “${search}”.` : 'No categories yet. Add your first top-level category, then subcategories under it.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>

        <Pagination
          pagination={{ page: safePage, limit: PAGE_SIZE, total: visibleParents.length, pages: pageCount }}
          showing={visibleParents.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE).length}
          noun="top-level categories"
          onPageChange={setPage}
        />
      </div>

      <AddCategoryModal
        isOpen={isAddModalOpen}
        onClose={() => { setIsAddModalOpen(false); setAddParentId(null); }}
        onAdd={handleAddCategory}
        categories={categories}
        initialParentId={addParentId}
      />

      <EditCategoryModal
        isOpen={isEditModalOpen}
        onClose={() => {
          setIsEditModalOpen(false);
          setSelectedCategory(null);
        }}
        category={selectedCategory}
        onUpdate={handleUpdateCategory}
        categories={categories}
      />

      <ViewCategoryPanel
        isOpen={isViewPanelOpen}
        onClose={closeViewPanel}
        category={selectedCategory}
        childNames={selectedCategory ? childCategories(categories, selectedCategory.id).map(c => c.name) : []}
        canManage={canManage}
        onEdit={openEditModal}
        onDelete={openDeleteConfirm}
        onAddChild={c => openAddModal(c.id)}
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
