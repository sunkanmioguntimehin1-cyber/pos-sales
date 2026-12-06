'use client';
import { useState, useMemo, useRef } from 'react';
import toast from 'react-hot-toast';
import {
  IconSearch, IconScan, IconTrash, IconPlus, IconMinus,
  IconPrinter, IconCheck, IconX, IconInfo, IconUser, IconChevronDown,
  IconXCircle, IconCreditCard, IconPOS, IconReceipt, IconLock,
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
import { SectionBar } from '@/components/shared/SectionBar';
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

const tierBadge: Record<string, string> = {
  platinum: 'bg-[var(--primary-soft)] text-[var(--primary)]',
  gold: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  silver: 'bg-[var(--input-bg)] text-muted',
  bronze: 'bg-[var(--warning-soft)] text-[var(--warning)]',
};

const methodMeta: Record<PaymentMethod, { label: string; icon: string }> = {
  cash: { label: 'Cash', icon: '💵' },
  transfer: { label: 'Transfer', icon: '🏦' },
  pos: { label: 'POS Machine', icon: '💳' },
};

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
    orderId: string;
    orderNumber: string;
    paymentMethod: string;
    staffName: string;
    // Server-computed figures/lines — the receipt shows these, not the
    // till's own arithmetic, so what the customer sees is what was saved.
    subtotal: number;
    tax: number;
    discount: number;
    discountRate: number;
    total: number;
    lines: { name: string; quantity: number; unitPrice: number; totalPrice: number }[];
  } | null>(null);
  // One idempotency key per checkout attempt: reused when the exact same
  // payload is retried (double-tap, lost response), reminted when the sale
  // changes or completes, so a retry can never create a second order.
  const checkoutKeyRef = useRef<{ key: string; fingerprint: string } | null>(null);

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
    checkoutKeyRef.current = null;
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

  /** Human-readable summary of whichever payment mix is active (display only;
      the server generates the stored label from the validated payments). */
  const buildPaymentLabel = () => {
    if (payView === 'cash') return change > 0 ? `Cash · Change ${formatMoney(change)}` : 'Cash';
    if (payView === 'transfer' && selectedBank) return `Transfer (${selectedBank.bankName})`;
    if (payView === 'pos' && selectedTerminal) return `POS (${selectedTerminal.name})`;
    if (payView === 'split') return splitPaymentLabel(splitLines, split.change);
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

  const handleStaffSelect = async (staff: Staff) => {
    setIsStaffModalOpen(false);

    // Intent only (Pass A): the server prices the sale from real product
    // prices + store tax/discount settings and validates these payment
    // lines against its own total. No client money figures are sent.
    const payload = {
      items: cart.map(item => ({ productId: item.id, quantity: item.qty })),
      payments: buildPaymentLines(),
      applyDiscount: discountEnabled && canDiscount,
      taxEnabled: taxEnabled || !canDiscount,
      staffId: staff.id,
      customerId: selectedCustomer?.id,
      branchId: activeBranch?.id,
    };
    const fingerprint = JSON.stringify(payload);
    if (!checkoutKeyRef.current || checkoutKeyRef.current.fingerprint !== fingerprint) {
      checkoutKeyRef.current = {
        key: globalThis.crypto?.randomUUID?.() ?? `pos-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`,
        fingerprint,
      };
    }

    try {
      const order = await createOrder.mutateAsync({
        ...payload,
        idempotencyKey: checkoutKeyRef.current.key,
      });
      checkoutKeyRef.current = null;

      setCompletedSaleData({
        orderId: order.id,
        orderNumber: order.orderNumber,
        paymentMethod: order.paymentMethod || buildPaymentLabel(),
        staffName: staff.name,
        subtotal: order.subtotal,
        tax: order.tax,
        discount: order.discount ?? 0,
        discountRate: order.discountRate ?? 0,
        total: order.total,
        lines: order.items.map((item) => ({
          name: item.productName,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          totalPrice: item.totalPrice,
        })),
      });

      setPayView('success');
      setTimeout(() => {
        setIsReceiptModalOpen(true);
      }, 500);
    } catch {
      // The interceptor already surfaces the server error; keep the cart and
      // the idempotency key intact so retrying the same sale is recognised
      // as the same checkout, not a second order.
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

  // Step indicator: 1 Items → 2 Payment → 3 Staff PIN → 4 Receipt.
  const currentStep =
    payView === 'success' ? 4
    : isStaffModalOpen ? 3
    : payView === 'methods' ? 1
    : 2;
  const steps = ['Items', 'Payment', 'Staff PIN', 'Receipt'];

  const amountDueHeader = (
    <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl px-4 py-3 flex items-end justify-between">
      <div>
        <div className="text-[10px] text-subtle font-bold uppercase tracking-widest">Amount due</div>
        <div className="text-[11px] text-subtle mt-0.5">
          {totalItems} item{totalItems !== 1 ? 's' : ''}{selectedCustomer ? ` · ${selectedCustomer.name}` : ''}
        </div>
      </div>
      <div className="text-[30px] leading-none font-extrabold text-[var(--text)] tabular-nums">{formatMoney(total)}</div>
    </div>
  );

  const completeButton = (label = 'Complete Sale') => (
    <button
      disabled={!canComplete}
      onClick={processPayment}
      className="w-full h-12 flex items-center justify-center gap-2 bg-[var(--success)] disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold rounded-xl text-sm transition-all flex-shrink-0"
    >
      <IconLock size={14} /> {label} — confirm with staff PIN
    </button>
  );

  return (
    <div className="flex gap-4 h-[calc(100vh-96px)] min-h-0">
      {/* ── Catalog ── */}
      <div className="flex-1 flex flex-col gap-3 min-w-0">
        <div className="flex gap-2.5 items-start">
          <div className="relative flex-1">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
              <IconSearch size={16} />
            </span>
            <input
              className="w-full h-12 pl-10 pr-9 bg-[var(--card)] border border-[var(--border-strong)] rounded-xl text-[var(--text)] text-[14px] placeholder:text-subtle outline-none focus:border-[var(--primary)] focus:shadow-[var(--ring)] transition-all"
              placeholder="Search products by name, SKU or barcode…"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
            {search && (
              <button
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md flex items-center justify-center text-subtle hover:text-[var(--text)]"
              >
                <IconX size={13} />
              </button>
            )}
          </div>
          <div className="relative flex-shrink-0" style={{ width: 210 }}>
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-subtle pointer-events-none">
              <IconScan size={16} />
            </span>
            <input
              ref={scanRef}
              className={`w-full h-12 pl-10 pr-3 bg-[var(--card)] border rounded-xl text-[var(--text)] text-[14px] placeholder:text-subtle outline-none focus:shadow-[var(--ring)] transition-all ${scanError ? 'border-[var(--danger)] focus:border-[var(--danger)]' : 'border-[var(--border-strong)] focus:border-[var(--primary)]'}`}
              placeholder="Scan barcode + Enter"
              value={scanValue}
              autoComplete="off"
              spellCheck={false}
              onChange={e => { setScanValue(e.target.value); setScanError(null); }}
              onKeyDown={e => { if (e.key === 'Enter') handleScan(); }}
            />
            {scanError && (
              <div className="absolute top-full mt-1 left-0 right-0 text-[11px] font-medium text-[var(--danger)]">{scanError}</div>
            )}
          </div>
          <div className="pt-1">
            <LocationSwitcher locked={cart.length > 0} />
          </div>
        </div>
        {cart.length > 0 && (
          <div className="-mt-1 text-[11px] text-subtle">
            Location is locked while a sale is open — clear the cart to switch branch.
          </div>
        )}

        <div className="flex gap-1.5 overflow-x-auto pb-0.5 flex-shrink-0">
          {[{ id: ALL_CATEGORIES, name: 'All products' }, ...categories].map(cat => (
            <button
              key={cat.id}
              onClick={() => setActiveCat(cat.id)}
              className={`px-4 py-2.5 rounded-full border text-[13px] font-semibold transition-all whitespace-nowrap ${
                activeCat === cat.id
                  ? 'bg-[var(--primary)] border-[var(--primary)] text-white'
                  : 'bg-[var(--card)] border-[var(--border)] text-muted hover:border-[var(--border-strong)] hover:text-[var(--text)]'
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-2.5 content-start pr-0.5 pb-1">
          {isLoadingProducts && <div className="col-span-full text-center py-10 text-subtle text-xs">Loading products…</div>}
          {filtered.map(p => {
            const inCart = cart.find(c => c.id === p.id);
            const outOfStock = p.stock <= 0;
            const lowStock = !outOfStock && p.stock <= (p.lowStockThreshold ?? 10);
            const atLimit = !!inCart && inCart.qty >= p.stock;
            return (
              <div
                key={p.id}
                className={`relative bg-[var(--card)] border rounded-2xl p-3.5 text-left shadow-[var(--shadow-xs)] transition-all ${
                  outOfStock
                    ? 'border-[var(--border)] opacity-60'
                    : 'border-[var(--border)] hover:border-[var(--primary)] hover:-translate-y-px'
                } ${inCart ? 'border-[color-mix(in_srgb,var(--primary)_45%,transparent)]' : ''}`}
              >
                <button
                  onClick={() => addItem(p)}
                  disabled={outOfStock}
                  title={outOfStock ? `${p.name} is out of stock at this location` : `Add ${p.name} to cart`}
                  className="w-full text-left disabled:cursor-not-allowed"
                >
                  {inCart && (
                    <div className="absolute top-2 right-2 min-w-[22px] h-[22px] px-1 rounded-full bg-[var(--primary)] text-white text-[11px] font-extrabold flex items-center justify-center z-10">
                      {inCart.qty}
                    </div>
                  )}
                  {p.image ? (
                    <div className="h-16 mb-2 rounded-lg overflow-hidden flex items-center justify-center bg-[var(--input-bg)]">
                      <img src={p.image} alt={p.name} className="h-full w-full object-cover" />
                    </div>
                  ) : (
                    <div className="h-16 mb-2 rounded-lg bg-[var(--input-bg)] flex items-center justify-center text-[28px] leading-none">📦</div>
                  )}
                  <div className="text-[13px] font-bold text-[var(--text)] mb-0.5 leading-snug line-clamp-2 min-h-[34px]">{p.name}</div>
                  <div className="font-mono text-[10px] text-subtle mb-1.5 truncate">{p.sku || getProductCategoryName(p)}</div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[16px] font-extrabold text-[var(--primary)] tabular-nums">{formatMoney(p.price)}</span>
                    <span
                      className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap ${
                        outOfStock
                          ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                          : lowStock
                            ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                            : 'bg-[var(--success-soft)] text-[var(--success)]'
                      }`}
                    >
                      {outOfStock ? 'Out of stock' : lowStock ? `Low — ${p.stock} left` : `${p.stock} in stock`}
                    </span>
                  </div>
                  {atLimit && !outOfStock && (
                    <div className="mt-1.5 text-[10px] font-semibold text-[var(--warning)]">All {p.stock} in cart</div>
                  )}
                </button>
                <button
                  onClick={(e) => { e.stopPropagation(); handleProductInfo(p); }}
                  className="absolute top-2 left-2 w-7 h-7 rounded-md bg-[var(--card)]/90 border border-[var(--border-strong)] text-muted hover:text-[var(--primary)] hover:border-[color-mix(in_srgb,var(--primary)_35%,transparent)] flex items-center justify-center transition-all"
                  title="View product info"
                  aria-label={`View info for ${p.name}`}
                >
                  <IconInfo size={13} />
                </button>
              </div>
            );
          })}
          {!isLoadingProducts && !filtered.length && (
            <div className="col-span-full text-center py-12 text-subtle">
              <div className="text-[32px] mb-2">🔎</div>
              <div className="text-[13px] font-semibold text-muted">No products match</div>
              <div className="text-xs mt-1">Try a different search or category.</div>
            </div>
          )}
        </div>
      </div>

      {/* ── Cart / payment panel ── */}
      <div className="w-[410px] flex flex-col bg-[var(--card)] border border-[var(--border)] rounded-2xl overflow-hidden flex-shrink-0">
        <div className="section-bar flex-shrink-0 rounded-none border-x-0 border-t-0">
          <div>
            <div className="section-bar-title">Current Sale</div>
            <div className="text-[10px] text-subtle mt-px">
              {totalItems} item{totalItems !== 1 ? 's' : ''} in cart
              {activeBranch ? ` · ${activeBranch.name}` : ''}
            </div>
          </div>
          <div className="flex gap-1.5">
            {payView !== 'methods' && payView !== 'success' && (
              <button onClick={goBack} className="h-8 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-md text-[12px] font-semibold transition-all">
                ← Back
              </button>
            )}
            {cart.length > 0 && payView === 'methods' && (
              <button onClick={clearCart} className="h-8 px-3 flex items-center gap-1 bg-[var(--danger-soft)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] text-[var(--danger)] hover:bg-[var(--danger)] hover:text-white rounded-md text-[12px] font-semibold transition-all">
                <IconTrash size={12} /> Clear
              </button>
            )}
          </div>
        </div>

        {/* Step-by-step flow: Items → Payment → Staff PIN → Receipt */}
        <ol className="flex items-center gap-1 px-3.5 py-2.5 border-b border-[var(--border)] bg-[var(--surface-2)] flex-shrink-0" aria-label="Sale progress">
          {steps.map((label, i) => {
            const step = i + 1;
            const state = step < currentStep ? 'done' : step === currentStep ? 'current' : 'todo';
            return (
              <li key={label} className="flex items-center gap-1 flex-1 last:flex-none">
                <span
                  className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-extrabold flex-shrink-0 ${
                    state === 'done'
                      ? 'bg-[var(--success)] text-white'
                      : state === 'current'
                        ? 'bg-[var(--primary)] text-white'
                        : 'bg-[var(--input-bg)] text-subtle border border-[var(--border-strong)]'
                  }`}
                >
                  {state === 'done' ? <IconCheck size={11} /> : step}
                </span>
                <span className={`text-[11px] font-semibold whitespace-nowrap ${state === 'todo' ? 'text-subtle' : 'text-[var(--text)]'}`}>
                  {label}
                </span>
                {step < steps.length && <span className="flex-1 h-px bg-[var(--border-strong)] mx-1" />}
              </li>
            );
          })}
        </ol>

        {/* Customer selection */}
        <div className="px-3.5 py-2.5 border-b border-[var(--border)] flex-shrink-0">
          {selectedCustomer ? (
            <div className="flex items-center gap-2.5 p-2.5 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-xl">
              <div className="w-8 h-8 rounded-full bg-[var(--primary)] flex items-center justify-center text-[11px] font-extrabold text-white flex-shrink-0">
                {selectedCustomer.name.split(' ').map(n => n[0]).join('')}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-[13px] font-semibold text-[var(--text)] truncate">{selectedCustomer.name}</div>
                <span className={`inline-flex px-1.5 py-0.5 rounded text-[9px] font-bold ${tierBadge[selectedCustomer.tier] ?? tierBadge.bronze}`}>
                  ★ {selectedCustomer.tier} member
                </span>
              </div>
              <button
                onClick={() => setSelectedCustomer(null)}
                aria-label="Remove customer from sale"
                className="w-7 h-7 rounded-md flex items-center justify-center text-subtle hover:text-[var(--danger)] transition-all"
              >
                <IconXCircle size={16} />
              </button>
            </div>
          ) : (
            <div className="relative">
              <button
                onClick={() => setIsCustomerDropdownOpen(!isCustomerDropdownOpen)}
                className="w-full h-10 px-3 bg-[var(--input-bg)] border border-[var(--border)] rounded-xl text-[13px] text-muted flex items-center justify-between hover:border-[var(--border-strong)] transition-all"
              >
                <span className="flex items-center gap-2">
                  <IconUser size={14} />
                  Add customer to sale <span className="text-subtle">(optional)</span>
                </span>
                <IconChevronDown size={14} />
              </button>
              {isCustomerDropdownOpen && (
                <div className="absolute top-full left-0 right-0 mt-1.5 bg-[var(--card)] border border-[var(--border-strong)] rounded-xl shadow-xl z-50 overflow-hidden">
                  <div className="p-2 border-b border-[var(--border)]">
                    <input
                      className="w-full h-9 px-3 bg-[var(--input-bg)] border border-[var(--border)] rounded-lg text-[13px] text-[var(--text)] placeholder:text-subtle outline-none focus:border-[var(--primary)]"
                      placeholder="Search by name or phone…"
                      value={customerSearch}
                      onChange={e => setCustomerSearch(e.target.value)}
                      autoFocus
                    />
                  </div>
                  <div className="max-h-56 overflow-y-auto">
                    <button
                      onClick={() => { setIsAddCustomerOpen(true); setIsCustomerDropdownOpen(false); }}
                      className="w-full px-3 py-2.5 flex items-center gap-2.5 hover:bg-[var(--success-soft)] transition-colors text-left border-b border-[var(--border)]"
                    >
                      <div className="w-7 h-7 rounded-full bg-[var(--success-soft)] flex items-center justify-center text-[var(--success)]">
                        <IconPlus size={13} />
                      </div>
                      <div className="text-[13px] font-semibold text-[var(--success)]">Add new customer</div>
                    </button>
                    {filteredCustomers.length === 0 ? (
                      <div className="px-3 py-4 text-center text-[12px] text-subtle">No customers found</div>
                    ) : (
                      filteredCustomers.map(customer => (
                        <button
                          key={customer.id}
                          onClick={() => handleSelectCustomer(customer)}
                          className="w-full px-3 py-2.5 flex items-center gap-2.5 hover:bg-[var(--input-bg)] transition-colors text-left"
                        >
                          <div className="w-7 h-7 rounded-full bg-[var(--primary)] flex items-center justify-center text-[10px] font-extrabold text-white flex-shrink-0">
                            {customer.name.split(' ').map(n => n[0]).join('')}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="text-[13px] font-semibold text-[var(--text)] truncate">{customer.name}</div>
                            <div className="text-[11px] text-subtle truncate">{customer.phone}</div>
                          </div>
                          <span className={`inline-flex px-1.5 py-0.5 rounded text-[9px] font-bold flex-shrink-0 ${tierBadge[customer.tier] ?? tierBadge.bronze}`}>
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
            <div className="w-16 h-16 rounded-full bg-[var(--success-soft)] border-2 border-[var(--success)] flex items-center justify-center text-[var(--success)]">
              <IconCheck size={30} />
            </div>
            <div className="text-xl font-extrabold text-[var(--success)]">Payment Successful!</div>
            <div className="text-[32px] leading-none font-extrabold text-[var(--text)] tabular-nums">{formatMoney(completedSaleData?.total ?? total)}</div>
            {completedSaleData?.paymentMethod && (
              <div className="text-[12px] text-muted max-w-full break-words">{completedSaleData.paymentMethod}</div>
            )}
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
            <div className="flex gap-2">
              <button
                onClick={() => {
                  const opened = printReceipt({
                    storeName: store?.name,
                    orderNumber: completedSaleData?.orderNumber,
                    customerName: selectedCustomer?.name,
                    staffName: completedSaleData?.staffName,
                    paymentMethod: completedSaleData?.paymentMethod,
                    lines: completedSaleData?.lines ?? cart.map((item) => ({
                      name: item.name,
                      quantity: item.qty,
                      unitPrice: item.price,
                      totalPrice: item.price * item.qty,
                    })),
                    subtotal: completedSaleData?.subtotal ?? subtotal,
                    tax: completedSaleData?.tax ?? tax,
                    taxRate,
                    taxIncluded,
                    discount: completedSaleData?.discount ?? discountAmount,
                    discountRate: completedSaleData?.discountRate ?? (discountEnabled && canDiscount ? discountRate : 0),
                    total: completedSaleData?.total ?? total,
                  });
                  if (!opened) toast.error('Pop-up blocked — allow pop-ups to print the receipt');
                }}
                className="btn btn-secondary flex items-center gap-2"
              >
                <IconPrinter size={14} /> Print Receipt
              </button>
              <button onClick={handleReceiptClose} className="btn btn-primary">
                New Sale
              </button>
            </div>
          </div>
        )}

        {/* CART + TOTALS + PAYMENT METHODS */}
        {payView === 'methods' && (
          <>
            <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-2 min-h-0">
              {cart.length === 0 && (
                <div className="flex-1 flex flex-col items-center justify-center gap-2 text-subtle py-10 text-center">
                  <div className="text-[40px]">🛒</div>
                  <div className="text-[14px] font-semibold text-muted">Cart is empty</div>
                  <div className="text-xs">Tap a product, search, or scan a barcode to start.</div>
                </div>
              )}
              {cart.map(item => (
                <div key={item.id} className="flex items-center gap-2.5 p-2.5 bg-[var(--surface-2)] border border-[var(--border)] rounded-xl">
                  {item.image ? (
                    <div className="h-11 w-11 flex-shrink-0 rounded-lg overflow-hidden bg-[var(--input-bg)]">
                      <img src={item.image} alt={item.name} className="h-full w-full object-cover" />
                    </div>
                  ) : (
                    <div className="h-11 w-11 flex-shrink-0 rounded-lg bg-[var(--input-bg)] flex items-center justify-center text-[20px]">📦</div>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="text-[13px] font-bold text-[var(--text)] truncate">{item.name}</div>
                    <div className="text-[11px] text-subtle mt-px tabular-nums">
                      {formatMoney(item.price)} each{item.sku ? ` · ${item.sku}` : ''}
                    </div>
                    <div className="flex items-center gap-1.5 mt-1.5">
                      <button
                        onClick={() => updateQty(item.id, -1)}
                        aria-label={`Decrease quantity of ${item.name}`}
                        className="w-8 h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--card)] text-muted hover:bg-[var(--primary-soft)] hover:text-[var(--primary)] flex items-center justify-center transition-all active:scale-90"
                      >
                        <IconMinus size={12} />
                      </button>
                      <span className="text-[14px] font-extrabold text-[var(--text)] min-w-[24px] text-center tabular-nums">{item.qty}</span>
                      <button
                        onClick={() => updateQty(item.id, 1)}
                        aria-label={`Increase quantity of ${item.name}`}
                        className="w-8 h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--card)] text-muted hover:bg-[var(--primary-soft)] hover:text-[var(--primary)] flex items-center justify-center transition-all active:scale-90"
                      >
                        <IconPlus size={12} />
                      </button>
                      <button
                        onClick={() => handleProductInfo(item)}
                        aria-label={`View info for ${item.name}`}
                        className="w-8 h-8 rounded-lg flex items-center justify-center text-subtle hover:text-[var(--primary)] transition-all"
                      >
                        <IconInfo size={14} />
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1.5 flex-shrink-0">
                    <div className="text-[14px] font-extrabold text-[var(--text)] tabular-nums">{formatMoney(item.price * item.qty)}</div>
                    <button
                      onClick={() => removeItem(item.id)}
                      aria-label={`Remove ${item.name} from cart`}
                      className="h-7 px-2 rounded-md flex items-center gap-1 text-[11px] font-semibold text-subtle hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-all"
                    >
                      <IconTrash size={11} /> Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Sticky totals + payment choice — always visible while the cart scrolls */}
            <div className="p-3.5 border-t border-[var(--border)] bg-[var(--surface-2)] flex-shrink-0">
              <div className="flex flex-col gap-1.5 mb-3">
                <div className="flex justify-between text-[13px] text-muted">
                  <span>Subtotal</span><span className="tabular-nums">{formatMoney(subtotal)}</span>
                </div>
                <div className="flex justify-between items-center text-[13px] text-muted">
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
                      className={`w-9 h-5 rounded-full transition-all relative flex-shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${taxEnabled || !canDiscount ? 'bg-[var(--success)]' : 'bg-[var(--border-strong)]'}`}
                    >
                      <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all ${taxEnabled || !canDiscount ? 'left-[18px]' : 'left-0.5'}`} />
                    </button>
                  </span>
                  <span className="tabular-nums">{formatMoney(tax)}</span>
                </div>
                {discountRate > 0 && (
                  <div className="flex justify-between items-center text-[13px] text-muted">
                    <span className="flex items-center gap-2">
                      Discount ({discountRate.toFixed(2)}%)
                      <button
                        type="button"
                        role="switch"
                        aria-checked={discountEnabled && canDiscount}
                        aria-label="Apply discount to this sale"
                        disabled={!canDiscount}
                        onClick={() => setDiscountEnabled(v => !v)}
                        title={!canDiscount ? 'Manager approval required to apply a discount' : discountEnabled ? 'Remove the discount from this sale' : 'Apply the discount to this sale'}
                        className={`w-9 h-5 rounded-full transition-all relative flex-shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${discountEnabled && canDiscount ? 'bg-[var(--warning)]' : 'bg-[var(--border-strong)]'}`}
                      >
                        <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all ${discountEnabled && canDiscount ? 'left-[18px]' : 'left-0.5'}`} />
                      </button>
                    </span>
                    <span className={`tabular-nums ${discountEnabled && canDiscount ? 'text-[var(--warning)] font-semibold' : ''}`}>
                      {discountEnabled && canDiscount ? `-${formatMoney(discountAmount)}` : formatMoney(0)}
                    </span>
                  </div>
                )}
                <div className="h-px bg-[var(--border)] my-1" />
                <div className="flex justify-between items-baseline">
                  <span className="text-[15px] font-bold text-[var(--text)]">Total to pay</span>
                  <span className="text-[26px] leading-none font-extrabold text-[var(--text)] tabular-nums">{formatMoney(total)}</span>
                </div>
                {!canDiscount && cart.length > 0 && (
                  <div className="text-[11px] text-subtle">
                    Manager approval (pos:discount) is required to apply a discount or waive tax.
                  </div>
                )}
              </div>

              <SectionBar title="Step 2 · How is the customer paying?" className="mb-2.5" />
              <div className="grid grid-cols-2 gap-2 mb-2">
                {(['cash', 'transfer', 'pos'] as PaymentMethod[]).map(method => {
                  const usable = methodUsable[method];
                  const reason = methodBlockReason(method);
                  return (
                    <button
                      key={method}
                      disabled={cart.length === 0 || !usable}
                      onClick={() => setPayView(method)}
                      title={!usable && reason ? reason : undefined}
                      className="min-h-[68px] px-3 py-2.5 flex flex-col items-center justify-center gap-1 bg-[var(--card)] border-2 border-[var(--border-strong)] hover:border-[var(--primary)] hover:bg-[var(--primary-soft)] disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:border-[var(--border-strong)] disabled:hover:bg-[var(--card)] rounded-xl transition-all"
                    >
                      <span className="text-[22px] leading-none">{methodMeta[method].icon}</span>
                      <span className="text-[13px] font-bold text-[var(--text)]">{methodMeta[method].label}</span>
                      {!usable && (
                        <span className="text-[10px] font-semibold text-[var(--warning)] leading-tight text-center">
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
                  disabled={cart.length === 0 || availableMethods < 2}
                  onClick={openSplit}
                  title={availableMethods < 2 ? 'Split payment needs at least two usable payment methods' : 'Pay part cash, part transfer/POS — enter an amount for each'}
                  className="min-h-[68px] px-3 py-2.5 flex flex-col items-center justify-center gap-1 bg-[var(--primary-soft)] border-2 border-[color-mix(in_srgb,var(--primary)_40%,transparent)] hover:border-[var(--primary)] disabled:opacity-50 disabled:cursor-not-allowed rounded-xl transition-all"
                >
                  <span className="text-[var(--primary)]"><IconPOS size={22} /></span>
                  <span className="text-[13px] font-bold text-[var(--primary)]">Split Payment</span>
                  <span className="text-[10px] text-subtle leading-tight text-center">Enter an amount per method</span>
                </button>
              </div>

              {(['cash', 'transfer', 'pos'] as PaymentMethod[])
                .map(method => methodBlockReason(method))
                .filter((reason): reason is string => !!reason && !isLoadingStore)
                .map(reason => (
                  <div key={reason} className="mb-2 px-3 py-2 bg-[var(--warning-soft)] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-lg text-[11px] font-medium text-[var(--warning)]">
                    {reason}
                  </div>
                ))}
              {availableMethods === 0 && !isLoadingStore && (
                <div className="mb-2 px-3 py-2 bg-[var(--danger-soft)] border border-[color-mix(in_srgb,var(--danger)_25%,transparent)] rounded-lg text-[11px] font-medium text-[var(--danger)]">
                  No payment method is usable at this till. Configure at least one in Settings → Payment Methods.
                </div>
              )}

              <button
                disabled={cart.length === 0}
                onClick={handlePrintReceipt}
                title="Print a pro-forma receipt for the open cart"
                className="w-full h-10 flex items-center justify-center gap-1.5 bg-transparent border border-[var(--border)] text-muted hover:text-[var(--text)] hover:border-[var(--border-strong)] disabled:opacity-40 disabled:cursor-not-allowed rounded-xl text-[13px] font-semibold transition-all"
              >
                <IconReceipt size={14} /> Print pro-forma receipt
              </button>
            </div>
          </>
        )}

        {/* CASH PAYMENT */}
        {payView === 'cash' && (
          <div className="flex-1 flex flex-col p-3.5 gap-3 overflow-y-auto min-h-0">
            <SectionBar title="Step 2 · Cash payment" />
            {amountDueHeader}
            <div className="bg-[var(--success-soft)] border border-[color-mix(in_srgb,var(--success)_35%,transparent)] rounded-xl p-3 text-center">
              <div className="text-[10px] text-[var(--success)] font-bold uppercase tracking-widest mb-0.5">Cash received</div>
              <div className="text-[30px] leading-none font-extrabold text-[var(--success)] tabular-nums min-h-[34px]">
                ₦{cashInput ? Number(cashInput).toLocaleString(undefined, { maximumFractionDigits: 2 }) : '0'}
              </div>
              <div className="text-[11px] text-subtle mt-1">Tap a quick amount or key it in below</div>
            </div>
            {cashNum > 0 && (
              <div className={`rounded-xl p-3 text-center border ${change >= 0 ? 'bg-[var(--success-soft)] border-[color-mix(in_srgb,var(--success)_35%,transparent)]' : 'bg-[var(--danger-soft)] border-[color-mix(in_srgb,var(--danger)_35%,transparent)]'}`}>
                <div className={`text-[10px] font-bold uppercase tracking-widest mb-0.5 ${change >= 0 ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>
                  {change >= 0 ? 'Change to give back' : 'Still short'}
                </div>
                <div className={`text-[24px] leading-none font-extrabold tabular-nums ${change >= 0 ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>
                  {formatMoney(Math.abs(change))}
                </div>
              </div>
            )}
            <div className="grid grid-cols-3 gap-1.5">
              <button
                onClick={() => setCashInput(total.toFixed(2))}
                className="h-11 bg-[var(--primary)] text-white hover:opacity-90 rounded-lg text-[14px] font-bold transition-all"
              >
                Exact {formatMoney(total, 0)}
              </button>
              {[500, 1000, 2000, 5000, 10000].map(v => (
                <button key={v} onClick={() => setCashInput(String(v))} className="h-11 bg-[var(--surface-2)] border border-[var(--border-strong)] text-[var(--text)] hover:bg-[var(--input-bg)] rounded-lg text-[14px] font-semibold transition-all tabular-nums">
                  ₦{v.toLocaleString()}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {['1','2','3','4','5','6','7','8','9','.','0','DEL'].map(k => (
                <button
                  key={k}
                  onClick={() => handleNumPad(k)}
                  className={`h-12 rounded-xl text-[19px] font-bold transition-all active:scale-95 ${
                    k === 'DEL'
                      ? 'bg-[var(--danger-soft)] border border-[color-mix(in_srgb,var(--danger)_30%,transparent)] text-[var(--danger)] text-xs'
                      : 'bg-[var(--surface-2)] border border-[var(--border)] text-[var(--text)] hover:bg-[var(--input-bg)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  {k === 'DEL' ? '⌫ Delete' : k}
                </button>
              ))}
            </div>
            <div className="flex-1" />
            {completeButton()}
          </div>
        )}

        {/* TRANSFER PAYMENT — configured banks only */}
        {payView === 'transfer' && (
          <div className="flex-1 flex flex-col p-3.5 gap-3 overflow-y-auto min-h-0">
            <SectionBar title="Step 2 · Bank transfer" />
            {amountDueHeader}
            {enabledBanks.length === 0 ? (
              <div className="px-4 py-5 bg-[var(--warning-soft)] border border-[color-mix(in_srgb,var(--warning)_30%,transparent)] rounded-xl text-center">
                <div className="text-[28px] mb-1.5">🏦</div>
                <div className="text-[14px] font-bold text-[var(--warning)]">No bank account configured</div>
                <div className="text-[12px] text-muted mt-1">
                  Add one in Settings → Payment Methods before taking transfers at this till.
                </div>
              </div>
            ) : (
              <>
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-widest text-subtle mb-2">
                    Which account is the customer paying into?
                  </div>
                  <div className="flex flex-col gap-2">
                    {enabledBanks.map(bank => (
                      <button
                        key={bank.id}
                        onClick={() => setSelectedBankId(bank.id)}
                        aria-pressed={selectedBankId === bank.id}
                        className={`w-full px-4 py-3 flex items-center gap-3 rounded-xl border-2 text-left transition-all ${
                          selectedBankId === bank.id
                            ? 'bg-[var(--primary-soft)] border-[var(--primary)]'
                            : 'bg-[var(--surface-2)] border-[var(--border-strong)] hover:border-[var(--primary)]'
                        }`}
                      >
                        <span className="text-[24px] leading-none">🏦</span>
                        <span className="flex-1 min-w-0">
                          <span className="block text-[15px] font-bold text-[var(--text)] truncate">{bank.bankName}</span>
                          <span className="block text-[12px] text-muted truncate">
                            {[bank.accountName, bank.accountNumber].filter(Boolean).join(' · ') || 'Account details in Settings'}
                          </span>
                        </span>
                        {selectedBankId === bank.id && (
                          <span className="w-6 h-6 rounded-full bg-[var(--primary)] text-white flex items-center justify-center flex-shrink-0">
                            <IconCheck size={13} />
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="rounded-xl border-2 border-dashed border-[var(--border-strong)] bg-[var(--surface-2)] p-4 text-center">
                  {selectedBank ? (
                    <>
                      <div className="text-[11px] font-bold uppercase tracking-widest text-subtle">Ask the customer to transfer</div>
                      <div className="text-[28px] leading-tight font-extrabold text-[var(--text)] tabular-nums">{formatMoney(total)}</div>
                      <div className="text-[13px] text-muted mt-1">
                        to <span className="font-bold text-[var(--text)]">{selectedBank.bankName}</span>
                        {selectedBank.accountNumber && (
                          <> · <span className="font-mono font-bold text-[var(--text)]">{selectedBank.accountNumber}</span></>
                        )}
                        {selectedBank.accountName && <> · {selectedBank.accountName}</>}
                      </div>
                      <div className="text-[11px] text-subtle mt-2">Confirm the alert has landed before completing the sale.</div>
                    </>
                  ) : (
                    <div className="text-[13px] text-muted py-2">Select a bank above — its account details will show here for the customer.</div>
                  )}
                </div>
              </>
            )}
            <div className="flex-1" />
            {completeButton()}
          </div>
        )}

        {/* POS MACHINE PAYMENT — configured terminals only.
            Terminals are managed in Settings → Payment Methods; there is
            deliberately no delete/remove control on the till. */}
        {payView === 'pos' && (
          <div className="flex-1 flex flex-col p-3.5 gap-3 overflow-y-auto min-h-0">
            <SectionBar title="Step 2 · POS machine payment" />
            {amountDueHeader}
            {enabledTerminals.length === 0 ? (
              <div className="px-4 py-5 bg-[var(--warning-soft)] border border-[color-mix(in_srgb,var(--warning)_30%,transparent)] rounded-xl text-center">
                <div className="text-[28px] mb-1.5">💳</div>
                <div className="text-[14px] font-bold text-[var(--warning)]">No POS terminal configured</div>
                <div className="text-[12px] text-muted mt-1">
                  Add one in Settings → Payment Methods before taking card payments at this till.
                </div>
              </div>
            ) : (
              <>
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-widest text-subtle mb-2">
                    Which terminal is the customer paying on?
                  </div>
                  <div className="flex flex-col gap-2">
                    {enabledTerminals.map(terminal => (
                      <button
                        key={terminal.id}
                        onClick={() => setSelectedTerminalId(terminal.id)}
                        aria-pressed={selectedTerminalId === terminal.id}
                        className={`w-full px-4 py-3 flex items-center gap-3 rounded-xl border-2 text-left transition-all ${
                          selectedTerminalId === terminal.id
                            ? 'bg-[var(--warning-soft)] border-[var(--warning)]'
                            : 'bg-[var(--surface-2)] border-[var(--border-strong)] hover:border-[var(--warning)]'
                        }`}
                      >
                        <span className="text-[var(--warning)]"><IconCreditCard size={26} /></span>
                        <span className="flex-1 min-w-0">
                          <span className="block text-[15px] font-bold text-[var(--text)] truncate">{terminal.name}</span>
                          <span className="block text-[12px] text-muted truncate">
                            {[terminal.provider, terminal.terminalId ? `Terminal ${terminal.terminalId}` : null].filter(Boolean).join(' · ') || 'Configured in Settings'}
                          </span>
                        </span>
                        {selectedTerminalId === terminal.id && (
                          <span className="w-6 h-6 rounded-full bg-[var(--warning)] text-white flex items-center justify-center flex-shrink-0">
                            <IconCheck size={13} />
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="rounded-xl border-2 border-dashed border-[var(--border-strong)] bg-[var(--surface-2)] p-4 text-center">
                  {selectedTerminal ? (
                    <>
                      <div className="text-[11px] font-bold uppercase tracking-widest text-subtle">Charge on {selectedTerminal.name}</div>
                      <div className="text-[28px] leading-tight font-extrabold text-[var(--text)] tabular-nums">{formatMoney(total)}</div>
                      <div className="text-[11px] text-subtle mt-1.5">Wait for the terminal to approve before completing the sale.</div>
                    </>
                  ) : (
                    <div className="text-[13px] text-muted py-2">Select a terminal above, then charge the amount due on it.</div>
                  )}
                </div>
              </>
            )}
            <div className="flex-1" />
            {completeButton()}
          </div>
        )}

        {/* SPLIT PAYMENT — an entered amount for every line, cash/transfer/POS alike */}
        {payView === 'split' && (
          <div className="flex-1 flex flex-col p-3.5 gap-3 overflow-y-auto min-h-0">
            <SectionBar title="Step 2 · Split payment" />
            <div className="bg-[var(--surface-2)] border border-[var(--border)] rounded-xl p-3.5">
              <div className="flex justify-between items-baseline">
                <span className="text-[11px] text-subtle font-bold uppercase tracking-widest">Total due</span>
                <span className="text-[20px] font-extrabold text-[var(--text)] tabular-nums">{formatMoney(total)}</span>
              </div>
              <div className="flex justify-between items-baseline mt-1">
                <span className="text-[11px] text-[var(--success)] font-bold uppercase tracking-widest">Paid so far</span>
                <span className="text-[15px] font-extrabold text-[var(--success)] tabular-nums">{formatMoney(split.paid)}</span>
              </div>
              <div className="flex justify-between items-baseline mt-1">
                <span className={`text-[11px] font-bold uppercase tracking-widest ${split.remaining > 0 ? 'text-[var(--warning)]' : 'text-[var(--success)]'}`}>
                  {split.change > 0 ? 'Change to give back' : 'Remaining'}
                </span>
                <span className={`text-[17px] font-extrabold tabular-nums ${split.remaining > 0 ? 'text-[var(--warning)]' : 'text-[var(--success)]'}`}>
                  {formatMoney(split.change > 0 ? split.change : split.remaining)}
                </span>
              </div>
              <div className="h-2 rounded-full bg-[var(--input-bg)] mt-2.5 overflow-hidden" aria-hidden="true">
                <div
                  className={`h-full rounded-full transition-all ${split.remaining > 0 ? 'bg-[var(--warning)]' : 'bg-[var(--success)]'}`}
                  style={{ width: `${total > 0 ? Math.min((split.paid / total) * 100, 100) : 0}%` }}
                />
              </div>
              <p className="text-[11px] text-subtle leading-relaxed mt-2.5">
                Enter the amount for each method. Transfer/POS lines can never exceed the
                remaining balance (duplicate lines to the same bank/terminal are added
                together). Only cash, as the final line, may overpay — the excess is change.
              </p>
            </div>

            <div className="flex flex-col gap-2.5">
              {splitLines.map((line, index) => {
                const lineAmount = parseAmount(line.amount);
                return (
                  <div key={line.id} className="bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-xl p-3">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[11px] font-bold uppercase tracking-widest text-subtle">
                        Payment {index + 1}
                      </span>
                      <button
                        onClick={() => setSplitLines(prev => prev.filter(l => l.id !== line.id))}
                        aria-label={`Remove payment line ${index + 1}`}
                        className="h-7 px-2 rounded-md flex items-center gap-1 text-[11px] font-semibold text-subtle hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] transition-all"
                      >
                        <IconTrash size={11} /> Remove
                      </button>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 mb-2.5" role="group" aria-label={`Method for payment line ${index + 1}`}>
                      {(['cash', 'transfer', 'pos'] as PaymentMethod[]).map(method => (
                        <button
                          key={method}
                          disabled={!methodUsable[method]}
                          onClick={() => changeSplitMethod(line, method)}
                          aria-pressed={line.method === method}
                          title={!methodUsable[method] ? (methodBlockReason(method) ?? undefined) : undefined}
                          className={`h-11 flex flex-col items-center justify-center gap-0.5 rounded-lg border-2 transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
                            line.method === method
                              ? 'bg-[var(--primary-soft)] border-[var(--primary)]'
                              : 'bg-[var(--card)] border-[var(--border)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          <span className="text-[16px] leading-none">{methodMeta[method].icon}</span>
                          <span className={`text-[11px] font-bold ${line.method === method ? 'text-[var(--primary)]' : 'text-muted'}`}>
                            {method === 'pos' ? 'POS' : methodMeta[method].label}
                          </span>
                        </button>
                      ))}
                    </div>

                    {line.method === 'transfer' && (
                      enabledBanks.length === 0 ? (
                        <div className="mb-2.5 px-3 py-2 bg-[var(--warning-soft)] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-lg text-[11px] font-medium text-[var(--warning)]">
                          No bank account configured — add one in Settings → Payment Methods.
                        </div>
                      ) : (
                        <label className="block mb-2.5">
                          <span className="text-[11px] font-bold uppercase tracking-widest text-subtle">Bank transferred to</span>
                          <select
                            value={line.bankId ?? ''}
                            onChange={e => {
                              const bank = enabledBanks.find(b => b.id === e.target.value);
                              updateSplitLine(line.id, { bankId: bank?.id, bankName: bank?.bankName });
                            }}
                            className="mt-1 w-full h-11 px-3 bg-[var(--card)] border border-[var(--border-strong)] rounded-lg text-[13px] font-semibold text-[var(--text)] outline-none focus:border-[var(--primary)]"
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
                        <div className="mb-2.5 px-3 py-2 bg-[var(--warning-soft)] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-lg text-[11px] font-medium text-[var(--warning)]">
                          No POS terminal configured — add one in Settings → Payment Methods.
                        </div>
                      ) : (
                        <label className="block mb-2.5">
                          <span className="text-[11px] font-bold uppercase tracking-widest text-subtle">POS terminal used</span>
                          <select
                            value={line.terminalId ?? ''}
                            onChange={e => {
                              const terminal = enabledTerminals.find(t => t.id === e.target.value);
                              updateSplitLine(line.id, { terminalId: terminal?.id, terminalName: terminal?.name });
                            }}
                            className="mt-1 w-full h-11 px-3 bg-[var(--card)] border border-[var(--border-strong)] rounded-lg text-[13px] font-semibold text-[var(--text)] outline-none focus:border-[var(--primary)]"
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
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[15px] font-bold text-subtle pointer-events-none">₦</span>
                        <input
                          value={line.amount}
                          onChange={e => updateSplitLine(line.id, { amount: sanitiseAmountInput(e.target.value) })}
                          inputMode="decimal"
                          placeholder="0.00"
                          aria-label={`Amount for payment line ${index + 1} (${methodMeta[line.method].label})`}
                          className="w-full h-12 pl-8 pr-3 bg-[var(--card)] border-2 border-[var(--border-strong)] rounded-lg text-[17px] font-extrabold text-[var(--text)] tabular-nums placeholder:text-subtle outline-none focus:border-[var(--primary)] transition-colors"
                        />
                      </label>
                      <button
                        onClick={() => fillSplitRemaining(line)}
                        title="Fill this line with the balance still remaining after the other lines"
                        className="h-12 px-3 bg-[var(--primary-soft)] border border-[color-mix(in_srgb,var(--primary)_35%,transparent)] text-[var(--primary)] hover:border-[var(--primary)] rounded-lg text-[12px] font-bold transition-all whitespace-nowrap"
                      >
                        Fill remaining
                      </button>
                    </div>
                    {lineAmount > 0 && (
                      <div className="text-[11px] text-subtle mt-1.5 tabular-nums">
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

            <div className="grid grid-cols-3 gap-1.5">
              {(['cash', 'transfer', 'pos'] as PaymentMethod[]).map(method => (
                <button
                  key={method}
                  disabled={!methodUsable[method]}
                  onClick={() => setSplitLines(prev => [...prev, newSplitLine(method)])}
                  title={!methodUsable[method] ? (methodBlockReason(method) ?? undefined) : undefined}
                  className="h-11 flex items-center justify-center gap-1.5 bg-[var(--card)] border border-dashed border-[var(--border-strong)] text-muted hover:border-[var(--primary)] hover:text-[var(--primary)] disabled:opacity-40 disabled:cursor-not-allowed rounded-lg text-[12px] font-bold transition-all"
                >
                  <IconPlus size={13} /> {method === 'pos' ? 'POS' : methodMeta[method].label}
                </button>
              ))}
            </div>
            {(['transfer', 'pos'] as PaymentMethod[])
              .map(method => methodBlockReason(method))
              .filter((reason): reason is string => !!reason && !isLoadingStore)
              .map(reason => (
                <div key={reason} className="px-3 py-2 bg-[var(--warning-soft)] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-lg text-[11px] font-medium text-[var(--warning)]">
                  {reason}
                </div>
              ))}

            {splitLines.length > 0 && !split.valid && (
              <div className="px-3 py-2.5 bg-[var(--warning-soft)] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-lg">
                <div className="text-[11px] font-bold uppercase tracking-widest text-[var(--warning)] mb-1">Before you can complete</div>
                <ul className="list-disc pl-4 flex flex-col gap-0.5">
                  {split.errors.map(error => (
                    <li key={error} className="text-[12px] text-muted">{error}</li>
                  ))}
                </ul>
              </div>
            )}
            {split.valid && (
              <div className="px-3 py-2.5 bg-[var(--success-soft)] border border-[color-mix(in_srgb,var(--success)_30%,transparent)] rounded-lg text-[12px] font-semibold text-[var(--success)] break-words">
                {splitPaymentLabel(splitLines, split.change)}
              </div>
            )}

            <div className="flex-1" />
            {completeButton()}
          </div>
        )}
      </div>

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
        lines={completedSaleData?.lines}
        orderId={completedSaleData?.orderId}
        total={completedSaleData?.total ?? total}
        tax={completedSaleData?.tax ?? tax}
        subtotal={completedSaleData?.subtotal ?? subtotal}
        discount={completedSaleData?.discount ?? discountAmount}
        discountRate={completedSaleData?.discountRate ?? (discountEnabled && canDiscount ? discountRate : 0)}
        taxRate={taxRate}
        taxIncluded={taxIncluded}
        paymentMethod={completedSaleData?.paymentMethod || ''}
        staffName={completedSaleData?.staffName || ''}
        orderNumber={completedSaleData?.orderNumber}
      />
    </div>
  );
}
