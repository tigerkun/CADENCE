import React, { useMemo, useState } from 'react';
import { BookOpen, CalendarPlus, Check, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useCadence } from '../services/store';
import { courseDisplayName } from '../lib/courseLabels';
import { getLocalDateParts } from '../lib/dates';
import {
  SyllabusTopicsResponseSchema,
  computeExamPrepProgress,
  generateExamRevisionSchedule,
  revisionSessionToStudyBlock,
} from '../lib/examPrep';
import {
  SCHEMA_VERSION,
  type ExamPrepPlan,
  type ExamPrepTopic,
  type TopicConfidence,
} from '../types/cadence';

const CONF_ORDER: TopicConfidence[] = ['low', 'medium', 'high'];

export const ExamPrepPanel: React.FC = () => {
  const {
    profile,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    courses,
    attendanceLogs,
    messSchedule,
    gymDays,
    calendarEvents,
    studyBlocks,
    examPrepPlans,
    saveExamPrepPlan,
    saveStudyBlock,
    getServerAuthHeaders,
    showToast,
    user,
  } = useCadence();

  const tz = profile.timeZone || 'Asia/Kolkata';
  const todayLocal = useMemo(() => getLocalDateParts(new Date(), tz).dateLocal, [tz]);
  const ownerId = user?.uid || profile.ownerId || 'local_student';

  const exams = useMemo(
    () =>
      academicEvents
        .filter((e) => e.type === 'exam')
        .sort((a, b) => a.startDate.localeCompare(b.startDate)),
    [academicEvents]
  );

  const [selectedExamId, setSelectedExamId] = useState<string>(exams[0]?.id || '');
  const activeExam = useMemo(
    () => exams.find((e) => e.id === selectedExamId) ?? exams[0] ?? null,
    [exams, selectedExamId]
  );

  const activePlan = useMemo(
    () => (activeExam ? examPrepPlans.find((p) => p.examEventId === activeExam.id) : undefined),
    [activeExam, examPrepPlans]
  );

  const [newTopicTitle, setNewTopicTitle] = useState('');
  const [newTopicConf, setNewTopicConf] = useState<TopicConfidence>('medium');

  // Optional AI syllabus import + review sheet state
  const [syllabusOpen, setSyllabusOpen] = useState(false);
  const [syllabusText, setSyllabusText] = useState('');
  const [isExtracting, setIsExtracting] = useState(false);
  const [reviewTopics, setReviewTopics] = useState<
    Array<{ title: string; suggestedConfidence: TopicConfidence; selected: boolean }>
  >([]);

  const progress = useMemo(
    () => (activeExam ? computeExamPrepProgress(activePlan, activeExam.startDate, todayLocal) : null),
    [activeExam, activePlan, todayLocal]
  );

  const revisionSchedule = useMemo(() => {
    if (!activeExam || !activePlan || activePlan.topics.length === 0) return null;
    return generateExamRevisionSchedule({
      exam: activeExam,
      plan: activePlan,
      todayLocal,
      courses,
      term: academicTerm,
      academicEvents,
      dayOrderOverrides,
      attendanceLogs,
      messSchedule,
      gymDays,
      calendarEvents,
      acceptedStudyBlocks: studyBlocks,
      wakeTimeLocal: profile.wakeTimeLocal,
      sleepTimeLocal: profile.sleepTimeLocal,
      timeZone: tz,
    });
  }, [
    activeExam,
    activePlan,
    todayLocal,
    courses,
    academicTerm,
    academicEvents,
    dayOrderOverrides,
    attendanceLogs,
    messSchedule,
    gymDays,
    calendarEvents,
    studyBlocks,
    profile.wakeTimeLocal,
    profile.sleepTimeLocal,
    tz,
  ]);

  const persistTopics = async (topics: ExamPrepTopic[]) => {
    if (!activeExam) return;
    const plan: ExamPrepPlan = {
      ownerId,
      id: activePlan?.id || activeExam.id,
      examEventId: activeExam.id,
      courseId: activeExam.courseId,
      topics,
      updatedAtUtc: new Date().toISOString(),
      schemaVersion: SCHEMA_VERSION,
    };
    await saveExamPrepPlan(plan);
  };

  const handleAddTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTopicTitle.trim();
    if (!title || !activeExam) return;
    const existing = activePlan?.topics ?? [];
    await persistTopics([
      ...existing,
      {
        id: `topic_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title,
        done: false,
        confidence: newTopicConf,
      },
    ]);
    setNewTopicTitle('');
  };

  const handleToggleDone = async (topicId: string) => {
    const existing = activePlan?.topics ?? [];
    await persistTopics(
      existing.map((t) => (t.id === topicId ? { ...t, done: !t.done } : t))
    );
  };

  const handleCycleConfidence = async (topicId: string) => {
    const existing = activePlan?.topics ?? [];
    await persistTopics(
      existing.map((t) => {
        if (t.id !== topicId) return t;
        const nextIdx = (CONF_ORDER.indexOf(t.confidence) + 1) % CONF_ORDER.length;
        return { ...t, confidence: CONF_ORDER[nextIdx] };
      })
    );
  };

  const handleDeleteTopic = async (topicId: string) => {
    const existing = activePlan?.topics ?? [];
    await persistTopics(existing.filter((t) => t.id !== topicId));
  };

  const handleExtractSyllabus = async () => {
    if (!activeExam || syllabusText.trim().length < 5) {
      showToast('Paste syllabus text first.');
      return;
    }
    setIsExtracting(true);
    try {
      const headers = await getServerAuthHeaders();
      const course = courses.find((c) => c.id === activeExam.courseId);
      const res = await fetch('/api/ai/syllabus-topics', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          syllabusText,
          courseLabel: courseDisplayName(course),
          examTitle: activeExam.title,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Failed to extract syllabus topics.' }));
        showToast(err.error || 'Syllabus extraction failed.');
        return;
      }
      const raw = await res.json();
      const parsed = SyllabusTopicsResponseSchema.safeParse(raw);
      if (!parsed.success) {
        showToast('Syllabus response did not match expected schema.');
        return;
      }
      setReviewTopics(
        parsed.data.topics.map((t) => ({
          title: t.title,
          suggestedConfidence: t.suggestedConfidence ?? 'medium',
          selected: true,
        }))
      );
    } catch {
      showToast('Network error extracting syllabus topics.');
    } finally {
      setIsExtracting(false);
    }
  };

  const handleConfirmImportedTopics = async () => {
    const chosen = reviewTopics.filter((t) => t.selected && t.title.trim());
    if (chosen.length === 0) return;
    const existing = activePlan?.topics ?? [];
    const added: ExamPrepTopic[] = chosen.map((t, idx) => ({
      id: `topic_ai_${Date.now()}_${idx}`,
      title: t.title.trim(),
      done: false,
      confidence: t.suggestedConfidence,
    }));
    await persistTopics([...existing, ...added]);
    setReviewTopics([]);
    setSyllabusText('');
    setSyllabusOpen(false);
  };

  if (exams.length === 0) {
    return (
      <div
        data-testid="exam-prep-panel"
        className="rounded-2xl border border-dashed border-zinc-300 dark:border-zinc-700 p-6 text-center space-y-2"
      >
        <BookOpen className="w-7 h-7 mx-auto text-zinc-400" />
        <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
          No Exams Scheduled Yet
        </h3>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Add an exam event in your Calendar tab to unlock topic checklists, confidence tracking, and automatic backward revision plans.
        </p>
      </div>
    );
  }

  return (
    <div data-testid="exam-prep-panel" className="space-y-4">
      {/* Exam picker chips */}
      <div className="flex flex-wrap gap-2">
        {exams.map((ex) => {
          const isActive = activeExam?.id === ex.id;
          return (
            <button
              key={ex.id}
              type="button"
              onClick={() => setSelectedExamId(ex.id)}
              className={`min-h-[44px] px-3 rounded-xl text-sm font-medium border text-left ${
                isActive
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200 border-zinc-200 dark:border-zinc-800'
              }`}
            >
              {ex.title} · {ex.startDate}
            </button>
          );
        })}
      </div>

      {activeExam && progress && (
        <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                {activeExam.title}
              </h3>
              <p className="text-xs text-zinc-600 dark:text-zinc-400">
                {activeExam.startDate} · {progress.countdownLabel} · {progress.doneTopics}/{progress.totalTopics} topics ({progress.progressPct}%)
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSyllabusOpen((o) => !o)}
              data-testid="exam-import-syllabus-toggle"
              className="min-h-[44px] px-3 rounded-xl border border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Sparkles className="w-4 h-4" />
              Import Syllabus (AI)
            </button>
          </div>

          {/* Progress Bar */}
          <div className="h-2.5 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
            <div
              className="cadence-bar-fill h-full bg-indigo-600 dark:bg-indigo-500 transition-all"
              style={{ width: `${progress.progressPct}%` }}
            />
          </div>

          {/* Optional AI Syllabus Importer + Review Sheet */}
          {syllabusOpen && (
            <div className="rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/50 dark:bg-indigo-950/20 p-3 space-y-3">
              <div className="text-xs font-semibold text-indigo-900 dark:text-indigo-200">
                Paste Syllabus Text (1 cached AI call · Review before saving)
              </div>
              <textarea
                rows={4}
                value={syllabusText}
                onChange={(e) => setSyllabusText(e.target.value)}
                placeholder="Paste units/topics from your course syllabus..."
                data-testid="syllabus-textarea"
                className="w-full p-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
              />
              <button
                type="button"
                disabled={isExtracting}
                onClick={() => void handleExtractSyllabus()}
                data-testid="syllabus-extract-btn"
                className="min-h-[44px] px-4 rounded-xl bg-indigo-600 text-white text-sm font-medium disabled:opacity-50"
              >
                {isExtracting ? 'Extracting...' : 'Extract Topics for Review'}
              </button>

              {reviewTopics.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-indigo-200 dark:border-indigo-800" data-testid="syllabus-review-sheet">
                  <div className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                    Review Extracted Topics ({reviewTopics.filter((t) => t.selected).length} selected)
                  </div>
                  {reviewTopics.map((rt, idx) => (
                    <label
                      key={`${rt.title}_${idx}`}
                      className="flex items-center gap-2 text-sm text-zinc-800 dark:text-zinc-200 min-h-[44px]"
                    >
                      <input
                        type="checkbox"
                        checked={rt.selected}
                        onChange={(e) =>
                          setReviewTopics((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, selected: e.target.checked } : item))
                          )
                        }
                        className="w-5 h-5"
                      />
                      <span className="flex-1 break-words">{rt.title}</span>
                      <span className="text-xs text-zinc-500">{rt.suggestedConfidence}</span>
                    </label>
                  ))}
                  <button
                    type="button"
                    onClick={() => void handleConfirmImportedTopics()}
                    data-testid="syllabus-confirm-save-btn"
                    className="min-h-[44px] px-4 rounded-xl bg-emerald-600 text-white text-sm font-semibold"
                  >
                    Save Selected Topics
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Add Topic Form */}
          <form onSubmit={(e) => void handleAddTopic(e)} className="flex flex-wrap gap-2">
            <input
              type="text"
              value={newTopicTitle}
              onChange={(e) => setNewTopicTitle(e.target.value)}
              placeholder="Add exam topic (e.g. Deadlocks & Banker's Algo)"
              data-testid="exam-topic-input"
              className="flex-1 min-w-[180px] min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
            />
            <select
              value={newTopicConf}
              onChange={(e) => setNewTopicConf(e.target.value as TopicConfidence)}
              aria-label="Topic confidence"
              className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
            >
              <option value="low">Low conf</option>
              <option value="medium">Med conf</option>
              <option value="high">High conf</option>
            </select>
            <button
              type="submit"
              data-testid="exam-topic-add-btn"
              className="min-h-[44px] px-4 rounded-xl bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-sm font-semibold inline-flex items-center gap-1"
            >
              <Plus className="w-4 h-4" />
              Add
            </button>
          </form>

          {/* Topic Checklist */}
          <div className="space-y-2">
            {(activePlan?.topics ?? []).length === 0 ? (
              <p className="text-sm text-zinc-600 dark:text-zinc-400">
                Add topics above or paste your syllabus to generate a backward revision schedule.
              </p>
            ) : (
              (activePlan?.topics ?? []).map((topic) => (
                <div
                  key={topic.id}
                  data-testid="exam-topic-row"
                  className="rounded-xl border border-zinc-200 dark:border-zinc-800 px-3 py-2 flex items-center justify-between gap-2"
                >
                  <button
                    type="button"
                    onClick={() => void handleToggleDone(topic.id)}
                    className="min-h-[44px] flex-1 flex items-center gap-2.5 text-left min-w-0"
                  >
                    <span
                      className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 ${
                        topic.done
                          ? 'bg-emerald-600 border-emerald-600 text-white'
                          : 'border-zinc-400 dark:border-zinc-600'
                      }`}
                    >
                      {topic.done && <Check className="w-3.5 h-3.5" />}
                    </span>
                    <span
                      className={`text-sm break-words ${
                        topic.done
                          ? 'line-through text-zinc-500'
                          : 'text-zinc-900 dark:text-zinc-100'
                      }`}
                    >
                      {topic.title}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCycleConfidence(topic.id)}
                    className={`min-h-[44px] px-2.5 rounded-lg text-xs font-semibold shrink-0 ${
                      topic.confidence === 'low'
                        ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-200'
                        : topic.confidence === 'medium'
                          ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200'
                          : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200'
                    }`}
                  >
                    {topic.confidence}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteTopic(topic.id)}
                    aria-label={`Remove ${topic.title}`}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center text-zinc-500 hover:text-rose-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))
            )}
          </div>

          {/* Backward Revision Schedule */}
          {revisionSchedule && (
            <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
              <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Backward Revision Plan ({revisionSchedule.sessions.length} sessions)
              </div>
              {revisionSchedule.fallbackMessage && (
                <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 p-3 text-xs text-amber-900 dark:text-amber-200">
                  {revisionSchedule.fallbackMessage}
                </div>
              )}
              <div className="space-y-2">
                {revisionSchedule.sessions.slice(0, 8).map((sess) => (
                  <div
                    key={sess.sessionKey}
                    data-testid="revision-session-row"
                    className="rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 p-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100 break-words">
                        {sess.topicTitle}
                      </div>
                      <div className="text-xs text-zinc-600 dark:text-zinc-400">
                        {sess.dateLocal} · {sess.startLocal}–{sess.endLocal} ·{' '}
                        {sess.pass === 'weak_repeat'
                          ? 'Weak-topic repeat'
                          : sess.pass === 'final_review'
                            ? 'Final review pass'
                            : 'First pass'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        void saveStudyBlock(
                          revisionSessionToStudyBlock(sess, activeExam, ownerId)
                        )
                      }
                      className="min-h-[44px] px-3 rounded-xl bg-indigo-600 text-white text-xs font-semibold inline-flex items-center gap-1 shrink-0"
                    >
                      <CalendarPlus className="w-3.5 h-3.5" />
                      Add Block
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ExamPrepPanel;
