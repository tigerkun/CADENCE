import React, { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Calendar,
  Check,
  ChevronDown,
  CreditCard,
  Download,
  ExternalLink,
  Flame,
  GraduationCap,
  HeartPulse,
  Inbox,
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
import { courseDisplayName } from '../lib/courseLabels';
import { buildGmailMessageUrl, type EmailReviewEdits } from '../lib/emailDigest';
import {
  getFeatureFlags,
  isGoogleCalendarWritesEnabled,
  setFeatureFlag,
  subscribeFeatureFlags,
  type CadenceFeatureFlags,
} from '../lib/featureFlags';
import { DEFAULT_TEN_POINT_GRADE_SCALE } from '../lib/grades';
import { DEFAULT_HABIT_NUDGE_TIME_LOCAL } from '../lib/habits';
import { getLatestHealthWebhookTimestamp } from '../lib/healthWebhook';
import { prepareFileForAiUpload } from '../lib/imageCompress';
import {
  DEFAULT_BANK_SENDER_WHITELIST,
  buildPaymentsCsv,
  buildRecurringDueIcs,
  computeBudgetStatus,
  formatInrRs,
} from '../lib/payments';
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
import { useListWindow } from '../lib/useListWindow';
import {
  DEFAULT_GYM_EQUIPMENT,
  SCHEMA_VERSION,
  type AttendanceMode,
  type AttendanceScope,
  type CollegeEmailDigestItem,
  type EmailDigestCategory,
  type GymEquipmentType,
  type MessDietaryFilter,
  type PaymentMethod,
  type RecurringDueFrequency,
  type ThemeMode,
  type WeightUnit,
} from '../types/cadence';
import { DailyHabitsPanel } from './DailyHabitsPanel';
import { ClassroomFeedPanel } from './ClassroomFeedPanel';
import { MailSyncPanel } from './MailSyncPanel';
import { SyncUsageCard } from './SyncUsageCard';
import { GoogleSignInButton } from './GoogleSignInButton';
import { PWAInstallButton } from './PWAHelpers';

const AcademicCalendarImportModal = lazy(() =>
  import('./AcademicCalendarImportModal').then((m) => ({ default: m.AcademicCalendarImportModal }))
);
const PersonalRemindersPanel = lazy(() => import('./PersonalRemindersPanel'));
const DeploymentCheckCard = lazy(() => import('./DeploymentCheckCard'));
const DriveBackupPanel = lazy(() => import('./DriveBackupPanel'));
const CustomizationPanel = lazy(() => import('./CustomizationPanel'));
const BillSplittingPanel = lazy(() => import('./BillSplittingPanel'));
const NotificationsSettingsPanel = lazy(() => import('./NotificationsSettingsPanel'));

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
    tokenExpiredNotice,
    isSigningIn,
    profile,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    tasks,
    gymDays,
    messSchedule,
    courses,
    payments,
    paymentReviewQueue,
    recurringDues,
    dailyMetrics,
    emailDigest,
    emailReviewQueue,
    processedEmailIds,
    gmailAccessError,
    gmailSyncStats,
    classroomCourses,
    syncStatus,
    isPullingEmails,
    isScanningBankAlerts,
    signInWithGoogle,
    signInWithGoogleRedirect,
    googleRedirectFallback,
    isStandalonePwa,
    googleAuthError,
    syncStateDoc,
    signOutUser,
    syncGoogleWorkspace,
    syncNow,
    getServerAuthHeaders,
    updateProfile,
    saveMessSchedule,
    savePayment,
    deletePayment,
    addPaymentReviewItem,
    acceptTransaction,
    dismissTransaction,
    scanBankAlertEmails,
    parsePastedBankAlertText,
    saveRecurringDue,
    markRecurringDuePaid,
    deleteRecurringDue,
    saveDailyMetric,
    saveTask,
    saveAcademicEvent,
    markEmailOpened,
    pullGmailDigest,
    extractPastedEmailText,
    acceptEmailItem,
    dismissEmailItem,
    resetProcessedEmails,
    scheduleCadenceAlert,
    clearSampleData,
    exportJsonBackup,
    importJsonBackup,
    deleteAllUserData,
    showToast,
  } = useCadence();

  const [subtab, setSubtab] = useState<'habits' | 'reminders' | 'payments' | 'health' | 'email' | 'mail' | 'classroom' | 'settings'>(() => {
    if (
      initialSubtab === 'habits' ||
      initialSubtab === 'reminders' ||
      initialSubtab === 'payments' ||
      initialSubtab === 'health' ||
      initialSubtab === 'email' ||
      initialSubtab === 'mail' ||
      initialSubtab === 'classroom' ||
      initialSubtab === 'settings'
    ) {
      return initialSubtab;
    }
    return 'habits';
  });

  useEffect(() => {
    if (
      initialSubtab === 'habits' ||
      initialSubtab === 'reminders' ||
      initialSubtab === 'payments' ||
      initialSubtab === 'health' ||
      initialSubtab === 'email' ||
      initialSubtab === 'mail' ||
      initialSubtab === 'classroom' ||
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

  // ---------------- PAYMENTS STATE (S5b) ----------------
  const [showAcademicCalendarImport, setShowAcademicCalendarImport] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payMerchant, setPayMerchant] = useState('');
  const [payCategory, setPayCategory] = useState('Food & Canteen');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('UPI');
  const [dueTitle, setDueTitle] = useState('');
  const [dueAmount, setDueAmount] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [dueFrequency, setDueFrequency] = useState<RecurringDueFrequency>('monthly');
  const [pasteBankText, setPasteBankText] = useState('');
  const [pasteBankBusy, setPasteBankBusy] = useState(false);
  const [editingPaymentId, setEditingPaymentId] = useState<string | null>(null);
  const [payEditDraft, setPayEditDraft] = useState<{
    amount: string;
    merchant: string;
    category: string;
    paymentMethod: PaymentMethod;
  }>({ amount: '', merchant: '', category: 'Food & Canteen', paymentMethod: 'UPI' });
  const [newBankSender, setNewBankSender] = useState('');
  const [newCatBudgetName, setNewCatBudgetName] = useState('Food & Canteen');
  const [newCatBudgetAmt, setNewCatBudgetAmt] = useState('');
  const [newSettingsFavDish, setNewSettingsFavDish] = useState('');
  const [showPromoSocialToggles, setShowPromoSocialToggles] = useState(false);

  // Budget cycle calculation (S5b: exact cycle range, over-budget state, category budgets & top categories)
  const budgetStatus = useMemo(
    () =>
      computeBudgetStatus({
        payments,
        monthlyBudget: profile.monthlyBudget,
        budgetCycleDay: profile.budgetCycleDay,
        categoryBudgets: profile.categoryBudgets,
        todayLocal,
        timeZone: profile.timeZone,
      }),
    [payments, profile.budgetCycleDay, profile.categoryBudgets, profile.monthlyBudget, profile.timeZone, todayLocal]
  );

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
    const csv = buildPaymentsCsv(payments, profile.timeZone);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cadence-expenses-${todayLocal}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadDueIcs = (due: (typeof recurringDues)[number]) => {
    const ics = buildRecurringDueIcs(due, profile.timeZone);
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cadence-due-${due.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}.ics`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Downloaded .ics reminder for "${due.title}".`);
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

  // ---------------- EMAIL DIGEST STATE (S5a) ----------------
  const [newWhitelistEntry, setNewWhitelistEntry] = useState('');
  const [extractingEmailId, setExtractingEmailId] = useState<string | null>(null);
  const [pasteEmailFrom, setPasteEmailFrom] = useState('');
  const [pasteEmailSubject, setPasteEmailSubject] = useState('');
  const [pasteEmailBody, setPasteEmailBody] = useState('');
  const [pasteEmailBusy, setPasteEmailBusy] = useState(false);
  const [pasteEmailError, setPasteEmailError] = useState<string | null>(null);
  const [editingEmailId, setEditingEmailId] = useState<string | null>(null);
  const [emailEditDraft, setEmailEditDraft] = useState<EmailReviewEdits>({});
  const pendingEmailReviewItems = useMemo(
    () => emailReviewQueue.filter((e) => e.status === 'pending'),
    [emailReviewQueue]
  );
  const emailReviewWindow = useListWindow(pendingEmailReviewItems);
  const paymentReviewWindow = useListWindow(paymentReviewQueue);
  const emailDigestWindow = useListWindow(emailDigest);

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
    <div className="cadence-stagger space-y-5">
      {/* Header & Subtab Nav */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-eyebrow">LIFE</div>
          <h1 className="text-display sm:text-display-lg">
            Life, Health &amp; Settings
          </h1>
          <p className="text-xs text-[var(--cadence-ink-soft)]">
            Daily habit streaks, everyday INR spend, Apple Health bridge, college Gmail &amp; backup controls
          </p>
        </div>

        <div className="flex flex-wrap gap-1 -mb-px border-b border-[var(--cadence-border)] pb-1">
          {(
            [
              ['habits', 'Habits', Flame, true],
              ['reminders', 'Reminders', Bell, featureFlags.personalRemindersEnabled],
              ['payments', paymentReviewQueue.length > 0 ? `Payments (${paymentReviewQueue.length})` : 'Payments', CreditCard, true],
              ['health', 'Health & Shortcuts', HeartPulse, true],
              ['email', `Email (${emailReviewQueue.length || emailDigest.length})`, Mail, true],
              ['mail', 'Synced Mail', Inbox, true],
              ['classroom', 'Classroom', GraduationCap, true],
              ['settings', 'Settings', Settings, true],
            ] as const
          )
            .filter(([, , , enabled]) => enabled)
            .map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                data-testid={`life-subtab-${key}`}
                onClick={() => setSubtab(key)}
                className={`min-h-[44px] px-3 text-xs font-medium border-b-2 pb-1 inline-flex items-center gap-1.5 transition-colors ${
                  subtab === key
                    ? 'border-b-[var(--cadence-accent)] text-[var(--cadence-ink)]'
                    : 'border-b-transparent text-[var(--cadence-ink-soft)]'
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

      {/* ================= SUBTAB 0b: PERSONAL RECURRING REMINDERS (X5) ================= */}
      {subtab === 'reminders' && featureFlags.personalRemindersEnabled && (
        <Suspense
          fallback={
            <div className="rounded-2xl cadence-panel overflow-hidden p-8 text-center text-xs text-[var(--cadence-ink-soft)]">
              Loading Reminders…
            </div>
          }
        >
          <PersonalRemindersPanel />
        </Suspense>
      )}

      {/* ================= SUBTAB 1: PAYMENTS (S5b: Bank-Alert Queue, Cycle Budget, Recurring Dues .ics) ================= */}
      {subtab === 'payments' && (
        <div data-testid="payments-view" className="space-y-5">
          {/* Monthly Cycle Budget Card */}
          <section
            data-testid="budget-progress-card"
            className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <div className="text-xs text-[var(--cadence-ink-soft)]">
                  Budget Cycle ({budgetStatus.cycleStartLocal} → {budgetStatus.cycleEndLocal} · resets day {profile.budgetCycleDay})
                </div>
                <div className="font-mono text-2xl font-bold tabular-nums text-[var(--cadence-ink)]">
                  {formatInr(budgetStatus.spent)}{' '}
                  <span className="text-sm font-normal text-[var(--cadence-ink-soft)]">
                    / {formatInr(budgetStatus.budget)} ({budgetStatus.percentUsed}%)
                  </span>
                </div>
                <div className="text-xs font-mono text-[var(--cadence-ink-soft)]">
                  {budgetStatus.isOverBudget
                    ? `Over budget by ${formatInrRs(budgetStatus.overBy)}`
                    : `${formatInrRs(budgetStatus.remaining)} remaining · ${budgetStatus.transactionCount} txn${budgetStatus.transactionCount === 1 ? '' : 's'}`}
                </div>
              </div>
              <button
                type="button"
                onClick={handleExportCsv}
                className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] text-xs font-medium inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
              </button>
            </div>
            <div className="h-2.5 rounded-full bg-[var(--cadence-bg-soft)] dark:bg-[var(--cadence-bg-soft)] overflow-hidden">
              <div
                data-testid="budget-progress-bar"
                className={`cadence-bar-fill h-full transition-all ${
                  budgetStatus.isOverBudget ? 'bg-[#B91C1C]' : 'cadence-accent-bg'
                }`}
                style={{ width: `${Math.min(100, budgetStatus.percentUsed)}%` }}
              />
            </div>

            {budgetStatus.isOverBudget && (
              <div
                data-testid="over-budget-banner"
                className="rounded-xl bg-[#FEE2E2] dark:bg-[#450A0A] border border-[#B91C1C]/40 px-3.5 py-2 text-xs font-semibold text-[#B91C1C] dark:text-[#F87171]"
              >
                Over monthly budget by {formatInr(budgetStatus.overBy)} ({budgetStatus.percentUsed}% used)
              </div>
            )}

            {/* Top Categories & Optional Per-Category Budgets */}
            {budgetStatus.categoryBreakdown.length > 0 && (
              <div className="pt-2 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)] space-y-2 text-xs">
                <div className="font-medium text-[var(--cadence-ink-soft)]">
                  Top Categories This Cycle
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {budgetStatus.categoryBreakdown.slice(0, 4).map((cat) => (
                    <div key={cat.category} className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-[var(--cadence-ink)]">
                          {cat.category}
                        </span>
                        <span
                          className={`font-mono tabular-nums shrink-0 ${
                            cat.isOverBudget
                              ? 'font-bold text-[#B91C1C] dark:text-[#F87171]'
                              : 'text-[var(--cadence-ink-soft)]'
                          }`}
                        >
                          {formatInr(cat.spent)}
                          {cat.budget ? ` / ${formatInr(cat.budget)}` : ''}
                        </span>
                      </div>
                      {cat.budget !== null && (
                        <div className="h-1.5 rounded-full bg-[var(--cadence-bg-soft)] dark:bg-[var(--cadence-bg-soft)] overflow-hidden">
                          <div
                            className={`cadence-bar-fill h-full ${cat.isOverBudget ? 'bg-[#B91C1C]' : 'bg-[#15803D]'}`}
                            style={{ width: `${Math.min(100, cat.percentUsed ?? 0)}%` }}
                          />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 1-Tap Everyday Campus Presets */}
            <div className="pt-2 flex flex-wrap items-center gap-2">
              <span className="text-xs text-[var(--cadence-ink-soft)]">Quick log:</span>
              {CAMPUS_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => void handleQuickPreset(p)}
                  className="min-h-[44px] px-3 rounded-xl border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)]"
                >
                  + {p.label} ({formatInr(p.amount)})
                </button>
              ))}
            </div>
          </section>

          {/* Bank / UPI Alert Review Queue (S5b — Local Regex First, AI Fallback Only, Never Auto-Posted) */}
          <section
            data-testid="bank-alert-review-queue"
            className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                  Bank &amp; UPI Alert Review Queue ({paymentReviewQueue.length})
                </h2>
                <p className="text-xs text-[var(--cadence-ink-soft)]">
                  Parses Indian bank/UPI alerts locally with regex first (AI fallback only if unmatched). Nothing posts until you Accept.
                </p>
              </div>
              {hasGoogleToken && (
                <button
                  type="button"
                  disabled={isScanningBankAlerts}
                  onClick={() => void scanBankAlertEmails({ forceRefresh: true })}
                  className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isScanningBankAlerts ? 'animate-spin' : ''}`} />
                  <span>{isScanningBankAlerts ? 'Scanning…' : 'Scan Bank Alerts'}</span>
                </button>
              )}
            </div>

            {paymentReviewQueue.length > 0 && (
              <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] rounded-xl border border-[#F59E0B]/40 bg-[#FEF3C7]/40 dark:bg-[#451A03]/30 px-4">
                {paymentReviewWindow.visible.map((item) => {
                  const isEditing = editingPaymentId === item.id;
                  return (
                    <div
                      key={item.id}
                      data-testid={`payment-review-card-${item.id}`}
                      className="py-3 space-y-2 text-xs"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5 font-semibold text-[var(--cadence-ink)]">
                            <span className="font-mono">{formatInr(item.amount)}</span>
                            <span>·</span>
                            <span>{item.merchant}</span>
                            <span className="font-mono text-[11px] font-normal text-[var(--cadence-ink-soft)]">
                              ({item.paymentMethod} · {item.category} · {item.direction === 'credit' ? 'Credit' : 'Debit'})
                            </span>
                            {item.parsedBy && (
                              <span className="font-mono text-[10px] uppercase text-[var(--cadence-accent-text)]">
                                {item.parsedBy === 'regex' ? 'Regex' : 'AI'}
                              </span>
                            )}
                          </div>
                          <div className="text-[var(--cadence-ink-soft)]">{item.snippet}</div>
                          {item.possibleDuplicateOfId && (
                            <div className="font-semibold text-[#B91C1C] dark:text-[#F87171]">
                              Possible duplicate of an existing payment on the same day.
                            </div>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-1.5 shrink-0">
                          <button
                            type="button"
                            data-testid={`accept-payment-${item.id}`}
                            onClick={() => void acceptTransaction(item.id)}
                            className="min-h-[44px] px-3 rounded-lg bg-[#15803D] text-white font-medium"
                          >
                            Accept
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditing) {
                                setEditingPaymentId(null);
                              } else {
                                setEditingPaymentId(item.id);
                                setPayEditDraft({
                                  amount: String(item.amount),
                                  merchant: item.merchant,
                                  category: item.category,
                                  paymentMethod: item.paymentMethod,
                                });
                              }
                            }}
                            className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] font-medium"
                          >
                            {isEditing ? 'Cancel' : 'Edit'}
                          </button>
                          <button
                            type="button"
                            data-testid={`dismiss-payment-${item.id}`}
                            onClick={() => void dismissTransaction(item.id)}
                            className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-ink-soft)] hover:text-[#B91C1C]"
                          >
                            Dismiss
                          </button>
                        </div>
                      </div>

                      {isEditing && (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)]">
                          <input
                            type="number"
                            step="any"
                            value={payEditDraft.amount}
                            onChange={(e) => setPayEditDraft((p) => ({ ...p, amount: e.target.value }))}
                            placeholder="Amount"
                            className="min-h-[44px] rounded-lg cadence-panel overflow-hidden px-2.5 font-mono"
                          />
                          <input
                            value={payEditDraft.merchant}
                            onChange={(e) => setPayEditDraft((p) => ({ ...p, merchant: e.target.value }))}
                            placeholder="Merchant"
                            className="min-h-[44px] rounded-lg cadence-panel overflow-hidden px-2.5"
                          />
                          <input
                            value={payEditDraft.category}
                            onChange={(e) => setPayEditDraft((p) => ({ ...p, category: e.target.value }))}
                            placeholder="Category"
                            className="min-h-[44px] rounded-lg cadence-panel overflow-hidden px-2.5"
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              const amt = Number(payEditDraft.amount);
                              await acceptTransaction(item.id, {
                                amount: amt > 0 ? amt : undefined,
                                merchant: payEditDraft.merchant.trim() || undefined,
                                category: payEditDraft.category.trim() || undefined,
                                paymentMethod: payEditDraft.paymentMethod,
                              });
                              setEditingPaymentId(null);
                            }}
                            className="min-h-[44px] px-3 rounded-lg cadence-accent-bg text-white font-medium"
                          >
                            Save &amp; Accept
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {paymentReviewQueue.length > 0 && (
              paymentReviewWindow.hasMore ? (
                <button
                  type="button"
                  onClick={paymentReviewWindow.showMore}
                  className="min-h-[44px] px-4 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs font-medium hover:bg-[var(--cadence-bg-soft)] w-full"
                >
                  Show more ({paymentReviewQueue.length - paymentReviewWindow.shown} remaining)
                </button>
              ) : paymentReviewWindow.shown > 6 ? (
                <button
                  type="button"
                  onClick={paymentReviewWindow.showLess}
                  className="min-h-[44px] px-4 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs font-medium hover:bg-[var(--cadence-bg-soft)] w-full"
                >
                  Show less
                </button>
              ) : null
            )}

            {/* Paste Bank / UPI SMS or Email Fallback */}
            <form
              data-testid="paste-bank-alert-box"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!pasteBankText.trim()) return;
                setPasteBankBusy(true);
                const res = await parsePastedBankAlertText(pasteBankText);
                setPasteBankBusy(false);
                if (res.ok) setPasteBankText('');
                else if (res.error) showToast(res.error);
              }}
              className="flex flex-col sm:flex-row gap-2"
            >
              <input
                value={pasteBankText}
                onChange={(e) => setPasteBankText(e.target.value)}
                placeholder="Paste HDFC / SBI / ICICI / UPI alert SMS or email text…"
                className="flex-1 min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 text-xs"
              />
              <button
                type="submit"
                disabled={pasteBankBusy}
                className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-white text-xs font-medium shrink-0"
              >
                {pasteBankBusy ? 'Parsing…' : 'Parse Alert'}
              </button>
            </form>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Add Expense + Recent Ledger */}
            <div className="lg:col-span-7 space-y-4">
              <form
                onSubmit={(e) => void handleAddPayment(e)}
                className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3"
              >
                <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">Log Expense</h2>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <input
                    type="number"
                    required
                    min={1}
                    step="any"
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    placeholder="₹ Amount"
                    className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 font-mono"
                  />
                  <input
                    required
                    value={payMerchant}
                    onChange={(e) => setPayMerchant(e.target.value)}
                    placeholder="Merchant / Note"
                    className="col-span-1 sm:col-span-2 min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                  />
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                    className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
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
                    className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 text-xs"
                  >
                    {['Food & Canteen', 'Mess', 'Stationery', 'Transport', 'Laundry', 'Gym & Supplements', 'Subscriptions', 'Other'].map(
                      (cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      )
                    )}
                  </select>
                  <button
                    type="submit"
                    className="min-h-[44px] px-5 rounded-xl cadence-accent-bg text-white text-xs font-medium hover:cadence-accent-bg"
                  >
                    Add Expense
                  </button>
                </div>
              </form>

              <section className="rounded-2xl cadence-panel overflow-hidden divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                {payments.length === 0 ? (
                  <div className="p-6 text-center text-xs text-[var(--cadence-ink-soft)]">No expenses logged yet.</div>
                ) : (
                  payments.slice(0, 20).map((p) => (
                    <div key={p.id} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[var(--cadence-ink)] truncate">
                          {p.merchant}
                        </div>
                        <div className="text-xs text-[var(--cadence-ink-soft)]">
                          {p.category} · {p.paymentMethod} ·{' '}
                          {formatUtcForDisplay(p.timestampUtc, profile.timeZone, { includeTime: false })}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-mono text-sm font-semibold tabular-nums text-[var(--cadence-ink)]">
                          {formatInr(p.amount)}
                        </span>
                        <button
                          type="button"
                          onClick={() => void deletePayment(p.id)}
                          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-[var(--cadence-ink-soft)] hover:text-[#B91C1C]"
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

            {/* Recurring Dues (S5b: Mark Paid advances next due, .ics fallback when Calendar Writes OFF) */}
            <div className="lg:col-span-5 space-y-4">
              <section
                data-testid="recurring-dues-section"
                className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3"
              >
                <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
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
                      frequency: dueFrequency,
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
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                  />
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="number"
                      min={0}
                      value={dueAmount}
                      onChange={(e) => setDueAmount(e.target.value)}
                      placeholder="₹ Amount"
                      className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 font-mono"
                    />
                    <input
                      type="date"
                      required
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                      className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 text-xs"
                    />
                    <select
                      aria-label="Due frequency"
                      value={dueFrequency}
                      onChange={(e) => setDueFrequency(e.target.value as RecurringDueFrequency)}
                      className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 text-xs"
                    >
                      <option value="monthly">Monthly</option>
                      <option value="quarterly">Quarterly</option>
                      <option value="semester">Semester</option>
                      <option value="custom">Custom</option>
                    </select>
                  </div>
                  <button
                    type="submit"
                    className="w-full min-h-[44px] rounded-xl cadence-accent-bg text-white text-xs font-medium"
                  >
                    Add Due
                  </button>
                </form>

                <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38] pt-2">
                  {recurringDues.map((d) => (
                    <div key={d.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium truncate text-[var(--cadence-ink)]">
                          {d.title} · {formatInr(d.amount)}
                        </div>
                        <div className="text-[var(--cadence-ink-soft)] font-mono">
                          Next due {d.dueDateLocal} · {d.frequency ?? 'monthly'}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void markRecurringDuePaid(d.id)}
                          className="min-h-[44px] px-2.5 rounded-lg bg-[#15803D] text-white font-medium"
                        >
                          Mark Paid
                        </button>
                        {isGoogleCalendarWritesEnabled() && hasGoogleToken ? (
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
                            className="min-h-[44px] px-2 rounded-lg border-[var(--cadence-border)] inline-flex items-center gap-1"
                            title="Add Cadence Calendar alert"
                          >
                            <Bell className="w-3.5 h-3.5 text-[#15803D]" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleDownloadDueIcs(d)}
                            className="min-h-[44px] px-2 rounded-lg border-[var(--cadence-border)] inline-flex items-center gap-1 text-[var(--cadence-accent-text)]"
                            title="Download .ics calendar reminder"
                          >
                            <Calendar className="w-3.5 h-3.5" />
                            <span>.ics</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void deleteRecurringDue(d.id)}
                          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-[var(--cadence-ink-soft)] hover:text-[#B91C1C]"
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

          {featureFlags.billSplittingEnabled && (
            <Suspense
              fallback={
                <section className="rounded-2xl cadence-panel overflow-hidden p-5 text-xs text-[var(--cadence-ink-soft)]">
                  Loading bill splitting…
                </section>
              }
            >
              <BillSplittingPanel />
            </Suspense>
          )}
        </div>
      )}

      {/* ================= SUBTAB 2: HEALTH & iOS SHORTCUTS (B1, B2, P6, W7) ================= */}
      {subtab === 'health' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* iOS Shortcuts Apple Health Bridge (N3: Single SHORTCUT_SECRET env var) */}
          <section className="lg:col-span-7 rounded-2xl cadence-panel overflow-hidden p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-eyebrow">HEALTH</div>
                <h2 className="text-display-sm flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-[var(--cadence-accent-text)]" />
                  <span>iOS Shortcuts Apple Health Bridge</span>
                </h2>
                <p className="text-xs text-[var(--cadence-ink-soft)]">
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

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3.5 py-2.5 text-xs">
              <span className="text-[var(--cadence-ink-soft)]">
                Last webhook received:{' '}
                <strong className="font-mono text-[var(--cadence-ink)]">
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
            <div className="rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-4 space-y-2 text-xs text-[var(--cadence-ink-soft)]">
              <div className="font-semibold text-[var(--cadence-ink)]">
                iPhone Shortcuts Personal Automation Setup (No Mac required):
              </div>
              <ol className="list-decimal list-inside space-y-1.5">
                <li>
                  Open <span className="font-medium text-[var(--cadence-ink)]">Shortcuts → Automation → + → Time of Day</span> (e.g., 7:30 AM every morning, or when Wake-Up Alarm stops).
                </li>
                <li>
                  Select <span className="font-medium text-[var(--cadence-ink)]">Run Immediately</span> and turn <span className="font-medium text-[var(--cadence-ink)]">Notify When Run = OFF</span> so it syncs silently in the background.
                </li>
                <li>
                  Add <span className="font-medium text-[var(--cadence-ink)]">Find Health Samples</span> for Sleep: filter <span className="font-medium text-[var(--cadence-ink)]">Value is &ldquo;Asleep&rdquo;</span> only (do NOT include &ldquo;In Bed&rdquo;), sum durations in hours. Add separate samples for Steps, Active Energy, and Resting Heart Rate (plus optional Water / Protein).
                </li>
                <li>
                  Add <span className="font-medium text-[var(--cadence-ink)]">Get Contents of URL</span> → <code className="font-mono text-[var(--cadence-accent-text)]">{originUrl}/api/health</code>, Method <code className="font-mono">POST</code>, Header <code className="font-mono">X-Shortcut-Secret: &lt;your-SHORTCUT_SECRET&gt;</code>, JSON body with any subset of <code className="font-mono">sleepHours</code>, <code className="font-mono">steps</code>, <code className="font-mono">activeCaloriesKcal</code>, <code className="font-mono">restingHeartRateBpm</code>, <code className="font-mono">waterLiters</code>, <code className="font-mono">proteinGrams</code> (idempotent per-field merge).
                </li>
              </ol>
            </div>

            {/* Spike (b): iPhone Voice Quick-Capture Shortcut Recipes */}
            <div className="rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-4 space-y-2.5 text-xs text-[var(--cadence-ink-soft)]">
              <div className="font-semibold text-[var(--cadence-ink)]">
                iPhone Quick-Capture Voice Homework Shortcuts (Action Button / Back Tap):
              </div>
              <div className="space-y-1">
                <div className="font-medium text-[var(--cadence-ink)]">
                  Option A (Recommended — Works from Lock Screen &amp; delivers straight to installed PWA):
                </div>
                <ol className="list-decimal list-inside space-y-1">
                  <li>Add <span className="font-medium text-[var(--cadence-ink)]">Dictate Text</span> (uses Apple&rsquo;s native on-device speech-to-text).</li>
                  <li>
                    Add <span className="font-medium text-[var(--cadence-ink)]">Get Contents of URL</span> → <code className="font-mono text-[var(--cadence-accent-text)]">{originUrl}/api/ai/extract</code>, Method <code className="font-mono">POST</code>, Header <code className="font-mono">X-Shortcut-Secret: &lt;your-SHORTCUT_SECRET&gt;</code>, JSON body <code className="font-mono">{'{"text": "<Dictated Text>"}'}</code>.
                  </li>
                  <li>Tasks land directly in your installed Cadence app&rsquo;s Tasks inbox for 1-tap save—no Safari tab needed.</li>
                </ol>
              </div>
              <div className="space-y-1 pt-1 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)]">
                <div className="font-medium text-[var(--cadence-ink)]">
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
              className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                Manual Daily Health Log ({todayLocal})
              </h2>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="text-xs text-[var(--cadence-ink-soft)]">Sleep (hrs)</label>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={24}
                    value={sleepInput}
                    onChange={(e) => setSleepInput(e.target.value)}
                    placeholder="7.5"
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[var(--cadence-ink-soft)]">Steps</label>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    value={stepsInput}
                    onChange={(e) => setStepsInput(e.target.value)}
                    placeholder="7500"
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[var(--cadence-ink-soft)]">Active kcal</label>
                  <input
                    type="number"
                    min={0}
                    max={10000}
                    value={calInput}
                    onChange={(e) => setCalInput(e.target.value)}
                    placeholder="420"
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[var(--cadence-ink-soft)]">Resting HR (bpm)</label>
                  <input
                    type="number"
                    min={30}
                    max={220}
                    value={rhrInput}
                    onChange={(e) => setRhrInput(e.target.value)}
                    placeholder="60"
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[var(--cadence-ink-soft)]">Water (L)</label>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={20}
                    value={waterInput}
                    onChange={(e) => setWaterInput(e.target.value)}
                    placeholder="2.5"
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-[var(--cadence-ink-soft)]">Protein (g)</label>
                  <input
                    type="number"
                    min={0}
                    max={500}
                    value={proteinInput}
                    onChange={(e) => setProteinInput(e.target.value)}
                    placeholder="110"
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 font-mono"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="w-full min-h-[44px] rounded-xl cadence-accent-bg text-white text-xs font-medium"
              >
                Save Daily Health
              </button>
            </form>

            {/* S4b: Screen Time Screenshot Import (Manual only, editable confirm sheet + 7-day trend) */}
            <section
              data-testid="screen-time-section"
              className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                    Screen Time (Manual Screenshot Import)
                  </h2>
                  <p className="text-xs text-[var(--cadence-ink-soft)] mt-0.5">
                    iOS does not give web apps automatic Screen Time access. Import a screenshot manually to extract daily total &amp; top apps (counts as 1 cached AI call; always requires your confirmation before saving).
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[var(--cadence-ink-soft)]">
                  Gentle daily goal:{' '}
                  <strong className="font-mono text-[var(--cadence-ink)]">
                    {formatMinutesAsHoursMinutes(screenTimeTrend.goalMinutes)}
                  </strong>
                </span>
                {screenTimeTrend.avgMinutes !== null && (
                  <span className="font-mono text-[var(--cadence-ink-soft)]">
                    7d avg: {formatMinutesAsHoursMinutes(screenTimeTrend.avgMinutes)}
                  </span>
                )}
              </div>

              {todayMetric?.screenTimeMinutes !== undefined && (
                <div className="rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--cadence-ink-soft)]">Logged today ({todayLocal})</span>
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
                    <div className="text-[11px] text-[var(--cadence-ink-soft)]">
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
                className="min-h-[44px] px-4 rounded-xl border-[var(--cadence-border)] text-xs font-medium inline-flex items-center gap-2 cursor-pointer hover:bg-[var(--cadence-bg-soft)] dark:hover:bg-[var(--cadence-bg-soft)]"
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
                  className="rounded-xl bg-[var(--cadence-bg-soft)] border border-[var(--cadence-accent)]/40 p-3.5 space-y-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-[var(--cadence-ink)]">
                      Confirm Screen Time Before Saving
                    </div>
                    <span className="font-mono text-[11px] text-[var(--cadence-ink-soft)]">
                      Confidence: {screenDraft.confidence}
                    </span>
                  </div>
                  <p className="text-[var(--cadence-ink-soft)]">{screenDraft.summary}</p>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <label className="text-[11px] text-[var(--cadence-ink-soft)]">Date</label>
                      <input
                        type="date"
                        aria-label="Screen Time date"
                        value={screenDraft.dateLocal}
                        onChange={(e) =>
                          setScreenDraft((prev) => (prev ? { ...prev, dateLocal: e.target.value } : prev))
                        }
                        className="w-full min-h-[44px] rounded-lg cadence-panel overflow-hidden px-2.5 font-mono"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] text-[var(--cadence-ink-soft)]">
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
                        className="w-full min-h-[44px] rounded-lg cadence-panel overflow-hidden px-2.5 font-mono"
                      />
                    </div>
                  </div>

                  {/* Editable Top Apps List */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[var(--cadence-ink)]">Top Apps</span>
                      <button
                        type="button"
                        onClick={() =>
                          setScreenDraft((prev) =>
                            prev && prev.topApps.length < 10
                              ? { ...prev, topApps: [...prev.topApps, { name: '', minutes: 15 }] }
                              : prev
                          )
                        }
                        className="text-[11px] font-medium text-[var(--cadence-accent-text)]"
                      >
                        + Add App
                      </button>
                    </div>
                    {screenDraft.topApps.length === 0 ? (
                      <div className="text-[11px] text-[var(--cadence-ink-soft)]">No individual apps extracted — you can add them manually above.</div>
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
                            className="flex-1 min-h-[44px] rounded-lg cadence-panel overflow-hidden px-2.5"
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
                            className="w-20 min-h-[44px] rounded-lg cadence-panel overflow-hidden px-2 font-mono"
                          />
                          <button
                            type="button"
                            aria-label={`Remove top app ${idx + 1}`}
                            onClick={() =>
                              setScreenDraft((prev) =>
                                prev ? { ...prev, topApps: prev.topApps.filter((_, i) => i !== idx) } : prev
                              )
                            }
                            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-[var(--cadence-ink-soft)] hover:text-[#B91C1C]"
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
                      className="min-h-[44px] px-4 rounded-lg cadence-accent-bg text-white font-medium"
                    >
                      Confirm &amp; Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setScreenDraft(null)}
                      className="min-h-[44px] px-3 rounded-lg text-[var(--cadence-ink-soft)]"
                    >
                      Discard
                    </button>
                  </div>
                </div>
              )}

              {/* 7-Day Weekly Screen Time Trend */}
              <div className="pt-2 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)] space-y-2">
                <div className="flex items-center justify-between text-[11px] text-[var(--cadence-ink-soft)]">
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
                        <span className="w-12 font-mono text-[var(--cadence-ink-soft)] shrink-0">{d.dateLocal.slice(5)}</span>
                        <div className="flex-1 h-2 rounded-full bg-[var(--cadence-bg-soft)] overflow-hidden">
                          {d.minutes !== null && (
                            <div
                              className={`cadence-bar-fill h-full rounded-full ${
                                d.overGoal ? 'bg-[#D97706]' : 'cadence-accent-bg'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          )}
                        </div>
                        <span className="w-14 text-right font-mono tabular-nums text-[var(--cadence-ink)] shrink-0">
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

      {/* ================= SUBTAB 3: COLLEGE EMAIL DIGEST (S5a: Read-Only Gmail + Review Queue + Fallbacks) ================= */}
      {subtab === 'email' && (
        <div data-testid="email-digest-view" className="space-y-5">
          {/* Token-expiry or Workspace-blocked / Scope-denied Banner */}
          {(gmailAccessError || tokenExpiredNotice) && (
            <div
              data-testid="gmail-access-banner"
              className="rounded-2xl bg-[#FEF3C7] dark:bg-[#451A03] border border-[#F59E0B]/40 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs text-[#92400E] dark:text-[#FDE68A]"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#B45309] dark:text-[#FBBF24]" />
                <span>
                  {gmailAccessError?.message ||
                    'Still signed in — only the Google sync token expired. Tap Reconnect Google to resume read-only Gmail sync, or use Paste Email Text below.'}
                </span>
              </div>
              {(gmailAccessError?.reason === 'token_expired' ||
                gmailAccessError?.reason === 'scope_denied' ||
                tokenExpiredNotice) && (
                <button
                  type="button"
                  disabled={isSigningIn}
                  onClick={() => void signInWithGoogle()}
                  className="min-h-[44px] px-4 rounded-xl bg-[#B45309] text-white font-semibold shrink-0"
                >
                  {isSigningIn ? 'Reconnecting…' : 'Reconnect Google'}
                </button>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 space-y-4">
              {/* S5a Email Review Queue (Accept / Edit / Dismiss before creating Tasks or AcademicEvents) */}
              <section
                data-testid="email-review-queue"
                className="rounded-2xl cadence-panel overflow-hidden overflow-hidden"
              >
                <div className="px-5 py-4 border-b border-[var(--cadence-border)] dark:border-[var(--cadence-border)] flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                      Email-Derived Deadlines &amp; Events Queue ({emailReviewQueue.filter((e) => e.status === 'pending').length})
                    </h2>
                    <p className="text-xs text-[var(--cadence-ink-soft)]">
                      Read-only Gmail (`gmail.readonly`) · Newsletters skipped before AI · Bodies discarded immediately · Plain text only
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="refresh-email-digest-btn"
                    disabled={isPullingEmails}
                    onClick={() => void syncNow()}
                    className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] text-xs font-medium inline-flex items-center gap-1.5"
                    title="Bypass 15-min cache and fetch Gmail headers now"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isPullingEmails ? 'animate-spin' : ''}`} />
                    <span>{isPullingEmails ? 'Syncing…' : 'Sync now'}</span>
                  </button>
                </div>
                {(gmailSyncStats || syncStatus.gmail.lastSyncedAtUtc) && (
                  <div
                    data-testid="gmail-sync-coverage-bar"
                    className="px-5 py-2.5 bg-[var(--cadence-bg-soft)] border-b border-[var(--cadence-border)] dark:border-[var(--cadence-border)] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--cadence-ink-soft)]"
                  >
                    {gmailSyncStats ? (
                      <span>
                        Gmail reports about <strong>{gmailSyncStats.resultSizeEstimate}</strong> messages in this window; showing{' '}
                        <strong>{emailDigest.length}</strong>{' '}
                        <span className="text-[var(--cadence-ink-soft)]">
                          (skipped: {gmailSyncStats.skippedNewsletters} newsletters, {gmailSyncStats.skippedNonWhitelisted} not whitelisted)
                        </span>
                      </span>
                    ) : (
                      <span>Showing {emailDigest.length} messages</span>
                    )}
                    {syncStatus.gmail.lastSyncedAtUtc && (
                      <span>
                        Last successful sync:{' '}
                        {formatUtcForDisplay(syncStatus.gmail.lastSyncedAtUtc, profile.timeZone, {
                          hasDueTime: true,
                        })}
                      </span>
                    )}
                  </div>
                )}

                {emailReviewQueue.filter((e) => e.status === 'pending').length === 0 ? (
                  <div className="p-6 text-center text-xs text-[var(--cadence-ink-soft)]">
                    No pending email items to review. Refresh your whitelisted Gmail digest or paste an email below.
                  </div>
                ) : (
                  <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                    {emailReviewWindow.visible.map((item) => {
                      const isEditing = editingEmailId === item.id;
                      const linkedCourse = courses.find((c) => c.id === item.linkedCourseId);
                      return (
                        <div
                          key={item.id}
                          data-testid={`email-review-card-${item.id}`}
                          className="p-4 space-y-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="space-y-0.5 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="text-sm font-semibold text-[var(--cadence-ink)]">
                                  {item.title}
                                </h3>
                                {!item.opened && (
                                  <span
                                    data-testid="email-new-badge"
                                    className="text-[11px] font-semibold text-[var(--cadence-accent-text)]"
                                  >
                                    New
                                  </span>
                                )}
                                <span className="font-mono text-[11px] uppercase text-[var(--cadence-ink-soft)]">
                                  {item.category.replace('_', ' ')}
                                </span>
                                {linkedCourse && (
                                  <span className="font-mono text-[11px] text-[#15803D] dark:text-[#34D399]">
                                    {courseDisplayName(linkedCourse)}
                                  </span>
                                )}
                              </div>
                              <div className="text-[var(--cadence-ink-soft)]">
                                From: {item.from}
                                {item.dateLocal
                                  ? ` · Date: ${item.dateLocal}${item.timeLocal ? ` ${item.timeLocal}` : ''}`
                                  : ''}
                                {item.location ? ` · ${item.location}` : ''}
                              </div>
                            </div>
                            <a
                              href={buildGmailMessageUrl(item.messageId, user?.email)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="min-h-[44px] text-[11px] font-medium text-[var(--cadence-accent-text)] hover:underline inline-flex items-center gap-1 shrink-0"
                            >
                              <span>Open in Gmail</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>

                          <p className="text-[var(--cadence-ink-soft)]">{item.summary}</p>

                          {!isEditing ? (
                            <div className="flex flex-wrap gap-2 pt-1">
                              <button
                                type="button"
                                data-testid={`accept-email-${item.id}`}
                                onClick={() => void acceptEmailItem(item.id)}
                                className="min-h-[44px] px-3.5 rounded-lg bg-[#15803D] text-white font-medium"
                              >
                                Accept
                              </button>
                              <button
                                type="button"
                                data-testid={`edit-email-${item.id}`}
                                onClick={() => {
                                  setEditingEmailId(item.id);
                                  setEmailEditDraft({
                                    title: item.title,
                                    category: item.category,
                                    dateLocal: item.dateLocal ?? '',
                                    timeLocal: item.timeLocal ?? '',
                                    location: item.location ?? '',
                                  });
                                }}
                                className="min-h-[44px] px-3.5 rounded-lg border-[var(--cadence-border)] font-medium"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                data-testid={`dismiss-email-${item.id}`}
                                onClick={() => void dismissEmailItem(item.id)}
                                className="min-h-[44px] px-3.5 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-ink-soft)] hover:text-[#B91C1C]"
                              >
                                Dismiss
                              </button>
                            </div>
                          ) : (
                            <div className="space-y-2 pt-2 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)]">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <input
                                  aria-label="Edit email item title"
                                  value={emailEditDraft.title ?? ''}
                                  onChange={(e) => setEmailEditDraft((p) => ({ ...p, title: e.target.value }))}
                                  className="min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2.5"
                                />
                                <select
                                  aria-label="Edit email item category"
                                  value={emailEditDraft.category ?? item.category}
                                  onChange={(e) =>
                                    setEmailEditDraft((p) => ({
                                      ...p,
                                      category: e.target.value as EmailDigestCategory,
                                    }))
                                  }
                                  className="min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2.5"
                                >
                                  <option value="assignment">Assignment (Task)</option>
                                  <option value="exam">Exam (Calendar)</option>
                                  <option value="schedule_change">Schedule Change</option>
                                  <option value="fee">Fee / Admin (Task)</option>
                                  <option value="event">Event (Calendar)</option>
                                  <option value="general">General</option>
                                </select>
                                <input
                                  type="date"
                                  aria-label="Edit email item date"
                                  value={emailEditDraft.dateLocal ?? ''}
                                  onChange={(e) => setEmailEditDraft((p) => ({ ...p, dateLocal: e.target.value || null }))}
                                  className="min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2.5 font-mono"
                                />
                                <input
                                  aria-label="Edit email item location"
                                  value={emailEditDraft.location ?? ''}
                                  onChange={(e) => setEmailEditDraft((p) => ({ ...p, location: e.target.value || null }))}
                                  placeholder="Room / Location (optional)"
                                  className="min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2.5"
                                />
                              </div>
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  data-testid={`save-accept-email-${item.id}`}
                                  onClick={async () => {
                                    await acceptEmailItem(item.id, emailEditDraft);
                                    setEditingEmailId(null);
                                  }}
                                  className="min-h-[44px] px-4 rounded-lg cadence-accent-bg text-white font-medium"
                                >
                                  Save &amp; Accept
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingEmailId(null)}
                                  className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)]"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {emailReviewWindow.hasMore ? (
                  <button
                    type="button"
                    onClick={emailReviewWindow.showMore}
                    className="min-h-[44px] px-4 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs font-medium hover:bg-[var(--cadence-bg-soft)] w-full"
                  >
                    Show more ({pendingEmailReviewItems.length - emailReviewWindow.shown} remaining)
                  </button>
                ) : emailReviewWindow.shown > 6 ? (
                  <button
                    type="button"
                    onClick={emailReviewWindow.showLess}
                    className="min-h-[44px] px-4 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs font-medium hover:bg-[var(--cadence-bg-soft)] w-full"
                  >
                    Show less
                  </button>
                ) : null}
              </section>

              {/* Fallback (a): Paste Email Text (Runs Same Extractor — Works When College Workspace Blocks Gmail API) */}
              <section
                data-testid="paste-email-box"
                className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3"
              >
                <div>
                  <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                    Fallback: Paste Email Text
                  </h2>
                  <p className="text-xs text-[var(--cadence-ink-soft)]">
                    Works even if your college Google Workspace blocks Gmail API access. Runs the exact same extractor into the review queue above; raw text is never stored.
                  </p>
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setPasteEmailBusy(true);
                    setPasteEmailError(null);
                    const res = await extractPastedEmailText({
                      from: pasteEmailFrom,
                      subject: pasteEmailSubject,
                      bodyText: pasteEmailBody,
                    });
                    setPasteEmailBusy(false);
                    if (res.ok) {
                      setPasteEmailFrom('');
                      setPasteEmailSubject('');
                      setPasteEmailBody('');
                    } else {
                      setPasteEmailError(res.error ?? 'Extraction failed.');
                    }
                  }}
                  className="space-y-2.5 text-xs"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      value={pasteEmailFrom}
                      onChange={(e) => setPasteEmailFrom(e.target.value)}
                      placeholder="From (optional, e.g. prof@college.edu)"
                      className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                    />
                    <input
                      value={pasteEmailSubject}
                      onChange={(e) => setPasteEmailSubject(e.target.value)}
                      placeholder="Subject (optional)"
                      className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                    />
                  </div>
                  <textarea
                    rows={3}
                    value={pasteEmailBody}
                    onChange={(e) => setPasteEmailBody(e.target.value)}
                    placeholder="Paste professor announcement, exam circular, or fee notice here…"
                    className="w-full rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3 text-xs"
                  />
                  {pasteEmailError && <p className="text-[#B91C1C] dark:text-[#F87171]">{pasteEmailError}</p>}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--cadence-ink-soft)]">
                      Fallback (b): Share selected email text via iPhone Share Sheet Shortcut → <code className="font-mono">/api/ai/extract</code>
                    </span>
                    <button
                      type="submit"
                      disabled={pasteEmailBusy || pasteEmailBody.trim().length < 10}
                      className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-white font-medium disabled:opacity-50"
                    >
                      {pasteEmailBusy ? 'Extracting…' : 'Extract to Review Queue'}
                    </button>
                  </div>
                </form>
              </section>

              {/* Recent Whitelisted Gmail Headers (Metadata-Only List) */}
              <section className="rounded-2xl cadence-panel overflow-hidden overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[var(--cadence-border)] dark:border-[var(--cadence-border)] flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                    Recent Whitelisted Headers ({emailDigest.length})
                  </h2>
                  {hasGoogleToken && (
                    <button
                      type="button"
                      onClick={() => void syncGoogleWorkspace()}
                      className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-xs font-medium inline-flex items-center gap-1"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Sync All</span>
                    </button>
                  )}
                </div>

                {emailDigest.length === 0 ? (
                  <div className="p-6 text-center text-xs text-[var(--cadence-ink-soft)]">
                    {gmailAccessError
                      ? gmailAccessError.message
                      : hasGoogleToken
                      ? 'No recent emails matched your sender whitelist.'
                      : 'Sign in with Google to pull whitelisted college emails.'}
                  </div>
                ) : (
                  <div className="divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
                    {emailDigestWindow.visible.map((em) => (
                      <div key={em.id} className="p-4 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs text-[var(--cadence-ink-soft)]">
                              {em.senderCategory} · {em.from}
                            </div>
                            <h3 className="text-sm font-semibold text-[var(--cadence-ink)]">
                              {em.subject}
                            </h3>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[11px] font-mono text-[var(--cadence-ink-soft)]">
                              {formatUtcForDisplay(em.dateUtc, profile.timeZone, { includeTime: false })}
                            </span>
                            <a
                              href={buildGmailMessageUrl(em.id, user?.email)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="min-h-[44px] inline-flex items-center text-[11px] text-[var(--cadence-accent-text)] hover:underline"
                            >
                              Open in Gmail
                            </a>
                          </div>
                        </div>
                        <p className="text-xs text-[var(--cadence-ink-soft)]">{em.snippet}</p>
                        <div className="flex flex-wrap gap-2 pt-1">
                          <button
                            type="button"
                            disabled={extractingEmailId === em.id}
                            onClick={() => void handleExtractFromEmail(em, 'academic')}
                            className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-xs font-medium inline-flex items-center gap-1.5"
                          >
                            {extractingEmailId === em.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5 text-[var(--cadence-accent-text)]" />
                            )}
                            <span>Extract Task / Exam</span>
                          </button>
                          {em.senderCategory === 'Bank/UPI' && (
                            <button
                              type="button"
                              disabled={extractingEmailId === em.id}
                              onClick={() => void handleExtractFromEmail(em, 'payment')}
                              className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-xs font-medium inline-flex items-center gap-1.5"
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
                {emailDigestWindow.hasMore ? (
                  <button
                    type="button"
                    onClick={emailDigestWindow.showMore}
                    className="min-h-[44px] px-4 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs font-medium hover:bg-[var(--cadence-bg-soft)] w-full"
                  >
                    Show more ({emailDigest.length - emailDigestWindow.shown} remaining)
                  </button>
                ) : emailDigestWindow.shown > 6 ? (
                  <button
                    type="button"
                    onClick={emailDigestWindow.showLess}
                    className="min-h-[44px] px-4 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs font-medium hover:bg-[var(--cadence-bg-soft)] w-full"
                  >
                    Show less
                  </button>
                ) : null}
              </section>
            </div>

            {/* Sender Whitelist, Digest Controls & Native iPhone Alert Guides */}
            <div className="lg:col-span-5 space-y-4">
              <section className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3">
                <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                  College Sender Whitelist &amp; Digest Rules
                </h2>
                <p
                  data-testid="gmail-account-scope-note-email"
                  className="text-xs text-[var(--cadence-ink-soft)] leading-relaxed"
                >
                  Gmail digest reads only the Google account currently signed in (strictly read-only). If your college email is on a separate account, forward important mail to this inbox or use <strong>Paste Email Text</strong> on the left.
                </p>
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
                    className="flex-1 min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 text-sm"
                  />
                  <button
                    type="submit"
                    className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-white text-xs font-medium"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </form>

                {/* Quick-add professor emails from courses */}
                {courses.some(
                  (c) =>
                    c.professorEmail &&
                    !profile.collegeSenderWhitelist.includes(c.professorEmail.toLowerCase())
                ) && (
                  <div className="space-y-1 text-xs">
                    <div className="text-[var(--cadence-ink-soft)]">Quick-add course professors:</div>
                    <div className="flex flex-wrap gap-1.5">
                      {courses
                        .filter(
                          (c) =>
                            c.professorEmail &&
                            !profile.collegeSenderWhitelist.includes(c.professorEmail.toLowerCase())
                        )
                        .map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() =>
                              void updateProfile({
                                collegeSenderWhitelist: [
                                  ...profile.collegeSenderWhitelist,
                                  c.professorEmail!.toLowerCase(),
                                ],
                              })
                            }
                            className="min-h-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] font-mono text-[11px] hover:bg-[var(--cadence-bg-soft)] dark:hover:bg-[var(--cadence-bg-soft)]/40"
                          >
                            + {c.code} ({c.professorEmail})
                          </button>
                        ))}
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  {profile.collegeSenderWhitelist.map((entry) => (
                    <div key={entry} className="flex items-center justify-between text-xs py-1">
                      <span className="font-mono text-[var(--cadence-ink)]">{entry}</span>
                      <button
                        type="button"
                        onClick={() =>
                          void updateProfile({
                            collegeSenderWhitelist: profile.collegeSenderWhitelist.filter((x) => x !== entry),
                          })
                        }
                        className="min-h-[44px] px-2 inline-flex items-center text-[#B91C1C]"
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>

                {/* Digest Window (7/14/30/60/90d), Category Toggles, Auto-Refresh & Reset Processed IDs */}
                <div className="pt-3 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)] space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--cadence-ink-soft)]">Date window</span>
                    <select
                      aria-label="Email digest days window"
                      value={profile.emailDigestDays ?? 30}
                      onChange={(e) =>
                        void updateProfile({
                          emailDigestDays: Number(e.target.value) as 7 | 14 | 30 | 60 | 90,
                        })
                      }
                      className="min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2.5"
                    >
                      <option value={7}>Last 7 days</option>
                      <option value={14}>Last 14 days</option>
                      <option value={30}>Last 30 days</option>
                      <option value={60}>Last 60 days</option>
                      <option value={90}>Last 90 days</option>
                    </select>
                  </div>

                  <label className="flex items-center gap-2 text-[var(--cadence-ink-soft)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={profile.emailIncludeUpdates !== false}
                      onChange={(e) => void updateProfile({ emailIncludeUpdates: e.target.checked })}
                      className="w-4 h-4 accent-[#2563EB]"
                    />
                    <span>Include Gmail Updates category (recommended)</span>
                  </label>

                  <label className="flex items-center gap-2 text-[var(--cadence-ink-soft)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(profile.emailIncludeSent)}
                      onChange={(e) => void updateProfile({ emailIncludeSent: e.target.checked })}
                      className="w-4 h-4 accent-[#2563EB]"
                    />
                    <span>Include Sent mail</span>
                  </label>

                  <div className="rounded-xl border-[var(--cadence-border)] px-3 py-2 space-y-2">
                    <button
                      type="button"
                      onClick={() => setShowPromoSocialToggles((v) => !v)}
                      className="w-full flex items-center justify-between text-left font-medium text-[var(--cadence-ink-soft)] min-h-[44px]"
                    >
                      <span>Promotions &amp; Social categories</span>
                      <span className="text-[11px]">{showPromoSocialToggles ? 'Hide' : 'Show'}</span>
                    </button>
                    {showPromoSocialToggles && (
                      <div className="space-y-1.5 pt-1 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)]">
                        <label className="flex items-center gap-2 text-[var(--cadence-ink-soft)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(profile.emailIncludePromotions)}
                            onChange={(e) =>
                              void updateProfile({ emailIncludePromotions: e.target.checked })
                            }
                            className="w-4 h-4 accent-[#2563EB]"
                          />
                          <span>Include Promotions</span>
                        </label>
                        <label className="flex items-center gap-2 text-[var(--cadence-ink-soft)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(profile.emailIncludeSocial)}
                            onChange={(e) =>
                              void updateProfile({ emailIncludeSocial: e.target.checked })
                            }
                            className="w-4 h-4 accent-[#2563EB]"
                          />
                          <span>Include Social</span>
                        </label>
                      </div>
                    )}
                  </div>

                  <label className="flex items-center gap-2 text-[var(--cadence-ink-soft)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={profile.emailAutoRefresh !== false}
                      onChange={(e) => void updateProfile({ emailAutoRefresh: e.target.checked })}
                      className="w-4 h-4 accent-[#2563EB]"
                    />
                    <span>Auto-refresh digest on app open (15-min cache)</span>
                  </label>

                  <label className="flex items-center gap-2 text-[var(--cadence-ink-soft)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={profile.bankAlertEnabled}
                      onChange={(e) => void updateProfile({ bankAlertEnabled: e.target.checked })}
                      className="w-4 h-4 accent-[#2563EB]"
                    />
                    <span>Include opt-in Bank / UPI alert emails (Payments review queue)</span>
                  </label>

                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[11px] text-[var(--cadence-ink-soft)]">
                      {processedEmailIds.length} processed ID{processedEmailIds.length === 1 ? '' : 's'} cached
                    </span>
                    <button
                      type="button"
                      onClick={() => resetProcessedEmails()}
                      className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] font-medium text-[var(--cadence-ink-soft)] hover:text-[var(--cadence-ink)] dark:hover:text-[var(--cadence-ink)]"
                    >
                      Reset Processed IDs
                    </button>
                  </div>
                </div>
              </section>

              {/* W1: Native iPhone Gmail & Classroom Background Notification Tips */}
              <section className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-2.5 text-xs text-[var(--cadence-ink-soft)]">
                <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                  Background iPhone Alerts for College Email &amp; Classroom
                </h2>
                <p>
                  Because Cadence is a pull-only web app (no background server polling), use the native Gmail &amp; Classroom iPhone apps for instant lock-screen pings:
                </p>
                <ol className="list-decimal list-inside space-y-1">
                  <li>In Gmail web, create a Filter matching your college domain or professor emails.</li>
                  <li>Apply a label named <span className="font-mono font-semibold text-[var(--cadence-ink)]">College Urgent</span>.</li>
                  <li>Open the Gmail iPhone app → Settings → Notifications → Label notifications.</li>
                  <li>Enable push alerts specifically for <span className="font-mono">College Urgent</span>.</li>
                  <li>Keep Google Classroom iPhone app notifications enabled for instant new-assignment alerts.</li>
                </ol>
              </section>
            </div>
          </div>
        </div>
      )}

      {/* ================= SUBTAB 4: SETTINGS, BACKUP & DELETE ALL ================= */}
      {/* ================= SUBTAB: SYNCED MAIL (Phase B) ================= */}
      {subtab === 'mail' && <MailSyncPanel />}

      {/* ================= SUBTAB: CLASSROOM FEED (Phase B) ================= */}
      {subtab === 'classroom' && <ClassroomFeedPanel />}

      {subtab === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 space-y-4">
            <SyncUsageCard />
            {/* Appearance, Timezone & Attendance Settings */}
            <section className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-4">
              <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                Preferences &amp; Attendance Rules
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">Theme</label>
                  <select
                    value={profile.theme}
                    onChange={(e) => void updateProfile({ theme: e.target.value as ThemeMode })}
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                  >
                    <option value="system">System (Adaptive iOS)</option>
                    <option value="light">Light Mode</option>
                    <option value="dark">Dark Mode</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">Display Timezone</label>
                  <select
                    value={profile.timeZone}
                    onChange={(e) => void updateProfile({ timeZone: e.target.value })}
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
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
                  <label className="text-[var(--cadence-ink-soft)]">Attendance Mode (B6)</label>
                  <select
                    value={profile.attendanceMode}
                    onChange={(e) => void updateProfile({ attendanceMode: e.target.value as AttendanceMode })}
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                  >
                    <option value="semester_total">Semester-total (uses term dates)</option>
                    <option value="to_date">To-date (held classes only)</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">Attendance Scope</label>
                  <select
                    value={profile.attendanceScope}
                    onChange={(e) => void updateProfile({ attendanceScope: e.target.value as AttendanceScope })}
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                  >
                    <option value="per_subject">Per-subject</option>
                    <option value="overall">Overall aggregate</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">Default Target Attendance %</label>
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
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">Walk Buffer (minutes)</label>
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
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">Monthly Budget (INR)</label>
                  <input
                    type="number"
                    min={500}
                    step={500}
                    value={profile.monthlyBudget}
                    onChange={(e) =>
                      void updateProfile({ monthlyBudget: Math.max(500, Number(e.target.value) || 6000) })
                    }
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">Budget Cycle Start Day (1–28)</label>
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
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 font-mono"
                  />
                </div>
              </div>
            </section>

            {/* Advanced: gym, mess & money settings — collapsed by default */}
            <details className="group rounded-2xl border-[var(--cadence-border)] bg-white/60 dark:bg-[var(--cadence-bg-soft)]/60">
              <summary className="cursor-pointer list-none px-5 py-3.5 flex items-center justify-between gap-2 text-sm font-semibold text-[var(--cadence-ink-soft)] dark:text-[var(--cadence-ink-soft)] select-none">
                <span>Gym, Mess &amp; Money settings</span>
                <ChevronDown className="w-4 h-4 text-[var(--cadence-ink-soft)] transition-transform group-open:rotate-180" />
              </summary>
              <div className="px-4 pb-4 space-y-4">
            {/* S4b: Gym, Recovery, Wake Lock & Screen Time Settings */}
            <section
              data-testid="s4-settings-section"
              className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-4"
            >
              <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                Gym, Recovery &amp; Screen Time
              </h2>

              <div className="space-y-1.5 text-xs">
                <div className="text-[var(--cadence-ink-soft)]">Available Gym Equipment</div>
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
                        className={`min-h-[44px] px-3 rounded-xl border inline-flex items-center gap-2 cursor-pointer ${
                          checked
                            ? 'bg-[var(--cadence-bg-soft)] dark:bg-[var(--cadence-bg-soft)]/50 border-[var(--cadence-accent)]/50 text-[var(--cadence-accent-text)] dark:text-[var(--cadence-accent-text)]'
                            : 'bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] dark:border-[var(--cadence-border)] text-[var(--cadence-ink-soft)]'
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
                  <label className="text-[var(--cadence-ink-soft)]">Weight Unit</label>
                  <select
                    aria-label="Weight unit"
                    value={profile.weightUnit ?? 'kg'}
                    onChange={(e) => void updateProfile({ weightUnit: e.target.value as WeightUnit })}
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                  >
                    <option value="kg">Kilograms (kg)</option>
                    <option value="lb">Pounds (lb)</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">Default Rest Timer (sec)</label>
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
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">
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
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 font-mono"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <label className="flex items-start justify-between gap-3 rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3 cursor-pointer">
                  <div className="space-y-0.5 text-xs">
                    <div className="font-medium text-[var(--cadence-ink)]">
                      Recovery-Aware Workout Suggestions
                    </div>
                    <div className="text-[var(--cadence-ink-soft)]">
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

                <label className="flex items-start justify-between gap-3 rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3 cursor-pointer">
                  <div className="space-y-0.5 text-xs">
                    <div className="font-medium text-[var(--cadence-ink)]">
                      Keep screen on during workouts
                    </div>
                    <div className="text-[var(--cadence-ink-soft)]">
                      On iOS, the rest-timer chime may not play when the screen is locked. Keeping the screen on via Wake Lock (default ON) keeps the rest-timer sound cue active during workouts.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="settings-wakelock-toggle"
                    checked={profile.wakeLockEnabled !== false}
                    onChange={(e) => void updateProfile({ wakeLockEnabled: e.target.checked })}
                    className="mt-1 w-4 h-4 accent-[#2563EB]"
                  />
                </label>
              </div>
            </section>

            {/* S5b: Money, Mess & Campus Maps Settings */}
            <section
              data-testid="s5b-settings-section"
              className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-4 text-xs"
            >
              <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                Money, Hostel Mess &amp; Campus Maps
              </h2>

              {/* Campus Maps Prefix */}
              <div className="space-y-1">
                <label className="text-[var(--cadence-ink-soft)]">
                  Campus Maps Prefix (prepended to room/building links for Apple Maps on iOS)
                </label>
                <input
                  aria-label="Campus Maps Prefix"
                  value={profile.campusMapsPrefix ?? ''}
                  onChange={(e) => void updateProfile({ campusMapsPrefix: e.target.value })}
                  placeholder="e.g. IIT Bombay"
                  className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 text-sm"
                />
              </div>

              {/* Bank / UPI Sender Whitelist */}
              <div className="space-y-2 pt-2 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)]">
                <div className="font-medium text-[var(--cadence-ink)]">
                  Bank &amp; UPI Alert Senders
                </div>
                <div className="flex gap-2">
                  <input
                    value={newBankSender}
                    onChange={(e) => setNewBankSender(e.target.value)}
                    placeholder="e.g. alerts@hdfcbank.net or @icicibank.com"
                    className="flex-1 min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const clean = newBankSender.trim().toLowerCase();
                      if (!clean) return;
                      const current = profile.bankSenderWhitelist ?? DEFAULT_BANK_SENDER_WHITELIST;
                      if (!current.includes(clean)) {
                        void updateProfile({ bankSenderWhitelist: [...current, clean] });
                      }
                      setNewBankSender('');
                    }}
                    className="min-h-[44px] px-3.5 rounded-xl cadence-accent-bg text-white font-medium"
                  >
                    Add
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(profile.bankSenderWhitelist ?? DEFAULT_BANK_SENDER_WHITELIST).map((sender) => (
                    <span
                      key={sender}
                      className="inline-flex items-center gap-1 rounded-lg border-[var(--cadence-border)] px-2 py-1 font-mono text-[11px]"
                    >
                      <span>{sender}</span>
                      <button
                        type="button"
                        onClick={() => {
                          const current = profile.bankSenderWhitelist ?? DEFAULT_BANK_SENDER_WHITELIST;
                          void updateProfile({
                            bankSenderWhitelist: current.filter((x) => x !== sender),
                          });
                        }}
                        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center shrink-0 text-[#B91C1C]"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              </div>

              {/* Optional Per-Category Monthly Budgets */}
              <div className="space-y-2 pt-2 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)]">
                <div className="font-medium text-[var(--cadence-ink)]">
                  Optional Category Budgets (INR)
                </div>
                <div className="flex flex-wrap gap-2">
                  <select
                    value={newCatBudgetName}
                    onChange={(e) => setNewCatBudgetName(e.target.value)}
                    className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2.5"
                  >
                    {['Food & Canteen', 'Mess', 'Stationery', 'Transport', 'Laundry', 'Gym & Supplements', 'Subscriptions', 'Other'].map(
                      (c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      )
                    )}
                  </select>
                  <input
                    type="number"
                    min={100}
                    step={100}
                    value={newCatBudgetAmt}
                    onChange={(e) => setNewCatBudgetAmt(e.target.value)}
                    placeholder="₹ Limit"
                    className="w-28 min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2.5 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const amt = Number(newCatBudgetAmt);
                      if (!amt || amt <= 0) return;
                      void updateProfile({
                        categoryBudgets: {
                          ...(profile.categoryBudgets ?? {}),
                          [newCatBudgetName]: amt,
                        },
                      });
                      setNewCatBudgetAmt('');
                    }}
                    className="min-h-[44px] px-3.5 rounded-xl cadence-accent-bg text-white font-medium"
                  >
                    Save Limit
                  </button>
                </div>
                {Object.keys(profile.categoryBudgets ?? {}).length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(profile.categoryBudgets ?? {}).map(([cat, limit]) => (
                      <span
                        key={cat}
                        className="inline-flex items-center gap-1.5 rounded-lg border-[var(--cadence-border)] px-2.5 py-1 font-mono text-[11px]"
                      >
                        <span>
                          {cat}: {formatInr(limit)}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const next = { ...(profile.categoryBudgets ?? {}) };
                            delete next[cat];
                            void updateProfile({ categoryBudgets: next });
                          }}
                          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center shrink-0 text-[#B91C1C]"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Mess Dietary Filter, Favorites & Cycle Controls */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)]">
                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">Mess Dietary Filter</label>
                  <select
                    value={profile.messDietaryFilter ?? 'all'}
                    onChange={(e) =>
                      void updateProfile({ messDietaryFilter: e.target.value as MessDietaryFilter })
                    }
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2.5"
                  >
                    <option value="all">All dishes</option>
                    <option value="veg">Veg only</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="non_veg">Non-veg</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">Mess Rotation Weeks</label>
                  <select
                    value={Math.max(1, Math.min(4, messSchedule.cycleWeeks || 1))}
                    onChange={(e) =>
                      void saveMessSchedule({ ...messSchedule, cycleWeeks: Number(e.target.value) })
                    }
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2.5"
                  >
                    <option value={1}>1 week</option>
                    <option value={2}>2 weeks</option>
                    <option value={3}>3 weeks</option>
                    <option value={4}>4 weeks</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">Cycle Start Date</label>
                  <input
                    type="date"
                    value={messSchedule.cycleStartDate}
                    onChange={(e) => {
                      if (e.target.value) {
                        void saveMessSchedule({ ...messSchedule, cycleStartDate: e.target.value });
                      }
                    }}
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2.5 font-mono"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[var(--cadence-ink-soft)]">Mess Favorite Dishes</div>
                <div className="flex gap-2">
                  <input
                    value={newSettingsFavDish}
                    onChange={(e) => setNewSettingsFavDish(e.target.value)}
                    placeholder="e.g. Paneer, Masala Dosa"
                    className="flex-1 min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const clean = newSettingsFavDish.trim();
                      if (!clean) return;
                      const current = profile.messFavoriteDishes ?? [];
                      if (!current.some((d) => d.toLowerCase() === clean.toLowerCase())) {
                        void updateProfile({ messFavoriteDishes: [...current, clean] });
                      }
                      setNewSettingsFavDish('');
                    }}
                    className="min-h-[44px] px-3.5 rounded-xl cadence-accent-bg text-white font-medium"
                  >
                    Add
                  </button>
                </div>
              </div>
            </section>
              </div>
            </details>

            {/* Quiet Hours & Notification Preferences (L9 + 8 PM Habit Nudge) */}
            <section className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3">
              <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                In-App Reminders &amp; Quiet Hours
              </h2>
              <label className="flex items-start justify-between gap-3 rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3 cursor-pointer">
                <div className="space-y-0.5 text-xs">
                  <div className="font-medium text-[var(--cadence-ink)]">
                    8:00 PM Homework &amp; Gym In-App Banner
                  </div>
                  <div className="text-[var(--cadence-ink-soft)]">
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
                  <label className="text-[var(--cadence-ink-soft)]">Quiet Hours Start</label>
                  <input
                    type="time"
                    value={profile.notifications.quietHoursStart}
                    onChange={(e) =>
                      void updateProfile({
                        notifications: { ...profile.notifications, quietHoursStart: e.target.value },
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">Quiet Hours End</label>
                  <input
                    type="time"
                    value={profile.notifications.quietHoursEnd}
                    onChange={(e) =>
                      void updateProfile({
                        notifications: { ...profile.notifications, quietHoursEnd: e.target.value },
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
                  />
                </div>
              </div>
              <p className="text-[11px] text-[var(--cadence-ink-soft)]">
                Note: Quiet hours silence in-app Cadence banners only — they cannot suppress alerts already written to your Google Calendar. Use iOS Focus / Do Not Disturb to mute native calendar popups overnight.
              </p>
            </section>

            {/* Advanced: sync flags, planner & feature controls — collapsed by default */}
            <details className="group rounded-2xl border-[var(--cadence-border)] bg-white/60 dark:bg-[var(--cadence-bg-soft)]/60">
              <summary className="cursor-pointer list-none px-5 py-3.5 flex items-center justify-between gap-2 text-sm font-semibold text-[var(--cadence-ink-soft)] dark:text-[var(--cadence-ink-soft)] select-none">
                <span>Planner, sync &amp; feature controls</span>
                <ChevronDown className="w-4 h-4 text-[var(--cadence-ink-soft)] transition-transform group-open:rotate-180" />
              </summary>
              <div className="px-4 pb-4 space-y-4">
            {/* Feature Flags & Calendar Write Safety Controls */}
            <section className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                  Calendar Sync &amp; Efficiency Flags
                </h2>
                {aiUsageStatus && (
                  <span className="text-[11px] font-mono tabular-nums text-[var(--cadence-ink-soft)]">
                    AI today: {aiUsageStatus.usedToday}/{aiUsageStatus.dailyCap}
                  </span>
                )}
              </div>

              <label className="flex items-start justify-between gap-3 rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3 cursor-pointer">
                <div className="space-y-0.5 text-xs">
                  <div className="font-medium text-[var(--cadence-ink)]">
                    Allow Google Calendar Writes (Dedicated &ldquo;Cadence&rdquo; Calendar)
                  </div>
                  <div className="text-[var(--cadence-ink-soft)]">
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

              <label className="flex items-start justify-between gap-3 rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3 cursor-pointer">
                <div className="space-y-0.5 text-xs">
                  <div className="font-medium text-[var(--cadence-ink)]">
                    Trust routine reminder writes
                  </div>
                  <div className="text-[var(--cadence-ink-soft)]">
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
              <label className="flex items-start justify-between gap-3 rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3 cursor-pointer">
                <div className="space-y-0.5 text-xs">
                  <div className="font-medium text-[var(--cadence-ink)]">
                    Read Voice Answers Aloud (Speech Synthesis)
                  </div>
                  <div className="text-[var(--cadence-ink-soft)]">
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
              <div className="rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3 space-y-1 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[var(--cadence-ink)]">
                    Quota / Firestore Health
                  </span>
                  {!user ? (
                    <span className="font-mono text-[11px] text-[var(--cadence-ink-soft)]">
                      Sign in to check
                    </span>
                  ) : !aiUsageStatus ? (
                    <span className="font-mono text-[11px] text-[var(--cadence-ink-soft)]">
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
                <p className="text-[11px] text-[var(--cadence-ink-soft)] leading-relaxed">
                  {!user
                    ? 'Sign in with Google to inspect your persistent Firestore daily AI cap and Shortcut webhook credentials.'
                    : aiUsageStatus?.quotaHealth?.detail ??
                      'In-app AI calls authenticate to Firestore with your Firebase ID token; Shortcut-only webhooks require FIREBASE_SERVICE_ACCOUNT_JSON + ALLOWED_USER_UID (or Cloud Run SA roles/datastore.user).'}
                </p>
              </div>
            </section>

            {/* S6a: Study Planner Hours, Grade Scale & Feature Flags */}
            <section
              data-testid="s6a-settings-section"
              className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-4 text-xs"
            >
              <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                Study Planner Hours &amp; Grade Scale
              </h2>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">Wake Hour (Study Window Start)</label>
                  <input
                    type="time"
                    data-testid="settings-wake-time"
                    value={profile.wakeTimeLocal || '07:00'}
                    onChange={(e) => {
                      if (e.target.value) void updateProfile({ wakeTimeLocal: e.target.value });
                    }}
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 text-[16px]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--cadence-ink-soft)]">Sleep Hour (Study Window End)</label>
                  <input
                    type="time"
                    data-testid="settings-sleep-time"
                    value={profile.sleepTimeLocal || '23:00'}
                    onChange={(e) => {
                      if (e.target.value) void updateProfile({ sleepTimeLocal: e.target.value });
                    }}
                    className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3 text-[16px]"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-[var(--cadence-ink)]">
                      Institute Grade Scale ({profile.gradeScaleConfirmed ? 'Confirmed' : 'Assumed scale - edit'})
                    </div>
                    <div className="text-[11px] text-[var(--cadence-ink-soft)]">
                      Edit percentage cutoffs &amp; grade points, then confirm to hide the assumed-scale notice.
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      data-testid="confirm-grade-scale-btn"
                      onClick={() => {
                        void updateProfile({
                          gradeScale: profile.gradeScale ?? DEFAULT_TEN_POINT_GRADE_SCALE,
                          gradeScaleConfirmed: true,
                        });
                        showToast('Grade scale confirmed.');
                      }}
                      className="min-h-[44px] px-3 rounded-xl cadence-accent-bg text-white font-semibold"
                    >
                      Confirm Scale
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void updateProfile({
                          gradeScale: DEFAULT_TEN_POINT_GRADE_SCALE,
                          gradeScaleConfirmed: false,
                        });
                        showToast('Reset to default 10-point scale.');
                      }}
                      className="min-h-[44px] px-3 rounded-xl border-[var(--cadence-border)] text-[var(--cadence-ink-soft)]"
                    >
                      Reset Default
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(profile.gradeScale ?? DEFAULT_TEN_POINT_GRADE_SCALE).map((band, idx) => (
                    <div
                      key={`${band.grade}_${idx}`}
                      className="rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-2 space-y-1"
                    >
                      <div className="flex items-center justify-between font-semibold text-[var(--cadence-ink)]">
                        <span>{band.grade}</span>
                        <span className="font-mono text-[var(--cadence-accent-text)]">{band.points}pt</span>
                      </div>
                      <label className="flex items-center justify-between gap-1 text-[11px] text-[var(--cadence-ink-soft)]">
                        <span>Min %</span>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={band.minPct}
                          onChange={(e) => {
                            const val = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                            const current = profile.gradeScale ?? DEFAULT_TEN_POINT_GRADE_SCALE;
                            const next = current.map((b, i) => (i === idx ? { ...b, minPct: val } : b));
                            void updateProfile({ gradeScale: next, gradeScaleConfirmed: true });
                          }}
                          className="w-16 min-h-[44px] rounded-lg cadence-panel overflow-hidden px-2 font-mono text-[16px]"
                        />
                      </label>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            {/* S6b Customization Pack (Appearance, Layout & Priority Presets) */}
            {featureFlags.customizationPackEnabled && (
              <Suspense
                fallback={
                  <section className="rounded-2xl cadence-panel overflow-hidden p-5 text-xs text-[var(--cadence-ink-soft)]">
                    Loading appearance &amp; layout preferences…
                  </section>
                }
              >
                <CustomizationPanel />
              </Suspense>
            )}

            {/* S6 Feature Flags Control Panel */}
            <section
              data-testid="s6-feature-flags-section"
              className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-2.5 text-xs"
            >
              <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                Extras Feature Controls
              </h2>
              {(
                [
                  ['planMyDayEnabled', 'Plan My Day / Week', 'Propose study blocks in free gaps on Today & Tasks (default ON).'],
                  ['focusSessionsEnabled', 'Focus Sessions & Timer', 'Per-task Pomodoro / custom timer, Wake Lock & weekly course chart (default ON).'],
                  ['examPrepEnabled', 'Exam Prep Mode', 'Topic checklists, confidence ratings & backward revision schedule (default ON).'],
                  ['gradesTrackerEnabled', 'Grades Tracker & CGPA', 'Weighted course standing and final-score target calculator (default ON).'],
                  ['personalRemindersEnabled', 'Personal Recurring Reminders', 'In-app recurring reminders with Snooze, Complete & .ics export (default ON).'],
                  ['courseContactsEnabled', 'Course Contacts & Office Hours', 'Professor email templates, office hours today & Maps links (default ON).'],
                  ['lectureRecapEnabled', 'Lecture Recap (S6b · Default OFF)', 'Optional post-class audio/text recap (off by default).'],
                  ['whiteboardPhotosEnabled', 'Whiteboard / Note Photos (S6b · Default OFF)', 'Optional per-course whiteboard photo organizer (off by default).'],
                  ['billSplittingEnabled', 'Bill Splitting (S6b)', 'Split canteen/hostel bills and track settlements (default ON).'],
                  ['driveBackupEnabled', 'Google Drive Backup (S6b)', 'Backup & restore to app-created Drive files via drive.file scope (default ON).'],
                  ['customizationPackEnabled', 'Customization Pack (S6b)', 'Accent presets, density, Today card layout & local quick-add (default ON).'],
                ] as Array<[keyof CadenceFeatureFlags, string, string]>
              ).map(([flagKey, label, desc]) => (
                <label
                  key={flagKey}
                  className="flex items-start justify-between gap-3 rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3 cursor-pointer"
                >
                  <div className="space-y-0.5">
                    <div className="font-medium text-[var(--cadence-ink)]">{label}</div>
                    <div className="text-[var(--cadence-ink-soft)]">{desc}</div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid={`flag-toggle-${flagKey}`}
                    checked={Boolean(featureFlags[flagKey])}
                    onChange={(e) => {
                      const next = setFeatureFlag(flagKey, e.target.checked);
                      setFeatureFlags(next);
                      showToast(`${label} ${e.target.checked ? 'enabled' : 'disabled'}.`);
                    }}
                    className="mt-1 w-4 h-4 accent-[#2563EB] shrink-0"
                  />
                </label>
              ))}
            </section>
              </div>
            </details>
          </div>

          {/* Right Column: Account, PWA, JSON Backup, Privacy & Delete All (S5, S7) */}
          <div className="lg:col-span-5 space-y-4">
            <details className="group rounded-2xl border-[var(--cadence-border)] bg-white/60 dark:bg-[var(--cadence-bg-soft)]/60 overflow-hidden">
              <summary className="cursor-pointer list-none px-5 py-3.5 flex items-center justify-between gap-2 text-sm font-semibold text-[var(--cadence-ink-soft)] dark:text-[var(--cadence-ink-soft)] select-none">
                <span>Account</span>
                <ChevronDown className="w-4 h-4 text-[var(--cadence-ink-soft)] transition-transform group-open:rotate-180" />
              </summary>
              <div className="px-4 pb-4 space-y-4">
                <section className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3">
                  <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                    Google Account &amp; App Install
                  </h2>
              {user ? (
                <div className="space-y-2.5 text-xs">
                  <div className="text-[var(--cadence-ink)] font-medium">
                    Signed in as {user.email}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void signInWithGoogle()}
                      className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] font-medium"
                    >
                      Refresh Google Token
                    </button>
                    {hasGoogleToken && (
                      <button
                        type="button"
                        data-testid="settings-sync-now-btn"
                        onClick={() => void syncNow()}
                        className="min-h-[44px] px-3.5 rounded-xl cadence-accent-bg text-white font-medium inline-flex items-center gap-1.5"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Sync now</span>
                      </button>
                    )}
                    {(googleRedirectFallback || isStandalonePwa) && (
                      <>
                        <button
                          type="button"
                          data-testid="settings-popup-signin-btn"
                          onClick={() => void signInWithGoogle()}
                          className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] text-[var(--cadence-ink-soft)] font-medium"
                        >
                          Try popup sign-in
                        </button>
                        <button
                          type="button"
                          data-testid="settings-redirect-signin-btn"
                          onClick={() => void signInWithGoogleRedirect()}
                          className="min-h-[44px] px-3.5 rounded-xl border border-[#B45309] text-[#B45309] dark:text-[#FBBF24] font-medium"
                        >
                          Try redirect sign-in
                        </button>
                      </>
                    )}
                    {googleAuthError && (
                      <p className="text-[11px] text-[#B91C1C] dark:text-[#FCA5A5]" data-testid="settings-google-auth-error">
                        {googleAuthError}
                      </p>
                    )}
                    <button
                      type="button"
                      onClick={() => void signOutUser()}
                      className="min-h-[44px] px-3.5 rounded-xl text-[#B91C1C] font-medium"
                    >
                      Sign Out
                    </button>
                  </div>
                  <div className="rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3 space-y-1 text-[11px] text-[var(--cadence-ink-soft)]">
                    <div>
                      <strong>My current classes:</strong>{' '}
                      {profile.selectedClassroomCourseIds?.length ?? classroomCourses.length} selected ·{' '}
                      {profile.excludedClassroomCourseIds?.length ?? profile.hiddenClassroomCourseIds?.length ?? 0} excluded
                      {!profile.classroomSelectionConfirmed && classroomCourses.length > 0
                        ? ' (confirm in Tasks → Classes)'
                        : ''}
                    </div>
                    <div>
                      <strong>Last successful sync:</strong>{' '}
                      Calendar:{' '}
                      {syncStatus.calendar.lastSyncedAtUtc
                        ? formatUtcForDisplay(syncStatus.calendar.lastSyncedAtUtc, profile.timeZone, { hasDueTime: true })
                        : 'never'}{' '}
                      · Classroom:{' '}
                      {syncStateDoc?.cursors?.['classroom']?.lastSyncCompletedAtUtc
                        ? formatUtcForDisplay(syncStateDoc.cursors['classroom'].lastSyncCompletedAtUtc!, profile.timeZone, { hasDueTime: true })
                        : syncStatus.classroom.lastSyncedAtUtc
                          ? formatUtcForDisplay(syncStatus.classroom.lastSyncedAtUtc, profile.timeZone, { hasDueTime: true })
                          : 'never'}{' '}
                      · Gmail:{' '}
                      {syncStateDoc?.cursors?.['gmail']?.lastSyncCompletedAtUtc
                        ? formatUtcForDisplay(syncStateDoc.cursors['gmail'].lastSyncCompletedAtUtc!, profile.timeZone, { hasDueTime: true })
                        : syncStatus.gmail.lastSyncedAtUtc
                          ? formatUtcForDisplay(syncStatus.gmail.lastSyncedAtUtc, profile.timeZone, { hasDueTime: true })
                          : 'never'}
                    </div>
                    {(syncStateDoc?.cursors?.['gmail']?.lastError ||
                      syncStateDoc?.cursors?.['classroom']?.lastError) && (
                      <div className="text-[#B45309] dark:text-[#FBBF24]" data-testid="settings-sync-error">
                        Sync issue:{' '}
                        {(syncStateDoc?.cursors?.['gmail']?.lastError ??
                          syncStateDoc?.cursors?.['classroom']?.lastError ?? '')
                          .slice(0, 120)}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <GoogleSignInButton
                    onClick={() => void signInWithGoogle()}
                    disabled={isSigningIn}
                  />
                  {(googleRedirectFallback || isStandalonePwa) && (
                    <>
                      <button
                        type="button"
                        data-testid="settings-popup-signin-btn-signedout"
                        onClick={() => void signInWithGoogle()}
                        className="min-h-[44px] px-4 rounded-xl border-[var(--cadence-border)] text-sm font-medium"
                      >
                        Try popup sign-in
                      </button>
                      <button
                        type="button"
                        data-testid="settings-redirect-signin-btn-signedout"
                        onClick={() => void signInWithGoogleRedirect()}
                        className="min-h-[44px] px-4 rounded-xl border border-[#B45309] text-[#B45309] dark:text-[#FBBF24] text-sm font-medium"
                      >
                        Try redirect sign-in
                      </button>
                    </>
                  )}
                  {googleAuthError && (
                    <p className="text-xs text-[#B91C1C] dark:text-[#FCA5A5]" data-testid="settings-google-auth-error-signedout">
                      {googleAuthError}
                    </p>
                  )}
                </div>
              )}
              <p
                data-testid="gmail-account-scope-note-settings"
                className="text-xs text-[var(--cadence-ink-soft)] leading-relaxed rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3"
              >
                <strong>Gmail scope note:</strong> Read-only Gmail digest reads only the single Google account signed in above. If your college uses a different email address or Workspace blocks Gmail API, forward key notices to this inbox or use <strong>Paste Email Text</strong> in Life → Email.
              </p>
              <div className="pt-2 border-t border-[var(--cadence-border)] dark:border-[var(--cadence-border)] flex flex-wrap items-center gap-2.5">
                <PWAInstallButton />
                <button
                  type="button"
                  onClick={onOpenSetupWizard}
                  className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] text-xs font-medium"
                >
                  Setup Wizard
                </button>
                <button
                  type="button"
                  onClick={() => setShowAcademicCalendarImport(true)}
                  className="min-h-[44px] px-3.5 rounded-xl border border-[var(--cadence-accent)]/40 text-xs font-semibold text-[var(--cadence-accent-text)] hover:bg-[var(--cadence-bg-soft)] dark:hover:bg-[var(--cadence-bg-soft)]/40 inline-flex items-center gap-1.5"
                >
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Import Academic Calendar</span>
                </button>
              </div>
            </section>
                </div>
              </details>

            <Suspense
              fallback={
                <section className="rounded-2xl cadence-panel overflow-hidden p-5 text-xs text-[var(--cadence-ink-soft)]">
                  Loading background alerts settings…
                </section>
              }
            >
              <NotificationsSettingsPanel />
            </Suspense>

            <Suspense
              fallback={
                <section className="rounded-2xl cadence-panel overflow-hidden p-5 text-xs text-[var(--cadence-ink-soft)]">
                  Loading deployment check…
                </section>
              }
            >
              <DeploymentCheckCard />
            </Suspense>

            {featureFlags.driveBackupEnabled && (
              <Suspense
                fallback={
                  <section className="rounded-2xl cadence-panel overflow-hidden p-5 text-xs text-[var(--cadence-ink-soft)]">
                    Loading Google Drive backup…
                  </section>
                }
              >
                <DriveBackupPanel />
              </Suspense>
            )}

            <details className="group rounded-2xl border-[var(--cadence-border)] bg-white/60 dark:bg-[var(--cadence-bg-soft)]/60 overflow-hidden">
              <summary className="cursor-pointer list-none px-5 py-3.5 flex items-center justify-between gap-2 text-sm font-semibold text-[var(--cadence-ink-soft)] dark:text-[var(--cadence-ink-soft)] select-none">
                <span>Data &amp; Sync</span>
                <ChevronDown className="w-4 h-4 text-[var(--cadence-ink-soft)] transition-transform group-open:rotate-180" />
              </summary>
              <div className="px-4 pb-4 space-y-4">
                <section className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3">
                  <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                    Backup &amp; Privacy (Schema v{SCHEMA_VERSION})
                  </h2>
              <p className="text-xs text-[var(--cadence-ink-soft)]">
                Voice recordings, photos, and single emails sent for AI extraction are processed via Gemini API on the server and never stored as raw blobs or email bodies.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleExportJson}
                  className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export JSON</span>
                </button>
                <label className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer">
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
                  className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-ink-soft)]"
                >
                  Clear Sample Data
                </button>
              </div>
            </section>
                </div>
              </details>

            {/* Danger Zone: Delete All My Data (S7, B3) */}
            <details className="group rounded-2xl border-[var(--cadence-border)] bg-white/60 dark:bg-[var(--cadence-bg-soft)]/60 overflow-hidden">
              <summary className="cursor-pointer list-none px-5 py-3.5 flex items-center justify-between gap-2 text-sm font-semibold text-[var(--cadence-ink-soft)] dark:text-[var(--cadence-ink-soft)] select-none">
                <span>Danger</span>
                <ChevronDown className="w-4 h-4 text-[var(--cadence-ink-soft)] transition-transform group-open:rotate-180" />
              </summary>
              <div className="px-4 pb-4 space-y-4">
                <section className="rounded-2xl bg-white dark:bg-[var(--cadence-bg-soft)] border border-[#B91C1C]/30 p-5 space-y-3">
                  <h2 className="text-sm font-semibold text-[#B91C1C] dark:text-[#F87171] flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4" />
                    <span>Delete All My Data</span>
                  </h2>
              <p className="text-xs text-[var(--cadence-ink-soft)]">
                Permanently deletes local storage, offline voice queue, Firestore documents, server-side push subscriptions and reminder plan, revokes Google OAuth access, and optionally deletes your dedicated &ldquo;Cadence&rdquo; Google Calendar. Note: any Google Drive backup files (<span className="font-mono">cadence-backup-*.json</span>) remain in your Google Drive and must be deleted manually in Drive if you want them removed.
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
                  <label className="flex items-center gap-2 text-xs text-[var(--cadence-ink)]">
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
                      className="w-full min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border border-[#B91C1C]/40 px-3 font-mono"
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
                      className="min-h-[44px] px-3 rounded-xl text-xs text-[var(--cadence-ink-soft)]"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </section>
                </div>
              </details>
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
