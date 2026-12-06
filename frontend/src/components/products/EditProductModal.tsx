'use client';
import { useState, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { Modal } from '@/components/ui/Modal';
import { ProductForm, ProductFormData, parseLegacySize } from './ProductForm';
import { Product, getProductCategoryId, productsApi } from '@/lib/api/products';
import { generateUniqueBarcode, barcodeFormatError } from '@/lib/utils/barcode';

interface EditProductFormData {
  productCode: string;
  name: string;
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
  stock: number;
  categoryId?: string;
  isActive?: boolean;
  image?: string;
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
  const err = error as { response?: { status?: number; data?: { error?: string } } };
  return { status: err?.response?.status, message: err?.response?.data?.error };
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
  const [barcode, setBarcode] = useState<string>('');
  const [barcodeError, setBarcodeError] = useState<string | null>(null);
  const [barcodeNotice, setBarcodeNotice] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  
  const {
    control,
    handleSubmit,
    reset,
    watch,
    setValue,
    setError,
    formState: { errors },
  } = useForm<ProductFormData>({
    defaultValues: defaultFormData,
  });

  const productCodeType = watch('productCodeType');

  useEffect(() => {
    if (productCodeType === 'auto') {
      setValue('productCode', generateProductCode());
    }
  }, [productCodeType, setValue]);

  useEffect(() => {
    if (product) {
      const hasSizeStocks = (product.sex === 'female' || product.sex === 'male')
        && Array.isArray(product.sizeStocks)
        && product.sizeStocks.length > 0;
      const sex = hasSizeStocks ? (product.sex as 'female' | 'male') : '';
      const sizeStocks = hasSizeStocks ? (product.sizeStocks || []) : [];

      reset({
        productCodeType: 'manual',
        productCode: product.sku || '',
        name: product.name,
        category: getProductCategoryId(product) || '',
        description: product.description || '',
        size: product.size || '',
        sex,
        sizeStocks,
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
      setImagePreview(product.image || null);
      // Show the stored barcode; legacy products without one get a fresh
      // generated EAN-13 (saved only if the user saves the edit).
      setBarcode(product.barcode || generateUniqueBarcode());
      setBarcodeError(null);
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
    if (!data.stock || parseInt(data.stock) < 0) {
      setError('stock', { type: 'manual', message: 'Valid stock is required' });
      hasErrors = true;
    }
    
    return !hasErrors;
  };

  const onSubmit = async (formData: ProductFormData) => {
    if (!validateForm(formData) || !product || isSubmitting) return;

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

      const sizeStocks = (formData.sex === 'female' || formData.sex === 'male')
        ? (formData.sizeStocks || []).map((entry) => ({ size: String(entry.size), quantity: Math.max(0, Math.floor(Number(entry.quantity) || 0)) }))
        : undefined;
      const computedStock = sizeStocks ? sizeStocks.reduce((sum, entry) => sum + entry.quantity, 0) : stock;

      await onUpdate(product.id, {
        // Reuse the code shown in the form rather than generating a second one.
        productCode: formData.productCode.trim() || generateProductCode(),
        name: formData.name,
        description: formData.description.trim(),
        size: formData.size.trim(),
        sex: (formData.sex === 'female' || formData.sex === 'male') ? formData.sex : '',
        sizeStocks,
        colour: formData.colour.trim(),
        barcode: barcodeValue,
        sellingPrice,
        cost: canViewCost ? cost : undefined,
        overheadCost: canViewCost && !Number.isNaN(overheadCost) ? overheadCost : undefined,
        operatingCost: canViewCost && !Number.isNaN(operatingCost) ? operatingCost : undefined,
        stock: computedStock,
        categoryId: formData.category || undefined,
        isActive: formData.status !== 'inactive',
        image: imagePreview || undefined,
      });

      handleClose();
    } catch (error) {
      const { status, message } = apiError(error);
      if (status === 409 && /barcode/i.test(message ?? '')) {
        setBarcodeError(message ?? 'That barcode is already in use');
      }
      // Other failures are already toasted by the API interceptor; keep
      // the form open with the user's input intact.
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClose = () => {
    reset(defaultFormData);
    setImagePreview(null);
    setBarcode('');
    setBarcodeError(null);
    setBarcodeNotice(null);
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
            disabled={isSubmitting}
            className="h-9 px-4 bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? 'Saving…' : 'Save Changes'}
          </button>
        </>
      }
    >
      {product && (
        <ProductForm
          key={product.id}
          control={control}
          errors={errors}
          setValue={setValue}
          imagePreview={imagePreview}
          setImagePreview={setImagePreview}
          isEdit
          canViewCost={canViewCost}
          barcode={barcode}
          onBarcodeChange={handleBarcodeChange}
          onRegenerateBarcode={handleRegenerateBarcode}
          barcodeError={barcodeError}
          barcodeNotice={barcodeNotice}
        />
      )}
    </Modal>
  );
}
