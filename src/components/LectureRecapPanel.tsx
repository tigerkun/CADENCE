import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckSquare, Mic, Sparkles, Square, Trash2 } from 'lucide-react';
import { getLocalDateParts } from '../lib/dates';
import {
  LECTURE_RECORDING_NOTICE,
  MAX_LECTURE_AUDIO_SECONDS,
  formatDurationMmSs,
  validateLectureAudioDuration,
} from '../lib/lectureRecap';
import { useCadence } from '../services/store';
import { SCHEMA_VERSION, type LectureRecapTaskDraft } from '../types/cadence';

interface PendingRecapReview {
  title: string;
  summaryBullets: string[];
  keyTerms: string[];
  examHints: string[];
  extractedTasks: LectureRecapTaskDraft[];
  selectedTaskIndices: number[];
  durationSeconds: number;
  audioDataUrl?: string;
}

export default function LectureRecapPanel() {
  const {
    lectureRecaps,
    courses,
    profile,
    user,
    saveLectureRecap,
    deleteLectureRecap,
    saveTask,
    getServerAuthHeaders,
    showToast,
  } = useCadence();

  const ownerId = user?.uid ?? profile.ownerId ?? 'local';
  const todayLocal = getLocalDateParts(new Date(), profile.timeZone).dateLocal;

  const [courseId, setCourseId] = useState<string>('');
  const [keepAudio, setKeepAudio] = useState<boolean>(false);
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [recordedAudio, setRecordedAudio] = useState<{
    base64: string;
    mimeType: string;
    dataUrl: string;
    durationSeconds: number;
  } | null>(null);
  const [transcriptText, setTranscriptText] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [review, setReview] = useState<PendingRecapReview | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const elapsedRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
    };
  }, []);

  const stopRecording = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    setIsRecording(false);
  };

  const startRecording = async () => {
    setErrorMsg(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setErrorMsg('Microphone recording is unavailable in this browser. Paste lecture notes below instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      chunksRef.current = [];
      elapsedRef.current = 0;
      setElapsedSeconds(0);
      setRecordedAudio(null);

      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' });
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || '');
          const base64 = dataUrl.split(',')[1] || '';
          setRecordedAudio({
            base64,
            mimeType: blob.type || 'audio/webm',
            dataUrl,
            durationSeconds: Math.max(1, elapsedRef.current),
          });
        };
        reader.readAsDataURL(blob);
      };

      recorderRef.current = rec;
      rec.start();
      setIsRecording(true);
      timerRef.current = window.setInterval(() => {
        elapsedRef.current += 1;
        setElapsedSeconds(elapsedRef.current);
        if (elapsedRef.current >= MAX_LECTURE_AUDIO_SECONDS) {
          stopRecording();
          showToast('Reached 30-minute lecture recording cap and stopped automatically.');
        }
      }, 1000);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Microphone permission denied.');
    }
  };

  const handleGenerateRecap = async () => {
    setErrorMsg(null);
    const dur = recordedAudio ? recordedAudio.durationSeconds : 60;
    const durCheck = validateLectureAudioDuration(dur);
    if (!durCheck.ok) {
      setErrorMsg(durCheck.error || 'Invalid recording duration.');
      return;
    }
    if (!recordedAudio && transcriptText.trim().length < 20) {
      setErrorMsg('Record audio (up to 30 min) or paste at least 20 characters of lecture notes first.');
      return;
    }

    setIsProcessing(true);
    try {
      const headers = await getServerAuthHeaders();
      const course = courses.find((c) => c.id === courseId);
      const res = await fetch('/api/ai/lecture-recap', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          audioBase64: recordedAudio?.base64,
          mimeType: recordedAudio?.mimeType,
          transcriptText: transcriptText.trim() || undefined,
          durationSeconds: dur,
          courseHint: course ? `${course.code} ${course.name}` : undefined,
        }),
      });
      const data = (await res.json()) as {
        title?: string;
        summaryBullets?: string[];
        keyTerms?: string[];
        examHints?: string[];
        extractedTasks?: LectureRecapTaskDraft[];
        cached?: boolean;
        error?: string;
      };
      if (!res.ok) {
        setErrorMsg(data.error || `Lecture recap failed (HTTP ${res.status}).`);
        return;
      }

      const tasksList = Array.isArray(data.extractedTasks) ? data.extractedTasks : [];
      setReview({
        title: data.title || 'Lecture Recap',
        summaryBullets: Array.isArray(data.summaryBullets) ? data.summaryBullets : [],
        keyTerms: Array.isArray(data.keyTerms) ? data.keyTerms : [],
        examHints: Array.isArray(data.examHints) ? data.examHints : [],
        extractedTasks: tasksList,
        selectedTaskIndices: tasksList.map((_, idx) => idx),
        durationSeconds: dur,
        audioDataUrl: keepAudio ? recordedAudio?.dataUrl : undefined,
      });
      // Immediately release recorded audio buffer unless keepAudio is checked
      if (!keepAudio) {
        setRecordedAudio(null);
      }
      showToast(
        data.cached
          ? 'Loaded cached lecture recap. Review tasks before saving.'
          : 'Recap ready — review before creating any tasks.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Network error generating lecture recap.');
    } finally {
      setIsProcessing(false);
    }
  };

  const toggleTaskIndex = (idx: number) => {
    setReview((prev) => {
      if (!prev) return null;
      const exists = prev.selectedTaskIndices.includes(idx);
      return {
        ...prev,
        selectedTaskIndices: exists
          ? prev.selectedTaskIndices.filter((i) => i !== idx)
          : [...prev.selectedTaskIndices, idx],
      };
    });
  };

  const handleConfirmSaveRecap = async () => {
    if (!review) return;
    const nowIso = new Date().toISOString();
    const recapId = `lrec_${Date.now().toString(36)}`;

    await saveLectureRecap(
      {
        ownerId,
        id: recapId,
        courseId: courseId || undefined,
        title: review.title.trim() || 'Lecture Recap',
        dateLocal: todayLocal,
        durationSeconds: review.durationSeconds,
        summaryBullets: review.summaryBullets,
        keyTerms: review.keyTerms,
        examHints: review.examHints,
        extractedTasks: review.extractedTasks,
        audioKept: keepAudio && Boolean(review.audioDataUrl),
        audioDataUrl: keepAudio ? review.audioDataUrl : undefined,
        updatedAtUtc: nowIso,
        schemaVersion: SCHEMA_VERSION,
      },
      keepAudio
    );

    let createdCount = 0;
    for (const idx of review.selectedTaskIndices) {
      const draft = review.extractedTasks[idx];
      if (!draft?.title) continue;
      await saveTask({
        ownerId,
        id: `task_recap_${Date.now().toString(36)}_${idx}`,
        title: draft.title,
        courseId: courseId || undefined,
        dueAtUtc: null,
        hasDueTime: false,
        effort: draft.effort ?? 'medium',
        completed: false,
        source: 'manual',
        notes: draft.dueDateHint ? `From lecture recap · Due hint: ${draft.dueDateHint}` : 'From lecture recap',
        subtasksById: {},
        firstSeenAt: nowIso,
        openedAt: null,
        updatedAtUtc: nowIso,
        schemaVersion: SCHEMA_VERSION,
      });
      createdCount += 1;
    }

    setReview(null);
    setRecordedAudio(null);
    setTranscriptText('');
    showToast(
      `Saved lecture recap${createdCount > 0 ? ` and ${createdCount} task${createdCount === 1 ? '' : 's'}` : ''}.`
    );
  };

  return (
    <section
      data-testid="lecture-recap-panel"
      className="rounded-2xl bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] p-4 sm:p-5 space-y-4"
    >
      <div>
        <h3 className="font-display font-bold text-sm flex items-center gap-2">
          <Mic className="w-4 h-4 cadence-accent-text shrink-0" />
          <span>Lecture Recap (30-Min Cap)</span>
        </h3>
        <p className="text-xs text-[#78716C] dark:text-[#A8A29E] mt-0.5">
          One cached AI call per lecture, strict JSON schema, counts against your daily AI cap, and reviews tasks before saving.
        </p>
      </div>

      {/* Persistent College Recording Policy Notice */}
      <div
        role="note"
        data-testid="lecture-policy-notice"
        className="rounded-xl bg-[#FEF3C7] dark:bg-[#451A03]/50 border border-[#F59E0B]/40 px-3.5 py-2.5 text-xs text-[#92400E] dark:text-[#FDE68A] flex items-start gap-2.5"
      >
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
        <span>{LECTURE_RECORDING_NOTICE}</span>
      </div>

      {/* Capture Controls */}
      <div className="space-y-3 rounded-xl bg-[#F5F3EE] dark:bg-[#292524] p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Course for lecture recap"
            value={courseId}
            onChange={(e) => setCourseId(e.target.value)}
            className="flex-1 min-w-[160px] min-h-[44px] rounded-xl border border-[#D9D4CB] dark:border-[#44403C] bg-white dark:bg-[#1C1917] px-3 text-base"
          >
            <option value="">General / No Course</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} · {c.name}
              </option>
            ))}
          </select>

          {!isRecording ? (
            <button
              type="button"
              onClick={() => void startRecording()}
              className="min-h-[44px] px-3.5 rounded-xl cadence-accent-bg text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Mic className="w-4 h-4" />
              <span>Record Audio</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={stopRecording}
              className="min-h-[44px] px-3.5 rounded-xl bg-[#B91C1C] text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Square className="w-4 h-4" />
              <span>Stop ({formatDurationMmSs(elapsedSeconds)} / 30:00)</span>
            </button>
          )}
        </div>

        {recordedAudio && (
          <div className="text-xs text-[#15803D] dark:text-[#4ADE80] font-medium">
            Audio captured ({formatDurationMmSs(recordedAudio.durationSeconds)}) — ready for 1-call recap.
          </div>
        )}

        <textarea
          rows={3}
          data-testid="lecture-transcript-input"
          value={transcriptText}
          onChange={(e) => setTranscriptText(e.target.value)}
          placeholder="Or paste lecture transcript / raw class notes (optional if audio recorded)…"
          className="w-full rounded-xl border border-[#D9D4CB] dark:border-[#44403C] bg-white dark:bg-[#1C1917] p-3 text-base"
        />

        <label className="flex items-start gap-2.5 text-xs cursor-pointer min-h-[40px]">
          <input
            type="checkbox"
            data-testid="lecture-keep-audio-checkbox"
            checked={keepAudio}
            onChange={(e) => setKeepAudio(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded"
          />
          <span>
            <span className="font-medium">Keep audio clip after processing</span>
            <span className="block text-[11px] text-[#78716C] dark:text-[#A8A29E]">
              Off by default — audio is deleted right after recap processing.
            </span>
          </span>
        </label>

        <button
          type="button"
          data-testid="lecture-generate-btn"
          disabled={isProcessing || isRecording}
          onClick={() => void handleGenerateRecap()}
          className="w-full min-h-[44px] rounded-xl cadence-accent-bg text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
        >
          <Sparkles className="w-4 h-4" />
          <span>{isProcessing ? 'Generating recap…' : 'Generate Recap (1 AI Call)'}</span>
        </button>

        {errorMsg && (
          <p role="alert" className="text-xs text-[#B91C1C] dark:text-[#F87171]">
            {errorMsg}
          </p>
        )}
      </div>

      {/* Mandatory Review Sheet BEFORE any task is created */}
      {review && (
        <div
          data-testid="lecture-review-sheet"
          className="rounded-2xl border-2 border-[#115E59] dark:border-[#5EEAD4] bg-[#F0FDFA]/60 dark:bg-[#164E4A]/70 p-4 space-y-3 text-xs"
        >
          <div className="font-display font-bold text-xs">Review Recap &amp; Extracted Tasks Before Saving</div>
          <input
            type="text"
            value={review.title}
            onChange={(e) => setReview((prev) => (prev ? { ...prev, title: e.target.value } : null))}
            className="w-full min-h-[44px] rounded-xl border border-[#D9D4CB] dark:border-[#44403C] bg-white dark:bg-[#1C1917] px-3 text-base font-medium"
          />

          {review.summaryBullets.length > 0 && (
            <div>
              <div className="font-semibold mb-1">Summary</div>
              <ul className="list-disc pl-4 space-y-1 text-[#44403C] dark:text-[#D6D3D1]">
                {review.summaryBullets.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            </div>
          )}

          {review.keyTerms.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {review.keyTerms.map((term, i) => (
                <span
                  key={i}
                  className="px-2 py-0.5 rounded-md bg-white dark:bg-[#1C1917] border border-[#E5E1D8] dark:border-[#2E2A25] text-[11px]"
                >
                  {term}
                </span>
              ))}
            </div>
          )}

          {review.examHints.length > 0 && (
            <div>
              <div className="font-semibold mb-1">Exam Hints</div>
              <ul className="list-disc pl-4 space-y-1 text-[#44403C] dark:text-[#D6D3D1]">
                {review.examHints.map((h, i) => (
                  <li key={i}>{h}</li>
                ))}
              </ul>
            </div>
          )}

          {review.extractedTasks.length > 0 && (
            <div className="space-y-1.5">
              <div className="font-semibold flex items-center gap-1.5">
                <CheckSquare className="w-3.5 h-3.5 cadence-accent-text" />
                <span>Tasks to create (only checked items will be saved)</span>
              </div>
              {review.extractedTasks.map((t, idx) => (
                <label
                  key={idx}
                  className="flex items-start gap-2.5 rounded-xl bg-white dark:bg-[#1C1917] px-3 py-2 border border-[#E5E1D8] dark:border-[#2E2A25] cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={review.selectedTaskIndices.includes(idx)}
                    onChange={() => toggleTaskIndex(idx)}
                    className="mt-0.5 h-4 w-4 rounded"
                  />
                  <span>
                    <span className="font-medium block">{t.title}</span>
                    {t.dueDateHint && (
                      <span className="text-[11px] text-[#78716C] dark:text-[#A8A29E]">
                        Due hint: {t.dueDateHint}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              data-testid="lecture-save-review-btn"
              onClick={() => void handleConfirmSaveRecap()}
              className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-xs font-semibold"
            >
              Save Recap &amp; Selected Tasks ({review.selectedTaskIndices.length})
            </button>
            <button
              type="button"
              onClick={() => setReview(null)}
              className="min-h-[44px] px-4 rounded-xl border border-[#D9D4CB] dark:border-[#44403C] text-xs font-medium"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Saved Recaps */}
      {lectureRecaps.length === 0 ? (
        <p className="text-xs text-[#78716C] dark:text-[#A8A29E]">
          No lecture recaps saved yet. Record a class (up to 30 min) or paste notes to build a structured recap.
        </p>
      ) : (
        <ul className="space-y-2.5">
          {lectureRecaps.map((rec) => (
            <li
              key={rec.id}
              data-testid="lecture-recap-card"
              className="rounded-xl border border-[#E5E1D8] dark:border-[#2E2A25] p-3 space-y-2 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold truncate">{rec.title}</div>
                  <div className="text-[11px] text-[#78716C] dark:text-[#A8A29E]">
                    {rec.dateLocal} · {formatDurationMmSs(rec.durationSeconds)} ·{' '}
                    {rec.audioKept ? 'Audio kept' : 'Audio deleted'}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="lecture-delete-btn"
                  onClick={() => void deleteLectureRecap(rec.id)}
                  aria-label={`Delete lecture recap ${rec.title}`}
                  className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-[#B91C1C] dark:text-[#F87171] hover:bg-[#FEF2F2] dark:hover:bg-[#450A0A]/30 shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
              {rec.summaryBullets.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-[#44403C] dark:text-[#D6D3D1]">
                  {rec.summaryBullets.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              )}
              {rec.examHints.length > 0 && (
                <div className="text-[11px] text-[#92400E] dark:text-[#FDE68A]">
                  Exam hints: {rec.examHints.join(' · ')}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
