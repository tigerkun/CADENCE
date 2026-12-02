/**
 * Central Feature Flags Registry (Personal-Use Mode / Master Build).
 * - Google Calendar/Classroom/Gmail WRITES default strictly OFF until the user enables them.
 * - "Trust routine reminder writes" defaults OFF (Efficiency #7).
 * - Persisted in localStorage so changes survive reloads without requiring Firestore rule edits.
 */

export interface CadenceFeatureFlags {
  /** M2: Must remain OFF by default. Gates ALL Google Calendar write API calls. */
  googleCalendarWritesEnabled: boolean;
  /** Efficiency #7: Skip confirmation modal for routine homework/meal reminders once enabled. */
  trustRoutineReminderWrites: boolean;
}

export const DEFAULT_FEATURE_FLAGS: CadenceFeatureFlags = {
  googleCalendarWritesEnabled: false,
  trustRoutineReminderWrites: false,
};

const STORAGE_KEY = 'cadence_feature_flags_v1';

let inMemoryFlags: CadenceFeatureFlags | null = null;
const listeners = new Set<() => void>();

function readStoredFlags(): CadenceFeatureFlags {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return { ...DEFAULT_FEATURE_FLAGS };
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_FEATURE_FLAGS };
    const parsed = JSON.parse(raw) as Partial<CadenceFeatureFlags>;
    return {
      googleCalendarWritesEnabled: parsed.googleCalendarWritesEnabled === true,
      trustRoutineReminderWrites: parsed.trustRoutineReminderWrites === true,
    };
  } catch {
    return { ...DEFAULT_FEATURE_FLAGS };
  }
}

export function getFeatureFlags(): CadenceFeatureFlags {
  if (!inMemoryFlags) {
    inMemoryFlags = readStoredFlags();
  }
  return { ...inMemoryFlags };
}

export function isGoogleCalendarWritesEnabled(): boolean {
  return getFeatureFlags().googleCalendarWritesEnabled === true;
}

export function isTrustRoutineReminderWritesEnabled(): boolean {
  return getFeatureFlags().trustRoutineReminderWrites === true;
}

export function setFeatureFlag<K extends keyof CadenceFeatureFlags>(
  key: K,
  value: CadenceFeatureFlags[K]
): CadenceFeatureFlags {
  const next: CadenceFeatureFlags = {
    ...getFeatureFlags(),
    [key]: value,
  };
  inMemoryFlags = next;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore quota errors
  }
  listeners.forEach((cb) => cb());
  return { ...next };
}

export function resetFeatureFlags(): CadenceFeatureFlags {
  inMemoryFlags = { ...DEFAULT_FEATURE_FLAGS };
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
  listeners.forEach((cb) => cb());
  return { ...DEFAULT_FEATURE_FLAGS };
}

export function subscribeFeatureFlags(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
