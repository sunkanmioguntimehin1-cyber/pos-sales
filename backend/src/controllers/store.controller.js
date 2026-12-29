import { Store } from '../models/store.model.js';
import { respondWithError } from '../utils/respondWithError.js';

/**
 * Payment-method configuration contract:
 *
 *   settings.paymentMethods = {
 *     cash: boolean,
 *     transfer: {
 *       enabled: boolean,
 *       banks: [{ id, bankName, accountName, accountNumber, enabled }],
 *     },
 *     pos: {
 *       enabled: boolean,
 *       terminals: [{ id, name, provider, terminalId, enabled }],
 *     },
 *   }
 *
 * The shop adds its own banks and POS terminals in Settings → Payment
 * Methods; there are no default banks or terminals. Reads always present
 * exactly this shape — legacy documents (hardcoded `gtb`/`firstbank`
 * booleans, terminals carrying a `type`) are migrated on read by
 * `presentStore`, and saving the new shape clears the legacy fields so a
 * deleted bank can never resurrect.
 */

const MAX_BANKS = 20;
const MAX_TERMINALS = 20;

const LIMITS = {
  id: 100,
  bankName: 80,
  accountName: 120,
  accountNumber: 40,
  terminalName: 80,
  provider: 80,
  terminalId: 64,
};

/** Legacy terminal `type` → the provider name shown for it after migration. */
const LEGACY_TERMINAL_PROVIDERS = { gtb: 'GTBank', firstbank: 'FirstBank', other: '' };

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads a string field for validation. Returns the trimmed value, `''` when
 * the field is absent, or `null` when it is present but not a string / over
 * its length cap — callers turn `null` into a 400 rather than silently
 * truncating something like an account number.
 */
function readString(value, maxLength) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length <= maxLength ? trimmed : null;
}

function readEnabled(value) {
  return typeof value === 'boolean' ? value : true;
}

/**
 * Validates a banks list from a write payload.
 * Returns `{ banks }` (normalised) or `{ error }` with a client-facing message.
 */
function validateBanks(input) {
  if (!Array.isArray(input)) {
    return { error: 'Payment methods: transfer.banks must be a list of bank accounts' };
  }
  if (input.length > MAX_BANKS) {
    return { error: `Payment methods: you can configure at most ${MAX_BANKS} bank accounts` };
  }

  const banks = [];
  const seenIds = new Set();
  const seenAccounts = new Set();

  for (const [index, entry] of input.entries()) {
    const label = `Bank account ${index + 1}`;
    if (!isPlainObject(entry)) {
      return { error: `${label}: each bank account must be an object` };
    }
    const id = readString(entry.id, LIMITS.id);
    const bankName = readString(entry.bankName, LIMITS.bankName);
    const accountName = readString(entry.accountName, LIMITS.accountName);
    const accountNumber = readString(entry.accountNumber, LIMITS.accountNumber);

    if (!id) return { error: `${label}: an id is required (max ${LIMITS.id} characters)` };
    if (bankName === null || !bankName) {
      return { error: `${label}: bank name is required (max ${LIMITS.bankName} characters)` };
    }
    if (accountName === null) {
      return { error: `${label}: account name is too long (max ${LIMITS.accountName} characters)` };
    }
    if (accountNumber === null) {
      return { error: `${label}: account number is too long (max ${LIMITS.accountNumber} characters)` };
    }
    if (seenIds.has(id)) {
      return { error: `Payment methods: duplicate bank account id "${id}"` };
    }
    const accountKey = `${bankName.toLowerCase()}|${accountNumber.toLowerCase()}`;
    if (seenAccounts.has(accountKey)) {
      return {
        error: accountNumber
          ? `Payment methods: ${bankName} account ${accountNumber} is already configured`
          : `Payment methods: ${bankName} is already configured — add an account number to tell two ${bankName} accounts apart`,
      };
    }
    seenIds.add(id);
    seenAccounts.add(accountKey);
    banks.push({ id, bankName, accountName, accountNumber, enabled: readEnabled(entry.enabled) });
  }

  return { banks };
}

/**
 * Validates a terminals list from a write payload. Legacy entries that carry
 * a `type` instead of `provider` are accepted and converted, so an old
 * client saving the terminal list cannot wipe the provider information.
 * Returns `{ terminals }` (normalised) or `{ error }`.
 */
