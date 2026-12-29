'use client';
import { useState } from 'react';
import { IconSearch, IconPlus, IconEdit, IconTrash, IconDownload, IconPrinter } from '@/components/ui/Icons';
import { AddProductModal } from './AddProductModal';
import { PrintBarcodesModal } from './PrintBarcodesModal';
import { EditProductModal } from './EditProductModal';
import { ViewProductPanel } from './ViewProductPanel';
import { DeleteConfirmModal } from './DeleteConfirmModal';
import { SkeletonTable } from '@/components/ui/Skeleton';
import {
  useProductsPaged, useCategories, useCreateProduct, useUpdateProduct, useDeleteProduct, Product,
  useBranches, getProductCategoryName, getProductCategoryId,
} from '@/lib/hooks';
import { RequestTransferModal } from '@/components/transfers/RequestTransferModal';
import { topLevelCategories, childCategories, categoryPathLabel, enabledStones, type ProductStones } from '@/lib/api/products';
import { SectionBar } from '@/components/shared/SectionBar';
import { Pagination } from '@/components/shared/Pagination';
import { downloadCsv, datedCsvName } from '@/lib/utils/csv';
import { formatMoney } from '@/lib/utils/currency';
import { productThumbSrc } from '@/lib/utils/productImage';
import { CreateProductData } from '@/lib/api/products';
import { useCan } from '@/lib/auth/can';

const selectCls = "w-full h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-muted text-[13px] outline-none focus:border-[var(--primary)] transition-all appearance-none cursor-pointer pr-7 bg-[image:url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748B%22 stroke-width=%222%22><path d=%22M6 9l6 6 6-6%22/></svg>')] bg-no-repeat bg-[position:right_10px_center]";

const ALL = 'All';

/**
 * Module scope on purpose: these were declared below the `filteredProducts`
 * filter that calls them, which threw a TDZ ReferenceError at render time.
 */
function totalStockOf(p: Product): number {
  return p.totalStock ?? p.stock ?? 0;
}

/** "Female · Size 7 ×3" chips for a sized product; null when not sized. */
function sizeChips(p: Product) {
  if (!Array.isArray(p.sizeStocks) || p.sizeStocks.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1 mt-1">
      {p.sex && (
        <span className="inline-flex items-center px-1.5 py-px rounded text-[10px] font-bold bg-[var(--primary)]/10 text-[var(--primary)] capitalize">
          {p.sex}
        </span>
      )}
      {p.sizeStocks.map(entry => (
        <span key={entry.size} className="inline-flex items-center px-1.5 py-px rounded text-[10px] font-semibold bg-[var(--surface-2)] border border-[var(--border)] text-muted tabular-nums">
          Size {entry.size} ×{entry.quantity}
        </span>
      ))}
    </div>
  );
}

/** "Main: Diamond · 0.50ct" chips for enabled stones; null when none. */
function stoneChips(p: Product) {
  const stones = enabledStones(p.stones);
  if (stones.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1 mt-1">
      {stones.map(stone => (
        <span key={stone.key} className="inline-flex items-center px-1.5 py-px rounded text-[10px] font-semibold bg-[var(--primary)]/10 text-[var(--primary)]">
          {stone.label.replace(' stone', '')}: {stone.typeLabel}{stone.details ? ` · ${stone.details}` : ''}
        </span>
      ))}
    </div>
  );
}

function statusBadge(s: string, stock?: number) {
  if (s === 'active') return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--success-soft)] text-[var(--success)]">In stock{typeof stock === 'number' ? ` — ${stock} left` : ''}</span>;
  if (s === 'low')    return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--warning-soft)] text-[var(--warning)]">Low — {stock ?? 0} left</span>;
  if (s === 'out')    return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--danger-soft)] text-[var(--danger)]">Out of stock</span>;
  return <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--input-bg)] text-muted">Inactive</span>;
}

interface AddProductFormData {
  name: string;
  productCode: string;
  description: string;
  size: string;
  sex?: '' | 'female' | 'male';
  sizeStocks?: { size: string; quantity: number }[];
  stones: ProductStones;
  colour: string;
  barcode: string;
  sellingPrice: number;
  cost?: number;
  overheadCost?: number;
  operatingCost?: number;
  stock?: number;
  /** Subcategory id chosen in step 1 of Add Product; never a parent. */
  categoryId: string;
  isActive?: boolean;
  taxable: boolean;
  image?: string;
  imageThumb?: string;
}

