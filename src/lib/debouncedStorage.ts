export interface DebouncedStorageWriter {
  schedule: (key: string, getValue: () => string) => void;
  flush: () => void;
  cancel: () => void;
  hasPending: () => boolean;
}

export const DEFAULT_STORAGE_DEBOUNCE_MS = 300;

export function createDebouncedStorageWriter(options?: {
  delayMs?: number;
  setItem?: (key: string, value: string) => void;
}): DebouncedStorageWriter {
  const delayMs = options?.delayMs ?? DEFAULT_STORAGE_DEBOUNCE_MS;
  const writeItem =
    options?.setItem ??
    ((key: string, value: string) => {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(key, value);
      }
    });

  let timer: ReturnType<typeof setTimeout> | null = null;
  const pending = new Map<string, () => string>();

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending.size === 0) return;
    const entries = Array.from(pending.entries());
    pending.clear();
    for (const [key, getValue] of entries) {
      try {
        writeItem(key, getValue());
      } catch {
        // Ignore storage quota or serialization errors
      }
    }
  };

  const schedule = (key: string, getValue: () => string) => {
    pending.set(key, getValue);
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(flush, delayMs);
  };

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pending.clear();
  };

  const hasPending = () => pending.size > 0;

  return {
    schedule,
    flush,
    cancel,
    hasPending,
  };
}