function validateTerminals(input) {
  if (!Array.isArray(input)) {
    return { error: 'Payment methods: pos.terminals must be a list of POS terminals' };
  }
  if (input.length > MAX_TERMINALS) {
    return { error: `Payment methods: you can configure at most ${MAX_TERMINALS} POS terminals` };
  }

  const terminals = [];
  const seenIds = new Set();
  const seenNames = new Set();
  const seenTerminalIds = new Set();

  for (const [index, entry] of input.entries()) {
    const label = `POS terminal ${index + 1}`;
    if (!isPlainObject(entry)) {
      return { error: `${label}: each POS terminal must be an object` };
    }
    const id = readString(entry.id, LIMITS.id);
    const name = readString(entry.name, LIMITS.terminalName);
    let provider = readString(entry.provider, LIMITS.provider);
    const terminalId = readString(entry.terminalId, LIMITS.terminalId);
    if (provider === '' && typeof entry.type === 'string') {
      provider = LEGACY_TERMINAL_PROVIDERS[entry.type] ?? '';
    }

    if (!id) return { error: `${label}: an id is required (max ${LIMITS.id} characters)` };
    if (name === null || !name) {
      return { error: `${label}: terminal name is required (max ${LIMITS.terminalName} characters)` };
    }
    if (provider === null) {
      return { error: `${label}: provider is too long (max ${LIMITS.provider} characters)` };
    }
    if (terminalId === null) {
      return { error: `${label}: terminal ID is too long (max ${LIMITS.terminalId} characters)` };
    }
    if (seenIds.has(id)) {
      return { error: `Payment methods: duplicate POS terminal id "${id}"` };
    }
    const nameKey = name.toLowerCase();
    if (seenNames.has(nameKey)) {
      return { error: `Payment methods: a POS terminal named "${name}" is already configured` };
    }
    if (terminalId) {
      const terminalIdKey = terminalId.toLowerCase();
      if (seenTerminalIds.has(terminalIdKey)) {
        return { error: `Payment methods: terminal ID ${terminalId} is already configured` };
      }
      seenTerminalIds.add(terminalIdKey);
    }
    seenIds.add(id);
    seenNames.add(nameKey);
    terminals.push({ id, name, provider, terminalId, enabled: readEnabled(entry.enabled) });
  }

  return { terminals };
}

function presentBank(bank) {
  return {
    id: String(bank.id ?? ''),
    bankName: String(bank.bankName ?? ''),
    accountName: String(bank.accountName ?? ''),
    accountNumber: String(bank.accountNumber ?? ''),
    enabled: bank.enabled !== false,
  };
}

function presentTerminal(terminal) {
  return {
    id: String(terminal.id ?? ''),
    name: String(terminal.name ?? ''),
    provider:
      typeof terminal.provider === 'string' && terminal.provider
        ? terminal.provider
        : (LEGACY_TERMINAL_PROVIDERS[terminal.type] ?? ''),
    terminalId: String(terminal.terminalId ?? ''),
    enabled: terminal.enabled !== false,
  };
}

/**
 * Serialises the store with payment methods in the current contract shape,
 * migrating legacy documents on read:
 *
 * - If no banks are configured but a legacy `transfer.gtb` /
 *   `transfer.firstbank` flag is true, that bank is presented as a
 *   synthesised account (`legacy-gtb` / `legacy-firstbank`, empty account
 *   name/number) so existing shops keep accepting those transfers until
 *   they edit the list — at which point the new shape is saved and the
 *   legacy flags are cleared.
 * - Legacy terminals (`type: 'gtb' | 'firstbank' | 'other'`) are presented
 *   with `provider` mapped from the type and an empty `terminalId`.
 * - Legacy boolean flags are never presented.
 */
/** Payment-method config in the current contract shape (legacy migrated). */
export function presentPaymentMethods(pmInput) {
  const pm = isPlainObject(pmInput) ? pmInput : {};
  const transfer = isPlainObject(pm.transfer) ? pm.transfer : {};
  const pos = isPlainObject(pm.pos) ? pm.pos : {};
  let banks = Array.isArray(transfer.banks) ? transfer.banks.map(presentBank) : [];
  if (banks.length === 0) {
    if (transfer.gtb === true) banks.push({ id: 'legacy-gtb', bankName: 'GTBank', accountName: '', accountNumber: '', enabled: true });
    if (transfer.firstbank === true) banks.push({ id: 'legacy-firstbank', bankName: 'FirstBank', accountName: '', accountNumber: '', enabled: true });
  }
  const terminals = Array.isArray(pos.terminals) ? pos.terminals.map(presentTerminal) : [];
  return {
    cash: pm.cash !== false,
    transfer: { enabled: transfer.enabled !== false, banks },
    pos: { enabled: pos.enabled !== false, terminals },
  };
}

function presentStore(store) {
  const obj = store.toObject();
  obj.settings = {
    ...obj.settings,
    paymentMethods: presentPaymentMethods(obj.settings?.paymentMethods),
  };
  return obj;
}

export async function getStore(_req, res) {
  try {
    let store = await Store.findOne();
    if (!store) {
      store = await Store.create({ name: 'My Store' });
    }

    res.json({ store: presentStore(store) });
  } catch (error) {
    respondWithError(res, error, { context: 'Get store error', message: 'Failed to get store' });
  }
}

