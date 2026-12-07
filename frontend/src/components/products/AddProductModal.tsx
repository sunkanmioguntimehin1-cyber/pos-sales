'use client';
import { useState, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { Modal } from '@/components/ui/Modal';
import toast from 'react-hot-toast';
import { ProductForm, ProductFormData, emptyFormData, cleanSizeStocks, deriveSizeLabel, sizeSelectionError, cleanStones, stoneSelectionError } from './ProductForm';
import { useCategories } from '@/lib/hooks';
import { generateUniqueBarcode, barcodeFormatError } from '@/lib/utils/barcode';
import {
  productsApi, effectiveSizeRequirement, effectiveStoneRequirement, topLevelCategories, childCategories,
  emptyProductStones,
  type Category, type ProductStones,
} from '@/lib/api/products';
import { useCan } from '@/lib/auth/can';

interface AddProductFormData {
  name: string;
  productCode: string;
  description: string;
  size: string;
  sex?: '' | 'female' | 'male';
  sizeStocks?: { size: string; quantity: number }[];
  /** Both disabled unless the subcategory has stones enabled. */
  stones: ProductStones;
  colour: string;
  barcode: string;
  sellingPrice: number;
  cost?: number;
  overheadCost?: number;
  operatingCost?: number;
  /** Omitted for sized products: opening qty is per size in sizeStocks. */
  stock?: number;
  /** Always a subcategory id — chosen in step 1, never a parent. */
  categoryId: string;
  isActive?: boolean;
  taxable: boolean;
  /** Optimised photo data URL from the form (resized/compressed in-browser). */
  image?: string;
  /** Thumbnail companion for list/POS payloads. */
  imageThumb?: string;
}

interface AddProductModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Whether the user may enter cost, overhead and operating costs. */
  canViewCost?: boolean;
  /**
   * Creates the product. Must reject on failure (e.g. a 409 duplicate
   * barcode) so the modal can stay open / auto-regenerate instead of
   * closing as if the product had been saved.
   */
  onAdd: (product: AddProductFormData) => Promise<unknown>;
  /**
   * Opens the Categories screen (for a parent with no subcategories yet).
   * Navigation is internal tab state, so the dashboard passes this down;
   * without it the modal just tells the user where to go.
   */
  onOpenCategories?: () => void;
}

/** Extracts HTTP status + server message from an axios-style error. */
function apiError(error: unknown): { status?: number; message?: string } {
  const err = error as { response?: { status?: number; data?: { error?: string; message?: string } } };
  return { status: err?.response?.status, message: err?.response?.data?.error || err?.response?.data?.message };
}

const generateProductCode = (): string => {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `PRD-${timestamp}-${random}`;
};

/** "Ring sizes · Stones" / "No sizes — plain stock" for effective rules. */
function sizeRuleLabel(categories: Category[], category: Category): string {
  const effective = effectiveSizeRequirement(categories, category);
  const stones = effectiveStoneRequirement(categories, category).hasStones ? ' · Stones' : '';
  if (!effective.requiresSize) return `No sizes — plain stock${stones}`;
  return `${effective.sizeProfile === 'ring' ? 'Ring sizes (female/male)' : 'Custom sizes'}${stones}`;
}

