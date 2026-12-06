'use client';
import { useEffect, useMemo, useState } from 'react';
import {
  IconSearch, IconPlus, IconRefresh, IconAlertTriangle, IconCheck,
} from '@/components/ui/Icons';
import { Modal } from '@/components/ui/Modal';
import { SidePanel } from '@/components/ui/SidePanel';
import { SectionBar, formLabelCls } from '@/components/shared/SectionBar';
import { useBranches, useStaff } from '@/lib/hooks';
import {
  useSupportTickets, useSupportTicket, useSupportCounts, useSupportAssignees,
  useCreateSupportTicket, useAddSupportComment, useUpdateSupportTicket,
  SUPPORT_TYPE_LABELS, SUPPORT_STATUS_LABELS, SUPPORT_PRIORITY_LABELS,
  getTicketBranchName, getTicketReporterName, getTicketCreatorName,
  getTicketAssigneeName, getTicketRef,
  type SupportTicket, type SupportType, type SupportStatus, type SupportPriority,
} from '@/lib/hooks/useSupport';
import { useCan } from '@/lib/auth/can';

/**
 * Support: staff/branch reports and customer product requests.
 *
 * The server scopes visibility (own branch for staff/branch logins, every
 * branch for `support:manage` admins); this screen only mirrors that for
 * labels/filters — e.g. the branch filter is only offered to admins,
 * because a branch login filtering by another branch can only ever get an
 * empty list back.
 */

const field =
  'h-9 px-3 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] outline-none focus:border-[var(--primary)] focus:shadow-[var(--ring)] transition-all';
const textareaField =
  'w-full px-3 py-2 bg-[var(--surface-2)] border border-[var(--border-strong)] rounded-lg text-[var(--text)] text-[13px] outline-none focus:border-[var(--primary)] focus:shadow-[var(--ring)] transition-all resize-y';

const fmtDate = (iso: string) => {
  const date = new Date(iso);
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
    hour: '2-digit',
    minute: '2-digit',
  });
};

function errorMessage(err: unknown, fallback: string): string {
  return (
    (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? fallback
  );
}

const STATUS_STYLES: Record<SupportStatus, string> = {
  open: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  in_progress: 'bg-[var(--primary-soft)] text-[var(--primary)]',
  resolved: 'bg-[var(--success-soft)] text-[var(--success)]',
  closed: 'bg-[var(--input-bg)] text-muted',
};

const PRIORITY_STYLES: Record<SupportPriority, string> = {
  low: 'bg-[var(--input-bg)] text-muted',
  normal: 'bg-[var(--input-bg)] text-muted',
  high: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  urgent: 'bg-[var(--danger-soft)] text-[var(--danger)]',
};

function StatusBadge({ status }: { status: SupportStatus }) {
  return (
    <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_STYLES[status]}`}>
      {SUPPORT_STATUS_LABELS[status]}
    </span>
  );
}

function PriorityBadge({ priority }: { priority: SupportPriority }) {
  if (priority === 'normal' || priority === 'low') {
    return <span className="text-[12px] text-muted">{SUPPORT_PRIORITY_LABELS[priority]}</span>;
  }
  return (
    <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${PRIORITY_STYLES[priority]}`}>
      {SUPPORT_PRIORITY_LABELS[priority]}
    </span>
  );
}