export async function updateStore(req, res) {
  try {
    const { name, description, logo, settings } = req.body ?? {};

    // Validate payment methods before touching the document, so a rejected
    // payload changes nothing at all.
    let validatedBanks;
    let validatedTerminals;
    const pm = isPlainObject(settings) ? settings.paymentMethods : undefined;
    if (pm !== undefined && !isPlainObject(pm)) {
      return res.status(400).json({ error: 'Payment methods must be an object' });
    }
    if (isPlainObject(pm?.transfer) && pm.transfer.banks !== undefined) {
      const result = validateBanks(pm.transfer.banks);
      if (result.error) return res.status(400).json({ error: result.error });
      validatedBanks = result.banks;
    } else if (pm?.transfer !== undefined && !isPlainObject(pm.transfer)) {
      return res.status(400).json({ error: 'Payment methods: transfer must be an object' });
    }
    if (isPlainObject(pm?.pos) && pm.pos.terminals !== undefined) {
      const result = validateTerminals(pm.pos.terminals);
      if (result.error) return res.status(400).json({ error: result.error });
      validatedTerminals = result.terminals;
    } else if (pm?.pos !== undefined && !isPlainObject(pm.pos)) {
      return res.status(400).json({ error: 'Payment methods: pos must be an object' });
    }

    let store = await Store.findOne();
    if (!store) {
      store = await Store.create({ name: 'My Store' });
    }

    if (name !== undefined) store.name = name;
    if (description !== undefined) store.description = description;
    if (logo !== undefined) store.logo = logo;
    if (settings) {
      if (settings.primaryColor) store.settings.primaryColor = settings.primaryColor;
      if (settings.accentColor) store.settings.accentColor = settings.accentColor;
      if (settings.theme) store.settings.theme = settings.theme;
      if (settings.tax) {
        const t = settings.tax;
        if (typeof t.rate === 'number' && t.rate >= 0 && t.rate <= 100) {
          store.settings.tax.rate = t.rate;
        }
        if (typeof t.number === 'string') {
          store.settings.tax.number = t.number;
        }
        if (typeof t.includedInPrice === 'boolean') {
          store.settings.tax.includedInPrice = t.includedInPrice;
        }
        if (typeof t.showOnReceiptAndCheckout === 'boolean') {
          store.settings.tax.showOnReceiptAndCheckout = t.showOnReceiptAndCheckout;
        }
      }
      // Store-wide discount the till may apply. Same shape/validation as tax:
      // the rate is a percentage, so it must sit within 0–100.
      if (settings.discount && typeof settings.discount.rate === 'number') {
        const rate = settings.discount.rate;
        if (rate >= 0 && rate <= 100) {
          store.settings.discount.rate = rate;
        }
      }
      // Security settings. Only the manager passcode-reset toggle lives
      // here for now; a missing `security` object on a document seeded
      // before it existed is created by the assignment below.
      if (isPlainObject(settings.security)) {
        if (typeof settings.security.managersMayResetPasscodes === 'boolean') {
          if (!store.settings.security) store.settings.security = {};
          store.settings.security.managersMayResetPasscodes =
            settings.security.managersMayResetPasscodes;
        }
      }
      // Payment methods merge field by field like the rest of settings, so
      // a partial payload (e.g. only the cash toggle) leaves the configured
      // banks/terminals — and any not-yet-migrated legacy flags — untouched.
      // Legacy `gtb`/`firstbank` booleans in a payload are ignored: the
      // configured lists are the only source of truth now.
      if (isPlainObject(pm)) {
        const paymentMethods = store.settings.paymentMethods;
        if (typeof pm.cash === 'boolean') paymentMethods.cash = pm.cash;
        if (isPlainObject(pm.transfer)) {
          if (typeof pm.transfer.enabled === 'boolean') {
            paymentMethods.transfer.enabled = pm.transfer.enabled;
          }
          if (validatedBanks !== undefined) {
            paymentMethods.transfer.banks = validatedBanks;
            // The new shape is now persisted; clear the legacy flags so a
            // bank the shop just deleted cannot be resurrected on read.
            paymentMethods.transfer.gtb = undefined;
            paymentMethods.transfer.firstbank = undefined;
          }
        }
        if (isPlainObject(pm.pos)) {
          if (typeof pm.pos.enabled === 'boolean') {
            paymentMethods.pos.enabled = pm.pos.enabled;
          }
          if (validatedTerminals !== undefined) {
            paymentMethods.pos.terminals = validatedTerminals;
            paymentMethods.pos.gtb = undefined;
            paymentMethods.pos.firstbank = undefined;
          }
        }
      }
    }

    await store.save();

    res.json({ store: presentStore(store) });
  } catch (error) {
    respondWithError(res, error, { context: 'Update store error', message: 'Failed to update store' });
  }
}
