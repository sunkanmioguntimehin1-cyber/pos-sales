'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import toast from 'react-hot-toast';
import { IconChevronRight } from '@/components/ui/Icons';
import { ProductInfoPanel } from './ProductInfoPanel';
import { AddCustomerModal } from './AddCustomerModal';
import { DiscountRequestModal } from './DiscountRequestModal';
import { StaffSelectionModal } from './StaffSelectionModal';
import { ReceiptModal } from './ReceiptModal';
import { SaleHeader } from './SaleHeader';
import { ProductGrid } from './ProductGrid';
import { CartPanel } from './CartPanel';
import { CheckoutView } from './checkout/CheckoutView';
import { SaleSuccess } from './SaleSuccess';
import { SizePickerModal } from './SizePickerModal';
import {
  Product,
  CartItem,
  Customer,
  PaymentMethod,
  PayView,
  PosStage,
  CompletedSale,
  cartLineKey,
  isSizedProduct,
  sizeLabel,
  sizeStockFor,
  getEnabledBanks,
  getEnabledTerminals,
  normalizePaymentMethods,
} from './types';
import { Staff } from '@/components/staff/types';
import {
  useProducts,
  useCategories,
  useCustomers,
  useCreateCustomer,
  useStaff,
  useCreateOrder,
  useActiveBranch,
  useStore,
  useDiscountRequest,
  useCreateDiscountRequest,
  useCancelDiscountRequest,
  type DiscountRequest,
  getProductCategoryId,
} from '@/lib/hooks';
import { useCan } from '@/lib/auth/can';
import { printReceipt } from '@/lib/utils/printReceipt';
import { computeSaleTotals } from '@/lib/utils/tax';
import { formatMoney } from '@/lib/utils/currency';
import { productThumbSrc } from '@/lib/utils/productImage';
import {
  ALL_CATEGORIES,
  newSplitLine,
  parseAmount,
  round2,
  toKobo,
  validateSplit,
  type SplitLine,
} from './lib/checkout';
import { changeCartLineSize } from './lib/cartSize';

