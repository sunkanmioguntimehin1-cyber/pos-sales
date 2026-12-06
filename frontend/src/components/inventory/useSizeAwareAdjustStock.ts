'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { inventoryApi, type AdjustStockData } from '@/lib/api/inventory';

export interface AdjustStockVariables extends AdjustStockData {
  productId: string;
}

/**
 * Receive/adjust mutation for the Inventory screen. Mirrors the shared
 * `useAdjustStock` hook (same toasts, same cache invalidation) but sends
 * the size-aware payload, so receiving or adjusting a sized product moves
 * the chosen size's stock at the branch instead of an undifferentiated
 * product total.
 */
export function useSizeAwareAdjustStock() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ productId, ...data }: AdjustStockVariables) =>
      inventoryApi.adjustStock(productId, data),
    onSuccess: (_data, variables) => {
      toast.success(
        variables.reason ? 'Stock received successfully!' : 'Stock adjusted successfully!',
      );
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['product-stock'] });
      queryClient.invalidateQueries({ queryKey: ['stock-movements'] });
    },
  });
}
