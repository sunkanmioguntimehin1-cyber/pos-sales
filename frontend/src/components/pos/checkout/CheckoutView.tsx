'use client';
import { IconChevronLeft, IconLock } from '@/components/ui/Icons';
import { formatMoney } from '@/lib/utils/currency';
import type {
  CartItem,
  Customer,
  PayView,
  PaymentMethod,
  PosTerminalConfig,
  TransferBank,
} from '../types';
import type { DiscountRequest } from '@/lib/api/discountRequests';
import type { SplitLine, SplitValidation } from '../lib/checkout';
import { MethodPicker } from './MethodPicker';
import { CashTender } from './CashTender';
import { TransferTender } from './TransferTender';
import { PosTender } from './PosTender';
import { SplitTender } from './SplitTender';
import { OrderSummary } from './OrderSummary';

interface CheckoutViewProps {
  cart: CartItem[];
  totalItems: number;
  activeBranchName?: string;
  selectedCustomer: Customer | null;
  subtotal: number;
  tax: number;
  taxRate: number;
  taxIncluded: boolean;
  /**
   * "Show tax on the receipt and checkout" (Settings → Tax Settings).
   * Display-only: passed through to the checkout summary. Defaults to true.
   */
  showTax?: boolean;
  discountAmount: number;
  discountRate: number;
  /** The open discount request for this sale, if one was asked for. */
  discountRequest: DiscountRequest | null;
  /** Open the request modal. */
  onRequestDiscount: () => void;
  /** Cancel the open discount request. */
  onCancelDiscountRequest: () => void;
  total: number;

  cashEnabled: boolean;
  transferEnabled: boolean;
  posEnabled: boolean;
  availableMethods: number;
  methodBlockReason: (method: PaymentMethod) => string | null;
  methodUsable: Record<PaymentMethod, boolean>;
  isLoadingStore: boolean;
  enabledBanks: TransferBank[];
  enabledTerminals: PosTerminalConfig[];

  payView: PayView;
  onSelectMethod: (view: PayView) => void;
  cashInput: string;
  cashNum: number;
  change: number;
  onNumPad: (key: string) => void;
  onSetCash: (value: string) => void;
  selectedBankId: string | null;
  onSelectBank: (id: string) => void;
  selectedTerminalId: string | null;
  onSelectTerminal: (id: string) => void;

  splitLines: SplitLine[];
  split: SplitValidation;
  onChangeSplitMethod: (line: SplitLine, method: PaymentMethod) => void;
  onUpdateSplitLine: (id: string, patch: Partial<SplitLine>) => void;
  onRemoveSplitLine: (id: string) => void;
  onAddSplitLine: (method: PaymentMethod) => void;
  onFillSplitRemaining: (line: SplitLine) => void;

  canComplete: boolean;
  onChangeSize: (lineKey: string) => void;
  onBack: () => void;
  onComplete: () => void;
  onPrintProForma: () => void;
}

