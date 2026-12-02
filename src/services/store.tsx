import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import type { DocumentData, Query } from 'firebase/firestore';
import {
  isGoogleCalendarWritesEnabled,
  isTrustRoutineReminderWritesEnabled,
} from '../lib/featureFlags';
import { createStarterGymDays } from '../data/exercises';
import {
  createDefaultAcademicTerm,
  createDefaultProfile,
  createSampleCampusData,
  createSampleMessSchedule,
} from '../data/sampleCampus';
import {
  ActionUndoStack,
  createActionDispatcher,
  type ActionDispatchResult,
  type ActionInputMap,
  type ActionName,
  type CadenceStateSnapshot,
  type UndoEntrySummary,
  type UndoResult,
} from '../actions';
import { getLocalDateParts } from '../lib/dates';
import { createDefaultHabits } from '../lib/habits';
import { mergeDailyMetricPayload } from '../lib/healthWebhook';
import { migrateLegacyAcademicTermToEvents, type LegacyAcademicTermInput } from '../lib/migrations';
import {
  DEFAULT_CALENDAR_LAYER_PREFS,
  SCHEMA_VERSION,
  type AcademicEvent,
  type AcademicTerm,
  type ActiveFocusTimer,
  type ActiveRestTimer,
  type ActiveWorkoutSession,
  type AttendanceLog,
  type AttendanceStatus,
  type CadenceBackupPayload,
  type CalendarLayerPrefs,
  type CollegeEmailDigestItem,
  type CommandHistoryEntry,
  type Course,
  type DailyHabit,
  type DailyMetric,
  type DayOrderOverride,
  type ExtractedTaskCandidate,
  type GoogleCalendarEvent,
  type GymDay,
  type HubTab,
  type MealType,
  type MessSchedule,
  type PaymentItem,
  type PaymentReviewItem,
  type RecurringDue,
  type SyncStatusMap,
  type TaskItem,
  type UserProfile,
  type WorkoutLog,
  type WorkoutLogExercise,
} from '../types/cadence';
import { getLoadedAccessToken, loadFirebaseRuntime } from './firebaseLoader';
import {
  deleteCadenceCalendarEvent,
  deleteEntireCadenceCalendar,
  ensureCadenceCalendar,
  fetchClassroomSync,
  fetchPrimaryCalendarEvents,
  fetchWhitelistedGmailDigest,
  upsertCadenceCalendarEvent,
  WorkspaceAuthError,
  type ClassroomCourseSummary,
} from './googleWorkspace';

const LOCAL_STORAGE_KEY = 'cadence_local_state_v1';
const CLIENT_ID_KEY = 'cadence_local_client_id';

function getOrCreateLocalClientId(): string {
  try {
    let id = localStorage.getItem(CLIENT_ID_KEY);
    if (!id) {
      id = `local_${Math.random().toString(36).slice(2, 12)}`;
      localStorage.setItem(CLIENT_ID_KEY, id);
    }
    return id;
  } catch {
    return 'local_student';
  }
}

export interface CalendarConfirmRequest {
  title: string;
  description: string;
  actionLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<void>;
}

export interface PendingShortcutExtract {
  id: string;
  receivedAtUtc: string;
  transcript?: string;
  tasks: ExtractedTaskCandidate[];
}

interface PersistedLocalSnapshot {
  schemaVersion: number;
  profile: UserProfile;
  academicTerm: AcademicTerm;
  academicEvents: AcademicEvent[];
  dayOrderOverrides: DayOrderOverride[];
  courses: Course[];
  attendanceLogs: AttendanceLog[];
  tasks: TaskItem[];
  messSchedule: MessSchedule;
  gymDays: GymDay[];
  workoutLogs: WorkoutLog[];
  payments: PaymentItem[];
  paymentReviewQueue: PaymentReviewItem[];
  recurringDues: RecurringDue[];
  dailyMetrics: DailyMetric[];
  habits: DailyHabit[];
  calendarEvents: GoogleCalendarEvent[];
  emailDigest: CollegeEmailDigestItem[];
  classroomCourses: ClassroomCourseSummary[];
  commandHistory?: CommandHistoryEntry[];
}

function createInitialSnapshot(ownerId: string): PersistedLocalSnapshot {
  const sample = createSampleCampusData(ownerId);
  return {
    schemaVersion: SCHEMA_VERSION,
    profile: createDefaultProfile(ownerId),
    academicTerm: createDefaultAcademicTerm(ownerId),
    academicEvents: sample.academicEvents,
    dayOrderOverrides: sample.dayOrderOverrides,
    courses: sample.courses,
    attendanceLogs: sample.attendanceLogs,
    tasks: sample.tasks,
    messSchedule: sample.messSchedule,
    gymDays: createStarterGymDays(ownerId),
    workoutLogs: sample.workoutLogs,
    payments: sample.payments,
    paymentReviewQueue: [],
    recurringDues: sample.recurringDues,
    dailyMetrics: sample.dailyMetrics,
    habits: createDefaultHabits(ownerId),
    calendarEvents: [],
    emailDigest: [],
    classroomCourses: [],
    commandHistory: [],
  };
}

function loadLocalSnapshot(ownerId: string): PersistedLocalSnapshot {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return createInitialSnapshot(ownerId);
    const parsed = JSON.parse(raw) as Partial<PersistedLocalSnapshot> & {
      exams?: Array<{
        id: string;
        courseId?: string;
        label: string;
        startUtc: string;
        room?: string;
        mapsQuery?: string;
        calendarEventId?: string;
        isSample?: boolean;
      }>;
    };
    if (parsed.schemaVersion !== SCHEMA_VERSION) return createInitialSnapshot(ownerId);
    const fallback = createInitialSnapshot(ownerId);

    // Migrate legacy cached `exams` -> unified `academicEvents` (A2) if present
    let academicEvents: AcademicEvent[] = Array.isArray(parsed.academicEvents)
      ? parsed.academicEvents
      : fallback.academicEvents;
    if (!Array.isArray(parsed.academicEvents) && Array.isArray(parsed.exams)) {
      const tz = parsed.profile?.timeZone || 'Asia/Kolkata';
      academicEvents = parsed.exams.map((ex) => {
        const parts = getLocalDateParts(new Date(ex.startUtc), tz);
        return {
          ownerId,
          id: ex.id,
          type: 'exam',
          title: ex.label,
          startDate: parts.dateLocal,
          endDate: parts.dateLocal,
          allDay: false,
          courseId: ex.courseId,
          startTimeLocal: parts.timeLocal,
          room: ex.room,
          mapsQuery: ex.mapsQuery,
          source: 'manual',
          confidence: 'high',
          confirmed: true,
          calendarEventId: ex.calendarEventId,
          isSample: ex.isSample ?? false,
          schemaVersion: SCHEMA_VERSION,
        };
      });
    }

    // Migrate legacy cached task timestamp keys (firstSeenAtUtc/openedAtUtc/lastSyncedAtUtc)
    const tasks: TaskItem[] = Array.isArray(parsed.tasks)
      ? parsed.tasks.map((rawTask) => {
          const legacy = rawTask as TaskItem & {
            firstSeenAtUtc?: string | null;
            openedAtUtc?: string | null;
            lastSyncedAtUtc?: string | null;
          };
          const { firstSeenAtUtc, openedAtUtc, lastSyncedAtUtc, ...rest } = legacy;
          return {
            ...rest,
            firstSeenAt: rest.firstSeenAt ?? firstSeenAtUtc ?? null,
            openedAt: rest.openedAt ?? openedAtUtc ?? null,
            lastSyncedAt: rest.lastSyncedAt ?? lastSyncedAtUtc ?? null,
            archived: rest.archived ?? false,
            isSample: rest.isSample ?? false,
          };
        })
      : fallback.tasks;

    // D4: Migrate any legacy academicTerm.holidays[] / examWeeks[] into unified academicEvents
    const termMigration = migrateLegacyAcademicTermToEvents(
      (parsed.academicTerm ?? fallback.academicTerm) as LegacyAcademicTermInput,
      academicEvents,
      ownerId,
      fallback.academicTerm
    );

    return {
      ...fallback,
      ...parsed,
      academicTerm: termMigration.academicTerm,
      profile: {
        ...fallback.profile,
        ...(parsed.profile ?? {}),
        calendarLayers: {
          ...DEFAULT_CALENDAR_LAYER_PREFS,
          ...(parsed.profile?.calendarLayers ?? {}),
        },
      },
      academicEvents: termMigration.academicEvents,
      dayOrderOverrides: Array.isArray(parsed.dayOrderOverrides) ? parsed.dayOrderOverrides : [],
      workoutLogs: Array.isArray(parsed.workoutLogs) ? parsed.workoutLogs : [],
      habits: Array.isArray(parsed.habits) ? parsed.habits : fallback.habits,
      commandHistory: Array.isArray(parsed.commandHistory) ? parsed.commandHistory.slice(0, 50) : [],
      tasks,
    };
  } catch {
    return createInitialSnapshot(ownerId);
  }
}

