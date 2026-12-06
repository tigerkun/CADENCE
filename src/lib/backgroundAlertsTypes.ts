export type AlertKind =
  | 'class'
  | 'meal'
  | 'task'
  | 'reminder'
  | 'study_block'
  | 'gym'
  | 'exam';

export const ALL_ALERT_KINDS: AlertKind[] = [
  'class',
  'meal',
  'task',
  'reminder',
  'study_block',
  'gym',
  'exam',
];

export const ALERT_KIND_LABELS: Record<AlertKind, string> = {
  class: 'Upcoming Classes (with walk time)',
  meal: 'Mess Meal Windows',
  task: 'Task Deadlines & Homework Nudge',
  reminder: 'Personal Recurring Reminders',
  study_block: 'Study Plan Blocks',
  gym: 'Gym Session',
  exam: 'Exam Countdowns (24h & 3h)',
};

export interface BackgroundAlertPrefs {
  /** Global user kill switch — strictly OFF by default until explicitly enabled. */
  enabled: boolean;
  /** Local Asia/Kolkata HH:mm quiet hours start (e.g. "22:30"). */
  quietHoursStart: string;
  /** Local Asia/Kolkata HH:mm quiet hours end (e.g. "07:30"). */
  quietHoursEnd: string;
  /** Maximum pushes delivered per IST calendar day (default 30). */
  dailyPushCap: number;
  /** Extra lead minutes before class start (added on top of course walkMinutes). */
  classLeadMinutes: number;
  /** Lead minutes before mess meal window start. */
  mealLeadMinutes: number;
  /** Per-kind toggles for the 7 Cadence-originated reminder kinds. */
  kindToggles: Record<AlertKind, boolean>;
}

export const DEFAULT_BACKGROUND_ALERT_PREFS: BackgroundAlertPrefs = {
  enabled: false,
  quietHoursStart: '22:30',
  quietHoursEnd: '07:30',
  dailyPushCap: 30,
  classLeadMinutes: 10,
  mealLeadMinutes: 15,
  kindToggles: {
    class: true,
    meal: true,
    task: true,
    reminder: true,
    study_block: true,
    gym: true,
    exam: true,
  },
};

export interface ReminderPlanEntry {
  id: string;
  atUtc: string;
  kind: AlertKind;
  title: string;
  body: string;
  deepLink: string;
}

export interface ReminderPlanDoc {
  generatedAtUtc: string;
  horizonHours: number;
  timeZone: string;
  entries: ReminderPlanEntry[];
}

export interface AlertActivityEntry {
  id: string;
  atUtc: string;
  kind: AlertKind;
  title: string;
  body: string;
  deepLink: string;
  reason: string;
  groupedCount?: number;
  status: 'sent' | 'suppressed_quiet' | 'suppressed_cap' | 'suppressed_disabled' | 'dry_run' | 'failed';
}

export interface AlertStateDoc {
  lastTickAtUtc?: string;
  lastError?: string | null;
  pushesSentDateLocal: string;
  pushesSentToday: number;
  /** Map of reminder ID -> sentAtUtc (pruned after 72h). */
  sentIds: Record<string, string>;
  /** Map of AlertKind -> lastSentAtUtc for 5-minute burst grouping. */
  lastSentByKindAtUtc: Record<string, string>;
  /** Last 50 activity entries (newest first). */
  activity: AlertActivityEntry[];
  /** User preferences (kill switch defaults OFF). */
  prefs: BackgroundAlertPrefs;
}

export interface PushSubscriptionRecord {
  id: string;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  userAgent?: string;
  createdAtUtc: string;
  lastSuccessAtUtc?: string;
}

export interface PushSubscriptionsDoc {
  subscriptions: PushSubscriptionRecord[];
  updatedAtUtc: string;
}

export type ServerFirestoreAuthMode =
  | 'service_account_json'
  | 'adc_metadata'
  | 'emulator'
  | 'missing';

export interface BackgroundAlertsHealth {
  mode: 's7-lite';
  envBackgroundAlertsOn: boolean;
  envCronSecretSet: boolean;
  vapidConfigured: boolean;
  firestoreAuthMode: ServerFirestoreAuthMode;
  firestoreAuthSummary: string;
  firestoreAuthError: string | null;
  alertStoreReachable: boolean;
  userKillSwitchEnabled: boolean;
  lastTickAtUtc: string | null;
  lastPlanGeneratedAtUtc: string | null;
  reminderPlanStale: boolean;
  lastError: string | null;
  pushesSentToday: number;
  dailyPushCap: number;
  schedulerAppearsActive: boolean;
  activeSubscriptionCount: number;
}

export function sanitizeBackgroundAlertPrefs(
  raw?: Partial<BackgroundAlertPrefs> | null
): BackgroundAlertPrefs {
  const base = DEFAULT_BACKGROUND_ALERT_PREFS;
  if (!raw || typeof raw !== 'object') {
    return { ...base, kindToggles: { ...base.kindToggles } };
  }
  const hhmm = /^([01]\d|2[0-3]):([0-5]\d)$/;
  const kindToggles: Record<AlertKind, boolean> = { ...base.kindToggles };
  if (raw.kindToggles && typeof raw.kindToggles === 'object') {
    for (const k of ALL_ALERT_KINDS) {
      if (typeof raw.kindToggles[k] === 'boolean') {
        kindToggles[k] = raw.kindToggles[k];
      }
    }
  }
  const cap = Number(raw.dailyPushCap);
  const classLead = Number(raw.classLeadMinutes);
  const mealLead = Number(raw.mealLeadMinutes);
  return {
    enabled: raw.enabled === true,
    quietHoursStart:
      typeof raw.quietHoursStart === 'string' && hhmm.test(raw.quietHoursStart)
        ? raw.quietHoursStart
        : base.quietHoursStart,
    quietHoursEnd:
      typeof raw.quietHoursEnd === 'string' && hhmm.test(raw.quietHoursEnd)
        ? raw.quietHoursEnd
        : base.quietHoursEnd,
    dailyPushCap: Number.isFinite(cap) ? Math.min(100, Math.max(1, Math.round(cap))) : base.dailyPushCap,
    classLeadMinutes: Number.isFinite(classLead)
      ? Math.min(60, Math.max(0, Math.round(classLead)))
      : base.classLeadMinutes,
    mealLeadMinutes: Number.isFinite(mealLead)
      ? Math.min(60, Math.max(0, Math.round(mealLead)))
      : base.mealLeadMinutes,
    kindToggles,
  };
}
