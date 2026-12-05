'use client';
import { useState, useMemo, useRef, useEffect } from 'react';
import toast from 'react-hot-toast';
import {
  IconSearch, IconScan, IconTrash, IconPlus, IconMinus,
  IconPrinter, IconCheck, IconX, IconInfo, IconUser, IconChevronDown,
  IconXCircle, IconCreditCard, IconPOS, IconReceipt, IconLock,
  IconDollar, IconRefresh, IconHistory, IconStore,
} from '@/components/ui/Icons';
import { ProductInfoPanel } from './ProductInfoPanel';
import { LocationSwitcher } from './LocationSwitcher';
import { AddCustomerModal } from './AddCustomerModal';
import { StaffSelectionModal } from './StaffSelectionModal';
import { ReceiptModal } from './ReceiptModal';
import {
  Product, CartItem, Customer, PaymentMethod, SplitPayment, TransferBank, PosTerminalConfig,
  getEnabledBanks, getEnabledTerminals, normalizePaymentMethods,
} from './types';
import { Staff } from '@/components/staff/types';
import {
  useProducts, useCategories, useCustomers, useCreateCustomer, useStaff, useCreateOrder, useActiveBranch,
  useStore,
  getProductCategoryId, getProductCategoryName,
} from '@/lib/hooks';
import { useCan } from '@/lib/auth/can';
import { useAuthStore } from '@/store/authStore';
import { printReceipt } from '@/lib/utils/printReceipt';
import { formatMoney } from '@/lib/utils/currency';

type PayView = 'methods' | 'cash' | 'transfer' | 'pos' | 'split' | 'success';

/**
 * One editable split-payment line. `amount` stays a string while the cashier
 * types (so "1500." and an empty field are representable); it is parsed and
 * validated in kobo before the sale can complete. Bank/terminal names are
 * snapshotted alongside their ids so the completed sale label stays truthful
 * even if Settings change afterwards.
 */
interface SplitLine extends Omit<SplitPayment, 'amount'> {
  amount: string;
}

/**
 * A parked (held) sale. Held sales live only on this till (localStorage):
 * the shop can park a customer's cart, serve the next person, then recall
 * it. Only product ids + quantities are stored — prices and stock are
 * re-read from the live catalogue on recall, so a held sale can never
 * resurrect a stale price or sell stock that has since gone.
 */
interface HeldSale {
  id: string;
  createdAt: number;
  branchId: string | null;
  branchName: string | null;
  customer: { id: string; name: string; tier: Customer['tier']; phone?: string } | null;
  items: { productId: string; name: string; qty: number }[];
  taxEnabled: boolean;
  discountEnabled: boolean;
}

const HELD_SALES_KEY = 'pos-held-sales-v1';

function loadHeldSales(): HeldSale[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(HELD_SALES_KEY);
    const parsed = raw ? (JSON.parse(raw) as HeldSale[]) : [];
    return Array.isArray(parsed) ? parsed.filter((h) => h && Array.isArray(h.items)) : [];
  } catch {
    return [];
  }
}

const tierBadge: Record<string, string> = {
  platinum: 'bg-[var(--reg-indigo-soft,var(--primary-soft))] text-[var(--reg-indigo,var(--primary))]',
  gold: 'bg-[var(--reg-amber-soft,var(--warning-soft))] text-[var(--reg-amber,var(--warning))]',
  silver: 'bg-[var(--input-bg)] text-muted',
  bronze: 'bg-[var(--reg-amber-soft,var(--warning-soft))] text-[var(--reg-amber,var(--warning))]',
};

const methodMeta: Record<PaymentMethod, { label: string; Icon: typeof IconDollar }> = {
  cash: { label: 'Cash', Icon: IconDollar },
  transfer: { label: 'Transfer', Icon: IconRefresh },
  pos: { label: 'POS Machine', Icon: IconCreditCard },
};

/** Pastel tile palette for products without an image (initials, never emoji). */
const TILE_PALETTE: { bg: string; fg: string }[] = [
  { bg: 'rgba(16,185,129,0.16)', fg: '#059669' },
  { bg: 'rgba(99,102,241,0.16)', fg: '#6366f1' },
  { bg: 'rgba(245,158,11,0.18)', fg: '#d97706' },
  { bg: 'rgba(14,165,233,0.16)', fg: '#0284c7' },
  { bg: 'rgba(236,72,153,0.14)', fg: '#db2777' },
  { bg: 'rgba(20,184,166,0.16)', fg: '#0d9488' },
  { bg: 'rgba(168,85,247,0.15)', fg: '#9333ea' },
  { bg: 'rgba(249,115,22,0.16)', fg: '#ea580c' },
];

function tileFor(seed: string) {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return TILE_PALETTE[hash % TILE_PALETTE.length];
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('') || '?';
}

/** Money is sent with at most 2 decimals to avoid float noise in the schema. */
const round2 = (value: number) => Math.round(value * 100) / 100;
/** Split validation runs in kobo so 0.1 + 0.2 style float noise can't pass/fail a sale. */
const toKobo = (value: number) => Math.round(value * 100);

const ALL_CATEGORIES = 'all';

let splitLineSeq = 0;
const newSplitLine = (method: PaymentMethod, amount = ''): SplitLine => ({
  id: `split-${Date.now()}-${++splitLineSeq}`,
  method,
  amount,
});

const parseAmount = (raw: string) => {
  const value = parseFloat(raw);
  return Number.isFinite(value) ? value : 0;
};

/** Keep amount fields to a plain money shape: digits, one dot, 2 decimals. */
const sanitiseAmountInput = (raw: string) => {
  const cleaned = raw.replace(/[^\d.]/g, '');
  const [whole, ...rest] = cleaned.split('.');
  const decimals = rest.join('').slice(0, 2);
  return rest.length > 0 ? `${whole.slice(0, 9)}.${decimals}` : whole.slice(0, 9);
};

interface SplitValidation {
  valid: boolean;
  errors: string[];
  /** Sum of every line amount, including a cash overpayment. */
  paid: number;
  /** Still owed before the sale can complete (never negative). */
  remaining: number;
  /** Cash overpayment to hand back, when the final cash line overpays. */
  change: number;
}

/**
 * Split-payment rule (also stated in the UI):
 *  - every line amount must be more than ₦0;
 *  - transfer lines must name a configured bank, POS lines a configured terminal;
 *  - lines are checked in order against the balance still remaining, so
 *    duplicate lines to the same bank/terminal are SUMMED — two ₦4,000
 *    transfers against a ₦5,000 balance fail on the second line, they cannot
 *    each pass against the full remaining amount;
 *  - transfer/POS lines may never exceed the remaining balance (no change can
 *    be given on them);
 *  - only a cash line, and only as the final line, may overpay — the excess
 *    is the change due. A cash overpayment with lines after it is rejected so
 *    later transfer/POS lines can't quietly ride on money already settled.
 */
function validateSplit(
  lines: SplitLine[],
  total: number,
  enabledBanks: TransferBank[],
  enabledTerminals: PosTerminalConfig[],
): SplitValidation {
  const errors: string[] = [];
  const totalKobo = toKobo(total);
  let paidKobo = 0;
  let changeKobo = 0;

  if (lines.length === 0) errors.push('Add at least one payment line.');

  lines.forEach((line, index) => {
    const amount = parseAmount(line.amount);
    const amountKobo = toKobo(amount);
    const remainingBeforeKobo = totalKobo - paidKobo;
    const label = `Line ${index + 1} (${methodMeta[line.method].label})`;

    if (amountKobo <= 0) {
      errors.push(`${label}: enter an amount greater than ₦0.`);
    }
    if (line.method === 'transfer') {
      if (!line.bankId) errors.push(`${label}: choose the bank the customer transferred to.`);
      else if (!enabledBanks.some((b) => b.id === line.bankId)) {
        errors.push(`${label}: that bank is no longer available — choose another.`);
      }
    }
    if (line.method === 'pos') {
      if (!line.terminalId) errors.push(`${label}: choose the POS terminal used.`);
      else if (!enabledTerminals.some((t) => t.id === line.terminalId)) {
        errors.push(`${label}: that terminal is no longer available — choose another.`);
      }
    }

    if (amountKobo > 0 && remainingBeforeKobo <= 0) {
      errors.push(`${label}: the sale is already fully paid — remove this line.`);
    } else if (amountKobo > remainingBeforeKobo && remainingBeforeKobo > 0) {
      if (line.method !== 'cash') {
        errors.push(
          `${label}: ${formatMoney(amount)} is more than the ${formatMoney(remainingBeforeKobo / 100)} still remaining. ` +
            'Transfer/POS lines can never exceed the remaining balance.',
        );
      } else if (index !== lines.length - 1) {
        errors.push(
          `${label}: cash can only overpay (for change) as the final line — move it last or reduce it to the remaining balance.`,
        );
      } else {
        changeKobo = amountKobo - remainingBeforeKobo;
      }
    }
    paidKobo += amountKobo;
  });

  const remainingKobo = Math.max(totalKobo - paidKobo, 0);
  if (lines.length > 0 && remainingKobo > 0) {
    errors.push(`${formatMoney(remainingKobo / 100)} is still remaining — the split lines must cover the full total.`);
  }

  return {
    valid: errors.length === 0 && remainingKobo === 0,
    errors,
    paid: paidKobo / 100,
    remaining: remainingKobo / 100,
    change: changeKobo / 100,
  };
}

