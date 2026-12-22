import React, { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useListWindow } from '../lib/useListWindow';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Calendar,
  CalendarRange,
  Check,
  Download,
  ExternalLink,
  Loader2,
  Megaphone,
  Mic,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Timer,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  deletePendingVoiceRecording,
  listPendingVoiceRecordings,
  type PendingVoiceRecording,
} from '../lib/audioQueue';
import {
  buildIcsReminderFile,
  formatUtcForDisplay,
  getLocalDateParts,
  localWallClockToUtcIso,
  resolveRelativeDateExpression,
} from '../lib/dates';
import {
  classifyClassroomCourses,
  classroomTaskCourseId,
  isClassroomTaskVisible,
  resolveClassroomSelectionState,
} from '../lib/classroomPolicy';
import { courseDisplayName } from '../lib/courseLabels';
import { getFeatureFlags, subscribeFeatureFlags } from '../lib/featureFlags';
import { clampSubtaskDeadlines, partitionAndRankTasks, PRIORITY_PRESET_META } from '../lib/priority';
import { useCadence } from '../services/store';
import {
  SCHEMA_VERSION,
  type ExtractedTaskCandidate,
  type Subtask,
  type TaskEffort,
  type TaskItem,
} from '../types/cadence';

const StudyPlannerModal = lazy(() => import('./StudyPlannerModal'));
const FocusSessionModal = lazy(() => import('./FocusSessionModal'));
const WhiteboardPhotosPanel = lazy(() => import('./WhiteboardPhotosPanel'));
const LectureRecapPanel = lazy(() => import('./LectureRecapPanel'));

interface TasksViewProps {
  onOpenVoiceCapture: (courseId?: string | null, pendingRec?: PendingVoiceRecording | null) => void;
  queueRefreshTrigger?: number;
}

