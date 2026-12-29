import api from './axios';

/**
 * A bank account the shop accepts transfers into, configured in
 * Settings → Payment Methods. There are no default banks — a fresh shop
 * starts with none and adds its own.
 */
export interface TransferBank {
  id: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  enabled: boolean;
}

/**
 * A POS machine the shop accepts card payments on, configured in
 * Settings → Payment Methods. There are no default terminals.
 * (Named `PosTerminalConfig` to avoid clashing with the `POSTerminalScreen`
 * component; `POSTerminal` below is a legacy alias.)
 */
export interface PosTerminalConfig {
  id: string;
  name: string;
  /** Bank/provider that issued the terminal, e.g. the acquiring bank. */
  provider: string;
  /** The terminal ID printed on slips, if the shop records it. */
  terminalId: string;
  enabled: boolean;
}

/** @deprecated Use {@link PosTerminalConfig}. */
export type POSTerminal = PosTerminalConfig;

export interface TransferConfig {
  enabled: boolean;
  banks: TransferBank[];
}

export interface PosConfig {
  enabled: boolean;
  terminals: PosTerminalConfig[];
}

/** @deprecated Use {@link PosConfig}. */
export type POSConfig = PosConfig;

export interface PaymentMethodConfig {
  cash: boolean;
  transfer: TransferConfig;
  pos: PosConfig;
}

/**
 * Loose shape accepted by the helpers below: the current contract, the
 * legacy hardcoded-bank shape (`transfer.gtb` / `transfer.firstbank`
 * booleans, terminals carrying `type: 'gtb' | 'firstbank' | 'other'`), or
 * anything partial/missing. The backend already migrates legacy stores on
 * read; these helpers stay defensive so the POS never crashes on old or
 * cached data.
 */
export interface PaymentMethodsLike {
  cash?: boolean;
  transfer?: {
    enabled?: boolean;
    banks?: Array<Partial<TransferBank> | null | undefined>;
    /** Legacy hardcoded-bank flags. */
    gtb?: boolean;
    firstbank?: boolean;
  } | null;
  pos?: {
    enabled?: boolean;
    terminals?: Array<
      | (Partial<PosTerminalConfig> & { type?: string })
      | null
      | undefined
    >;
    /** Legacy hardcoded-bank flags. */
    gtb?: boolean;
    firstbank?: boolean;
  } | null;
}

const LEGACY_TERMINAL_PROVIDERS: Record<string, string> = {
  gtb: 'GTBank',
  firstbank: 'FirstBank',
  other: '',
};

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function fallbackId(prefix: string, label: string, index: number): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return slug ? `${prefix}-${slug}` : `${prefix}-${index + 1}`;
}

/**
 * Every bank account the shop has configured, enabled or not, in configured
 * order. Legacy data with no `banks` list synthesises an entry only for each
 * legacy flag that is actually `true` — a shop that never had GTBank /
 * FirstBank switched on gets an empty list, never a default bank.
 */
export function getConfiguredBanks(
  paymentMethods: PaymentMethodsLike | null | undefined,
): TransferBank[] {
  const transfer = paymentMethods?.transfer;
  const rawBanks = Array.isArray(transfer?.banks) ? transfer.banks : [];

  const banks: TransferBank[] = [];
  const seenIds = new Set<string>();
  rawBanks.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const bankName = cleanString(entry.bankName);
    if (!bankName) return;
    const id = cleanString(entry.id) || fallbackId('bank', bankName, index);
    if (seenIds.has(id)) return;
    seenIds.add(id);
    banks.push({
      id,
      bankName,
      accountName: cleanString(entry.accountName),
      accountNumber: cleanString(entry.accountNumber),
      enabled: entry.enabled !== false,
    });
  });

  if (banks.length === 0 && transfer) {
    if (transfer.gtb === true) {
      banks.push({
        id: 'legacy-gtb',
        bankName: 'GTBank',
        accountName: '',
        accountNumber: '',
        enabled: true,
      });
    }
    if (transfer.firstbank === true) {
      banks.push({
        id: 'legacy-firstbank',
        bankName: 'FirstBank',
        accountName: '',
        accountNumber: '',
        enabled: true,
      });
    }
  }

  return banks;
}

/**
 * Bank accounts available at the till right now: configured, individually
 * enabled, and the transfer method itself not switched off. Use
 * {@link getConfiguredBanks} when you need disabled accounts too (Settings).
 */
export function getEnabledBanks(
  paymentMethods: PaymentMethodsLike | null | undefined,
): TransferBank[] {
  if (paymentMethods?.transfer?.enabled === false) return [];
  return getConfiguredBanks(paymentMethods).filter((bank) => bank.enabled);
}

