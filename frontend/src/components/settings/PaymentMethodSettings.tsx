'use client';
import { useState } from 'react';
import { IconEdit, IconPlus, IconTrash } from '@/components/ui/Icons';
import { useStore, useUpdateStore } from '@/lib/hooks';
import {
  normalizePaymentMethods,
  type PaymentMethodConfig,
  type PosTerminalConfig,
  type TransferBank,
} from '@/lib/api/store';
import { SectionBar } from '@/components/shared/SectionBar';

/**
 * Settings → Payment Methods.
 *
 * The shop configures its own bank accounts (for transfers) and POS
 * machines here — there are no default banks or terminals. Toggles,
 * enable/disable and deletes save immediately (the pattern this screen
 * always used); add/edit uses a small inline form whose Save persists the
 * whole payment-method config through the store update API. The backend
 * merges settings field by field, so only `paymentMethods` is sent and
 * tax/discount settings are never touched from here.
 */

const MAX_BANKS = 20;
const MAX_TERMINALS = 20;

const inputCls = 'input w-full';
const labelCls = 'form-label';
const primaryBtnCls =
  'h-9 px-4 rounded-lg bg-[var(--primary)] text-white text-[13px] font-semibold transition-all hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed';
const ghostBtnCls =
  'h-9 px-4 bg-[var(--input-bg)] border border-[var(--border-strong)] text-muted hover:text-[var(--text)] rounded-lg text-[13px] font-semibold transition-all disabled:opacity-50 disabled:cursor-not-allowed';
const iconBtnCls =
  'w-8 h-8 flex items-center justify-center rounded-md bg-[var(--input-bg)] border border-[var(--border-strong)] text-muted transition-all disabled:opacity-50 disabled:cursor-not-allowed';

interface BankDraft {
  /** Existing bank id when editing; null when adding a new account. */
  id: string | null;
  bankName: string;
  accountName: string;
  accountNumber: string;
  enabled: boolean;
}

interface TerminalDraft {
  /** Existing terminal id when editing; null when adding a new machine. */
  id: string | null;
  name: string;
  provider: string;
  terminalId: string;
  enabled: boolean;
}

