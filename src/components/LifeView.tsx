import React, { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Calendar,
  Check,
  CreditCard,
  Download,
  Flame,
  HeartPulse,
  KeyRound,
  Loader2,
  Mail,
  Plus,
  RefreshCw,
  Settings,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  formatInr,
  formatUtcForDisplay,
  getLocalDateParts,
  localWallClockToUtcIso,
  resolveRelativeDateExpression,
} from '../lib/dates';
import {
  getFeatureFlags,
  setFeatureFlag,
  subscribeFeatureFlags,
  type CadenceFeatureFlags,
} from '../lib/featureFlags';
import { DEFAULT_HABIT_NUDGE_TIME_LOCAL } from '../lib/habits';
import { getLatestHealthWebhookTimestamp } from '../lib/healthWebhook';
import { prepareFileForAiUpload } from '../lib/imageCompress';
import {
  buildWeeklyScreenTimeTrend,
  formatMinutesAsHoursMinutes,
  parseScreenTimeModelOutput,
  type EditableScreenTimeDraft,
} from '../lib/screenTime';
import { buildSemesterSyncPreview } from '../services/cadenceCalendarSync';
import { getLoadedAccessToken } from '../services/firebaseLoader';
import { fetchSingleEmailPlainBody } from '../services/googleWorkspace';
import { useCadence } from '../services/store';
import {
  DEFAULT_GYM_EQUIPMENT,
  SCHEMA_VERSION,
  type AttendanceMode,
  type AttendanceScope,
  type CollegeEmailDigestItem,
  type GymEquipmentType,
  type PaymentMethod,
  type ThemeMode,
  type WeightUnit,
} from '../types/cadence';
import { DailyHabitsPanel } from './DailyHabitsPanel';
import { GoogleSignInButton } from './GoogleSignInButton';
import { PWAInstallButton } from './PWAHelpers';

const AcademicCalendarImportModal = lazy(() =>
  import('./AcademicCalendarImportModal').then((m) => ({ default: m.AcademicCalendarImportModal }))
);

interface LifeViewProps {
  initialSubtab?: string;
  onOpenSetupWizard: () => void;
}

const CAMPUS_PRESETS = [
  { label: 'Chai', amount: 15, category: 'Food & Canteen', merchant: 'Campus Tea Stall' },
  { label: 'Canteen', amount: 65, category: 'Food & Canteen', merchant: 'Hostel Canteen' },
  { label: 'Mess Extra', amount: 50, category: 'Mess', merchant: 'Hostel Mess Counter' },
  { label: 'Stationery', amount: 40, category: 'Stationery', merchant: 'Campus Print & Book' },
  { label: 'Auto / Bus', amount: 30, category: 'Transport', merchant: 'Campus Gate Auto' },
];