export function SupportScreen() {
  const { has, user } = useCan();
  const canManage = has('support:manage');
  const canCreate = has('support:create') || canManage;
  const isBranchLogin = user?.role === 'branch';

  const [statusFilter, setStatusFilter] = useState<'all' | SupportStatus>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | SupportType>('all');
  const [priorityFilter, setPriorityFilter] = useState<'all' | SupportPriority>('all');
  const [branchFilter, setBranchFilter] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [isNewOpen, setIsNewOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const { data: branches = [] } = useBranches();
  const { data: counts } = useSupportCounts();
  const { data, isLoading, isError, refetch, isFetching } = useSupportTickets({
    status: statusFilter === 'all' ? undefined : statusFilter,
    type: typeFilter === 'all' ? undefined : typeFilter,
    priority: priorityFilter === 'all' ? undefined : priorityFilter,
    branchId: canManage && branchFilter !== 'all' ? branchFilter : undefined,
    search: search || undefined,
    page,
    limit: 50,
  });
  const tickets = data?.items ?? [];
  const pagination = data?.pagination;

  const resetPage = () => setPage(1);

  return (
    <div className="flex flex-col gap-4">
      <SectionBar
        title={
          canManage
            ? 'Support tickets from all branches'
            : isBranchLogin
              ? 'Support tickets for your branch'
              : 'Support tickets for your branch'
        }
      />

      {/* Status summary — also a quick filter. Counts are server-scoped. */}
      {counts && (
        <div className="flex flex-wrap gap-2">
          {(['open', 'in_progress', 'resolved', 'closed'] as SupportStatus[]).map((status) => (
            <button
              key={status}
              onClick={() => { setStatusFilter(statusFilter === status ? 'all' : status); resetPage(); }}
              className={`flex items-center gap-2 rounded-xl border px-3.5 py-2 text-[12.5px] font-semibold transition-all ${
                statusFilter === status
                  ? 'border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text)]'
              }`}
              aria-pressed={statusFilter === status}
            >
              {SUPPORT_STATUS_LABELS[status]}
              <span className="rounded-full bg-[var(--input-bg)] px-1.5 py-0.5 text-[11px] font-bold">
                {counts.counts[status]}
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[200px] flex-1">
          <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-subtle">
            <IconSearch size={14} />
          </span>
          <input
            className={`${field} w-full pl-8`}
            placeholder="Search title, customer, product, reporter…"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            aria-label="Search support tickets"
          />
        </div>
        <select
          className={field}
          value={statusFilter}
          onChange={(e) => { setStatusFilter(e.target.value as 'all' | SupportStatus); resetPage(); }}
          aria-label="Filter by status"
        >
          <option value="all">All statuses</option>
          {(Object.keys(SUPPORT_STATUS_LABELS) as SupportStatus[]).map((status) => (
            <option key={status} value={status}>{SUPPORT_STATUS_LABELS[status]}</option>
          ))}
        </select>
        <select
          className={field}
          value={typeFilter}
          onChange={(e) => { setTypeFilter(e.target.value as 'all' | SupportType); resetPage(); }}
          aria-label="Filter by type"
        >
          <option value="all">All types</option>
          {(Object.keys(SUPPORT_TYPE_LABELS) as SupportType[]).map((type) => (
            <option key={type} value={type}>{SUPPORT_TYPE_LABELS[type]}</option>
          ))}
        </select>
        <select
          className={field}
          value={priorityFilter}
          onChange={(e) => { setPriorityFilter(e.target.value as 'all' | SupportPriority); resetPage(); }}
          aria-label="Filter by priority"
        >
          <option value="all">All priorities</option>
          {(Object.keys(SUPPORT_PRIORITY_LABELS) as SupportPriority[]).map((priority) => (
            <option key={priority} value={priority}>{SUPPORT_PRIORITY_LABELS[priority]}</option>
          ))}
        </select>
        {canManage && (
          <select
            className={field}
            value={branchFilter}
            onChange={(e) => { setBranchFilter(e.target.value); resetPage(); }}
            aria-label="Filter by branch"
          >
            <option value="all">All branches</option>
            {branches.map((branch) => (
              <option key={branch.id} value={branch.id}>{branch.name}</option>
            ))}
          </select>
        )}
        <button
          onClick={() => refetch()}
          className="icon-btn"
          title="Refresh"
          aria-label="Refresh support tickets"
        >
          <IconRefresh size={15} className={isFetching ? 'animate-spin' : undefined} />
        </button>
        {canCreate && (
          <button
            onClick={() => setIsNewOpen(true)}
            className="flex h-9 items-center gap-1.5 rounded-lg px-4 text-[13px] font-semibold text-white transition-all"
            style={{ background: 'var(--primary)' }}
          >
            <IconPlus size={14} /> New request
          </button>
        )}
      </div>

      <div
        className="overflow-hidden rounded-2xl border"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <div className="scroll-area overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead>
              <tr className="border-b" style={{ borderColor: 'var(--border)' }}>
                {['Ticket', 'Type', 'Branch', 'Raised by', 'Priority', 'Status', 'Updated'].map((heading) => (
                  <th
                    key={heading}
                    className="px-4 py-3 text-left text-[10px] font-bold uppercase tracking-widest text-subtle"
                  >
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {isLoading && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-xs text-subtle">
                    Loading support tickets…
                  </td>
                </tr>
              )}
              {!isLoading && isError && tickets.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-xs">
                    <span className="text-[var(--danger)]">Could not load support tickets.</span>{' '}
                    <button
                      onClick={() => refetch()}
                      className="font-semibold underline"
                      style={{ color: 'var(--primary)' }}
                    >
                      Retry
                    </button>
                  </td>
                </tr>
              )}
              {!isLoading && !isError && tickets.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-xs text-subtle">
                    {search || statusFilter !== 'all' || typeFilter !== 'all' || priorityFilter !== 'all'
                      ? 'No support tickets match that search or filter.'
                      : 'No support tickets yet. Use “New request” to report an issue or a customer product request.'}
                  </td>
                </tr>
              )}
              {tickets.map((ticket) => (
                <tr
                  key={ticket.id}
                  onClick={() => setSelectedId(ticket.id)}
                  className="cursor-pointer border-b last:border-0 hover:bg-[var(--surface-2)]"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <td className="px-4 py-3">
                    <div className="text-[13px] font-semibold text-[var(--text)]">{ticket.title}</div>
                    <div className="text-[10px] font-semibold tracking-wide text-subtle">
                      {getTicketRef(ticket)}
                      {ticket.comments.length > 0 && ` · ${ticket.comments.length} repl${ticket.comments.length === 1 ? 'y' : 'ies'}`}
                      {ticket.productRequest?.customerWaiting && ' · customer waiting'}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-[12px] text-muted">
                    {ticket.type === 'product_request'
                      ? 'Product request'
                      : SUPPORT_TYPE_LABELS[ticket.type]}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-[12px] text-muted">
                    {getTicketBranchName(ticket) ?? '—'}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-[12px] text-muted">
                    {getTicketReporterName(ticket) ?? getTicketCreatorName(ticket) ?? '—'}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <PriorityBadge priority={ticket.priority} />
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <StatusBadge status={ticket.status} />
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-[12px] text-subtle">
                    {fmtDate(ticket.updatedAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pagination && pagination.pages > 1 && (
          <div
            className="flex items-center justify-between border-t px-4 py-2.5 text-[12px] text-muted"
            style={{ borderColor: 'var(--border)' }}
          >
            <span>
              Page {pagination.page} of {pagination.pages} · {pagination.total} tickets
            </span>
            <span className="flex gap-2">
              <button
                className="rounded-lg border border-[var(--border-strong)] px-3 py-1 font-semibold disabled:opacity-40"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </button>
              <button
                className="rounded-lg border border-[var(--border-strong)] px-3 py-1 font-semibold disabled:opacity-40"
                disabled={page >= pagination.pages}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </button>
            </span>
          </div>
        )}
      </div>

      <NewTicketModal
        isOpen={isNewOpen}
        onClose={() => setIsNewOpen(false)}
        onCreated={(ticketId) => {
          setIsNewOpen(false);
          setSelectedId(ticketId);
        }}
      />
      <TicketDetailPanel ticketId={selectedId} onClose={() => setSelectedId(null)} />
    </div>
  );
}

/** Staff of the signed-in branch login's branch, for reporter attribution. */
function useBranchStaff(enabled: boolean) {
  const { user } = useCan();
  const isBranchLogin = user?.role === 'branch';
  const { data = [] } = useStaff({
    branchId: user?.branchId ?? undefined,
    status: 'active',
    limit: 200,
    enabled: enabled && isBranchLogin && !!user?.branchId,
  });
  return useMemo(
    () => data.filter((member) => member.role !== 'branch' && member.status === 'active'),
    [data]
  );
}

function NewTicketModal({
  isOpen,
  onClose,
  onCreated,
}: {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (ticketId: string) => void;
}) {
  const { has, user } = useCan();
  const canManage = has('support:manage');
  const isBranchLogin = user?.role === 'branch';
  const { data: branches = [] } = useBranches();
  const branchStaff = useBranchStaff(isOpen);
  const createTicket = useCreateSupportTicket();

  const [type, setType] = useState<SupportType>('issue');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<SupportPriority>('normal');
  const [reportedByStaffId, setReportedByStaffId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [productName, setProductName] = useState('');
  const [categorySuggestion, setCategorySuggestion] = useState('');
  const [sizeStoneNotes, setSizeStoneNotes] = useState('');
  const [quantityWanted, setQuantityWanted] = useState('');
  const [customerWaiting, setCustomerWaiting] = useState(false);
  const [error, setError] = useState('');

  const ownBranch = branches.find((branch) => branch.id === user?.branchId);
  const isProductRequest = type === 'product_request';

  const reset = () => {
    setType('issue');
    setTitle('');
    setDescription('');
    setPriority('normal');
    setReportedByStaffId('');
    setBranchId('');
    setCustomerName('');
    setCustomerPhone('');
    setProductName('');
    setCategorySuggestion('');
    setSizeStoneNotes('');
    setQuantityWanted('');
    setCustomerWaiting(false);
    setError('');
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const handleSubmit = async () => {
    setError('');
    if (isProductRequest && !productName.trim()) {
      setError('Enter the product name the customer asked for.');
      return;
    }
    if (!isProductRequest && !title.trim()) {
      setError('Enter a title.');
      return;
    }
    if (!isProductRequest && !description.trim()) {
      setError('Describe the issue so admin can act on it.');
      return;
    }
    const quantity = quantityWanted.trim() ? Number(quantityWanted) : undefined;
    if (quantity !== undefined && (!Number.isInteger(quantity) || quantity < 1)) {
      setError('Quantity wanted must be a whole number of at least 1.');
      return;
    }
    try {
      const ticket = await createTicket.mutateAsync({
        type,
        title: title.trim() || undefined,
        description: description.trim() || undefined,
        priority,
        customerName: customerName.trim() || undefined,
        customerPhone: customerPhone.trim() || undefined,
        productRequest: isProductRequest
          ? {
              productName: productName.trim(),
              categorySuggestion: categorySuggestion.trim() || undefined,
              sizeStoneNotes: sizeStoneNotes.trim() || undefined,
              quantityWanted: quantity,
              customerWaiting,
            }
          : undefined,
        reportedByStaffId: isBranchLogin && reportedByStaffId ? reportedByStaffId : undefined,
        branchId: canManage && branchId ? branchId : undefined,
      });
      reset();
      onCreated(ticket.id);
    } catch (err) {
      setError(errorMessage(err, 'Could not send the request. Try again.'));
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="New support request"
      width="lg"
      footer={
        <>
          <button
            onClick={handleClose}
            className="h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-4 text-[13px] font-semibold text-muted transition-all hover:text-[var(--text)]"
          >
            Cancel
          </button>
          <button
            onClick={handleSubmit}
            disabled={createTicket.isPending}
            className="h-9 rounded-lg bg-[var(--primary)] px-4 text-[13px] font-semibold text-white shadow-sm transition-all hover:bg-[var(--primary-hover)] disabled:opacity-50"
          >
            {createTicket.isPending ? 'Sending…' : 'Send to admin'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={formLabelCls} htmlFor="support-type">Type</label>
            <select
              id="support-type"
              className={`${field} w-full`}
              value={type}
              onChange={(e) => setType(e.target.value as SupportType)}
            >
              {(Object.keys(SUPPORT_TYPE_LABELS) as SupportType[]).map((value) => (
                <option key={value} value={value}>{SUPPORT_TYPE_LABELS[value]}</option>
              ))}
            </select>
            <p className="mt-1 text-[11px] text-subtle">
              Stock transfer requests stay in Transfers.
            </p>
          </div>
          <div>
            <label className={formLabelCls} htmlFor="support-priority">Priority</label>
            <select
              id="support-priority"
              className={`${field} w-full`}
              value={priority}
              onChange={(e) => setPriority(e.target.value as SupportPriority)}
            >
              {(Object.keys(SUPPORT_PRIORITY_LABELS) as SupportPriority[]).map((value) => (
                <option key={value} value={value}>{SUPPORT_PRIORITY_LABELS[value]}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <span className={formLabelCls}>Branch</span>
            {canManage ? (
              <select
                className={`${field} w-full`}
                value={branchId}
                onChange={(e) => setBranchId(e.target.value)}
                aria-label="Branch this ticket is for"
              >
                <option value="">{ownBranch ? `My branch (${ownBranch.name})` : 'Head office'}</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>{branch.name}</option>
                ))}
              </select>
            ) : (
              <div className={`${field} flex items-center text-muted`}>
                {ownBranch?.name ?? 'Your branch'} (auto-filled)
              </div>
            )}
          </div>
          {isBranchLogin && (
            <div>
              <label className={formLabelCls} htmlFor="support-reporter">Raised by (staff member)</label>
              <select
                id="support-reporter"
                className={`${field} w-full`}
                value={reportedByStaffId}
                onChange={(e) => setReportedByStaffId(e.target.value)}
              >
                <option value="">The branch (no staff member picked)</option>
                {branchStaff.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}{member.roleName ? ` — ${member.roleName}` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div>
          <label className={formLabelCls} htmlFor="support-title">
            Title{isProductRequest ? ' (optional — filled from the product name)' : ''}
          </label>
          <input
            id="support-title"
            className={`${field} w-full`}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={isProductRequest ? 'e.g. Customer wants a gold bangle' : 'e.g. Till printer not printing receipts'}
            maxLength={200}
          />
        </div>

        {isProductRequest && (
          <div className="flex flex-col gap-4 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-4">
            <SectionBar title="Product the customer asked for" />
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={formLabelCls} htmlFor="support-product-name">Product name *</label>
                <input
                  id="support-product-name"
                  className={`${field} w-full`}
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  placeholder="e.g. 18k gold bangle"
                  maxLength={200}
                />
              </div>
              <div>
                <label className={formLabelCls} htmlFor="support-category">Category suggestion</label>
                <input
                  id="support-category"
                  className={`${field} w-full`}
                  value={categorySuggestion}
                  onChange={(e) => setCategorySuggestion(e.target.value)}
                  placeholder="e.g. Jewellery › Bangles"
                  maxLength={120}
                />
              </div>
              <div>
                <label className={formLabelCls} htmlFor="support-size-stone">Size / stone notes</label>
                <input
                  id="support-size-stone"
                  className={`${field} w-full`}
                  value={sizeStoneNotes}
                  onChange={(e) => setSizeStoneNotes(e.target.value)}
                  placeholder="e.g. Size 8, moissanite main stone"
                  maxLength={500}
                />
              </div>
              <div>
                <label className={formLabelCls} htmlFor="support-qty">Quantity wanted</label>
                <input
                  id="support-qty"
                  className={`${field} w-full`}
                  type="number"
                  min={1}
                  step={1}
                  inputMode="numeric"
                  value={quantityWanted}
                  onChange={(e) => setQuantityWanted(e.target.value)}
                  placeholder="1"
                />
              </div>
            </div>
            <label className="flex items-center gap-2 text-[13px] text-[var(--text)]">
              <input
                type="checkbox"
                checked={customerWaiting}
                onChange={(e) => setCustomerWaiting(e.target.checked)}
                className="h-4 w-4 accent-[var(--primary)]"
              />
              Customer is waiting for this product
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className={formLabelCls} htmlFor="support-customer-name">Customer name (optional)</label>
                <input
                  id="support-customer-name"
                  className={`${field} w-full`}
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  maxLength={120}
                />
              </div>
              <div>
                <label className={formLabelCls} htmlFor="support-customer-phone">Customer phone (optional)</label>
                <input
                  id="support-customer-phone"
                  className={`${field} w-full`}
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  maxLength={40}
                />
              </div>
            </div>
          </div>
        )}

        <div>
          <label className={formLabelCls} htmlFor="support-description">
            Description{isProductRequest ? ' (optional)' : ''}
          </label>
          <textarea
            id="support-description"
            className={textareaField}
            rows={4}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={
              isProductRequest
                ? 'Anything else admin should know about what the customer wants…'
                : 'What happened, and what do you need admin to do?'
            }
            maxLength={4000}
          />
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-xl border border-[var(--border)] bg-[var(--danger-soft)] px-4 py-3 text-[12.5px] text-[var(--danger)]">
            <IconAlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}

function DetailRow({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return (
    <div className="flex gap-3 text-[13px]">
      <span className="w-32 flex-shrink-0 text-subtle">{label}</span>
      <span className="min-w-0 text-[var(--text)]">{value}</span>
    </div>
  );
}

function TicketDetailPanel({
  ticketId,
  onClose,
}: {
  ticketId: string | null;
  onClose: () => void;
}) {
  const { data: ticket, isLoading, isError } = useSupportTicket(ticketId);
  return (
    <SidePanel
      isOpen={!!ticketId}
      onClose={onClose}
      title={ticket ? `${getTicketRef(ticket)} · ${SUPPORT_TYPE_LABELS[ticket.type]}` : 'Support ticket'}
      width="560px"
    >
      {isLoading && <p className="text-[13px] text-subtle">Loading ticket…</p>}
      {isError && (
        <p className="text-[13px] text-[var(--danger)]">
          Could not load this ticket. It may belong to another branch.
        </p>
      )}
      {ticket && <TicketDetail key={ticket.id} ticket={ticket} />}
    </SidePanel>
  );
}

function TicketDetail({ ticket }: { ticket: SupportTicket }) {
  const { has, user } = useCan();
  const canManage = has('support:manage');
  const isBranchLogin = user?.role === 'branch';
  const branchStaff = useBranchStaff(true);
  const { data: assignees = [] } = useSupportAssignees(canManage);
  const addComment = useAddSupportComment();
  const updateTicket = useUpdateSupportTicket();

  const [comment, setComment] = useState('');
  const [commentReporterId, setCommentReporterId] = useState('');
  const [resolutionNote, setResolutionNote] = useState(ticket.resolutionNote ?? '');
  const [error, setError] = useState('');

  const assigneeId =
    ticket.assigneeId && typeof ticket.assigneeId === 'object'
      ? ticket.assigneeId.id
      : (ticket.assigneeId ?? '');

  const runUpdate = async (data: Parameters<typeof updateTicket.mutateAsync>[0]['data']) => {
    setError('');
    try {
      await updateTicket.mutateAsync({ ticketId: ticket.id, data });
    } catch (err) {
      setError(errorMessage(err, 'Could not update the ticket.'));
    }
  };

  const handleStatusChange = (status: SupportStatus) => {
    if (status === ticket.status) return;
    if (status === 'resolved' && !resolutionNote.trim() && !ticket.resolutionNote) {
      setError('Add a resolution note saying what was done, then mark it resolved.');
      return;
    }
    void runUpdate({
      status,
      resolutionNote: resolutionNote.trim() ? resolutionNote.trim() : undefined,
    });
  };

  const handleComment = async () => {
    if (!comment.trim()) return;
    setError('');
    try {
      await addComment.mutateAsync({
        ticketId: ticket.id,
        body: comment.trim(),
        reportedByStaffId: isBranchLogin && commentReporterId ? commentReporterId : undefined,
      });
      setComment('');
      setCommentReporterId('');
    } catch (err) {
      setError(errorMessage(err, 'Could not post the reply.'));
    }
  };

  const product = ticket.productRequest;

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h3 className="text-[16px] font-bold text-[var(--text)]">{ticket.title}</h3>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <StatusBadge status={ticket.status} />
          <PriorityBadge priority={ticket.priority} />
          <span className="text-[12px] text-subtle">
            {getTicketBranchName(ticket) ?? '—'} · {fmtDate(ticket.createdAt)}
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <DetailRow
          label="Raised by"
          value={
            getTicketReporterName(ticket)
              ? `${getTicketReporterName(ticket)}${ticket.createdByRole === 'branch' ? ` (via ${getTicketCreatorName(ticket) ?? 'branch login'})` : ''}`
              : getTicketCreatorName(ticket)
          }
        />
        <DetailRow label="Assigned to" value={getTicketAssigneeName(ticket) ?? 'Not assigned yet'} />
        <DetailRow label="Customer" value={ticket.customerName} />
        <DetailRow label="Customer phone" value={ticket.customerPhone} />
        {product && (
          <>
            <DetailRow label="Product wanted" value={product.productName} />
            <DetailRow label="Category" value={product.categorySuggestion} />
            <DetailRow label="Size / stone" value={product.sizeStoneNotes} />
            <DetailRow
              label="Quantity wanted"
              value={product.quantityWanted ? String(product.quantityWanted) : undefined}
            />
            <DetailRow
              label="Customer waiting"
              value={product.customerWaiting ? 'Yes — follow up with the customer' : 'No'}
            />
          </>
        )}
      </div>

      {ticket.description && (
        <div>
          <SectionBar title="Description" />
          <p className="mt-2 whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--text)]">
            {ticket.description}
          </p>
        </div>
      )}

      {(ticket.status === 'resolved' || ticket.status === 'closed') && ticket.resolutionNote && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--success-soft)] px-4 py-3">
          <div className="flex items-center gap-1.5 text-[12px] font-bold text-[var(--success)]">
            <IconCheck size={13} /> Resolution
          </div>
          <p className="mt-1 whitespace-pre-wrap text-[13px] text-[var(--text)]">
            {ticket.resolutionNote}
          </p>
        </div>
      )}

      {canManage && (
        <div className="flex flex-col gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-4">
          <SectionBar title="Admin triage" />
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className={formLabelCls} htmlFor="ticket-status">Status</label>
              <select
                id="ticket-status"
                className={`${field} w-full`}
                value={ticket.status}
                disabled={updateTicket.isPending}
                onChange={(e) => handleStatusChange(e.target.value as SupportStatus)}
              >
                {(Object.keys(SUPPORT_STATUS_LABELS) as SupportStatus[]).map((status) => (
                  <option key={status} value={status}>{SUPPORT_STATUS_LABELS[status]}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={formLabelCls} htmlFor="ticket-assignee">Assignee</label>
              <select
                id="ticket-assignee"
                className={`${field} w-full`}
                value={assigneeId}
                disabled={updateTicket.isPending}
                onChange={(e) => void runUpdate({ assigneeId: e.target.value || null })}
              >
                <option value="">Not assigned</option>
                {assignees.map((assignee) => (
                  <option key={assignee.id} value={assignee.id}>
                    {assignee.name} — {assignee.roleName}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={formLabelCls} htmlFor="ticket-priority">Priority</label>
              <select
                id="ticket-priority"
                className={`${field} w-full`}
                value={ticket.priority}
                disabled={updateTicket.isPending}
                onChange={(e) => void runUpdate({ priority: e.target.value as SupportPriority })}
              >
                {(Object.keys(SUPPORT_PRIORITY_LABELS) as SupportPriority[]).map((priority) => (
                  <option key={priority} value={priority}>{SUPPORT_PRIORITY_LABELS[priority]}</option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className={formLabelCls} htmlFor="ticket-resolution">Resolution note</label>
            <textarea
              id="ticket-resolution"
              className={textareaField}
              rows={3}
              value={resolutionNote}
              onChange={(e) => setResolutionNote(e.target.value)}
              placeholder="What was done? (Required to mark resolved — the branch sees this.)"
              maxLength={4000}
            />
            <button
              onClick={() => void runUpdate({ resolutionNote: resolutionNote.trim() })}
              disabled={updateTicket.isPending}
              className="mt-2 h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-[12.5px] font-semibold text-[var(--text)] transition-all disabled:opacity-50"
            >
              Save resolution note
            </button>
          </div>
        </div>
      )}

      <div>
        <SectionBar title={`Replies (${ticket.comments.length})`} />
        <div className="mt-3 flex flex-col gap-3">
          {ticket.comments.length === 0 && (
            <p className="text-[12.5px] text-subtle">No replies yet.</p>
          )}
          {ticket.comments.map((entry) => (
            <div
              key={entry._id}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-4 py-3"
            >
              <div className="flex flex-wrap items-baseline gap-x-2 text-[12px]">
                <span className="font-bold text-[var(--text)]">
                  {entry.reportedByName ?? entry.authorName ?? 'Staff'}
                </span>
                {entry.reportedByName && entry.authorName && (
                  <span className="text-subtle">via {entry.authorName}</span>
                )}
                <span className="text-subtle">{fmtDate(entry.createdAt)}</span>
              </div>
              <p className="mt-1 whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--text)]">
                {entry.body}
              </p>
            </div>
          ))}
        </div>

        {ticket.status === 'closed' ? (
          <p className="mt-3 text-[12.5px] text-subtle">
            This ticket is closed. An admin can reopen it from the status menu
            {canManage ? ' above' : ''} if more follow-up is needed.
          </p>
        ) : (
          <div className="mt-4 flex flex-col gap-2">
            {isBranchLogin && (
              <select
                className={`${field} w-full`}
                value={commentReporterId}
                onChange={(e) => setCommentReporterId(e.target.value)}
                aria-label="Staff member replying"
              >
                <option value="">Replying as the branch</option>
                {branchStaff.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}{member.roleName ? ` — ${member.roleName}` : ''}
                  </option>
                ))}
              </select>
            )}
            <textarea
              className={textareaField}
              rows={3}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={canManage ? 'Reply to the branch…' : 'Add a reply for admin…'}
              maxLength={4000}
              aria-label="Reply"
            />
            <div>
              <button
                onClick={handleComment}
                disabled={!comment.trim() || addComment.isPending}
                className="h-9 rounded-lg bg-[var(--primary)] px-4 text-[13px] font-semibold text-white transition-all hover:bg-[var(--primary-hover)] disabled:opacity-50"
              >
                {addComment.isPending ? 'Posting…' : 'Post reply'}
              </button>
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-[var(--border)] bg-[var(--danger-soft)] px-4 py-3 text-[12.5px] text-[var(--danger)]">
          <IconAlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}