interface CadenceContextValue {
  user: User | null;
  hasGoogleToken: boolean;
  tokenExpiredNotice: boolean;
  isSigningIn: boolean;
  isOnline: boolean;
  profile: UserProfile;
  academicTerm: AcademicTerm;
  academicEvents: AcademicEvent[];
  dayOrderOverrides: DayOrderOverride[];
  courses: Course[];
  attendanceLogs: AttendanceLog[];
  tasks: TaskItem[];
  messSchedule: MessSchedule;
  gymDays: GymDay[];
  workoutLogs: WorkoutLog[];
  payments: PaymentItem[];
  paymentReviewQueue: PaymentReviewItem[];
  recurringDues: RecurringDue[];
  dailyMetrics: DailyMetric[];
  habits: DailyHabit[];
  calendarEvents: GoogleCalendarEvent[];
  emailDigest: CollegeEmailDigestItem[];
  classroomCourses: ClassroomCourseSummary[];
  pendingShortcutExtracts: PendingShortcutExtract[];
  syncStatus: SyncStatusMap;
  toastMessage: string | null;
  toastUndoEntryId: string | null;
  showToast: (msg: string, opts?: { undoEntryId?: string }) => void;
  dismissToast: () => void;
  dismissShortcutExtract: (id: string) => Promise<void>;
  calendarConfirm: CalendarConfirmRequest | null;
  requestCalendarConfirm: (req: CalendarConfirmRequest) => void;
  closeCalendarConfirm: () => void;
  // UI/Session slices driven by Action Layer (S3b)
  activeTab: HubTab;
  subtabHint: string | undefined;
  activeRestTimer: ActiveRestTimer | null;
  activeFocusTimer: ActiveFocusTimer | null;
  activeWorkout: ActiveWorkoutSession | null;
  commandHistory: CommandHistoryEntry[];
  setActiveTabDirect: (tab: HubTab, subtab?: string) => void;
  clearRestTimer: () => void;
  clearFocusTimer: () => void;
  recordCommandHistory: (entry: CommandHistoryEntry) => void;
  markCommandHistoryUndone: (entryId: string) => void;
  // Auth & Workspace
  signInWithGoogle: () => Promise<void>;
  signOutUser: () => Promise<void>;
  syncGoogleWorkspace: () => Promise<void>;
  getServerAuthHeaders: () => Promise<Record<string, string>>;
  // Mutations
  updateProfile: (patch: Partial<UserProfile>) => Promise<void>;
  updateAcademicTerm: (patch: Partial<AcademicTerm>) => Promise<void>;
  saveAcademicEvent: (event: AcademicEvent) => Promise<void>;
  deleteAcademicEvent: (eventId: string) => Promise<void>;
  saveDayOrderOverride: (override: DayOrderOverride) => Promise<void>;
  deleteDayOrderOverride: (dateLocal: string) => Promise<void>;
  saveCourse: (course: Course) => Promise<void>;
  deleteCourse: (courseId: string) => Promise<void>;
  setAttendanceStatus: (courseId: string, blockId: string, dateLocal: string, status: AttendanceStatus | null) => Promise<void>;
  saveTask: (task: TaskItem) => Promise<void>;
  deleteTask: (taskId: string) => Promise<void>;
  markTaskOpened: (taskId: string) => Promise<void>;
  saveMessSchedule: (mess: MessSchedule) => Promise<void>;
  saveGymDay: (day: GymDay) => Promise<void>;
  saveWorkoutLog: (log: WorkoutLog) => Promise<void>;
  deleteWorkoutLog: (logId: string) => Promise<void>;
  savePayment: (payment: PaymentItem) => Promise<void>;
  deletePayment: (paymentId: string) => Promise<void>;
  addPaymentReviewItem: (item: PaymentReviewItem) => void;
  approvePaymentReviewItem: (id: string) => Promise<void>;
  dismissPaymentReviewItem: (id: string) => void;
  saveRecurringDue: (due: RecurringDue) => Promise<void>;
  deleteRecurringDue: (dueId: string) => Promise<void>;
  saveDailyMetric: (metric: Partial<DailyMetric> & { dateLocal: string; source: DailyMetric['source'] }) => Promise<void>;
  saveHabit: (habit: DailyHabit) => Promise<void>;
  toggleHabitCompletion: (habitId: string, dateLocal: string) => Promise<void>;
  setAllHabitsForDate: (dateLocal: string, completed: boolean) => Promise<void>;
  deleteHabit: (habitId: string) => Promise<void>;
  markEmailOpened: (emailId: string) => void;
  linkCalendarEventToCourse: (eventId: string, courseId: string) => void;
  navigateTo: (tab: HubTab, subtab?: string) => Promise<void>;
  setLayer: (layer: keyof CalendarLayerPrefs, enabled: boolean) => Promise<void>;
  startRestTimer: (seconds: number, label?: string) => Promise<void>;
  startFocusTimer: (minutes: number, label?: string) => Promise<void>;
  skipMeal: (dateLocal: string, mealType?: MealType) => Promise<void>;
  logWater: (input: { liters?: number; ml?: number; dateLocal?: string }) => Promise<void>;
  logProtein: (grams: number, dateLocal?: string) => Promise<void>;
  startWorkout: (input?: { dayOfWeek?: number; focusTitle?: string; exercises?: WorkoutLogExercise[] }) => Promise<void>;
  updateActiveWorkout: (updater: (prev: ActiveWorkoutSession | null) => ActiveWorkoutSession | null) => void;
  logWorkoutSet: (input: {
    exerciseId?: string;
    exerciseName?: string;
    reps: string | number;
    weightKg: number;
    unit?: 'kg' | 'lb';
    sets?: number;
  }) => Promise<void>;
  finishWorkout: (input?: {
    durationMinutes?: number;
    notes?: string;
    dateLocal?: string;
    exercises?: WorkoutLogExercise[];
    focusTitle?: string;
    dayOfWeek?: number;
  }) => Promise<void>;
  // Cadence Secondary Calendar (B3, W3)
  scheduleCadenceAlert: (params: {
    targetKind: 'task' | 'exam' | 'due' | 'mess_all';
    targetId?: string;
    summary: string;
    description?: string;
    location?: string;
    startUtc: string;
    durationMinutes?: number;
    popupMinutesBefore?: number;
    recurrenceRule?: string[];
  }) => void;
  removeCadenceAlert: (params: {
    targetKind: 'task' | 'exam' | 'due';
    targetId: string;
    calendarEventId: string;
    summary: string;
  }) => void;
  // Data lifecycle (L10, S5, S7)
  loadSampleWeek: () => Promise<void>;
  clearSampleData: () => Promise<void>;
  exportJsonBackup: () => CadenceBackupPayload;
  importJsonBackup: (payload: unknown) => Promise<{ ok: boolean; error?: string }>;
  deleteAllUserData: (alsoDeleteCadenceCalendar: boolean) => Promise<void>;
  // S3a / S3b: Typed Action Layer & 20-item Undo Stack
  dispatchAction: <K extends ActionName>(name: K, input: ActionInputMap[K]) => Promise<ActionDispatchResult>;
  undoLastAction: () => Promise<UndoResult>;
  undoActionById: (undoEntryId: string) => Promise<UndoResult>;
  undoStack: UndoEntrySummary[];
  canUndo: boolean;
  getStateSnapshot: () => CadenceStateSnapshot;
}

const CadenceContext = createContext<CadenceContextValue | null>(null);