interface UpdateProductFormData {
  productCode: string;
  name: string;
  description: string;
  size: string;
  sex?: '' | 'female' | 'male';
  sizeStocks?: { size: string; quantity: number }[];
  stones: ProductStones;
  colour: string;
  barcode: string;
  sellingPrice: number;
  cost?: number;
  overheadCost?: number;
  operatingCost?: number;
  stock?: number;
  categoryId: string;
  isActive?: boolean;
  image?: string | null;
  imageThumb?: string | null;
}

export function ProductsScreen({ onOpenCategories }: { onOpenCategories?: () => void } = {}) {
  const [search, setSearch] = useState('');
  // Holds a category *id*: the backend filters with `categoryId = <value>`.
  const [catFilter, setCatFilter] = useState<string>(ALL);
  const [statusFilter, setStatusFilter] = useState('All');

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isPrintBarcodesOpen, setIsPrintBarcodesOpen] = useState(false);
  const [isViewPanelOpen, setIsViewPanelOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isDeleteConfirmOpen, setIsDeleteConfirmOpen] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);

  const { has, user } = useCan();
  const canManage = has('products:manage');
  const canRequest = has('transfers:request');
  // Branch-scoped callers (branch login / cashier) see stock units per
  // branch: their own branch by default, other branches read-only so
  // they can request a transfer. Manager/admin default to company-wide
  // totals and may pick a branch. The server enforces the same scope.
  const isBranchScoped = !has('pos:any-branch');
  const ownBranchId = isBranchScoped ? user?.branchId ?? null : null;
  const { data: branches = [] } = useBranches();
  const [branchView, setBranchView] = useState<string | null>(null);
  const effectiveBranchView = branchView ?? (isBranchScoped ? ownBranchId ?? ALL : ALL);
  const viewingBranch = branches.find((b) => b.id === effectiveBranchView) ?? null;
  const viewingOtherBranch =
    !!viewingBranch && isBranchScoped && viewingBranch.id !== ownBranchId;
  const [requestProduct, setRequestProduct] = useState<Product | null>(null);

  const [page, setPage] = useState(1);
  const { data: paged, isLoading, isFetching } = useProductsPaged({
    category: catFilter !== ALL ? catFilter : undefined,
    search: search || undefined,
    branchId: effectiveBranchView !== ALL ? effectiveBranchView : undefined,
    page,
    limit: 25,
    withImage: true,
  });
  const products = paged?.items ?? [];
  const pagination = paged?.pagination ?? { page, limit: 25, total: products.length, pages: 1 };

  const { data: categories = [] } = useCategories();

  const createProduct = useCreateProduct();
  const updateProduct = useUpdateProduct();
  const deleteProduct = useDeleteProduct();
  // Cost, overhead, operating cost and profit are hidden from roles without
  // the cost permission (e.g. Mid Admin), even though they can still manage
  // products.
  const canViewCost = has('products:cost');

  /** Units on the shelf being viewed: the branch's, or company-wide on All. */
  const unitsOf = (p: Product): number =>
    effectiveBranchView === ALL ? totalStockOf(p) : p.stock ?? 0;
  const statusOf = (p: Product): string => {
    if (!p.isActive) return 'inactive';
    const units = unitsOf(p);
    if (units === 0) return 'out';
    if (units < (p.minQuantity || p.lowStockThreshold || 10)) return 'low';
    return 'active';
  };

  const filteredProducts = products.filter(p =>
    (statusFilter === ALL || statusOf(p) === statusFilter.toLowerCase()) &&
    p.name.toLowerCase().includes(search.toLowerCase())
  );

  const handleAddProduct = async (productData: AddProductFormData) => {
    const data: CreateProductData = {
      name: productData.name,
      sku: productData.productCode,
      barcode: productData.barcode,
      description: productData.description,
      size: productData.size,
      sex: productData.sex,
      sizeStocks: productData.sizeStocks,
      stones: productData.stones,
      colour: productData.colour,
      price: productData.sellingPrice,
      costPrice: productData.cost,
      overheadCost: productData.overheadCost,
      operatingCost: productData.operatingCost,
      stock: productData.stock,
      categoryId: productData.categoryId,
      isActive: productData.isActive ?? true,
      taxable: productData.taxable,
      image: productData.image,
      imageThumb: productData.imageThumb,
    };
    // mutateAsync so the Add modal can react to a duplicate-barcode 409
    // (auto-regenerate / inline error) instead of closing on failure.
    const created = await createProduct.mutateAsync(data);
    // Show the saved product straight away: confirms the stored barcode
    // and puts "Print label" one click from the Add flow.
    setSelectedProduct(created);
    setIsViewPanelOpen(true);
    return created;
  };

  const handleUpdateProduct = async (productId: string, productData: UpdateProductFormData) => {
    return updateProduct.mutateAsync({
      productId,
      data: {
        name: productData.name,
        sku: productData.productCode,
        barcode: productData.barcode,
        description: productData.description,
        size: productData.size,
        sex: productData.sex,
        sizeStocks: productData.sizeStocks,
        stones: productData.stones,
        colour: productData.colour,
        price: productData.sellingPrice,
        costPrice: productData.cost,
        overheadCost: productData.overheadCost,
        operatingCost: productData.operatingCost,
        stock: productData.stock,
        categoryId: productData.categoryId,
        isActive: productData.isActive ?? true,
        image: productData.image,
        imageThumb: productData.imageThumb,
      },
    });
  };

  const handleDeleteProduct = () => {
    if (selectedProduct) {
      deleteProduct.mutate(selectedProduct.id);
      setSelectedProduct(null);
    }
  };

  const openViewPanel = (product: Product) => {
    setSelectedProduct(product);
    setIsViewPanelOpen(true);
  };

  const openEditModal = (product: Product) => {
    setSelectedProduct(product);
    setIsViewPanelOpen(false);
    setIsEditModalOpen(true);
  };

  const openDeleteConfirm = (product: Product) => {
    setSelectedProduct(product);
    setIsDeleteConfirmOpen(true);
  };

  const closeViewPanel = () => {
    setIsViewPanelOpen(false);
    setSelectedProduct(null);
  };

  const handleExportCsv = () => {
    downloadCsv(
      datedCsvName('products'),
      ['Name', 'SKU', 'Barcode', 'Category', 'Sizes', 'Stones', 'Price (NGN)', ...(canViewCost ? ['Cost (NGN)'] : []), effectiveBranchView === ALL ? 'Total Stock' : `Units at ${viewingBranch?.name ?? 'branch'}`, 'Status', 'Taxable'],
      filteredProducts.map(p => [
        p.name,
        p.sku ?? '',
        p.barcode ?? '',
        categoryPathLabel(categories, getProductCategoryId(p)) ?? getProductCategoryName(p) ?? '',
        (p.sizeStocks ?? []).map(e => `${p.sex ? `${p.sex} ` : ''}${e.size} x${e.quantity}`).join('; '),
        enabledStones(p.stones).map(st => `${st.label}: ${st.typeLabel}${st.details ? ` (${st.details})` : ''}`).join('; '),
        p.price.toFixed(2),
        ...(canViewCost ? [(p.costPrice ?? 0).toFixed(2)] : []),
        unitsOf(p),
        statusOf(p),
        p.taxable !== false ? 'yes' : 'no',
      ]),
    );
  };

  const activeCount = products.filter(p => statusOf(p) === 'active').length;
  const lowStockCount = products.filter(p => statusOf(p) === 'low').length;
  const outOfStockCount = products.filter(p => statusOf(p) === 'out').length;

  return (
    <div className="flex flex-col gap-4">
      <SectionBar title="Product catalogue" />
      <div className="grid grid-cols-4 gap-3">
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Total Products</div>
          <div className="text-[26px] font-extrabold text-[var(--primary)]">{isLoading ? '...' : pagination.total}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">In Stock (this page)</div>
          <div className="text-[26px] font-extrabold text-[var(--success)]">{isLoading ? '...' : activeCount}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Low Stock (this page)</div>
          <div className="text-[26px] font-extrabold text-[var(--warning)]">{isLoading ? '...' : lowStockCount}</div>
        </div>
        <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-4">
          <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-1.5">Out of Stock (this page)</div>
          <div className="text-[26px] font-extrabold text-[var(--danger)]">{isLoading ? '...' : outOfStockCount}</div>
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
              placeholder="Search by name or SKU..." 
              value={search} 
              onChange={e => { setSearch(e.target.value); setPage(1); }} 
            />
          </div>
          <select
            className={selectCls}
            value={catFilter}
            onChange={e => { setCatFilter(e.target.value); setPage(1); }}
            aria-label="Filter by category (a top-level category includes its subcategories)"
          >
            <option value={ALL}>All Categories</option>
            {topLevelCategories(categories).map(parent => {
              const children = childCategories(categories, parent.id);
              const parentOption = (
                <option key={parent.id} value={parent.id}>
                  {parent.name}{children.length > 0 ? ' (incl. subcategories)' : ''}
                </option>
              );
              if (children.length === 0) return parentOption;
              return (
                <optgroup key={parent.id} label={parent.name}>
                  {parentOption}
                  {children.map(child => (
                    <option key={child.id} value={child.id}>{parent.name} › {child.name}</option>
                  ))}
                </optgroup>
              );
            })}
          </select>
          <select
            className={selectCls}
            value={effectiveBranchView}
            onChange={e => { setBranchView(e.target.value); setPage(1); }}
            aria-label="Stock units at branch"
            title="Whose stock units to show"
          >
            {!isBranchScoped && <option value={ALL}>All branches (total units)</option>}
            {branches.map(branch => (
              <option key={branch.id} value={branch.id}>
                {branch.id === ownBranchId
                  ? `My branch — ${branch.name}`
                  : `${branch.name}${branch.type === 'head_office' ? ' (HQ)' : ''}${isBranchScoped ? ' (other branch)' : ''}`}
              </option>
            ))}
          </select>
          <select className={selectCls} value={statusFilter} onChange={e => { setStatusFilter(e.target.value); setPage(1); }}>
            <option value="All">All Status</option>
            <option value="active">Active</option>
            <option value="low">Low Stock</option>
            <option value="out">Out of Stock</option>
          </select>
          <div className="flex-1" />
          <button
            onClick={handleExportCsv}
            disabled={filteredProducts.length === 0}
            title="Download the products currently shown (this page, with filters) as CSV"
            className="h-9 flex items-center gap-1.5 px-3.5 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] hover:bg-[var(--input-bg)] rounded-lg text-[13px] font-semibold transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <IconDownload size={12} /> Export CSV
          </button>
          <button
            onClick={() => setIsPrintBarcodesOpen(true)}
            disabled={filteredProducts.length === 0}
            title="Print barcode labels for the products matching the current search and category"
            className="h-9 flex items-center gap-1.5 px-3.5 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] hover:bg-[var(--input-bg)] rounded-lg text-[13px] font-semibold transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <IconPrinter size={12} /> Print barcodes
          </button>
          {canManage && (
            <button
              onClick={() => setIsAddModalOpen(true)}
              className="h-9 flex items-center gap-1.5 px-3.5 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all"
            >
              <IconPlus size={12} /> Add Product
            </button>
          )}
        </div>

        {viewingBranch && (
          <div className="px-4 py-2 text-[12px] text-subtle border-b border-[var(--border)]">
            {viewingOtherBranch ? (
              <>Viewing <strong className="text-muted">{viewingBranch.name}</strong>&apos;s stock units, read-only.
              Use <strong className="text-muted">Request</strong> on a product to ask them to send units to your branch.</>
            ) : (
              <>Stock units at <strong className="text-muted">{viewingBranch.name}</strong>
              {viewingBranch.id === ownBranchId ? ' (your branch)' : ''}, per size where relevant.</>
            )}
          </div>
        )}
        <div className="overflow-x-auto">
          {isLoading ? (
            <div className="p-4">
              <SkeletonTable rows={5} cols={9} />
            </div>
          ) : (
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  {['Product', 'Category', 'Price', effectiveBranchView === ALL ? 'Total Stock' : `Units at ${viewingBranch?.name ?? 'branch'}`, 'Status', ''].map(h => (
                    <th key={h} className="px-3.5 py-2.5 text-left text-[10px] font-bold uppercase tracking-widest text-subtle border-b border-[var(--border)] bg-[var(--surface-2)] whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredProducts.map(p => (
                  <tr key={p.id} className="hover:bg-[var(--input-bg)] transition-colors cursor-pointer" onClick={() => openViewPanel(p)}>
                    <td className="px-3.5 py-3 border-b border-[var(--border)]">
                      <div className="flex items-center gap-2.5">
                        <div className="w-9 h-9 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] flex items-center justify-center text-lg flex-shrink-0 overflow-hidden">
                          {productThumbSrc(p) ? <img src={productThumbSrc(p)} alt="" className="w-full h-full object-cover" /> : '📦'}
                        </div>
                        <div>
                          <div className="font-semibold text-[var(--text)] text-[13px]">{p.name}</div>
                          <div className="text-[10px] text-subtle mt-px">{p.sku || 'No SKU'}</div>
                          {sizeChips(p)}
                          {stoneChips(p)}
                        </div>
                      </div>
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)]">
                      <span className="text-xs text-muted">{categoryPathLabel(categories, getProductCategoryId(p)) || getProductCategoryName(p) || '-'}</span>
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)] font-bold tabular-nums text-[var(--text)]">{formatMoney(p.price)}</td>
                    <td className={`px-3.5 py-3 border-b border-[var(--border)] font-bold tabular-nums ${unitsOf(p) === 0 ? 'text-[var(--danger)]' : unitsOf(p) < (p.minQuantity || p.lowStockThreshold || 10) ? 'text-[var(--warning)]' : 'text-[var(--text)]'}`}>
                      {unitsOf(p)}
                      {effectiveBranchView !== ALL && (
                        <span className="block text-[10px] font-semibold text-subtle">of {totalStockOf(p)} total</span>
                      )}
                    </td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)]">{statusBadge(statusOf(p), unitsOf(p))}</td>
                    <td className="px-3.5 py-3 border-b border-[var(--border)]" onClick={e => e.stopPropagation()}>
                      {viewingOtherBranch && canRequest && (
                        <button
                          onClick={() => setRequestProduct(p)}
                          className="h-7 px-2.5 rounded-md bg-[var(--primary)] text-white text-[11px] font-semibold hover:bg-[var(--primary-hover)] transition-all"
                          title={`Request ${p.name} from ${viewingBranch?.name ?? 'this branch'}`}
                        >
                          Request
                        </button>
                      )}
                      {canManage && (
                        <div className="flex gap-1">
                          <button onClick={() => openEditModal(p)} className="w-7 h-7 flex items-center justify-center rounded-md bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] transition-all"><IconEdit size={11} /></button>
                          <button onClick={() => openDeleteConfirm(p)} className="w-7 h-7 flex items-center justify-center rounded-md bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--danger)] transition-all"><IconTrash size={11} /></button>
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
          pagination={pagination}
          showing={filteredProducts.length}
          noun="products"
          onPageChange={setPage}
          isFetching={isFetching}
        />
      </div>

      <AddProductModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        canViewCost={canViewCost}
        onAdd={handleAddProduct}
        onOpenCategories={onOpenCategories}
      />

      <PrintBarcodesModal
        isOpen={isPrintBarcodesOpen}
        onClose={() => setIsPrintBarcodesOpen(false)}
        search={search}
        categoryId={catFilter}
        filterLabel={catFilter !== ALL ? (categoryPathLabel(categories, catFilter) ?? catFilter) : ''}
      />

      <EditProductModal
        isOpen={isEditModalOpen}
        onClose={() => {
          setIsEditModalOpen(false);
          setSelectedProduct(null);
        }}
        product={selectedProduct}
        canViewCost={canViewCost}
        onUpdate={handleUpdateProduct}
      />

      <ViewProductPanel
        isOpen={isViewPanelOpen}
        onClose={closeViewPanel}
        product={selectedProduct}
        canViewCost={canViewCost}
        canManage={canManage}
        stockScopeLabel={effectiveBranchView !== ALL ? viewingBranch?.name ?? null : null}
        onEdit={openEditModal}
        onDelete={openDeleteConfirm}
      />

      <DeleteConfirmModal
        isOpen={isDeleteConfirmOpen}
        onClose={() => {
          setIsDeleteConfirmOpen(false);
          setSelectedProduct(null);
        }}
        product={selectedProduct}
        onConfirm={handleDeleteProduct}
      />

      {requestProduct && viewingBranch && (
        <RequestTransferModal
          branches={branches}
          ownBranchId={ownBranchId}
          presetFromBranchId={viewingBranch.id}
          presetProduct={requestProduct}
          onClose={() => setRequestProduct(null)}
        />
      )}
    </div>
  );
}