export function AddProductModal({ isOpen, onClose, canViewCost = true, onAdd, onOpenCategories }: AddProductModalProps) {
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [imageThumbPreview, setImageThumbPreview] = useState<string | null>(null);
  const [barcode, setBarcode] = useState<string>('');
  // 'auto' = we generated it (safe to silently regenerate on a clash);
  // 'manual' = typed/scanned manufacturer code (never change it for them).
  const [barcodeSource, setBarcodeSource] = useState<'auto' | 'manual'>('auto');
  const [barcodeError, setBarcodeError] = useState<string | null>(null);
  const [barcodeNotice, setBarcodeNotice] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [imageProcessing, setImageProcessing] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Category-first, two steps: 1 = parent category, then a subcategory
  // under it; 2 = the product form, shaped by that subcategory. The
  // form state lives in useForm below, so going back to step 1 and
  // returning preserves everything already typed.
  const [step, setStep] = useState<1 | 2>(1);
  const [selectedParentId, setSelectedParentId] = useState<string>('');
  const [selectedChildId, setSelectedChildId] = useState<string>('');
  /** Visible note when changing subcategory reshaped size/stock data. */
  const [conversionNotice, setConversionNotice] = useState<string | null>(null);
  const { data: categories = [], isLoading: categoriesLoading } = useCategories();
  const { has } = useCan();
  const canManageCategories = has('products:manage');
  
  const {
    control,
    handleSubmit,
    reset,
    watch,
    getValues,
    setValue,
    setError,
    clearErrors,
    formState: { errors },
  } = useForm<ProductFormData>({
    defaultValues: emptyFormData,
  });

  const productCodeType = watch('productCodeType');

  useEffect(() => {
    if (productCodeType === 'auto' && isOpen) {
      setValue('productCode', generateProductCode());
    }
  }, [productCodeType, isOpen, setValue]);

  useEffect(() => {
    if (isOpen) {
      // Fresh scannable EAN-13 barcode each time the Add form opens. The
      // backend falls back to generating one too, for products created via
      // other flows (e.g. Inventory).
      setBarcode(generateUniqueBarcode());
      setBarcodeSource('auto');
      setBarcodeError(null);
      setBarcodeNotice(null);
    }
  }, [isOpen]);

  const handleBarcodeChange = (value: string) => {
    setBarcode(value);
    setBarcodeSource('manual');
    setBarcodeError(null);
    setBarcodeNotice(null);
  };

  const handleRegenerateBarcode = () => {
    setBarcode((current) => generateUniqueBarcode([current.trim()]));
    setBarcodeSource('auto');
    setBarcodeError(null);
    setBarcodeNotice('New barcode generated.');
  };

  const parents = topLevelCategories(categories);
  const selectedParent = parents.find(p => p.id === selectedParentId);
  const selectedChildren = selectedParent ? childCategories(categories, selectedParent.id) : [];
  const selectedChild = selectedChildren.find(c => c.id === selectedChildId);

  const handleSelectParent = (parentId: string) => {
    setSelectedParentId(parentId);
    // Keep the child only if it belongs to the newly picked parent.
    setSelectedChildId(current =>
      childCategories(categories, parentId).some(c => c.id === current) ? current : '');
  };

  /**
   * Step 1 → step 2. When the user came back via "Change category" and
   * picks a subcategory whose size rule differs, the size/stock data
   * already typed is converted explicitly — never silently saved in
   * the wrong shape — and the conversion is announced on step 2.
   */
  const handleConfirmCategory = () => {
    if (!selectedParent || !selectedChild) return;
    const previousId = getValues('category');
    const previous = categories.find(c => c.id === previousId);
    setConversionNotice(null);

    if (previous && previous.id !== selectedChild.id) {
      const prevEffective = effectiveSizeRequirement(categories, previous);
      const nextEffective = effectiveSizeRequirement(categories, selectedChild);
      const rows = cleanSizeStocks(getValues('sizeStocks'));
      const path = `${selectedParent.name} › ${selectedChild.name}`;

      if (prevEffective.requiresSize && !nextEffective.requiresSize) {
        const total = rows.reduce((sum, r) => sum + r.quantity, 0);
        setValue('sex', '');
        setValue('sizeStocks', []);
        setValue('size', '');
        setValue('stock', total > 0 ? String(total) : '');
        setConversionNotice(
          `Category changed to ${path}, which does not use sizes. The size rows and Female/Male were cleared` +
          (total > 0
            ? ` and their total (${total}) was put in the plain opening-stock field — check it before saving.`
            : '. Enter the plain opening stock below.'),
        );
      } else if (!prevEffective.requiresSize && nextEffective.requiresSize) {
        const plainStock = parseInt(getValues('stock') || '', 10);
        setValue('sex', '');
        setValue('sizeStocks', []);
        setValue('size', '');
        setValue('stock', '');
        setConversionNotice(
          `Category changed to ${path}, which needs ${nextEffective.sizeProfile === 'ring' ? 'ring' : 'custom'} sizes. ` +
          (plainStock > 0
            ? `The plain opening stock (${plainStock}) was not carried over — enter the quantity for each size below so they add up as you intend.`
            : 'Enter the quantity for each size below.'),
        );
      } else if (prevEffective.requiresSize && nextEffective.requiresSize &&
        prevEffective.sizeProfile !== nextEffective.sizeProfile) {
        if (nextEffective.sizeProfile === 'custom') {
          setValue('sex', '');
          setValue('sizeStocks', rows);
          setValue('size', rows.map(r => r.size).join(', '));
          setConversionNotice(
            `Category changed to ${path} (custom sizes). Your ring size rows were kept as custom size labels and Female/Male was cleared — rename labels if needed.`,
          );
        } else {
          const kept = rows.filter(r => /^\d+$/.test(r.size) && Number(r.size) >= 5 && Number(r.size) <= 15);
          const dropped = rows.filter(r => !kept.includes(r));
          setValue('sex', '');
          setValue('sizeStocks', kept);
          setValue('size', kept.map(r => r.size).join(', '));
          setConversionNotice(
            `Category changed to ${path} (ring sizes). Choose Female or Male below` +
            (kept.length > 0 ? ` — sizes ${kept.map(r => r.size).join(', ')} were kept (any outside the chosen range will be removed)` : '') +
            (dropped.length > 0
              ? `; ${dropped.map(r => `“${r.size}”`).join(', ')} ${dropped.length === 1 ? 'is' : 'are'} not a ring size and ${dropped.length === 1 ? 'was' : 'were'} removed`
              : '') +
            '.',
          );
        }
      } else {
        setConversionNotice(
          `Category changed to ${path}. ` +
          (nextEffective.requiresSize
            ? 'The size entries you already typed were kept.'
            : 'The plain opening stock you already typed was kept.'),
        );
      }
    }

    // Stones follow the subcategory too: changing to one without
    // stones clears recorded stones, announced on step 2.
    if (previous && previous.id !== selectedChild.id &&
      !effectiveStoneRequirement(categories, selectedChild).hasStones) {
      const currentStones = getValues('stones');
      if (currentStones?.mainStone?.enabled || currentStones?.sideStone?.enabled) {
        setValue('stones', emptyProductStones());
        const stoneText = `${selectedParent.name} › ${selectedChild.name} does not have stones enabled, so the main/side stones were cleared.`;
        setConversionNotice(prev => (prev ? `${prev} ${stoneText}` : stoneText));
      }
    }

    setValue('category', selectedChild.id, { shouldDirty: true });
    clearErrors('category');
    setSubmitError(null);
    setStep(2);
  };

  const handleChangeCategory = () => {
    // Back to step 1 with the current selection pre-picked; the form
    // values stay exactly as typed until a different subcategory is
    // confirmed (which converts size/stock data with a notice).
    const current = categories.find(c => c.id === getValues('category'));
    if (current?.parentId) {
      setSelectedParentId(current.parentId);
      setSelectedChildId(current.id);
    }
    setStep(1);
  };

  const handleOpenCategories = () => {
    handleClose();
    onOpenCategories?.();
  };

  const validateForm = (data: ProductFormData): boolean => {
    let hasErrors = false;
    
    if (data.productCodeType === 'manual' && !data.productCode.trim()) {
      setError('productCode', { type: 'manual', message: 'Product code is required' });
      hasErrors = true;
    }
    if (!data.sellingPrice || parseFloat(data.sellingPrice) < 0) {
      setError('sellingPrice', { type: 'manual', message: 'Valid selling price is required' });
      hasErrors = true;
    }
    if (canViewCost && (!data.cost || parseFloat(data.cost) < 0)) {
      setError('cost', { type: 'manual', message: 'Valid cost is required' });
      hasErrors = true;
    }
    const category = categories.find(c => c.id === data.category);
    if (!category || !category.parentId) {
      // Should be unreachable through the two-step flow; never save a
      // product into a parent category or with no category.
      setError('category', { type: 'manual', message: 'Select a subcategory — parent categories cannot be assigned to products' });
      setSubmitError('Select a subcategory first — parent categories cannot be assigned to products.');
      setStep(1);
      return false;
    }
    const effective = effectiveSizeRequirement(categories, category);
    const stoneError = stoneSelectionError(
      effectiveStoneRequirement(categories, category).hasStones, data);
    if (stoneError) {
      setError('stones', { type: 'manual', message: stoneError });
      hasErrors = true;
    }
    const sizeError = sizeSelectionError(effective, data);
    if (sizeError) {
      setError('sizeStocks', { type: 'manual', message: sizeError });
      hasErrors = true;
    } else if (!effective.requiresSize && (!data.stock || parseInt(data.stock) < 0)) {
      setError('stock', { type: 'manual', message: 'Valid stock is required' });
      hasErrors = true;
    }
    
    return !hasErrors;
  };

  const onSubmit = async (formData: ProductFormData) => {
    if (!validateForm(formData) || isSubmitting || imageProcessing) return;

    const formatError = barcodeFormatError(barcode);
    if (formatError) {
      setBarcodeError(formatError);
      return;
    }
    setBarcodeError(null);

    const sellingPrice = parseFloat(formData.sellingPrice);
    const cost = parseFloat(formData.cost);
    const stock = parseInt(formData.stock);
    const overheadCost = parseFloat(formData.overheadCost);
    const operatingCost = parseFloat(formData.operatingCost);

    // Reuse the code shown in the form rather than generating a second one
    // (computed once so a barcode-clash retry keeps the same SKU).
    const productCode = formData.productCode.trim() || generateProductCode();
    const category = categories.find(c => c.id === formData.category);
    const effective = effectiveSizeRequirement(categories, category);
    const isSized = effective.requiresSize;
    // Sized: per-size opening head-office quantities, no plain stock.
    // Non-sized: explicitly no sizes, so the product saves as single units.
    const sizeStocks = isSized ? cleanSizeStocks(formData.sizeStocks) : [];
    const sex = isSized && effective.sizeProfile === 'ring' ? formData.sex : '';
    const stones = effectiveStoneRequirement(categories, category).hasStones
      ? cleanStones(formData.stones)
      : emptyProductStones();

    const payload = (barcodeValue: string): AddProductFormData => ({
      productCode,
      name: formData.name,
      description: formData.description.trim(),
      size: isSized ? deriveSizeLabel(sex, sizeStocks) : '',
      sex,
      sizeStocks,
      stones,
      colour: formData.colour.trim(),
      barcode: barcodeValue,
      sellingPrice,
      cost: canViewCost ? cost : undefined,
      overheadCost: Number.isNaN(overheadCost) ? undefined : overheadCost,
      operatingCost: Number.isNaN(operatingCost) ? undefined : operatingCost,
      stock: isSized ? undefined : stock,
      categoryId: formData.category,
      isActive: formData.status !== 'inactive',
      taxable: formData.taxable,
      image: imagePreview || undefined,
      imageThumb: imageThumbPreview || undefined,
    });

    setSubmitError(null);
    setIsSubmitting(true);
    try {
      let barcodeValue = barcode.trim();

      // Courtesy clash check against the catalogue before submitting. A
      // manual (manufacturer) barcode that is taken is an error the user
      // must resolve; an auto-generated one is simply regenerated, with
      // the user told, so they never see a duplicate-barcode failure for a
      // code they did not choose. The backend 409 below covers races this
      // check cannot see.
      try {
        const clash = await productsApi.findByBarcode(barcodeValue);
        if (clash) {
          if (barcodeSource === 'manual') {
            setBarcodeError(`Barcode "${barcodeValue}" already belongs to "${clash.name}"`);
            return;
          }
          barcodeValue = generateUniqueBarcode([barcodeValue]);
          setBarcode(barcodeValue);
          setBarcodeNotice('That barcode was already in use, so a new one was generated.');
          toast.success('Barcode was already in use — a new one was generated');
        }
      } catch {
        // Lookup failed (e.g. offline): fall through and let the create
        // itself surface any real error; uniqueness is enforced server-side.
      }

      try {
        await onAdd(payload(barcodeValue));
      } catch (error) {
        const { status, message } = apiError(error);
        const isBarcodeClash = status === 409 && /barcode/i.test(message ?? '');
        if (isBarcodeClash && barcodeSource === 'auto') {
          // Lost a race with a concurrent create: regenerate once and retry.
          barcodeValue = generateUniqueBarcode([barcodeValue]);
          setBarcode(barcodeValue);
          setBarcodeNotice('That barcode was already in use, so a new one was generated.');
          toast.success('Barcode was already in use — a new one was generated');
          await onAdd(payload(barcodeValue));
        } else if (isBarcodeClash) {
          setBarcodeError(message ?? 'That barcode is already in use');
          return;
        } else {
          // Keep the form open with the user's input and the server's reason.
          setSubmitError(message ?? 'Could not add this product. Please try again.');
          return;
        }
      }

      handleClose();
    } catch (error) {
      const { status, message } = apiError(error);
      if (status === 409 && /barcode/i.test(message ?? '')) {
        setBarcodeError(message ?? 'That barcode is already in use');
      } else {
        setSubmitError(message ?? 'Could not add this product. Please try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClose = () => {
    reset(emptyFormData);
    setStep(1);
    setSelectedParentId('');
    setSelectedChildId('');
    setConversionNotice(null);
    setImagePreview(null);
    setImageThumbPreview(null);
    setBarcode('');
    setBarcodeSource('auto');
    setBarcodeError(null);
    setBarcodeNotice(null);
    setSubmitError(null);
    onClose();
  };

  const stepIndicator = (
    <div className="mb-4 flex items-center gap-2" aria-label={`Step ${step} of 2`}>
      {([
        { n: 1, label: 'Choose category' },
        { n: 2, label: 'Product details' },
      ] as const).map(({ n, label }) => (
        <div key={n} className="flex items-center gap-2">
          <span
            className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[11px] font-bold ${
              step === n
                ? 'bg-[var(--primary)] text-white'
                : 'bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted'
            }`}
            aria-current={step === n ? 'step' : undefined}
          >
            {n}
          </span>
          <span className={`text-[12px] font-semibold ${step === n ? 'text-[var(--text)]' : 'text-muted'}`}>
            {label}
          </span>
          {n === 1 && <span className="text-subtle mx-1" aria-hidden>—</span>}
        </div>
      ))}
      <span className="ml-auto text-[11px] text-subtle">Step {step} of 2</span>
    </div>
  );

  const goToCategoriesButton = (label: string) =>
    canManageCategories && onOpenCategories ? (
      <button
        type="button"
        onClick={handleOpenCategories}
        className="h-8 px-3 shrink-0 bg-[var(--surface-2)] border border-[var(--border-strong)] text-[var(--text)] rounded-lg text-[12px] font-semibold transition-all hover:border-[var(--primary)]"
      >
        {label}
      </button>
    ) : (
      <span className="text-[11px] text-subtle">
        {canManageCategories
          ? 'Open Categories from the sidebar to add one.'
          : 'Ask someone with category permission to add one in Categories.'}
      </span>
    );

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Add New Product"
      width="lg"
      footer={
        step === 1 ? (
          <>
            <button
              onClick={handleClose}
              className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all"
            >
              Cancel
            </button>
            <button
              onClick={handleConfirmCategory}
              disabled={!selectedChild}
              className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Continue to product details
            </button>
          </>
        ) : (
          <>
            <button
              onClick={handleChangeCategory}
              disabled={isSubmitting}
              className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all disabled:opacity-50"
            >
              ← Change category
            </button>
            <button
              onClick={handleClose}
              className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all"
            >
              Cancel
            </button>
            <button
              onClick={handleSubmit(onSubmit)}
              disabled={isSubmitting || imageProcessing}
              className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSubmitting ? 'Adding…' : imageProcessing ? 'Optimising photo…' : 'Add Product'}
            </button>
          </>
        )
      }
    >
      {stepIndicator}
      {submitError && (
        <div className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2.5 text-[12px] text-[var(--danger)]">
          {submitError}
        </div>
      )}

      {step === 1 ? (
        <div>
          <p className="text-[13px] text-muted mb-4">
            First choose a <span className="font-semibold text-[var(--text)]">parent category</span>, then a{' '}
            <span className="font-semibold text-[var(--text)]">subcategory</span> under it. Products are added
            under a subcategory — a parent category only groups subcategories and cannot be selected for a
            product. The product form then matches the subcategory (sizes and stones, or plain stock).
          </p>

          {categoriesLoading ? (
            <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-6 text-center text-[13px] text-muted">
              Loading categories…
            </div>
          ) : parents.length === 0 ? (
            <div className="rounded-lg border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] bg-[var(--warning-soft)] px-3 py-3 text-[12px] text-[var(--text)] flex items-center justify-between gap-3">
              <span>
                <span className="font-semibold">No categories yet.</span> Create a parent category and a
                subcategory under it first, then add the product.
              </span>
              {goToCategoriesButton('Go to Categories')}
            </div>
          ) : (
            <>
              <div className="text-[12px] font-semibold text-[var(--text)] mb-2">1. Parent category</div>
              <div className="grid grid-cols-2 gap-2 mb-4" role="radiogroup" aria-label="Parent category">
                {parents.map(parent => {
                  const children = childCategories(categories, parent.id);
                  const hasChildren = children.length > 0;
                  const selected = selectedParentId === parent.id;
                  return (
                    <div
                      key={parent.id}
                      className={`rounded-lg border px-3 py-2.5 ${
                        selected
                          ? 'border-[var(--primary)] bg-[var(--primary)]/5'
                          : 'border-[var(--border-strong)] bg-[var(--surface-2)]'
                      } ${hasChildren ? '' : 'opacity-70'}`}
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={!hasChildren}
                        onClick={() => handleSelectParent(parent.id)}
                        className="w-full text-left disabled:cursor-not-allowed"
                      >
                        <span className="block text-[13px] font-semibold text-[var(--text)]">{parent.name}</span>
                        <span className="block text-[11px] text-subtle mt-0.5">
                          {hasChildren
                            ? `${children.length} subcategor${children.length === 1 ? 'y' : 'ies'}`
                            : 'No subcategories yet'}
                          {parent.requiresSize
                            ? ` · needs ${parent.sizeProfile === 'ring' ? 'ring' : 'custom'} sizes`
                            : ''}
                          {parent.hasStones ? ' · has stones' : ''}
                        </span>
                      </button>
                      {!hasChildren && (
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <span className="text-[11px] text-[var(--warning)] font-semibold">
                            Add a subcategory first
                          </span>
                          {goToCategoriesButton('Add in Categories')}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="text-[12px] font-semibold text-[var(--text)] mb-2">
                2. Subcategory{selectedParent ? ` under ${selectedParent.name}` : ''}
              </div>
              {!selectedParent ? (
                <div className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-3 text-[12px] text-muted">
                  Pick a parent category above and its subcategories will appear here.
                </div>
              ) : (
                <div className="space-y-2" role="radiogroup" aria-label={`Subcategory under ${selectedParent.name}`}>
                  {selectedChildren.map(child => {
                    const selected = selectedChildId === child.id;
                    return (
                      <button
                        key={child.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setSelectedChildId(child.id)}
                        className={`w-full text-left rounded-lg border px-3 py-2.5 transition-all ${
                          selected
                            ? 'border-[var(--primary)] bg-[var(--primary)]/5'
                            : 'border-[var(--border-strong)] bg-[var(--surface-2)] hover:border-[var(--primary)]'
                        }`}
                      >
                        <span className="flex items-center justify-between gap-3">
                          <span className="text-[13px] font-semibold text-[var(--text)]">
                            {selectedParent.name} › {child.name}
                          </span>
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--primary)]/10 text-[var(--primary)] whitespace-nowrap">
                            {sizeRuleLabel(categories, child)}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <>
          <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2.5">
            <div>
              <div className="text-[13px] font-semibold text-[var(--text)]">
                {selectedParent && selectedChild
                  ? `${selectedParent.name} › ${selectedChild.name}`
                  : 'Subcategory selected'}
              </div>
              <div className="text-[11px] text-subtle">
                {selectedChild ? sizeRuleLabel(categories, selectedChild) : ''}
              </div>
            </div>
            <button
              type="button"
              onClick={handleChangeCategory}
              className="h-8 px-3 shrink-0 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[12px] font-semibold transition-all"
            >
              Change category
            </button>
          </div>
          {conversionNotice && (
            <div className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] bg-[var(--warning-soft)] px-3 py-2.5 text-[12px] text-[var(--text)] flex items-start justify-between gap-3">
              <span>{conversionNotice}</span>
              <button
                type="button"
                onClick={() => setConversionNotice(null)}
                className="shrink-0 text-muted hover:text-[var(--text)] font-semibold"
                aria-label="Dismiss category change notice"
              >
                ✕
              </button>
            </div>
          )}
          <ProductForm
            key={isOpen ? 'add-open' : 'add-closed'}
            control={control}
            errors={errors}
            setValue={setValue}
            clearErrors={clearErrors}
            imagePreview={imagePreview}
            onImageProcessingChange={setImageProcessing}
            setImagePreview={setImagePreview}
            setImageThumbPreview={setImageThumbPreview}
            showTax
            canViewCost={canViewCost}
            categoryMode="fixed"
            barcode={barcode}
            onBarcodeChange={handleBarcodeChange}
            onRegenerateBarcode={handleRegenerateBarcode}
            barcodeError={barcodeError}
            barcodeNotice={barcodeNotice}
          />
        </>
      )}
    </Modal>
  );
}