/**
 * Every POS terminal the shop has configured, enabled or not, in configured
 * order. Legacy terminals (`type: 'gtb' | 'firstbank' | 'other'`, no
 * provider/terminalId) are mapped to the current shape; no terminals are
 * ever invented — an unconfigured shop gets an empty list.
 */
export function getConfiguredTerminals(
  paymentMethods: PaymentMethodsLike | null | undefined,
): PosTerminalConfig[] {
  const rawTerminals = Array.isArray(paymentMethods?.pos?.terminals)
    ? paymentMethods.pos.terminals
    : [];

  const terminals: PosTerminalConfig[] = [];
  const seenIds = new Set<string>();
  rawTerminals.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const name = cleanString(entry.name);
    if (!name) return;
    const id = cleanString(entry.id) || fallbackId('terminal', name, index);
    if (seenIds.has(id)) return;
    seenIds.add(id);
    terminals.push({
      id,
      name,
      provider:
        cleanString(entry.provider) ||
        LEGACY_TERMINAL_PROVIDERS[cleanString(entry.type)] ||
        '',
      terminalId: cleanString(entry.terminalId),
      enabled: entry.enabled !== false,
    });
  });

  return terminals;
}

/**
 * POS terminals available at the till right now: configured, individually
 * enabled, and the POS method itself not switched off. Use
 * {@link getConfiguredTerminals} when you need disabled terminals too.
 */
export function getEnabledTerminals(
  paymentMethods: PaymentMethodsLike | null | undefined,
): PosTerminalConfig[] {
  if (paymentMethods?.pos?.enabled === false) return [];
  return getConfiguredTerminals(paymentMethods).filter((terminal) => terminal.enabled);
}

/**
 * The full payment-method config in the current contract shape, whatever
 * shape came in. Missing flags default to enabled (matching the backend);
 * missing banks/terminals default to empty lists — never to a default bank.
 */
export function normalizePaymentMethods(
  paymentMethods: PaymentMethodsLike | null | undefined,
): PaymentMethodConfig {
  return {
    cash: paymentMethods?.cash !== false,
    transfer: {
      enabled: paymentMethods?.transfer?.enabled !== false,
      banks: getConfiguredBanks(paymentMethods),
    },
    pos: {
      enabled: paymentMethods?.pos?.enabled !== false,
      terminals: getConfiguredTerminals(paymentMethods),
    },
  };
}

export interface StoreTaxConfig {
  /** Tax rate (%). */
  rate: number;
  number: string;
  /**
   * "Selling prices include tax": the customer pays the selling price and
   * the tax portion inside it is extracted for the receipt/order, never
   * added on top (POS tax toggle disabled). When false, the POS toggle
   * starts off (no tax) and switching it on adds tax on top. New stores
   * default to true server-side; existing stores keep their stored value.
   */
  includedInPrice: boolean;
  /**
   * "Show tax on the receipt and checkout" (Settings → Tax Settings).
   * Display-only: when false, the tax line is hidden from the POS
   * checkout totals and from every customer-facing receipt (printed,
   * on-screen, emailed). Tax is still calculated and recorded on every
   * order and still appears in Accounting and tax reports. Default true;
   * stores saved before this setting existed read as true (`?? true`).
   */
  showOnReceiptAndCheckout?: boolean;
}

/** Store-wide discount the till may apply. `rate` is a percentage. */
export interface StoreDiscountConfig {
  rate: number;
}

/**
 * Security settings (Settings → Security, admin only).
 * `managersMayResetPasscodes`: when true, a manager may reset the POS
 * passcode of staff in their own branch only (never admins, never
 * cross-branch — enforced server-side). Default false.
 */
export interface StoreSecurityConfig {
  managersMayResetPasscodes: boolean;
}

export interface Store {
  id: string;
  name: string;
  description?: string;
  logo?: string;
  settings: {
    primaryColor: string;
    accentColor: string;
    theme: 'dark' | 'light' | 'gold';
    tax?: StoreTaxConfig;
    discount?: StoreDiscountConfig;
    security?: StoreSecurityConfig;
    paymentMethods: PaymentMethodConfig;
  };
  createdAt: string;
}

/**
 * The backend merges settings field by field, so a partial payload is valid
 * here even though the stored `settings` object is complete.
 */
export type UpdateStoreData = Partial<Omit<Store, 'settings'>> & {
  settings?: Partial<Store['settings']>;
};

export const storeApi = {
  get: () =>
    api.get<{ store: Store }>('/api/store').then(res => res.data.store),

  update: (data: UpdateStoreData) =>
    api.put<{ store: Store }>('/api/store', data).then(res => res.data.store),
};