/** "Split: Cash ₦2,000.00 + Transfer (Access Bank) ₦3,000.00 + POS (Front Desk) ₦1,500.00" */
function splitPaymentLabel(lines: SplitLine[], change: number) {
  const parts = lines.map((line) => {
    const amount = formatMoney(parseAmount(line.amount));
    if (line.method === 'cash') return `Cash ${amount}`;
    if (line.method === 'transfer') return `Transfer (${line.bankName ?? 'bank'}) ${amount}`;
    return `POS (${line.terminalName ?? 'terminal'}) ${amount}`;
  });
  return `Split: ${parts.join(' + ')}${change > 0 ? ` · Change ${formatMoney(change)}` : ''}`;
}

export function POSTerminalScreen() {
  // The terminal sells from one shelf at a time: `stock` comes back scoped to
  // the selected location, so a product that was never sent to a branch shows
  // as out of stock there instead of leaking the head office's count.
  const { activeBranch } = useActiveBranch();
  const user = useAuthStore((s) => s.user);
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
  // Only staff who work at the till's location (plus admins, who the backend
  // always includes). Without this, a cashier based at another branch could
  // ring up a sale here, and their orders would be attributed to the wrong
  // stock. `branchId` is sanitised inside the hook, so the "All Locations"
  // selection falls back to everyone.
  const { data: staffList = [] } = useStaff({
    status: 'active',
    branchId: activeBranch?.id,
    limit: 1000,
  });
  const { data: store, isLoading: isLoadingStore } = useStore();
  const { has } = useCan();
  // Discounts and waiving tax need manager approval (enforced server-side too).
  const canDiscount = has('pos:discount');
  const createOrder = useCreateOrder();
  const createCustomer = useCreateCustomer();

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
  const [isMobileCartOpen, setIsMobileCartOpen] = useState(false);
  const [heldSales, setHeldSales] = useState<HeldSale[]>(loadHeldSales);
  const [isHeldOpen, setIsHeldOpen] = useState(false);

  // Persist held sales on this till only; a refresh must not lose a parked cart.
  useEffect(() => {
    try {
      window.localStorage.setItem(HELD_SALES_KEY, JSON.stringify(heldSales));
    } catch {
      // Storage full/blocked: held sales still work for this session.
    }
  }, [heldSales]);

  // Single transfer/POS selection — ids of configured banks/terminals only.
  const [selectedBankId, setSelectedBankId] = useState<string | null>(null);
  const [selectedTerminalId, setSelectedTerminalId] = useState<string | null>(null);
  const selectedBank = enabledBanks.find((b) => b.id === selectedBankId) ?? null;
  const selectedTerminal = enabledTerminals.find((t) => t.id === selectedTerminalId) ?? null;

  // Split payment lines (editable amounts for every method, incl. transfer/POS).
  const [splitLines, setSplitLines] = useState<SplitLine[]>([]);

  // Staff & Receipt
  const [isStaffModalOpen, setIsStaffModalOpen] = useState(false);
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState(false);
  const [completedSaleData, setCompletedSaleData] = useState<{
    orderNumber: string;
    paymentMethod: string;
    staffName: string;
  } | null>(null);

  // Out-of-stock products stay visible (greyed, not addable) so the cashier
  // can answer "do you have X?" without wondering where it went.
  const filtered = products.filter((p: Product) =>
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
    setSplitLines([]);
    setSelectedBankId(null);
    setSelectedTerminalId(null);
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

  const split = useMemo(
    () => validateSplit(splitLines, total, enabledBanks, enabledTerminals),
    [splitLines, total, enabledBanks, enabledTerminals],
  );

  const handleNumPad = (val: string) => {
    if (val === 'DEL') { setCashInput(p => p.slice(0, -1)); return; }
    if (val === '.' && cashInput.includes('.')) return;
    if (cashInput.length >= 10) return;
    setCashInput(p => p + val);
  };

  const canComplete =
    payView === 'cash' ? cashNum >= total
    : payView === 'transfer' ? selectedBank !== null
    : payView === 'pos' ? selectedTerminal !== null
    : payView === 'split' ? split.valid
    : false;

  const checkoutOpen = payView === 'cash' || payView === 'transfer' || payView === 'pos' || payView === 'split';

  /** Charge opens checkout on the first usable method; tabs switch from there. */
  const openCheckout = () => {
    if (cart.length === 0) return;
    if (availableMethods === 0) {
      toast.error('No payment method is usable — configure one in Settings → Payment Methods');
      return;
    }
    setIsMobileCartOpen(false);
    setPayView(cashEnabled ? 'cash' : transferEnabled ? 'transfer' : 'pos');
  };

  const processPayment = () => {
    if (cart.length === 0) {
      toast.error('Add at least one product before completing a sale');
      return;
    }
    if (payView === 'split' && !split.valid) {
      toast.error(split.errors[0] ?? 'Check the split payment lines');
      return;
    }
    if (!canComplete) return;
    setIsStaffModalOpen(true);
  };

  /** Human-readable summary of whichever payment mix is active. */
  const buildPaymentLabel = () => {
    if (payView === 'cash') return change > 0 ? `Cash · Change ${formatMoney(change)}` : 'Cash';
    if (payView === 'transfer' && selectedBank) return `Transfer (${selectedBank.bankName})`;
    if (payView === 'pos' && selectedTerminal) return `POS (${selectedTerminal.name})`;
    if (payView === 'split') return splitPaymentLabel(splitLines, split.change);
    return 'Cash';
  };

  const handleStaffSelect = async (staff: Staff) => {
    setIsStaffModalOpen(false);

    // Round the totals before sending: money stored as 6.0000000001 in Mongo
    // would fail the schema's min checks downstream and skew reports.
    const orderSubtotal = round2(subtotal);
    const orderTax = round2(tax);
    const orderTotal = round2(total);
    const paymentLabel = buildPaymentLabel();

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
        paymentMethod: paymentLabel,
        staffId: staff.id,
        customerId: selectedCustomer?.id,
        branchId: activeBranch?.id,
      });

      setCompletedSaleData({
        orderNumber: order.orderNumber,
        paymentMethod: paymentLabel,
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

  // Barcode scanner: USB/wireless wedge scanners behave like a keyboard that
  // types the digits and presses Enter. Resolve against the loaded catalog so
  // no extra round-trip is needed, then surface the full product details.
  const handleScan = () => {
    const code = scanValue.trim();
    if (!code) {
      scanRef.current?.focus();
      return;
    }
    const match = products.find(p => p.barcode === code && p.isActive !== false);
    if (match && match.stock > 0) {
      setScanValue('');
      setScanError(null);
      handleProductInfo(match);
    } else if (match) {
      setScanError(`${match.name} is out of stock at this location`);
      scanRef.current?.focus();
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
    setSelectedBankId(null);
    setSelectedTerminalId(null);
    // Split lines are kept: going back to check the cart shouldn't lose the
    // amounts the cashier already keyed in.
  };

  const openSplit = () => {
    if (splitLines.length === 0) {
      const firstMethod: PaymentMethod = cashEnabled ? 'cash' : transferEnabled ? 'transfer' : 'pos';
      setSplitLines([newSplitLine(firstMethod)]);
    }
    setPayView('split');
  };

  const updateSplitLine = (id: string, patch: Partial<SplitLine>) =>
    setSplitLines(prev => prev.map(l => (l.id === id ? { ...l, ...patch } : l)));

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
      .filter(l => l.id !== line.id)
      .reduce((sum, l) => sum + toKobo(parseAmount(l.amount)), 0);
    const remainingKobo = Math.max(toKobo(total) - othersKobo, 0);
    updateSplitLine(line.id, { amount: (remainingKobo / 100).toFixed(2) });
  };

  /** Park the open cart so the next customer can be served. */
  const holdSale = () => {
    if (cart.length === 0) return;
    const held: HeldSale = {
      id: `held-${Date.now()}`,
      createdAt: Date.now(),
      branchId: activeBranch?.id ?? null,
      branchName: activeBranch?.name ?? null,
      customer: selectedCustomer
        ? { id: selectedCustomer.id, name: selectedCustomer.name, tier: selectedCustomer.tier, phone: selectedCustomer.phone }
        : null,
      items: cart.map((item) => ({ productId: item.id, name: item.name, qty: item.qty })),
      taxEnabled,
      discountEnabled,
    };
    setHeldSales((prev) => [held, ...prev]);
    clearCart();
    setIsMobileCartOpen(false);
    toast.success('Sale held — recall it from Held sales');
  };

  /**
   * Recall a held sale into an empty cart. Items are re-resolved against
   * the live catalogue at this branch: anything since sold out is dropped
   * and quantities are capped at stock on hand, with the cashier told.
   */
  const recallHeld = (held: HeldSale) => {
    if (cart.length > 0) {
      toast.error('Clear or hold the current cart before recalling a held sale');
      return;
    }
    if (held.branchId && activeBranch && held.branchId !== activeBranch.id) {
      toast.error(`That sale was held at ${held.branchName ?? 'another branch'} — switch location to recall it`);
      return;
    }
    const restored: CartItem[] = [];
    const problems: string[] = [];
    for (const line of held.items) {
      const product = products.find((p) => p.id === line.productId && p.isActive !== false);
      if (!product || product.stock <= 0) {
        problems.push(`${line.name} (out of stock)`);
        continue;
      }
      if (line.qty > product.stock) problems.push(`${line.name} (only ${product.stock} left)`);
      restored.push({ ...product, qty: Math.min(line.qty, product.stock) });
    }
    if (restored.length === 0) {
      toast.error('Nothing in that held sale is in stock at this location');
      return;
    }
    setCart(restored);
    setTaxEnabled(held.taxEnabled);
    setDiscountEnabled(held.discountEnabled);
    if (held.customer) {
      const live = customers.find((c) => c.id === held.customer!.id);
      setSelectedCustomer(live ?? (held.customer as unknown as Customer));
    } else {
      setSelectedCustomer(null);
    }
    setHeldSales((prev) => prev.filter((h) => h.id !== held.id));
    setIsHeldOpen(false);
    if (problems.length > 0) toast.error(`Recalled with changes: ${problems.join(', ')}`);
    else toast.success('Held sale recalled');
  };

  const deleteHeld = (id: string) => setHeldSales((prev) => prev.filter((h) => h.id !== id));

  const heldTotal = (held: HeldSale) =>
    held.items.reduce((sum, line) => {
      const product = products.find((p) => p.id === line.productId);
      return sum + (product ? product.price * line.qty : 0);
    }, 0);

  const completeButton = (
    <button
      disabled={!canComplete}
      onClick={processPayment}
      className="reg-charge w-full h-14 px-5 flex items-center justify-between gap-3 disabled:opacity-40 disabled:cursor-not-allowed font-extrabold text-[16px] flex-shrink-0"
    >
      <span className="flex items-center gap-2"><IconLock size={16} /> Complete Sale</span>
      <span className="tabular-nums">{formatMoney(total)}</span>
    </button>
  );

  const paymentWarnings = (['cash', 'transfer', 'pos'] as PaymentMethod[])
    .map((method) => methodBlockReason(method))
    .filter((reason): reason is string => !!reason && !isLoadingStore);

  return (
    <div className="pos-register flex flex-col gap-3 lg:h-[calc(100dvh-104px)]">
      {/* ── Register header: real branch, cashier and tax — nothing invented ── */}
      <header className="reg-card flex flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-3 flex-shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-11 h-11 rounded-2xl flex items-center justify-center flex-shrink-0 bg-[var(--reg-emerald,var(--success))] text-[var(--reg-on-emerald,#fff)]">
            <IconPOS size={22} />
          </span>
          <div className="min-w-0">
            <div className="text-[17px] leading-tight font-extrabold text-[var(--text)] truncate">
              {store?.name ?? 'Point of Sale'}
            </div>
            <div className="text-[12px] text-muted truncate">
              Cashier: {user?.name ?? 'Signed-in staff'}
              {user?.roleName ?? user?.role ? ` · ${(user?.roleName ?? user?.role ?? '').replace('_', ' ')}` : ''}
            </div>
          </div>
        </div>

        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-bold bg-[var(--reg-emerald-soft,var(--success-soft))] text-[var(--reg-emerald-text,var(--success))]">
          <span className="w-2 h-2 rounded-full bg-[var(--reg-emerald,var(--success))]" aria-hidden="true" />
          {activeBranch ? `${activeBranch.name} · Open` : 'Register open'}
        </span>

        <div className="flex items-center gap-2 ml-auto flex-wrap">
          <span className="px-3 py-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-2)] text-[12px] font-bold text-muted tabular-nums" title="Tax rate from Settings">
            Tax {taxRate.toFixed(2)}%{taxIncluded ? ' incl.' : ''}
          </span>
          <span className="px-3 py-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-2)] text-[12px] font-bold text-muted" title="Store currency">
            ₦ NGN
          </span>
          <button
            onClick={() => setIsHeldOpen(true)}
            className="relative h-10 px-3.5 flex items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--card)] text-[13px] font-bold text-[var(--text)] hover:border-[var(--reg-emerald,var(--success))] transition-all"
          >
            <IconHistory size={16} /> Held
            {heldSales.length > 0 && (
              <span className="min-w-[20px] h-5 px-1 rounded-full bg-[var(--reg-emerald,var(--success))] text-[var(--reg-on-emerald,#fff)] text-[11px] font-extrabold flex items-center justify-center">
                {heldSales.length}
              </span>
            )}
          </button>
          <div className="w-[210px] max-w-full">
            <LocationSwitcher locked={cart.length > 0} />
          </div>
        </div>
        {cart.length > 0 && (
          <div className="w-full text-[11px] text-subtle -mt-1">
            Location is locked while a sale is open — clear or hold the cart to switch branch.
          </div>
        )}
      </header>

      <div className="flex-1 min-h-0 flex gap-4 items-stretch">
        {/* ── Catalogue ── */}
        <section className="flex-1 min-w-0 flex flex-col gap-3" aria-label="Product catalogue">
          <div className="flex gap-2.5 items-start flex-wrap sm:flex-nowrap">
            <div className="relative flex-1 min-w-[220px]">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
                <IconSearch size={19} />
              </span>
              <input
                className="reg-input w-full h-14 pl-12 pr-10 rounded-2xl text-[15px]"
                placeholder="Search product name, SKU, or barcode…"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
              {search && (
                <button
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-subtle hover:text-[var(--text)]"
                >
                  <IconX size={15} />
                </button>
              )}
            </div>
            <div className="relative flex-shrink-0 w-full sm:w-[280px]">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
                    <IconScan size={18} />
                  </span>
                  <input
                    ref={scanRef}
                    className={`reg-input w-full h-14 pl-11 pr-3 rounded-2xl text-[14px] ${scanError ? '!border-[var(--danger)]' : ''}`}
                    placeholder="Scan barcode + Enter"
                    value={scanValue}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={e => { setScanValue(e.target.value); setScanError(null); }}
                    onKeyDown={e => { if (e.key === 'Enter') handleScan(); }}
                  />
                </div>
                <button
                  onClick={handleScan}
                  title="Scan / look up barcode"
                  aria-label="Scan barcode"
                  className="h-14 w-14 flex-shrink-0 rounded-2xl flex items-center justify-center text-white bg-[var(--reg-indigo,#6366f1)] hover:opacity-90 active:scale-95 transition-all"
                >
                  <IconScan size={22} />
                </button>
              </div>
              {scanError && (
                <div className="absolute top-full mt-1 left-0 right-0 text-[11px] font-semibold text-[var(--danger)]">{scanError}</div>
              )}
            </div>
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1 flex-shrink-0 reg-scroll" role="tablist" aria-label="Categories">
            {[{ id: ALL_CATEGORIES, name: 'All products' }, ...categories].map(cat => (
              <button
                key={cat.id}
                role="tab"
                aria-selected={activeCat === cat.id}
                onClick={() => setActiveCat(cat.id)}
                className={`reg-category px-4 h-11 text-[13.5px] font-bold whitespace-nowrap ${activeCat === cat.id ? 'reg-category-active' : ''}`}
              >
                {cat.name}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto reg-scroll grid grid-cols-[repeat(auto-fill,minmax(185px,1fr))] gap-3 content-start pr-1 pb-24 lg:pb-2 min-h-[320px]">
            {isLoadingProducts && <div className="col-span-full text-center py-14 text-subtle text-sm">Loading products…</div>}
            {filtered.map(p => {
              const inCart = cart.find(c => c.id === p.id);
              const outOfStock = p.stock <= 0;
              const lowStock = !outOfStock && p.stock <= (p.lowStockThreshold ?? 10);
              const atLimit = !!inCart && inCart.qty >= p.stock;
              const tile = tileFor(p.id);
              return (
                <div key={p.id} className="relative group">
                  {inCart && (
                    <div className="absolute -top-2 -right-2 z-20 min-w-[26px] h-[26px] px-1.5 rounded-full bg-[var(--reg-emerald,var(--success))] text-[var(--reg-on-emerald,#fff)] text-[12px] font-extrabold flex items-center justify-center shadow-md" aria-label={`${inCart.qty} in cart`}>
                      {inCart.qty}
                    </div>
                  )}
                  <button
                    onClick={() => addItem(p)}
                    disabled={outOfStock}
                    title={outOfStock ? `${p.name} is out of stock at this location` : `Add ${p.name} to cart`}
                    className={`reg-card group w-full h-full text-left p-4 flex flex-col gap-2.5 transition-all ${
                      outOfStock
                        ? 'opacity-55 cursor-not-allowed'
                        : 'hover:border-[var(--reg-emerald,var(--success))] hover:shadow-[var(--shadow-md)] hover:-translate-y-px active:scale-[0.99] cursor-pointer'
                    } ${inCart ? '!border-[var(--reg-emerald,var(--success))]' : ''}`}
                  >
                    <span className="flex items-start justify-between gap-2 w-full">
                      {p.image ? (
                        <span className="h-12 w-12 rounded-[14px] overflow-hidden flex-shrink-0 bg-[var(--input-bg)]">
                          <img src={p.image} alt="" className="h-full w-full object-cover" />
                        </span>
                      ) : (
                        <span
                          className="h-12 w-12 rounded-[14px] flex-shrink-0 flex items-center justify-center text-[16px] font-extrabold"
                          style={{ backgroundColor: tile.bg, color: tile.fg }}
                          aria-hidden="true"
                        >
                          {initials(p.name)}
                        </span>
                      )}
                      <span className={`reg-pill ${outOfStock ? 'reg-stock-out' : lowStock ? 'reg-stock-low' : 'reg-stock-ok'}`}>
                        {outOfStock ? 'OUT OF STOCK' : lowStock ? `LOW (${p.stock})` : `${p.stock} LEFT`}
                      </span>
                    </span>
                    <span className="w-full">
                      <span className="block text-[10px] font-bold uppercase tracking-[0.14em] text-subtle truncate">
                        {p.sku || getProductCategoryName(p)}
                      </span>
                      <span className="block text-[15.5px] leading-snug font-semibold text-[var(--text)] line-clamp-2 min-h-[42px] mt-0.5">
                        {p.name}
                      </span>
                    </span>
                    <span className="w-full h-px bg-[var(--border)]" />
                    <span className="w-full flex items-center justify-between gap-2 mt-auto">
                      <span className="text-[17px] font-extrabold text-[var(--reg-emerald-text,var(--success))] tabular-nums">
                        {formatMoney(p.price)}
                      </span>
                      <span className={`reg-plus ${outOfStock ? 'opacity-40' : ''}`} aria-hidden="true">
                        <IconPlus size={18} />
                      </span>
                    </span>
                    {atLimit && !outOfStock && (
                      <span className="text-[10.5px] font-bold text-[var(--reg-amber,var(--warning))]">All {p.stock} in cart</span>
                    )}
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); handleProductInfo(p); }}
                    className="absolute bottom-3 left-3 z-10 w-7 h-7 rounded-lg bg-[var(--card)]/90 border border-[var(--border)] text-subtle hover:text-[var(--reg-emerald-text,var(--success))] flex items-center justify-center transition-all opacity-0 group-hover:opacity-100 focus:opacity-100 max-lg:opacity-70"
                    title="View product info"
                    aria-label={`View info for ${p.name}`}
                  >
                    <IconInfo size={13} />
                  </button>
                </div>
              );
            })}
            {!isLoadingProducts && !filtered.length && (
              <div className="col-span-full reg-card text-center py-14 px-6">
                <div className="mx-auto w-14 h-14 rounded-full bg-[var(--reg-emerald-soft,var(--success-soft))] text-[var(--reg-emerald-text,var(--success))] flex items-center justify-center mb-3">
                  <IconSearch size={24} />
                </div>
                <div className="text-[15px] font-bold text-[var(--text)]">No products match</div>
                <div className="text-[13px] text-muted mt-1">Try a different search or category.</div>
              </div>
            )}
          </div>
        </section>

        {/* ── Cart panel (desktop column; slide-over sheet on small screens) ── */}
        {isMobileCartOpen && (
          <button
            aria-label="Close cart"
            onClick={() => setIsMobileCartOpen(false)}
            className="fixed inset-0 z-40 bg-[var(--overlay)] lg:hidden"
          />
        )}
        <aside
          aria-label="Current order"
          className={`reg-card flex-col overflow-hidden flex-shrink-0 w-[430px] max-w-[94vw] ${
            isMobileCartOpen
              ? 'flex fixed inset-y-0 right-0 z-50 rounded-none'
              : 'hidden lg:flex'
          }`}
        >
          <div className="flex items-center gap-2.5 px-5 pt-4 pb-3 flex-shrink-0">
            <h2 className="text-[19px] font-extrabold text-[var(--text)]">Current Order</h2>
            <span className="min-w-[24px] h-6 px-1.5 rounded-full bg-[var(--reg-emerald,var(--success))] text-[var(--reg-on-emerald,#fff)] text-[12px] font-extrabold flex items-center justify-center">
              {totalItems}
            </span>
            {activeBranch && <span className="text-[12px] text-subtle truncate">{activeBranch.name}</span>}
            <div className="ml-auto flex gap-1.5">
              {cart.length > 0 && payView === 'methods' && (
                <button
                  onClick={clearCart}
                  aria-label="Clear cart"
                  title="Clear cart"
                  className="w-10 h-10 rounded-xl flex items-center justify-center text-[var(--danger)] bg-[var(--danger-soft)] hover:opacity-80 transition-all"
                >
                  <IconTrash size={17} />
                </button>
              )}
              <button
                onClick={() => setIsMobileCartOpen(false)}
                aria-label="Close cart"
                className="w-10 h-10 rounded-xl flex items-center justify-center text-muted border border-[var(--border)] lg:hidden"
              >
                <IconX size={17} />
              </button>
            </div>
          </div>

          {/* Customer selector card */}
          <div className="px-4 pb-3 flex-shrink-0">
            {selectedCustomer ? (
              <div className="flex items-center gap-3 p-3 rounded-2xl border border-[var(--reg-emerald,var(--success))] bg-[var(--reg-emerald-soft,var(--success-soft))]">
                <span className="w-10 h-10 rounded-xl bg-[var(--reg-emerald,var(--success))] text-[var(--reg-on-emerald,#fff)] flex items-center justify-center text-[13px] font-extrabold flex-shrink-0">
                  {initials(selectedCustomer.name)}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-[14.5px] font-bold text-[var(--text)] truncate">{selectedCustomer.name}</span>
                  <span className={`inline-flex px-1.5 py-0.5 rounded-full text-[9.5px] font-extrabold uppercase tracking-wider ${tierBadge[selectedCustomer.tier] ?? tierBadge.bronze}`}>
                    {selectedCustomer.tier} member
                  </span>
                </span>
                <button
                  onClick={() => setSelectedCustomer(null)}
                  aria-label="Remove customer from sale"
                  className="w-9 h-9 rounded-lg flex items-center justify-center text-subtle hover:text-[var(--danger)] transition-all"
                >
                  <IconXCircle size={18} />
                </button>
              </div>
            ) : (
              <div className="relative">
                <button
                  onClick={() => setIsCustomerDropdownOpen(!isCustomerDropdownOpen)}
                  className="w-full h-[52px] px-3.5 rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] flex items-center gap-3 hover:border-[var(--reg-emerald,var(--success))] transition-all text-left"
                >
                  <span className="w-9 h-9 rounded-xl bg-[var(--reg-emerald-soft,var(--success-soft))] text-[var(--reg-emerald-text,var(--success))] flex items-center justify-center flex-shrink-0">
                    <IconUser size={17} />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[14px] font-bold text-[var(--text)]">Walk-in customer</span>
                    <span className="block text-[11.5px] text-subtle">Tap to attach a customer (optional)</span>
                  </span>
                  <IconChevronDown size={16} />
                </button>
                {isCustomerDropdownOpen && (
                  <div className="absolute top-full left-0 right-0 mt-2 reg-card shadow-[var(--shadow-lg)] z-50 overflow-hidden">
                    <div className="p-2.5 border-b border-[var(--border)]">
                      <input
                        className="reg-input w-full h-11 px-3.5 rounded-xl text-[14px]"
                        placeholder="Search by name or phone…"
                        value={customerSearch}
                        onChange={e => setCustomerSearch(e.target.value)}
                        autoFocus
                      />
                    </div>
                    <div className="max-h-64 overflow-y-auto reg-scroll">
                      <button
                        onClick={() => { setIsAddCustomerOpen(true); setIsCustomerDropdownOpen(false); }}
                        className="w-full px-3.5 py-3 flex items-center gap-3 hover:bg-[var(--reg-emerald-soft,var(--success-soft))] transition-colors text-left border-b border-[var(--border)]"
                      >
                        <span className="w-8 h-8 rounded-full bg-[var(--reg-emerald-soft,var(--success-soft))] text-[var(--reg-emerald-text,var(--success))] flex items-center justify-center">
                          <IconPlus size={15} />
                        </span>
                        <span className="text-[14px] font-bold text-[var(--reg-emerald-text,var(--success))]">Add new customer</span>
                      </button>
                      {filteredCustomers.length === 0 ? (
                        <div className="px-3 py-5 text-center text-[13px] text-subtle">No customers found</div>
                      ) : (
                        filteredCustomers.map(customer => (
                          <button
                            key={customer.id}
                            onClick={() => handleSelectCustomer(customer)}
                            className="w-full px-3.5 py-3 flex items-center gap-3 hover:bg-[var(--input-bg)] transition-colors text-left"
                          >
                            <span className="w-8 h-8 rounded-full bg-[var(--reg-emerald,var(--success))] text-[var(--reg-on-emerald,#fff)] flex items-center justify-center text-[11px] font-extrabold flex-shrink-0">
                              {initials(customer.name)}
                            </span>
                            <span className="flex-1 min-w-0">
                              <span className="block text-[14px] font-semibold text-[var(--text)] truncate">{customer.name}</span>
                              <span className="block text-[11.5px] text-subtle truncate">{customer.phone}</span>
                            </span>
                            <span className={`inline-flex px-1.5 py-0.5 rounded-full text-[9.5px] font-extrabold uppercase tracking-wider flex-shrink-0 ${tierBadge[customer.tier] ?? tierBadge.bronze}`}>
                              {customer.tier}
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

          {payView === 'success' ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3.5 p-6 text-center overflow-y-auto reg-scroll">
              <div className="w-[72px] h-[72px] rounded-full bg-[var(--reg-emerald-soft,var(--success-soft))] border-2 border-[var(--reg-emerald,var(--success))] flex items-center justify-center text-[var(--reg-emerald-text,var(--success))]">
                <IconCheck size={34} />
              </div>
              <div className="text-[22px] font-extrabold text-[var(--reg-emerald-text,var(--success))]">Payment Successful!</div>
              <div className="text-[36px] leading-none font-extrabold text-[var(--text)] tabular-nums">{formatMoney(total)}</div>
              {completedSaleData?.paymentMethod && (
                <div className="text-[13px] text-muted max-w-full break-words">{completedSaleData.paymentMethod}</div>
              )}
              {completedSaleData?.orderNumber && (
                <div className="text-[12px] text-subtle">
                  Order <span className="font-mono text-muted">{completedSaleData.orderNumber}</span>
                </div>
              )}
              {selectedCustomer && (
                <div className="text-[13px] text-muted">
                  Purchase recorded for <span className="text-[var(--text)] font-semibold">{selectedCustomer.name}</span>
                </div>
              )}
              <div className="flex gap-2 flex-wrap justify-center">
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
                  className="h-12 px-4 flex items-center gap-2 rounded-[14px] border border-[var(--border-strong)] bg-[var(--card)] text-[14px] font-bold text-[var(--text)] hover:border-[var(--reg-emerald,var(--success))] transition-all"
                >
                  <IconPrinter size={16} /> Print Receipt
                </button>
                <button onClick={handleReceiptClose} className="reg-charge h-12 px-5 font-extrabold text-[14px]">
                  New Sale
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Cart lines */}
              <div className="flex-1 overflow-y-auto reg-scroll px-4 flex flex-col gap-2 min-h-0">
                {cart.length === 0 && (
                  <div className="flex-1 flex flex-col items-center justify-center gap-2.5 py-12 text-center">
                    <div className="w-16 h-16 rounded-full bg-[var(--reg-emerald-soft,var(--success-soft))] text-[var(--reg-emerald-text,var(--success))] flex items-center justify-center">
                      <IconReceipt size={28} />
                    </div>
                    <div className="text-[16px] font-extrabold text-[var(--text)]">Cart is empty</div>
                    <div className="text-[13px] text-muted max-w-[260px]">
                      Tap a product, search the catalogue, or scan a barcode to start a sale.
                    </div>
                    {heldSales.length > 0 && (
                      <button
                        onClick={() => setIsHeldOpen(true)}
                        className="mt-1 h-11 px-4 rounded-xl border border-[var(--border-strong)] text-[13px] font-bold text-[var(--text)] hover:border-[var(--reg-emerald,var(--success))] transition-all"
                      >
                        Recall a held sale ({heldSales.length})
                      </button>
                    )}
                  </div>
                )}
                {cart.map(item => {
                  const tile = tileFor(item.id);
                  return (
                    <div key={item.id} className="flex items-center gap-3 p-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-2)]">
                      {item.image ? (
                        <div className="h-12 w-12 flex-shrink-0 rounded-[14px] overflow-hidden bg-[var(--input-bg)]">
                          <img src={item.image} alt="" className="h-full w-full object-cover" />
                        </div>
                      ) : (
                        <div
                          className="h-12 w-12 flex-shrink-0 rounded-[14px] flex items-center justify-center text-[15px] font-extrabold"
                          style={{ backgroundColor: tile.bg, color: tile.fg }}
                          aria-hidden="true"
                        >
                          {initials(item.name)}
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="text-[14.5px] font-bold text-[var(--text)] truncate">{item.name}</div>
                        <div className="text-[11.5px] text-subtle tabular-nums">
                          {formatMoney(item.price)} each{item.sku ? ` · ${item.sku}` : ''}
                        </div>
                        <div className="reg-stepper mt-2 w-fit">
                          <button onClick={() => updateQty(item.id, -1)} aria-label={`Decrease quantity of ${item.name}`}>
                            <IconMinus size={13} />
                          </button>
                          <span className="min-w-[30px] text-center text-[15px] font-extrabold text-[var(--text)] tabular-nums">{item.qty}</span>
                          <button onClick={() => updateQty(item.id, 1)} aria-label={`Increase quantity of ${item.name}`}>
                            <IconPlus size={13} />
                          </button>
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-2 flex-shrink-0">
                        <div className="text-[15.5px] font-extrabold text-[var(--text)] tabular-nums">{formatMoney(item.price * item.qty)}</div>
                        <button
                          onClick={() => removeItem(item.id)}
                          aria-label={`Remove ${item.name} from cart`}
                          className="w-9 h-9 rounded-lg flex items-center justify-center text-subtle hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-all"
                        >
                          <IconTrash size={15} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Action row: Hold / Discount / Clear — all real */}
              <div className="grid grid-cols-3 gap-2 px-4 pt-3 flex-shrink-0">
                <button
                  disabled={cart.length === 0}
                  onClick={holdSale}
                  title="Park this sale and serve the next customer"
                  className="h-11 rounded-xl border border-[var(--border-strong)] bg-[var(--card)] text-[13px] font-bold text-[var(--text)] hover:border-[var(--reg-emerald,var(--success))] disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                >
                  Hold
                </button>
                <button
                  disabled={cart.length === 0 || discountRate <= 0 || !canDiscount}
                  onClick={() => setDiscountEnabled(v => !v)}
                  aria-pressed={discountEnabled && canDiscount}
                  title={
                    discountRate <= 0
                      ? 'No store discount is set in Settings'
                      : !canDiscount
                        ? 'Manager approval required to apply a discount'
                        : discountEnabled ? 'Remove the discount from this sale' : 'Apply the discount to this sale'
                  }
                  className={`h-11 rounded-xl border text-[13px] font-bold disabled:opacity-40 disabled:cursor-not-allowed transition-all ${
                    discountEnabled && canDiscount
                      ? 'border-[var(--reg-amber,var(--warning))] bg-[var(--reg-amber-soft,var(--warning-soft))] text-[var(--reg-amber,var(--warning))]'
                      : 'border-[var(--border-strong)] bg-[var(--card)] text-[var(--text)] hover:border-[var(--reg-amber,var(--warning))]'
                  }`}
                >
                  Discount{discountRate > 0 ? ` ${discountRate.toFixed(0)}%` : ''}
                </button>
                <button
                  disabled={cart.length === 0}
                  onClick={clearCart}
                  className="h-11 rounded-xl border border-[var(--border-strong)] bg-[var(--card)] text-[13px] font-bold text-[var(--danger)] hover:bg-[var(--danger-soft)] disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                >
                  Clear
                </button>
              </div>

              {/* Totals + Charge, anchored at the bottom of the cart column */}
              <div className="p-4 pt-3 flex-shrink-0">
                <div className="flex flex-col gap-1.5 mb-3.5">
                  <div className="flex justify-between text-[13.5px] text-muted">
                    <span>Subtotal</span><span className="tabular-nums font-semibold">{formatMoney(subtotal)}</span>
                  </div>
                  {discountEnabled && canDiscount && discountAmount > 0 && (
                    <div className="flex justify-between text-[13.5px] text-[var(--reg-amber,var(--warning))]">
                      <span>Discount ({discountRate.toFixed(2)}%)</span>
                      <span className="tabular-nums font-semibold">-{formatMoney(discountAmount)}</span>
                    </div>
                  )}
                  <div className="flex justify-between items-center text-[13.5px] text-muted">
                    <span className="flex items-center gap-2">
                      Tax ({taxRate.toFixed(2)}%){taxIncluded ? ' · included' : ''}
                      <button
                        type="button"
                        role="switch"
                        aria-checked={taxEnabled || !canDiscount}
                        aria-label="Charge tax on this sale"
                        disabled={!canDiscount}
                        onClick={() => setTaxEnabled(v => !v)}
                        title={!canDiscount ? 'Manager approval required to waive tax' : taxEnabled ? 'Turn tax off for this sale' : 'Turn tax on for this sale'}
                        className={`w-10 h-[22px] rounded-full transition-all relative flex-shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${taxEnabled || !canDiscount ? 'bg-[var(--reg-emerald,var(--success))]' : 'bg-[var(--border-strong)]'}`}
                      >
                        <span className={`absolute top-[3px] w-4 h-4 rounded-full bg-white shadow transition-all ${taxEnabled || !canDiscount ? 'left-[21px]' : 'left-[3px]'}`} />
                      </button>
                    </span>
                    <span className="tabular-nums font-semibold">{formatMoney(tax)}</span>
                  </div>
                  <div className="h-px bg-[var(--border)] my-1.5" />
                  <div className="flex justify-between items-baseline">
                    <span className="text-[16px] font-extrabold text-[var(--text)]">Grand Total</span>
                    <span className="text-[30px] leading-none font-extrabold text-[var(--text)] tabular-nums">{formatMoney(total)}</span>
                  </div>
                  {!canDiscount && cart.length > 0 && (
                    <div className="text-[11px] text-subtle">
                      Manager approval is required to apply a discount or waive tax.
                    </div>
                  )}
                </div>

                {availableMethods === 0 && !isLoadingStore && cart.length > 0 && (
                  <div className="mb-2.5 px-3.5 py-2.5 bg-[var(--danger-soft)] border border-[color-mix(in_srgb,var(--danger)_25%,transparent)] rounded-xl text-[12px] font-semibold text-[var(--danger)]">
                    No payment method is usable at this till. Configure at least one in Settings → Payment Methods.
                  </div>
                )}

                <button
                  disabled={cart.length === 0}
                  onClick={openCheckout}
                  className="reg-charge w-full h-14 px-5 flex items-center justify-between gap-3 disabled:opacity-40 disabled:cursor-not-allowed font-extrabold text-[17px]"
                >
                  <span>Charge</span>
                  <span className="tabular-nums">{formatMoney(total)}</span>
                </button>
                <button
                  disabled={cart.length === 0}
                  onClick={handlePrintReceipt}
                  title="Print a pro-forma receipt for the open cart"
                  className="w-full h-10 mt-2 flex items-center justify-center gap-1.5 text-muted hover:text-[var(--text)] disabled:opacity-40 disabled:cursor-not-allowed rounded-xl text-[13px] font-semibold transition-all"
                >
                  <IconReceipt size={14} /> Print pro-forma receipt
                </button>
              </div>
            </>
          )}
        </aside>
      </div>

      {/* Mobile cart bar — catalogue stays usable, cart is one tap away */}
      {payView === 'methods' && (
        <button
          onClick={() => setIsMobileCartOpen(true)}
          className="reg-charge fixed left-4 right-4 bottom-[84px] z-30 h-14 px-5 flex items-center justify-between font-extrabold text-[16px] lg:hidden shadow-[var(--shadow-lg)]"
        >
          <span>View cart · {totalItems} item{totalItems !== 1 ? 's' : ''}</span>
          <span className="tabular-nums">{formatMoney(total)}</span>
        </button>
      )}

      {/* ── Checkout modal ── */}
      {checkoutOpen && (
        <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Checkout">
          <button aria-label="Close checkout" onClick={goBack} className="absolute inset-0 bg-[var(--overlay)] backdrop-blur-[2px]" />
          <div className="reg-card reg-modal-in relative w-full max-w-[660px] max-h-[94dvh] flex flex-col overflow-hidden rounded-t-[22px] sm:rounded-[22px]">
            <div className="px-5 pt-4 pb-3 flex-shrink-0 border-b border-[var(--border)]">
              <div className="flex items-center gap-3">
                <h2 className="text-[19px] font-extrabold text-[var(--text)]">Checkout</h2>
                <ol className="hidden sm:flex items-center gap-1.5 text-[11px] font-bold text-subtle" aria-label="Sale progress">
                  <li className="text-[var(--reg-emerald-text,var(--success))]">Items ✓</li>
                  <li aria-hidden="true">→</li>
                  <li className="text-[var(--text)]">Payment</li>
                  <li aria-hidden="true">→</li>
                  <li>Staff PIN</li>
                  <li aria-hidden="true">→</li>
                  <li>Receipt</li>
                </ol>
                <button
                  onClick={goBack}
                  aria-label="Back to cart"
                  className="ml-auto w-10 h-10 rounded-xl flex items-center justify-center text-muted border border-[var(--border)] hover:text-[var(--text)] transition-all"
                >
                  <IconX size={17} />
                </button>
              </div>
              <div className="mt-3 rounded-2xl bg-[var(--reg-emerald-soft,var(--success-soft))] px-4 py-3 flex items-end justify-between gap-3">
                <div>
                  <div className="text-[10.5px] font-extrabold uppercase tracking-[0.14em] text-[var(--reg-emerald-text,var(--success))]">Total due</div>
                  <div className="text-[12px] text-muted mt-0.5">
                    {totalItems} item{totalItems !== 1 ? 's' : ''}
                    {selectedCustomer ? ` · ${selectedCustomer.name}` : ' · Walk-in customer'}
                    {activeBranch ? ` · ${activeBranch.name}` : ''}
                  </div>
                </div>
                <div className="text-[34px] leading-none font-extrabold text-[var(--text)] tabular-nums">{formatMoney(total)}</div>
              </div>

              {/* Payment method tabs — configured methods only */}
              <div className="grid grid-cols-4 gap-2 mt-3" role="tablist" aria-label="Payment method">
                {(['cash', 'transfer', 'pos'] as PaymentMethod[]).map(method => {
                  const usable = methodUsable[method];
                  const reason = methodBlockReason(method);
                  const { label, Icon } = methodMeta[method];
                  const active = payView === method;
                  return (
                    <button
                      key={method}
                      role="tab"
                      aria-selected={active}
                      disabled={!usable}
                      onClick={() => setPayView(method)}
                      title={!usable && reason ? reason : undefined}
                      className={`min-h-[72px] px-2 py-2.5 rounded-2xl border-2 flex flex-col items-center justify-center gap-1 transition-all disabled:opacity-45 disabled:cursor-not-allowed ${
                        active
                          ? 'border-[var(--reg-emerald,var(--success))] bg-[var(--reg-emerald-soft,var(--success-soft))]'
                          : 'border-[var(--border)] bg-[var(--card)] hover:border-[var(--reg-emerald,var(--success))]'
                      }`}
                    >
                      <span className={active ? 'text-[var(--reg-emerald-text,var(--success))]' : 'text-muted'}><Icon size={22} /></span>
                      <span className={`text-[12.5px] font-extrabold leading-tight text-center ${active ? 'text-[var(--reg-emerald-text,var(--success))]' : 'text-[var(--text)]'}`}>
                        {label}
                      </span>
                      {!usable && (
                        <span className="text-[9.5px] font-bold text-[var(--reg-amber,var(--warning))] leading-tight text-center">
                          {isLoadingStore
                            ? 'Loading settings…'
                            : method === 'transfer' && transferSwitchedOn
                              ? 'No bank configured'
                              : method === 'pos' && posSwitchedOn
                                ? 'No terminal configured'
                                : 'Turned off in Settings'}
                        </span>
                      )}
                    </button>
                  );
                })}
                <button
                  role="tab"
                  aria-selected={payView === 'split'}
                  disabled={availableMethods < 2}
                  onClick={openSplit}
                  title={availableMethods < 2 ? 'Split payment needs at least two usable payment methods' : 'Pay part cash, part transfer/POS — enter an amount for each'}
                  className={`min-h-[72px] px-2 py-2.5 rounded-2xl border-2 flex flex-col items-center justify-center gap-1 transition-all disabled:opacity-45 disabled:cursor-not-allowed ${
                    payView === 'split'
                      ? 'border-[var(--reg-emerald,var(--success))] bg-[var(--reg-emerald-soft,var(--success-soft))]'
                      : 'border-[var(--border)] bg-[var(--card)] hover:border-[var(--reg-emerald,var(--success))]'
                  }`}
                >
                  <span className={payView === 'split' ? 'text-[var(--reg-emerald-text,var(--success))]' : 'text-muted'}><IconPOS size={22} /></span>
                  <span className={`text-[12.5px] font-extrabold leading-tight text-center ${payView === 'split' ? 'text-[var(--reg-emerald-text,var(--success))]' : 'text-[var(--text)]'}`}>
                    Split
                  </span>
                  <span className="text-[9.5px] font-semibold text-subtle leading-tight text-center">Amount per method</span>
                </button>
              </div>
              {paymentWarnings.map(reason => (
                <div key={reason} className="mt-2 px-3.5 py-2 bg-[var(--reg-amber-soft,var(--warning-soft))] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-xl text-[12px] font-semibold text-[var(--reg-amber,var(--warning))]">
                  {reason}
                </div>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto reg-scroll px-5 py-4 min-h-0">
              {/* CASH */}
              {payView === 'cash' && (
                <div className="flex flex-col gap-3">
                  <div className="rounded-2xl border-2 border-[var(--reg-emerald,var(--success))] bg-[var(--reg-emerald-soft,var(--success-soft))] p-4 text-center">
                    <div className="text-[10.5px] font-extrabold uppercase tracking-[0.14em] text-[var(--reg-emerald-text,var(--success))]">Cash tendered</div>
                    <div className="text-[38px] leading-tight font-extrabold text-[var(--text)] tabular-nums min-h-[46px]">
                      ₦{cashInput ? Number(cashInput).toLocaleString(undefined, { maximumFractionDigits: 2 }) : '0'}
                    </div>
                    <div className="text-[12px] text-muted">Tap a quick amount or key it in below</div>
                  </div>
                  {cashNum > 0 && (
                    <div className={`rounded-2xl p-4 text-center border ${change >= 0 ? 'bg-[var(--reg-emerald-soft,var(--success-soft))] border-[var(--reg-emerald,var(--success))]' : 'bg-[var(--danger-soft)] border-[var(--danger)]'}`}>
                      <div className={`text-[10.5px] font-extrabold uppercase tracking-[0.14em] ${change >= 0 ? 'text-[var(--reg-emerald-text,var(--success))]' : 'text-[var(--danger)]'}`}>
                        {change >= 0 ? 'Change due' : 'Still short'}
                      </div>
                      <div className={`text-[32px] leading-tight font-extrabold tabular-nums ${change >= 0 ? 'text-[var(--reg-emerald-text,var(--success))]' : 'text-[var(--danger)]'}`}>
                        {formatMoney(Math.abs(change))}
                      </div>
                    </div>
                  )}
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      onClick={() => setCashInput(total.toFixed(2))}
                      className="reg-charge h-12 text-[14px] font-extrabold"
                    >
                      Exact {formatMoney(total, 0)}
                    </button>
                    {[500, 1000, 2000, 5000, 10000].map(v => (
                      <button
                        key={v}
                        onClick={() => setCashInput(String(v))}
                        className="h-12 rounded-[14px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[15px] font-bold text-[var(--text)] hover:border-[var(--reg-emerald,var(--success))] transition-all tabular-nums"
                      >
                        ₦{v.toLocaleString()}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {['1','2','3','4','5','6','7','8','9','.','0','DEL'].map(k => (
                      <button
                        key={k}
                        onClick={() => handleNumPad(k)}
                        className={`h-14 rounded-2xl text-[20px] font-extrabold transition-all active:scale-95 ${
                          k === 'DEL'
                            ? 'bg-[var(--danger-soft)] border border-[color-mix(in_srgb,var(--danger)_30%,transparent)] text-[var(--danger)] text-[13px]'
                            : 'bg-[var(--surface-2)] border border-[var(--border)] text-[var(--text)] hover:border-[var(--reg-emerald,var(--success))]'
                        }`}
                      >
                        {k === 'DEL' ? '⌫ Delete' : k}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* TRANSFER — configured banks only */}
              {payView === 'transfer' && (
                <div className="flex flex-col gap-3">
                  {enabledBanks.length === 0 ? (
                    <div className="px-4 py-6 bg-[var(--reg-amber-soft,var(--warning-soft))] border border-[color-mix(in_srgb,var(--warning)_30%,transparent)] rounded-2xl text-center">
                      <div className="mx-auto w-12 h-12 rounded-full bg-[var(--card)] text-[var(--reg-indigo,#6366f1)] flex items-center justify-center mb-2">
                        <IconRefresh size={22} />
                      </div>
                      <div className="text-[15px] font-extrabold text-[var(--reg-amber,var(--warning))]">No bank account configured</div>
                      <div className="text-[13px] text-muted mt-1">Add one in Settings → Payment Methods before taking transfers at this till.</div>
                    </div>
                  ) : (
                    <>
                      <div className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-subtle">
                        Which account is the customer paying into?
                      </div>
                      <div className="flex flex-col gap-2">
                        {enabledBanks.map(bank => (
                          <button
                            key={bank.id}
                            onClick={() => setSelectedBankId(bank.id)}
                            aria-pressed={selectedBankId === bank.id}
                            className={`w-full px-4 py-3.5 flex items-center gap-3 rounded-2xl border-2 text-left transition-all ${
                              selectedBankId === bank.id
                                ? 'bg-[var(--reg-indigo-soft,var(--primary-soft))] border-[var(--reg-indigo,#6366f1)]'
                                : 'bg-[var(--surface-2)] border-[var(--border)] hover:border-[var(--reg-indigo,#6366f1)]'
                            }`}
                          >
                            <span className="w-11 h-11 rounded-[14px] bg-[var(--reg-indigo-soft,var(--primary-soft))] text-[var(--reg-indigo,#6366f1)] flex items-center justify-center flex-shrink-0">
                              <IconStore size={20} />
                            </span>
                            <span className="flex-1 min-w-0">
                              <span className="block text-[15.5px] font-extrabold text-[var(--text)] truncate">{bank.bankName}</span>
                              <span className="block text-[12.5px] text-muted truncate">
                                {[bank.accountName, bank.accountNumber].filter(Boolean).join(' · ') || 'Account details in Settings'}
                              </span>
                            </span>
                            {selectedBankId === bank.id && (
                              <span className="w-7 h-7 rounded-full bg-[var(--reg-indigo,#6366f1)] text-white flex items-center justify-center flex-shrink-0">
                                <IconCheck size={14} />
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                      <div className="rounded-2xl border-2 border-dashed border-[var(--border-strong)] bg-[var(--surface-2)] p-5 text-center">
                        {selectedBank ? (
                          <>
                            <div className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-subtle">Ask the customer to transfer</div>
                            <div className="text-[34px] leading-tight font-extrabold text-[var(--text)] tabular-nums">{formatMoney(total)}</div>
                            <div className="text-[14px] text-muted mt-1">
                              to <span className="font-extrabold text-[var(--text)]">{selectedBank.bankName}</span>
                              {selectedBank.accountNumber && (
                                <> · <span className="font-mono font-extrabold text-[var(--text)]">{selectedBank.accountNumber}</span></>
                              )}
                              {selectedBank.accountName && <> · {selectedBank.accountName}</>}
                            </div>
                            <div className="text-[12px] text-subtle mt-2">Confirm the alert has landed before completing the sale.</div>
                          </>
                        ) : (
                          <div className="text-[13.5px] text-muted py-2">Select a bank above — its account details will show here for the customer.</div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* POS MACHINE — configured terminals only; managed in Settings, never deleted at the till */}
              {payView === 'pos' && (
                <div className="flex flex-col gap-3">
                  {enabledTerminals.length === 0 ? (
                    <div className="px-4 py-6 bg-[var(--reg-amber-soft,var(--warning-soft))] border border-[color-mix(in_srgb,var(--warning)_30%,transparent)] rounded-2xl text-center">
                      <div className="mx-auto w-12 h-12 rounded-full bg-[var(--card)] text-[var(--reg-amber,var(--warning))] flex items-center justify-center mb-2">
                        <IconCreditCard size={22} />
                      </div>
                      <div className="text-[15px] font-extrabold text-[var(--reg-amber,var(--warning))]">No POS terminal configured</div>
                      <div className="text-[13px] text-muted mt-1">Add one in Settings → Payment Methods before taking card payments at this till.</div>
                    </div>
                  ) : (
                    <>
                      <div className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-subtle">
                        Which terminal is the customer paying on?
                      </div>
                      <div className="flex flex-col gap-2">
                        {enabledTerminals.map(terminal => (
                          <button
                            key={terminal.id}
                            onClick={() => setSelectedTerminalId(terminal.id)}
                            aria-pressed={selectedTerminalId === terminal.id}
                            className={`w-full px-4 py-3.5 flex items-center gap-3 rounded-2xl border-2 text-left transition-all ${
                              selectedTerminalId === terminal.id
                                ? 'bg-[var(--reg-emerald-soft,var(--success-soft))] border-[var(--reg-emerald,var(--success))]'
                                : 'bg-[var(--surface-2)] border-[var(--border)] hover:border-[var(--reg-emerald,var(--success))]'
                            }`}
                          >
                            <span className="w-11 h-11 rounded-[14px] bg-[var(--reg-emerald-soft,var(--success-soft))] text-[var(--reg-emerald-text,var(--success))] flex items-center justify-center flex-shrink-0">
                              <IconCreditCard size={20} />
                            </span>
                            <span className="flex-1 min-w-0">
                              <span className="block text-[15.5px] font-extrabold text-[var(--text)] truncate">{terminal.name}</span>
                              <span className="block text-[12.5px] text-muted truncate">
                                {[terminal.provider, terminal.terminalId ? `Terminal ${terminal.terminalId}` : null].filter(Boolean).join(' · ') || 'Configured in Settings'}
                              </span>
                            </span>
                            {selectedTerminalId === terminal.id && (
                              <span className="w-7 h-7 rounded-full bg-[var(--reg-emerald,var(--success))] text-[var(--reg-on-emerald,#fff)] flex items-center justify-center flex-shrink-0">
                                <IconCheck size={14} />
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                      <div className="rounded-2xl border-2 border-dashed border-[var(--border-strong)] bg-[var(--surface-2)] p-5 text-center">
                        {selectedTerminal ? (
                          <>
                            <div className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-subtle">Charge on {selectedTerminal.name}</div>
                            <div className="text-[34px] leading-tight font-extrabold text-[var(--text)] tabular-nums">{formatMoney(total)}</div>
                            <div className="text-[12px] text-subtle mt-1.5">Wait for the terminal to approve before completing the sale.</div>
                          </>
                        ) : (
                          <div className="text-[13.5px] text-muted py-2">Select a terminal above, then charge the amount due on it.</div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* SPLIT — an entered amount for every line, cash/transfer/POS alike */}
              {payView === 'split' && (
                <div className="flex flex-col gap-3">
                  <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] p-4">
                    <div className="flex justify-between items-baseline">
                      <span className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-subtle">Total due</span>
                      <span className="text-[20px] font-extrabold text-[var(--text)] tabular-nums">{formatMoney(total)}</span>
                    </div>
                    <div className="flex justify-between items-baseline mt-1">
                      <span className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-[var(--reg-emerald-text,var(--success))]">Paid so far</span>
                      <span className="text-[16px] font-extrabold text-[var(--reg-emerald-text,var(--success))] tabular-nums">{formatMoney(split.paid)}</span>
                    </div>
                    <div className="flex justify-between items-baseline mt-1">
                      <span className={`text-[11px] font-extrabold uppercase tracking-[0.14em] ${split.remaining > 0 ? 'text-[var(--reg-amber,var(--warning))]' : 'text-[var(--reg-emerald-text,var(--success))]'}`}>
                        {split.change > 0 ? 'Change to give back' : 'Remaining'}
                      </span>
                      <span className={`text-[18px] font-extrabold tabular-nums ${split.remaining > 0 ? 'text-[var(--reg-amber,var(--warning))]' : 'text-[var(--reg-emerald-text,var(--success))]'}`}>
                        {formatMoney(split.change > 0 ? split.change : split.remaining)}
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-[var(--input-bg)] mt-3 overflow-hidden" aria-hidden="true">
                      <div
                        className={`h-full rounded-full transition-all ${split.remaining > 0 ? 'bg-[var(--reg-amber,var(--warning))]' : 'bg-[var(--reg-emerald,var(--success))]'}`}
                        style={{ width: `${total > 0 ? Math.min((split.paid / total) * 100, 100) : 0}%` }}
                      />
                    </div>
                    <p className="text-[11.5px] text-subtle leading-relaxed mt-3">
                      Enter the amount for each method. Transfer/POS lines can never exceed the
                      remaining balance (duplicate lines to the same bank/terminal are added
                      together). Only cash, as the final line, may overpay — the excess is change.
                    </p>
                  </div>

                  <div className="flex flex-col gap-2.5">
                    {splitLines.map((line, index) => {
                      const lineAmount = parseAmount(line.amount);
                      return (
                        <div key={line.id} className="rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-2)] p-3.5">
                          <div className="flex items-center justify-between mb-2.5">
                            <span className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-subtle">
                              Payment {index + 1}
                            </span>
                            <button
                              onClick={() => setSplitLines(prev => prev.filter(l => l.id !== line.id))}
                              aria-label={`Remove payment line ${index + 1}`}
                              className="h-8 px-2.5 rounded-lg flex items-center gap-1 text-[11.5px] font-bold text-subtle hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-all"
                            >
                              <IconTrash size={12} /> Remove
                            </button>
                          </div>

                          <div className="grid grid-cols-3 gap-1.5 mb-3" role="group" aria-label={`Method for payment line ${index + 1}`}>
                            {(['cash', 'transfer', 'pos'] as PaymentMethod[]).map(method => {
                              const { label, Icon } = methodMeta[method];
                              const active = line.method === method;
                              return (
                                <button
                                  key={method}
                                  disabled={!methodUsable[method]}
                                  onClick={() => changeSplitMethod(line, method)}
                                  aria-pressed={active}
                                  title={!methodUsable[method] ? (methodBlockReason(method) ?? undefined) : undefined}
                                  className={`h-12 flex flex-col items-center justify-center gap-0.5 rounded-xl border-2 transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
                                    active
                                      ? 'bg-[var(--reg-emerald-soft,var(--success-soft))] border-[var(--reg-emerald,var(--success))]'
                                      : 'bg-[var(--card)] border-[var(--border)] hover:border-[var(--border-strong)]'
                                  }`}
                                >
                                  <span className={active ? 'text-[var(--reg-emerald-text,var(--success))]' : 'text-muted'}><Icon size={17} /></span>
                                  <span className={`text-[11px] font-extrabold ${active ? 'text-[var(--reg-emerald-text,var(--success))]' : 'text-muted'}`}>
                                    {method === 'pos' ? 'POS' : label}
                                  </span>
                                </button>
                              );
                            })}
                          </div>

                          {line.method === 'transfer' && (
                            enabledBanks.length === 0 ? (
                              <div className="mb-3 px-3.5 py-2.5 bg-[var(--reg-amber-soft,var(--warning-soft))] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-xl text-[12px] font-semibold text-[var(--reg-amber,var(--warning))]">
                                No bank account configured — add one in Settings → Payment Methods.
                              </div>
                            ) : (
                              <label className="block mb-3">
                                <span className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-subtle">Bank transferred to</span>
                                <select
                                  value={line.bankId ?? ''}
                                  onChange={e => {
                                    const bank = enabledBanks.find(b => b.id === e.target.value);
                                    updateSplitLine(line.id, { bankId: bank?.id, bankName: bank?.bankName });
                                  }}
                                  className="reg-input mt-1.5 w-full h-12 px-3.5 rounded-xl text-[14px] font-semibold"
                                >
                                  <option value="">Choose a bank…</option>
                                  {enabledBanks.map(bank => (
                                    <option key={bank.id} value={bank.id}>
                                      {bank.bankName}{bank.accountNumber ? ` · ${bank.accountNumber}` : ''}{bank.accountName ? ` · ${bank.accountName}` : ''}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )
                          )}

                          {line.method === 'pos' && (
                            enabledTerminals.length === 0 ? (
                              <div className="mb-3 px-3.5 py-2.5 bg-[var(--reg-amber-soft,var(--warning-soft))] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-xl text-[12px] font-semibold text-[var(--reg-amber,var(--warning))]">
                                No POS terminal configured — add one in Settings → Payment Methods.
                              </div>
                            ) : (
                              <label className="block mb-3">
                                <span className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-subtle">POS terminal used</span>
                                <select
                                  value={line.terminalId ?? ''}
                                  onChange={e => {
                                    const terminal = enabledTerminals.find(t => t.id === e.target.value);
                                    updateSplitLine(line.id, { terminalId: terminal?.id, terminalName: terminal?.name });
                                  }}
                                  className="reg-input mt-1.5 w-full h-12 px-3.5 rounded-xl text-[14px] font-semibold"
                                >
                                  <option value="">Choose a terminal…</option>
                                  {enabledTerminals.map(terminal => (
                                    <option key={terminal.id} value={terminal.id}>
                                      {terminal.name}{terminal.provider ? ` · ${terminal.provider}` : ''}{terminal.terminalId ? ` · ${terminal.terminalId}` : ''}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )
                          )}

                          <div className="flex gap-2">
                            <label className="relative flex-1">
                              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[16px] font-extrabold text-subtle pointer-events-none">₦</span>
                              <input
                                value={line.amount}
                                onChange={e => updateSplitLine(line.id, { amount: sanitiseAmountInput(e.target.value) })}
                                inputMode="decimal"
                                placeholder="0.00"
                                aria-label={`Amount for payment line ${index + 1} (${methodMeta[line.method].label})`}
                                className="reg-input w-full h-[52px] pl-9 pr-3 rounded-xl text-[18px] font-extrabold tabular-nums"
                              />
                            </label>
                            <button
                              onClick={() => fillSplitRemaining(line)}
                              title="Fill this line with the balance still remaining after the other lines"
                              className="h-[52px] px-3.5 rounded-xl bg-[var(--reg-emerald-soft,var(--success-soft))] border border-[var(--reg-emerald,var(--success))] text-[var(--reg-emerald-text,var(--success))] text-[12.5px] font-extrabold transition-all whitespace-nowrap hover:opacity-85"
                            >
                              Fill remaining
                            </button>
                          </div>
                          {lineAmount > 0 && (
                            <div className="text-[11.5px] text-subtle mt-2 tabular-nums">
                              {methodMeta[line.method].label}
                              {line.method === 'transfer' && line.bankName ? ` to ${line.bankName}` : ''}
                              {line.method === 'pos' && line.terminalName ? ` on ${line.terminalName}` : ''}
                              {': '}{formatMoney(lineAmount)}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    {(['cash', 'transfer', 'pos'] as PaymentMethod[]).map(method => (
                      <button
                        key={method}
                        disabled={!methodUsable[method]}
                        onClick={() => setSplitLines(prev => [...prev, newSplitLine(method)])}
                        title={!methodUsable[method] ? (methodBlockReason(method) ?? undefined) : undefined}
                        className="h-12 flex items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--card)] text-muted hover:border-[var(--reg-emerald,var(--success))] hover:text-[var(--reg-emerald-text,var(--success))] disabled:opacity-40 disabled:cursor-not-allowed text-[12.5px] font-extrabold transition-all"
                      >
                        <IconPlus size={14} /> {method === 'pos' ? 'POS' : methodMeta[method].label}
                      </button>
                    ))}
                  </div>

                  {splitLines.length > 0 && !split.valid && (
                    <div className="px-4 py-3 bg-[var(--reg-amber-soft,var(--warning-soft))] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-2xl">
                      <div className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-[var(--reg-amber,var(--warning))] mb-1">Before you can complete</div>
                      <ul className="list-disc pl-4 flex flex-col gap-0.5">
                        {split.errors.map(error => (
                          <li key={error} className="text-[12.5px] text-muted">{error}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {split.valid && (
                    <div className="px-4 py-3 bg-[var(--reg-emerald-soft,var(--success-soft))] border border-[var(--reg-emerald,var(--success))] rounded-2xl text-[13px] font-bold text-[var(--reg-emerald-text,var(--success))] break-words">
                      {splitPaymentLabel(splitLines, split.change)}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="px-5 py-4 border-t border-[var(--border)] flex-shrink-0 flex gap-2.5">
              <button
                onClick={goBack}
                className="h-14 px-5 rounded-[14px] border border-[var(--border-strong)] bg-[var(--card)] text-[15px] font-extrabold text-[var(--text)] hover:border-[var(--reg-emerald,var(--success))] transition-all"
              >
                ← Cart
              </button>
              <div className="flex-1">{completeButton}</div>
            </div>
          </div>
        </div>
      )}

      {/* ── Held sales panel ── */}
      {isHeldOpen && (
        <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Held sales">
          <button aria-label="Close held sales" onClick={() => setIsHeldOpen(false)} className="absolute inset-0 bg-[var(--overlay)] backdrop-blur-[2px]" />
          <div className="reg-card reg-modal-in relative w-full max-w-[560px] max-h-[90dvh] flex flex-col overflow-hidden rounded-t-[22px] sm:rounded-[22px]">
            <div className="flex items-center gap-2.5 px-5 py-4 border-b border-[var(--border)] flex-shrink-0">
              <span className="w-10 h-10 rounded-xl bg-[var(--reg-emerald-soft,var(--success-soft))] text-[var(--reg-emerald-text,var(--success))] flex items-center justify-center">
                <IconHistory size={19} />
              </span>
              <div>
                <h2 className="text-[17px] font-extrabold text-[var(--text)] leading-tight">Held sales</h2>
                <div className="text-[12px] text-subtle">Parked on this till — recall into an empty cart</div>
              </div>
              <button
                onClick={() => setIsHeldOpen(false)}
                aria-label="Close held sales"
                className="ml-auto w-10 h-10 rounded-xl flex items-center justify-center text-muted border border-[var(--border)] hover:text-[var(--text)] transition-all"
              >
                <IconX size={17} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto reg-scroll p-4 flex flex-col gap-2.5 min-h-0">
              {heldSales.length === 0 && (
                <div className="text-center py-12">
                  <div className="mx-auto w-14 h-14 rounded-full bg-[var(--reg-emerald-soft,var(--success-soft))] text-[var(--reg-emerald-text,var(--success))] flex items-center justify-center mb-3">
                    <IconHistory size={24} />
                  </div>
                  <div className="text-[15px] font-extrabold text-[var(--text)]">No held sales</div>
                  <div className="text-[13px] text-muted mt-1">Use Hold on a cart to park it while you serve someone else.</div>
                </div>
              )}
              {heldSales.map(held => {
                const count = held.items.reduce((s, i) => s + i.qty, 0);
                return (
                  <div key={held.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] p-4">
                    <div className="flex items-start gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="text-[14.5px] font-extrabold text-[var(--text)] truncate">
                          {held.customer ? held.customer.name : 'Walk-in customer'}
                        </div>
                        <div className="text-[12px] text-subtle">
                          {new Date(held.createdAt).toLocaleString(undefined, { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' })}
                          {held.branchName ? ` · ${held.branchName}` : ''} · {count} item{count !== 1 ? 's' : ''}
                        </div>
                        <div className="text-[12.5px] text-muted mt-1.5 line-clamp-2">
                          {held.items.map(i => `${i.qty} × ${i.name}`).join(', ')}
                        </div>
                      </div>
                      <div className="text-[16px] font-extrabold text-[var(--text)] tabular-nums flex-shrink-0">
                        {formatMoney(heldTotal(held))}
                      </div>
                    </div>
                    <div className="flex gap-2 mt-3">
                      <button
                        onClick={() => recallHeld(held)}
                        className="reg-charge flex-1 h-11 text-[13.5px] font-extrabold"
                      >
                        Recall sale
                      </button>
                      <button
                        onClick={() => deleteHeld(held.id)}
                        aria-label="Delete held sale"
                        className="h-11 px-4 rounded-[14px] border border-[var(--border-strong)] bg-[var(--card)] text-[13.5px] font-bold text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-all flex items-center gap-1.5"
                      >
                        <IconTrash size={14} /> Delete
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Product Info Panel */}
      <ProductInfoPanel
        isOpen={isProductPanelOpen}
        onClose={() => setIsProductPanelOpen(false)}
        product={selectedProduct}
        onAddToCart={addItem}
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