export function CheckoutView({
  cart,
  totalItems,
  activeBranchName,
  selectedCustomer,
  subtotal,
  tax,
  taxRate,
  taxIncluded,
  showTax = true,
  discountAmount,
  discountRate,
  discountRequest,
  onRequestDiscount,
  onCancelDiscountRequest,
  total,
  cashEnabled,
  transferEnabled,
  posEnabled,
  availableMethods,
  methodBlockReason,
  methodUsable,
  isLoadingStore,
  enabledBanks,
  enabledTerminals,
  payView,
  onSelectMethod,
  cashInput,
  cashNum,
  change,
  onNumPad,
  onSetCash,
  selectedBankId,
  onSelectBank,
  selectedTerminalId,
  onSelectTerminal,
  splitLines,
  split,
  onChangeSplitMethod,
  onUpdateSplitLine,
  onRemoveSplitLine,
  onAddSplitLine,
  onFillSplitRemaining,
  canComplete,
  onChangeSize,
  onBack,
  onComplete,
  onPrintProForma,
}: CheckoutViewProps) {
  const warnings = (['cash', 'transfer', 'pos'] as PaymentMethod[])
    .map(methodBlockReason)
    .filter((reason): reason is string => !!reason && !isLoadingStore);

  const blockedHint = canComplete
    ? undefined
    : payView === 'cash'
      ? cashNum > 0
        ? `${formatMoney(Math.max(total - cashNum, 0))} is still short`
        : 'Enter the cash received from the customer'
      : payView === 'transfer'
        ? 'Select the bank account that received the transfer'
        : payView === 'pos'
          ? 'Select the POS terminal used'
          : splitLines.length === 0
            ? 'Add at least one split-payment line'
            : (split.errors[0] ?? 'Check the split-payment lines');

  return (
    <div className="flex flex-col gap-3 md:h-[calc(100dvh-96px)] md:min-h-0">
      <header className="flex flex-shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2.5 shadow-[var(--shadow-xs)]">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 text-[12px] font-semibold text-muted transition-all hover:border-[var(--border-strong)] hover:text-[var(--text)]"
          >
            <IconChevronLeft size={14} /> Back to sale
          </button>
          <div className="h-5 w-px bg-[var(--border)]" />
          <div className="min-w-0">
            <div className="text-[14px] font-bold text-[var(--text)]">Checkout</div>
            <div className="truncate text-[11px] text-subtle">
              {totalItems} item{totalItems !== 1 ? 's' : ''}
              {activeBranchName ? ` · ${activeBranchName}` : ''}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-subtle">
          <IconLock size={12} /> Staff PIN confirms this sale
        </div>
      </header>

      <div className="grid flex-1 gap-4 md:min-h-0 md:grid-cols-[minmax(0,1fr)_310px] xl:grid-cols-[minmax(0,1fr)_380px]">
        <section className="scroll-area flex min-h-0 flex-col gap-3 md:overflow-y-auto md:pr-1">
          <div className="rounded-2xl border border-[color-mix(in_srgb,var(--primary)_28%,transparent)] bg-[var(--primary-soft)] p-4">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-widest text-[var(--primary)]">
                  Amount due
                </div>
                <div className="mt-0.5 text-[11.5px] text-muted">
                  {totalItems} item{totalItems !== 1 ? 's' : ''}
                  {selectedCustomer ? ` · ${selectedCustomer.name}` : ' · Walk-in customer'}
                </div>
              </div>
              <div className="text-[38px] font-extrabold leading-none tabular-nums text-[var(--primary)]">
                {formatMoney(total)}
              </div>
            </div>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="text-[13px] font-bold text-[var(--text)]">How is the customer paying?</h2>
              <span className="text-[10.5px] text-subtle">Choose one method</span>
            </div>
            <MethodPicker
              payView={payView}
              onChange={onSelectMethod}
              cashEnabled={cashEnabled}
              transferEnabled={transferEnabled}
              posEnabled={posEnabled}
              availableMethods={availableMethods}
              methodBlockReason={methodBlockReason}
              isLoadingStore={isLoadingStore}
            />
            {warnings.length > 0 && (
              <div className="mt-2 flex flex-col gap-1">
                {warnings.map((reason) => (
                  <div
                    key={reason}
                    className="rounded-lg border border-[color-mix(in_srgb,var(--warning)_25%,transparent)] bg-[var(--warning-soft)] px-3 py-2 text-[11px] font-medium text-[var(--warning)]"
                  >
                    {reason}
                  </div>
                ))}
              </div>
            )}
            {availableMethods === 0 && !isLoadingStore && (
              <div className="mt-2 rounded-lg border border-[color-mix(in_srgb,var(--danger)_25%,transparent)] bg-[var(--danger-soft)] px-3 py-2 text-[11px] font-medium text-[var(--danger)]">
                No payment method is usable at this till. Configure at least one in Settings →
                Payment Methods.
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-3.5 shadow-[var(--shadow-xs)]">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <h2 className="text-[13px] font-bold text-[var(--text)]">
                {payView === 'cash'
                  ? 'Cash payment'
                  : payView === 'transfer'
                    ? 'Bank transfer'
                    : payView === 'pos'
                      ? 'POS machine payment'
                      : 'Split payment'}
              </h2>
              <span className="text-[10.5px] text-subtle">
                {payView === 'cash'
                  ? 'Enter the cash received'
                  : payView === 'transfer'
                    ? 'Confirm the transfer landed'
                    : payView === 'pos'
                      ? 'Charge the terminal'
                      : 'Cover the full amount'}
              </span>
            </div>

            {payView === 'cash' && (
              <CashTender
                total={total}
                cashInput={cashInput}
                cashNum={cashNum}
                change={change}
                onNumPad={onNumPad}
                onSetCash={onSetCash}
              />
            )}

            {payView === 'transfer' && (
              <TransferTender
                total={total}
                banks={enabledBanks}
                selectedBankId={selectedBankId}
                onSelectBank={onSelectBank}
              />
            )}

            {payView === 'pos' && (
              <PosTender
                total={total}
                terminals={enabledTerminals}
                selectedTerminalId={selectedTerminalId}
                onSelectTerminal={onSelectTerminal}
              />
            )}

            {payView === 'split' && (
              <SplitTender
                total={total}
                lines={splitLines}
                split={split}
                banks={enabledBanks}
                terminals={enabledTerminals}
                methodUsable={methodUsable}
                methodBlockReason={methodBlockReason}
                onChangeMethod={onChangeSplitMethod}
                onUpdateLine={onUpdateSplitLine}
                onRemoveLine={onRemoveSplitLine}
                onAddLine={onAddSplitLine}
                onFillRemaining={onFillSplitRemaining}
              />
            )}
          </div>
        </section>

        <div className="min-h-0 md:overflow-y-auto">
          <OrderSummary
            cart={cart}
            totalItems={totalItems}
            subtotal={subtotal}
            tax={tax}
            taxRate={taxRate}
            taxIncluded={taxIncluded}
            showTax={showTax}
            discountAmount={discountAmount}
            discountRate={discountRate}
            total={total}
            selectedCustomer={selectedCustomer}
            activeBranchName={activeBranchName}
            canComplete={canComplete}
            blockedHint={blockedHint}
            discountRequest={discountRequest}
            onRequestDiscount={onRequestDiscount}
            onCancelDiscountRequest={onCancelDiscountRequest}
            onChangeSize={onChangeSize}
            onComplete={onComplete}
            onPrintProForma={onPrintProForma}
          />
        </div>
      </div>
    </div>
  );
}