export const LifeView: React.FC<LifeViewProps> = ({ initialSubtab, onOpenSetupWizard }) => {
  const {
    user,
    hasGoogleToken,
    isSigningIn,
    profile,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    tasks,
    gymDays,
    courses,
    payments,
    paymentReviewQueue,
    recurringDues,
    dailyMetrics,
    emailDigest,
    signInWithGoogle,
    signOutUser,
    syncGoogleWorkspace,
    getServerAuthHeaders,
    updateProfile,
    savePayment,
    deletePayment,
    addPaymentReviewItem,
    approvePaymentReviewItem,
    dismissPaymentReviewItem,
    saveRecurringDue,
    deleteRecurringDue,
    saveDailyMetric,
    saveTask,
    saveAcademicEvent,
    markEmailOpened,
    scheduleCadenceAlert,
    clearSampleData,
    exportJsonBackup,
    importJsonBackup,
    deleteAllUserData,
    showToast,
  } = useCadence();

  const [subtab, setSubtab] = useState<'habits' | 'payments' | 'health' | 'email' | 'settings'>(() => {
    if (
      initialSubtab === 'habits' ||
      initialSubtab === 'payments' ||
      initialSubtab === 'health' ||
      initialSubtab === 'email' ||
      initialSubtab === 'settings'
    ) {
      return initialSubtab;
    }
    return 'habits';
  });

  useEffect(() => {
    if (
      initialSubtab === 'habits' ||
      initialSubtab === 'payments' ||
      initialSubtab === 'health' ||
      initialSubtab === 'email' ||
      initialSubtab === 'settings'
    ) {
      setSubtab(initialSubtab);
    }
  }, [initialSubtab]);

  const todayLocal = useMemo(() => getLocalDateParts(new Date(), profile.timeZone).dateLocal, [profile.timeZone]);
  const todayMetric = useMemo(
    () => dailyMetrics.find((m) => m.dateLocal === todayLocal),
    [dailyMetrics, todayLocal]
  );

  // ---------------- PAYMENTS STATE ----------------
  const [showAcademicCalendarImport, setShowAcademicCalendarImport] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payMerchant, setPayMerchant] = useState('');
  const [payCategory, setPayCategory] = useState('Food & Canteen');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('UPI');
  const [dueTitle, setDueTitle] = useState('');
  const [dueAmount, setDueAmount] = useState('');
  const [dueDate, setDueDate] = useState('');

  // Budget cycle calculation (W6)
  const cycleSpend = useMemo(() => {
    const nowParts = getLocalDateParts(new Date(), profile.timeZone);
    const cycleDay = Math.max(1, Math.min(28, profile.budgetCycleDay || 1));
    let startYear = nowParts.year;
    let startMonth = nowParts.month;
    if (nowParts.day < cycleDay) {
      startMonth -= 1;
      if (startMonth < 1) {
        startMonth = 12;
        startYear -= 1;
      }
    }
    const cycleStartLocal = `${startYear}-${String(startMonth).padStart(2, '0')}-${String(cycleDay).padStart(2, '0')}`;
    const total = payments
      .filter((p) => getLocalDateParts(new Date(p.timestampUtc), profile.timeZone).dateLocal >= cycleStartLocal)
      .reduce((acc, p) => acc + p.amount, 0);
    return { total, cycleStartLocal };
  }, [payments, profile.budgetCycleDay, profile.timeZone]);

  const handleAddPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(payAmount);
    if (!amt || amt <= 0 || !payMerchant.trim()) return;
    await savePayment({
      ownerId: profile.ownerId,
      id: `pay_${Date.now()}`,
      amount: amt,
      currency: 'INR',
      merchant: payMerchant.trim(),
      category: payCategory,
      paymentMethod: payMethod,
      source: 'manual',
      timestampUtc: new Date().toISOString(),
      isSample: false,
      schemaVersion: SCHEMA_VERSION,
    });
    setPayAmount('');
    setPayMerchant('');
    showToast(`Logged ${formatInr(amt)} expense.`);
  };

  const handleQuickPreset = async (preset: (typeof CAMPUS_PRESETS)[number]) => {
    await savePayment({
      ownerId: profile.ownerId,
      id: `pay_${Date.now()}`,
      amount: preset.amount,
      currency: 'INR',
      merchant: preset.merchant,
      category: preset.category,
      paymentMethod: 'UPI',
      source: 'manual',
      timestampUtc: new Date().toISOString(),
      isSample: false,
      schemaVersion: SCHEMA_VERSION,
    });
    showToast(`Logged ${formatInr(preset.amount)} (${preset.label}).`);
  };

  const handleExportCsv = () => {
    const header = 'Date,Merchant,Category,Method,AmountINR,Source\n';
    const rows = payments
      .map((p) => {
        const dt = getLocalDateParts(new Date(p.timestampUtc), profile.timeZone).dateLocal;
        const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
        return `${dt},${esc(p.merchant)},${esc(p.category)},${p.paymentMethod},${p.amount},${p.source}`;
      })
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cadence-expenses-${todayLocal}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // ---------------- HEALTH & SHORTCUTS STATE (N3: SHORTCUT_SECRET env var) ----------------
  const [shortcutConfigured, setShortcutConfigured] = useState<boolean | null>(null);
  const [aiUsageStatus, setAiUsageStatus] = useState<{
    usedToday: number;
    dailyCap: number;
    budgetAlertTriggered: boolean;
    source?: 'firestore' | 'firestore_cache' | 'firestore_unavailable';
    quotaHealth?: {
      inAppAuthMode: string;
      serverAuthMode: string;
      shortcutFirestoreReady: boolean;
      ownerUidPinned: boolean;
      probeStatus: 'ok' | 'permission_denied' | 'no_credentials' | 'unreachable';
      detail: string;
    };
  } | null>(null);
  const [testingHealth, setTestingHealth] = useState(false);
  const [healthTestStatus, setHealthTestStatus] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);

  const lastHealthWebhookUtc = useMemo(
    () => getLatestHealthWebhookTimestamp(dailyMetrics),
    [dailyMetrics]
  );

  const screenTimeTrend = useMemo(
    () => buildWeeklyScreenTimeTrend(dailyMetrics, todayLocal, profile.screenTimeGoalMinutes ?? 240),
    [dailyMetrics, profile.screenTimeGoalMinutes, todayLocal]
  );

  // Feature flags (googleCalendarWritesEnabled = OFF by default, trustRoutineReminderWrites = OFF)
  const [featureFlags, setFeatureFlags] = useState<CadenceFeatureFlags>(() => getFeatureFlags());

  useEffect(() => {
    return subscribeFeatureFlags(() => setFeatureFlags(getFeatureFlags()));
  }, []);

  const syncPreview = useMemo(
    () =>
      buildSemesterSyncPreview({
        academicEvents,
        dayOrderOverrides,
        tasks,
        courses,
        term: academicTerm,
        gymDays,
        timeZone: profile.timeZone,
        includeClasses: false,
      }),
    [academicEvents, academicTerm, courses, dayOrderOverrides, gymDays, profile.timeZone, tasks]
  );

  const [sleepInput, setSleepInput] = useState(
    todayMetric?.sleepHours !== undefined ? String(todayMetric.sleepHours) : ''
  );
  const [stepsInput, setStepsInput] = useState(
    todayMetric?.steps !== undefined ? String(todayMetric.steps) : ''
  );
  const [calInput, setCalInput] = useState(
    todayMetric?.activeCaloriesKcal !== undefined ? String(todayMetric.activeCaloriesKcal) : ''
  );
  const [rhrInput, setRhrInput] = useState(
    todayMetric?.restingHeartRateBpm !== undefined ? String(todayMetric.restingHeartRateBpm) : ''
  );
  const [waterInput, setWaterInput] = useState(
    todayMetric?.waterLiters !== undefined ? String(todayMetric.waterLiters) : ''
  );
  const [proteinInput, setProteinInput] = useState(
    todayMetric?.proteinGrams !== undefined ? String(todayMetric.proteinGrams) : ''
  );

  // Screen time screenshot OCR + Editable Confirm Sheet (S4b: never auto-saves)
  const [ocrScreenBusy, setOcrScreenBusy] = useState(false);
  const [screenError, setScreenError] = useState<string | null>(null);
  const [screenDraft, setScreenDraft] = useState<EditableScreenTimeDraft | null>(null);

  useEffect(() => {
    if (subtab !== 'health' && subtab !== 'settings') return;
    if (!user) return;
    void (async () => {
      try {
        const headers = await getServerAuthHeaders();
        const res = await fetch('/api/ai/status', { headers });
        if (res.ok) {
          const data = (await res.json()) as {
            shortcutConfigured: boolean;
            usedToday: number;
            dailyCap: number;
            budgetAlertTriggered: boolean;
            source?: 'firestore' | 'firestore_cache' | 'firestore_unavailable';
            quotaHealth?: {
              inAppAuthMode: string;
              serverAuthMode: string;
              shortcutFirestoreReady: boolean;
              ownerUidPinned: boolean;
              probeStatus: 'ok' | 'permission_denied' | 'no_credentials' | 'unreachable';
              detail: string;
            };
          };
          setShortcutConfigured(data.shortcutConfigured);
          setAiUsageStatus({
            usedToday: data.usedToday,
            dailyCap: data.dailyCap,
            budgetAlertTriggered: data.budgetAlertTriggered,
            source: data.source,
            quotaHealth: data.quotaHealth,
          });
        }
      } catch {
        // Offline
      }
    })();
  }, [getServerAuthHeaders, subtab, user]);

  const handleTestHealthWebhook = async () => {
    setTestingHealth(true);
    setHealthTestStatus(null);
    try {
      const headers = await getServerAuthHeaders();
      const res = await fetch('/api/health/test', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          dateLocal: todayLocal,
          sleepHours: 7.4,
          steps: 8240,
          activeCaloriesKcal: 430,
          restingHeartRateBpm: 59,
          waterLiters: 2.2,
          proteinGrams: 105,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(
          err.error || 'Sign in with Google first to verify the server health webhook endpoint.'
        );
      }
      const payload = (await res.json().catch(() => ({}))) as {
        saved?: { receivedAtUtc?: string };
        shortcutConfigured?: boolean;
      };
      if (typeof payload.shortcutConfigured === 'boolean') {
        setShortcutConfigured(payload.shortcutConfigured);
      }
      const receivedIso = payload.saved?.receivedAtUtc ?? new Date().toISOString();
      await saveDailyMetric({
        dateLocal: todayLocal,
        sleepHours: 7.4,
        steps: 8240,
        activeCaloriesKcal: 430,
        restingHeartRateBpm: 59,
        waterLiters: 2.2,
        proteinGrams: 105,
        lastWebhookReceivedAtUtc: receivedIso,
        source: 'ios_shortcut',
      });
      setHealthTestStatus({
        kind: 'success',
        message: `Test payload received & merged for ${todayLocal} (0 AI quota used).`,
      });
      showToast('Verified server health inbox — Apple Health metrics updated!');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Test health payload failed.';
      setHealthTestStatus({ kind: 'error', message: msg });
      showToast(msg);
    } finally {
      setTestingHealth(false);
    }
  };

  const handleSaveManualHealth = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveDailyMetric({
      dateLocal: todayLocal,
      sleepHours: sleepInput !== '' ? Number(sleepInput) : undefined,
      steps: stepsInput !== '' ? Math.round(Number(stepsInput)) : undefined,
      activeCaloriesKcal: calInput !== '' ? Number(calInput) : undefined,
      restingHeartRateBpm: rhrInput !== '' ? Number(rhrInput) : undefined,
      waterLiters: waterInput !== '' ? Number(waterInput) : undefined,
      proteinGrams: proteinInput !== '' ? Math.round(Number(proteinInput)) : undefined,
      source: 'manual',
    });
    showToast('Saved daily health metrics.');
  };

  const handleScreenTimeUpload = async (file: File) => {
    setOcrScreenBusy(true);
    setScreenError(null);
    setScreenDraft(null);
    try {
      const prepared = await prepareFileForAiUpload(file, { maxDimensionPx: 1600 });
      const headers = await getServerAuthHeaders();
      const res = await fetch('/api/ai/screen-time', {
        method: 'POST',
        headers,
        body: JSON.stringify({ imageBase64: prepared.base64, mimeType: prepared.mimeType }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Screen Time OCR failed.');
      }
      const raw = await res.json();
      const parsed = parseScreenTimeModelOutput(raw, todayLocal);
      if (!parsed.ok) {
        throw new Error(`Invalid Screen Time response: ${parsed.error}`);
      }
      setScreenDraft(parsed.draft);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Screenshot import failed.';
      setScreenError(msg);
      showToast(msg);
    } finally {
      setOcrScreenBusy(false);
    }
  };

  // ---------------- EMAIL DIGEST STATE (S2) ----------------
  const [newWhitelistEntry, setNewWhitelistEntry] = useState('');
  const [extractingEmailId, setExtractingEmailId] = useState<string | null>(null);

  const handleExtractFromEmail = async (email: CollegeEmailDigestItem, mode: 'academic' | 'payment') => {
    const token = getLoadedAccessToken();
    if (!token) {
      showToast('Reconnect Google to inspect this email.');
      return;
    }
    setExtractingEmailId(email.id);
    markEmailOpened(email.id);
    try {
      // S2: Fetch single body in-memory, send to extractor, discard body immediately
      const bodyText = await fetchSingleEmailPlainBody(token, email.id);
      const headers = await getServerAuthHeaders();
      const nowParts = getLocalDateParts(new Date(), profile.timeZone);
      const res = await fetch('/api/ai/email-extract', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          subject: email.subject,
          from: email.from,
          bodyText,
          mode,
          courses: courses.map((c) => ({ id: c.id, code: c.code, name: c.name })),
          localNowLabel: `${nowParts.dateLocal} ${nowParts.timeLocal}`,
          timeZone: profile.timeZone,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Email extraction failed.');
      }
      const data = (await res.json()) as {
        kind: 'task' | 'exam' | 'payment' | 'none';
        task?: {
          title: string;
          courseId?: string | null;
          subjectHint?: string | null;
          relativeDateExpr: Parameters<typeof resolveRelativeDateExpression>[0];
          weightPct?: number | null;
          effort: 'low' | 'medium' | 'high';
          isExam?: boolean;
          examRoom?: string | null;
        } | null;
        payment?: {
          amount: number;
          merchant: string;
          category: string;
          paymentMethod: PaymentMethod;
        } | null;
      };

      if (data.kind === 'payment' && data.payment) {
        // W6: Route to Payment Review Queue (never auto-posted!)
        addPaymentReviewItem({
          id: `rev_pay_${Date.now()}`,
          emailId: email.id,
          amount: data.payment.amount,
          merchant: data.payment.merchant,
          category: data.payment.category,
          paymentMethod: data.payment.paymentMethod,
          timestampUtc: email.dateUtc,
          snippet: email.snippet,
        });
        showToast(`Queued ${formatInr(data.payment.amount)} in Payments Review Queue.`);
      } else if ((data.kind === 'task' || data.kind === 'exam') && data.task) {
        const course = courses.find((c) => c.id === data.task!.courseId) ?? null;
        const resolved = resolveRelativeDateExpression(
          data.task.relativeDateExpr,
          new Date(),
          profile.timeZone,
          course
        );
        if (data.kind === 'exam' && resolved.dateLocal && !resolved.rejectedPast) {
          await saveAcademicEvent({
            ownerId: profile.ownerId,
            id: `ae_exam_em_${Date.now()}`,
            type: 'exam',
            title: data.task.title,
            startDate: resolved.dateLocal,
            endDate: resolved.dateLocal,
            allDay: !resolved.hasDueTime,
            courseId: course?.id,
            startTimeLocal: resolved.hasDueTime ? (resolved.timeLocal ?? undefined) : undefined,
            room: data.task.examRoom ?? undefined,
            mapsQuery: data.task.examRoom ?? undefined,
            source: 'email',
            confidence: 'high',
            confirmed: true,
            isSample: false,
            schemaVersion: SCHEMA_VERSION,
          });
          showToast(`Extracted exam "${data.task.title}" to Timetable > Exams.`);
        } else {
          await saveTask({
            ownerId: profile.ownerId,
            id: `task_em_${Date.now()}`,
            title: data.task.title,
            source: 'email',
            courseId: course?.id,
            subjectLabel: course?.code ?? data.task.subjectHint ?? undefined,
            dueAtUtc: resolved.rejectedPast ? null : resolved.dueAtUtc,
            hasDueTime: resolved.hasDueTime,
            weightPct: typeof data.task.weightPct === 'number' ? data.task.weightPct : null,
            effort: data.task.effort ?? 'medium',
            completed: false,
            subtasksById: {},
            updatedAtUtc: new Date().toISOString(),
            schemaVersion: SCHEMA_VERSION,
          });
          showToast(`Extracted "${data.task.title}" to Tasks.`);
        }
      } else {
        showToast('No actionable deadline or transaction found in this email.');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not analyze email.');
    } finally {
      setExtractingEmailId(null);
    }
  };

  // ---------------- SETTINGS & DELETE ALL STATE (S5, S7) ----------------
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteCalendarToo, setDeleteCalendarToo] = useState(true);
  const [deleteTypedWord, setDeleteTypedWord] = useState('');
  const [deletingAll, setDeletingAll] = useState(false);

  const handleExportJson = () => {
    const payload = exportJsonBackup();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cadence-backup-v${SCHEMA_VERSION}-${todayLocal}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported JSON backup (excludes secrets & tokens).');
  };

  const handleImportJson = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text());
      const res = await importJsonBackup(parsed);
      if (!res.ok) showToast(res.error || 'Import failed.');
    } catch {
      showToast('Invalid JSON backup file.');
    }
  };

  const originUrl = typeof window !== 'undefined' ? window.location.origin : 'https://your-cadence-url.app';

  return (
    <div className="space-y-5">
      {/* Header & Subtab Nav */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[#111827] dark:text-[#F1F5F9]">
            Life, Health &amp; Settings
          </h1>
          <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
            Daily habit streaks, everyday INR spend, Apple Health bridge, college Gmail &amp; backup controls
          </p>
        </div>

        <div className="inline-flex flex-wrap gap-1 p-1 rounded-xl bg-[#ECEFF5] dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38]">
          {(
            [
              ['habits', 'Habits', Flame],
              ['payments', 'Payments', CreditCard],
              ['health', 'Health & Shortcuts', HeartPulse],
              ['email', `Email (${emailDigest.length})`, Mail],
              ['settings', 'Settings', Settings],
            ] as const
          ).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSubtab(key)}
              className={`min-h-[40px] px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 ${
                subtab === key
                  ? 'bg-white dark:bg-[#1E222E] text-[#111827] dark:text-[#F1F5F9]'
                  : 'text-[#4B5563] dark:text-[#94A3B8]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* ================= SUBTAB 0: DAILY HABITS & STREAKS ================= */}
      {subtab === 'habits' && <DailyHabitsPanel todayLocal={todayLocal} />}

      {/* ================= SUBTAB 1: PAYMENTS (W6, W3) ================= */}
      {subtab === 'payments' && (
        <div className="space-y-5">
          {/* Monthly Cycle Budget Card */}
          <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <div className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                  Current Budget Cycle (since {cycleSpend.cycleStartLocal} · resets day {profile.budgetCycleDay})
                </div>
                <div className="font-mono text-2xl font-bold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
                  {formatInr(cycleSpend.total)}{' '}
                  <span className="text-sm font-normal text-[#6B7280]">
                    / {formatInr(profile.monthlyBudget)}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={handleExportCsv}
                className="min-h-[40px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
              </button>
            </div>
            <div className="h-2 rounded-full bg-[#ECEFF5] dark:bg-[#0D0F14] overflow-hidden">
              <div
                className={`h-full transition-all ${
                  cycleSpend.total > profile.monthlyBudget ? 'bg-[#B91C1C]' : 'bg-[#2563EB]'
                }`}
                style={{ width: `${Math.min(100, Math.round((cycleSpend.total / Math.max(1, profile.monthlyBudget)) * 100))}%` }}
              />
            </div>

            {/* 1-Tap Everyday Campus Presets */}
            <div className="pt-2 flex flex-wrap items-center gap-2">
              <span className="text-xs text-[#6B7280] dark:text-[#94A3B8]">Quick log:</span>
              {CAMPUS_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => void handleQuickPreset(p)}
                  className="min-h-[38px] px-3 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]"
                >
                  + {p.label} ({formatInr(p.amount)})
                </button>
              ))}
            </div>
          </section>

          {/* Bank / UPI Email Review Queue (W6 — never auto-posted) */}
          {paymentReviewQueue.length > 0 && (
            <section className="rounded-2xl bg-[#FEF3C7]/60 dark:bg-[#451A03]/40 border border-[#F59E0B]/30 p-5 space-y-3">
              <h2 className="text-sm font-semibold text-[#B45309] dark:text-[#FBBF24]">
                Bank / UPI Email Review Queue ({paymentReviewQueue.length})
              </h2>
              <div className="divide-y divide-[#F59E0B]/20">
                {paymentReviewQueue.map((item) => (
                  <div key={item.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="space-y-0.5">
                      <div className="font-semibold text-[#111827] dark:text-[#F1F5F9]">
                        {formatInr(item.amount)} · {item.merchant} ({item.paymentMethod})
                      </div>
                      <div className="text-[#4B5563] dark:text-[#94A3B8]">{item.snippet}</div>
                      {item.possibleDuplicateOfId && (
                        <div className="font-medium text-[#B91C1C] dark:text-[#F87171]">
                          Possible duplicate of a recent manual entry within 12h.
                        </div>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => void approvePaymentReviewItem(item.id)}
                        className="min-h-[36px] px-3 rounded-lg bg-[#15803D] text-white font-medium"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => dismissPaymentReviewItem(item.id)}
                        className="min-h-[36px] px-3 rounded-lg border border-[#E4E7EF] dark:border-[#262B38]"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Add Expense + Recent Ledger */}
            <div className="lg:col-span-7 space-y-4">
              <form
                onSubmit={(e) => void handleAddPayment(e)}
                className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3"
              >
                <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">Log Expense</h2>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <input
                    type="number"
                    required
                    min={1}
                    step="any"
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    placeholder="₹ Amount"
                    className="min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 font-mono"
                  />
                  <input
                    required
                    value={payMerchant}
                    onChange={(e) => setPayMerchant(e.target.value)}
                    placeholder="Merchant / Note"
                    className="col-span-1 sm:col-span-2 min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
                  />
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                    className="min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
                  >
                    <option value="UPI">UPI</option>
                    <option value="Card">Card</option>
                    <option value="Cash">Cash</option>
                    <option value="Apple Pay">Apple Pay</option>
                  </select>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <select
                    value={payCategory}
                    onChange={(e) => setPayCategory(e.target.value)}
                    className="min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-xs"
                  >
                    {['Food & Canteen', 'Mess', 'Stationery', 'Transport', 'Laundry', 'Gym & Supplements', 'Other'].map(
                      (cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      )
                    )}
                  </select>
                  <button
                    type="submit"
                    className="min-h-[44px] px-5 rounded-xl bg-[#2563EB] text-white text-xs font-medium hover:bg-[#1D4ED8]"
                  >
                    Add Expense
                  </button>
                </div>
              </form>

              <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                {payments.length === 0 ? (
                  <div className="p-6 text-center text-xs text-[#6B7280]">No expenses logged yet.</div>
                ) : (
                  payments.slice(0, 20).map((p) => (
                    <div key={p.id} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[#111827] dark:text-[#F1F5F9] truncate">
                          {p.merchant}
                        </div>
                        <div className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                          {p.category} · {p.paymentMethod} ·{' '}
                          {formatUtcForDisplay(p.timestampUtc, profile.timeZone, { includeTime: false })}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono text-sm font-semibold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
                          {formatInr(p.amount)}
                        </span>
                        <button
                          type="button"
                          onClick={() => void deletePayment(p.id)}
                          className="p-1 text-[#6B7280] hover:text-[#B91C1C]"
                          aria-label="Delete payment"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </section>
            </div>

            {/* Recurring Dues (W3) */}
            <div className="lg:col-span-5 space-y-4">
              <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3">
                <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                  Recurring Dues (Hostel, Mess, Gym, Wi-Fi)
                </h2>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!dueTitle.trim() || !dueDate) return;
                    await saveRecurringDue({
                      ownerId: profile.ownerId,
                      id: `due_${Date.now()}`,
                      title: dueTitle.trim(),
                      amount: Number(dueAmount) || 0,
                      dueDateLocal: dueDate,
                      paid: false,
                      schemaVersion: SCHEMA_VERSION,
                    });
                    setDueTitle('');
                    setDueAmount('');
                    setDueDate('');
                    showToast('Added recurring due.');
                  }}
                  className="space-y-2"
                >
                  <input
                    required
                    value={dueTitle}
                    onChange={(e) => setDueTitle(e.target.value)}
                    placeholder="e.g. Monthly Mess Bill"
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      min={0}
                      value={dueAmount}
                      onChange={(e) => setDueAmount(e.target.value)}
                      placeholder="₹ Amount"
                      className="min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 font-mono"
                    />
                    <input
                      type="date"
                      required
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                      className="min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
                    />
                  </div>
                  <button
                    type="submit"
                    className="w-full min-h-[44px] rounded-xl bg-[#2563EB] text-white text-xs font-medium"
                  >
                    Add Due
                  </button>
                </form>

                <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] pt-2">
                  {recurringDues.map((d) => (
                    <div key={d.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                      <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={d.paid}
                          onChange={() => void saveRecurringDue({ ...d, paid: !d.paid })}
                          className="w-4 h-4 accent-[#15803D]"
                        />
                        <div className="min-w-0">
                          <div className={`font-medium truncate ${d.paid ? 'line-through opacity-60' : ''}`}>
                            {d.title} · {formatInr(d.amount)}
                          </div>
                          <div className="text-[#6B7280] font-mono">Due {d.dueDateLocal}</div>
                        </div>
                      </label>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {hasGoogleToken && !d.paid && (
                          <button
                            type="button"
                            onClick={() =>
                              scheduleCadenceAlert({
                                targetKind: 'due',
                                targetId: d.id,
                                summary: `Payment Due: ${d.title} (${formatInr(d.amount)})`,
                                startUtc: localWallClockToUtcIso(d.dueDateLocal, '09:00', profile.timeZone),
                                popupMinutesBefore: 60,
                              })
                            }
                            className="p-1.5 rounded-lg border border-[#E4E7EF] dark:border-[#262B38]"
                            title="Add Cadence Calendar alert"
                          >
                            <Bell className="w-3.5 h-3.5 text-[#15803D]" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void deleteRecurringDue(d.id)}
                          className="p-1 text-[#6B7280] hover:text-[#B91C1C]"
                          aria-label="Delete due"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          </div>
        </div>
      )}

      {/* ================= SUBTAB 2: HEALTH & iOS SHORTCUTS (B1, B2, P6, W7) ================= */}
      {subtab === 'health' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* iOS Shortcuts Apple Health Bridge (N3: Single SHORTCUT_SECRET env var) */}
          <section className="lg:col-span-7 rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-0.5">
                <h2 className="text-base font-semibold text-[#111827] dark:text-[#F1F5F9] flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" />
                  <span>iOS Shortcuts Apple Health Bridge</span>
                </h2>
                <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                  Protected by your server <code className="font-mono">SHORTCUT_SECRET</code> env var (constant-time check) · Scoped to <code className="font-mono">/api/health</code> &amp; <code className="font-mono">/api/ai/extract</code>
                </p>
              </div>
              <button
                type="button"
                data-testid="send-test-health-btn"
                disabled={testingHealth}
                onClick={() => void handleTestHealthWebhook()}
                className="min-h-[44px] px-4 rounded-xl bg-[#15803D] text-white text-xs font-medium hover:bg-[#166534] inline-flex items-center gap-1.5 shrink-0"
              >
                {testingHealth ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                <span>Send Test Health Payload</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3.5 py-2.5 text-xs">
              <span className="text-[#4B5563] dark:text-[#94A3B8]">
                Last webhook received:{' '}
                <strong className="font-mono text-[#111827] dark:text-[#F1F5F9]">
                  {lastHealthWebhookUtc
                    ? formatUtcForDisplay(lastHealthWebhookUtc, profile.timeZone, { includeTime: true })
                    : 'Not received yet'}
                </strong>
              </span>
              <span className="text-[11px] text-[#15803D] dark:text-[#34D399] font-medium">
                Does not count toward daily AI cap
              </span>
            </div>

            {healthTestStatus && (
              <p
                data-testid="health-test-status"
                className={`text-xs font-medium rounded-xl px-3.5 py-2.5 border ${
                  healthTestStatus.kind === 'success'
                    ? 'bg-[#DCFCE7]/50 dark:bg-[#052E16]/40 border-[#15803D]/30 text-[#15803D] dark:text-[#4ADE80]'
                    : 'bg-[#FEE2E2]/50 dark:bg-[#450A0A]/40 border-[#B91C1C]/30 text-[#B91C1C] dark:text-[#F87171]'
                }`}
              >
                {healthTestStatus.message}
              </p>
            )}

            {shortcutConfigured !== null && (
              <p
                className={`text-xs font-medium ${
                  shortcutConfigured
                    ? 'text-[#15803D] dark:text-[#34D399]'
                    : 'text-[#B45309] dark:text-[#FBBF24]'
                }`}
              >
                {shortcutConfigured
                  ? 'SHORTCUT_SECRET is configured on the server and ready for iOS Shortcuts.'
                  : 'Set SHORTCUT_SECRET (16+ random chars) in your server Secrets / .env to enable iPhone Shortcut webhooks.'}
              </p>
            )}

            {/* P6 / S4b: Morning iOS Shortcuts Automation Recipe */}
            <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-4 space-y-2 text-xs text-[#4B5563] dark:text-[#94A3B8]">
              <div className="font-semibold text-[#111827] dark:text-[#F1F5F9]">
                iPhone Shortcuts Personal Automation Setup (No Mac required):
              </div>
              <ol className="list-decimal list-inside space-y-1.5">
                <li>
                  Open <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">Shortcuts → Automation → + → Time of Day</span> (e.g., 7:30 AM every morning, or when Wake-Up Alarm stops).
                </li>
                <li>
                  Select <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">Run Immediately</span> and turn <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">Notify When Run = OFF</span> so it syncs silently in the background.
                </li>
                <li>
                  Add <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">Find Health Samples</span> for Sleep: filter <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">Value is &ldquo;Asleep&rdquo;</span> only (do NOT include &ldquo;In Bed&rdquo;), sum durations in hours. Add separate samples for Steps, Active Energy, and Resting Heart Rate (plus optional Water / Protein).
                </li>
                <li>
                  Add <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">Get Contents of URL</span> → <code className="font-mono text-[#2563EB] dark:text-[#60A5FA]">{originUrl}/api/health</code>, Method <code className="font-mono">POST</code>, Header <code className="font-mono">X-Shortcut-Secret: &lt;your-SHORTCUT_SECRET&gt;</code>, JSON body with any subset of <code className="font-mono">sleepHours</code>, <code className="font-mono">steps</code>, <code className="font-mono">activeCaloriesKcal</code>, <code className="font-mono">restingHeartRateBpm</code>, <code className="font-mono">waterLiters</code>, <code className="font-mono">proteinGrams</code> (idempotent per-field merge).
                </li>
              </ol>
            </div>

            {/* Spike (b): iPhone Voice Quick-Capture Shortcut Recipes */}
            <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-4 space-y-2.5 text-xs text-[#4B5563] dark:text-[#94A3B8]">
              <div className="font-semibold text-[#111827] dark:text-[#F1F5F9]">
                iPhone Quick-Capture Voice Homework Shortcuts (Action Button / Back Tap):
              </div>
              <div className="space-y-1">
                <div className="font-medium text-[#111827] dark:text-[#F1F5F9]">
                  Option A (Recommended — Works from Lock Screen &amp; delivers straight to installed PWA):
                </div>
                <ol className="list-decimal list-inside space-y-1">
                  <li>Add <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">Dictate Text</span> (uses Apple&rsquo;s native on-device speech-to-text).</li>
                  <li>
                    Add <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">Get Contents of URL</span> → <code className="font-mono text-[#2563EB] dark:text-[#60A5FA]">{originUrl}/api/ai/extract</code>, Method <code className="font-mono">POST</code>, Header <code className="font-mono">X-Shortcut-Secret: &lt;your-SHORTCUT_SECRET&gt;</code>, JSON body <code className="font-mono">{'{"text": "<Dictated Text>"}'}</code>.
                  </li>
                  <li>Tasks land directly in your installed Cadence app&rsquo;s Tasks inbox for 1-tap save—no Safari tab needed.</li>
                </ol>
              </div>
              <div className="space-y-1 pt-1 border-t border-[#E4E7EF] dark:border-[#262B38]">
                <div className="font-medium text-[#111827] dark:text-[#F1F5F9]">
                  Option B (Open URL — <code className="font-mono">{originUrl}/?dictate=1</code>):
                </div>
                <p>
                  Note: iOS Shortcuts <span className="font-medium">Open URL</span> always opens Mobile Safari (not the Home Screen app container), and Safari has separate local storage from the installed app. Sign in with Google once in Safari so saved tasks sync to your installed Cadence app via Firestore.
                </p>
              </div>
            </div>
          </section>

          {/* Manual Health Fallback + Screen Time Screenshot Import (S4b) */}
          <div className="lg:col-span-5 space-y-4">
            <form
              onSubmit={(e) => void handleSaveManualHealth(e)}
              className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                Manual Daily Health Log ({todayLocal})
              </h2>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="text-xs text-[#6B7280]">Sleep (hrs)</label>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={24}
                    value={sleepInput}
                    onChange={(e) => setSleepInput(e.target.value)}
                    placeholder="7.5"
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[#6B7280]">Steps</label>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    value={stepsInput}
                    onChange={(e) => setStepsInput(e.target.value)}
                    placeholder="7500"
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[#6B7280]">Active kcal</label>
                  <input
                    type="number"
                    min={0}
                    max={10000}
                    value={calInput}
                    onChange={(e) => setCalInput(e.target.value)}
                    placeholder="420"
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[#6B7280]">Resting HR (bpm)</label>
                  <input
                    type="number"
                    min={30}
                    max={220}
                    value={rhrInput}
                    onChange={(e) => setRhrInput(e.target.value)}
                    placeholder="60"
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[#6B7280]">Water (L)</label>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={20}
                    value={waterInput}
                    onChange={(e) => setWaterInput(e.target.value)}
                    placeholder="2.5"
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[#6B7280]">Protein (g)</label>
                  <input
                    type="number"
                    min={0}
                    max={500}
                    value={proteinInput}
                    onChange={(e) => setProteinInput(e.target.value)}
                    placeholder="110"
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 font-mono"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="w-full min-h-[44px] rounded-xl bg-[#2563EB] text-white text-xs font-medium"
              >
                Save Daily Health
              </button>
            </form>

            {/* S4b: Screen Time Screenshot Import (Manual only, editable confirm sheet + 7-day trend) */}
            <section
              data-testid="screen-time-section"
              className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                    Screen Time (Manual Screenshot Import)
                  </h2>
                  <p className="text-xs text-[#6B7280] dark:text-[#94A3B8] mt-0.5">
                    iOS does not give web apps automatic Screen Time access. Import a screenshot manually to extract daily total &amp; top apps (counts as 1 cached AI call; always requires your confirmation before saving).
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[#4B5563] dark:text-[#94A3B8]">
                  Gentle daily goal:{' '}
                  <strong className="font-mono text-[#111827] dark:text-[#F1F5F9]">
                    {formatMinutesAsHoursMinutes(screenTimeTrend.goalMinutes)}
                  </strong>
                </span>
                {screenTimeTrend.avgMinutes !== null && (
                  <span className="font-mono text-[#6B7280] dark:text-[#94A3B8]">
                    7d avg: {formatMinutesAsHoursMinutes(screenTimeTrend.avgMinutes)}
                  </span>
                )}
              </div>

              {todayMetric?.screenTimeMinutes !== undefined && (
                <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[#4B5563] dark:text-[#94A3B8]">Logged today ({todayLocal})</span>
                    <span
                      className={`font-mono font-semibold ${
                        todayMetric.screenTimeMinutes > screenTimeTrend.goalMinutes
                          ? 'text-[#B45309] dark:text-[#FBBF24]'
                          : 'text-[#15803D] dark:text-[#34D399]'
                      }`}
                    >
                      {formatMinutesAsHoursMinutes(todayMetric.screenTimeMinutes)}
                    </span>
                  </div>
                  {todayMetric.topApps && todayMetric.topApps.length > 0 && (
                    <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                      Top apps:{' '}
                      {todayMetric.topApps
                        .slice(0, 4)
                        .map((a) => `${a.name} (${formatMinutesAsHoursMinutes(a.minutes)})`)
                        .join(' · ')}
                    </div>
                  )}
                </div>
              )}

              <label
                data-testid="import-screen-time-btn"
                className="min-h-[44px] px-4 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium inline-flex items-center gap-2 cursor-pointer hover:bg-[#F6F7FA] dark:hover:bg-[#0D0F14]"
              >
                {ocrScreenBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                <span>Import Screen Time screenshot</span>
                <input
                  type="file"
                  accept="image/*"
                  aria-label="Import Screen Time screenshot"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleScreenTimeUpload(f);
                    e.currentTarget.value = '';
                  }}
                />
              </label>

              {screenError && (
                <p className="text-xs text-[#B91C1C] dark:text-[#F87171]">{screenError}</p>
              )}

              {/* Editable Confirm Sheet (never auto-saves) */}
              {screenDraft && (
                <div
                  data-testid="screen-time-confirm-sheet"
                  className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#2563EB]/40 p-3.5 space-y-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-[#111827] dark:text-[#F1F5F9]">
                      Confirm Screen Time Before Saving
                    </div>
                    <span className="font-mono text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                      Confidence: {screenDraft.confidence}
                    </span>
                  </div>
                  <p className="text-[#4B5563] dark:text-[#94A3B8]">{screenDraft.summary}</p>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label className="text-[11px] text-[#6B7280]">Date</label>
                      <input
                        type="date"
                        aria-label="Screen Time date"
                        value={screenDraft.dateLocal}
                        onChange={(e) =>
                          setScreenDraft((prev) => (prev ? { ...prev, dateLocal: e.target.value } : prev))
                        }
                        className="w-full min-h-[40px] rounded-lg bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-2.5 font-mono"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] text-[#6B7280]">
                        Total Minutes ({formatMinutesAsHoursMinutes(screenDraft.totalMinutes)})
                      </label>
                      <input
                        type="number"
                        aria-label="Screen Time total minutes"
                        min={0}
                        max={1440}
                        value={screenDraft.totalMinutes}
                        onChange={(e) =>
                          setScreenDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  totalMinutes: Math.max(0, Math.min(1440, Number(e.target.value) || 0)),
                                }
                              : prev
                          )
                        }
                        className="w-full min-h-[40px] rounded-lg bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-2.5 font-mono"
                      />
                    </div>
                  </div>

                  {/* Editable Top Apps List */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">Top Apps</span>
                      <button
                        type="button"
                        onClick={() =>
                          setScreenDraft((prev) =>
                            prev && prev.topApps.length < 10
                              ? { ...prev, topApps: [...prev.topApps, { name: '', minutes: 15 }] }
                              : prev
                          )
                        }
                        className="text-[11px] font-medium text-[#2563EB] dark:text-[#60A5FA]"
                      >
                        + Add App
                      </button>
                    </div>
                    {screenDraft.topApps.length === 0 ? (
                      <div className="text-[11px] text-[#6B7280]">No individual apps extracted — you can add them manually above.</div>
                    ) : (
                      screenDraft.topApps.map((appRow, idx) => (
                        <div key={idx} className="flex items-center gap-1.5">
                          <input
                            type="text"
                            aria-label={`Top app ${idx + 1} name`}
                            value={appRow.name}
                            placeholder="App name"
                            onChange={(e) =>
                              setScreenDraft((prev) => {
                                if (!prev) return prev;
                                const nextApps = prev.topApps.map((a, i) =>
                                  i === idx ? { ...a, name: e.target.value } : a
                                );
                                return { ...prev, topApps: nextApps };
                              })
                            }
                            className="flex-1 min-h-[38px] rounded-lg bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-2.5"
                          />
                          <input
                            type="number"
                            aria-label={`Top app ${idx + 1} minutes`}
                            min={0}
                            max={1440}
                            value={appRow.minutes}
                            onChange={(e) =>
                              setScreenDraft((prev) => {
                                if (!prev) return prev;
                                const nextApps = prev.topApps.map((a, i) =>
                                  i === idx
                                    ? { ...a, minutes: Math.max(0, Math.min(1440, Number(e.target.value) || 0)) }
                                    : a
                                );
                                return { ...prev, topApps: nextApps };
                              })
                            }
                            className="w-20 min-h-[38px] rounded-lg bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-2 font-mono"
                          />
                          <button
                            type="button"
                            aria-label={`Remove top app ${idx + 1}`}
                            onClick={() =>
                              setScreenDraft((prev) =>
                                prev ? { ...prev, topApps: prev.topApps.filter((_, i) => i !== idx) } : prev
                              )
                            }
                            className="p-1.5 text-[#6B7280] hover:text-[#B91C1C]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      data-testid="screen-time-confirm-save"
                      onClick={async () => {
                        const cleanApps = screenDraft.topApps
                          .map((a) => ({ name: a.name.trim(), minutes: Math.max(0, Math.round(a.minutes)) }))
                          .filter((a) => a.name.length > 0);
                        await saveDailyMetric({
                          dateLocal: screenDraft.dateLocal,
                          screenTimeMinutes: Math.max(0, Math.min(1440, Math.round(screenDraft.totalMinutes))),
                          topApps: cleanApps,
                          source: 'screenshot',
                        });
                        setScreenDraft(null);
                        showToast('Saved confirmed Screen Time log.');
                      }}
                      className="min-h-[40px] px-4 rounded-lg bg-[#2563EB] text-white font-medium"
                    >
                      Confirm &amp; Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setScreenDraft(null)}
                      className="min-h-[40px] px-3 rounded-lg text-[#6B7280]"
                    >
                      Discard
                    </button>
                  </div>
                </div>
              )}

              {/* 7-Day Weekly Screen Time Trend */}
              <div className="pt-2 border-t border-[#E4E7EF] dark:border-[#262B38] space-y-2">
                <div className="flex items-center justify-between text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                  <span>7-Day Trend</span>
                  <span>
                    {screenTimeTrend.loggedDays === 0
                      ? 'No days logged yet'
                      : `${screenTimeTrend.loggedDays}/7 days logged · ${screenTimeTrend.daysOverGoal} above goal`}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {screenTimeTrend.days.map((d) => {
                    const maxScale = Math.max(screenTimeTrend.goalMinutes * 1.4, d.minutes ?? 0, 120);
                    const pct = d.minutes !== null ? Math.min(100, Math.round((d.minutes / maxScale) * 100)) : 0;
                    return (
                      <div key={d.dateLocal} className="flex items-center gap-2 text-[11px]">
                        <span className="w-12 font-mono text-[#6B7280] shrink-0">{d.dateLocal.slice(5)}</span>
                        <div className="flex-1 h-2 rounded-full bg-[#F6F7FA] dark:bg-[#0D0F14] overflow-hidden">
                          {d.minutes !== null && (
                            <div
                              className={`h-full rounded-full ${
                                d.overGoal ? 'bg-[#D97706]' : 'bg-[#2563EB]'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          )}
                        </div>
                        <span className="w-14 text-right font-mono tabular-nums text-[#111827] dark:text-[#F1F5F9] shrink-0">
                          {d.minutes !== null ? formatMinutesAsHoursMinutes(d.minutes) : '—'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>
          </div>
        </div>
      )}

      {/* ================= SUBTAB 3: COLLEGE EMAIL DIGEST (S2, W1) ================= */}
      {subtab === 'email' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 space-y-4">
            <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E4E7EF] dark:border-[#262B38] flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                    Whitelisted College &amp; Bank Digest (Pull-Only)
                  </h2>
                  <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                    Metadata-first sync · Email bodies are fetched on-tap only and never persisted
                  </p>
                </div>
                {hasGoogleToken && (
                  <button
                    type="button"
                    onClick={() => void syncGoogleWorkspace()}
                    className="min-h-[40px] px-3 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Pull Now</span>
                  </button>
                )}
              </div>

              {emailDigest.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#6B7280] dark:text-[#94A3B8]">
                  {hasGoogleToken
                    ? 'No recent emails matched your sender whitelist.'
                    : 'Sign in with Google to pull whitelisted college emails.'}
                </div>
              ) : (
                <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                  {emailDigest.map((em) => (
                    <div key={em.id} className="p-4 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                            {em.senderCategory} · {em.from}
                          </div>
                          <h3 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                            {em.subject}
                          </h3>
                        </div>
                        <span className="text-[11px] font-mono text-[#6B7280] shrink-0">
                          {formatUtcForDisplay(em.dateUtc, profile.timeZone, { includeTime: false })}
                        </span>
                      </div>
                      <p className="text-xs text-[#4B5563] dark:text-[#94A3B8]">{em.snippet}</p>
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          disabled={extractingEmailId === em.id}
                          onClick={() => void handleExtractFromEmail(em, 'academic')}
                          className="min-h-[36px] px-3 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium inline-flex items-center gap-1.5"
                        >
                          {extractingEmailId === em.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Sparkles className="w-3.5 h-3.5 text-[#2563EB]" />
                          )}
                          <span>Extract Task / Exam</span>
                        </button>
                        {em.senderCategory === 'Bank/UPI' && (
                          <button
                            type="button"
                            disabled={extractingEmailId === em.id}
                            onClick={() => void handleExtractFromEmail(em, 'payment')}
                            className="min-h-[36px] px-3 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium inline-flex items-center gap-1.5"
                          >
                            <CreditCard className="w-3.5 h-3.5 text-[#15803D]" />
                            <span>Send to Spend Review</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Sender Whitelist + W1 Native iPhone Alert Guides */}
          <div className="lg:col-span-5 space-y-4">
            <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3">
              <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                College Sender Whitelist
              </h2>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = newWhitelistEntry.trim().toLowerCase();
                  if (!clean) return;
                  if (!profile.collegeSenderWhitelist.includes(clean)) {
                    void updateProfile({
                      collegeSenderWhitelist: [...profile.collegeSenderWhitelist, clean],
                    });
                  }
                  setNewWhitelistEntry('');
                }}
                className="flex gap-2"
              >
                <input
                  value={newWhitelistEntry}
                  onChange={(e) => setNewWhitelistEntry(e.target.value)}
                  placeholder="@iit.ac.in or prof@college.edu"
                  className="flex-1 min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-sm"
                />
                <button
                  type="submit"
                  className="min-h-[44px] px-4 rounded-xl bg-[#2563EB] text-white text-xs font-medium"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </form>

              <div className="space-y-1.5">
                {profile.collegeSenderWhitelist.map((entry) => (
                  <div key={entry} className="flex items-center justify-between text-xs py-1">
                    <span className="font-mono text-[#111827] dark:text-[#F1F5F9]">{entry}</span>
                    <button
                      type="button"
                      onClick={() =>
                        void updateProfile({
                          collegeSenderWhitelist: profile.collegeSenderWhitelist.filter((x) => x !== entry),
                        })
                      }
                      className="text-[#B91C1C]"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>

              <label className="flex items-center gap-2 pt-2 border-t border-[#E4E7EF] dark:border-[#262B38] text-xs text-[#4B5563] dark:text-[#94A3B8] cursor-pointer">
                <input
                  type="checkbox"
                  checked={profile.bankAlertEnabled}
                  onChange={(e) => void updateProfile({ bankAlertEnabled: e.target.checked })}
                  className="w-4 h-4 accent-[#2563EB]"
                />
                <span>Include opt-in Bank / UPI transaction alert emails (queued for manual review)</span>
              </label>
            </section>

            {/* W1: Native iPhone Gmail & Classroom Background Notification Tips */}
            <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-2.5 text-xs text-[#4B5563] dark:text-[#94A3B8]">
              <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                Background iPhone Alerts for College Email &amp; Classroom
              </h2>
              <p>
                Because Cadence is a pull-only web app (no background server polling), use the native Gmail &amp; Classroom iPhone apps for instant lock-screen pings:
              </p>
              <ol className="list-decimal list-inside space-y-1">
                <li>In Gmail web, create a Filter matching your college domain or professor emails.</li>
                <li>Apply a label named <span className="font-mono font-semibold text-[#111827] dark:text-[#F1F5F9]">College Urgent</span>.</li>
                <li>Open the Gmail iPhone app → Settings → Notifications → Label notifications.</li>
                <li>Enable push alerts specifically for <span className="font-mono">College Urgent</span>.</li>
                <li>Keep Google Classroom iPhone app notifications enabled for instant new-assignment alerts.</li>
              </ol>
            </section>
          </div>
        </div>
      )}

      {/* ================= SUBTAB 4: SETTINGS, BACKUP & DELETE ALL ================= */}
      {subtab === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 space-y-4">
            {/* Appearance, Timezone & Attendance Settings */}
            <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-4">
              <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                Preferences &amp; Attendance Rules
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="space-y-1">
                  <label className="text-[#6B7280] dark:text-[#94A3B8]">Theme</label>
                  <select
                    value={profile.theme}
                    onChange={(e) => void updateProfile({ theme: e.target.value as ThemeMode })}
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
                  >
                    <option value="system">System (Adaptive iOS)</option>
                    <option value="light">Light Mode</option>
                    <option value="dark">Dark Mode</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[#6B7280] dark:text-[#94A3B8]">Display Timezone</label>
                  <select
                    value={profile.timeZone}
                    onChange={(e) => void updateProfile({ timeZone: e.target.value })}
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
                  >
                    <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
                    <option value="UTC">UTC</option>
                    <option value="America/New_York">America/New_York</option>
                    <option value="America/Los_Angeles">America/Los_Angeles</option>
                    <option value="Europe/London">Europe/London</option>
                    <option value="Asia/Singapore">Asia/Singapore</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[#6B7280] dark:text-[#94A3B8]">Attendance Mode (B6)</label>
                  <select
                    value={profile.attendanceMode}
                    onChange={(e) => void updateProfile({ attendanceMode: e.target.value as AttendanceMode })}
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
                  >
                    <option value="semester_total">Semester-total (uses term dates)</option>
                    <option value="to_date">To-date (held classes only)</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[#6B7280] dark:text-[#94A3B8]">Attendance Scope</label>
                  <select
                    value={profile.attendanceScope}
                    onChange={(e) => void updateProfile({ attendanceScope: e.target.value as AttendanceScope })}
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
                  >
                    <option value="per_subject">Per-subject</option>
                    <option value="overall">Overall aggregate</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[#6B7280] dark:text-[#94A3B8]">Default Target Attendance %</label>
                  <input
                    type="number"
                    min={50}
                    max={99}
                    value={profile.defaultTargetAttendancePct}
                    onChange={(e) =>
                      void updateProfile({
                        defaultTargetAttendancePct: Math.max(50, Math.min(99, Number(e.target.value) || 75)),
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[#6B7280] dark:text-[#94A3B8]">Walk Buffer (minutes)</label>
                  <input
                    type="number"
                    min={0}
                    max={45}
                    value={profile.walkTimeMinutes}
                    onChange={(e) =>
                      void updateProfile({
                        walkTimeMinutes: Math.max(0, Math.min(45, Number(e.target.value) || 0)),
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[#6B7280] dark:text-[#94A3B8]">Monthly Budget (INR)</label>
                  <input
                    type="number"
                    min={500}
                    step={500}
                    value={profile.monthlyBudget}
                    onChange={(e) =>
                      void updateProfile({ monthlyBudget: Math.max(500, Number(e.target.value) || 6000) })
                    }
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[#6B7280] dark:text-[#94A3B8]">Budget Cycle Start Day (1–28)</label>
                  <input
                    type="number"
                    min={1}
                    max={28}
                    value={profile.budgetCycleDay}
                    onChange={(e) =>
                      void updateProfile({
                        budgetCycleDay: Math.max(1, Math.min(28, Number(e.target.value) || 1)),
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 font-mono"
                  />
                </div>
              </div>
            </section>

            {/* S4b: Gym, Recovery, Wake Lock & Screen Time Settings */}
            <section
              data-testid="s4-settings-section"
              className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-4"
            >
              <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                Gym, Recovery &amp; Screen Time
              </h2>

              <div className="space-y-1.5 text-xs">
                <div className="text-[#6B7280] dark:text-[#94A3B8]">Available Gym Equipment</div>
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      ['barbell', 'Barbell'],
                      ['dumbbell', 'Dumbbell'],
                      ['machine', 'Machine'],
                      ['cable', 'Cable'],
                      ['bodyweight', 'Bodyweight'],
                    ] as Array<[GymEquipmentType, string]>
                  ).map(([eqKey, eqLabel]) => {
                    const current = profile.gymEquipment ?? DEFAULT_GYM_EQUIPMENT;
                    const checked = current.includes(eqKey);
                    return (
                      <label
                        key={eqKey}
                        className={`min-h-[40px] px-3 rounded-xl border inline-flex items-center gap-2 cursor-pointer ${
                          checked
                            ? 'bg-[#EFF6FF] dark:bg-[#172554]/50 border-[#2563EB]/50 text-[#1D4ED8] dark:text-[#93C5FD]'
                            : 'bg-[#F6F7FA] dark:bg-[#0D0F14] border-[#E4E7EF] dark:border-[#262B38] text-[#4B5563] dark:text-[#94A3B8]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? Array.from(new Set([...current, eqKey]))
                              : current.filter((x) => x !== eqKey);
                            if (next.length === 0) return;
                            void updateProfile({ gymEquipment: next });
                          }}
                          className="w-4 h-4 accent-[#2563EB]"
                        />
                        <span className="font-medium">{eqLabel}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="space-y-1">
                  <label className="text-[#6B7280] dark:text-[#94A3B8]">Weight Unit</label>
                  <select
                    aria-label="Weight unit"
                    value={profile.weightUnit ?? 'kg'}
                    onChange={(e) => void updateProfile({ weightUnit: e.target.value as WeightUnit })}
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
                  >
                    <option value="kg">Kilograms (kg)</option>
                    <option value="lb">Pounds (lb)</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[#6B7280] dark:text-[#94A3B8]">Default Rest Timer (sec)</label>
                  <input
                    type="number"
                    aria-label="Default rest timer seconds"
                    min={15}
                    max={300}
                    step={5}
                    value={profile.defaultRestSeconds ?? 90}
                    onChange={(e) =>
                      void updateProfile({
                        defaultRestSeconds: Math.max(15, Math.min(300, Number(e.target.value) || 90)),
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[#6B7280] dark:text-[#94A3B8]">
                    Screen Time Daily Goal ({formatMinutesAsHoursMinutes(profile.screenTimeGoalMinutes ?? 240)})
                  </label>
                  <input
                    type="number"
                    aria-label="Screen Time daily goal minutes"
                    min={30}
                    max={720}
                    step={15}
                    value={profile.screenTimeGoalMinutes ?? 240}
                    onChange={(e) =>
                      void updateProfile({
                        screenTimeGoalMinutes: Math.max(30, Math.min(720, Number(e.target.value) || 240)),
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 font-mono"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <label className="flex items-start justify-between gap-3 rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3 cursor-pointer">
                  <div className="space-y-0.5 text-xs">
                    <div className="font-medium text-[#111827] dark:text-[#F1F5F9]">
                      Recovery-Aware Workout Suggestions
                    </div>
                    <div className="text-[#6B7280] dark:text-[#94A3B8]">
                      When ON, suggests lighter volume or swaps if last night&rsquo;s sleep is under 6h or the same muscle group was trained within 48h.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={profile.recoverySuggestionsEnabled !== false}
                    onChange={(e) => void updateProfile({ recoverySuggestionsEnabled: e.target.checked })}
                    className="mt-1 w-4 h-4 accent-[#2563EB]"
                  />
                </label>

                <label className="flex items-start justify-between gap-3 rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3 cursor-pointer">
                  <div className="space-y-0.5 text-xs">
                    <div className="font-medium text-[#111827] dark:text-[#F1F5F9]">
                      Keep Screen Awake During Workouts (Wake Lock)
                    </div>
                    <div className="text-[#6B7280] dark:text-[#94A3B8]">
                      Uses the browser Screen Wake Lock API during active workouts and rest timers where supported, with graceful fallback.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={profile.wakeLockEnabled !== false}
                    onChange={(e) => void updateProfile({ wakeLockEnabled: e.target.checked })}
                    className="mt-1 w-4 h-4 accent-[#2563EB]"
                  />
                </label>
              </div>
            </section>

            {/* Quiet Hours & Notification Preferences (L9 + 8 PM Habit Nudge) */}
            <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3">
              <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                In-App Reminders &amp; Quiet Hours
              </h2>
              <label className="flex items-start justify-between gap-3 rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3 cursor-pointer">
                <div className="space-y-0.5 text-xs">
                  <div className="font-medium text-[#111827] dark:text-[#F1F5F9]">
                    8:00 PM Homework &amp; Gym In-App Banner
                  </div>
                  <div className="text-[#6B7280] dark:text-[#94A3B8]">
                    Show an in-app banner at 8:00 PM while Cadence is open if Homework or Gym is still unchecked today. In-app only — does not send closed-app push notifications.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(profile.notifications.habitsEveningNudge)}
                  onChange={(e) =>
                    void updateProfile({
                      notifications: {
                        ...profile.notifications,
                        habitsEveningNudge: e.target.checked,
                        habitsNudgeTimeLocal:
                          profile.notifications.habitsNudgeTimeLocal || DEFAULT_HABIT_NUDGE_TIME_LOCAL,
                      },
                    })
                  }
                  className="mt-1 w-4 h-4 accent-[#2563EB]"
                />
              </label>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="space-y-1">
                  <label className="text-[#6B7280]">Quiet Hours Start</label>
                  <input
                    type="time"
                    value={profile.notifications.quietHoursStart}
                    onChange={(e) =>
                      void updateProfile({
                        notifications: { ...profile.notifications, quietHoursStart: e.target.value },
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[#6B7280]">Quiet Hours End</label>
                  <input
                    type="time"
                    value={profile.notifications.quietHoursEnd}
                    onChange={(e) =>
                      void updateProfile({
                        notifications: { ...profile.notifications, quietHoursEnd: e.target.value },
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
                  />
                </div>
              </div>
              <p className="text-[11px] text-[#6B7280] dark:text-[#64748B]">
                Note: Quiet hours silence in-app Cadence banners only — they cannot suppress alerts already written to your Google Calendar. Use iOS Focus / Do Not Disturb to mute native calendar popups overnight.
              </p>
            </section>

            {/* Feature Flags & Calendar Write Safety Controls */}
            <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                  Calendar Sync &amp; Efficiency Flags
                </h2>
                {aiUsageStatus && (
                  <span className="text-[11px] font-mono tabular-nums text-[#6B7280] dark:text-[#94A3B8]">
                    AI today: {aiUsageStatus.usedToday}/{aiUsageStatus.dailyCap}
                  </span>
                )}
              </div>

              <label className="flex items-start justify-between gap-3 rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3 cursor-pointer">
                <div className="space-y-0.5 text-xs">
                  <div className="font-medium text-[#111827] dark:text-[#F1F5F9]">
                    Allow Google Calendar Writes (Dedicated &ldquo;Cadence&rdquo; Calendar)
                  </div>
                  <div className="text-[#6B7280] dark:text-[#94A3B8]">
                    Default OFF for safety. Dry-run ready: {syncPreview.preview.totalItems} semester items ({syncPreview.preview.academicEventsCount} academic, {syncPreview.preview.tasksCount} tasks, {syncPreview.preview.gymSeriesCount} gym).
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={featureFlags.googleCalendarWritesEnabled}
                  onChange={(e) => {
                    const next = setFeatureFlag('googleCalendarWritesEnabled', e.target.checked);
                    setFeatureFlags(next);
                    showToast(
                      e.target.checked
                        ? 'Google Calendar writes ENABLED for your dedicated Cadence calendar.'
                        : 'Google Calendar writes turned OFF.'
                    );
                  }}
                  className="mt-1 w-4 h-4 accent-[#2563EB]"
                />
              </label>

              <label className="flex items-start justify-between gap-3 rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3 cursor-pointer">
                <div className="space-y-0.5 text-xs">
                  <div className="font-medium text-[#111827] dark:text-[#F1F5F9]">
                    Trust routine reminder writes
                  </div>
                  <div className="text-[#6B7280] dark:text-[#94A3B8]">
                    Default OFF. When ON (and Google writes are enabled), skips the confirmation modal for routine homework &amp; meal alerts. Destructive actions always confirm.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={featureFlags.trustRoutineReminderWrites}
                  onChange={(e) => {
                    const next = setFeatureFlag('trustRoutineReminderWrites', e.target.checked);
                    setFeatureFlags(next);
                    showToast(
                      e.target.checked
                        ? 'Routine reminder writes trusted (no confirmation modal for homework/mess alerts).'
                        : 'Confirmation modal restored for all calendar writes.'
                    );
                  }}
                  className="mt-1 w-4 h-4 accent-[#2563EB]"
                />
              </label>

              {/* S3b: Optional read-aloud toggle (OFF by default) */}
              <label className="flex items-start justify-between gap-3 rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3 cursor-pointer">
                <div className="space-y-0.5 text-xs">
                  <div className="font-medium text-[#111827] dark:text-[#F1F5F9]">
                    Read Voice Answers Aloud (Speech Synthesis)
                  </div>
                  <div className="text-[#6B7280] dark:text-[#94A3B8]">
                    Default OFF. When ON, Cadence speaks read-only query answer cards using your browser&apos;s built-in speech synthesis.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(profile.voiceReadAloud)}
                  onChange={(e) => {
                    void updateProfile({ voiceReadAloud: e.target.checked });
                    showToast(e.target.checked ? 'Voice answer read-aloud enabled.' : 'Voice answer read-aloud muted.');
                  }}
                  className="mt-1 w-4 h-4 accent-[#2563EB]"
                />
              </label>

              {/* P1: Quota / Firestore Health Status Line */}
              <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3 space-y-1 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">
                    Quota / Firestore Health
                  </span>
                  {!user ? (
                    <span className="font-mono text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                      Sign in to check
                    </span>
                  ) : !aiUsageStatus ? (
                    <span className="font-mono text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                      Checking…
                    </span>
                  ) : aiUsageStatus.quotaHealth?.shortcutFirestoreReady ? (
                    <span className="font-mono text-[11px] font-semibold text-[#15803D] dark:text-[#4ADE80]">
                      Healthy · {aiUsageStatus.usedToday}/{aiUsageStatus.dailyCap} today
                    </span>
                  ) : (
                    <span className="font-mono text-[11px] font-semibold text-[#B45309] dark:text-[#FBBF24]">
                      Action Needed · {aiUsageStatus.quotaHealth?.probeStatus ?? 'offline'}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-[#6B7280] dark:text-[#94A3B8] leading-relaxed">
                  {!user
                    ? 'Sign in with Google to inspect your persistent Firestore daily AI cap and Shortcut webhook credentials.'
                    : aiUsageStatus?.quotaHealth?.detail ??
                      'In-app AI calls authenticate to Firestore with your Firebase ID token; Shortcut-only webhooks require FIREBASE_SERVICE_ACCOUNT_JSON + ALLOWED_USER_UID (or Cloud Run SA roles/datastore.user).'}
                </p>
              </div>
            </section>
          </div>

          {/* Right Column: Account, PWA, JSON Backup, Privacy & Delete All (S5, S7) */}
          <div className="lg:col-span-5 space-y-4">
            <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3">
              <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                Google Account &amp; App Install
              </h2>
              {user ? (
                <div className="space-y-2.5 text-xs">
                  <div className="text-[#111827] dark:text-[#F1F5F9] font-medium">
                    Signed in as {user.email}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void signInWithGoogle()}
                      className="min-h-[40px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] font-medium"
                    >
                      Refresh Google Token
                    </button>
                    <button
                      type="button"
                      onClick={() => void signOutUser()}
                      className="min-h-[40px] px-3.5 rounded-xl text-[#B91C1C] font-medium"
                    >
                      Sign Out
                    </button>
                  </div>
                </div>
              ) : (
                <GoogleSignInButton
                  onClick={() => void signInWithGoogle()}
                  disabled={isSigningIn}
                />
              )}
              <div className="pt-2 border-t border-[#E4E7EF] dark:border-[#262B38] flex flex-wrap items-center gap-2.5">
                <PWAInstallButton />
                <button
                  type="button"
                  onClick={onOpenSetupWizard}
                  className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium"
                >
                  Setup Wizard
                </button>
                <button
                  type="button"
                  onClick={() => setShowAcademicCalendarImport(true)}
                  className="min-h-[44px] px-3.5 rounded-xl border border-[#2563EB]/40 text-xs font-semibold text-[#2563EB] dark:text-[#60A5FA] hover:bg-[#EFF6FF] dark:hover:bg-[#172554]/40 inline-flex items-center gap-1.5"
                >
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Import Academic Calendar</span>
                </button>
              </div>
            </section>

            <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3">
              <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                Backup &amp; Privacy (Schema v{SCHEMA_VERSION})
              </h2>
              <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                Voice recordings, photos, and single emails sent for AI extraction are processed via Gemini API on the server and never stored as raw blobs or email bodies.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleExportJson}
                  className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export JSON</span>
                </button>
                <label className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Import JSON</span>
                  <input
                    type="file"
                    accept="application/json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleImportJson(f);
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => void clearSampleData()}
                  className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#4B5563] dark:text-[#94A3B8]"
                >
                  Clear Sample Data
                </button>
              </div>
            </section>

            {/* Danger Zone: Delete All My Data (S7, B3) */}
            <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#B91C1C]/30 p-5 space-y-3">
              <h2 className="text-sm font-semibold text-[#B91C1C] dark:text-[#F87171] flex items-center gap-2">
                <ShieldAlert className="w-4 h-4" />
                <span>Delete All My Data</span>
              </h2>
              <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                Permanently deletes local data, Firestore documents, server capture token hashes, revokes Google OAuth access, and optionally deletes your entire secondary &ldquo;Cadence&rdquo; Google Calendar.
              </p>

              {!showDeleteConfirm ? (
                <button
                  type="button"
                  onClick={() => setShowDeleteConfirm(true)}
                  className="min-h-[44px] px-4 rounded-xl border border-[#B91C1C]/40 text-xs font-semibold text-[#B91C1C] dark:text-[#F87171] hover:bg-[#FEE2E2] dark:hover:bg-[#450A0A]"
                >
                  Delete All My Data…
                </button>
              ) : (
                <div className="space-y-3 pt-1">
                  <label className="flex items-center gap-2 text-xs text-[#111827] dark:text-[#F1F5F9]">
                    <input
                      type="checkbox"
                      checked={deleteCalendarToo}
                      onChange={(e) => setDeleteCalendarToo(e.target.checked)}
                      className="w-4 h-4 accent-[#B91C1C]"
                    />
                    <span>Also delete my dedicated &ldquo;Cadence&rdquo; Google Calendar</span>
                  </label>
                  <div className="space-y-1">
                    <label className="text-xs text-[#B91C1C] dark:text-[#F87171] flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>Type DELETE to confirm:</span>
                    </label>
                    <input
                      value={deleteTypedWord}
                      onChange={(e) => setDeleteTypedWord(e.target.value)}
                      placeholder="DELETE"
                      className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#B91C1C]/40 px-3 font-mono"
                    />
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={deletingAll || deleteTypedWord !== 'DELETE'}
                      onClick={async () => {
                        setDeletingAll(true);
                        await deleteAllUserData(deleteCalendarToo);
                        setDeletingAll(false);
                        setShowDeleteConfirm(false);
                        setDeleteTypedWord('');
                      }}
                      className="min-h-[44px] px-4 rounded-xl bg-[#B91C1C] text-white text-xs font-semibold disabled:opacity-50"
                    >
                      {deletingAll ? 'Deleting…' : 'Confirm Permanent Delete'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowDeleteConfirm(false);
                        setDeleteTypedWord('');
                      }}
                      className="min-h-[44px] px-3 rounded-xl text-xs text-[#6B7280]"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      <Suspense fallback={null}>
        {showAcademicCalendarImport && (
          <AcademicCalendarImportModal
            open={showAcademicCalendarImport}
            onClose={() => setShowAcademicCalendarImport(false)}
          />
        )}
      </Suspense>
    </div>
  );
};
