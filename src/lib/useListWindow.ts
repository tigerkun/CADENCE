import { useCallback, useState } from 'react';

// Pure windowing math: first `shown` items, clamped to [0, items.length].
// Unit-test this directly; the hook stays thin.
export function windowSlice<T>(items: T[], shown: number): T[] {
  return items.slice(0, Math.max(0, Math.min(shown, items.length)));
}

export function useListWindow<T>(
  items: T[],
  { initial = 6, step = 6 }: { initial?: number; step?: number } = {}
) {
  const [shown, setShown] = useState(() => Math.min(initial, items.length));
  const visible = windowSlice(items, shown);
  const hasMore = shown < items.length;
  const showMore = useCallback(() => setShown((s) => Math.min(s + step, items.length)), [items.length, step]);
  const showLess = useCallback(() => setShown(Math.min(initial, items.length)), [initial, items.length]);
  const reset = useCallback(() => setShown(Math.min(initial, items.length)), [initial, items.length]);
  return { visible, shown, hasMore, showMore, showLess, reset };
}
