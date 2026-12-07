'use client';
import { useState, useEffect, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { Modal } from '@/components/ui/Modal';
import { ProductForm, ProductFormData, parseLegacySize, cleanSizeStocks, deriveSizeLabel, sizeSelectionError, cleanStones, stoneSelectionError } from './ProductForm';
import { useCategories, useProductStock } from '@/lib/hooks';
import { Product, getProductCategoryId, productsApi, effectiveSizeRequirement, effectiveStoneRequirement, topLevelCategories, emptyProductStones, normalizeProductStones, type ProductStones } from '@/lib/api/products';
import { generateUniqueBarcode, barcodeFormatError } from '@/lib/utils/barcode';

interface EditProductFormData {
  productCode: string;
  name: string;
  description: string;
  size: string;
  sex?: '' | 'female' | 'male';
  sizeStocks?: { size: string; quantity: number }[];
  /** Both disabled unless the subcategory has stones enabled (clears stored stones). */
  stones: ProductStones;
  colour: string;
  barcode: string;
  sellingPrice: number;
  cost?: number;
  overheadCost?: number;
  operatingCost?: number;
  /** Omitted for sized products: head-office target qty is per size. */
  stock?: number;
  /** Subcategory id; a legacy parent/no category must be fixed to save. */
  categoryId: string;
  isActive?: boolean;
  /** Omit = keep stored photo; null = remove it; string = optimised replacement. */
  image?: string | null;
  /** Thumbnail companion for a replacement photo; null clears it with the photo. */
  imageThumb?: string | null;
}

interface EditProductModalProps {
  isOpen: boolean;
  onClose: () => void;
  product: Product | null;
  /** Whether the user may view/edit cost, overhead and operating costs. */
  canViewCost?: boolean;
  /**
   * Updates the product. Must reject on failure (e.g. a 409 duplicate
   * barcode) so the modal stays open instead of closing as if saved.
   */
  onUpdate: (productId: string, productData: EditProductFormData) => Promise<unknown>;
}

/** Extracts HTTP status + server message from an axios-style error. */
function apiError(error: unknown): { status?: number; message?: string } {
  const err = error as { response?: { status?: number; data?: { error?: string; message?: string } } };
  return { status: err?.response?.status, message: err?.response?.data?.error || err?.response?.data?.message };
}

const defaultFormData: ProductFormData = {
  productCodeType: 'manual',
  productCode: '',
  name: '',
  category: '',
  description: '',
  size: '',
  sex: '',
  sizeStocks: [],
  stones: emptyProductStones(),
  colour: '',
  sellingPrice: '',
  cost: '',
  overheadCost: '',
  operatingCost: '',
  stock: '',
  status: 'active',
  taxable: true,
  image: null,
};

const generateProductCode = (): string => {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `PRD-${timestamp}-${random}`;
};

export function EditProductModal({ isOpen, onClose, product, canViewCost = true, onUpdate }: EditProductModalProps) {
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [imageThumbPreview, setImageThumbPreview] = useState<string | null>(null);
  // What the preview was seeded with (thumbnail from the list, or the legacy
  // full image). An unchanged preview is not re-sent on save, so the stored
  // full photo is preserved exactly — never downgraded to its thumbnail,
  // and a large pre-compression photo stays editable until replaced.
  const [initialImagePreview, setInitialImagePreview] = useState<string | null>(null);
  const [barcode, setBarcode] = useState<string>('');
  const [barcodeError, setBarcodeError] = useState<string | null>(null);
  const [barcodeNotice, setBarcodeNotice] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [imageProcessing, setImageProcessing] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const { data: categories = [] } = useCategories();
  // Edit quantities are head-office targets, but product.sizeStocks/stock
  // are company-wide totals — seed the real HQ figures from the breakdown.
  const stockQuery = useProductStock(isOpen && product ? product.id : null);
  const stockLevels = stockQuery.data?.stockLevels;
  const hqRows = (stockLevels ?? []).filter(l => l.branchType === 'head_office');
  const headOfficeStock = stockLevels
    ? (hqRows.find(l => !l.size)?.quantity ?? (stockLevels.length === 0 ? (product?.stock ?? 0) : 0))
    : undefined;
  const quantitiesLoading = isOpen && !!product && (stockQuery.isLoading || stockQuery.isFetching);
  const quantitiesError = isOpen && !!product && stockQuery.isError;
  
  const {
    control,
    handleSubmit,
    reset,
    watch,
    setValue,
    setError,
    clearErrors,
    formState: { errors, dirtyFields },
  } = useForm<ProductFormData>({
    defaultValues: defaultFormData,
  });

  const productCodeType = watch('productCodeType');
  const dirtyRef = useRef(dirtyFields);
  dirtyRef.current = dirtyFields;

  useEffect(() => {
    if (!isOpen || !product || !stockLevels) return;
    if (stockLevels.length === 0) return; // no rows: totals already sit at HQ
    // Never overwrite quantities the user has already typed.
    if (dirtyRef.current.sizeStocks || dirtyRef.current.stock) return;
    const hq = stockLevels.filter(l => l.branchType === 'head_office');
    const knownSizes = cleanSizeStocks(product.sizeStocks).map(r => r.size);
    for (const row of hq) {
      if (row.size && !knownSizes.includes(row.size)) knownSizes.push(row.size);
    }
    if (knownSizes.length > 0) {
      setValue('sizeStocks', knownSizes.map(size => ({
        size,
        quantity: hq.find(l => l.size === size)?.quantity ?? 0,
      })));
      const total = knownSizes.reduce(
        (sum, size) => sum + (hq.find(l => l.size === size)?.quantity ?? 0), 0);
      setValue('stock', String(total));
    } else {
      setValue('stock', String(hq.find(l => !l.size)?.quantity ?? 0));
    }
    // Reseed only when a different product's breakdown lands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, product?.id, stockQuery.data]);

  useEffect(() => {
    if (productCodeType === 'auto') {
      setValue('productCode', generateProductCode());
    }
  }, [productCodeType, setValue]);

  useEffect(() => {
    if (product) {
      // Sized = size rows present (custom sizes have no sex). Legacy
      // products may only carry a "Female 7, 8" size string; parse that
      // into rows so their sizes are not silently dropped on edit.
      const storedRows = cleanSizeStocks(product.sizeStocks);
      const legacy = storedRows.length === 0 ? parseLegacySize(product.size || '') : null;
      const sizeStocks = storedRows.length > 0 ? storedRows : (legacy?.sizeStocks ?? []);
      const sex = storedRows.length > 0
        ? (product.sex === 'female' || product.sex === 'male' ? product.sex : '')
        : (legacy?.sex ?? '');

      reset({
        productCodeType: 'manual',
        productCode: product.sku || '',
        name: product.name,
        category: getProductCategoryId(product) || '',
        description: product.description || '',
        size: product.size || '',
        sex,
        sizeStocks,
        stones: normalizeProductStones(product.stones),
        colour: product.colour || '',
        sellingPrice: product.price.toString(),
        cost: (product.costPrice || 0).toString(),
        overheadCost: (product.overheadCost || 0).toString(),
        operatingCost: (product.operatingCost || 0).toString(),
        stock: product.stock.toString(),
        // Reflect the stored flag; hardcoding 'active' re-enabled archived
        // products the moment anyone edited an unrelated field.
        status: product.isActive === false ? 'inactive' : 'active',
        taxable: product.taxable ?? true,
        image: null,
      });
      const seededImage = product.image || product.imageThumb || null;
      setImagePreview(seededImage);
      setInitialImagePreview(seededImage);
      setImageThumbPreview(null);
      // Show the stored barcode; legacy products without one get a fresh
      // generated EAN-13 (saved only if the user saves the edit).
      setBarcode(product.barcode || generateUniqueBarcode());
      setBarcodeError(null);
      setSubmitError(null);
      setBarcodeNotice(product.barcode ? null : 'No barcode was stored for this product — one has been generated.');
    }
  }, [product, reset]);

  const handleBarcodeChange = (value: string) => {
    setBarcode(value);
    setBarcodeError(null);
    setBarcodeNotice(null);
  };

  const handleRegenerateBarcode = () => {
    setBarcode((current) => generateUniqueBarcode([current.trim()]));
    setBarcodeError(null);
    setBarcodeNotice('New barcode generated — it replaces the stored one when you save.');
  };

  const wasSized = !!product &&
    ((product.sizeStocks?.length ?? 0) > 0 || parseLegacySize(product.size || '').sizeStocks.length > 0);

  // Legacy placement: products used to be assignable to a parent
  // category (or none). Reading/selling them still works, but saving
  // an edit now requires choosing a subcategory — the server rejects
  // the save otherwise, deliberately not grandfathering the old shape.
  const storedCategoryId = product ? (getProductCategoryId(product) || '') : '';
  const storedCategory = categories.find(c => c.id === storedCategoryId);
  const storedIsParent = !!storedCategory &&
    topLevelCategories(categories).some(c => c.id === storedCategory.id);
  const chosenCategoryId = watch('category') || '';
  const chosenCategory = categories.find(c => c.id === chosenCategoryId);
  const chosenIsChild = !!chosenCategory && !!chosenCategory.parentId &&
    categories.some(c => c.id === chosenCategory.parentId);

  /** Effective size rule for a category id, incl. legacy sized products. */
  const sizeRequirementFor = (categoryId: string) => {
    const category = categories.find(c => c.id === categoryId);
    const effective = effectiveSizeRequirement(categories, category);
    if (effective.requiresSize) return effective;
    if (wasSized && categoryId === (getProductCategoryId(product as Product) || '')) {
      return {
        requiresSize: true,
        sizeProfile: (product?.sex ? 'ring' : 'custom') as 'ring' | 'custom',
        inherited: false,
      };
    }
    return effective;
  };

  const validateForm = (data: ProductFormData): boolean => {
    let hasErrors = false;
    
    if (data.productCodeType === 'manual' && !data.productCode.trim()) {
      setError('productCode', { type: 'manual', message: 'SKU is required' });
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
    const chosen = categories.find(c => c.id === data.category);
    if (!chosen || !chosen.parentId || !categories.some(c => c.id === chosen.parentId)) {
      setError('category', {
        type: 'manual',
        message: 'Select a subcategory — parent categories cannot be assigned to products',
      });
      hasErrors = true;
    }
    const stoneError = stoneSelectionError(
      effectiveStoneRequirement(categories, chosen).hasStones, data);
    if (stoneError) {
      setError('stones', { type: 'manual', message: stoneError });
      hasErrors = true;
    }
    const requirement = sizeRequirementFor(data.category);
    const sizeError = sizeSelectionError(requirement, data);
    if (sizeError) {
      setError('sizeStocks', { type: 'manual', message: sizeError });
      hasErrors = true;
    } else if (
      requirement.requiresSize && !wasSized && headOfficeStock !== undefined &&
      cleanSizeStocks(data.sizeStocks).reduce((sum, r) => sum + r.quantity, 0) !== headOfficeStock
    ) {
      setError('sizeStocks', {
        type: 'manual',
        message: `Size quantities must add up to the current head-office quantity (${headOfficeStock}) to convert this product to per-size stock.`,
      });
      hasErrors = true;
    } else if (!requirement.requiresSize && (!data.stock || parseInt(data.stock) < 0)) {
      setError('stock', { type: 'manual', message: 'Valid stock is required' });
      hasErrors = true;
    }
    
    return !hasErrors;
  };

  const onSubmit = async (formData: ProductFormData) => {
    if (!validateForm(formData) || !product || isSubmitting || imageProcessing) return;

    const barcodeValue = barcode.trim();
    const formatError = barcodeFormatError(barcodeValue);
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

    setSubmitError(null);
    setIsSubmitting(true);
    try {
      // Courtesy clash check (excluding this product) so a duplicate is
      // reported inline; the backend 409 remains the real enforcement.
      if (barcodeValue !== (product.barcode || '')) {
        try {
          const clash = await productsApi.findByBarcode(barcodeValue);
          if (clash && clash.id !== product.id) {
            setBarcodeError(`Barcode "${barcodeValue}" already belongs to "${clash.name}"`);
            return;
          }
        } catch {
          // Lookup failed: let the update itself surface any real error.
        }
      }

      const requirement = sizeRequirementFor(formData.category);
      const isSized = requirement.requiresSize;
      // Sized: sizeStocks are the head-office target qty per size (server
      // logs the delta), so no plain stock is sent. Non-sized (incl. moving
      // a sized product here): explicitly clear sizes — the server rejects
      // removing sizes from a sized product and we surface that below.
      const sizeStocks = isSized ? cleanSizeStocks(formData.sizeStocks) : [];
      const sex = isSized && requirement.sizeProfile === 'ring' ? formData.sex : '';
      // Non-stone category: explicitly clear, mirroring sizeStocks: [].
      const stones = effectiveStoneRequirement(
        categories, categories.find(c => c.id === formData.category)).hasStones
        ? cleanStones(formData.stones)
        : emptyProductStones();

      await onUpdate(product.id, {
        // Reuse the code shown in the form rather than generating a second one.
        productCode: formData.productCode.trim() || generateProductCode(),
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
        overheadCost: canViewCost && !Number.isNaN(overheadCost) ? overheadCost : undefined,
        operatingCost: canViewCost && !Number.isNaN(operatingCost) ? operatingCost : undefined,
        stock: isSized ? undefined : stock,
        categoryId: formData.category,
        isActive: formData.status !== 'inactive',
        // Unchanged photo: send nothing (server keeps the stored full
        // image + thumbnail). Removed: null clears both. Replaced: the
        // form's optimised image + thumbnail.
        image: imagePreview === initialImagePreview ? undefined : imagePreview,
        imageThumb: imagePreview === initialImagePreview
          ? undefined
          : imagePreview
            ? imageThumbPreview || undefined
            : null,
      });

      handleClose();
    } catch (error) {
      const { status, message } = apiError(error);
      if (status === 409 && /barcode/i.test(message ?? '')) {
        setBarcodeError(message ?? 'That barcode is already in use');
      } else {
        // e.g. category change that would remove sizes: keep the form open
        // with the user's input and show the server's reason.
        setSubmitError(message ?? 'Could not save this product. Please try again.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClose = () => {
    reset(defaultFormData);
    setImagePreview(null);
    setImageThumbPreview(null);
    setInitialImagePreview(null);
    setBarcode('');
    setBarcodeError(null);
    setBarcodeNotice(null);
    setSubmitError(null);
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Edit Product"
      width="lg"
      footer={
        <>
          <button 
            onClick={handleClose} 
            className="h-9 px-4 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all"
          >
            Cancel
          </button>
          <button
            onClick={handleSubmit(onSubmit)}
            disabled={isSubmitting || imageProcessing || quantitiesLoading || quantitiesError}
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? 'Saving…' : imageProcessing ? 'Optimising photo…' : quantitiesLoading ? 'Loading quantities…' : 'Save Changes'}
          </button>
        </>
      }
    >
      {product && quantitiesLoading && (
        <div className="mb-4 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2.5 text-[12px] text-muted">
          Loading head-office quantities…
        </div>
      )}
      {product && quantitiesError && (
        <div className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2.5 text-[12px] text-[var(--danger)] flex items-center justify-between gap-3">
          <span>Could not load head-office quantities, so saving is paused to avoid overwriting stock with company-wide totals.</span>
          <button
            type="button"
            onClick={() => stockQuery.refetch()}
            className="h-8 px-3 shrink-0 bg-[var(--surface-2)] border border-[var(--border-strong)] text-[var(--text)] rounded-lg text-[12px] font-semibold transition-all"
          >
            Retry
          </button>
        </div>
      )}
      {product && submitError && (
        <div className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2.5 text-[12px] text-[var(--danger)]">
          {submitError}
        </div>
      )}
      {product && (storedIsParent || !storedCategoryId) && (
        <div className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--warning)_40%,transparent)] bg-[var(--warning-soft)] px-3 py-2.5 text-[12px] text-[var(--text)]">
          <span className="font-semibold">
            {storedIsParent
              ? `This product is in “${storedCategory?.name}”, a parent category.`
              : 'This product has no category.'}
          </span>{' '}
          Products now live in a subcategory (parent › subcategory), so choose a subcategory below
          before saving — the save will be rejected until you do.
          {chosenIsChild && <> You have picked {categories.find(c => c.id === chosenCategory?.parentId)?.name} › {chosenCategory?.name}; saving will move the product there.</>}
        </div>
      )}
      {product && (
        <ProductForm
          key={product.id}
          control={control}
          errors={errors}
          setValue={setValue}
          clearErrors={clearErrors}
          imagePreview={imagePreview}
          onImageProcessingChange={setImageProcessing}
          setImagePreview={setImagePreview}
          setImageThumbPreview={setImageThumbPreview}
          isEdit
          canViewCost={canViewCost}
          barcode={barcode}
          onBarcodeChange={handleBarcodeChange}
          onRegenerateBarcode={handleRegenerateBarcode}
          barcodeError={barcodeError}
          barcodeNotice={barcodeNotice}
          wasSized={wasSized}
          totalStock={product.totalStock ?? product.stock}
          originalCategoryId={getProductCategoryId(product) || ''}
          headOfficeStock={headOfficeStock}
        />
      )}
    </Modal>
  );
}