export function POSTerminalScreen({ onGoToAttendance }: { onGoToAttendance?: () => void } = {}) {
  // The terminal sells from one shelf at a time: `stock` comes back scoped to
  // the selected location, so a product that was never sent to a branch shows
  // as out of stock there instead of leaking the head office's count.
  const { activeBranch } = useActiveBranch();
  // The till needs the whole catalogue/customer/staff list for search and
  // barcode scanning, so ask well past the API's default page of 100.
  const { data: products = [], isLoading: isLoadingProducts } = useProducts({
    isActive: true,
    branchId: activeBranch?.id,
    limit: 1000,
    withImage: true,
  });
  const { data: categories = [] } = useCategories();
  const { data: customers = [] } = useCustomers({ limit: 1000 });
  // Only staff who work at the till's location — branch logins excluded by
  // the backend, and nobody based elsewhere (manager/super admin included)
  // is offered. Only staff of this branch can sell here.
  const { data: staffList = [] } = useStaff({
    status: 'active',
    branchId: activeBranch?.id,
    limit: 1000,
  });
  const { data: store, isLoading: isLoadingStore } = useStore();
  const { has } = useCan();
  // Switching tax on (when prices exclude tax) needs manager approval
  // (enforced server-side too). See lib/utils/tax.ts. Discounts do NOT
  // use this permission any more: they need an approved discount
  // request (below), whatever this permission says.
  const canDiscount = has('pos:discount');
  const createOrder = useCreateOrder();
  const createCustomer = useCreateCustomer();
  const createDiscountRequest = useCreateDiscountRequest();
  const cancelDiscountRequest = useCancelDiscountRequest();

  /**
   * Configured payment methods, via the shared helpers: transfer/POS are
   * only usable when the method is switched on AND at least one bank/
   * terminal is configured and enabled — there are no built-in bank or
   * terminal fallbacks at the till, and legacy/partial settings shapes are
   * normalised rather than crashing the screen.
   */
  const payConfig = normalizePaymentMethods(store?.settings?.paymentMethods);
  const enabledBanks = getEnabledBanks(store?.settings?.paymentMethods);
  const enabledTerminals = getEnabledTerminals(store?.settings?.paymentMethods);

  const cashEnabled = payConfig.cash;
  const transferSwitchedOn = payConfig.transfer.enabled;
  const posSwitchedOn = payConfig.pos.enabled;
  const transferEnabled = transferSwitchedOn && enabledBanks.length > 0;
  const posEnabled = posSwitchedOn && enabledTerminals.length > 0;
  const methodUsable: Record<PaymentMethod, boolean> = {
    cash: cashEnabled,
    transfer: transferEnabled,
    pos: posEnabled,
  };
  const availableMethods = [cashEnabled, transferEnabled, posEnabled].filter(Boolean).length;

  /** Why a method can't be used, for the disabled button + warning copy. */
  const methodBlockReason = (method: PaymentMethod): string | null => {
    if (methodUsable[method]) return null;
    if (isLoadingStore) return 'Loading payment settings…';
    if (method === 'cash') return 'Cash is turned off in Settings → Payment Methods.';
    if (method === 'transfer') {
      return transferSwitchedOn
        ? 'No bank account configured — add one in Settings → Payment Methods.'
        : 'Bank transfer is turned off in Settings → Payment Methods.';
    }
    return posSwitchedOn
      ? 'No POS terminal configured — add one in Settings → Payment Methods.'
      : 'POS machine payment is turned off in Settings → Payment Methods.';
  };

  const [stage, setStage] = useState<PosStage>('sell');
  const [cart, setCart] = useState<CartItem[]>([]);
  // Tax toggle starts OFF for every sale. It only does anything when
  // selling prices exclude tax; when they include it, the toggle is
  // disabled and the tax portion is extracted for the receipt instead.
  const [taxEnabled, setTaxEnabled] = useState(false);
  // Discount by approval: the open request for this sale, if one was
  // asked for. Null means no discount — the till can never switch one
  // on by itself. Only an approved (and unexpired) request discounts
  // the sale; see the totals below and handleStaffSelect.
  const [discountRequest, setDiscountRequest] = useState<DiscountRequest | null>(null);
  const [isDiscountModalOpen, setIsDiscountModalOpen] = useState(false);

  // While a discount request waits on an admin, poll its status every
  // 5s so the discount lands on the sale the moment it is approved (or
  // the till shows the rejection reason). Only while the sale is still
  // open — once it completes, the request is spent and polling stops.
  const discountRequestQuery = useDiscountRequest(discountRequest?.id ?? null, {
    pollWhilePending: stage === 'sell' || stage === 'checkout',
  });
  // Sync the polled decision into the till state the moment it lands
  // (render-time adjustment, the same pattern StaffSelectionModal uses
  // for its passcode reset — no effect, no cascading render).
  const [prevPolledRequest, setPrevPolledRequest] = useState(discountRequestQuery.data);
  if (discountRequestQuery.data !== prevPolledRequest) {
    setPrevPolledRequest(discountRequestQuery.data);
    const fresh = discountRequestQuery.data;
    if (
      fresh &&
      fresh.id === discountRequest?.id &&
      (fresh.status !== discountRequest.status ||
        fresh.expired !== discountRequest.expired ||
        fresh.decisionNote !== discountRequest.decisionNote ||
        fresh.decidedByName !== discountRequest.decidedByName)
    ) {
      setDiscountRequest(fresh);
    }
  }

  const [search, setSearch] = useState('');
  const [activeCat, setActiveCat] = useState<string>(ALL_CATEGORIES);
  const searchRef = useRef<HTMLInputElement>(null);
  // Freshest catalogue for the scan listener below (the listener is
  // attached once, so it reads through this ref instead of a stale copy).
  const productsRef = useRef(products);
  useEffect(() => {
    productsRef.current = products;
  }, [products]);
  // Wedge-scanner buffer: a scanner types fast and ends with Enter, so
  // characters arriving within ~50ms of each other accumulate here.
  const scanBufferRef = useRef('');
  const scanLastKeyRef = useRef(0);

  /**
   * What a scan does: SHOW the product, never add it silently. The code
   * goes into the search field and the field takes focus, so the catalogue
   * grid filters to that product exactly as if the cashier had typed it —
   * a sized product then gets its size picked from the shown product, as
   * normal. Unknown digit codes get the same "No product found" toast the
   * search field already showed.
   */
  const showScannedCode = (code: string) => {
    const match = productsRef.current.find(
      (product) => (product.barcode === code || product.sku === code) && product.isActive !== false,
    );
    if (match) {
      setSearch(code);
      window.setTimeout(() => searchRef.current?.focus(), 0);
    } else if (/^\d{4,}$/.test(code)) {
      toast.error(`No product found for barcode "${code}"`);
    }
  };
  const [payView, setPayView] = useState<PayView>('cash');
  const [cashInput, setCashInput] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  // Sized product waiting on a size choice (tap, scan or info-panel add).
  const [sizePickerProduct, setSizePickerProduct] = useState<Product | null>(null);
  // Cart line (product + size key) whose size is being changed, from the
  // cart panel or the checkout summary; null when the picker is closed.
  const [changeSizeLineKey, setChangeSizeLineKey] = useState<string | null>(null);
  const [isProductPanelOpen, setIsProductPanelOpen] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [isAddCustomerOpen, setIsAddCustomerOpen] = useState(false);
  const [isMobileCartOpen, setIsMobileCartOpen] = useState(false);

  // Single transfer/POS selection — ids of configured banks/terminals only.
  const [selectedBankId, setSelectedBankId] = useState<string | null>(null);
  const [selectedTerminalId, setSelectedTerminalId] = useState<string | null>(null);
  const selectedBank = enabledBanks.find((bank) => bank.id === selectedBankId) ?? null;
  const selectedTerminal = enabledTerminals.find((terminal) => terminal.id === selectedTerminalId) ?? null;

  // Split payment lines (editable amounts for every method, incl. transfer/POS).
  const [splitLines, setSplitLines] = useState<SplitLine[]>([]);

  // Staff & Receipt
  const [isStaffModalOpen, setIsStaffModalOpen] = useState(false);
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState(false);
  const [completedSaleData, setCompletedSaleData] = useState<CompletedSale | null>(null);
  // One idempotency key per checkout attempt: reused when the exact same
  // payload is retried (double-tap, lost response), reminted when the sale
  // changes or completes, so a retry can never create a second order.
  const checkoutKeyRef = useRef<{ key: string; fingerprint: string } | null>(null);

  // Out-of-stock products stay visible (greyed, not addable) so the cashier
  // can answer "do you have X?" without wondering where it went.
  // Category pills are parent/child aware: choosing a parent category shows
  // products from all its subcategories (products themselves only ever sit
  // in a subcategory), choosing a subcategory shows just that one.
  const activeCategoryIds = useMemo(() => {
    if (activeCat === ALL_CATEGORIES) return null;
    const ids = new Set<string>([activeCat]);
    categories.forEach((category) => {
      if (category.parentId === activeCat) ids.add(category.id);
    });
    return ids;
  }, [activeCat, categories]);

  // Options ordered as a tree: each parent followed by its subcategories,
  // labelled "Parent › Child" so the cashier can tell them apart. Parent
  // selection includes every subcategory; "All products" clears the filter.
  const categoryOptions = useMemo(() => {
    const parents = categories.filter((category) => !category.parentId);
    const options: { id: string; name: string }[] = [{ id: ALL_CATEGORIES, name: 'All products' }];
    parents.forEach((parent) => {
      options.push({ id: parent.id, name: parent.name });
      categories
        .filter((category) => category.parentId === parent.id)
        .forEach((child) => options.push({ id: child.id, name: `${parent.name} › ${child.name}` }));
    });
    // Orphan subcategories (parent deleted in legacy data) still get an option.
    categories.forEach((category) => {
      if (category.parentId && !parents.some((parent) => parent.id === category.parentId)) {
        options.push({ id: category.id, name: category.name });
      }
    });
    return options;
  }, [categories]);

  const filtered = products.filter((product: Product) =>
    (!activeCategoryIds || activeCategoryIds.has(getProductCategoryId(product) ?? '')) &&
    (product.name.toLowerCase().includes(search.toLowerCase()) ||
      product.sku?.toLowerCase().includes(search.toLowerCase()) ||
      product.barcode?.toLowerCase().includes(search.toLowerCase()) ||
      (product.sex ? product.sex.includes(search.toLowerCase()) : false))
  );

  // Stock limits: never sell more than is on hand, and never sell an
  // out-of-stock product. The backend still validates, this just keeps
  // the till from building a sale that cannot be completed. Sized
  // products are limited per size: the same product in two sizes is two
  // cart lines, each capped at that size's branch stock.
  const addLine = (product: Product, size: string) => {
    const sized = isSizedProduct(product);
    const available = sized ? sizeStockFor(product, size) : product.stock;
    const label = sized ? `${product.name} (${sizeLabel(product.sex, size)})` : product.name;
    const inCartQty =
      cart.find((item) => cartLineKey(item.id, item.selectedSize) === cartLineKey(product.id, size))
        ?.qty ?? 0;
    if (inCartQty >= available) {
      toast.error(available <= 0 ? `${label} is out of stock` : `Only ${available} of ${label} in stock`);
      return;
    }
    setCart((prev) => {
      const existing = prev.find(
        (item) => cartLineKey(item.id, item.selectedSize) === cartLineKey(product.id, size),
      );
      return existing
        ? prev.map((item) =>
            cartLineKey(item.id, item.selectedSize) === cartLineKey(product.id, size)
              ? { ...item, qty: item.qty + 1 }
              : item,
          )
        // Cart rows render `item.image`: carry the thumbnail there (the
        // catalogue payload ships imageThumb, not the full photo).
        : [...prev, { ...product, image: productThumbSrc(product), qty: 1, selectedSize: size, sizeStock: available }];
    });
  };

  /**
   * Entry point for tap, scan and the info panel: unsized products go
   * straight into the sale as before; sized ones open the size picker
   * first, so a size is never guessed.
   */
  const addItem = (product: Product) => {
    if (isSizedProduct(product)) {
      setSizePickerProduct(product);
      return;
    }
    addLine(product, '');
  };

  const pickSize = (product: Product, size: string) => {
    setSizePickerProduct(null);
    addLine(product, size);
  };

  const openChangeSize = (lineKey: string) => {
    const line = cart.find((item) => cartLineKey(item.id, item.selectedSize) === lineKey);
    if (!line?.selectedSize) return;
    setChangeSizeLineKey(lineKey);
  };

  /**
   * Move a cart line to another size of the same product. Only the cart
   * changes: sizes share one price and the quantity is preserved (merging
   * into an existing line of the target size when there is one), so the
   * total — and with it the customer, discount, tax and any cash/split
   * amounts already keyed in at checkout — stays exactly as it was. A
   * target size without enough branch stock blocks with a message instead
   * of capping the quantity, and the picker stays open to choose again.
   */
  const pickChangedSize = (product: Product, size: string) => {
    const source = cart.find(
      (item) => cartLineKey(item.id, item.selectedSize) === changeSizeLineKey,
    );
    if (!source) {
      setChangeSizeLineKey(null);
      return;
    }
    const result = changeCartLineSize(
      cart,
      source.id,
      source.selectedSize,
      size,
      product.sizeStocks,
    );
    if (!result.ok) {
      if (result.reason === 'same-size' || result.reason === 'line-not-found') {
        setChangeSizeLineKey(null);
      } else if (result.reason === 'insufficient-stock') {
        toast.error(
          (result.existingTargetQty ?? 0) > 0
            ? `Only ${result.availableStock} of ${source.name} (Size ${size}) in stock — ` +
                `${result.existingTargetQty} already in this sale, so moving ${source.qty} more ` +
                `would need ${result.requiredQty}. Reduce the quantity first.`
            : `Only ${result.availableStock} of ${source.name} (Size ${size}) in stock, ` +
                `but this line has ${source.qty}. Reduce the quantity first.`,
        );
      } else {
        toast.error(`Size ${size} is no longer available for ${source.name} — pick another size.`);
      }
      return;
    }
    setCart(result.cart);
    setChangeSizeLineKey(null);
    toast.success(
      result.merged
        ? `${source.name} moved to size ${size} — merged with the line already in that size`
        : `${source.name} changed to size ${size}`,
    );
  };

  // Line being resized plus the freshest copy of its product, so the
  // picker shows current per-size branch stock rather than the snapshot
  // from when the line was added. Falls back to the line itself (which
  // carries its own sizeStocks) if the product left the catalogue list.
  const changeSizeLine = changeSizeLineKey
    ? (cart.find((item) => cartLineKey(item.id, item.selectedSize) === changeSizeLineKey) ?? null)
    : null;
  const changeSizeProduct = changeSizeLine
    ? (products.find((product) => product.id === changeSizeLine.id) ?? changeSizeLine)
    : null;

  const updateQty = (lineKey: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (cartLineKey(item.id, item.selectedSize) !== lineKey) return item;
          const next = item.qty + delta;
          if (delta > 0 && next > item.sizeStock) {
            const label = item.selectedSize
              ? `${item.name} (${sizeLabel(item.sex, item.selectedSize)})`
              : item.name;
            toast.error(`Only ${item.sizeStock} of ${label} in stock`);
            return item;
          }
          return { ...item, qty: Math.max(0, next) };
        })
        .filter((item) => item.qty > 0)
    );
  };

  const removeItem = (lineKey: string) =>
    setCart((prev) =>
      prev.filter((item) => cartLineKey(item.id, item.selectedSize) !== lineKey),
    );

  const clearCart = () => {
    // A live discount request dies with the sale: cancel it so the
    // approval never carries over to the next sale. Fire-and-forget —
    // clearing the cart must not wait on the network — and only for
    // requests that are still live (a spent one is already 'used').
    if (
      discountRequest &&
      (discountRequest.status === 'pending' || discountRequest.status === 'approved')
    ) {
      cancelDiscountRequest.mutate(discountRequest.id);
    }
    setDiscountRequest(null);
    setCart([]);
    setCashInput('');
    setSelectedCustomer(null);
    setSplitLines([]);
    setSelectedBankId(null);
    setSelectedTerminalId(null);
    setTaxEnabled(false);
    setCompletedSaleData(null);
    setSizePickerProduct(null);
    setChangeSizeLineKey(null);
    checkoutKeyRef.current = null;
    setIsReceiptModalOpen(false);
    setIsMobileCartOpen(false);
    setPayView('cash');
    setStage('sell');
  };

  const taxRate = store?.settings?.tax?.rate ?? 8.25;
  const taxIncluded = store?.settings?.tax?.includedInPrice ?? false;
  // "Show tax on the receipt and checkout" (Settings → Tax Settings).
  // Display-only: hides the tax line on the till totals and on every
  // customer-facing receipt. Tax is still calculated and recorded.
  // Older stores without the field keep showing tax (`?? true`).
  const showTaxOnReceipt = store?.settings?.tax?.showOnReceiptAndCheckout ?? true;
  // The store discount rate is only the suggested rate prefilled on a
  // request. What discounts THIS sale is the approved request, at the
  // REQUEST's rate — never the store rate.
  const suggestedDiscountRate = store?.settings?.discount?.rate ?? 0;
  const approvedDiscountRequest =
    discountRequest?.status === 'approved' && !discountRequest.expired ? discountRequest : null;
  const discountRate = approvedDiscountRequest?.requestedRate ?? 0;
  // Money in kobo, mirroring the server exactly (unit price rounded to
  // kobo, then × quantity) so the total the cashier collects is the total
  // the server validates payments against. Only products flagged taxable
  // contribute tax; `!== false` keeps legacy products without the flag
  // taxable, same as the server.
  const { subtotal, tax, discountAmount, total } = useMemo(() => {
    let subtotalKobo = 0;
    let taxableKobo = 0;
    for (const item of cart) {
      const lineKobo = toKobo(item.price) * item.qty;
      subtotalKobo += lineKobo;
      if (item.taxable !== false) taxableKobo += lineKobo;
    }
    const totals = computeSaleTotals({
      subtotalKobo,
      taxableKobo,
      taxRate,
      taxIncluded,
      // Without pos:discount the toggle is disabled and stays off; the
      // server rejects a switched-on tax from such a cashier anyway.
      taxEnabled: taxEnabled && canDiscount,
      discountRate,
      applyDiscount: !!approvedDiscountRequest,
    });
    return {
      subtotal: subtotalKobo / 100,
      tax: totals.taxKobo / 100,
      discountAmount: totals.discountKobo / 100,
      total: totals.totalKobo / 100,
    };
  }, [cart, taxRate, taxIncluded, taxEnabled, canDiscount, discountRate, approvedDiscountRequest]);
  const totalItems = cart.reduce((sum, item) => sum + item.qty, 0);
  const cashNum = parseFloat(cashInput || '0');
  const change = cashNum - total;

  const split = useMemo(
    () => validateSplit(splitLines, total, enabledBanks, enabledTerminals),
    [splitLines, total, enabledBanks, enabledTerminals],
  );

  const handleNumPad = (value: string) => {
    if (value === 'DEL') {
      setCashInput((prev) => prev.slice(0, -1));
      return;
    }
    if (value === '.' && cashInput.includes('.')) return;
    if (cashInput.length >= 10) return;
    setCashInput((prev) => prev + value);
  };

  const canComplete =
    payView === 'cash' ? cashNum >= total
    : payView === 'transfer' ? selectedBank !== null
    : payView === 'pos' ? selectedTerminal !== null
    : split.valid;

  const openCheckout = () => {
    if (cart.length === 0) {
      toast.error('Add at least one product before checkout');
      return;
    }
    // A customer is required for every sale, not optional: stop here so
    // the cashier picks an existing customer or adds a new one from the
    // cart panel before any payment is taken.
    if (!selectedCustomer) {
      toast.error('Select or add a customer before checkout — every sale needs a customer');
      return;
    }
    // Never land on a tender that Settings has since switched off.
    if (payView === 'split') {
      if (availableMethods < 2) {
        const first = (['cash', 'transfer', 'pos'] as PaymentMethod[]).find((method) => methodUsable[method]);
        setPayView(first ?? 'cash');
      }
    } else if (!methodUsable[payView]) {
      const first = (['cash', 'transfer', 'pos'] as PaymentMethod[]).find((method) => methodUsable[method]);
      setPayView(first ?? 'cash');
    }
    setIsMobileCartOpen(false);
    setStage('checkout');
  };

  const backToSale = () => {
    setStage('sell');
    // Split lines and tender amounts are kept: going back to check the sale
    // shouldn't lose what the cashier already keyed in.
  };

  const selectMethod = (view: PayView) => {
    if (view === 'split') {
      if (availableMethods < 2) return;
      if (splitLines.length === 0) {
        const firstMethod: PaymentMethod = methodUsable.cash
          ? 'cash'
          : methodUsable.transfer
            ? 'transfer'
            : 'pos';
        setSplitLines([newSplitLine(firstMethod)]);
      }
    }
    setPayView(view);
  };

  const processPayment = () => {
    if (cart.length === 0) {
      toast.error('Add at least one product before completing a sale');
      return;
    }
    // Second guard (openCheckout is the first): a sale must never reach
    // the staff picker without a customer attached.
    if (!selectedCustomer) {
      toast.error('Select or add a customer before completing a sale — every sale needs a customer');
      return;
    }
    if (payView === 'split' && !split.valid) {
      toast.error(split.errors[0] ?? 'Check the split payment lines');
      return;
    }
    if (!canComplete) return;
    setIsStaffModalOpen(true);
  };

  /** Human-readable summary of whichever payment mix is active (display only;
      the server generates the stored label from the validated payments). */
  const buildPaymentLabel = () => {
    if (payView === 'cash') return change > 0 ? `Cash · Change ${formatMoney(change)}` : 'Cash';
    if (payView === 'transfer' && selectedBank) return `Transfer (${selectedBank.bankName})`;
    if (payView === 'pos' && selectedTerminal) return `POS (${selectedTerminal.name})`;
    if (payView === 'split') {
      const parts = splitLines.map((line) => {
        const amount = formatMoney(parseAmount(line.amount));
        if (line.method === 'cash') return `Cash ${amount}`;
        if (line.method === 'transfer') return `Transfer (${line.bankName ?? 'bank'}) ${amount}`;
        return `POS (${line.terminalName ?? 'terminal'}) ${amount}`;
      });
      return `Split: ${parts.join(' + ')}${split.change > 0 ? ` · Change ${formatMoney(split.change)}` : ''}`;
    }
    return 'Cash';
  };

  /** Structured payment lines for the server to validate and record. */
  const buildPaymentLines = () => {
    if (payView === 'cash') return [{ method: 'cash' as const, amount: round2(cashNum) }];
    if (payView === 'transfer' && selectedBank) {
      return [{ method: 'transfer' as const, amount: round2(total), bankId: selectedBank.id }];
    }
    if (payView === 'pos' && selectedTerminal) {
      return [{ method: 'pos' as const, amount: round2(total), terminalId: selectedTerminal.id }];
    }
    if (payView === 'split') {
      return splitLines.map((line) => ({
        method: line.method,
        amount: round2(parseAmount(line.amount)),
        ...(line.method === 'transfer' ? { bankId: line.bankId } : {}),
        ...(line.method === 'pos' ? { terminalId: line.terminalId } : {}),
      }));
    }
    return [{ method: 'cash' as const, amount: round2(total) }];
  };

  /**
   * Completes the sale after the staff passcode is verified. The caller
   * (StaffSelectionModal) keeps its popup open with a spinner while this
   * runs and only closes it once this resolves — the receipt screen is
   * ready by then, because the saved order (with its lines and totals)
   * is what the receipt is printed from. On failure this throws: the
   * modal stays open with the error and a retry button, and the cart and
   * idempotency key stay intact so retrying the same sale is recognised
   * as the same checkout, not a second order.
   */
  const handleStaffSelect = async (staff: Staff) => {
    // Guard, not just UI: the server rejects a sale without a customer
    // too, but never build the payload without one.
    if (!selectedCustomer) {
      throw new Error('Select or add a customer before completing a sale — every sale needs a customer');
    }

    // Intent only (Pass A): the server prices the sale from real product
    // prices + store tax/discount settings and validates these payment
    // lines against its own total. No client money figures are sent.
    const payload = {
      items: cart.map((item) => ({ productId: item.id, quantity: item.qty, size: item.selectedSize })),
      payments: buildPaymentLines(),
      // The discount rides on the approved request only: its id is what
      // the server validates and spends. Without an approved request
      // there is no discount, whatever the till shows.
      applyDiscount: !!approvedDiscountRequest,
      discountRequestId: approvedDiscountRequest?.id,
      // Intent only, and only meaningful when prices exclude tax: in
      // included mode the server extracts/records the tax portion and
      // ignores this either way, so send the honest off.
      taxEnabled: !taxIncluded && taxEnabled && canDiscount,
      staffId: staff.id,
      customerId: selectedCustomer.id,
      branchId: activeBranch?.id,
    };
    const fingerprint = JSON.stringify(payload);
    if (!checkoutKeyRef.current || checkoutKeyRef.current.fingerprint !== fingerprint) {
      checkoutKeyRef.current = {
        key: globalThis.crypto?.randomUUID?.() ?? `pos-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`,
        fingerprint,
      };
    }

    const order = await createOrder.mutateAsync({
      ...payload,
      idempotencyKey: checkoutKeyRef.current.key,
    });
    checkoutKeyRef.current = null;
    // The approval is spent on this order — drop it from the till state
    // (do NOT cancel it: the server already marked it used).
    setDiscountRequest(null);

    setCompletedSaleData({
      orderId: order.id,
      orderNumber: order.orderNumber,
      paymentMethod: order.paymentMethod || buildPaymentLabel(),
      staffName: staff.name,
      subtotal: order.subtotal,
      tax: order.tax,
      // Server snapshot of the rate/mode behind `tax` (fall back to
      // current Settings only for orders saved before the snapshot).
      taxRate: order.taxRate ?? taxRate,
      taxIncluded: order.taxIncluded ?? taxIncluded,
      discount: order.discount ?? 0,
      discountRate: order.discountRate ?? 0,
      total: order.total,
      lines: order.items.map((item) => ({
        name: item.productName,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        totalPrice: item.totalPrice,
        size: item.size ?? '',
        sex: item.sex ?? '',
      })),
    });

    setStage('success');
    toast.success('Sale completed');
  };

  const handleReceiptClose = () => {
    setIsReceiptModalOpen(false);
  };

  const handleNewSale = () => {
    clearCart();
    window.setTimeout(() => searchRef.current?.focus(), 50);
  };

  const handleProductInfo = (product: Product) => {
    setSelectedProduct(product);
    setIsProductPanelOpen(true);
  };

  /**
   * One search field serves both typing and USB/wireless wedge scanners.
   * Enter on an exact barcode/SKU shows the product in the grid — it no
   * longer adds it straight to the sale, so scanning behaves the same
   * whether the search field has focus or not. Typing still filters the
   * grid as usual, and a hand-typed barcode + Enter behaves identically.
   */
  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    const code = search.trim();
    if (!code) return;
    showScannedCode(code);
  };

  const handleAddCustomer = async (data: {
    name: string;
    phone: string;
    email: string;
    address?: string;
    weddingAnniversary?: string;
    proposalAnniversary?: string;
    notes?: string;
  }) => {
    // `tier` is server-assigned (always bronze on create), so it is not sent.
    const created = await createCustomer.mutateAsync({
      name: data.name,
      phone: data.phone,
      email: data.email,
      // Home branch = the till's serving branch (server forces own branch
      // for branch/cashier logins; this matters for a manager covering a branch).
      branchId: activeBranch?.id,
      address: data.address,
      weddingAnniversary: data.weddingAnniversary,
      proposalAnniversary: data.proposalAnniversary,
      notes: data.notes,
    });
    // Link the new customer to the open sale so the order is attributed to them.
    setSelectedCustomer(created);
  };

  /**
   * Ask for a discount for the open sale: % typed per sale, reason
   * optional, requested by the PIN-verified staff member the modal
   * verified in its staff step — the request is recorded under them.
   */
  const handleRequestDiscount = async (data: {
    requestedRate: number;
    reason?: string;
    staffId: string;
  }) => {
    const request = await createDiscountRequest.mutateAsync({
      requestedRate: data.requestedRate,
      reason: data.reason,
      staffId: data.staffId,
      branchId: activeBranch?.id,
      saleTotal: round2(total),
      itemCount: totalItems,
    });
    setDiscountRequest(request);
  };

  /** Withdraw the open discount request (pending, approved, or rejected). */
  const handleCancelDiscountRequest = () => {
    if (!discountRequest) return;
    // Only a live request needs cancelling on the server; a rejected one
    // is already decided and just leaves the till state.
    if (discountRequest.status === 'pending' || discountRequest.status === 'approved') {
      cancelDiscountRequest.mutate(discountRequest.id);
    }
    setDiscountRequest(null);
  };

  /** Prints the open cart as a pro-forma receipt (before payment). */
  const handlePrintReceipt = () => {
    const opened = printReceipt({
      storeName: store?.name,
      isProForma: true,
      customerName: selectedCustomer?.name,
      lines: cart.map((item) => ({
        name: item.name,
        quantity: item.qty,
        unitPrice: item.price,
        totalPrice: item.price * item.qty,
        size: item.selectedSize,
        sex: item.sex,
      })),
      subtotal,
      tax,
      taxRate,
      taxIncluded,
      showTax: showTaxOnReceipt,
      discount: discountAmount,
      discountRate: approvedDiscountRequest?.requestedRate ?? 0,
      total,
    });
    if (!opened) toast.error('Pop-up blocked — allow pop-ups to print the receipt');
  };

  /** Prints the saved sale from the success screen. */
  const handlePrintCompletedSale = () => {
    if (!completedSaleData) return;
    const opened = printReceipt({
      storeName: store?.name,
      orderNumber: completedSaleData.orderNumber,
      customerName: selectedCustomer?.name,
      staffName: completedSaleData.staffName,
      paymentMethod: completedSaleData.paymentMethod,
      lines: completedSaleData.lines,
      subtotal: completedSaleData.subtotal,
      tax: completedSaleData.tax,
      taxRate: completedSaleData.taxRate,
      taxIncluded: completedSaleData.taxIncluded,
      showTax: showTaxOnReceipt,
      discount: completedSaleData.discount,
      discountRate: completedSaleData.discountRate,
      total: completedSaleData.total,
    });
    if (!opened) toast.error('Pop-up blocked — allow pop-ups to print the receipt');
  };

  const updateSplitLine = (id: string, patch: Partial<SplitLine>) =>
    setSplitLines((prev) => prev.map((line) => (line.id === id ? { ...line, ...patch } : line)));

  const changeSplitMethod = (line: SplitLine, method: PaymentMethod) => {
    if (!methodUsable[method]) return;
    updateSplitLine(line.id, {
      method,
      bankId: method === 'transfer' ? line.bankId : undefined,
      bankName: method === 'transfer' ? line.bankName : undefined,
      terminalId: method === 'pos' ? line.terminalId : undefined,
      terminalName: method === 'pos' ? line.terminalName : undefined,
    });
  };

  /** Fill a line with whatever is still owed after every other line. */
  const fillSplitRemaining = (line: SplitLine) => {
    const othersKobo = splitLines
      .filter((entry) => entry.id !== line.id)
      .reduce((sum, entry) => sum + toKobo(parseAmount(entry.amount)), 0);
    const remainingKobo = Math.max(toKobo(total) - othersKobo, 0);
    updateSplitLine(line.id, { amount: (remainingKobo / 100).toFixed(2) });
  };

  const addSplitLine = (method: PaymentMethod) => {
    if (!methodUsable[method]) return;
    setSplitLines((prev) => [...prev, newSplitLine(method)]);
  };

  // The change promised to the customer, if any, for the success screen.
  const changeDue = payView === 'cash' ? Math.max(change, 0) : payView === 'split' ? split.change : 0;

  const cartPanelProps = {
    cart,
    customers,
    totalItems,
    activeBranchName: activeBranch?.name,
    selectedCustomer,
    onSelectCustomer: setSelectedCustomer,
    onAddCustomer: () => setIsAddCustomerOpen(true),
    onUpdateQty: updateQty,
    onChangeSize: openChangeSize,
    onRemove: removeItem,
    onInfo: handleProductInfo,
    onClear: clearCart,
    onCheckout: openCheckout,
    onPrintProForma: handlePrintReceipt,
    subtotal,
    tax,
    taxRate,
    taxIncluded,
    showTax: showTaxOnReceipt,
    taxEnabled,
    onToggleTax: () => setTaxEnabled((value) => !value),
    canDiscount,
    discountRequest,
    discountAmount,
    onRequestDiscount: () => setIsDiscountModalOpen(true),
    onCancelDiscountRequest: handleCancelDiscountRequest,
    total,
  };

  /**
   * Screen-level wedge-scanner listener: a scanner types like a keyboard
   * even when the search field is NOT focused, so without this a scan
   * typed into nowhere and nothing happened. Fast keystrokes (under
   * ~50ms apart) followed by Enter count as a scan; slow human typing
   * never does. The listener stays quiet while the cashier is typing in
   * any field (the search field has its own handler), while any modal or
   * picker is open, and outside the sell stage — so it can never hijack
   * a passcode, a customer form, checkout, or the receipt.
   */
  const anyModalOpen =
    isDiscountModalOpen ||
    isAddCustomerOpen ||
    isStaffModalOpen ||
    isReceiptModalOpen ||
    isMobileCartOpen ||
    isProductPanelOpen ||
    sizePickerProduct !== null ||
    changeSizeLineKey !== null;
  useEffect(() => {
    if (stage !== 'sell' || anyModalOpen) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const now = Date.now();
      if (event.key === 'Enter') {
        const code = scanBufferRef.current;
        scanBufferRef.current = '';
        // Only a burst that just arrived counts: a stale buffer (typed
        // slowly, then Enter much later) is human typing, not a scan.
        if (code.length >= 4 && now - scanLastKeyRef.current <= 100) showScannedCode(code);
        return;
      }
      if (event.key.length !== 1) {
        scanBufferRef.current = '';
        return;
      }
      if (now - scanLastKeyRef.current > 50) scanBufferRef.current = '';
      scanBufferRef.current += event.key;
      scanLastKeyRef.current = now;
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stage, anyModalOpen]);

  return (
    <>
      {stage === 'sell' && (
        <div className="flex flex-col gap-3 md:h-[calc(100vh-96px)] md:min-h-0">
          <div className="flex flex-col gap-3 md:min-h-0 md:flex-row">
            <section className="flex min-w-0 flex-1 flex-col gap-3 md:min-h-0">
              <SaleHeader
                search={search}
                onSearchChange={setSearch}
                onSearchKeyDown={handleSearchKeyDown}
                searchRef={searchRef}
                cartLocked={cart.length > 0}
                categoryOptions={categoryOptions}
                activeCategory={activeCat}
                onCategoryChange={setActiveCat}
              />

              <div className="scroll-area min-h-0 md:flex-1 md:overflow-y-auto md:pr-1">
                <ProductGrid
                  products={filtered}
                  cart={cart}
                  isLoading={isLoadingProducts}
                  onAdd={addItem}
                  onInfo={handleProductInfo}
                />
              </div>
            </section>

            <CartPanel {...cartPanelProps} className="hidden md:flex" />
          </div>

          {cart.length > 0 && (
            <button
              type="button"
              onClick={() => setIsMobileCartOpen(true)}
              className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+68px)] z-30 flex h-14 items-center justify-between gap-3 rounded-2xl bg-[var(--primary)] px-4 text-white shadow-[var(--shadow-lg)] md:hidden"
            >
              <span className="flex items-center gap-2 text-[13px] font-bold">
                <span className="flex h-6 min-w-6 items-center justify-center rounded-full bg-white/20 px-1.5 text-[11px] font-extrabold">
                  {totalItems}
                </span>
                View sale
              </span>
              <span className="flex items-center gap-1 text-[15px] font-extrabold tabular-nums">
                {formatMoney(total)} <IconChevronRight size={16} />
              </span>
            </button>
          )}

          {isMobileCartOpen && (
            <div className="fixed inset-0 z-50 bg-[var(--bg)] md:hidden">
              <CartPanel
                {...cartPanelProps}
                variant="fullscreen"
                onCloseMobile={() => setIsMobileCartOpen(false)}
                onCheckout={() => {
                  setIsMobileCartOpen(false);
                  openCheckout();
                }}
              />
            </div>
          )}
        </div>
      )}

      {stage === 'checkout' && (
        <CheckoutView
          cart={cart}
          totalItems={totalItems}
          activeBranchName={activeBranch?.name}
          selectedCustomer={selectedCustomer}
          subtotal={subtotal}
          tax={tax}
          taxRate={taxRate}
          taxIncluded={taxIncluded}
          showTax={showTaxOnReceipt}
          discountAmount={discountAmount}
          discountRate={approvedDiscountRequest?.requestedRate ?? 0}
          discountRequest={discountRequest}
          onRequestDiscount={() => setIsDiscountModalOpen(true)}
          onCancelDiscountRequest={handleCancelDiscountRequest}
          total={total}
          cashEnabled={cashEnabled}
          transferEnabled={transferEnabled}
          posEnabled={posEnabled}
          availableMethods={availableMethods}
          methodBlockReason={methodBlockReason}
          methodUsable={methodUsable}
          isLoadingStore={isLoadingStore}
          enabledBanks={enabledBanks}
          enabledTerminals={enabledTerminals}
          payView={payView}
          onSelectMethod={selectMethod}
          cashInput={cashInput}
          cashNum={cashNum}
          change={change}
          onNumPad={handleNumPad}
          onSetCash={setCashInput}
          selectedBankId={selectedBankId}
          onSelectBank={setSelectedBankId}
          selectedTerminalId={selectedTerminalId}
          onSelectTerminal={setSelectedTerminalId}
          splitLines={splitLines}
          split={split}
          onChangeSplitMethod={changeSplitMethod}
          onUpdateSplitLine={updateSplitLine}
          onRemoveSplitLine={(id) => setSplitLines((prev) => prev.filter((line) => line.id !== id))}
          onAddSplitLine={addSplitLine}
          onFillSplitRemaining={fillSplitRemaining}
          canComplete={canComplete}
          onChangeSize={openChangeSize}
          onBack={backToSale}
          onComplete={processPayment}
          onPrintProForma={handlePrintReceipt}
        />
      )}

      {stage === 'success' && completedSaleData && (
        <SaleSuccess
          sale={completedSaleData}
          customer={selectedCustomer}
          changeDue={changeDue}
          showTax={showTaxOnReceipt}
          onPrint={handlePrintCompletedSale}
          onEmail={() => setIsReceiptModalOpen(true)}
          onNewSale={handleNewSale}
        />
      )}

      <SizePickerModal
        product={sizePickerProduct}
        cart={cart}
        branchName={activeBranch?.name}
        onClose={() => setSizePickerProduct(null)}
        onPick={pickSize}
      />

      {/* Same picker in change mode, reachable from the cart and from the
          checkout summary so a size can be fixed without leaving checkout. */}
      <SizePickerModal
        product={changeSizeProduct}
        cart={cart}
        branchName={activeBranch?.name}
        changeFrom={
          changeSizeLine
            ? { currentSize: changeSizeLine.selectedSize, qty: changeSizeLine.qty }
            : undefined
        }
        onClose={() => setChangeSizeLineKey(null)}
        onPick={pickChangedSize}
      />

      <ProductInfoPanel
        isOpen={isProductPanelOpen}
        onClose={() => setIsProductPanelOpen(false)}
        product={selectedProduct}
        onAddToCart={addItem}
      />

      <AddCustomerModal
        isOpen={isAddCustomerOpen}
        onClose={() => setIsAddCustomerOpen(false)}
        onAdd={handleAddCustomer}
      />

      <DiscountRequestModal
        isOpen={isDiscountModalOpen}
        onClose={() => setIsDiscountModalOpen(false)}
        suggestedRate={suggestedDiscountRate}
        saleTotal={total}
        staffList={staffList}
        branchId={activeBranch?.id}
        branchName={activeBranch?.name}
        onSubmit={handleRequestDiscount}
      />

      <StaffSelectionModal
        isOpen={isStaffModalOpen}
        onClose={() => setIsStaffModalOpen(false)}
        onSelect={handleStaffSelect}
        staffList={staffList}
        branchId={activeBranch?.id}
        branchName={activeBranch?.name}
        onGoToAttendance={onGoToAttendance}
      />

      {/* Receipt Modal — keyed per sale so its state (email, sent) starts fresh */}
      <ReceiptModal
        key={completedSaleData?.orderNumber ?? 'receipt'}
        isOpen={isReceiptModalOpen}
        onClose={handleReceiptClose}
        customer={selectedCustomer}
        cart={cart}
        lines={completedSaleData?.lines}
        orderId={completedSaleData?.orderId}
        total={completedSaleData?.total ?? total}
        tax={completedSaleData?.tax ?? tax}
        subtotal={completedSaleData?.subtotal ?? subtotal}
        discount={completedSaleData?.discount ?? discountAmount}
        discountRate={completedSaleData?.discountRate ?? 0}
        taxRate={completedSaleData?.taxRate ?? taxRate}
        taxIncluded={completedSaleData?.taxIncluded ?? taxIncluded}
        showTax={showTaxOnReceipt}
        paymentMethod={completedSaleData?.paymentMethod || ''}
        staffName={completedSaleData?.staffName || ''}
        orderNumber={completedSaleData?.orderNumber}
      />
    </>
  );
}