export const TasksView: React.FC<TasksViewProps> = ({
  onOpenVoiceCapture,
  queueRefreshTrigger = 0,
}) => {
  const {
    profile,
    uiPrefs,
    academicTerm,
    courses,
    classroomCourses,
    classroomAnnouncements,
    tasks,
    pendingShortcutExtracts,
    hasGoogleToken,
    syncStatus,
    classroomSyncError,
    isSigningIn,
    isOnline,
    saveTask,
    deleteTask,
    markTaskOpened,
    dismissShortcutExtract,
    saveClassroomSelection,
    removeExcludedClassroomData,
    signInWithGoogle,
    scheduleCadenceAlert,
    removeCadenceAlert,
    getServerAuthHeaders,
    showToast,
    syncNow,
  } = useCadence();

  const [tab, setTab] = useState<'pending' | 'missed' | 'completed' | 'announcements'>('pending');
  const [courseFilter, setCourseFilter] = useState<string>('all');
  const [showClassFilterPanel, setShowClassFilterPanel] = useState(false);
  const [pendingExcludeWarningCourseId, setPendingExcludeWarningCourseId] = useState<string | null>(null);
  const [confirmRemoveExcluded, setConfirmRemoveExcluded] = useState(false);
  const [syncingClassroom, setSyncingClassroom] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showExtractBox, setShowExtractBox] = useState(false);
  const [splittingId, setSplittingId] = useState<string | null>(null);
  const [pendingVoice, setPendingVoice] = useState<PendingVoiceRecording[]>([]);
  const [weekPlannerOpen, setWeekPlannerOpen] = useState(false);
  const [focusModalTask, setFocusModalTask] = useState<TaskItem | null | undefined>(undefined);
  const [expandedAnnouncementIds, setExpandedAnnouncementIds] = useState<ReadonlySet<string>>(new Set());
  const [flags, setFlags] = useState(() => getFeatureFlags());

  useEffect(() => subscribeFeatureFlags(() => setFlags(getFeatureFlags())), []);

  // Quick manual add
  const [newTitle, setNewTitle] = useState('');
  const [newCourseId, setNewCourseId] = useState('');
  const [newDate, setNewDate] = useState('');
  const [newTime, setNewTime] = useState('');
  const [newWeight, setNewWeight] = useState('');
  const [newEffort, setNewEffort] = useState<TaskEffort>('medium');

  // Share-sheet / Paste Professor Message extractor
  const [pasteText, setPasteText] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [extractedPreview, setExtractedPreview] = useState<ExtractedTaskCandidate[] | null>(null);

  const loadPendingVoice = useCallback(async () => {
    const recs = await listPendingVoiceRecordings();
    setPendingVoice(recs);
  }, []);

  useEffect(() => {
    void loadPendingVoice();
  }, [loadPendingVoice, queueRefreshTrigger]);

  const classroomSelection = useMemo(
    () =>
      resolveClassroomSelectionState({
        activeCourses: classroomCourses,
        timetableCourses: courses,
        selectedClassroomCourseIds: profile.selectedClassroomCourseIds,
        excludedClassroomCourseIds: profile.excludedClassroomCourseIds,
        classroomSelectionConfirmed: profile.classroomSelectionConfirmed,
        hiddenClassroomCourseIds: profile.hiddenClassroomCourseIds,
      }),
    [
      classroomCourses,
      courses,
      profile.classroomSelectionConfirmed,
      profile.excludedClassroomCourseIds,
      profile.hiddenClassroomCourseIds,
      profile.selectedClassroomCourseIds,
    ]
  );

  const classifiedCourses = useMemo(
    () =>
      classifyClassroomCourses({
        activeCourses: classroomCourses,
        timetableCourses: courses,
        selection: classroomSelection,
        academicTerm,
      }),
    [classroomCourses, classroomSelection, courses]
  );

  const selectedClassroomIds = useMemo(
    () => new Set(classroomSelection.selectedIds),
    [classroomSelection.selectedIds]
  );

  const excludedClassroomIds = useMemo(
    () => new Set(classroomSelection.excludedIds),
    [classroomSelection.excludedIds]
  );

  const activeClassroomIds = useMemo(
    () => new Set(classroomCourses.map((c) => c.id)),
    [classroomCourses]
  );
  const deletedExternalIds = useMemo(
    () => new Set(profile.deletedClassroomExternalIds ?? []),
    [profile.deletedClassroomExternalIds]
  );

  const visibleClassroomCourses = classifiedCourses.selectedCourses;

  const visibleTasks = useMemo(() => {
    return tasks.filter((t) =>
      isClassroomTaskVisible(t, {
        selection: classroomSelection,
        activeClassroomCourseIds: activeClassroomIds,
        deletedClassroomExternalIds: deletedExternalIds,
      })
    );
  }, [activeClassroomIds, classroomSelection, tasks, deletedExternalIds]);

  const { pendingList, missedList, completedList } = useMemo(() => {
    const { activeRanked, staleOverdue, completed } = partitionAndRankTasks(
      visibleTasks,
      new Date(),
      uiPrefs.priorityPreset
    );
    const pending = activeRanked.filter((x) => !x.priority.isOverdue);
    const recentMissed = activeRanked.filter((x) => x.priority.isOverdue);
    const missed = [...recentMissed, ...staleOverdue];
    return { pendingList: pending, missedList: missed, completedList: completed };
  }, [uiPrefs.priorityPreset, visibleTasks]);

  const activePriorityMeta = PRIORITY_PRESET_META[uiPrefs.priorityPreset];
  const todayLocalStr = getLocalDateParts(new Date(), profile.timeZone).dateLocal;

  const filteredList = useMemo(() => {
    const base = tab === 'pending' ? pendingList : tab === 'missed' ? missedList : tab === 'completed' ? completedList : [];
    if (courseFilter === 'all') return base;
    if (courseFilter.startsWith('gc:')) {
      const gcId = courseFilter.slice(3);
      const cc = classroomCourses.find((c) => c.id === gcId);
      return base.filter(
        (x) => classroomTaskCourseId(x.task) === gcId || (cc?.name && x.task.subjectLabel === cc.name)
      );
    }
    const course = courses.find((c) => c.id === courseFilter);
    return base.filter(
      (x) =>
        x.task.courseId === courseFilter ||
        (course && x.task.subjectLabel?.toLowerCase().includes(course.code.toLowerCase()))
    );
  }, [classroomCourses, completedList, courseFilter, courses, missedList, pendingList, tab]);

  const filteredAnnouncements = useMemo(() => {
    const visibleAnns = classroomAnnouncements.filter(
      (ann) =>
        !excludedClassroomIds.has(ann.courseId) &&
        (selectedClassroomIds.size === 0 || selectedClassroomIds.has(ann.courseId)) &&
        (activeClassroomIds.size === 0 || activeClassroomIds.has(ann.courseId))
    );
    if (courseFilter === 'all') return visibleAnns;
    if (courseFilter.startsWith('gc:')) {
      const gcId = courseFilter.slice(3);
      return visibleAnns.filter((ann) => ann.courseId === gcId);
    }
    const course = courses.find((c) => c.id === courseFilter);
    if (!course) return visibleAnns;
    return visibleAnns.filter(
      (ann) =>
        ann.courseName.toLowerCase().includes(course.code.toLowerCase()) ||
        ann.courseName.toLowerCase().includes(course.name.toLowerCase())
    );
  }, [
    activeClassroomIds,
    classroomAnnouncements,
    courseFilter,
    courses,
    excludedClassroomIds,
    selectedClassroomIds,
  ]);

  const tasksWindow = useListWindow(filteredList, { initial: 6, step: 6 });
  const announcementsWindow = useListWindow(filteredAnnouncements, {
    initial: 6,
    step: 6,
  });

  // Reset windows when the tab or course filter changes so the user
  // always starts at the first page of the new list.
  useEffect(() => {
    tasksWindow.reset();
    announcementsWindow.reset();
  }, [tab, courseFilter, tasksWindow, announcementsWindow]);

  const applyClassroomToggle = async (courseId: string, forceConfirm = false) => {
    const isSelected = selectedClassroomIds.has(courseId);
    if (isSelected) {
      // Safeguard (a): timetable-matched class cannot be excluded without clear warning dialog
      if (!forceConfirm && classifiedCourses.matchedTimetableCourseByClassroomId[courseId]) {
        setPendingExcludeWarningCourseId(courseId);
        return;
      }
      const nextSelected = classroomSelection.selectedIds.filter((id) => id !== courseId);
      const nextExcluded = Array.from(new Set([...classroomSelection.excludedIds, courseId]));
      setPendingExcludeWarningCourseId(null);
      await saveClassroomSelection(nextSelected, nextExcluded, true);
    } else {
      const nextSelected = Array.from(new Set([...classroomSelection.selectedIds, courseId]));
      const nextExcluded = classroomSelection.excludedIds.filter((id) => id !== courseId);
      await saveClassroomSelection(nextSelected, nextExcluded, true);
    }
  };

  const handleManualClassroomRefresh = async () => {
    await syncNow();
    showToast('Synced Calendar, Classroom & Gmail.');
  };

  const handleAddManualTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    const dueAtUtc = newDate
      ? localWallClockToUtcIso(newDate, newTime || '23:59', profile.timeZone)
      : null;
    const parsedWt = newWeight.trim() === '' ? null : Math.max(0, Math.min(100, Number(newWeight)));
    const course = courses.find((c) => c.id === newCourseId);

    await saveTask({
      ownerId: profile.ownerId,
      id: `task_${Date.now()}`,
      title: newTitle.trim(),
      source: 'manual',
      courseId: course?.id,
      subjectLabel: course?.code,
      dueAtUtc,
      hasDueTime: Boolean(newTime),
      weightPct: parsedWt !== null && !Number.isNaN(parsedWt) ? parsedWt : null,
      effort: newEffort,
      completed: false,
      subtasksById: {},
      isSample: false,
      updatedAtUtc: new Date().toISOString(),
      schemaVersion: SCHEMA_VERSION,
    });
    setNewTitle('');
    setNewDate('');
    setNewTime('');
    setNewWeight('');
    setShowAddForm(false);
    showToast('Task added.');
  };

  const handleSplitTask = async (task: TaskItem) => {
    setSplittingId(task.id);
    try {
      const headers = await getServerAuthHeaders();
      const daysUntilDue = task.dueAtUtc
        ? Math.max(1, Math.ceil((Date.parse(task.dueAtUtc) - Date.now()) / 86400000))
        : 5;
      const course = courses.find((c) => c.id === task.courseId);
      const res = await fetch('/api/ai/split-task', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: task.title,
          notes: task.notes ?? '',
          subjectLabel: course ? `${course.code} ${course.name}` : task.subjectLabel ?? '',
          daysUntilDue,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Could not split assignment.');
      }
      const data = (await res.json()) as {
        subtasks: Array<{ title: string; daysBeforeParentDue: number }>;
      };

      const parentMs = task.dueAtUtc ? Date.parse(task.dueAtUtc) : Date.now() + 5 * 86400000;
      const rawSubtasks: Subtask[] = data.subtasks.map((st, idx) => ({
        id: `st_${Date.now()}_${idx}`,
        title: st.title,
        dueAtUtc: task.dueAtUtc
          ? new Date(parentMs - Math.max(0, st.daysBeforeParentDue) * 86400000).toISOString()
          : null,
        done: false,
      }));

      // L2: Clamp subtask deadlines strictly <= parent due date
      const clamped = clampSubtaskDeadlines(rawSubtasks, task.dueAtUtc);
      const subtasksById: Record<string, Subtask> = { ...(task.subtasksById || {}) };
      for (const st of clamped) {
        subtasksById[st.id] = st;
      }
      await saveTask({ ...task, subtasksById });
      showToast(`Split into ${clamped.length} subtasks.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Split task failed.');
    } finally {
      setSplittingId(null);
    }
  };

  const handleToggleSubtask = async (task: TaskItem, stId: string) => {
    const existingSubtasks = task.subtasksById || {};
    const cur = existingSubtasks[stId];
    if (!cur) return;
    await saveTask({
      ...task,
      subtasksById: {
        ...existingSubtasks,
        [stId]: { ...cur, done: !cur.done },
      },
    });
  };

  const handleDownloadIcs = (task: TaskItem) => {
    if (!task.dueAtUtc) return;
    const ics = buildIcsReminderFile({
      title: task.title,
      description: task.notes,
      startUtc: task.dueAtUtc,
      alarmMinutesBefore: 60,
    });
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${task.title.slice(0, 30).replace(/[^a-z0-9]+/gi, '_')}.ics`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Downloaded .ics reminder file.');
  };

  const handleExtractFromPaste = async (file?: File) => {
    setExtracting(true);
    setExtractedPreview(null);
    try {
      const headers = await getServerAuthHeaders();
      const nowParts = getLocalDateParts(new Date(), profile.timeZone);
      const body: Record<string, unknown> = {
        text: pasteText.trim(),
        courses: courses.map((c) => ({ id: c.id, code: c.code, name: c.name })),
        localNowLabel: `${nowParts.dateLocal} ${nowParts.timeLocal}`,
        timeZone: profile.timeZone,
      };
      if (file) {
        body.imageBase64 = await new Promise<string>((resolve, reject) => {
          const r = new FileReader();
          r.onloadend = () => {
            const s = String(r.result ?? '');
            resolve(s.includes(',') ? s.split(',')[1] : s);
          };
          r.onerror = () => reject(r.error);
          r.readAsDataURL(file);
        });
        body.imageMimeType = file.type || 'image/jpeg';
      }
      const res = await fetch('/api/ai/extract', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || 'Extraction failed.');
      }
      const data = (await res.json()) as { tasks: ExtractedTaskCandidate[] };
      setExtractedPreview(data.tasks ?? []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Extraction failed.');
    } finally {
      setExtracting(false);
    }
  };

  const handleConfirmExtracted = async () => {
    if (!extractedPreview || extractedPreview.length === 0) return;
    const now = new Date();
    let count = 0;
    for (const c of extractedPreview) {
      const course = courses.find((cr) => cr.id === c.courseId) ?? null;
      const resolved = resolveRelativeDateExpression(c.relativeDateExpr, now, profile.timeZone, course);
      await saveTask({
        ownerId: profile.ownerId,
        id: `task_ext_${Date.now()}_${count}`,
        title: c.title,
        source: 'share',
        courseId: course?.id,
        subjectLabel: course?.code ?? c.subjectHint ?? undefined,
        dueAtUtc: resolved.rejectedPast ? null : resolved.dueAtUtc,
        hasDueTime: resolved.hasDueTime,
        weightPct: typeof c.weightPct === 'number' ? c.weightPct : null,
        effort: c.effort ?? 'medium',
        completed: false,
        subtasksById: {},
        isSample: false,
        updatedAtUtc: new Date().toISOString(),
        schemaVersion: SCHEMA_VERSION,
      });
      count += 1;
    }
    setExtractedPreview(null);
    setPasteText('');
    setShowExtractBox(false);
    showToast(`Added ${count} extracted task${count > 1 ? 's' : ''}.`);
  };

  return (
    <div className="cadence-stagger space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-eyebrow">TASKS</div>
          <h1 className="text-display sm:text-display-lg">
            Tasks &amp; Assignments
          </h1>
          <p className="text-xs text-[var(--cadence-ink-soft)]">
            Transparent 50/30/20 priority scoring · Classroom sync · Voice &amp; announcement extraction
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {flags.planMyDayEnabled && (
            <button
              type="button"
              data-testid="open-plan-my-week-btn"
              onClick={() => setWeekPlannerOpen(true)}
              className="min-h-[44px] px-3.5 rounded-xl border border-[var(--cadence-accent)]/40 bg-[var(--cadence-bg-soft)] dark:bg-[var(--cadence-bg-soft)]/50 text-xs font-semibold text-[var(--cadence-accent-text)] inline-flex items-center gap-1.5"
            >
              <CalendarRange className="w-4 h-4" />
              <span>Plan my week</span>
            </button>
          )}
          {flags.focusSessionsEnabled && (
            <button
              type="button"
              data-testid="open-focus-timer-btn"
              onClick={() => setFocusModalTask(null)}
              className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] bg-white dark:bg-[var(--cadence-bg-soft)] text-xs font-medium text-[var(--cadence-ink)] inline-flex items-center gap-1.5"
            >
              <Timer className="w-4 h-4 text-[#059669] dark:text-[#34D399]" />
              <span>Focus</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowExtractBox((v) => !v)}
            className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] bg-white dark:bg-[var(--cadence-bg-soft)] text-xs font-medium text-[var(--cadence-ink)] inline-flex items-center gap-1.5"
          >
            <Upload className="w-4 h-4 text-[var(--cadence-accent-text)]" />
            <span>Paste / Screenshot</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="min-h-[44px] px-3.5 rounded-xl border-[var(--cadence-border)] bg-white dark:bg-[var(--cadence-bg-soft)] text-xs font-medium text-[var(--cadence-ink)] inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>New Task</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenVoiceCapture(null, null)}
            className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-white text-xs font-medium hover:bg-[var(--cadence-accent-hover)] inline-flex items-center gap-1.5"
          >
            <Mic className="w-4 h-4" />
            <span>Dictate HW</span>
          </button>
        </div>
      </div>

      {/* Spike (b): Lock-Screen iOS Shortcut Dictated Task Inbox (/api/ai/extract) */}
      {pendingShortcutExtracts.length > 0 && (
        <section className="rounded-2xl bg-[var(--cadence-bg-soft)] dark:bg-[var(--cadence-bg-soft)]/50 border border-[var(--cadence-accent)]/30 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-eyebrow">INBOX</div>
            <h2 className="text-display-sm">iPhone Shortcut Inbox ({pendingShortcutExtracts.length} pending)</h2>
            <span className="text-xs text-[var(--cadence-accent-text)] dark:text-[var(--cadence-accent-text)]">
              Dictated via Shortcut · Ready to save
            </span>
          </div>
          <div className="divide-y divide-[var(--cadence-accent)]/15">
            {pendingShortcutExtracts.map((entry) => (
              <div key={entry.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="space-y-0.5 min-w-0">
                  <div className="font-medium text-[var(--cadence-ink)]">
                    {entry.tasks.map((t) => t.title).join(' · ')}
                  </div>
                  {entry.transcript && (
                    <div className="text-[var(--cadence-ink-soft)] truncate">
                      &ldquo;{entry.transcript}&rdquo;
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={async () => {
                      const now = new Date();
                      let added = 0;
                      for (const c of entry.tasks) {
                        const course = courses.find((cr) => cr.id === c.courseId) ?? null;
                        const resolved = resolveRelativeDateExpression(
                          c.relativeDateExpr,
                          now,
                          profile.timeZone,
                          course
                        );
                        await saveTask({
                          ownerId: profile.ownerId,
                          id: `task_sc_${Date.now()}_${added}`,
                          title: c.title,
                          source: 'voice',
                          courseId: course?.id,
                          subjectLabel: course?.code ?? c.subjectHint ?? undefined,
                          dueAtUtc: resolved.rejectedPast ? null : resolved.dueAtUtc,
                          hasDueTime: resolved.hasDueTime,
                          weightPct: typeof c.weightPct === 'number' ? c.weightPct : null,
                          effort: c.effort ?? 'medium',
                          completed: false,
                          subtasksById: {},
                          transcript: entry.transcript,
                          isSample: false,
                          updatedAtUtc: new Date().toISOString(),
                          schemaVersion: SCHEMA_VERSION,
                        });
                        added += 1;
                      }
                      await dismissShortcutExtract(entry.id);
                      showToast(`Saved ${added} Shortcut task${added > 1 ? 's' : ''}.`);
                    }}
                    className="min-h-[44px] px-3 rounded-lg cadence-accent-bg text-white font-medium hover:bg-[var(--cadence-accent-hover)]"
                  >
                    Save ({entry.tasks.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => void dismissShortcutExtract(entry.id)}
                    className="min-h-[44px] px-2 text-[var(--cadence-ink-soft)]"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Offline Pending Voice Queue (M3) */}
      {pendingVoice.length > 0 && (
        <section className="rounded-2xl bg-[#FEF3C7]/60 dark:bg-[#451A03]/40 border border-[#F59E0B]/30 p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="text-eyebrow">VOICE</div>
            <h2 className="text-display-sm">Offline Voice Queue ({pendingVoice.length} pending)</h2>
            <span className="text-xs text-[#B45309] dark:text-[#FBBF24]">
              {isOnline ? 'Back online — ready to transcribe' : 'Waiting for connection'}
            </span>
          </div>
          <div className="divide-y divide-[#F59E0B]/20">
            {pendingVoice.map((rec) => (
              <div key={rec.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                <span className="text-[var(--cadence-ink)]">
                  Voice note ({rec.durationSec}s) · Recorded {formatUtcForDisplay(rec.createdAtUtc, profile.timeZone)}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!isOnline}
                    onClick={() => onOpenVoiceCapture(rec.activeCourseId ?? null, rec)}
                    className="min-h-[44px] px-3 rounded-lg cadence-accent-bg text-white font-medium disabled:opacity-50"
                  >
                    Transcribe &amp; Review
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await deletePendingVoiceRecording(rec.id);
                      await loadPendingVoice();
                      showToast('Deleted queued recording.');
                    }}
                    className="min-h-[44px] px-2 text-[#B91C1C]"
                  >
                    Discard
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Paste / Screenshot Extractor Drawer (M5 / B7) */}
      {showExtractBox && (
        <section className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3">
          <div className="text-eyebrow">EXTRACT</div>
          <h2 className="text-display-sm">Extract Assignments from WhatsApp / Announcement / Whiteboard Photo</h2>
          <textarea
            rows={3}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="Paste a professor message, WhatsApp class announcement, or upload a whiteboard photo below…"
            className="w-full rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={extracting || !pasteText.trim()}
              onClick={() => void handleExtractFromPaste()}
              className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-white text-xs font-medium disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              {extracting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              <span>Extract from Text</span>
            </button>
            <label className="min-h-[44px] px-4 rounded-xl border-[var(--cadence-border)] text-xs font-medium text-[var(--cadence-ink)] inline-flex items-center gap-1.5 cursor-pointer">
              <Upload className="w-4 h-4" />
              <span>Extract from Screenshot / Whiteboard</span>
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleExtractFromPaste(f);
                }}
              />
            </label>
          </div>

          {extractedPreview && (
            <div className="rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-[var(--cadence-ink)]">
                Extracted {extractedPreview.length} item(s) — confirm before saving:
              </div>
              {extractedPreview.map((item, idx) => (
                <div key={idx} className="text-xs text-[var(--cadence-ink-soft)]">
                  • <span className="font-medium text-[var(--cadence-ink)]">{item.title}</span>{' '}
                  {item.subjectHint ? `(${item.subjectHint})` : ''} · Effort: {item.effort}
                </div>
              ))}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void handleConfirmExtracted()}
                  className="min-h-[44px] px-4 rounded-lg cadence-accent-bg text-white text-xs font-medium"
                >
                  Save All
                </button>
                <button
                  type="button"
                  onClick={() => setExtractedPreview(null)}
                  className="min-h-[44px] px-3 rounded-lg text-xs text-[var(--cadence-ink-soft)]"
                >
                  Discard
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Manual New Task Form */}
      {showAddForm && (
        <form
          onSubmit={(e) => void handleAddManualTask(e)}
          className="rounded-2xl cadence-panel overflow-hidden p-5 space-y-3"
        >
          <div className="text-eyebrow">NEW TASK</div>
          <h2 className="text-display-sm">New Assignment</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Assignment title"
              className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
            />
            <select
              value={newCourseId}
              onChange={(e) => setNewCourseId(e.target.value)}
              className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
            >
              <option value="">General / No course</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} · {c.name}
                </option>
              ))}
            </select>
            <input
              type="date"
              value={newDate}
              onChange={(e) => setNewDate(e.target.value)}
              className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
            />
            <input
              type="time"
              value={newTime}
              onChange={(e) => setNewTime(e.target.value)}
              className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
            />
            <input
              type="number"
              min={0}
              max={100}
              value={newWeight}
              onChange={(e) => setNewWeight(e.target.value)}
              placeholder="Weight % (optional, 0 valid)"
              className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
            />
            <select
              value={newEffort}
              onChange={(e) => setNewEffort(e.target.value as TaskEffort)}
              className="min-h-[44px] rounded-xl bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-3"
            >
              <option value="low">Low effort (6 pts)</option>
              <option value="medium">Medium effort (13 pts)</option>
              <option value="high">High effort (20 pts)</option>
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="min-h-[44px] px-4 rounded-xl border-[var(--cadence-border)] text-xs font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="min-h-[44px] px-5 rounded-xl cadence-accent-bg text-white text-xs font-medium hover:bg-[var(--cadence-accent-hover)]"
            >
              Add Assignment
            </button>
          </div>
        </form>
      )}

      {/* A5 Error Visibility Banner (never show empty list silently on 401/403/API off) */}
      {(classroomSyncError || syncStatus.classroom.state === 'error') && (
        <div
          data-testid="classroom-error-banner"
          className="rounded-xl bg-[#FEE2E2] dark:bg-[#450A0A] border border-[#DC2626]/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#991B1B] dark:text-[#FCA5A5]"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold">
                Classroom sync issue ({classroomSyncError?.authState ?? syncStatus.classroom.authState ?? 'error'}):{' '}
              </span>
              <span>
                {classroomSyncError?.message ??
                  syncStatus.classroom.errorMessage ??
                  'Could not fetch Google Classroom data.'}
              </span>
            </div>
          </div>
          <button
            type="button"
            disabled={isSigningIn}
            onClick={() => void signInWithGoogle()}
            className="min-h-[44px] px-3 rounded-lg bg-[#B91C1C] text-white font-semibold shrink-0"
          >
            {isSigningIn ? 'Reconnecting…' : 'Reconnect Google'}
          </button>
        </div>
      )}

      {/* A4 First-Run Confirmation Banner for My Current Classes */}
      {classroomCourses.length > 0 && !profile.classroomSelectionConfirmed && (
        <section
          data-testid="classroom-confirm-banner"
          className="rounded-2xl bg-[var(--cadence-bg-soft)] dark:bg-[var(--cadence-bg-soft)]/40 border border-[var(--cadence-accent)]/30 p-4 space-y-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[var(--cadence-accent-text)] dark:text-[var(--cadence-accent-text)]">
                Confirm “My current classes” ({classroomSelection.selectedIds.length} matched to timetable)
              </h2>
              <p className="text-[var(--cadence-accent-text)] dark:text-[var(--cadence-accent-text)]">
                Only selected active classes are synced. Review the list below and confirm once.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowClassFilterPanel(true)}
                className="min-h-[44px] px-3 rounded-lg border border-[var(--cadence-accent)]/40 font-medium text-[var(--cadence-accent-text)]"
              >
                Review Classes
              </button>
              <button
                type="button"
                data-testid="confirm-current-classes-btn"
                onClick={() => {
                  const excluded = classroomCourses
                    .filter((c) => !selectedClassroomIds.has(c.id))
                    .map((c) => c.id);
                  void saveClassroomSelection(classroomSelection.selectedIds, excluded, true);
                }}
                className="min-h-[44px] px-3.5 rounded-lg cadence-accent-bg text-white font-semibold"
              >
                Confirm Current Classes
              </button>
            </div>
          </div>
        </section>
      )}

      {/* A4 Safeguard (b): Newly discovered active class card */}
      {classifiedCourses.newCourses.length > 0 && (
        <section
          data-testid="new-classroom-found-card"
          className="rounded-2xl bg-[#FEF3C7]/70 dark:bg-[#451A03]/40 border border-[#F59E0B]/40 p-4 space-y-2 text-xs"
        >
          <div className="font-semibold text-[#92400E] dark:text-[#FCD34D]">
            New active Classroom {classifiedCourses.newCourses.length === 1 ? 'class' : 'classes'} found — add to sync?
          </div>
          <div className="space-y-2">
            {classifiedCourses.newCourses.map((nc) => (
              <div key={nc.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-[var(--cadence-ink)]">
                  {nc.name}
                  {nc.section ? ` (${nc.section})` : ''}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const nextSel = Array.from(new Set([...classroomSelection.selectedIds, nc.id]));
                      void saveClassroomSelection(nextSel, classroomSelection.excludedIds, true);
                    }}
                    className="min-h-[44px] px-3 rounded-lg bg-[#15803D] text-white font-semibold"
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const nextExc = Array.from(new Set([...classroomSelection.excludedIds, nc.id]));
                      void saveClassroomSelection(classroomSelection.selectedIds, nextExc, true);
                    }}
                    className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-ink-soft)]"
                  >
                    Exclude
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Filter Bar + Classroom Class Manager */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1 -mb-px border-b border-[var(--cadence-border)] pb-1">
            <button
              type="button"
              onClick={() => setTab('pending')}
              className={`min-h-[44px] px-3.5 text-xs font-medium border-b-2 pb-1 ${
                tab === 'pending'
                  ? 'border-b-[var(--cadence-accent)] text-[var(--cadence-ink)]'
                  : 'border-b-transparent text-[var(--cadence-ink-soft)]'
              }`}
            >
              Pending ({pendingList.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('missed')}
              className={`min-h-[44px] px-3.5 text-xs font-medium border-b-2 pb-1 ${
                tab === 'missed'
                  ? 'border-b-[var(--cadence-accent)] text-[var(--cadence-ink)]'
                  : 'border-b-transparent text-[var(--cadence-ink-soft)]'
              }`}
            >
              Missed ({missedList.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('completed')}
              className={`min-h-[44px] px-3.5 text-xs font-medium border-b-2 pb-1 ${
                tab === 'completed'
                  ? 'border-b-[var(--cadence-accent)] text-[var(--cadence-ink)]'
                  : 'border-b-transparent text-[var(--cadence-ink-soft)]'
              }`}
            >
              Completed ({completedList.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('announcements')}
              className={`min-h-[44px] px-3.5 text-xs font-medium inline-flex items-center gap-1.5 border-b-2 pb-1 ${
                tab === 'announcements'
                  ? 'border-b-[var(--cadence-accent)] text-[var(--cadence-ink)]'
                  : 'border-b-transparent text-[var(--cadence-ink-soft)]'
              }`}
            >
              <Megaphone className="w-3.5 h-3.5" />
              <span>Announcements ({filteredAnnouncements.length})</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {classroomCourses.length > 0 && (
              <button
                type="button"
                data-testid="tasks-classes-btn"
                onClick={() => setShowClassFilterPanel((v) => !v)}
                className="min-h-[44px] px-3 rounded-xl cadence-panel overflow-hidden text-xs font-medium text-[var(--cadence-ink)] inline-flex items-center gap-1.5"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--cadence-accent-text)]" />
                <span>
                  Classes ({visibleClassroomCourses.length}/{classroomCourses.length})
                  {excludedClassroomIds.size > 0 ? ` · ${excludedClassroomIds.size} excluded` : ''}
                </span>
              </button>
            )}
            {hasGoogleToken && (
              <button
                type="button"
                data-testid="tasks-sync-now-btn"
                disabled={syncingClassroom || syncStatus.classroom.state === 'syncing'}
                onClick={() => void handleManualClassroomRefresh()}
                className="min-h-[44px] px-3 rounded-xl cadence-panel overflow-hidden text-xs font-medium text-[var(--cadence-ink)] inline-flex items-center gap-1.5 disabled:opacity-50"
                title="Bypass 15-min cache and sync Google Classroom now"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${
                    syncingClassroom || syncStatus.classroom.state === 'syncing' ? 'animate-spin' : ''
                  }`}
                />
                <span>Sync now</span>
              </button>
            )}
            <select
              value={courseFilter}
              onChange={(e) => setCourseFilter(e.target.value)}
              className="min-h-[44px] max-w-[240px] rounded-xl cadence-panel overflow-hidden px-3 text-xs md-compact"
              aria-label="Filter tasks by course"
            >
              <option value="all">All active classes</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} · {c.name}
                </option>
              ))}
              {visibleClassroomCourses.map((cc) => (
                <option key={`gc_${cc.id}`} value={`gc:${cc.id}`}>
                  Classroom: {cc.name}
                  {cc.section ? ` (${cc.section})` : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        {syncStatus.classroom.lastSyncedAtUtc && (
          <div className="text-[11px] text-[var(--cadence-ink-soft)]">
            Last successful Classroom sync:{' '}
            {formatUtcForDisplay(syncStatus.classroom.lastSyncedAtUtc, profile.timeZone, {
              hasDueTime: true,
            })}
          </div>
        )}

        {showClassFilterPanel && classroomCourses.length > 0 && (
          <section
            data-testid="my-current-classes-panel"
            className="rounded-2xl cadence-panel overflow-hidden p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[var(--cadence-ink)]">
                  My Current Classes ({visibleClassroomCourses.length} selected · {excludedClassroomIds.size} excluded)
                </h2>
                <p className="text-xs text-[var(--cadence-ink-soft)]">
                  Only checked ACTIVE classes are fetched or stored (archived classes are never fetched).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {excludedClassroomIds.size > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        void saveClassroomSelection(
                          classroomCourses.map((c) => c.id),
                          [],
                          true
                        )
                      }
                      className="min-h-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)]"
                    >
                      Select All
                    </button>
                    {!confirmRemoveExcluded ? (
                      <button
                        type="button"
                        onClick={() => setConfirmRemoveExcluded(true)}
                        className="min-h-[44px] px-2.5 rounded-lg border border-[#DC2626]/30 text-[#B91C1C] dark:text-[#F87171]"
                      >
                        Remove data from excluded classes
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={async () => {
                          const removed = await removeExcludedClassroomData(
                            Array.from(excludedClassroomIds)
                          );
                          setConfirmRemoveExcluded(false);
                          showToast(`Removed ${removed} stored item(s) from excluded classes.`);
                        }}
                        className="min-h-[44px] px-2.5 rounded-lg bg-[#B91C1C] text-white font-semibold"
                      >
                        Confirm remove stored data
                      </button>
                    )}
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setShowClassFilterPanel(false)}
                  className="min-h-[44px] px-2.5 rounded-lg text-[var(--cadence-ink-soft)] hover:text-[var(--cadence-ink)] dark:hover:text-[var(--cadence-ink)]"
                >
                  Done
                </button>
              </div>
            </div>

            {pendingExcludeWarningCourseId && (
              <div
                data-testid="timetable-exclude-warning"
                className="rounded-xl bg-[#FEF3C7] dark:bg-[#451A03] border border-[#F59E0B]/40 p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[#92400E] dark:text-[#FCD34D]"
              >
                <span>
                  This class matches a course in your Cadence timetable (
                  <strong>
                    {classifiedCourses.matchedTimetableCourseByClassroomId[pendingExcludeWarningCourseId]?.code}
                  </strong>
                  ). Exclude it anyway?
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void applyClassroomToggle(pendingExcludeWarningCourseId, true)}
                    className="min-h-[44px] px-3 rounded-lg bg-[#B45309] text-white font-semibold"
                  >
                    Exclude anyway
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingExcludeWarningCourseId(null)}
                    className="min-h-[44px] px-3 rounded-lg border border-[#F59E0B]/40"
                  >
                    Keep
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {classroomCourses.map((cc) => {
                const visible = selectedClassroomIds.has(cc.id);
                const matchedCourse = classifiedCourses.matchedTimetableCourseByClassroomId[cc.id];
                const isStale90d = classifiedCourses.stale90dCourseIds.includes(cc.id);
                const activityIso = cc.lastActivityUtc || cc.updateTime;
                return (
                  <label
                    key={cc.id}
                    className={`flex items-start gap-2.5 p-2.5 rounded-xl border text-xs cursor-pointer transition-colors ${
                      visible
                        ? 'border-[var(--cadence-accent)]/40 bg-[var(--cadence-bg-soft)]/60 dark:bg-[var(--cadence-bg-soft)]/30 text-[var(--cadence-ink)]'
                        : 'border-[var(--cadence-border)] dark:border-[var(--cadence-border)] bg-[var(--cadence-bg-soft)] text-[var(--cadence-ink-soft)] opacity-75'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={visible}
                      onChange={() => void applyClassroomToggle(cc.id)}
                      className="mt-0.5 accent-[#2563EB]"
                    />
                    <span className="min-w-0 space-y-0.5">
                      <span className="font-medium block truncate">{cc.name}</span>
                      {cc.section && <span className="text-[11px] opacity-80 block">{cc.section}</span>}
                      {matchedCourse && (
                        <span className="text-[10px] font-mono text-[#15803D] dark:text-[#34D399] block">
                          Timetable: {matchedCourse.code}
                        </span>
                      )}
                      {activityIso && (
                        <span className="text-[10px] text-[var(--cadence-ink-soft)] block">
                          Last activity: {activityIso.slice(0, 10)}
                        </span>
                      )}
                      {isStale90d && (
                        <span className="text-[10px] font-semibold text-[#B45309] dark:text-[#FBBF24] block">
                          90+ days inactive · suggest excluding
                        </span>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          </section>
        )}
      </div>

      {/* Announcements Tab */}
      {tab === 'announcements' ? (
        <section className="rounded-2xl cadence-panel overflow-hidden divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
          {filteredAnnouncements.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--cadence-ink-soft)]">
              {classroomSyncError || syncStatus.classroom.state === 'error'
                ? classroomSyncError?.message ?? syncStatus.classroom.errorMessage ?? 'Classroom sync failed.'
                : hasGoogleToken
                ? 'No announcements in the last 120 days from your selected current classes.'
                : 'Click Connect Google (and Sync now) to load Classroom announcements from your current classes.'}
            </div>
          ) : (<>
            {announcementsWindow.visible.map((ann) => {
              const annKey = `${ann.courseId}_${ann.id}`;
              const isExpanded = expandedAnnouncementIds.has(annKey);
              const isLong = ann.text.length > 280 || ann.text.split('\n').length > 5;
              return (
              <div key={annKey} className="p-5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[var(--cadence-accent-text)]">
                    {ann.courseName}
                  </span>
                  <span className="text-[var(--cadence-ink-soft)]">
                    {formatUtcForDisplay(ann.updateTime, profile.timeZone, { hasDueTime: true })}
                  </span>
                </div>
                <p
                  className={`text-sm text-[var(--cadence-ink)] whitespace-pre-wrap leading-relaxed ${isExpanded ? '' : 'line-clamp-4'}`}
                >
                  {ann.text}
                </p>
                {isLong && (
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedAnnouncementIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(annKey)) next.delete(annKey);
                        else next.add(annKey);
                        return next;
                      })
                    }
                    className="text-[11px] font-medium text-[var(--cadence-accent-text)] hover:underline"
                  >
                    {isExpanded ? 'Show less' : 'Read more'}
                  </button>
                )}
                {ann.materials && ann.materials.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1 text-[11px]">
                    {ann.materials.map((mat, mIdx) =>
                      mat.url ? (
                        <a
                          key={`${ann.id}_m_${mIdx}`}
                          href={mat.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border-[var(--cadence-border)] px-2 py-0.5 text-[var(--cadence-accent-text)] hover:underline"
                        >
                          <span>{mat.title}</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      ) : (
                        <span
                          key={`${ann.id}_m_${mIdx}`}
                          className="inline-flex items-center rounded-md border-[var(--cadence-border)] px-2 py-0.5 text-[var(--cadence-ink-soft)]"
                        >
                          {mat.title}
                        </span>
                      )
                    )}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setNewTitle(ann.text.split('\n')[0].slice(0, 120));
                      setShowAddForm(true);
                      setTab('pending');
                    }}
                    className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)]"
                  >
                    + Turn into Task
                  </button>
                  {ann.alternateLink && (
                    <a
                      href={ann.alternateLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] inline-flex items-center gap-1 hover:underline"
                    >
                      <span>Open in Classroom</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              </div>
              );
            })}
            {announcementsWindow.hasMore ? (
              <button
                type="button"
                onClick={() => announcementsWindow.showMore()}
                className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs hover:bg-[var(--cadence-bg-soft)]"
              >
                Show more
              </button>
            ) : announcementsWindow.shown > 6 ? (
              <button
                type="button"
                onClick={() => announcementsWindow.showLess()}
                className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs hover:bg-[var(--cadence-bg-soft)]"
              >
                Show less
              </button>
            ) : null}
            </>
          )}
        </section>
      ) : (
      /* Tasks List */
      <section className="rounded-2xl cadence-panel overflow-hidden divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
        {filteredList.length === 0 ? (
          <div className="p-8 text-center text-xs text-[var(--cadence-ink-soft)]">
            {tab === 'pending'
              ? 'No pending assignments right now.'
              : tab === 'missed'
                ? 'No missed assignments.'
                : 'No completed assignments yet.'}
          </div>
        ) : (<>
          {tasksWindow.visible.map(({ task, priority }) => {
            const course = courses.find((c) => c.id === task.courseId);
            const subtasks = Object.values(task.subtasksById || {});
            const isNew = Boolean(task.firstSeenAt && !task.openedAt);
            const isDueToday = Boolean(
              !priority.excluded &&
                !priority.isOverdue &&
                task.dueAtUtc &&
                getLocalDateParts(new Date(task.dueAtUtc), profile.timeZone).dateLocal === todayLocalStr
            );
            const scoreColor =
              priority.total >= 75
                ? 'text-[#B91C1C] dark:text-[#F87171]'
                : priority.total >= 55
                  ? 'text-[#B45309] dark:text-[#FBBF24]'
                  : 'text-[var(--cadence-accent-text)]';

            return (
              <div
                key={task.id}
                onClick={() => void markTaskOpened(task.id)}
                className="p-5 space-y-3"
              >
                <div className="flex items-start gap-3">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void saveTask({ ...task, completed: !task.completed });
                    }}
                    className={`mt-0.5 w-6 h-6 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                      task.completed
                        ? 'bg-[#15803D] border-[#15803D] text-white'
                        : 'border-[var(--cadence-border)] dark:border-[var(--cadence-border)] hover:border-[var(--cadence-accent)]'
                    }`}
                    aria-label={task.completed ? 'Mark incomplete' : 'Mark complete'}
                  >
                    {task.completed && <Check className="w-3.5 h-3.5 cadence-pop" />}
                  </button>

                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3
                          className={`text-sm font-semibold text-[var(--cadence-ink)] ${
                            task.completed ? 'line-through text-[var(--cadence-ink-soft)]' : ''
                          }`}
                        >
                          {task.title}
                        </h3>
                        {isDueToday && (
                          <span className="px-2 py-0.5 rounded-full bg-[#DBEAFE] dark:bg-[var(--cadence-bg-soft)]/60 text-[11px] font-semibold text-[var(--cadence-accent-text)]">
                            Due today
                          </span>
                        )}
                        {!priority.excluded && priority.isOverdue && (
                          <span className="px-2 py-0.5 rounded-full bg-[#FEE2E2] dark:bg-[#7F1D1D]/50 text-[11px] font-semibold text-[#B91C1C] dark:text-[#FCA5A5]">
                            Missed
                          </span>
                        )}
                      </div>
                      {!priority.excluded && (
                        <span className={`font-mono text-base font-bold tabular-nums shrink-0 ${scoreColor}`}>
                          {priority.total}
                        </span>
                      )}
                    </div>

                    <div className="text-xs text-[var(--cadence-ink-soft)] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>{course ? courseDisplayName(course) : task.subjectLabel || 'General'}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {task.dueAtUtc
                          ? formatUtcForDisplay(task.dueAtUtc, profile.timeZone, { hasDueTime: task.hasDueTime })
                          : 'No due date'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">{task.source}</span>
                      {task.classroomSubmissionState && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{task.classroomSubmissionState}</span>
                        </>
                      )}
                      {isNew && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-[var(--cadence-accent-text)]">New</span>
                        </>
                      )}
                      {task.isSample && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-[var(--cadence-ink-soft)]">Sample</span>
                        </>
                      )}
                    </div>

                    {/* Exact transparent Why line (L1) */}
                    <p className="text-[11px] font-mono text-[var(--cadence-ink-soft)]">
                      {priority.whyLine}
                    </p>
                  </div>
                </div>

                {/* Inline Priority Controls + Actions */}
                {!task.completed && (
                  <div className="pl-9 flex flex-wrap items-center gap-2 text-xs">
                    <label className="inline-flex items-center gap-1.5 text-[var(--cadence-ink-soft)]">
                      <span>Weight %</span>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={typeof task.weightPct === 'number' ? task.weightPct : ''}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const nextVal = raw === '' ? null : Math.max(0, Math.min(100, Number(raw)));
                          void saveTask({ ...task, weightPct: nextVal });
                        }}
                        placeholder="—"
                        className="w-16 min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 font-mono text-xs md-compact"
                      />
                    </label>

                    <select
                      value={task.effort}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => void saveTask({ ...task, effort: e.target.value as TaskEffort })}
                      className="min-h-[44px] rounded-lg bg-[var(--cadence-bg-soft)] border-[var(--cadence-border)] px-2 text-xs md-compact"
                      aria-label="Task effort"
                    >
                      <option value="low">Low effort</option>
                      <option value="medium">Med effort</option>
                      <option value="high">High effort</option>
                    </select>

                    {flags.focusSessionsEnabled && (
                      <button
                        type="button"
                        data-testid="task-focus-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setFocusModalTask(task);
                        }}
                        className="min-h-[44px] px-2.5 rounded-lg border border-[#047857]/40 text-[#047857] dark:text-[#34D399] hover:bg-[#ECFDF5] dark:hover:bg-[#052E16]/40 inline-flex items-center gap-1 font-medium"
                      >
                        <Timer className="w-3.5 h-3.5" />
                        <span>Focus</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={splittingId === task.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleSplitTask(task);
                      }}
                      className="min-h-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)] inline-flex items-center gap-1 font-medium"
                    >
                      {splittingId === task.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 text-[var(--cadence-accent-text)]" />
                      )}
                      <span>Split Subtasks</span>
                    </button>

                    {task.dueAtUtc && hasGoogleToken && !task.calendarEventId && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          scheduleCadenceAlert({
                            targetKind: 'task',
                            targetId: task.id,
                            summary: `${course ? `${courseDisplayName(course)}: ` : ''}${task.title}`,
                            startUtc: task.dueAtUtc!,
                            popupMinutesBefore: 60,
                          });
                        }}
                        className="min-h-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-ink)] hover:bg-[var(--cadence-bg-soft)] inline-flex items-center gap-1 font-medium"
                      >
                        <Bell className="w-3.5 h-3.5 text-[#15803D] dark:text-[#34D399]" />
                        <span>Add Cal Alert</span>
                      </button>
                    )}

                    {task.calendarEventId && hasGoogleToken && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeCadenceAlert({
                            targetKind: 'task',
                            targetId: task.id,
                            calendarEventId: task.calendarEventId!,
                            summary: task.title,
                          });
                        }}
                        className="min-h-[44px] px-2.5 rounded-lg border border-[#15803D]/30 text-[#15803D] dark:text-[#34D399] inline-flex items-center gap-1 font-medium"
                      >
                        <BellOff className="w-3.5 h-3.5" />
                        <span>Remove Cal Alert</span>
                      </button>
                    )}

                    {task.dueAtUtc && !hasGoogleToken && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDownloadIcs(task);
                        }}
                        className="min-h-[44px] px-2.5 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-ink-soft)] inline-flex items-center gap-1"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>.ics Alert</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void deleteTask(task.id);
                        showToast('Deleted task.');
                      }}
                      className="min-h-[44px] px-2 text-[var(--cadence-ink-soft)] hover:text-[#B91C1C] ml-auto"
                      aria-label="Delete task"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* Subtasks list */}
                {subtasks.length > 0 && (
                  <div className="pl-9 pt-1 space-y-1.5">
                    {subtasks.map((st) => (
                      <label
                        key={st.id}
                        onClick={(e) => e.stopPropagation()}
                        className="flex items-center justify-between gap-2 text-xs text-[var(--cadence-ink-soft)] cursor-pointer"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={st.done}
                            onChange={() => void handleToggleSubtask(task, st.id)}
                            className="w-4 h-4 accent-[#2563EB]"
                          />
                          <span className={st.done ? 'line-through text-[var(--cadence-ink-soft)]' : 'text-[var(--cadence-ink)]'}>
                            {st.title}
                          </span>
                        </span>
                        {st.dueAtUtc && (
                          <span className="font-mono text-[11px] text-[var(--cadence-ink-soft)] shrink-0">
                            {formatUtcForDisplay(st.dueAtUtc, profile.timeZone, { includeTime: false })}
                          </span>
                        )}
                      </label>
                    ))}
                  </div>
                )}

                {task.transcript && (
                  <div className="pl-9 text-[11px] text-[var(--cadence-ink-soft)] flex items-center gap-1.5">
                    <Calendar className="w-3 h-3 shrink-0" />
                    <span className="truncate">Voice note: &ldquo;{task.transcript}&rdquo;</span>
                  </div>
                )}
              </div>
            );
          })}
          {tasksWindow.hasMore ? (
            <button
              type="button"
              onClick={() => tasksWindow.showMore()}
              className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs hover:bg-[var(--cadence-bg-soft)]"
            >
              Show more
            </button>
          ) : tasksWindow.shown > 6 ? (
            <button
              type="button"
              onClick={() => tasksWindow.showLess()}
              className="min-h-[44px] px-3 rounded-lg border-[var(--cadence-border)] text-[var(--cadence-accent-text)] text-xs hover:bg-[var(--cadence-bg-soft)]"
            >
              Show less
            </button>
          ) : null}
          </>
        )}
      </section>
      )}

      {(flags.whiteboardPhotosEnabled || flags.lectureRecapEnabled) && (
        <div className="space-y-4">
          <div className="text-[11px] font-mono text-[var(--cadence-ink-soft)]">
            Active priority preset: {activePriorityMeta.label} ({activePriorityMeta.weightsLabel})
          </div>
          {flags.whiteboardPhotosEnabled && (
            <Suspense
              fallback={
                <div className="rounded-2xl cadence-panel overflow-hidden p-5 text-xs text-[var(--cadence-ink-soft)]">
                  Loading whiteboard notes…
                </div>
              }
            >
              <WhiteboardPhotosPanel />
            </Suspense>
          )}
          {flags.lectureRecapEnabled && (
            <Suspense
              fallback={
                <div className="rounded-2xl cadence-panel overflow-hidden p-5 text-xs text-[var(--cadence-ink-soft)]">
                  Loading lecture recap…
                </div>
              }
            >
              <LectureRecapPanel />
            </Suspense>
          )}
        </div>
      )}

      <Suspense fallback={null}>
        {weekPlannerOpen && flags.planMyDayEnabled && (
          <StudyPlannerModal mode="week" onClose={() => setWeekPlannerOpen(false)} />
        )}
        {focusModalTask !== undefined && flags.focusSessionsEnabled && (
          <FocusSessionModal
            initialTask={focusModalTask}
            onClose={() => setFocusModalTask(undefined)}
          />
        )}
      </Suspense>
    </div>
  );
};
