import api from './axios';

export interface PopulatedProductRef {
  _id: string;
  id: string;
  name: string;
  sku?: string;
}

export interface TransferItem {
  /**
   * Populated (`name`, `sku`) by the list, detail and create responses;
   * a raw id string only if the product has since been deleted — in which
   * case `productName` still names what moved.
   */
  productId: string | PopulatedProductRef | null;
  productName: string;
  quantity: number;
  /** Size moved for sized products; '' (or absent on old transfers) when unsized. */
  size?: string;
  /** Size range the size belongs to; ''/absent when unsized. */
  sex?: '' | 'female' | 'male';
}

export interface PopulatedBranchRef {
  _id: string;
  id: string;
  name: string;
  type: 'head_office' | 'branch';
}

export interface PopulatedStaffRef {
  _id: string;
  id: string;
  name: string;
}

export type TransferStatus = 'pending' | 'completed' | 'cancelled' | 'failed';

export interface StockTransfer {
  id: string;
  _id?: string;
  fromBranchId: string | PopulatedBranchRef;
  toBranchId: string | PopulatedBranchRef;
  items: TransferItem[];
  status: TransferStatus;
  staffId?: string | PopulatedStaffRef | null;
  notes?: string;
  createdAt: string;
}

export interface CreateTransferData {
  fromBranchId: string;
  toBranchId: string;
  /** `size` is the size being moved for sized products, '' for unsized ones. */
  items: { productId: string; productName?: string; quantity: number; size: string }[];
  notes?: string;
  /**
   * Client-generated UUID, one per modal open. The server records it with
   * the transfer; a repeat submit with the same key (double-tap, network
   * retry, a failed submit corrected and resent) returns the original
   * transfer instead of moving the stock again. Attribution is taken from
   * the signed-in user server-side, so there is deliberately no staffId
   * here to forge.
   */
  idempotencyKey?: string;
}

function nameOf(value: string | { name: string } | null | undefined): string | undefined {
  if (!value) return undefined;
  return typeof value === 'string' ? undefined : value.name;
}

export function getTransferFromName(transfer: Pick<StockTransfer, 'fromBranchId'>): string | undefined {
  return nameOf(transfer.fromBranchId);
}

export function getTransferToName(transfer: Pick<StockTransfer, 'toBranchId'>): string | undefined {
  return nameOf(transfer.toBranchId);
}

export function getTransferStaffName(transfer: Pick<StockTransfer, 'staffId'>): string | undefined {
  return nameOf(transfer.staffId);
}

/** The other end of a transfer, given which end you are looking at. */
export function getTransferCounterparty(transfer: StockTransfer, branchId: string): string | undefined {
  const from = transfer.fromBranchId as { id?: string; _id?: string };
  const fromId = from?.id ?? from?._id;
  const isOutgoing = fromId === branchId;
  return isOutgoing ? getTransferToName(transfer) : getTransferFromName(transfer);
}

/** Short human handle, matching the movement log's ref (`TRF-1A2B3C4D`). */
export function getTransferRef(transfer: Pick<StockTransfer, 'id' | '_id'>): string {
  return `TRF-${String(transfer.id ?? transfer._id ?? '').slice(0, 8).toUpperCase()}`;
}

export interface TransferListResult {
  transfers: StockTransfer[];
  /** Full match count, so the UI can flag when only the latest page shows. */
  total: number;
}

export const transfersApi = {
  getAll: (params?: {
    branchId?: string;
    status?: TransferStatus;
    startDate?: string;
    endDate?: string;
    limit?: number;
  }): Promise<TransferListResult> => {
    const searchParams = new URLSearchParams();
    if (params?.branchId) searchParams.set('branchId', params.branchId);
    if (params?.status) searchParams.set('status', params.status);
    if (params?.startDate) searchParams.set('startDate', params.startDate);
    if (params?.endDate) searchParams.set('endDate', params.endDate);
    if (params?.limit !== undefined) searchParams.set('limit', String(params.limit));
    const query = searchParams.toString();
    return api
      .get<TransferListResult>(`/api/transfers${query ? `?${query}` : ''}`)
      .then((res) => ({
        transfers: res.data.transfers ?? [],
        // Older backends returned no total; the page itself is the floor.
        total: res.data.total ?? res.data.transfers?.length ?? 0,
      }));
  },

  getById: (transferId: string) =>
    api.get<{ transfer: StockTransfer }>(`/api/transfers/${transferId}`).then(res => res.data.transfer),

  create: (data: CreateTransferData) =>
    api.post<{ transfer: StockTransfer }>('/api/transfers', data).then(res => res.data.transfer),
};