export const CadenceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const localClientId = useMemo(() => getOrCreateLocalClientId(), []);
  const initial = useMemo(() => loadLocalSnapshot(localClientId), [localClientId]);

  const [user, setUser] = useState<User | null>(null);
  const [hasGoogleToken, setHasGoogleToken] = useState(false);
  const [tokenExpiredNotice, setTokenExpiredNotice] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  const [profile, setProfile] = useState<UserProfile>(initial.profile);
  const [academicTerm, setAcademicTerm] = useState<AcademicTerm>(initial.academicTerm);
  const [academicEvents, setAcademicEvents] = useState<AcademicEvent[]>(initial.academicEvents);
  const [dayOrderOverrides, setDayOrderOverrides] = useState<DayOrderOverride[]>(initial.dayOrderOverrides);
  const [courses, setCourses] = useState<Course[]>(initial.courses);
  const [attendanceLogs, setAttendanceLogs] = useState<AttendanceLog[]>(initial.attendanceLogs);
  const [tasks, setTasks] = useState<TaskItem[]>(initial.tasks);
  const [messSchedule, setMessSchedule] = useState<MessSchedule>(initial.messSchedule);
  const [gymDays, setGymDays] = useState<GymDay[]>(initial.gymDays);
  const [workoutLogs, setWorkoutLogs] = useState<WorkoutLog[]>(initial.workoutLogs);
  const [payments, setPayments] = useState<PaymentItem[]>(initial.payments);
  const [paymentReviewQueue, setPaymentReviewQueue] = useState<PaymentReviewItem[]>(initial.paymentReviewQueue);
  const [recurringDues, setRecurringDues] = useState<RecurringDue[]>(initial.recurringDues);
  const [dailyMetrics, setDailyMetrics] = useState<DailyMetric[]>(initial.dailyMetrics);
  const [habits, setHabits] = useState<DailyHabit[]>(initial.habits);
  const [calendarEvents, setCalendarEvents] = useState<GoogleCalendarEvent[]>(initial.calendarEvents);
  const [emailDigest, setEmailDigest] = useState<CollegeEmailDigestItem[]>(initial.emailDigest);
  const [classroomCourses, setClassroomCourses] = useState<ClassroomCourseSummary[]>(initial.classroomCourses);
  const [pendingShortcutExtracts, setPendingShortcutExtracts] = useState<PendingShortcutExtract[]>([]);

  const [syncStatus, setSyncStatus] = useState<SyncStatusMap>({
    calendar: { state: 'disconnected' },
    classroom: { state: 'disconnected' },
    gmail: { state: 'disconnected' },
  });

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastUndoEntryId, setToastUndoEntryId] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [calendarConfirm, setCalendarConfirm] = useState<CalendarConfirmRequest | null>(null);
  const undoStackRef = useRef<ActionUndoStack>(new ActionUndoStack());
  const [undoStack, setUndoStack] = useState<UndoEntrySummary[]>([]);

  // S3b UI/Session state slices managed by Action Layer
  const [activeTab, setActiveTab] = useState<HubTab>(() => {
    try {
      const raw = localStorage.getItem('cadence_last_nav_v1');
      if (raw) {
        const parsed = JSON.parse(raw) as { tab?: string };
        if (
          parsed.tab === 'today' ||
          parsed.tab === 'timetable' ||
          parsed.tab === 'tasks' ||
          parsed.tab === 'gym_mess' ||
          parsed.tab === 'life'
        ) {
          return parsed.tab;
        }
      }
    } catch {}
    return 'today';
  });
  const [subtabHint, setSubtabHint] = useState<string | undefined>(() => {
    try {
      const raw = localStorage.getItem('cadence_last_nav_v1');
      if (raw) {
        const parsed = JSON.parse(raw) as { subtab?: string };
        return typeof parsed.subtab === 'string' ? parsed.subtab : undefined;
      }
    } catch {}
    return undefined;
  });
  const [activeRestTimer, setActiveRestTimer] = useState<ActiveRestTimer | null>(null);
  const [activeFocusTimer, setActiveFocusTimer] = useState<ActiveFocusTimer | null>(null);
  const [activeWorkout, setActiveWorkout] = useState<ActiveWorkoutSession | null>(null);
  const [commandHistory, setCommandHistory] = useState<CommandHistoryEntry[]>(initial.commandHistory ?? []);

  const ownerId = user?.uid ?? localClientId;

  const stateRef = useRef<CadenceStateSnapshot>({
    ownerId,
    profile,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    courses,
    attendanceLogs,
    tasks,
    messSchedule,
    gymDays,
    workoutLogs,
    payments,
    paymentReviewQueue,
    recurringDues,
    dailyMetrics,
    habits,
    calendarEvents,
    emailDigest,
    activeTab,
    subtabHint,
    activeRestTimer,
    activeFocusTimer,
    activeWorkout,
    commandHistory,
  });
  stateRef.current = {
    ownerId,
    profile,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    courses,
    attendanceLogs,
    tasks,
    messSchedule,
    gymDays,
    workoutLogs,
    payments,
    paymentReviewQueue,
    recurringDues,
    dailyMetrics,
    habits,
    calendarEvents,
    emailDigest,
    activeTab,
    subtabHint,
    activeRestTimer,
    activeFocusTimer,
    activeWorkout,
    commandHistory,
  };

  const applyStatePatch = useCallback((patch: Partial<CadenceStateSnapshot>) => {
    stateRef.current = { ...stateRef.current, ...patch };
    if (patch.profile !== undefined) setProfile(patch.profile);
    if (patch.academicTerm !== undefined) setAcademicTerm(patch.academicTerm);
    if (patch.academicEvents !== undefined) setAcademicEvents(patch.academicEvents);
    if (patch.dayOrderOverrides !== undefined) setDayOrderOverrides(patch.dayOrderOverrides);
    if (patch.courses !== undefined) setCourses(patch.courses);
    if (patch.attendanceLogs !== undefined) setAttendanceLogs(patch.attendanceLogs);
    if (patch.tasks !== undefined) setTasks(patch.tasks);
    if (patch.messSchedule !== undefined) setMessSchedule(patch.messSchedule);
    if (patch.gymDays !== undefined) setGymDays(patch.gymDays);
    if (patch.workoutLogs !== undefined) setWorkoutLogs(patch.workoutLogs);
    if (patch.payments !== undefined) setPayments(patch.payments);
    if (patch.paymentReviewQueue !== undefined) setPaymentReviewQueue(patch.paymentReviewQueue);
    if (patch.recurringDues !== undefined) setRecurringDues(patch.recurringDues);
    if (patch.dailyMetrics !== undefined) setDailyMetrics(patch.dailyMetrics);
    if (patch.habits !== undefined) setHabits(patch.habits);
    if (patch.calendarEvents !== undefined) setCalendarEvents(patch.calendarEvents);
    if (patch.emailDigest !== undefined) setEmailDigest(patch.emailDigest);
    if (patch.activeTab !== undefined) {
      setActiveTab(patch.activeTab);
      try {
        localStorage.setItem(
          'cadence_last_nav_v1',
          JSON.stringify({ tab: patch.activeTab, subtab: patch.subtabHint })
        );
      } catch {}
    }
    if ('subtabHint' in patch) setSubtabHint(patch.subtabHint);
    if ('activeRestTimer' in patch) setActiveRestTimer(patch.activeRestTimer ?? null);
    if ('activeFocusTimer' in patch) setActiveFocusTimer(patch.activeFocusTimer ?? null);
    if ('activeWorkout' in patch) setActiveWorkout(patch.activeWorkout ?? null);
    if (patch.commandHistory !== undefined) setCommandHistory(patch.commandHistory);
  }, []);

  const showToast = useCallback((msg: string, opts?: { undoEntryId?: string }) => {
    setToastMessage(msg);
    setToastUndoEntryId(opts?.undoEntryId ?? null);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      setToastUndoEntryId(null);
    }, opts?.undoEntryId ? 6500 : 4000);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToastMessage(null);
    setToastUndoEntryId(null);
  }, []);

  // Theme application (Adaptive Light/Dark + Tailwind v4 .dark class)
  useEffect(() => {
    const applyTheme = () => {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const shouldDark = profile.theme === 'dark' || (profile.theme === 'system' && prefersDark);
      document.documentElement.classList.toggle('dark', shouldDark);
    };
    applyTheme();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', applyTheme);
    return () => mq.removeEventListener('change', applyTheme);
  }, [profile.theme]);

  // Online/offline listeners
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Persist local snapshot offline cache so Today renders immediately even offline (P4).
  // Skip the initial render since we just hydrated from localStorage, avoiding a redundant main-thread JSON write on boot.
  const hasHydratedSnapshotRef = useRef(false);
  useEffect(() => {
    if (!hasHydratedSnapshotRef.current) {
      hasHydratedSnapshotRef.current = true;
      return;
    }
    try {
      const snap: PersistedLocalSnapshot = {
        schemaVersion: SCHEMA_VERSION,
        profile,
        academicTerm,
        academicEvents,
        dayOrderOverrides,
        courses,
        attendanceLogs,
        tasks,
        messSchedule,
        gymDays,
        workoutLogs,
        payments,
        paymentReviewQueue,
        recurringDues,
        dailyMetrics,
        habits,
        calendarEvents,
        emailDigest,
        classroomCourses,
        commandHistory,
      };
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(snap));
    } catch {
      // Ignore storage quota issues
    }
  }, [
    profile,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    courses,
    attendanceLogs,
    tasks,
    messSchedule,
    gymDays,
    workoutLogs,
    payments,
    paymentReviewQueue,
    recurringDues,
    dailyMetrics,
    habits,
    calendarEvents,
    emailDigest,
    classroomCourses,
    commandHistory,
  ]);

  // Firebase Auth listener (deferred until after first paint so vendor-firebase never blocks Today render)
  useEffect(() => {
    let active = true;
    let unsubAuth: (() => void) | null = null;
    let idleHandle: number | null = null;
    let timerHandle: number | null = null;

    const bootAuth = () => {
      if (!active) return;
      void loadFirebaseRuntime()
        .then(({ fb }) => {
          if (!active) return;
          unsubAuth = fb.initAuth((authUser, token) => {
            setUser(authUser);
            setHasGoogleToken(Boolean(token));
            if (authUser && !token) {
              setTokenExpiredNotice(true);
            } else {
              setTokenExpiredNotice(false);
            }
          });
        })
        .catch(() => {
          // Offline / restricted environment — continue with local-first snapshot
        });
    };

    const win = typeof window !== 'undefined' ? (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    }) : null;

    if (win?.requestIdleCallback) {
      idleHandle = win.requestIdleCallback(bootAuth, { timeout: 500 });
    } else if (typeof window !== 'undefined') {
      timerHandle = window.setTimeout(bootAuth, 200);
    }

    return () => {
      active = false;
      if (idleHandle !== null && win?.cancelIdleCallback) win.cancelIdleCallback(idleHandle);
      if (timerHandle !== null && typeof window !== 'undefined') window.clearTimeout(timerHandle);
      unsubAuth?.();
    };
  }, []);

  // Helper to safely mirror writes to Firestore when authenticated & Firestore is reachable
  const writeFirestoreDoc = useCallback(
    async (colPath: string, docId: string, data: Record<string, unknown>) => {
      if (!user) return;
      const { fb, fs } = await loadFirebaseRuntime();
      if (!fb.isFirestoreAvailable) return;
      const fullPath = `users/${user.uid}/${colPath}/${docId}`;
      const cleaned: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(data)) {
        if (v !== undefined) cleaned[k] = v;
      }
      try {
        await fs.setDoc(fs.doc(fb.db, 'users', user.uid, colPath, docId), {
          ...cleaned,
          ownerId: user.uid,
          schemaVersion: SCHEMA_VERSION,
        });
      } catch (err) {
        fb.handleFirestoreError(err, fb.OperationType.WRITE, fullPath, true);
      }
    },
    [user]
  );

  const deleteFirestoreDoc = useCallback(
    async (colPath: string, docId: string) => {
      if (!user) return;
      const { fb, fs } = await loadFirebaseRuntime();
      if (!fb.isFirestoreAvailable) return;
      const fullPath = `users/${user.uid}/${colPath}/${docId}`;
      try {
        await fs.deleteDoc(fs.doc(fb.db, 'users', user.uid, colPath, docId));
      } catch (err) {
        fb.handleFirestoreError(err, fb.OperationType.DELETE, fullPath, true);
      }
    },
    [user]
  );

  // Scoped, bounded Firestore listeners deferred until after first paint (requestIdleCallback)
  // One listener per collection max; bounded queries keep cold-open reads well under 150.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const unsubs: Array<() => void> = [];
    const uid = user.uid;
    let initialSnapshotReads = 0;

    const attachListeners = () => {
      if (cancelled) return;
      void loadFirebaseRuntime().then(({ fb, fs }) => {
        if (cancelled || !fb.isFirestoreAvailable) return;

        const watchQuery = <T,>(
          colName: string,
          q: Query<DocumentData>,
          setter: React.Dispatch<React.SetStateAction<T[]>>
        ) => {
          let firstBatch = true;
          const unsub = fs.onSnapshot(
            q,
            (snap) => {
              if (firstBatch) {
                firstBatch = false;
                if (!snap.metadata.fromCache) {
                  initialSnapshotReads += snap.size;
                  (window as Window & { __cadenceColdOpenReads?: number }).__cadenceColdOpenReads =
                    initialSnapshotReads;
                }
              }
              if (!snap.empty) {
                setter(snap.docs.map((d) => d.data() as T));
              }
            },
            (err) => {
              fb.handleFirestoreError(err, fb.OperationType.LIST, `users/${uid}/${colName}`, true);
            }
          );
          unsubs.push(unsub);
        };

        const col = (name: string) => fs.collection(fb.db, 'users', uid, name);

        watchQuery<AcademicEvent>('academicEvents', fs.query(col('academicEvents'), fs.limit(120)), setAcademicEvents);
        watchQuery<DayOrderOverride>('dayOrderOverrides', fs.query(col('dayOrderOverrides'), fs.limit(40)), setDayOrderOverrides);
        watchQuery<Course>('courses', fs.query(col('courses'), fs.limit(30)), setCourses);
        watchQuery<AttendanceLog>(
          'attendanceLogs',
          fs.query(col('attendanceLogs'), fs.where('dateLocal', '>=', academicTerm.semesterStartDate)),
          setAttendanceLogs
        );
        watchQuery<TaskItem>('tasks', fs.query(col('tasks'), fs.limit(120)), setTasks);
        watchQuery<GymDay>('gymDays', fs.query(col('gymDays'), fs.limit(10)), setGymDays);
        watchQuery<WorkoutLog>(
          'workoutLogs',
          fs.query(col('workoutLogs'), fs.orderBy('dateLocal', 'desc'), fs.limit(45)),
          setWorkoutLogs
        );
        watchQuery<PaymentItem>(
          'payments',
          fs.query(col('payments'), fs.orderBy('timestampUtc', 'desc'), fs.limit(60)),
          setPayments
        );
        watchQuery<RecurringDue>('recurringDues', fs.query(col('recurringDues'), fs.limit(30)), setRecurringDues);
        watchQuery<DailyMetric>(
          'dailyMetrics',
          fs.query(col('dailyMetrics'), fs.orderBy('dateLocal', 'desc'), fs.limit(30)),
          setDailyMetrics
        );
        watchQuery<DailyHabit>('habits', fs.query(col('habits'), fs.limit(30)), setHabits);
      });
    };

    // Defer network/IndexedDB listener attachment until after first paint
    let idleHandle: number | null = null;
    let timerHandle: number | null = null;
    const win = typeof window !== 'undefined' ? (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    }) : null;

    if (win?.requestIdleCallback) {
      idleHandle = win.requestIdleCallback(attachListeners, { timeout: 250 });
    } else if (typeof window !== 'undefined') {
      timerHandle = window.setTimeout(attachListeners, 120);
    }

    return () => {
      cancelled = true;
      if (idleHandle !== null && win?.cancelIdleCallback) win.cancelIdleCallback(idleHandle);
      if (timerHandle !== null && typeof window !== 'undefined') window.clearTimeout(timerHandle);
      unsubs.forEach((u) => u());
    };
  }, [academicTerm.semesterStartDate, user]);

  const getServerAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Cadence-Client-Id': localClientId,
    };
    const { fb } = await loadFirebaseRuntime();
    const idToken = await fb.getFirebaseIdToken();
    if (idToken) {
      headers['X-Firebase-Id-Token'] = idToken;
      headers['Authorization'] = `Bearer ${idToken}`;
    }
    return headers;
  }, [localClientId]);

  // Pull any pending iOS Shortcuts /api/health payloads on boot/online
  const pullPendingShortcutsHealth = useCallback(async () => {
    if (!isOnline) return;
    try {
      const headers = await getServerAuthHeaders();
      const res = await fetch('/api/health/pending', { headers });
      if (!res.ok) return;
      const data = (await res.json()) as {
        entries?: Array<{
          id: string;
          dateLocal: string;
          steps?: number;
          activeCaloriesKcal?: number;
          sleepHours?: number;
          restingHeartRateBpm?: number;
          waterLiters?: number;
          proteinGrams?: number;
          receivedAtUtc: string;
        }>;
      };
      const entries = data.entries ?? [];
      if (entries.length === 0) return;

      setDailyMetrics((prev) => {
        const next = [...prev];
        for (const e of entries) {
          const idx = next.findIndex((m) => m.dateLocal === e.dateLocal);
          const merged = mergeDailyMetricPayload(idx >= 0 ? next[idx] : undefined, e, {
            ownerId,
            dateLocal: e.dateLocal,
            nowIso: e.receivedAtUtc,
            source: 'ios_shortcut',
          });
          if (idx >= 0) next[idx] = merged;
          else next.push(merged);
          void writeFirestoreDoc('dailyMetrics', merged.dateLocal, merged as unknown as Record<string, unknown>);
        }
        return next;
      });

      await fetch('/api/health/ack', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ids: entries.map((e) => e.id) }),
      });
      showToast(`Synced ${entries.length} Apple Health update(s) from iOS Shortcut.`);
    } catch {
      // Quietly retry next time
    }
  }, [getServerAuthHeaders, isOnline, ownerId, showToast, writeFirestoreDoc]);

  // Spike (b): Pull any pending iOS Shortcut /api/ai/extract tasks straight into the installed PWA
  const pullPendingShortcutsExtracts = useCallback(async () => {
    if (!isOnline) return;
    try {
      const headers = await getServerAuthHeaders();
      const res = await fetch('/api/extract/pending', { headers });
      if (!res.ok) return;
      const data = (await res.json()) as { entries?: PendingShortcutExtract[] };
      const entries = (data.entries ?? []).filter((e) => Array.isArray(e.tasks) && e.tasks.length > 0);
      setPendingShortcutExtracts(entries);
    } catch {
      // Quietly retry on next focus/online
    }
  }, [getServerAuthHeaders, isOnline]);

  const dismissShortcutExtract = useCallback(
    async (id: string) => {
      setPendingShortcutExtracts((prev) => prev.filter((e) => e.id !== id));
      try {
        const headers = await getServerAuthHeaders();
        await fetch('/api/extract/ack', {
          method: 'POST',
          headers,
          body: JSON.stringify({ ids: [id] }),
        });
      } catch {
        // Best-effort ack
      }
    },
    [getServerAuthHeaders]
  );

  useEffect(() => {
    if (!user || (typeof document !== 'undefined' && document.hidden)) return;
    const timer = window.setTimeout(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void pullPendingShortcutsHealth();
        void pullPendingShortcutsExtracts();
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [pullPendingShortcutsExtracts, pullPendingShortcutsHealth, user]);

  // Browser-direct Google Workspace Sync (S3, P4, P5)
  const syncGoogleWorkspace = useCallback(async () => {
    const token = getLoadedAccessToken();
    if (!token) {
      setHasGoogleToken(false);
      setTokenExpiredNotice(Boolean(user));
      setSyncStatus({
        calendar: { state: 'disconnected' },
        classroom: { state: 'disconnected' },
        gmail: { state: 'disconnected' },
      });
      return;
    }

    setSyncStatus({
      calendar: { state: 'syncing' },
      classroom: { state: 'syncing' },
      gmail: { state: 'syncing' },
    });

    const nowIso = new Date().toISOString();

    const [calRes, clsRes, gmailRes] = await Promise.allSettled([
      fetchPrimaryCalendarEvents(token, 7),
      fetchClassroomSync(token, ownerId, tasks, profile.timeZone),
      fetchWhitelistedGmailDigest(token, profile.collegeSenderWhitelist, profile.bankAlertEnabled, emailDigest),
    ]);

    let anyAuthExpired = false;

    if (calRes.status === 'fulfilled') {
      setCalendarEvents(calRes.value);
      setSyncStatus((s) => ({ ...s, calendar: { state: 'ok', lastSyncedAtUtc: nowIso } }));
    } else {
      if (calRes.reason instanceof WorkspaceAuthError && calRes.reason.status === 401) anyAuthExpired = true;
      setSyncStatus((s) => ({
        ...s,
        calendar: { state: 'error', errorMessage: calRes.reason?.message || 'Calendar sync failed' },
      }));
    }

    if (clsRes.status === 'fulfilled') {
      setClassroomCourses(clsRes.value.classroomCourses);
      // Merge non-destructively with existing non-classroom tasks
      setTasks((prev) => {
        const byExt = new Map(clsRes.value.mergedTasks.map((t) => [t.externalId!, t]));
        const kept = prev.filter((t) => !t.externalId || !byExt.has(t.externalId));
        return [...kept, ...clsRes.value.mergedTasks];
      });
      for (const t of clsRes.value.mergedTasks) {
        void writeFirestoreDoc('tasks', t.id, t as unknown as Record<string, unknown>);
      }
      setSyncStatus((s) => ({ ...s, classroom: { state: 'ok', lastSyncedAtUtc: nowIso } }));
    } else {
      if (clsRes.reason instanceof WorkspaceAuthError && clsRes.reason.status === 401) anyAuthExpired = true;
      setSyncStatus((s) => ({
        ...s,
        classroom: { state: 'error', errorMessage: clsRes.reason?.message || 'Classroom sync failed' },
      }));
    }

    if (gmailRes.status === 'fulfilled') {
      setEmailDigest(gmailRes.value);
      setSyncStatus((s) => ({ ...s, gmail: { state: 'ok', lastSyncedAtUtc: nowIso } }));
    } else {
      if (gmailRes.reason instanceof WorkspaceAuthError && gmailRes.reason.status === 401) anyAuthExpired = true;
      setSyncStatus((s) => ({
        ...s,
        gmail: { state: 'error', errorMessage: gmailRes.reason?.message || 'Gmail sync failed' },
      }));
    }

    if (anyAuthExpired) {
      const { fb } = await loadFirebaseRuntime();
      fb.clearAccessToken();
      setHasGoogleToken(false);
      setTokenExpiredNotice(true);
    }
  }, [emailDigest, ownerId, profile.bankAlertEnabled, profile.collegeSenderWhitelist, profile.timeZone, tasks, user, writeFirestoreDoc]);

  const signInWithGoogle = useCallback(async () => {
    setIsSigningIn(true);
    try {
      const { fb } = await loadFirebaseRuntime();
      const res = await fb.googleSignIn();
      setUser(res.user);
      setHasGoogleToken(true);
      setTokenExpiredNotice(false);
      showToast(`Connected as ${res.user.email ?? 'Google Account'}`);
      // Kick off immediate sync with fresh token
      setTimeout(() => {
        void syncGoogleWorkspace();
      }, 150);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Google sign-in cancelled or failed.');
    } finally {
      setIsSigningIn(false);
    }
  }, [showToast, syncGoogleWorkspace]);

  const signOutUser = useCallback(async () => {
    const { fb } = await loadFirebaseRuntime();
    await fb.logout();
    setUser(null);
    setHasGoogleToken(false);
    setTokenExpiredNotice(false);
    setSyncStatus({
      calendar: { state: 'disconnected' },
      classroom: { state: 'disconnected' },
      gmail: { state: 'disconnected' },
    });
    showToast('Signed out of Google.');
  }, [showToast]);

  // ---------------- S3a Typed Action Dispatcher & Routed Mutations ----------------
  const persistHabitsBatch = useCallback(
    async (updatedList: DailyHabit[]) => {
      if (!user || updatedList.length === 0) return;
      const { fb, fs } = await loadFirebaseRuntime();
      if (!fb.isFirestoreAvailable) return;
      try {
        const batch = fs.writeBatch(fb.db);
        for (const h of updatedList) {
          batch.set(fs.doc(fb.db, 'users', user.uid, 'habits', h.id), {
            ...h,
            ownerId: user.uid,
            schemaVersion: SCHEMA_VERSION,
          });
        }
        await batch.commit();
      } catch (err) {
        fb.handleFirestoreError(err, fb.OperationType.WRITE, `users/${user.uid}/habits`, true);
      }
    },
    [user]
  );

  const writeDocRef = useRef(writeFirestoreDoc);
  writeDocRef.current = writeFirestoreDoc;
  const deleteDocRef = useRef(deleteFirestoreDoc);
  deleteDocRef.current = deleteFirestoreDoc;
  const persistHabitsBatchRef = useRef(persistHabitsBatch);
  persistHabitsBatchRef.current = persistHabitsBatch;

  const actionDispatcher = useMemo(
    () =>
      createActionDispatcher(
        {
          getState: () => stateRef.current,
          applyPatch: applyStatePatch,
          persistDoc: (col, id, data) => writeDocRef.current(col, id, data),
          deleteDoc: (col, id) => deleteDocRef.current(col, id),
          persistHabitsBatch: (list) => persistHabitsBatchRef.current(list),
        },
        undoStackRef.current,
        () => setUndoStack(undoStackRef.current.listSummaries())
      ),
    [applyStatePatch]
  );

  const dispatchAction = useCallback(
    <K extends ActionName>(name: K, input: ActionInputMap[K]) => actionDispatcher.dispatch(name, input),
    [actionDispatcher]
  );

  const undoLastAction = useCallback(() => actionDispatcher.undoLast(), [actionDispatcher]);
  const undoActionById = useCallback(
    (undoEntryId: string) => actionDispatcher.undoById(undoEntryId),
    [actionDispatcher]
  );

  const getStateSnapshot = useCallback((): CadenceStateSnapshot => stateRef.current, []);

  const setActiveTabDirect = useCallback((tab: HubTab, subtab?: string) => {
    setActiveTab(tab);
    setSubtabHint(subtab);
    stateRef.current = { ...stateRef.current, activeTab: tab, subtabHint: subtab };
    try {
      localStorage.setItem('cadence_last_nav_v1', JSON.stringify({ tab, subtab }));
    } catch {}
  }, []);

  const clearRestTimer = useCallback(() => {
    setActiveRestTimer(null);
    stateRef.current = { ...stateRef.current, activeRestTimer: null };
  }, []);

  const clearFocusTimer = useCallback(() => {
    setActiveFocusTimer(null);
    stateRef.current = { ...stateRef.current, activeFocusTimer: null };
  }, []);

  const recordCommandHistory = useCallback(
    (entry: CommandHistoryEntry) => {
      setCommandHistory((prev) => {
        const next = [entry, ...prev.filter((e) => e.id !== entry.id)].slice(0, 50);
        stateRef.current = { ...stateRef.current, commandHistory: next };
        void writeDocRef.current('settings', 'commandHistory', {
          entries: next,
          updatedAtUtc: new Date().toISOString(),
        });
        return next;
      });
    },
    []
  );

  const markCommandHistoryUndone = useCallback((entryId: string) => {
    setCommandHistory((prev) => {
      const next = prev.map((e) => (e.id === entryId ? { ...e, undone: true } : e));
      stateRef.current = { ...stateRef.current, commandHistory: next };
      void writeDocRef.current('settings', 'commandHistory', {
        entries: next,
        updatedAtUtc: new Date().toISOString(),
      });
      return next;
    });
  }, []);

  const updateProfile = useCallback(
    async (patch: Partial<UserProfile>) => {
      await dispatchAction('profile.update', { patch });
    },
    [dispatchAction]
  );

  const updateAcademicTerm = useCallback(
    async (patch: Partial<AcademicTerm>) => {
      await dispatchAction('academicTerm.update', { patch });
    },
    [dispatchAction]
  );

  const saveCourse = useCallback(
    async (course: Course) => {
      await dispatchAction('course.save', { course });
    },
    [dispatchAction]
  );

  const deleteCourse = useCallback(
    async (courseId: string) => {
      await dispatchAction('course.delete', { courseId });
    },
    [dispatchAction]
  );

  const setAttendanceStatus = useCallback(
    async (courseId: string, blockId: string, dateLocal: string, status: AttendanceStatus | null) => {
      await dispatchAction('attendance.setStatus', { courseId, blockId, dateLocal, status });
    },
    [dispatchAction]
  );

  const saveTask = useCallback(
    async (task: TaskItem) => {
      await dispatchAction('task.save', { task });
    },
    [dispatchAction]
  );

  const deleteTask = useCallback(
    async (taskId: string) => {
      await dispatchAction('task.delete', { taskId });
    },
    [dispatchAction]
  );

  const markTaskOpened = useCallback(
    async (taskId: string) => {
      await dispatchAction('task.markOpened', { taskId });
    },
    [dispatchAction]
  );

  const saveAcademicEvent = useCallback(
    async (event: AcademicEvent) => {
      await dispatchAction('academicEvent.save', { event });
    },
    [dispatchAction]
  );

  const deleteAcademicEvent = useCallback(
    async (eventId: string) => {
      await dispatchAction('academicEvent.delete', { eventId });
    },
    [dispatchAction]
  );

  const saveDayOrderOverride = useCallback(
    async (override: DayOrderOverride) => {
      await dispatchAction('dayOrderOverride.save', { override });
    },
    [dispatchAction]
  );

  const deleteDayOrderOverride = useCallback(
    async (dateLocal: string) => {
      await dispatchAction('dayOrderOverride.delete', { dateLocal });
    },
    [dispatchAction]
  );

  const saveWorkoutLog = useCallback(
    async (log: WorkoutLog) => {
      await dispatchAction('workoutLog.save', { log });
    },
    [dispatchAction]
  );

  const deleteWorkoutLog = useCallback(
    async (logId: string) => {
      await dispatchAction('workoutLog.delete', { logId });
    },
    [dispatchAction]
  );

  const saveMessSchedule = useCallback(
    async (mess: MessSchedule) => {
      await dispatchAction('messSchedule.save', { mess });
    },
    [dispatchAction]
  );

  const saveGymDay = useCallback(
    async (day: GymDay) => {
      await dispatchAction('gymDay.save', { day });
    },
    [dispatchAction]
  );

  const savePayment = useCallback(
    async (payment: PaymentItem) => {
      await dispatchAction('payment.save', { payment });
    },
    [dispatchAction]
  );

  const deletePayment = useCallback(
    async (paymentId: string) => {
      await dispatchAction('payment.delete', { paymentId });
    },
    [dispatchAction]
  );

  // W6: Bank/UPI Email Review Queue (never auto-posted; deduplicated against manual entries)
  const addPaymentReviewItem = useCallback(
    (item: PaymentReviewItem) => {
      void dispatchAction('paymentReview.add', { item });
    },
    [dispatchAction]
  );

  const approvePaymentReviewItem = useCallback(
    async (id: string) => {
      const target = stateRef.current.paymentReviewQueue.find((q) => q.id === id);
      if (!target) return;
      const res = await dispatchAction('paymentReview.approve', { id });
      if (res.ok) {
        showToast(`Posted ₹${target.amount} (${target.merchant}) to Everyday Spend.`);
      }
    },
    [dispatchAction, showToast]
  );

  const dismissPaymentReviewItem = useCallback(
    (id: string) => {
      void dispatchAction('paymentReview.dismiss', { id });
    },
    [dispatchAction]
  );

  const saveRecurringDue = useCallback(
    async (due: RecurringDue) => {
      await dispatchAction('recurringDue.save', { due });
    },
    [dispatchAction]
  );

  const deleteRecurringDue = useCallback(
    async (dueId: string) => {
      await dispatchAction('recurringDue.delete', { dueId });
    },
    [dispatchAction]
  );

  const saveDailyMetric = useCallback(
    async (patch: Partial<DailyMetric> & { dateLocal: string; source: DailyMetric['source'] }) => {
      await dispatchAction('dailyMetric.save', { patch });
    },
    [dispatchAction]
  );

  const saveHabit = useCallback(
    async (habit: DailyHabit) => {
      await dispatchAction('habit.save', { habit });
    },
    [dispatchAction]
  );

  const toggleHabitCompletion = useCallback(
    async (habitId: string, dateLocal: string) => {
      await dispatchAction('habit.toggle', { habitId, dateLocal });
    },
    [dispatchAction]
  );

  const setAllHabitsForDate = useCallback(
    async (dateLocal: string, completed: boolean) => {
      await dispatchAction('habit.setAllForDate', { dateLocal, completed });
    },
    [dispatchAction]
  );

  const deleteHabit = useCallback(
    async (habitId: string) => {
      await dispatchAction('habit.delete', { habitId });
    },
    [dispatchAction]
  );

  const markEmailOpened = useCallback(
    (emailId: string) => {
      void dispatchAction('email.markOpened', { emailId });
    },
    [dispatchAction]
  );

  const linkCalendarEventToCourse = useCallback(
    (eventId: string, courseId: string) => {
      void dispatchAction('calendarEvent.linkCourse', { eventId, courseId });
      showToast('Linked Google Calendar event to class.');
    },
    [dispatchAction, showToast]
  );

  const navigateTo = useCallback(
    async (tab: HubTab, subtab?: string) => {
      await dispatchAction('navigateTo', { tab, subtab });
    },
    [dispatchAction]
  );

  const setLayer = useCallback(
    async (layer: keyof CalendarLayerPrefs, enabled: boolean) => {
      await dispatchAction('setLayer', { layer, enabled });
    },
    [dispatchAction]
  );

  const startRestTimer = useCallback(
    async (seconds: number, label?: string) => {
      await dispatchAction('startRestTimer', { seconds, label });
    },
    [dispatchAction]
  );

  const startFocusTimer = useCallback(
    async (minutes: number, label?: string) => {
      await dispatchAction('startFocusTimer', { minutes, label });
    },
    [dispatchAction]
  );

  const skipMeal = useCallback(
    async (dateLocal: string, mealType?: MealType) => {
      await dispatchAction('skipMeal', { dateLocal, mealType });
    },
    [dispatchAction]
  );

  const logWater = useCallback(
    async (input: { liters?: number; ml?: number; dateLocal?: string }) => {
      await dispatchAction('logWater', input);
    },
    [dispatchAction]
  );

  const logProtein = useCallback(
    async (grams: number, dateLocal?: string) => {
      await dispatchAction('logProtein', { grams, dateLocal });
    },
    [dispatchAction]
  );

  const startWorkout = useCallback(
    async (input?: { dayOfWeek?: number; focusTitle?: string; exercises?: WorkoutLogExercise[] }) => {
      await dispatchAction('startWorkout', input ?? {});
    },
    [dispatchAction]
  );

  const updateActiveWorkout = useCallback(
    (updater: (prev: ActiveWorkoutSession | null) => ActiveWorkoutSession | null) => {
      setActiveWorkout((prev) => updater(prev));
    },
    []
  );

  const logWorkoutSet = useCallback(
    async (input: {
      exerciseId?: string;
      exerciseName?: string;
      reps: string | number;
      weightKg: number;
      unit?: 'kg' | 'lb';
      sets?: number;
    }) => {
      await dispatchAction('logWorkoutSet', input);
    },
    [dispatchAction]
  );

  const finishWorkout = useCallback(
    async (input?: {
      durationMinutes?: number;
      notes?: string;
      dateLocal?: string;
      exercises?: WorkoutLogExercise[];
      focusTitle?: string;
      dayOfWeek?: number;
    }) => {
      await dispatchAction('finishWorkout', input ?? {});
    },
    [dispatchAction]
  );

  // ---------------- Dedicated "Cadence" Calendar Alerts (Feature-Flag Gated + Routine Trust Option) ----------------
  const scheduleCadenceAlert = useCallback(
    (params: {
      targetKind: 'task' | 'exam' | 'due' | 'mess_all';
      targetId?: string;
      summary: string;
      description?: string;
      location?: string;
      startUtc: string;
      durationMinutes?: number;
      popupMinutesBefore?: number;
      recurrenceRule?: string[];
    }) => {
      if (!isGoogleCalendarWritesEnabled()) {
        showToast(
          'Google Calendar writes are currently OFF (safety flag). Enable in Life → Settings → Feature Flags when ready.'
        );
        return;
      }

      const token = getLoadedAccessToken();
      if (!token) {
        showToast('Connect Google first to create alerts on your Cadence calendar.');
        return;
      }

      // L10 guard: never write sample rows to Google Calendar
      if (params.targetKind === 'task' && params.targetId) {
        const t = tasks.find((x) => x.id === params.targetId);
        if (t?.isSample) {
          showToast(
            'Sample tasks are never written to Google Calendar. Create a real task or clear sample data first.'
          );
          return;
        }
      }

      const executeWrite = async () => {
        const calId = await ensureCadenceCalendar(token, profile.cadenceCalendarId, profile.timeZone);
        if (calId !== profile.cadenceCalendarId) {
          await updateProfile({ cadenceCalendarId: calId });
        }

        let existingEventId: string | undefined;
        if (params.targetKind === 'task' && params.targetId) {
          existingEventId = tasks.find((x) => x.id === params.targetId)?.calendarEventId;
        } else if (params.targetKind === 'exam' && params.targetId) {
          existingEventId = academicEvents.find((x) => x.id === params.targetId)?.calendarEventId;
        } else if (params.targetKind === 'due' && params.targetId) {
          existingEventId = recurringDues.find((x) => x.id === params.targetId)?.calendarEventId;
        }

        const eventId = await upsertCadenceCalendarEvent(token, calId, {
          eventId: existingEventId,
          summary: params.summary,
          description: params.description,
          location: params.location,
          startUtc: params.startUtc,
          durationMinutes: params.durationMinutes ?? 30,
          popupMinutesBefore: params.popupMinutesBefore ?? 15,
          recurrenceRule: params.recurrenceRule,
          timeZone: profile.timeZone,
        });

        if (params.targetKind === 'task' && params.targetId) {
          const t = tasks.find((x) => x.id === params.targetId);
          if (t) await saveTask({ ...t, calendarEventId: eventId });
        } else if (params.targetKind === 'exam' && params.targetId) {
          const ex = academicEvents.find((x) => x.id === params.targetId);
          if (ex) await saveAcademicEvent({ ...ex, calendarEventId: eventId });
        } else if (params.targetKind === 'due' && params.targetId) {
          const d = recurringDues.find((x) => x.id === params.targetId);
          if (d) await saveRecurringDue({ ...d, calendarEventId: eventId });
        } else if (params.targetKind === 'mess_all') {
          await saveMessSchedule({ ...messSchedule, calendarEventId: eventId });
        }

        showToast('Saved alert to your dedicated "Cadence" Google Calendar.');
      };

      const isRoutineWrite = params.targetKind === 'task' || params.targetKind === 'mess_all';
      if (isRoutineWrite && isTrustRoutineReminderWritesEnabled()) {
        void executeWrite().catch((err) => {
          showToast(err instanceof Error ? err.message : 'Calendar alert failed.');
        });
        return;
      }

      setCalendarConfirm({
        title: `Add alert to "Cadence" Google Calendar?`,
        description: `Creates "${params.summary}" on your dedicated secondary Cadence calendar (primary calendar is never modified) with a ${params.popupMinutesBefore ?? 15}-minute native iOS popup alert.`,
        actionLabel: 'Confirm & Add Alert',
        onConfirm: executeWrite,
      });
    },
    [
      academicEvents,
      messSchedule,
      profile.cadenceCalendarId,
      profile.timeZone,
      recurringDues,
      saveAcademicEvent,
      saveMessSchedule,
      saveRecurringDue,
      saveTask,
      showToast,
      tasks,
      updateProfile,
    ]
  );

  const removeCadenceAlert = useCallback(
    (params: { targetKind: 'task' | 'exam' | 'due'; targetId: string; calendarEventId: string; summary: string }) => {
      if (!isGoogleCalendarWritesEnabled()) {
        showToast(
          'Google Calendar writes are currently OFF (safety flag). Enable in Life → Settings → Feature Flags when ready.'
        );
        return;
      }
      const token = getLoadedAccessToken();
      if (!token || !profile.cadenceCalendarId) {
        showToast('Connect Google to remove alerts from your Cadence calendar.');
        return;
      }
      setCalendarConfirm({
        title: `Remove "${params.summary}" from Cadence Calendar?`,
        description: 'Deletes this reminder event from your dedicated Cadence secondary calendar.',
        actionLabel: 'Confirm Delete Alert',
        destructive: true,
        onConfirm: async () => {
          await deleteCadenceCalendarEvent(token, profile.cadenceCalendarId!, params.calendarEventId);
          if (params.targetKind === 'task') {
            const t = tasks.find((x) => x.id === params.targetId);
            if (t) await saveTask({ ...t, calendarEventId: undefined });
          } else if (params.targetKind === 'exam') {
            const e = academicEvents.find((x) => x.id === params.targetId);
            if (e) await saveAcademicEvent({ ...e, calendarEventId: undefined });
          } else if (params.targetKind === 'due') {
            const d = recurringDues.find((x) => x.id === params.targetId);
            if (d) await saveRecurringDue({ ...d, calendarEventId: undefined });
          }
          showToast('Removed reminder from Cadence Calendar.');
        },
      });
    },
    [academicEvents, profile.cadenceCalendarId, recurringDues, saveAcademicEvent, saveRecurringDue, saveTask, showToast, tasks]
  );

  // ---------------- L10: Sample Data Management ----------------
  const loadSampleWeek = useCallback(async () => {
    await dispatchAction('sampleData.loadWeek', {});
    showToast('Loaded sample college week (tagged isSample — never written to Calendar).');
  }, [dispatchAction, showToast]);

  const clearSampleData = useCallback(async () => {
    await dispatchAction('sampleData.clear', {});
    showToast('Cleared all sample data.');
  }, [dispatchAction, showToast]);

  // ---------------- S5: Schema-Versioned JSON Export & Import (Excludes Secrets) ----------------
  const exportJsonBackup = useCallback((): CadenceBackupPayload => {
    const { ownerId: _pO, ...cleanProfile } = profile;
    const { ownerId: _tO, ...cleanTerm } = academicTerm;
    return {
      schemaVersion: SCHEMA_VERSION,
      exportedAtUtc: new Date().toISOString(),
      profile: cleanProfile,
      academicTerm: cleanTerm,
      academicEvents,
      dayOrderOverrides,
      courses,
      attendanceLogs,
      tasks,
      messSchedule,
      gymDays,
      workoutLogs,
      payments,
      recurringDues,
      dailyMetrics,
      habits,
      commandHistory,
    };
  }, [academicEvents, academicTerm, attendanceLogs, commandHistory, courses, dailyMetrics, dayOrderOverrides, gymDays, habits, messSchedule, payments, profile, recurringDues, tasks, workoutLogs]);

  const importJsonBackup = useCallback(
    async (raw: unknown): Promise<{ ok: boolean; error?: string }> => {
      if (!raw || typeof raw !== 'object') return { ok: false, error: 'Invalid JSON file.' };
      const data = raw as Partial<CadenceBackupPayload>;
      if (data.schemaVersion !== SCHEMA_VERSION) {
        return {
          ok: false,
          error: `Unsupported backup schemaVersion (${String(data.schemaVersion)}). Expected ${SCHEMA_VERSION}.`,
        };
      }
      if (data.profile) await updateProfile({ ...data.profile, ownerId });
      if (data.academicTerm) await updateAcademicTerm({ ...data.academicTerm, ownerId });
      if (Array.isArray(data.academicEvents)) setAcademicEvents(data.academicEvents.map((e) => ({ ...e, ownerId })));
      if (Array.isArray(data.dayOrderOverrides)) setDayOrderOverrides(data.dayOrderOverrides.map((o) => ({ ...o, ownerId })));
      if (Array.isArray(data.courses)) setCourses(data.courses.map((c) => ({ ...c, ownerId })));
      if (Array.isArray(data.attendanceLogs)) setAttendanceLogs(data.attendanceLogs.map((l) => ({ ...l, ownerId })));
      if (Array.isArray(data.tasks)) setTasks(data.tasks.map((t) => ({ ...t, ownerId })));
      if (data.messSchedule) setMessSchedule({ ...data.messSchedule, ownerId });
      if (Array.isArray(data.gymDays)) setGymDays(data.gymDays.map((g) => ({ ...g, ownerId })));
      if (Array.isArray(data.workoutLogs)) setWorkoutLogs(data.workoutLogs.map((w) => ({ ...w, ownerId })));
      if (Array.isArray(data.payments)) setPayments(data.payments.map((p) => ({ ...p, ownerId })));
      if (Array.isArray(data.recurringDues)) setRecurringDues(data.recurringDues.map((d) => ({ ...d, ownerId })));
      if (Array.isArray(data.dailyMetrics)) setDailyMetrics(data.dailyMetrics.map((m) => ({ ...m, ownerId })));
      if (Array.isArray(data.habits)) setHabits(data.habits.map((h) => ({ ...h, ownerId })));
      if (Array.isArray(data.commandHistory)) setCommandHistory(data.commandHistory.slice(0, 50));
      showToast('Backup restored successfully.');
      return { ok: true };
    },
    [ownerId, showToast, updateAcademicTerm, updateProfile]
  );

  // ---------------- S7 / B3: Delete All My Data ----------------
  const deleteAllUserData = useCallback(
    async (alsoDeleteCadenceCalendar: boolean) => {
      const { fb, fs } = await loadFirebaseRuntime();
      const token = fb.getAccessToken();
      // 1. Optionally delete entire dedicated Cadence Google Calendar (B3, S7)
      if (alsoDeleteCadenceCalendar && token && profile.cadenceCalendarId) {
        try {
          await deleteEntireCadenceCalendar(token, profile.cadenceCalendarId);
        } catch {
          // Proceed even if calendar was already removed
        }
      }

      // 2. Clear server-side Shortcut inbox
      try {
        const headers = await getServerAuthHeaders();
        await fetch('/api/inbox', { method: 'DELETE', headers });
      } catch {
        // Ignore offline failure
      }

      // 3. Delete Firestore documents if signed in
      if (user && fb.isFirestoreAvailable) {
        const cols = [
          'settings',
          'academicEvents',
          'dayOrderOverrides',
          'courses',
          'attendanceLogs',
          'tasks',
          'gymDays',
          'workoutLogs',
          'payments',
          'recurringDues',
          'dailyMetrics',
          'habits',
        ];
        for (const colName of cols) {
          try {
            const snap = await fs.getDocs(fs.collection(fb.db, 'users', user.uid, colName));
            if (!snap.empty) {
              const batch = fs.writeBatch(fb.db);
              snap.docs.forEach((d) => batch.delete(d.ref));
              await batch.commit();
            }
          } catch (err) {
            fb.handleFirestoreError(err, fb.OperationType.DELETE, `users/${user.uid}/${colName}`, true);
          }
        }
      }

      // 4. Revoke Google OAuth grant & sign out (S7)
      await fb.revokeGoogleGrant();
      if (user) {
        await fb.logout();
      }

      // 5. Wipe local storage and reset to clean empty state
      try {
        localStorage.removeItem(LOCAL_STORAGE_KEY);
      } catch {}

      const freshProfile = { ...createDefaultProfile(localClientId), onboardingCompleted: true };
      setProfile(freshProfile);
      setAcademicTerm(createDefaultAcademicTerm(localClientId));
      setAcademicEvents([]);
      setDayOrderOverrides([]);
      setCourses([]);
      setAttendanceLogs([]);
      setTasks([]);
      setMessSchedule({
        ...createSampleMessSchedule(localClientId),
        days: {},
        isSample: false,
      });
      setGymDays(createStarterGymDays(localClientId));
      setWorkoutLogs([]);
      setPayments([]);
      setPaymentReviewQueue([]);
      setRecurringDues([]);
      setDailyMetrics([]);
      setHabits(createDefaultHabits(localClientId));
      setCalendarEvents([]);
      setEmailDigest([]);
      setClassroomCourses([]);
      setCommandHistory([]);
      setActiveRestTimer(null);
      setActiveFocusTimer(null);
      setActiveWorkout(null);
      setHasGoogleToken(false);
      setUser(null);
      undoStackRef.current.clear();
      setUndoStack([]);
      showToast('All Cadence data, command history, capture token hashes, and Google grants have been removed.');
    },
    [getServerAuthHeaders, localClientId, profile.cadenceCalendarId, showToast, user]
  );

  const value: CadenceContextValue = {
    user,
    hasGoogleToken,
    tokenExpiredNotice,
    isSigningIn,
    isOnline,
    profile,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    courses,
    attendanceLogs,
    tasks,
    messSchedule,
    gymDays,
    workoutLogs,
    payments,
    paymentReviewQueue,
    recurringDues,
    dailyMetrics,
    habits,
    calendarEvents,
    emailDigest,
    classroomCourses,
    pendingShortcutExtracts,
    syncStatus,
    toastMessage,
    toastUndoEntryId,
    showToast,
    dismissToast,
    dismissShortcutExtract,
    calendarConfirm,
    requestCalendarConfirm: setCalendarConfirm,
    closeCalendarConfirm: () => setCalendarConfirm(null),
    activeTab,
    subtabHint,
    activeRestTimer,
    activeFocusTimer,
    activeWorkout,
    commandHistory,
    setActiveTabDirect,
    clearRestTimer,
    clearFocusTimer,
    recordCommandHistory,
    markCommandHistoryUndone,
    signInWithGoogle,
    signOutUser,
    syncGoogleWorkspace,
    getServerAuthHeaders,
    updateProfile,
    updateAcademicTerm,
    saveAcademicEvent,
    deleteAcademicEvent,
    saveDayOrderOverride,
    deleteDayOrderOverride,
    saveCourse,
    deleteCourse,
    setAttendanceStatus,
    saveTask,
    deleteTask,
    markTaskOpened,
    saveMessSchedule,
    saveGymDay,
    saveWorkoutLog,
    deleteWorkoutLog,
    savePayment,
    deletePayment,
    addPaymentReviewItem,
    approvePaymentReviewItem,
    dismissPaymentReviewItem,
    saveRecurringDue,
    deleteRecurringDue,
    saveDailyMetric,
    saveHabit,
    toggleHabitCompletion,
    setAllHabitsForDate,
    deleteHabit,
    markEmailOpened,
    linkCalendarEventToCourse,
    navigateTo,
    setLayer,
    startRestTimer,
    startFocusTimer,
    skipMeal,
    logWater,
    logProtein,
    startWorkout,
    updateActiveWorkout,
    logWorkoutSet,
    finishWorkout,
    scheduleCadenceAlert,
    removeCadenceAlert,
    loadSampleWeek,
    clearSampleData,
    exportJsonBackup,
    importJsonBackup,
    deleteAllUserData,
    dispatchAction,
    undoLastAction,
    undoActionById,
    undoStack,
    canUndo: undoStack.length > 0,
    getStateSnapshot,
  };

  return <CadenceContext.Provider value={value}>{children}</CadenceContext.Provider>;
};

export function useCadence(): CadenceContextValue {
  const ctx = useContext(CadenceContext);
  if (!ctx) throw new Error('useCadence must be used inside CadenceProvider');
  return ctx;
}
