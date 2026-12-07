'use client';
import { useSyncExternalStore } from 'react';

const subscribe = () => () => {};

/**
 * False during SSR and the hydration render, true once running on the client.
 * Lets components defer portals until `document` exists without a setState
 * effect (React's `set-state-in-effect` lint rule forbids that pattern).
 */
export function useIsClient() {
  return useSyncExternalStore(subscribe, () => true, () => false);
}
