'use client';
import { useState, useMemo, useRef } from 'react';
import toast from 'react-hot-toast';
import {
  IconSearch, IconScan, IconTrash, IconPlus, IconMinus,
  IconPrinter, IconCheck, IconX, IconInfo, IconUser, IconChevronDown,
  IconXCircle, IconRefresh, IconCreditCard,
} from '@/components/ui/Icons';
import { SidePanel } from '@/components/ui/SidePanel';
import { ProductInfoPanel } from './ProductInfoPanel';
import { LocationSwitcher } from './LocationSwitcher';
import { AddCustomerModal } from './AddCustomerModal';
import { StaffSelectionModal } from './StaffSelectionModal';
import { ReceiptModal } from './ReceiptModal';
import {
  Product, CartItem, Customer, SplitPayment, PaymentMethod, BANKS, POS_MACHINES, BankType, POSMachineType
} from './types';
import { Staff } from '@/components/staff/types';
import {
  useProducts, useCategories, useCustomers, useCreateCustomer, useStaff, useCreateOrder, useActiveBranch,
  useStore, useUpdateStore,
  getProductCategoryId, getProductCategoryName,
} from '@/lib/hooks';
import { useCan } from '@/lib/auth/can';
import { SectionBar } from '@/components/shared/SectionBar';
import { printReceipt } from '@/lib/utils/printReceipt';

type PayView = 'methods' | 'cash' | 'transfer' | 'pos' | 'split' | 'success';

const tierBadge: Record<string, string> = {
  platinum: 'bg-[var(--primary-soft)] text-[var(--primary)]',
  gold: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  silver: 'bg-[var(--input-bg)] text-muted',
  bronze: 'bg-[var(--warning-soft)] text-[var(--warning)]',
};

const methodIcons: Record<string, string> = {
  cash: '💵',
  transfer: '🏦',
  pos: '💳',
};

const bankLabels: Record<BankType, string> = {
  gtb: 'GTBank',
  firstbank: 'FirstBank',
};

const posLabels: Record<POSMachineType, string> = {
  gtb_pos: 'GTBank POS',
  firstbank_pos: 'FirstBank POS',
};

/** Money is sent with at most 2 decimals to avoid float noise in the schema. */
const round2 = (value: number) => Math.round(value * 100) / 100;

const ALL_CATEGORIES = 'all';

