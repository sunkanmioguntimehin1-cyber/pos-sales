import type { Category, SizeProfile } from '@/lib/api/products';

/** A category plus the counts the Categories screen derives from the catalogue. */
export interface CategoryDisplay extends Category {
  /** Products directly in this category. */
  productCount: number;
  /** Subcategories under this category (0 for a child). */
  childCount: number;
  /** Products in this category plus all its subcategories. */
  totalProductCount: number;
  parentName?: string;
  /** Effective size rule after parent inheritance (what products obey). */
  effectiveRequiresSize: boolean;
  effectiveSizeProfile: SizeProfile;
  /** True when the size rule is inherited from the parent category. */
  sizeInherited: boolean;
  /** Effective stone rule after parent inheritance. */
  effectiveHasStones: boolean;
  /** True when the stone rule is inherited from the parent category. */
  stonesInherited: boolean;
}

/** Extracts the server's error message from an axios-style error. */
export function categoryApiError(error: unknown): string {
  const err = error as { response?: { data?: { error?: string; message?: string } }; message?: string };
  return err?.response?.data?.error || err?.response?.data?.message || err?.message || 'Something went wrong. Please try again.';
}