function newId(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${random}`;
}

function saveErrorMessage(error: unknown): string {
  const e = error as {
    response?: { data?: { error?: string } };
    message?: string;
  } | null;
  return (
    e?.response?.data?.error ||
    e?.message ||
    'Could not save payment methods. Please try again.'
  );
}

/** Client-side mirror of the backend bank validation. Returns an error or null. */
function validateBankDraft(
  draft: BankDraft,
  banks: TransferBank[],
): string | null {
  const bankName = draft.bankName.trim();
  const accountNumber = draft.accountNumber.trim();
  if (!bankName) return 'Bank name is required.';
  if (bankName.length > 80) return 'Bank name is too long (max 80 characters).';
  if (draft.accountName.trim().length > 120) {
    return 'Account name is too long (max 120 characters).';
  }
  if (accountNumber.length > 40) {
    return 'Account number is too long (max 40 characters).';
  }
  const duplicate = banks.some(
    (bank) =>
      bank.id !== draft.id &&
      bank.bankName.trim().toLowerCase() === bankName.toLowerCase() &&
      bank.accountNumber.trim().toLowerCase() === accountNumber.toLowerCase(),
  );
  if (duplicate) {
    return accountNumber
      ? `${bankName} account ${accountNumber} is already configured.`
      : `${bankName} is already configured — add an account number to tell two ${bankName} accounts apart.`;
  }
  return null;
}

/** Client-side mirror of the backend terminal validation. Returns an error or null. */
function validateTerminalDraft(
  draft: TerminalDraft,
  terminals: PosTerminalConfig[],
): string | null {
  const name = draft.name.trim();
  const terminalId = draft.terminalId.trim();
  if (!name) return 'Terminal name is required.';
  if (name.length > 80) return 'Terminal name is too long (max 80 characters).';
  if (draft.provider.trim().length > 80) {
    return 'Provider is too long (max 80 characters).';
  }
  if (terminalId.length > 64) {
    return 'Terminal ID is too long (max 64 characters).';
  }
  const others = terminals.filter((terminal) => terminal.id !== draft.id);
  if (others.some((t) => t.name.trim().toLowerCase() === name.toLowerCase())) {
    return `A POS terminal named "${name}" is already configured.`;
  }
  if (
    terminalId &&
    others.some((t) => t.terminalId.trim().toLowerCase() === terminalId.toLowerCase())
  ) {
    return `Terminal ID ${terminalId} is already configured.`;
  }
  return null;
}

function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: () => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onChange}
      disabled={disabled}
      aria-pressed={checked}
      aria-label={label}
      title={label}
      className={`w-12 h-7 shrink-0 rounded-full transition-all relative disabled:opacity-50 disabled:cursor-not-allowed ${
        checked ? 'bg-[var(--success)]' : 'bg-[var(--surface-2)] border border-[var(--border-strong)]'
      }`}
    >
      <div
        className={`absolute top-1 w-5 h-5 rounded-full bg-white shadow transition-all ${
          checked ? 'left-6' : 'left-1'
        }`}
      />
    </button>
  );
}

function DisabledBadge() {
  return (
    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[var(--surface-2)] border border-[var(--border-strong)] text-subtle">
      Disabled
    </span>
  );
}

export function PaymentMethodSettings() {
  const { data: store } = useStore();
  const updateStore = useUpdateStore();

  // Local copy of the persisted config. `null` means "not edited yet", so the
  // server value stays authoritative until the first change — no effect needed.
  // Normalising also migrates any legacy-shaped data defensively.
  const [methods, setMethods] = useState<PaymentMethodConfig | null>(null);
  const current = methods ?? normalizePaymentMethods(store?.settings?.paymentMethods);

  const [bankDraft, setBankDraft] = useState<BankDraft | null>(null);
  const [terminalDraft, setTerminalDraft] = useState<TerminalDraft | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const saving = updateStore.isPending;
  const banks = current.transfer.banks;
  const terminals = current.pos.terminals;
  const enabledBanks = banks.filter((bank) => bank.enabled);
  const enabledTerminals = terminals.filter((terminal) => terminal.enabled);

  const persist = (next: PaymentMethodConfig) => {
    const previous = current;
    setMethods(next);
    setSaveError(null);
    updateStore.mutate(
      { settings: { paymentMethods: next } },
      {
        onError: (error) => {
          // Put the screen back to what is actually saved.
          setMethods(previous);
          setSaveError(saveErrorMessage(error));
        },
      },
    );
  };

  const toggleCash = () => persist({ ...current, cash: !current.cash });

  const toggleTransfer = () =>
    persist({
      ...current,
      transfer: { ...current.transfer, enabled: !current.transfer.enabled },
    });

  const togglePos = () =>
    persist({ ...current, pos: { ...current.pos, enabled: !current.pos.enabled } });

  const openAddBank = () => {
    setTerminalDraft(null);
    setFormError(null);
    setBankDraft({ id: null, bankName: '', accountName: '', accountNumber: '', enabled: true });
  };

  const openEditBank = (bank: TransferBank) => {
    setTerminalDraft(null);
    setFormError(null);
    setBankDraft({
      id: bank.id,
      bankName: bank.bankName,
      accountName: bank.accountName,
      accountNumber: bank.accountNumber,
      enabled: bank.enabled,
    });
  };

  const saveBank = () => {
    if (!bankDraft) return;
    const error = validateBankDraft(bankDraft, banks);
    if (error) {
      setFormError(error);
      return;
    }
    const saved: TransferBank = {
      id: bankDraft.id ?? newId('bank'),
      bankName: bankDraft.bankName.trim(),
      accountName: bankDraft.accountName.trim(),
      accountNumber: bankDraft.accountNumber.trim(),
      enabled: bankDraft.enabled,
    };
    const nextBanks = bankDraft.id
      ? banks.map((bank) => (bank.id === bankDraft.id ? saved : bank))
      : [...banks, saved];
    setBankDraft(null);
    setFormError(null);
    persist({ ...current, transfer: { ...current.transfer, banks: nextBanks } });
  };

  const toggleBankEnabled = (bank: TransferBank) =>
    persist({
      ...current,
      transfer: {
        ...current.transfer,
        banks: banks.map((b) => (b.id === bank.id ? { ...b, enabled: !b.enabled } : b)),
      },
    });

  const removeBank = (bank: TransferBank) => {
    if (!confirm(`Remove ${bank.bankName} from transfer options?`)) return;
    if (bankDraft?.id === bank.id) setBankDraft(null);
    persist({
      ...current,
      transfer: { ...current.transfer, banks: banks.filter((b) => b.id !== bank.id) },
    });
  };

  const openAddTerminal = () => {
    setBankDraft(null);
    setFormError(null);
    setTerminalDraft({ id: null, name: '', provider: '', terminalId: '', enabled: true });
  };

  const openEditTerminal = (terminal: PosTerminalConfig) => {
    setBankDraft(null);
    setFormError(null);
    setTerminalDraft({
      id: terminal.id,
      name: terminal.name,
      provider: terminal.provider,
      terminalId: terminal.terminalId,
      enabled: terminal.enabled,
    });
  };

  const saveTerminal = () => {
    if (!terminalDraft) return;
    const error = validateTerminalDraft(terminalDraft, terminals);
    if (error) {
      setFormError(error);
      return;
    }
    const saved: PosTerminalConfig = {
      id: terminalDraft.id ?? newId('terminal'),
      name: terminalDraft.name.trim(),
      provider: terminalDraft.provider.trim(),
      terminalId: terminalDraft.terminalId.trim(),
      enabled: terminalDraft.enabled,
    };
    const nextTerminals = terminalDraft.id
      ? terminals.map((terminal) => (terminal.id === terminalDraft.id ? saved : terminal))
      : [...terminals, saved];
    setTerminalDraft(null);
    setFormError(null);
    persist({ ...current, pos: { ...current.pos, terminals: nextTerminals } });
  };

  const toggleTerminalEnabled = (terminal: PosTerminalConfig) =>
    persist({
      ...current,
      pos: {
        ...current.pos,
        terminals: terminals.map((t) =>
          t.id === terminal.id ? { ...t, enabled: !t.enabled } : t,
        ),
      },
    });

  const removeTerminal = (terminal: PosTerminalConfig) => {
    if (!confirm(`Remove ${terminal.name} from POS options?`)) return;
    if (terminalDraft?.id === terminal.id) setTerminalDraft(null);
    persist({
      ...current,
      pos: { ...current.pos, terminals: terminals.filter((t) => t.id !== terminal.id) },
    });
  };

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h3 className="text-[15px] font-bold text-[var(--text)]">Payment Methods</h3>
        <p className="text-[12px] text-subtle mt-0.5">
          Choose what the till accepts, and add the bank accounts and POS machines your
          shop actually uses. Changes save immediately.
        </p>
      </div>

      {saveError && (
        <div className="bg-[var(--danger-soft,var(--surface-2))] border border-[var(--danger)] rounded-xl px-4 py-3 text-[12px] font-semibold text-[var(--danger)]">
          {saveError}
        </div>
      )}

      {/* Cash */}
      <div className="flex flex-col gap-2">
        <SectionBar
          title="Cash"
          action={
            <Toggle
              checked={current.cash}
              onChange={toggleCash}
              label="Accept cash payments"
              disabled={saving}
            />
          }
        />
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl px-4 py-3 text-[12px] text-muted">
          Accept cash payments with change calculation.
          {!current.cash && ' Cash is switched off and will not be offered at the till.'}
        </div>
      </div>

      {/* Bank transfer */}
      <div className="flex flex-col gap-2">
        <SectionBar
          title="Bank transfer"
          action={
            <Toggle
              checked={current.transfer.enabled}
              onChange={toggleTransfer}
              label="Accept bank transfers"
              disabled={saving}
            />
          }
        />
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between gap-3">
            <div className="text-[12px] text-muted">
              Bank accounts customers can transfer into.
              {!current.transfer.enabled &&
                ' Bank transfer is switched off — these accounts will not be offered at the till.'}
              {current.transfer.enabled && enabledBanks.length === 0 && banks.length > 0 &&
                ' Every account is disabled, so transfer will not be offered at the till.'}
            </div>
            <button
              type="button"
              onClick={openAddBank}
              disabled={saving || banks.length >= MAX_BANKS}
              className={`${primaryBtnCls} flex items-center gap-1.5 shrink-0`}
            >
              <IconPlus size={14} /> Add bank account
            </button>
          </div>

          {banks.length === 0 && !bankDraft && (
            <div className="px-4 py-6 text-center">
              <div className="text-[13px] font-semibold text-[var(--text)]">
                No bank accounts configured yet
              </div>
              <p className="text-[12px] text-subtle mt-1">
                Add the bank account customers should transfer into. Until an enabled
                account is added, bank transfer cannot be taken at the till.
              </p>
              <button
                type="button"
                onClick={openAddBank}
                disabled={saving}
                className={`${primaryBtnCls} mt-3 inline-flex items-center gap-1.5`}
              >
                <IconPlus size={14} /> Add your first bank account
              </button>
            </div>
          )}

          {banks.map((bank) => (
            <div
              key={bank.id}
              className="px-4 py-3 border-b border-[var(--border)] last:border-b-0 flex items-center gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold text-[var(--text)] truncate">
                    {bank.bankName}
                  </span>
                  {!bank.enabled && <DisabledBadge />}
                </div>
                <div className="text-[11px] text-subtle truncate">
                  {[bank.accountName, bank.accountNumber].filter(Boolean).join(' · ') ||
                    'No account name or number recorded'}
                </div>
              </div>
              <Toggle
                checked={bank.enabled}
                onChange={() => toggleBankEnabled(bank)}
                label={`${bank.enabled ? 'Disable' : 'Enable'} ${bank.bankName}`}
                disabled={saving}
              />
              <button
                type="button"
                onClick={() => openEditBank(bank)}
                disabled={saving}
                title={`Edit ${bank.bankName}`}
                aria-label={`Edit ${bank.bankName}`}
                className={`${iconBtnCls} hover:text-[var(--text)]`}
              >
                <IconEdit size={13} />
              </button>
              <button
                type="button"
                onClick={() => removeBank(bank)}
                disabled={saving}
                title={`Remove ${bank.bankName}`}
                aria-label={`Remove ${bank.bankName}`}
                className={`${iconBtnCls} hover:text-[var(--danger)]`}
              >
                <IconTrash size={13} />
              </button>
            </div>
          ))}

          {banks.length >= MAX_BANKS && (
            <div className="px-4 py-2.5 text-[11px] text-subtle border-t border-[var(--border)]">
              You have reached the maximum of {MAX_BANKS} bank accounts.
            </div>
          )}

          {bankDraft && (
            <div className="px-4 py-4 bg-[var(--surface-2)] border-t border-[var(--border)]">
              <div className="text-[13px] font-semibold text-[var(--text)] mb-3">
                {bankDraft.id ? 'Edit bank account' : 'Add bank account'}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className={labelCls} htmlFor="bank-name">
                    Bank name *
                  </label>
                  <input
                    id="bank-name"
                    className={inputCls}
                    value={bankDraft.bankName}
                    maxLength={80}
                    placeholder="Your bank's name"
                    onChange={(e) => setBankDraft({ ...bankDraft, bankName: e.target.value })}
                  />
                </div>
                <div>
                  <label className={labelCls} htmlFor="bank-account-name">
                    Account name (optional)
                  </label>
                  <input
                    id="bank-account-name"
                    className={inputCls}
                    value={bankDraft.accountName}
                    maxLength={120}
                    placeholder="Name on the account"
                    onChange={(e) =>
                      setBankDraft({ ...bankDraft, accountName: e.target.value })
                    }
                  />
                </div>
                <div>
                  <label className={labelCls} htmlFor="bank-account-number">
                    Account number (optional)
                  </label>
                  <input
                    id="bank-account-number"
                    className={inputCls}
                    value={bankDraft.accountNumber}
                    maxLength={40}
                    inputMode="numeric"
                    placeholder="Account number"
                    onChange={(e) =>
                      setBankDraft({ ...bankDraft, accountNumber: e.target.value })
                    }
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 mt-3 text-[12px] text-muted cursor-pointer w-fit">
                <input
                  type="checkbox"
                  checked={bankDraft.enabled}
                  onChange={(e) => setBankDraft({ ...bankDraft, enabled: e.target.checked })}
                  className="w-4 h-4 accent-[var(--primary)]"
                />
                Enabled at the till
              </label>
              {formError && (
                <div className="mt-3 text-[12px] font-semibold text-[var(--danger)]">
                  {formError}
                </div>
              )}
              <div className="flex gap-2 mt-4">
                <button
                  type="button"
                  onClick={saveBank}
                  disabled={saving}
                  className={primaryBtnCls}
                >
                  {bankDraft.id ? 'Save changes' : 'Add bank account'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBankDraft(null);
                    setFormError(null);
                  }}
                  disabled={saving}
                  className={ghostBtnCls}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* POS machines */}
      <div className="flex flex-col gap-2">
        <SectionBar
          title="POS machines"
          action={
            <Toggle
              checked={current.pos.enabled}
              onChange={togglePos}
              label="Accept card payments via POS machines"
              disabled={saving}
            />
          }
        />
        <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between gap-3">
            <div className="text-[12px] text-muted">
              Card machines available at the till.
              {!current.pos.enabled &&
                ' POS payment is switched off — these machines will not be offered at the till.'}
              {current.pos.enabled && enabledTerminals.length === 0 && terminals.length > 0 &&
                ' Every machine is disabled, so card payment will not be offered at the till.'}
            </div>
            <button
              type="button"
              onClick={openAddTerminal}
              disabled={saving || terminals.length >= MAX_TERMINALS}
              className={`${primaryBtnCls} flex items-center gap-1.5 shrink-0`}
            >
              <IconPlus size={14} /> Add POS machine
            </button>
          </div>

          {terminals.length === 0 && !terminalDraft && (
            <div className="px-4 py-6 text-center">
              <div className="text-[13px] font-semibold text-[var(--text)]">
                No POS terminals configured yet
              </div>
              <p className="text-[12px] text-subtle mt-1">
                Add each card machine your shop uses. Until an enabled terminal is
                added, card payment cannot be taken at the till.
              </p>
              <button
                type="button"
                onClick={openAddTerminal}
                disabled={saving}
                className={`${primaryBtnCls} mt-3 inline-flex items-center gap-1.5`}
              >
                <IconPlus size={14} /> Add your first POS machine
              </button>
            </div>
          )}

          {terminals.map((terminal) => (
            <div
              key={terminal.id}
              className="px-4 py-3 border-b border-[var(--border)] last:border-b-0 flex items-center gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold text-[var(--text)] truncate">
                    {terminal.name}
                  </span>
                  {!terminal.enabled && <DisabledBadge />}
                </div>
                <div className="text-[11px] text-subtle truncate">
                  {[
                    terminal.provider,
                    terminal.terminalId ? `Terminal ID ${terminal.terminalId}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'No provider or terminal ID recorded'}
                </div>
              </div>
              <Toggle
                checked={terminal.enabled}
                onChange={() => toggleTerminalEnabled(terminal)}
                label={`${terminal.enabled ? 'Disable' : 'Enable'} ${terminal.name}`}
                disabled={saving}
              />
              <button
                type="button"
                onClick={() => openEditTerminal(terminal)}
                disabled={saving}
                title={`Edit ${terminal.name}`}
                aria-label={`Edit ${terminal.name}`}
                className={`${iconBtnCls} hover:text-[var(--text)]`}
              >
                <IconEdit size={13} />
              </button>
              <button
                type="button"
                onClick={() => removeTerminal(terminal)}
                disabled={saving}
                title={`Remove ${terminal.name}`}
                aria-label={`Remove ${terminal.name}`}
                className={`${iconBtnCls} hover:text-[var(--danger)]`}
              >
                <IconTrash size={13} />
              </button>
            </div>
          ))}

          {terminals.length >= MAX_TERMINALS && (
            <div className="px-4 py-2.5 text-[11px] text-subtle border-t border-[var(--border)]">
              You have reached the maximum of {MAX_TERMINALS} POS terminals.
            </div>
          )}

          {terminalDraft && (
            <div className="px-4 py-4 bg-[var(--surface-2)] border-t border-[var(--border)]">
              <div className="text-[13px] font-semibold text-[var(--text)] mb-3">
                {terminalDraft.id ? 'Edit POS machine' : 'Add POS machine'}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className={labelCls} htmlFor="terminal-name">
                    Terminal name *
                  </label>
                  <input
                    id="terminal-name"
                    className={inputCls}
                    value={terminalDraft.name}
                    maxLength={80}
                    placeholder="e.g. Counter 1 POS"
                    onChange={(e) =>
                      setTerminalDraft({ ...terminalDraft, name: e.target.value })
                    }
                  />
                </div>
                <div>
                  <label className={labelCls} htmlFor="terminal-provider">
                    Provider / bank (optional)
                  </label>
                  <input
                    id="terminal-provider"
                    className={inputCls}
                    value={terminalDraft.provider}
                    maxLength={80}
                    placeholder="Who issued this machine"
                    onChange={(e) =>
                      setTerminalDraft({ ...terminalDraft, provider: e.target.value })
                    }
                  />
                </div>
                <div>
                  <label className={labelCls} htmlFor="terminal-id">
                    Terminal ID (optional)
                  </label>
                  <input
                    id="terminal-id"
                    className={inputCls}
                    value={terminalDraft.terminalId}
                    maxLength={64}
                    placeholder="ID printed on slips"
                    onChange={(e) =>
                      setTerminalDraft({ ...terminalDraft, terminalId: e.target.value })
                    }
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 mt-3 text-[12px] text-muted cursor-pointer w-fit">
                <input
                  type="checkbox"
                  checked={terminalDraft.enabled}
                  onChange={(e) =>
                    setTerminalDraft({ ...terminalDraft, enabled: e.target.checked })
                  }
                  className="w-4 h-4 accent-[var(--primary)]"
                />
                Enabled at the till
              </label>
              {formError && (
                <div className="mt-3 text-[12px] font-semibold text-[var(--danger)]">
                  {formError}
                </div>
              )}
              <div className="flex gap-2 mt-4">
                <button
                  type="button"
                  onClick={saveTerminal}
                  disabled={saving}
                  className={primaryBtnCls}
                >
                  {terminalDraft.id ? 'Save changes' : 'Add POS machine'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTerminalDraft(null);
                    setFormError(null);
                  }}
                  disabled={saving}
                  className={ghostBtnCls}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="bg-[var(--warning-soft)] border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] rounded-xl p-4">
        <div className="text-[12px] font-semibold text-[var(--warning)]">Tip</div>
        <div className="text-[11px] text-muted mt-0.5">
          Disabling a method, bank account, or POS machine hides it from the POS
          terminal without deleting it. Changes are saved to the store record
          immediately.
        </div>
      </div>
    </div>
  );
}