export function POSTerminalScreen() {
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
  const { data: categories = [], isLoading: isLoadingCategories } = useCategories();
  const { data: customers = [], isLoading: isLoadingCustomers } = useCustomers({ limit: 1000 });
  // Only staff who work at the till's location (plus admins, who the backend
  // always includes). Without this, a cashier based at another branch could
  // ring up a sale here, and their orders would be attributed to the wrong
  // stock. `branchId` is sanitised inside the hook, so the "All Locations"
  // selection falls back to everyone.
  const { data: staffList = [], isLoading: isLoadingStaff } = useStaff({
    status: 'active',
    branchId: activeBranch?.id,
    limit: 1000,
  });
  const { data: store } = useStore();
  const { has } = useCan();
  // Discounts and waiving tax need manager approval (enforced server-side
  // too); deleting a POS terminal is a settings change, not a cashier action.
  const canDiscount = has('pos:discount');
  const canManageSettings = has('settings:manage');
  const createOrder = useCreateOrder();
  const createCustomer = useCreateCustomer();
  const updateStore = useUpdateStore();

  /** Payment methods disabled in Settings are not offered at the till. */
  const payConfig = store?.settings?.paymentMethods;
  const cashEnabled = payConfig?.cash ?? true;
  const transferEnabled = payConfig
    ? payConfig.transfer.enabled && (payConfig.transfer.gtb || payConfig.transfer.firstbank)
    : true;
  const posTerminals = payConfig?.pos?.terminals ?? [];
  const posEnabled = payConfig
    ? payConfig.pos.enabled && posTerminals.some((t) => t.enabled)
    : true;
  const availableMethods = [cashEnabled, transferEnabled, posEnabled].filter(Boolean).length;

  const [cart, setCart] = useState<CartItem[]>([]);
  const [taxEnabled, setTaxEnabled] = useState(true);
  const [discountEnabled, setDiscountEnabled] = useState(false);
  const [search, setSearch] = useState('');
  const [activeCat, setActiveCat] = useState<string>(ALL_CATEGORIES);
  const [scanValue, setScanValue] = useState('');
  const [scanError, setScanError] = useState<string | null>(null);
  const scanRef = useRef<HTMLInputElement>(null);
  const [payView, setPayView] = useState<PayView>('methods');
  const [cashInput, setCashInput] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [isProductPanelOpen, setIsProductPanelOpen] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [isCustomerDropdownOpen, setIsCustomerDropdownOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');
  const [isAddCustomerOpen, setIsAddCustomerOpen] = useState(false);
  
  // Transfer/POS selection
  const [selectedBank, setSelectedBank] = useState<BankType | null>(null);
  const [selectedPOS, setSelectedPOS] = useState<string | null>(null);
  
  // Split payment
  const [splitPayments, setSplitPayments] = useState<SplitPayment[]>([]);
  const [splitCashInput, setSplitCashInput] = useState('');
  const [splitPaymentType, setSplitPaymentType] = useState<'cash' | 'transfer' | 'pos'>('cash');

  // Staff & Receipt
  const [isStaffModalOpen, setIsStaffModalOpen] = useState(false);
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState(false);
  const [selectedStaff, setSelectedStaff] = useState<Staff | null>(null);
  const [completedSaleData, setCompletedSaleData] = useState<{
    orderNumber: string;
    paymentMethod: string;
    staffName: string;
  } | null>(null);

  const filtered = products.filter((p: Product) =>
    p.stock > 0 &&
    (activeCat === ALL_CATEGORIES || getProductCategoryId(p) === activeCat) &&
    (p.name.toLowerCase().includes(search.toLowerCase()) ||
      p.sku?.toLowerCase().includes(search.toLowerCase()) ||
      p.barcode?.toLowerCase().includes(search.toLowerCase()))
  );

  const filteredCustomers = customers.filter((c: Customer) =>
    c.name.toLowerCase().includes(customerSearch.toLowerCase()) ||
    (c.email?.toLowerCase().includes(customerSearch.toLowerCase())) ||
    (c.phone?.includes(customerSearch))
  );

  const isLoading = isLoadingProducts || isLoadingCategories || isLoadingCustomers || isLoadingStaff;

  // No manual useCallback here: React Compiler already memoizes, and the
  // hand-written dep arrays tripped its "existing memoization" check.
  // Stock limits: never sell more than is on hand, and never sell an
  // out-of-stock product. The backend still validates, this just keeps
  // the till from building a sale that cannot be completed.
  const addItem = (p: Product) => {
    const inCartQty = cart.find(c => c.id === p.id)?.qty ?? 0;
    if (inCartQty >= p.stock) {
      toast.error(p.stock <= 0 ? `${p.name} is out of stock` : `Only ${p.stock} in stock`);
      return;
    }
    setCart(prev => {
      const ex = prev.find(c => c.id === p.id);
      return ex ? prev.map(c => c.id === p.id ? { ...c, qty: c.qty + 1 } : c) : [...prev, { ...p, qty: 1 }];
    });
  };

  const updateQty = (id: string, delta: number) => {
    setCart(prev => prev.map(c => {
      if (c.id !== id) return c;
      const next = c.qty + delta;
      if (delta > 0 && next > c.stock) {
        toast.error(`Only ${c.stock} in stock`);
        return c;
      }
      return { ...c, qty: Math.max(0, next) };
    }).filter(c => c.qty > 0));
  };

  const removeItem = (id: string) => setCart(prev => prev.filter(c => c.id !== id));

  const clearCart = () => {
    setCart([]);
    setPayView('methods');
    setCashInput('');
    setSelectedCustomer(null);
    setSplitPayments([]);
    setSelectedBank(null);
    setSelectedPOS(null);
    setSplitCashInput('');
    setSplitPaymentType('cash');
    setSelectedStaff(null);
    setTaxEnabled(true);
    setDiscountEnabled(false);
    setCompletedSaleData(null);
    setIsReceiptModalOpen(false);
  };

  const taxRate = store?.settings?.tax?.rate ?? 8.25;
  const taxIncluded = store?.settings?.tax?.includedInPrice ?? false;
  const discountRate = store?.settings?.discount?.rate ?? 0;
  const subtotal = useMemo(() => cart.reduce((s, c) => s + c.price * c.qty, 0), [cart]);
  // Only products flagged taxable contribute tax. Read via `!== false` so any
  // legacy product without the flag still counts as taxable.
  const taxableSubtotal = useMemo(
    () => cart.reduce((s, c) => s + (c.taxable !== false ? c.price * c.qty : 0), 0),
    [cart],
  );
  // When tax is included in the price it is the portion already inside the
  // subtotal; otherwise it is charged on top of the taxable goods only. The
  // cashier can switch tax off for the whole sale with the toggle at checkout.
  const tax = !(taxEnabled || !canDiscount)
    ? 0
    : taxIncluded
      ? taxableSubtotal * (taxRate / (100 + taxRate))
      : taxableSubtotal * (taxRate / 100);
  const grossTotal = taxIncluded ? subtotal : subtotal + tax;
  // The discount is a percentage of the tax-inclusive total: the admin sets the
  // rate, the cashier only decides whether to give it. Tax is left untouched.
  const { discountAmount, total } = useMemo(() => {
    const discount = discountEnabled && canDiscount ? round2(grossTotal * (discountRate / 100)) : 0;
    return { discountAmount: discount, total: round2(grossTotal - discount) };
  }, [discountEnabled, canDiscount, grossTotal, discountRate]);
  const totalItems = cart.reduce((s, c) => s + c.qty, 0);
  const cashNum = parseFloat(cashInput || '0');
  const change = cashNum - total;
  
  const splitTotalPaid = useMemo(() => splitPayments.reduce((sum, p) => sum + p.amount, 0), [splitPayments]);
  const splitRemaining = total - splitTotalPaid;

  const handleNumPad = (val: string) => {
    if (val === 'DEL') { setCashInput(p => p.slice(0, -1)); return; }
    if (val === '.' && cashInput.includes('.')) return;
    if (cashInput.length >= 8) return;
    setCashInput(p => p + val);
  };

  const handleSplitNumPad = (val: string) => {
    if (val === 'DEL') { setSplitCashInput(p => p.slice(0, -1)); return; }
    if (val === '.' && splitCashInput.includes('.')) return;
    if (splitCashInput.length >= 8) return;
    setSplitCashInput(p => p + val);
  };

  const processPayment = () => {
    if (cart.length === 0) {
      toast.error('Add at least one product before completing a sale');
      return;
    }
    setIsStaffModalOpen(true);
  };

  /** Human-readable summary of whichever payment mix is active. */
  const buildPaymentLabel = () => {
    if (payView === 'cash') return 'Cash';
    if (payView === 'transfer' && selectedBank) return `Transfer (${bankLabels[selectedBank]})`;
    if (payView === 'pos' && selectedPOS) {
      const name = payConfig?.pos?.terminals?.find((t) => t.id === selectedPOS)?.name || posLabels[selectedPOS as keyof typeof posLabels] || selectedPOS;
      return `POS (${name})`;
    }
    if (payView === 'split') {
      return splitPayments.map(p => {
        if (p.method === 'cash') return 'Cash';
        if (p.method === 'transfer' && p.bank) return `Transfer (${bankLabels[p.bank]})`;
        if (p.method === 'pos' && p.posMachine) {
          const name = payConfig?.pos?.terminals?.find((t) => t.id === p.posMachine)?.name || posLabels[p.posMachine as keyof typeof posLabels] || p.posMachine;
          return `POS (${name})`;
        }
        return p.method;
      }).join(' + ');
    }
    return 'Cash';
  };

  const handleStaffSelect = async (staff: Staff) => {
    setSelectedStaff(staff);
    setIsStaffModalOpen(false);

    // Round the totals before sending: money stored as 6.0000000001 in Mongo
    // would fail the schema's min checks downstream and skew reports.
    const orderSubtotal = round2(subtotal);
    const orderTax = round2(tax);
    const orderTotal = round2(total);

    try {
      const order = await createOrder.mutateAsync({
        items: cart.map(item => ({
          productId: item.id,
          productName: item.name,
          quantity: item.qty,
          unitPrice: item.price,
          totalPrice: round2(item.price * item.qty),
        })),
        subtotal: orderSubtotal,
        tax: orderTax,
        discount: round2(discountAmount),
        discountRate: discountEnabled && canDiscount ? discountRate : 0,
        total: orderTotal,
        paymentMethod: buildPaymentLabel(),
        staffId: staff.id,
        customerId: selectedCustomer?.id,
        branchId: activeBranch?.id,
      });

      setCompletedSaleData({
        orderNumber: order.orderNumber,
        paymentMethod: buildPaymentLabel(),
        staffName: staff.name,
      });

      setPayView('success');
      setTimeout(() => {
        setIsReceiptModalOpen(true);
      }, 500);
    } catch {
      // The interceptor already surfaces the server error; keep the cart intact
      // so the cashier can retry rather than losing the sale.
      setPayView('methods');
    }
  };

  const handleReceiptClose = () => {
    setIsReceiptModalOpen(false);
    clearCart();
    setPayView('methods');
  };

  const handleProductInfo = (product: Product) => {
    setSelectedProduct(product);
    setIsProductPanelOpen(true);
  };

  const handleAddToCart = (product: Product) => {
    addItem(product);
  };

  // Barcode scanner: USB/wireless wedge scanners behave like a keyboard that
  // types the digits and presses Enter. Resolve against the loaded catalog so
  // no extra round-trip is needed, then surface the full product details.
  const handleScan = () => {
    const code = scanValue.trim();
    if (!code) {
      scanRef.current?.focus();
      return;
    }
    const match = products.find(p => p.barcode === code && p.stock > 0 && p.isActive !== false);
    if (match) {
      setScanValue('');
      setScanError(null);
      handleProductInfo(match);
    } else {
      setScanError(`No product found for barcode "${code}"`);
      scanRef.current?.focus();
    }
  };

  const handleSelectCustomer = (customer: Customer) => {
    setSelectedCustomer(customer);
    setCustomerSearch('');
    setIsCustomerDropdownOpen(false);
  };

  const handleRemoveCustomer = () => {
    setSelectedCustomer(null);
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
      address: data.address,
      weddingAnniversary: data.weddingAnniversary,
      proposalAnniversary: data.proposalAnniversary,
      notes: data.notes,
    });
    // Link the new customer to the open sale so the order is attributed to them.
    setSelectedCustomer(created);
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
      })),
      subtotal,
      tax,
      taxRate,
      taxIncluded,
      discount: discountAmount,
      discountRate: discountEnabled && canDiscount ? discountRate : 0,
      total,
    });
    if (!opened) toast.error('Pop-up blocked — allow pop-ups to print the receipt');
  };

  const goBack = () => {
    setPayView('methods');
    setCashInput('');
    setSelectedBank(null);
    setSelectedPOS(null);
    setSplitCashInput('');
    setSplitPaymentType('cash');
  };

  const addSplitPayment = (method: PaymentMethod, amount: number, bank?: BankType, posMachine?: POSMachineType) => {
    const newPayment: SplitPayment = {
      id: Date.now().toString(),
      method,
      amount,
      bank,
      posMachine,
    };
    setSplitPayments(prev => [...prev, newPayment]);
    setSplitCashInput('');
  };

  const removeSplitPayment = (id: string) => {
    setSplitPayments(prev => prev.filter(p => p.id !== id));
  };

  /** Hides a POS machine from the till by removing it from the saved terminals. */
  const removePosMachine = (terminalId: string) => {
    if (!payConfig) return;
    const terminals = (payConfig.pos.terminals || []).filter((t) => t.id !== terminalId);
    updateStore.mutate({
      settings: {
        ...store?.settings,
        paymentMethods: { ...payConfig, pos: { ...payConfig.pos, terminals } },
      },
    });
    if (selectedPOS === terminalId) setSelectedPOS(null);
    // No machines left to charge on — drop the cashier back to the method list.
    if (!terminals.some((t) => t.enabled)) setPayView('methods');
  };

  const canComplete = useMemo(() => {
    if (payView === 'cash') return cashNum >= total;
    if (payView === 'transfer') return selectedBank !== null;
    if (payView === 'pos') return selectedPOS !== null;
    if (payView === 'split') return splitRemaining <= 0;
    return false;
  }, [payView, cashNum, total, selectedBank, selectedPOS, splitRemaining]);

  return (
    <div className="flex gap-4 h-[calc(100vh-96px)] min-h-0">
      {/* ── Catalog ── */}
      <div className="flex-1 flex flex-col gap-2.5 min-w-0">
        <div className="flex gap-2.5">
          <div className="relative flex-1">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
              <IconSearch size={14} />
            </span>
            <input
              className="w-full h-11 pl-9 pr-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] focus:shadow-[var(--ring)] transition-all"
              placeholder="Search by name or SKU…"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
          <LocationSwitcher locked={cart.length > 0} />
          <div className="relative flex-shrink-0" style={{ width: 190 }}>
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
              <IconScan size={14} />
            </span>
            <input
              ref={scanRef}
              className="w-full h-9 pl-8 pr-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] placeholder:text-subtle outline-none focus:border-[var(--primary)] focus:shadow-[var(--ring)] transition-all"
              placeholder="Scan barcode…"
              value={scanValue}
              autoComplete="off"
              spellCheck={false}
              onChange={e => { setScanValue(e.target.value); setScanError(null); }}
              onKeyDown={e => { if (e.key === 'Enter') handleScan(); }}
            />
            {scanError && (
              <div className="absolute top-full mt-1 left-0 text-[10px] text-[var(--danger)] whitespace-nowrap">{scanError}</div>
            )}
          </div>
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          <button
            onClick={() => setActiveCat(ALL_CATEGORIES)}
            className={`px-3.5 py-2 rounded-full border text-[12px] font-semibold transition-all whitespace-nowrap ${
              activeCat === ALL_CATEGORIES
                ? 'bg-[var(--primary-soft)] border-[color-mix(in_srgb,var(--primary)_35%,transparent)] text-[var(--primary)]'
                : 'bg-[var(--surface-2)] border-[var(--border)] text-subtle hover:border-[var(--border-strong)] hover:text-muted'
            }`}
          >
            All
          </button>
          {categories.map(cat => (
            <button
              key={cat.id}
              onClick={() => setActiveCat(cat.id)}
              className={`px-3.5 py-2 rounded-full border text-[12px] font-semibold transition-all whitespace-nowrap ${
                activeCat === cat.id
                  ? 'bg-[var(--primary-soft)] border-[color-mix(in_srgb,var(--primary)_35%,transparent)] text-[var(--primary)]'
                  : 'bg-[var(--surface-2)] border-[var(--border)] text-subtle hover:border-[var(--border-strong)] hover:text-muted'
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto grid grid-cols-[repeat(auto-fill,minmax(145px,1fr))] gap-2.5 content-start pr-0.5">
          {isLoadingProducts && <div className="col-span-full text-center py-10 text-subtle text-xs">Loading products…</div>}
          {filtered.map(p => {
            const inCart = cart.find(c => c.id === p.id);
            return (
              <div key={p.id} className={`relative bg-[var(--card)] border border-[var(--border)] rounded-2xl p-3.5 text-left transition-all hover:border-[var(--primary)] hover:bg-[var(--card-hover)] hover:-translate-y-px shadow-[var(--shadow-xs)] ${p.stock === 0 ? 'opacity-60' : ''}`}>
                <button
                  onClick={() => addItem(p)}
                  className="w-full text-left"
                >
                  {inCart && (
                    <div className="absolute top-2 right-2 w-[19px] h-[19px] rounded-full bg-[var(--primary)] text-white text-[9px] font-extrabold flex items-center justify-center z-10">
                      {inCart.qty}
                    </div>
                  )}
                  {p.image ? (
                    <div className="h-14 mb-1.5 rounded-lg overflow-hidden flex items-center justify-center bg-[var(--input-bg)]">
                      <img src={p.image} alt={p.name} className="h-full w-full object-cover" />
                    </div>
                  ) : (
                    <div className="text-[26px] mb-1.5 leading-none">📦</div>
                  )}
                  <div className="text-[11px] font-bold text-[var(--text)] mb-0.5 leading-snug">{p.name}</div>
                  <div className="font-mono text-[10px] text-subtle mb-1.5">{p.sku}</div>
                  <div className="text-[15px] font-extrabold text-[var(--primary)] tabular-nums">₦{p.price.toFixed(2)}</div>
                  <div
                    className="mt-1 text-[10px] font-semibold"
                    style={{ color: p.stock === 0 ? 'var(--danger)' : p.stock <= (p.lowStockThreshold ?? 10) ? 'var(--warning)' : 'var(--success)' }}
                  >
                    {p.stock === 0 ? 'Out of stock' : p.stock <= (p.lowStockThreshold ?? 10) ? `Low — ${p.stock} left` : `${p.stock} in stock`}
                  </div>
                  <div className="text-[9px] text-subtle mt-0.5">{getProductCategoryName(p)}</div>
                </button>
                <button
                  onClick={(e) => { e.stopPropagation(); handleProductInfo(p); }}
                  className="absolute top-2 left-2 w-6 h-6 rounded-md bg-[var(--card)]/80 border border-[var(--border-strong)] text-muted hover:text-[var(--primary)] hover:border-[color-mix(in_srgb,var(--primary)_35%,transparent)] flex items-center justify-center transition-all opacity-0 hover:opacity-100"
                  title="View Product Info"
                >
                  <IconInfo size={12} />
                </button>
              </div>
            );
          })}
          {!isLoadingProducts && !filtered.length && (
            <div className="col-span-full text-center py-10 text-subtle text-xs">No products found</div>
          )}
        </div>
      </div>

      {/* ── Cart panel ── */}
      <div className="w-[380px] flex flex-col bg-[var(--card)] border border-[var(--border)] rounded-2xl overflow-hidden flex-shrink-0">
        {/* Header */}
        <div className="section-bar flex-shrink-0 rounded-none border-x-0 border-t-0">
          <div>
            <div className="section-bar-title">Current Sale</div>
            <div className="text-[10px] text-subtle mt-px">{totalItems} item{totalItems !== 1 ? 's' : ''} in cart</div>
          </div>
          <div className="flex gap-1.5">
            {payView !== 'methods' && payView !== 'success' && (
              <button onClick={goBack} className="h-7 px-2.5 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-md text-[11px] font-semibold transition-all">
                ← Back
              </button>
            )}
            {cart.length > 0 && payView === 'methods' && (
              <button onClick={clearCart} className="h-7 px-2.5 flex items-center gap-1 bg-[var(--danger-soft)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] text-[var(--danger)] hover:bg-[var(--danger)] hover:text-white rounded-md text-[11px] font-semibold transition-all">
                <IconTrash size={11} /> Clear
              </button>
            )}
          </div>
        </div>

        {/* Customer Selection */}
        <div className="px-3 py-2 border-b border-[var(--border)] bg-[var(--surface-2)] flex-shrink-0">
          {selectedCustomer ? (
            <div className="flex items-center gap-2 p-2 bg-[var(--card)] border border-[var(--border-strong)] rounded-lg">
              <div className="w-7 h-7 rounded-full bg-[var(--primary)] flex items-center justify-center text-[10px] font-extrabold text-white">
                {selectedCustomer.name.split(' ').map(n => n[0]).join('')}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-[11px] font-semibold text-[var(--text)] truncate">{selectedCustomer.name}</div>
                <div className="flex items-center gap-1.5">
                  <span className={`inline-flex px-1.5 py-0.5 rounded text-[8px] font-bold ${tierBadge[selectedCustomer.tier]}`}>
                    ★ {selectedCustomer.tier}
                  </span>
                </div>
              </div>
              <button
                onClick={handleRemoveCustomer}
                className="w-5 h-5 rounded flex items-center justify-center text-subtle hover:text-[var(--danger)] transition-all"
              >
                <IconXCircle size={14} />
              </button>
            </div>
          ) : (
            <div className="relative">
              <button
                onClick={() => setIsCustomerDropdownOpen(!isCustomerDropdownOpen)}
                className="w-full h-8 px-2.5 bg-[var(--card)] border border-[var(--border-strong)] rounded-lg text-[11px] text-subtle flex items-center justify-between hover:border-[var(--border-strong)] transition-all"
              >
                <span className="flex items-center gap-2">
                  <IconUser size={12} />
                  Add customer to sale
                </span>
                <IconChevronDown size={12} />
              </button>
              {isCustomerDropdownOpen && (
                <div className="absolute top-full left-0 right-0 mt-1 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg shadow-xl z-50 overflow-hidden">
                  <div className="p-2 border-b border-[var(--border)]">
                    <input
                      className="w-full h-8 px-2.5 bg-[var(--card)] border border-[var(--border-strong)] rounded-md text-[11px] text-[var(--text)] placeholder:text-subtle outline-none focus:border-[var(--primary)]"
                      placeholder="Search..."
                      value={customerSearch}
                      onChange={e => setCustomerSearch(e.target.value)}
                      autoFocus
                    />
                  </div>
                  <div className="max-h-48 overflow-y-auto">
                    <button
                      onClick={() => { setIsAddCustomerOpen(true); setIsCustomerDropdownOpen(false); }}
                      className="w-full px-3 py-2 flex items-center gap-2 hover:bg-[var(--success-soft)] transition-colors text-left border-b border-[var(--border)]"
                    >
                      <div className="w-6 h-6 rounded-full bg-[var(--success-soft)] flex items-center justify-center text-[var(--success)]">
                        <IconPlus size={12} />
                      </div>
                      <div className="text-[11px] font-semibold text-[var(--success)]">Add New Customer</div>
                    </button>
                    {filteredCustomers.length === 0 ? (
                      <div className="px-3 py-4 text-center text-[11px] text-subtle">No customers found</div>
                    ) : (
                      filteredCustomers.map(customer => (
                        <button
                          key={customer.id}
                          onClick={() => handleSelectCustomer(customer)}
                          className="w-full px-3 py-2 flex items-center gap-2 hover:bg-[var(--input-bg)] transition-colors text-left"
                        >
                          <div className="w-6 h-6 rounded-full bg-[var(--primary)] flex items-center justify-center text-[9px] font-extrabold text-white flex-shrink-0">
                            {customer.name.split(' ').map(n => n[0]).join('')}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="text-[11px] font-semibold text-[var(--text)] truncate">{customer.name}</div>
                            <div className="text-[9px] text-subtle truncate">{customer.phone}</div>
                          </div>
                          <span className={`inline-flex px-1.5 py-0.5 rounded text-[8px] font-bold flex-shrink-0 ${tierBadge[customer.tier]}`}>
                            ★ {customer.tier}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* SUCCESS */}
        {payView === 'success' && (
          <div className="flex-1 flex flex-col items-center justify-center gap-3.5 p-6 text-center">
            <div className="w-17 h-17 rounded-full bg-[var(--success-soft)] border-2 border-[var(--success)] flex items-center justify-center text-[var(--success)]">
              <IconCheck size={32} />
            </div>
            <div className="text-xl font-extrabold text-[var(--success)]">Payment Successful!</div>
            <div className="text-[30px] font-extrabold text-[var(--text)] tabular-nums">₦{total.toFixed(2)}</div>
            {completedSaleData?.orderNumber && (
              <div className="text-[11px] text-subtle">
                Order <span className="font-mono text-muted">{completedSaleData.orderNumber}</span>
              </div>
            )}
            {selectedCustomer && (
              <div className="text-[12px] text-muted">
                Purchase recorded for <span className="text-[var(--text)] font-semibold">{selectedCustomer.name}</span>
              </div>
            )}
            <button
              onClick={() => {
                const opened = printReceipt({
                  storeName: store?.name,
                  orderNumber: completedSaleData?.orderNumber,
                  customerName: selectedCustomer?.name,
                  staffName: completedSaleData?.staffName,
                  paymentMethod: completedSaleData?.paymentMethod,
                  lines: cart.map((item) => ({
                    name: item.name,
                    quantity: item.qty,
                    unitPrice: item.price,
                    totalPrice: item.price * item.qty,
                  })),
                  subtotal,
                  tax,
                  taxRate,
                  taxIncluded,
                  discount: discountAmount,
                  discountRate: discountEnabled && canDiscount ? discountRate : 0,
                  total,
                });
                if (!opened) toast.error('Pop-up blocked — allow pop-ups to print the receipt');
              }}
              className="btn btn-secondary flex items-center gap-2"
            >
              <IconPrinter size={14} /> Print Receipt
            </button>
          </div>
        )}

        {/* PAYMENT METHODS */}
        {payView === 'methods' && (
          <>
            <div className="flex-1 overflow-y-auto p-2.5 flex flex-col gap-1.5">
              {cart.length === 0 && (
                <div className="flex-1 flex flex-col items-center justify-center gap-2.5 text-subtle py-10 text-center">
                  <div className="text-[36px]">🛒</div>
                  <div className="text-[13px] font-semibold">Cart is empty</div>
                  <div className="text-xs">Tap a product to add it</div>
                </div>
              )}
              {cart.map(item => (
                <div key={item.id} className="flex items-center gap-2.5 p-2.5 bg-[var(--surface-2)] border border-[var(--border)] hover:border-[var(--border-strong)] rounded-lg transition-all">
                  <button
                    onClick={() => handleProductInfo(item)}
                    className="w-7 h-7 rounded flex items-center justify-center text-subtle hover:text-[var(--primary)] hover:bg-[var(--primary-soft)] transition-all flex-shrink-0"
                    title="View Product Info"
                  >
                    <IconInfo size={13} />
                  </button>
                  {item.image ? (
                    <div className="h-9 w-9 flex-shrink-0 rounded-lg overflow-hidden bg-[var(--input-bg)]">
                      <img src={item.image} alt={item.name} className="h-full w-full object-cover" />
                    </div>
                  ) : (
                    <div className="text-[20px] flex-shrink-0">📦</div>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-bold text-[var(--text)] truncate">{item.name}</div>
                    <div className="font-mono text-[10px] text-subtle mt-px">{item.sku} · ₦{item.price.toFixed(2)} ea</div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button onClick={() => updateQty(item.id, -1)} className="w-7 h-7 rounded-md border border-[var(--border-strong)] bg-[var(--input-bg)] text-muted hover:bg-[var(--primary-soft)] hover:border-[color-mix(in_srgb,var(--primary)_35%,transparent)] hover:text-[var(--primary)] flex items-center justify-center transition-all active:scale-90">
                      <IconMinus size={10} />
                    </button>
                    <span className="text-[13px] font-extrabold text-[var(--text)] min-w-[18px] text-center tabular-nums">{item.qty}</span>
                    <button onClick={() => updateQty(item.id, 1)} className="w-7 h-7 rounded-md border border-[var(--border-strong)] bg-[var(--input-bg)] text-muted hover:bg-[var(--primary-soft)] hover:border-[color-mix(in_srgb,var(--primary)_35%,transparent)] hover:text-[var(--primary)] flex items-center justify-center transition-all active:scale-90">
                      <IconPlus size={10} />
                    </button>
                  </div>
                  <div className="text-[13px] font-extrabold text-[var(--text)] min-w-[50px] text-right tabular-nums">₦{(item.price * item.qty).toFixed(2)}</div>
                  <button onClick={() => removeItem(item.id)} className="w-6 h-6 rounded-md flex items-center justify-center text-subtle hover:text-[var(--danger)] transition-all flex-shrink-0">
                    <IconX size={11} />
                  </button>
                </div>
              ))}
            </div>

            <div className="p-3.5 border-t border-[var(--border)] bg-[var(--surface-2)] flex-shrink-0">
              <div className="flex flex-col gap-1 mb-3">
                <div className="flex justify-between text-xs text-muted">
                  <span>Subtotal</span><span className="tabular-nums">₦{subtotal.toFixed(2)}</span>
                </div>
                <div className="flex justify-between items-center text-xs text-muted">
                  <span className="flex items-center gap-1.5">
                    Tax ({taxRate.toFixed(2)}%){taxIncluded ? ' · included' : ''}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={taxEnabled || !canDiscount}
                      disabled={!canDiscount}
                      onClick={() => setTaxEnabled(v => !v)}
                      title={!canDiscount ? 'Manager approval required to waive tax' : taxEnabled ? 'Turn tax off for this sale' : 'Turn tax on for this sale'}
                      className={`w-8 h-4 rounded-full transition-all relative flex-shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${taxEnabled || !canDiscount ? 'bg-[var(--success)]' : 'bg-[var(--border-strong)]'}`}
                    >
                      <span className={`absolute top-0.5 w-3 h-3 rounded-full bg-white shadow transition-all ${taxEnabled || !canDiscount ? 'left-4' : 'left-0.5'}`} />
                    </button>
                  </span>
                  <span className="tabular-nums">₦{tax.toFixed(2)}</span>
                </div>
                {discountRate > 0 && (
                  <div className="flex justify-between items-center text-xs text-muted">
                    <span className="flex items-center gap-1.5">
                      Discount ({discountRate.toFixed(2)}%)
                      <button
                        type="button"
                        role="switch"
                        aria-checked={discountEnabled && canDiscount}
                        disabled={!canDiscount}
                        onClick={() => setDiscountEnabled(v => !v)}
                        title={!canDiscount ? 'Manager approval required to apply a discount' : discountEnabled ? 'Remove the discount from this sale' : 'Apply the discount to this sale'}
                        className={`w-8 h-4 rounded-full transition-all relative flex-shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${discountEnabled && canDiscount ? 'bg-[var(--warning)]' : 'bg-[var(--border-strong)]'}`}
                      >
                        <span className={`absolute top-0.5 w-3 h-3 rounded-full bg-white shadow transition-all ${discountEnabled && canDiscount ? 'left-4' : 'left-0.5'}`} />
                      </button>
                    </span>
                    <span className={`tabular-nums ${discountEnabled && canDiscount ? 'text-[var(--warning)]' : ''}`}>
                      {discountEnabled && canDiscount ? `-₦${discountAmount.toFixed(2)}` : '₦0.00'}
                    </span>
                  </div>
                )}
                <div className="h-px bg-[var(--input-bg)] my-1" />
                <div className="flex justify-between text-[22px] font-extrabold text-[var(--text)]">
                  <span>Total</span><span className="tabular-nums">₦{total.toFixed(2)}</span>
                </div>
                {selectedCustomer && (
                  <div className="flex justify-between text-[10px] text-[var(--primary)] mt-1">
                    <span>Customer linked</span><span>{selectedCustomer.tier} member</span>
                  </div>
                )}
              </div>
              
              {!canDiscount && (
                <div className="mb-2 text-[11px] text-subtle">
                  Manager approval required to apply a discount or waive tax.
                </div>
              )}
              <SectionBar title="Payment" className="mb-2" />
              <div className="grid grid-cols-2 gap-2 mb-2">
                {cashEnabled && (
                  <button
                    disabled={cart.length === 0}
                    onClick={() => setPayView('cash')}
                    className="h-14 flex flex-col items-center justify-center gap-1 bg-[var(--input-bg)] border border-[var(--border-strong)] hover:bg-[var(--input-bg)] hover:border-[color-mix(in_srgb,var(--success)_35%,transparent)] disabled:opacity-40 disabled:cursor-not-allowed rounded-xl transition-all"
                  >
                    <span className="text-lg">💵</span>
                    <span className="text-[11px] font-bold text-muted">Cash</span>
                  </button>
                )}
                {transferEnabled && (
                  <button
                    disabled={cart.length === 0}
                    onClick={() => setPayView('transfer')}
                    className="h-14 flex flex-col items-center justify-center gap-1 bg-[var(--input-bg)] border border-[var(--border-strong)] hover:bg-[var(--input-bg)] hover:border-[color-mix(in_srgb,var(--primary)_35%,transparent)] disabled:opacity-40 disabled:cursor-not-allowed rounded-xl transition-all"
                  >
                    <span className="text-lg">🏦</span>
                    <span className="text-[11px] font-bold text-muted">Transfer</span>
                  </button>
                )}
                {posEnabled && (
                  <button
                    disabled={cart.length === 0}
                    onClick={() => setPayView('pos')}
                    className="h-14 flex flex-col items-center justify-center gap-1 bg-[var(--input-bg)] border border-[var(--border-strong)] hover:bg-[var(--input-bg)] hover:border-[color-mix(in_srgb,var(--warning)_35%,transparent)] disabled:opacity-40 disabled:cursor-not-allowed rounded-xl transition-all"
                  >
                    <span className="text-lg">💳</span>
                    <span className="text-[11px] font-bold text-muted">POS Machine</span>
                  </button>
                )}
                <button
                  disabled={cart.length === 0 || availableMethods < 2}
                  onClick={() => setPayView('split')}
                  title={availableMethods < 2 ? 'Split payment needs at least two enabled methods' : undefined}
                  className="h-14 flex flex-col items-center justify-center gap-1 bg-[var(--primary-soft)] border border-[color-mix(in_srgb,var(--primary)_35%,transparent)] hover:bg-[var(--primary-soft)] hover:border-[var(--primary)] disabled:opacity-40 disabled:cursor-not-allowed rounded-xl transition-all"
                >
                    <span className="text-lg"><IconRefresh size={16} className="text-[var(--primary)]" /></span>
                  <span className="text-[10px] font-bold text-[var(--primary)]">Split Payment</span>
                </button>
              </div>
              {availableMethods === 0 && (
                <div className="mb-2 px-3 py-2 bg-[var(--warning-soft)] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-lg text-[11px] text-[var(--warning)]">
                  All payment methods are disabled. Enable at least one in Settings → Payment Methods.
                </div>
              )}
              <button
                disabled={cart.length === 0}
                onClick={handlePrintReceipt}
                title="Print a pro-forma receipt for the open cart"
                className="w-full h-9 flex items-center justify-center gap-1.5 bg-transparent border border-[var(--border)] text-muted hover:text-[var(--text)] hover:border-[var(--border-strong)] disabled:opacity-40 disabled:cursor-not-allowed rounded-xl text-xs font-semibold transition-all"
              >
                <IconPrinter size={12} /> Print Receipt
              </button>
            </div>
          </>
        )}

        {/* CASH PAYMENT */}
        {payView === 'cash' && (
          <div className="flex-1 flex flex-col p-3.5 gap-2.5 overflow-y-auto">
            <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-3 text-center">
              <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-0.5">Amount Due</div>
              <div className="text-[30px] font-extrabold text-[var(--text)] tabular-nums">₦{total.toFixed(2)}</div>
            </div>
            <div className="bg-[var(--success-soft)] border border-[color-mix(in_srgb,var(--success)_35%,transparent)] rounded-xl p-2.5 text-center">
              <div className="text-[10px] text-[var(--success)] font-bold uppercase tracking-widest mb-0.5">Cash Received</div>
              <div className="text-[26px] font-extrabold text-[var(--success)] tabular-nums min-h-[34px]">₦{cashInput || '0'}</div>
            </div>
            {cashNum > 0 && (
              <div className={`rounded-xl p-2.5 text-center border ${change >= 0 ? 'bg-[var(--success-soft)] border-[color-mix(in_srgb,var(--success)_35%,transparent)]' : 'bg-[var(--danger-soft)] border-[color-mix(in_srgb,var(--danger)_35%,transparent)]'}`}>
                <div className={`text-[10px] font-bold uppercase tracking-widest mb-0.5 ${change >= 0 ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>
                  {change >= 0 ? 'Change Due' : 'Insufficient'}
                </div>
                <div className={`text-[22px] font-extrabold tabular-nums ${change >= 0 ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>
                  ₦{Math.abs(change).toFixed(2)}
                </div>
              </div>
            )}
            <div className="grid grid-cols-3 gap-1.5">
              <button
                onClick={() => setCashInput(total.toFixed(2))}
                className="h-9 bg-[var(--primary-soft)] border border-[color-mix(in_srgb,var(--primary)_35%,transparent)] text-[var(--primary)] hover:bg-[var(--primary-soft)] rounded-lg text-[13px] font-semibold transition-all"
              >
                Exact
              </button>
              {[500, 1000, 2000, 5000, 10000].map(v => (
                <button key={v} onClick={() => setCashInput(String(v))} className="h-9 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:bg-[var(--input-bg)] hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all">
                  ₦{v.toLocaleString()}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {['1','2','3','4','5','6','7','8','9','.','0','DEL'].map(k => (
                <button
                  key={k}
                  onClick={() => handleNumPad(k)}
                  className={`h-11 rounded-xl text-[18px] font-bold transition-all active:scale-90 ${
                    k === 'DEL'
                      ? 'bg-[var(--danger-soft)] border border-[color-mix(in_srgb,var(--danger)_30%,transparent)] text-[var(--danger)] text-xs'
                      : 'bg-[var(--surface-2)] border border-[var(--border)] text-[var(--text)] hover:bg-[var(--input-bg)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  {k}
                </button>
              ))}
            </div>
            <button
              disabled={!canComplete}
              onClick={processPayment}
              className="w-full h-11 flex items-center justify-center gap-2 bg-[var(--success)] hover:bg-[var(--success)] disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold rounded-xl text-sm transition-all"
            >
              <IconCheck size={15} /> Complete Sale
            </button>
          </div>
        )}

        {/* TRANSFER PAYMENT */}
        {payView === 'transfer' && (
          <div className="flex-1 flex flex-col p-3.5 gap-4">
            <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-3 text-center">
              <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-0.5">Amount Due</div>
              <div className="text-[30px] font-extrabold text-[var(--text)] tabular-nums">₦{total.toFixed(2)}</div>
            </div>
            
            <div>
              <div className="text-[10px] font-bold uppercase tracking-widest text-subtle mb-2">Select Bank</div>
              <div className="grid grid-cols-2 gap-2">
                {BANKS.filter(b => payConfig?.transfer[b.id] ?? true).map(bank => (
                  <button
                    key={bank.id}
                    onClick={() => setSelectedBank(bank.id)}
                    className={`h-16 flex flex-col items-center justify-center gap-2 rounded-xl border transition-all ${
                      selectedBank === bank.id
                        ? 'bg-[var(--primary-soft)] border-[var(--primary)] text-[var(--primary)]'
                        : 'bg-[var(--surface-2)] border-[var(--border-strong)] text-muted hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <span className="text-2xl">🏦</span>
                    <span className="text-[11px] font-bold">{bankLabels[bank.id]}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 flex flex-col items-center justify-center gap-3 bg-[var(--surface-2)] border-2 border-dashed border-[var(--border-strong)] rounded-xl p-4 text-center">
              <div className="w-14 h-14 rounded-full bg-[var(--primary-soft)] flex items-center justify-center text-[var(--primary)]">
                <IconRefresh size={24} />
              </div>
              <div className="text-[13px] font-bold text-[var(--text)]">
                {selectedBank ? `${bankLabels[selectedBank]} Transfer` : 'Select a Bank'}
              </div>
              <div className="text-xs text-subtle">
                {selectedBank ? 'Show this amount to customer for transfer' : 'Choose a bank above'}
              </div>
            </div>

            <button
              disabled={!canComplete}
              onClick={processPayment}
              className="w-full h-11 flex items-center justify-center gap-2 bg-[var(--success)] hover:bg-[var(--success)] disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold rounded-xl text-sm transition-all"
            >
              <IconCheck size={15} /> Complete Sale
            </button>
          </div>
        )}

        {/* POS MACHINE PAYMENT */}
        {payView === 'pos' && (
          <div className="flex-1 flex flex-col p-3.5 gap-4">
            <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-3 text-center">
              <div className="text-[10px] text-subtle font-bold uppercase tracking-widest mb-0.5">Amount Due</div>
              <div className="text-[30px] font-extrabold text-[var(--text)] tabular-nums">₦{total.toFixed(2)}</div>
            </div>
            
            <div>
              <div className="text-[10px] font-bold uppercase tracking-widest text-subtle mb-2">Select POS Machine</div>
              <div className="grid grid-cols-2 gap-2">
                {(payConfig?.pos?.terminals?.filter((t) => t.enabled) ?? POS_MACHINES.map((m) => ({ id: m.id, name: m.name, enabled: true, type: 'other' }))).map((pos) => (
                  <div key={pos.id} className="relative">
                    <button
                      onClick={() => setSelectedPOS(pos.id)}
                      className={`w-full h-16 flex flex-col items-center justify-center gap-2 rounded-xl border transition-all ${
                        selectedPOS === pos.id
                          ? 'bg-[var(--warning-soft)] border-[var(--warning)] text-[var(--warning)]'
                          : 'bg-[var(--surface-2)] border-[var(--border-strong)] text-muted hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <span className="text-2xl">💳</span>
                      <span className="text-[11px] font-bold truncate max-w-full px-2">{pos.name || posLabels[pos.id as keyof typeof posLabels] || pos.id}</span>
                    </button>
                    {payConfig && canManageSettings && (
                      <button
                        type="button"
                        onClick={() => removePosMachine(pos.id)}
                        title="Remove this POS machine"
                        className="absolute top-1 right-1 w-5 h-5 flex items-center justify-center rounded-md text-subtle hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-all"
                      >
                        <IconX size={11} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="flex-1 flex flex-col items-center justify-center gap-3 bg-[var(--surface-2)] border-2 border-dashed border-[var(--border-strong)] rounded-xl p-4 text-center">
              <div className="w-14 h-14 rounded-full bg-[var(--warning-soft)] flex items-center justify-center text-[var(--warning)]">
                <IconCreditCard size={24} />
              </div>
              <div className="text-[13px] font-bold text-[var(--text)]">
                {selectedPOS
                  ? (payConfig?.pos?.terminals?.find((t) => t.id === selectedPOS)?.name || posLabels[selectedPOS as keyof typeof posLabels] || selectedPOS)
                  : 'Select POS Machine'}
              </div>
              <div className="text-xs text-subtle">
                {selectedPOS ? 'Ready to process card payment' : 'Choose a POS machine above'}
              </div>
            </div>

            <button
              disabled={!canComplete}
              onClick={processPayment}
              className="w-full h-11 flex items-center justify-center gap-2 bg-[var(--success)] hover:bg-[var(--success)] disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold rounded-xl text-sm transition-all"
            >
              <IconCheck size={15} /> Complete Sale
            </button>
          </div>
        )}

        {/* SPLIT PAYMENT */}
        {payView === 'split' && (
          <div className="flex-1 flex flex-col p-3.5 gap-3 overflow-y-auto">
            <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-3">
              <div className="flex justify-between items-center mb-2">
                <span className="text-[10px] text-subtle font-bold uppercase tracking-widest">Total Due</span>
                <span className="text-[18px] font-extrabold text-[var(--text)] tabular-nums">₦{total.toFixed(2)}</span>
              </div>
              <div className="flex justify-between items-center mb-2">
                <span className="text-[10px] text-[var(--success)] font-bold uppercase tracking-widest">Paid</span>
                <span className="text-[14px] font-extrabold text-[var(--success)] tabular-nums">₦{splitTotalPaid.toFixed(2)}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-[10px] text-[var(--warning)] font-bold uppercase tracking-widest">Remaining</span>
                <span className={`text-[16px] font-extrabold tabular-nums ${splitRemaining > 0 ? 'text-[var(--warning)]' : 'text-[var(--success)]'}`}>
                  ₦{Math.abs(splitRemaining).toFixed(2)}
                </span>
              </div>
            </div>

            {splitPayments.length > 0 && (
              <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl overflow-hidden">
                <div className="px-3 py-2 border-b border-[var(--border)]">
                  <span className="text-[10px] font-bold uppercase tracking-widest text-subtle">Payments</span>
                </div>
                {splitPayments.map(payment => (
                  <div key={payment.id} className="px-3 py-2.5 flex items-center justify-between border-b border-[var(--border)] last:border-0">
                    <div className="flex items-center gap-2">
                      <span className="text-base">{methodIcons[payment.method]}</span>
                      <div>
                        <div className="text-[12px] font-semibold text-[var(--text)] capitalize">{payment.method}</div>
                        <div className="text-[10px] text-subtle">
                          {payment.method === 'transfer' && payment.bank && bankLabels[payment.bank]}
                          {payment.method === 'pos' && payment.posMachine && posLabels[payment.posMachine]}
                          {payment.method === 'cash' && 'Cash'}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-extrabold text-[var(--success)]">₦{payment.amount.toFixed(2)}</span>
                      <button
                        onClick={() => removeSplitPayment(payment.id)}
                        className="w-5 h-5 rounded flex items-center justify-center text-subtle hover:text-[var(--danger)] transition-all"
                      >
                        <IconX size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {splitRemaining > 0 && (
              <>
                <div>
                  <div className="text-[10px] font-bold uppercase tracking-widest text-subtle mb-2">Add Payment Method</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      onClick={() => setSplitPaymentType('cash')}
                      className={`h-14 flex flex-col items-center justify-center gap-1 bg-[var(--input-bg)] border transition-all ${
                        splitPaymentType === 'cash' ? 'border-[var(--success)]' : 'border-[var(--border-strong)] hover:border-[color-mix(in_srgb,var(--success)_35%,transparent)]'
                      } rounded-lg`}
                    >
                      <span className="text-lg">💵</span>
                      <span className="text-[9px] font-bold text-muted">Cash</span>
                    </button>
                    <button
                      onClick={() => setSplitPaymentType('transfer')}
                      className={`h-14 flex flex-col items-center justify-center gap-1 bg-[var(--input-bg)] border transition-all ${
                        splitPaymentType === 'transfer' ? 'border-[var(--primary)]' : 'border-[var(--border-strong)] hover:border-[color-mix(in_srgb,var(--primary)_35%,transparent)]'
                      } rounded-lg`}
                    >
                      <span className="text-lg">🏦</span>
                      <span className="text-[9px] font-bold text-muted">Transfer</span>
                    </button>
                    <button
                      onClick={() => setSplitPaymentType('pos')}
                      className={`h-14 flex flex-col items-center justify-center gap-1 bg-[var(--input-bg)] border transition-all ${
                        splitPaymentType === 'pos' ? 'border-[var(--warning)]' : 'border-[var(--border-strong)] hover:border-[color-mix(in_srgb,var(--warning)_35%,transparent)]'
                      } rounded-lg`}
                    >
                      <span className="text-lg">💳</span>
                      <span className="text-[9px] font-bold text-muted">POS</span>
                    </button>
                  </div>
                </div>

                {splitPaymentType === 'cash' && (
                  <>
                    <div className="bg-[var(--success-soft)] border border-[color-mix(in_srgb,var(--success)_35%,transparent)] rounded-xl p-2.5 text-center">
                      <div className="text-[10px] text-[var(--success)] font-bold uppercase tracking-widest mb-0.5">Enter Cash Amount</div>
                      <div className="text-[22px] font-extrabold text-[var(--success)] tabular-nums min-h-[28px]">₦{splitCashInput || '0'}</div>
                    </div>

                    <div className="grid grid-cols-4 gap-1">
                      {['1','2','3','4','5','6','7','8','9','.','0','DEL'].map(k => (
                        <button
                          key={k}
                          onClick={() => handleSplitNumPad(k)}
                          className={`h-10 rounded-lg text-[16px] font-bold transition-all active:scale-95 ${
                            k === 'DEL'
                              ? 'bg-[var(--danger-soft)] border border-[color-mix(in_srgb,var(--danger)_30%,transparent)] text-[var(--danger)] text-xs'
                              : 'bg-[var(--surface-2)] border border-[var(--border)] text-[var(--text)] hover:bg-[var(--input-bg)]'
                          }`}
                        >
                          {k}
                        </button>
                      ))}
                    </div>

                    <button
                      onClick={() => {
                        const amount = parseFloat(splitCashInput) || 0;
                        if (amount > 0 && amount <= splitRemaining) {
                          addSplitPayment('cash', amount);
                        } else if (amount > splitRemaining) {
                          addSplitPayment('cash', splitRemaining);
                        }
                      }}
                      disabled={!splitCashInput || parseFloat(splitCashInput) <= 0}
                      className="w-full h-11 flex items-center justify-center gap-2 bg-[var(--success)] hover:bg-[var(--success)] disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold rounded-xl text-sm transition-all"
                    >
                      Add Cash Payment
                    </button>
                  </>
                )}

                {splitPaymentType === 'transfer' && (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => addSplitPayment('transfer', splitRemaining, 'gtb')}
                      className="h-16 flex flex-col items-center justify-center gap-1 bg-[var(--input-bg)] border border-[var(--border-strong)] hover:border-[var(--primary)] rounded-xl transition-all"
                    >
                      <span className="text-2xl">🏦</span>
                      <span className="text-[11px] font-bold text-[var(--text)]">GTBank</span>
                      <span className="text-[10px] font-bold text-[var(--primary)]">₦{splitRemaining.toFixed(2)}</span>
                    </button>
                    <button
                      onClick={() => addSplitPayment('transfer', splitRemaining, 'firstbank')}
                      className="h-16 flex flex-col items-center justify-center gap-1 bg-[var(--input-bg)] border border-[var(--border-strong)] hover:border-[var(--primary)] rounded-xl transition-all"
                    >
                      <span className="text-2xl">🏦</span>
                      <span className="text-[11px] font-bold text-[var(--text)]">FirstBank</span>
                      <span className="text-[10px] font-bold text-[var(--primary)]">₦{splitRemaining.toFixed(2)}</span>
                    </button>
                  </div>
                )}

                {splitPaymentType === 'pos' && (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => addSplitPayment('pos', splitRemaining, undefined, 'gtb_pos')}
                      className="h-16 flex flex-col items-center justify-center gap-1 bg-[var(--input-bg)] border border-[var(--border-strong)] hover:border-[var(--warning)] rounded-xl transition-all"
                    >
                      <span className="text-2xl">💳</span>
                      <span className="text-[11px] font-bold text-[var(--text)]">GTBank POS</span>
                      <span className="text-[10px] font-bold text-[var(--warning)]">₦{splitRemaining.toFixed(2)}</span>
                    </button>
                    <button
                      onClick={() => addSplitPayment('pos', splitRemaining, undefined, 'firstbank_pos')}
                      className="h-16 flex flex-col items-center justify-center gap-1 bg-[var(--input-bg)] border border-[var(--border-strong)] hover:border-[var(--warning)] rounded-xl transition-all"
                    >
                      <span className="text-2xl">💳</span>
                      <span className="text-[11px] font-bold text-[var(--text)]">FirstBank POS</span>
                      <span className="text-[10px] font-bold text-[var(--warning)]">₦{splitRemaining.toFixed(2)}</span>
                    </button>
                  </div>
                )}
              </>
            )}

            <button
              disabled={!canComplete}
              onClick={processPayment}
              className="w-full h-11 flex items-center justify-center gap-2 bg-[var(--success)] hover:bg-[var(--success)] disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold rounded-xl text-sm transition-all"
            >
              <IconCheck size={15} /> Complete Sale
            </button>
          </div>
        )}
      </div>

      {/* Product Info Panel */}
      <ProductInfoPanel
        isOpen={isProductPanelOpen}
        onClose={() => setIsProductPanelOpen(false)}
        product={selectedProduct}
        onAddToCart={handleAddToCart}
      />

      {/* Add Customer Modal */}
      <AddCustomerModal
        isOpen={isAddCustomerOpen}
        onClose={() => setIsAddCustomerOpen(false)}
        onAdd={handleAddCustomer}
      />

      {/* Staff Selection Modal */}
      <StaffSelectionModal
        isOpen={isStaffModalOpen}
        onClose={() => setIsStaffModalOpen(false)}
        onSelect={handleStaffSelect}
        staffList={staffList}
      />

      {/* Receipt Modal — keyed per sale so its state (email, sent) starts fresh */}
      <ReceiptModal
        key={completedSaleData?.orderNumber ?? 'receipt'}
        isOpen={isReceiptModalOpen}
        onClose={handleReceiptClose}
        customer={selectedCustomer}
        cart={cart}
        total={total}
        tax={tax}
        subtotal={subtotal}
        discount={discountAmount}
        discountRate={discountEnabled && canDiscount ? discountRate : 0}
        taxRate={taxRate}
        taxIncluded={taxIncluded}
        paymentMethod={completedSaleData?.paymentMethod || ''}
        staffName={completedSaleData?.staffName || ''}
        orderNumber={completedSaleData?.orderNumber}
      />
    </div>
  );
}
