'use client';
import { useState, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { Modal } from '@/components/ui/Modal';
import toast from 'react-hot-toast';
import { ProductForm, ProductFormData, emptyFormData, cleanSizeStocks, deriveSizeLabel, sizeSelectionError } from './ProductForm';
import { useCategories } from '@/lib/hooks';
import { generateUniqueBarcode, barcodeFormatError } from '@/lib/utils/barcode';
import { productsApi, effectiveSizeRequirement } from '@/lib/api/products';

interface AddProductFormData {
  name: string;
  productCode: string;
  description: string;
  size: string;
  sex?: '' | 'female' | 'male';
  sizeStocks?: { size: string; quantity: number }[];
  colour: string;
  barcode: string;
  sellingPrice: number;
  cost?: number;
  overheadCost?: number;
  operatingCost?: number;
  /** Omitted for sized products: opening qty is per size in sizeStocks. */
  stock?: number;
  categoryId?: string | null;
  isActive?: boolean;
  taxable: boolean;
  image?: string;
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

export function AddProductModal({ isOpen, onClose, canViewCost = true, onAdd }: AddProductModalProps) {
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [barcode, setBarcode] = useState<string>('');
  // 'auto' = we generated it (safe to silently regenerate on a clash);
  // 'manual' = typed/scanned manufacturer code (never change it for them).
  const [barcodeSource, setBarcodeSource] = useState<'auto' | 'manual'>('auto');
  const [barcodeError, setBarcodeError] = useState<string | null>(null);
  const [barcodeNotice, setBarcodeNotice] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const { data: categories = [] } = useCategories();
  
  const {
    control,
    handleSubmit,
    reset,
    watch,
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
    const effective = effectiveSizeRequirement(categories, category);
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
    if (!validateForm(formData) || isSubmitting) return;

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

    const payload = (barcodeValue: string): AddProductFormData => ({
      productCode,
      name: formData.name,
      description: formData.description.trim(),
      size: isSized ? deriveSizeLabel(sex, sizeStocks) : '',
      sex,
      sizeStocks,
      colour: formData.colour.trim(),
      barcode: barcodeValue,
      sellingPrice,
      cost: canViewCost ? cost : undefined,
      overheadCost: Number.isNaN(overheadCost) ? undefined : overheadCost,
      operatingCost: Number.isNaN(operatingCost) ? undefined : operatingCost,
      stock: isSized ? undefined : stock,
      categoryId: formData.category || undefined,
      isActive: formData.status !== 'inactive',
      taxable: formData.taxable,
      image: imagePreview || undefined,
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
    setImagePreview(null);
    setBarcode('');
    setBarcodeSource('auto');
    setBarcodeError(null);
    setBarcodeNotice(null);
    setSubmitError(null);
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Add New Product"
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
            disabled={isSubmitting}
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? 'Adding…' : 'Add Product'}
          </button>
        </>
      }
    >
      {submitError && (
        <div className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[var(--danger-soft)] px-3 py-2.5 text-[12px] text-[var(--danger)]">
          {submitError}
        </div>
      )}
      <ProductForm
        key={isOpen ? 'add-open' : 'add-closed'}
        control={control}
        errors={errors}
        setValue={setValue}
        clearErrors={clearErrors}
        imagePreview={imagePreview}
        setImagePreview={setImagePreview}
        showTax
        canViewCost={canViewCost}
        barcode={barcode}
        onBarcodeChange={handleBarcodeChange}
        onRegenerateBarcode={handleRegenerateBarcode}
        barcodeError={barcodeError}
        barcodeNotice={barcodeNotice}
      />
    </Modal>
  );
}
