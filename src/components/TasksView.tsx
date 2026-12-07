import React, { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  BellOff,
  Calendar,
  CalendarRange,
  Check,
  Download,
  Loader2,
  Mic,
  Plus,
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
    courses,
    tasks,
    pendingShortcutExtracts,
    hasGoogleToken,
    isOnline,
    saveTask,
    deleteTask,
    markTaskOpened,
    dismissShortcutExtract,
    scheduleCadenceAlert,
    removeCadenceAlert,
    getServerAuthHeaders,
    showToast,
  } = useCadence();

  const [tab, setTab] = useState<'active' | 'stale' | 'completed'>('active');
  const [courseFilter, setCourseFilter] = useState<string>('all');
  const [showAddForm, setShowAddForm] = useState(false);
  const [showExtractBox, setShowExtractBox] = useState(false);
  const [splittingId, setSplittingId] = useState<string | null>(null);
  const [pendingVoice, setPendingVoice] = useState<PendingVoiceRecording[]>([]);
  const [weekPlannerOpen, setWeekPlannerOpen] = useState(false);
  const [focusModalTask, setFocusModalTask] = useState<TaskItem | null | undefined>(undefined);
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

  const { activeRanked, staleOverdue, completed } = useMemo(
    () => partitionAndRankTasks(tasks, new Date(), uiPrefs.priorityPreset),
    [tasks, uiPrefs.priorityPreset]
  );
  const activePriorityMeta = PRIORITY_PRESET_META[uiPrefs.priorityPreset];

  const filteredList = useMemo(() => {
    const base = tab === 'active' ? activeRanked : tab === 'stale' ? staleOverdue : completed;
    if (courseFilter === 'all') return base;
    return base.filter((x) => x.task.courseId === courseFilter);
  }, [activeRanked, completed, courseFilter, staleOverdue, tab]);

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
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[#111827] dark:text-[#F1F5F9]">
            Tasks &amp; Assignments
          </h1>
          <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
            Transparent 50/30/20 priority scoring · Classroom sync · Voice &amp; announcement extraction
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {flags.planMyDayEnabled && (
            <button
              type="button"
              data-testid="open-plan-my-week-btn"
              onClick={() => setWeekPlannerOpen(true)}
              className="min-h-[44px] px-3.5 rounded-xl border border-[#2563EB]/40 bg-[#EFF6FF] dark:bg-[#172554]/50 text-xs font-semibold text-[#1D4ED8] dark:text-[#93C5FD] inline-flex items-center gap-1.5"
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
              className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-white dark:bg-[#161922] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] inline-flex items-center gap-1.5"
            >
              <Timer className="w-4 h-4 text-[#059669] dark:text-[#34D399]" />
              <span>Focus</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowExtractBox((v) => !v)}
            className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-white dark:bg-[#161922] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] inline-flex items-center gap-1.5"
          >
            <Upload className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA]" />
            <span>Paste / Screenshot</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="min-h-[44px] px-3.5 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] bg-white dark:bg-[#161922] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>New Task</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenVoiceCapture(null, null)}
            className="min-h-[44px] px-4 rounded-xl bg-[#2563EB] text-white text-xs font-medium hover:bg-[#1D4ED8] inline-flex items-center gap-1.5"
          >
            <Mic className="w-4 h-4" />
            <span>Dictate HW</span>
          </button>
        </div>
      </div>

      {/* Spike (b): Lock-Screen iOS Shortcut Dictated Task Inbox (/api/ai/extract) */}
      {pendingShortcutExtracts.length > 0 && (
        <section className="rounded-2xl bg-[#EFF6FF] dark:bg-[#172554]/50 border border-[#2563EB]/30 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#1D4ED8] dark:text-[#93C5FD]">
              iPhone Shortcut Inbox ({pendingShortcutExtracts.length} pending)
            </h2>
            <span className="text-xs text-[#1E40AF] dark:text-[#BFDBFE]">
              Dictated via Shortcut · Ready to save
            </span>
          </div>
          <div className="divide-y divide-[#2563EB]/15">
            {pendingShortcutExtracts.map((entry) => (
              <div key={entry.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="space-y-0.5 min-w-0">
                  <div className="font-medium text-[#111827] dark:text-[#F1F5F9]">
                    {entry.tasks.map((t) => t.title).join(' · ')}
                  </div>
                  {entry.transcript && (
                    <div className="text-[#4B5563] dark:text-[#94A3B8] truncate">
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
                    className="min-h-[36px] px-3 rounded-lg bg-[#2563EB] text-white font-medium hover:bg-[#1D4ED8]"
                  >
                    Save ({entry.tasks.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => void dismissShortcutExtract(entry.id)}
                    className="min-h-[36px] px-2 text-[#4B5563] dark:text-[#94A3B8]"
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
            <h2 className="text-sm font-semibold text-[#B45309] dark:text-[#FBBF24]">
              Offline Voice Queue ({pendingVoice.length} pending)
            </h2>
            <span className="text-xs text-[#B45309] dark:text-[#FBBF24]">
              {isOnline ? 'Back online — ready to transcribe' : 'Waiting for connection'}
            </span>
          </div>
          <div className="divide-y divide-[#F59E0B]/20">
            {pendingVoice.map((rec) => (
              <div key={rec.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                <span className="text-[#111827] dark:text-[#F1F5F9]">
                  Voice note ({rec.durationSec}s) · Recorded {formatUtcForDisplay(rec.createdAtUtc, profile.timeZone)}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!isOnline}
                    onClick={() => onOpenVoiceCapture(rec.activeCourseId ?? null, rec)}
                    className="min-h-[36px] px-3 rounded-lg bg-[#2563EB] text-white font-medium disabled:opacity-50"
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
                    className="min-h-[36px] px-2 text-[#B91C1C]"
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
        <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3">
          <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
            Extract Assignments from WhatsApp / Announcement / Whiteboard Photo
          </h2>
          <textarea
            rows={3}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder="Paste a professor message, WhatsApp class announcement, or upload a whiteboard photo below…"
            className="w-full rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={extracting || !pasteText.trim()}
              onClick={() => void handleExtractFromPaste()}
              className="min-h-[44px] px-4 rounded-xl bg-[#2563EB] text-white text-xs font-medium disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              {extracting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              <span>Extract from Text</span>
            </button>
            <label className="min-h-[44px] px-4 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium text-[#111827] dark:text-[#F1F5F9] inline-flex items-center gap-1.5 cursor-pointer">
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
            <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-[#111827] dark:text-[#F1F5F9]">
                Extracted {extractedPreview.length} item(s) — confirm before saving:
              </div>
              {extractedPreview.map((item, idx) => (
                <div key={idx} className="text-xs text-[#4B5563] dark:text-[#94A3B8]">
                  • <span className="font-medium text-[#111827] dark:text-[#F1F5F9]">{item.title}</span>{' '}
                  {item.subjectHint ? `(${item.subjectHint})` : ''} · Effort: {item.effort}
                </div>
              ))}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void handleConfirmExtracted()}
                  className="min-h-[40px] px-4 rounded-lg bg-[#2563EB] text-white text-xs font-medium"
                >
                  Save All
                </button>
                <button
                  type="button"
                  onClick={() => setExtractedPreview(null)}
                  className="min-h-[40px] px-3 rounded-lg text-xs text-[#6B7280] dark:text-[#94A3B8]"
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
          className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 space-y-3"
        >
          <h2 className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">New Assignment</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Assignment title"
              className="min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
            />
            <select
              value={newCourseId}
              onChange={(e) => setNewCourseId(e.target.value)}
              className="min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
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
              className="min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
            />
            <input
              type="time"
              value={newTime}
              onChange={(e) => setNewTime(e.target.value)}
              className="min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
            />
            <input
              type="number"
              min={0}
              max={100}
              value={newWeight}
              onChange={(e) => setNewWeight(e.target.value)}
              placeholder="Weight % (optional, 0 valid)"
              className="min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
            />
            <select
              value={newEffort}
              onChange={(e) => setNewEffort(e.target.value as TaskEffort)}
              className="min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3"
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
              className="min-h-[44px] px-4 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-xs font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="min-h-[44px] px-5 rounded-xl bg-[#2563EB] text-white text-xs font-medium hover:bg-[#1D4ED8]"
            >
              Add Assignment
            </button>
          </div>
        </form>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex gap-1 p-1 rounded-xl bg-[#ECEFF5] dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38]">
          <button
            type="button"
            onClick={() => setTab('active')}
            className={`min-h-[40px] px-3.5 rounded-lg text-xs font-medium ${
              tab === 'active'
                ? 'bg-white dark:bg-[#1E222E] text-[#111827] dark:text-[#F1F5F9]'
                : 'text-[#4B5563] dark:text-[#94A3B8]'
            }`}
          >
            Active ({activeRanked.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('stale')}
            className={`min-h-[40px] px-3.5 rounded-lg text-xs font-medium ${
              tab === 'stale'
                ? 'bg-white dark:bg-[#1E222E] text-[#111827] dark:text-[#F1F5F9]'
                : 'text-[#4B5563] dark:text-[#94A3B8]'
            }`}
          >
            Stale 14d+ ({staleOverdue.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('completed')}
            className={`min-h-[40px] px-3.5 rounded-lg text-xs font-medium ${
              tab === 'completed'
                ? 'bg-white dark:bg-[#1E222E] text-[#111827] dark:text-[#F1F5F9]'
                : 'text-[#4B5563] dark:text-[#94A3B8]'
            }`}
          >
            Completed ({completed.length})
          </button>
        </div>

        <select
          value={courseFilter}
          onChange={(e) => setCourseFilter(e.target.value)}
          className="min-h-[44px] rounded-xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-xs md-compact"
          aria-label="Filter tasks by course"
        >
          <option value="all">All courses</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.code} · {c.name}
            </option>
          ))}
        </select>
      </div>

      {/* Tasks List */}
      <section className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] divide-y divide-[#E4E7EF] dark:divide-[#262B38]">
        {filteredList.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#6B7280] dark:text-[#94A3B8]">
            No assignments in this view.
          </div>
        ) : (
          filteredList.map(({ task, priority }) => {
            const course = courses.find((c) => c.id === task.courseId);
            const subtasks = Object.values(task.subtasksById || {});
            const isNew = Boolean(task.firstSeenAt && !task.openedAt);
            const scoreColor =
              priority.total >= 75
                ? 'text-[#B91C1C] dark:text-[#F87171]'
                : priority.total >= 55
                  ? 'text-[#B45309] dark:text-[#FBBF24]'
                  : 'text-[#2563EB] dark:text-[#60A5FA]';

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
                        : 'border-[#CBD5E1] dark:border-[#475569] hover:border-[#2563EB]'
                    }`}
                    aria-label={task.completed ? 'Mark incomplete' : 'Mark complete'}
                  >
                    {task.completed && <Check className="w-3.5 h-3.5" />}
                  </button>

                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-start justify-between gap-3">
                      <h3
                        className={`text-sm font-semibold text-[#111827] dark:text-[#F1F5F9] ${
                          task.completed ? 'line-through text-[#4B5563] dark:text-[#94A3B8]' : ''
                        }`}
                      >
                        {task.title}
                      </h3>
                      {!priority.excluded && (
                        <span className={`font-mono text-base font-bold tabular-nums shrink-0 ${scoreColor}`}>
                          {priority.total}
                        </span>
                      )}
                    </div>

                    <div className="text-xs text-[#4B5563] dark:text-[#94A3B8] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>{course ? `${course.code} · ${course.name}` : task.subjectLabel || 'General'}</span>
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
                          <span className="font-semibold text-[#2563EB] dark:text-[#60A5FA]">New</span>
                        </>
                      )}
                      {task.isSample && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-[#6B7280] dark:text-[#94A3B8]">Sample</span>
                        </>
                      )}
                    </div>

                    {/* Exact transparent Why line (L1) */}
                    <p className="text-[11px] font-mono text-[#6B7280] dark:text-[#94A3B8]">
                      {priority.whyLine}
                    </p>
                  </div>
                </div>

                {/* Inline Priority Controls + Actions */}
                {!task.completed && (
                  <div className="pl-9 flex flex-wrap items-center gap-2 text-xs">
                    <label className="inline-flex items-center gap-1.5 text-[#4B5563] dark:text-[#94A3B8]">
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
                        className="w-16 min-h-[34px] rounded-lg bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-2 font-mono text-xs md-compact"
                      />
                    </label>

                    <select
                      value={task.effort}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => void saveTask({ ...task, effort: e.target.value as TaskEffort })}
                      className="min-h-[34px] rounded-lg bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-2 text-xs md-compact"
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
                      className="min-h-[34px] px-2.5 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1 font-medium"
                    >
                      {splittingId === task.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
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
                            summary: `${course ? `${course.code}: ` : ''}${task.title}`,
                            startUtc: task.dueAtUtc!,
                            popupMinutesBefore: 60,
                          });
                        }}
                        className="min-h-[34px] px-2.5 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-[#111827] dark:text-[#F1F5F9] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E] inline-flex items-center gap-1 font-medium"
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
                        className="min-h-[34px] px-2.5 rounded-lg border border-[#15803D]/30 text-[#15803D] dark:text-[#34D399] inline-flex items-center gap-1 font-medium"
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
                        className="min-h-[34px] px-2.5 rounded-lg border border-[#E4E7EF] dark:border-[#262B38] text-[#4B5563] dark:text-[#94A3B8] inline-flex items-center gap-1"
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
                      className="min-h-[34px] px-2 text-[#6B7280] dark:text-[#94A3B8] hover:text-[#B91C1C] ml-auto"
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
                        className="flex items-center justify-between gap-2 text-xs text-[#4B5563] dark:text-[#94A3B8] cursor-pointer"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={st.done}
                            onChange={() => void handleToggleSubtask(task, st.id)}
                            className="w-4 h-4 accent-[#2563EB]"
                          />
                          <span className={st.done ? 'line-through text-[#4B5563] dark:text-[#94A3B8]' : 'text-[#111827] dark:text-[#F1F5F9]'}>
                            {st.title}
                          </span>
                        </span>
                        {st.dueAtUtc && (
                          <span className="font-mono text-[11px] text-[#6B7280] dark:text-[#94A3B8] shrink-0">
                            {formatUtcForDisplay(st.dueAtUtc, profile.timeZone, { includeTime: false })}
                          </span>
                        )}
                      </label>
                    ))}
                  </div>
                )}

                {task.transcript && (
                  <div className="pl-9 text-[11px] text-[#6B7280] dark:text-[#94A3B8] flex items-center gap-1.5">
                    <Calendar className="w-3 h-3 shrink-0" />
                    <span className="truncate">Voice note: &ldquo;{task.transcript}&rdquo;</span>
                  </div>
                )}
              </div>
            );
          })
        )}
      </section>

      {(flags.whiteboardPhotosEnabled || flags.lectureRecapEnabled) && (
        <div className="space-y-4">
          <div className="text-[11px] font-mono text-[#6B7280] dark:text-[#94A3B8]">
            Active priority preset: {activePriorityMeta.label} ({activePriorityMeta.weightsLabel})
          </div>
          {flags.whiteboardPhotosEnabled && (
            <Suspense
              fallback={
                <div className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 text-xs text-[#6B7280] dark:text-[#94A3B8]">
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
                <div className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-5 text-xs text-[#6B7280] dark:text-[#94A3B8]">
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
