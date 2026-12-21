import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  Check,
  Clock,
  Keyboard,
  Loader2,
  Mic,
  Square,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import {
  blobToBase64,
  deletePendingVoiceRecording,
  enqueueVoiceRecording,
  listPendingVoiceRecordings,
  transcodeBlobToWav,
  type PendingVoiceRecording,
} from '../lib/audioQueue';
import {
  formatUtcForDisplay,
  getLocalDateParts,
  localWallClockToUtcIso,
} from '../lib/dates';
import {
  MAX_VOICE_RECORD_SECONDS,
  isLikelyAudioFormatRejection,
  isStandalonePwa,
  normalizeVoiceAudioMimeType,
  shouldAutoStopRecording,
  shouldUseMediaRecorderTimeslice,
} from '../lib/voiceAudio';
import {
  buildOfflineTypedReviewItem,
  buildReviewItemsFromCandidates,
  resolveCalendarAlertStartUtc,
  type EditableReviewItem,
} from '../lib/voiceReview';
import { useCadence } from '../services/store';
import {
  SCHEMA_VERSION,
  type ExtractedTaskCandidate,
  type Subtask,
  type TaskEffort,
} from '../types/cadence';

interface VoiceCaptureSheetProps {
  open: boolean;
  onClose: () => void;
  preselectedCourseId?: string | null;
  pendingRecordToProcess?: PendingVoiceRecording | null;
  initialTypedText?: string | null;
  launchedFromShortcut?: boolean;
  activeScreen?: string;
  onPendingQueueChanged?: () => void;
}

export const VoiceCaptureSheet: React.FC<VoiceCaptureSheetProps> = ({
  open,
  onClose,
  preselectedCourseId = null,
  pendingRecordToProcess = null,
  initialTypedText = null,
  launchedFromShortcut = false,
  activeScreen = 'today',
  onPendingQueueChanged,
}) => {
  const {
    user,
    isSigningIn,
    courses,
    profile,
    isOnline,
    hasGoogleToken,
    signInWithGoogle,
    getServerAuthHeaders,
    saveTask,
    saveAcademicEvent,
    scheduleCadenceAlert,
    dispatchAction,
    undoLastAction,
    getStateSnapshot,
    commandHistory,
    recordCommandHistory,
    showToast,
  } = useCadence();

  const openedInBrowserViaShortcut = launchedFromShortcut && !isStandalonePwa();

  const [mode, setMode] = useState<'voice' | 'type' | 'command'>('voice');
  const [phase, setPhase] = useState<'capture' | 'extracting' | 'review'>('capture');
  const [selectedCourseId, setSelectedCourseId] = useState<string>(preselectedCourseId ?? '');
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [typedText, setTypedText] = useState('');
  const [commandText, setCommandText] = useState('');
  const [commandBusy, setCommandBusy] = useState(false);
  const [commandResult, setCommandResult] = useState<import('../voice/executor').VoiceExecutionResult | null>(null);
  const [activeCommandPlan, setActiveCommandPlan] = useState<import('../voice/executor').VoiceCommandPlan | null>(null);
  const [commandOverrides, setCommandOverrides] = useState<Record<string, string>>({});
  const [ConfirmCardComp, setConfirmCardComp] = useState<React.ComponentType<{
    reason: string;
    pendingActions: import('../voice/executor').VoicePendingActionPreview[];
    onConfirm: () => void;
    onCancel: () => void;
    busy?: boolean;
  }> | null>(null);
  const [latencySummary, setLatencySummary] = useState<{ count: number; p50Ms: number | null; p95Ms: number | null } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [transcript, setTranscript] = useState('');
  const [reviewItems, setReviewItems] = useState<EditableReviewItem[]>([]);
  const [pendingQueueCount, setPendingQueueCount] = useState(0);
  const [activePendingId, setActivePendingId] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const analyserRafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const recordedBlobRef = useRef<Blob | null>(null);
  const recordTargetRef = useRef<'task' | 'command'>('task');

  const cleanupMedia = useCallback(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (analyserRafRef.current) {
      window.cancelAnimationFrame(analyserRafRef.current);
      analyserRafRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    mediaRecorderRef.current = null;
    setAudioLevel(0);
  }, []);

  const refreshQueueCount = useCallback(async () => {
    const items = await listPendingVoiceRecordings();
    setPendingQueueCount(items.length);
  }, []);

  const mapCandidatesToReview = useCallback(
    (candidates: ExtractedTaskCandidate[], contextCourseId: string | null): EditableReviewItem[] =>
      buildReviewItemsFromCandidates(candidates, courses, profile.timeZone, contextCourseId, new Date()),
    [courses, profile.timeZone]
  );

  const runExtraction = useCallback(
    async (payload: { blob?: Blob; mimeType?: string; text?: string; courseId?: string | null; pendingId?: string }) => {
      setPhase('extracting');
      setErrorMsg(null);

      try {
        const headers = await getServerAuthHeaders();
        const nowParts = getLocalDateParts(new Date(), profile.timeZone);
        const localNowLabel = `${nowParts.dateLocal} ${nowParts.timeLocal}`;
        const coursePayload = courses.map((c) => ({
          id: c.id,
          code: c.code,
          name: c.name,
          professor: c.professor ?? '',
        }));

        const sendVoiceRequest = async (audioBlob?: Blob, overrideMime?: string) => {
          const body: Record<string, unknown> = {
            courses: coursePayload,
            activeCourseId: payload.courseId || null,
            localNowLabel,
            timeZone: profile.timeZone,
          };
          if (audioBlob) {
            body.audioBase64 = await blobToBase64(audioBlob);
            body.mimeType = normalizeVoiceAudioMimeType(overrideMime || audioBlob.type, 'audio/mp4');
          } else if (payload.text) {
            body.typedText = payload.text;
          }
          return fetch('/api/ai/voice-task', {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          });
        };

        // iOS Safari records audio/mp4 (M4A), which Gemini's inlineData rejects.
        // Transcode to 16kHz WAV up front so the first request succeeds instead
        // of burning a roundtrip on a guaranteed 422.
        let uploadBlob = payload.blob;
        let uploadMime = payload.mimeType;
        if (payload.blob) {
          const normMime = normalizeVoiceAudioMimeType(payload.mimeType || payload.blob.type, 'audio/mp4');
          if (normMime === 'audio/mp4' || normMime === 'audio/aac') {
            try {
              uploadBlob = await transcodeBlobToWav(payload.blob);
              uploadMime = 'audio/wav';
            } catch {
              // Keep original — server-side WAV fallback still applies
            }
          }
        }

        let res = await sendVoiceRequest(uploadBlob, uploadMime);
        let errJson: { error?: string; retryWithWav?: boolean } | null = null;

        if (!res.ok) {
          errJson = (await res.json().catch(() => ({}))) as { error?: string; retryWithWav?: boolean };
          // Spike (a) / B5: Retry with 16kHz mono WAV ONLY when the audio format/container itself was rejected
          // (never retry on 401/403 auth or 429 daily quota errors).
          const shouldRetryWav =
            Boolean(uploadBlob) &&
            (!uploadMime || !uploadMime.includes('wav')) &&
            (errJson.retryWithWav === true || isLikelyAudioFormatRejection(errJson.error || '', res.status));

          if (shouldRetryWav && uploadBlob) {
            try {
              const wavBlob = await transcodeBlobToWav(uploadBlob);
              res = await sendVoiceRequest(wavBlob, 'audio/wav');
              errJson = res.ok
                ? null
                : ((await res.json().catch(() => ({}))) as { error?: string; retryWithWav?: boolean });
            } catch {
              // Fall through to surface original error
            }
          }
        }

        if (!res.ok) {
          const serverMsg = errJson?.error || '';
          const friendly =
            res.status === 503 && /cap could not be verified/i.test(serverMsg)
              ? 'AI quota check is temporarily unreachable — wait a few seconds and try again.'
              : serverMsg || 'Could not extract tasks from recording.';
          throw new Error(friendly);
        }

        const data = (await res.json()) as {
          transcript: string;
          tasks: ExtractedTaskCandidate[];
        };

        setTranscript(data.transcript || payload.text || '');
        const mapped = mapCandidatesToReview(data.tasks ?? [], payload.courseId ?? null);
        if (mapped.length === 0) {
          setErrorMsg('No actionable assignments detected. Try phrasing the task and deadline clearly, or edit below.');
          setPhase('capture');
          return;
        }
        setReviewItems(mapped);
        setActivePendingId(payload.pendingId ?? null);
        setPhase('review');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Voice extraction failed.');
        setPhase('capture');
      }
    },
    [courses, getServerAuthHeaders, mapCandidatesToReview, profile.timeZone]
  );

  // Sync open/reset state
  useEffect(() => {
    if (!open) {
      cleanupMedia();
      recordedBlobRef.current = null;
      return;
    }
    setSelectedCourseId(preselectedCourseId ?? '');
    setErrorMsg(null);
    setElapsedSec(0);
    setIsRecording(false);
    void refreshQueueCount();

    if (pendingRecordToProcess) {
      void runExtraction({
        blob: pendingRecordToProcess.blob,
        mimeType: pendingRecordToProcess.mimeType,
        courseId: pendingRecordToProcess.activeCourseId ?? null,
        pendingId: pendingRecordToProcess.id,
      });
    } else if (initialTypedText && initialTypedText.trim()) {
      setMode('type');
      setPhase('capture');
      setReviewItems([]);
      setTranscript('');
      setTypedText(initialTypedText.trim());
      setActivePendingId(null);
    } else {
      setPhase('capture');
      setReviewItems([]);
      setTranscript('');
      setTypedText('');
      setActivePendingId(null);
    }
  }, [cleanupMedia, initialTypedText, open, pendingRecordToProcess, preselectedCourseId, refreshQueueCount, runExtraction]);

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
  }, []);

  const startRecording = async () => {
    setErrorMsg(null);
    recordTargetRef.current = mode === 'command' ? 'command' : 'task';
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setErrorMsg('Microphone recording is unavailable in this browser. Switch to Type Instead.');
      setMode('type');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      // Audio level meter for visual feedback (no pulsing fake dots!)
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const buf = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          analyser.getByteFrequencyData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i];
          setAudioLevel(Math.min(100, Math.round((sum / buf.length / 128) * 100)));
          analyserRafRef.current = window.requestAnimationFrame(tick);
        };
        tick();
      } catch {
        // Level meter optional
      }

      const preferredTypes = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'];
      const chosenType = preferredTypes.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) || '';
      const recorder = chosenType ? new MediaRecorder(stream, { mimeType: chosenType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        const mimeType = normalizeVoiceAudioMimeType(recorder.mimeType || chosenType, 'audio/mp4');
        const blob = new Blob(chunksRef.current, { type: mimeType });
        recordedBlobRef.current = blob;
        cleanupMedia();

        if (blob.size < 400) {
          setErrorMsg('Recording was too short. Hold and speak for at least 1 second.');
          return;
        }

        if (!isOnline) {
          // M3: Offline-first IndexedDB queue
          const rec: PendingVoiceRecording = {
            id: `vq_${Date.now()}`,
            createdAtUtc: new Date().toISOString(),
            mimeType,
            durationSec: elapsedSec,
            activeCourseId: selectedCourseId || null,
            blob,
          };
          await enqueueVoiceRecording(rec);
          recordedBlobRef.current = null;
          await refreshQueueCount();
          onPendingQueueChanged?.();
          showToast('Offline — saved voice note locally. It will transcribe when back online.');
          onClose();
          return;
        }

        if (recordTargetRef.current === 'command') {
          recordedBlobRef.current = null;
          await runCommandAudio(blob, mimeType);
          return;
        }

        await runExtraction({ blob, mimeType, courseId: selectedCourseId || null });
      };

      // Spike (a): On iOS Safari audio/mp4, omit the 250ms timeslice so Safari writes one clean MP4 container
      if (shouldUseMediaRecorderTimeslice(recorder.mimeType || chosenType)) {
        recorder.start(250);
      } else {
        recorder.start();
      }
      setIsRecording(true);
      setElapsedSec(0);

      timerRef.current = window.setInterval(() => {
        setElapsedSec((prev) => {
          if (shouldAutoStopRecording(prev + 1)) {
            stopRecording();
            return MAX_VOICE_RECORD_SECONDS;
          }
          return prev + 1;
        });
      }, 1000);
    } catch (err) {
      cleanupMedia();
      setErrorMsg(
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Microphone permission denied. Allow mic access in Safari Settings or switch to Type Instead.'
          : 'Could not start microphone recording. You can type your assignment instead.'
      );
    }
  };

  const handleTypeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!typedText.trim()) return;
    if (!isOnline) {
      // Quick offline fallback: jump directly to editable review card
      setTranscript(typedText.trim());
      setReviewItems([buildOfflineTypedReviewItem(typedText.trim(), courses, selectedCourseId)]);
      setPhase('review');
      return;
    }
    await runExtraction({ text: typedText.trim(), courseId: selectedCourseId || null });
  };

  const executePlanWithEngine = useCallback(
    async (
      plan: import('../voice/executor').VoiceCommandPlan,
      opts: { overrideSelections?: Record<string, string>; confirmedByUser?: boolean; latencyMs?: number } = {}
    ) => {
      setCommandBusy(true);
      setErrorMsg(null);
      try {
        const [{ executeVoiceCommandPlan }, { computeVoiceLatencyStats }, { VoiceConfirmCard }] = await Promise.all([
          import('../voice/executor'),
          import('../voice/intentRouter'),
          import('./VoiceConfirmCard'),
        ]);
        setConfirmCardComp(() => VoiceConfirmCard);
        const res = await executeVoiceCommandPlan(
          plan,
          {
            getState: getStateSnapshot,
            dispatcher: { dispatch: dispatchAction } as unknown as import('../voice/executor').ActionDispatcherInstance,
          },
          {
            overrideSelections: opts.overrideSelections ?? {},
            confirmedByUser: opts.confirmedByUser === true,
          }
        );
        setCommandResult(res);
        setActiveCommandPlan(plan);
        if (res.status === 'executed' || res.status === 'answered' || res.status === 'partial') {
          const entry = {
            id: `cmd_${Date.now()}`,
            timestampUtc: new Date().toISOString(),
            transcript: plan.transcript,
            source: 'typed' as const,
            status: res.status,
            summary:
              ('summary' in res ? res.summary : undefined) ||
              res.answerCards[0]?.headline ||
              'Executed command',
            actions: res.completedSteps.map((s) => ({
              actionName: s.toolName,
              summary: s.summary,
              ok: true,
              undoEntryId: s.undoEntryId,
            })),
            undoEntryId: res.undoEntryIds[res.undoEntryIds.length - 1],
            undone: false,
            latencyMs: opts.latencyMs,
          };
          recordCommandHistory(entry);
          const nextStats = computeVoiceLatencyStats([entry, ...commandHistory]);
          setLatencySummary({ count: nextStats.count, p50Ms: nextStats.p50Ms, p95Ms: nextStats.p95Ms });
          if (typeof window !== 'undefined') {
            (window as Window & { __cadenceVoiceLatencyStats?: typeof nextStats }).__cadenceVoiceLatencyStats = nextStats;
          }
          const toastMsg = 'toastMessage' in res ? res.toastMessage : null;
          if (toastMsg) {
            showToast(toastMsg);
          } else if (res.status === 'answered' && res.answerCards[0]) {
            const card = res.answerCards[0];
            showToast(`${card.title}: ${card.headline}`);
          }
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Command execution failed.');
      } finally {
        setCommandBusy(false);
      }
    },
    [commandHistory, dispatchAction, getStateSnapshot, recordCommandHistory, showToast]
  );

  // Hands-free command: record audio -> server transcribes -> same plan engine.
  const runCommandAudio = async (blob: Blob, mimeType: string) => {
    setCommandBusy(true);
    setErrorMsg(null);
    setCommandResult(null);
    setCommandOverrides({});
    const t0 = performance.now();
    try {
      const headers = await getServerAuthHeaders();
      const todayLocal = getLocalDateParts(new Date(), profile.timeZone).dateLocal;
      const snap = getStateSnapshot();
      // Same up-front WAV transcode as task extraction — mp4/aac is rejected downstream.
      let uploadBlob = blob;
      let uploadMime = mimeType;
      const normMime = normalizeVoiceAudioMimeType(mimeType || blob.type, 'audio/mp4');
      if (normMime === 'audio/mp4' || normMime === 'audio/aac') {
        try {
          uploadBlob = await transcodeBlobToWav(blob);
          uploadMime = 'audio/wav';
        } catch {
          // keep original
        }
      }
      const res = await fetch('/api/ai/voice-command', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          audioBase64: await blobToBase64(uploadBlob),
          mimeType: normalizeVoiceAudioMimeType(uploadMime, 'audio/mp4'),
          activeScreen,
          todayLocal,
          timeZone: profile.timeZone,
          courseCodes: snap.courses.map((c) => c.code),
          friendNames: (snap.splitPeople ?? []).map((p) => p.name),
          habitNames: (snap.habits ?? []).map((h) => h.title),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Voice command request failed.');
        return;
      }
      const latencyMs = Math.max(1, Math.round(performance.now() - t0));
      if (data.transcript) setCommandText(data.transcript);
      const plan: import('../voice/executor').VoiceCommandPlan = {
        transcript: data.transcript || '(voice command)',
        calls: Array.isArray(data.calls) ? data.calls : [],
        overallConfidence: typeof data.overallConfidence === 'number' ? data.overallConfidence : 0.9,
        assistantNote: data.assistantNote,
      };
      await executePlanWithEngine(plan, { latencyMs });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Voice command request failed.');
    } finally {
      setCommandBusy(false);
    }
  };

  const handleCommandSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const utterance = commandText.trim();
    if (!utterance) return;
    setErrorMsg(null);
    setCommandBusy(true);
    setCommandResult(null);
    setCommandOverrides({});
    const t0 = performance.now();
    try {
      const headers = await getServerAuthHeaders();
      const todayLocal = getLocalDateParts(new Date(), profile.timeZone).dateLocal;
      const snap = getStateSnapshot();
      const res = await fetch('/api/ai/voice-command', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          text: utterance,
          activeScreen,
          todayLocal,
          timeZone: profile.timeZone,
          courseCodes: snap.courses.map((c) => c.code),
          friendNames: (snap.splitPeople ?? []).map((p) => p.name),
          habitNames: (snap.habits ?? []).map((h) => h.title),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Voice command request failed.');
        return;
      }
      const latencyMs = Math.max(1, Math.round(performance.now() - t0));
      const plan: import('../voice/executor').VoiceCommandPlan = {
        transcript: data.transcript || utterance,
        calls: Array.isArray(data.calls) ? data.calls : [],
        overallConfidence: typeof data.overallConfidence === 'number' ? data.overallConfidence : 0.9,
        assistantNote: data.assistantNote,
      };
      await executePlanWithEngine(plan, { latencyMs });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Voice command request failed.');
    } finally {
      setCommandBusy(false);
    }
  };

  const handleDiscard = async () => {
    // B5: Delete raw audio blob immediately on discard
    recordedBlobRef.current = null;
    if (activePendingId) {
      await deletePendingVoiceRecording(activePendingId);
      onPendingQueueChanged?.();
    }
    onClose();
  };

  const hasPastBlockers = useMemo(
    () => reviewItems.some((item) => item.selected && Boolean(item.rejectedPastError)),
    [reviewItems]
  );

  const handleSaveSelected = async () => {
    const chosen = reviewItems.filter((item) => item.selected && item.title.trim().length > 0);
    if (chosen.length === 0) return;

    // Validate no past dates remain (L7)
    const nowMs = Date.now();
    for (const item of chosen) {
      if (item.dateLocal) {
        const effTime = item.timeLocal || '23:59';
        const utc = localWallClockToUtcIso(item.dateLocal, effTime, profile.timeZone);
        if (Date.parse(utc) < nowMs) {
          setErrorMsg(`"${item.title}" has a deadline in the past (${item.dateLocal} ${effTime}). Pick a future date or clear the date.`);
          return;
        }
      }
    }

    let firstCalendarAlert: {
      targetKind: 'task' | 'exam';
      targetId: string;
      summary: string;
      startUtc: string;
      popupMinutesBefore: number;
      location?: string;
    } | null = null;

    for (const item of chosen) {
      const course = courses.find((c) => c.id === item.courseId);
      const effTime = item.timeLocal || '23:59';
      const hasDueTime = Boolean(item.timeLocal);
      const dueAtUtc = item.dateLocal
        ? localWallClockToUtcIso(item.dateLocal, effTime, profile.timeZone)
        : null;

      if (item.isExam && item.dateLocal && dueAtUtc) {
        const examId = `ae_exam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        await saveAcademicEvent({
          ownerId: profile.ownerId,
          id: examId,
          type: 'exam',
          title: item.title.trim(),
          startDate: item.dateLocal,
          endDate: item.dateLocal,
          allDay: !hasDueTime,
          courseId: course?.id,
          startTimeLocal: hasDueTime ? effTime : undefined,
          room: item.examRoom.trim() || course?.location,
          mapsQuery: item.examRoom.trim() || course?.mapsQuery || course?.location,
          source: 'voice',
          confidence: 'high',
          confirmed: true,
          isSample: false,
          schemaVersion: SCHEMA_VERSION,
        });
        if (item.addCalendarAlert && !firstCalendarAlert) {
          firstCalendarAlert = {
            targetKind: 'exam',
            targetId: examId,
            summary: `Exam: ${item.title.trim()}`,
            startUtc: dueAtUtc,
            popupMinutesBefore: item.alertMinutesBefore,
            location: item.examRoom.trim() || course?.location,
          };
        }
      } else {
        const taskId = `task_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const subtasksById: Record<string, Subtask> = {};
        item.subtasks.forEach((st, i) => {
          const stId = `st_${i + 1}`;
          subtasksById[stId] = { id: stId, title: st, done: false };
        });

        const parsedWeight =
          item.weightPct.trim() === ''
            ? null
            : Math.max(0, Math.min(100, Number(item.weightPct)));

        await saveTask({
          ownerId: profile.ownerId,
          id: taskId,
          title: item.title.trim(),
          source: mode === 'voice' ? 'voice' : 'manual',
          courseId: course?.id,
          subjectLabel: course ? course.code : item.subjectHint.trim() || undefined,
          dueAtUtc,
          hasDueTime,
          weightPct: parsedWeight !== null && !Number.isNaN(parsedWeight) ? parsedWeight : null,
          effort: item.effort,
          completed: false,
          subtasksById,
          transcript: transcript || undefined,
          updatedAtUtc: new Date().toISOString(),
          schemaVersion: SCHEMA_VERSION,
        });

        if (item.addCalendarAlert && !firstCalendarAlert) {
          const alertTarget = resolveCalendarAlertStartUtc(item, profile.timeZone);
          if (alertTarget) {
            firstCalendarAlert = {
              targetKind: 'task',
              targetId: taskId,
              summary: `${alertTarget.isLaterTodayReminder ? 'Reminder: ' : ''}${course ? `${course.code}: ` : ''}${item.title.trim()}`,
              startUtc: alertTarget.startUtc,
              popupMinutesBefore: item.alertMinutesBefore,
            };
          }
        }
      }
    }

    // B5: Immediately delete raw audio blob after save
    recordedBlobRef.current = null;
    if (activePendingId) {
      await deletePendingVoiceRecording(activePendingId);
      onPendingQueueChanged?.();
    }

    showToast(`Saved ${chosen.length} item${chosen.length > 1 ? 's' : ''} to Cadence.`);
    onClose();

    if (firstCalendarAlert) {
      scheduleCadenceAlert({
        targetKind: firstCalendarAlert.targetKind,
        targetId: firstCalendarAlert.targetId,
        summary: firstCalendarAlert.summary,
        startUtc: firstCalendarAlert.startUtc,
        popupMinutesBefore: firstCalendarAlert.popupMinutesBefore,
        location: firstCalendarAlert.location,
      });
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="voice-capture-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) void handleDiscard();
      }}
    >
      <div className="w-full sm:max-w-xl max-h-[92dvh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] overflow-hidden">
        {/* Header with in-app close button (B8) */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[#E4E7EF] dark:border-[#262B38]">
          <div>
            <h2 id="voice-capture-title" className="text-lg font-semibold text-[#111827] dark:text-[#F1F5F9]">
              Voice-to-Task Capture
            </h2>
            <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
              Dictate assignments right after class · Extracts title, subject & deadline
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleDiscard()}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-[#4B5563] dark:text-[#94A3B8] hover:bg-[#ECEFF5] dark:hover:bg-[#1E222E]"
            aria-label="Close voice capture"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {openedInBrowserViaShortcut && (
            <div className="rounded-xl bg-[#EFF6FF] dark:bg-[#172554]/50 border border-[#2563EB]/30 px-3.5 py-2.5 text-xs text-[#1E3A8A] dark:text-[#BFDBFE] flex flex-wrap items-center justify-between gap-2">
              <span>
                {user
                  ? 'Opened in browser via Shortcut · Signed in, so saved tasks sync automatically to your installed Cadence app.'
                  : 'Opened in browser via Shortcut · Sign in once here so saved tasks sync to your installed Cadence app (Safari & Home Screen app have separate local storage).'}
              </span>
              {!user && (
                <button
                  type="button"
                  disabled={isSigningIn}
                  onClick={() => void signInWithGoogle()}
                  className="min-h-[34px] px-3 rounded-lg bg-[#2563EB] text-white font-medium hover:bg-[#1D4ED8] shrink-0"
                >
                  {isSigningIn ? 'Signing in…' : 'Sign in'}
                </button>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl bg-[#FEE2E2] dark:bg-[#450A0A] border border-[#B91C1C]/30 p-3 text-sm text-[#B91C1C] dark:text-[#F87171] flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {phase === 'capture' && (
            <>
              {/* Class Context Pre-Binder */}
              <div className="space-y-1.5">
                <label
                  htmlFor="voice-course-select"
                  className="block text-xs font-medium text-[#4B5563] dark:text-[#94A3B8]"
                >
                  Class context (optional — or mention the subject while speaking)
                </label>
                <select
                  id="voice-course-select"
                  value={selectedCourseId}
                  onChange={(e) => setSelectedCourseId(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-[#111827] dark:text-[#F1F5F9]"
                >
                  <option value="">Auto-detect from speech (asks if unclear)</option>
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} · {c.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Mode toggle: Voice vs Type Instead vs Command */}
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#ECEFF5] dark:bg-[#0D0F14]">
                <button
                  type="button"
                  onClick={() => setMode('voice')}
                  className={`min-h-[44px] rounded-lg text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
                    mode === 'voice'
                      ? 'bg-white dark:bg-[#1E222E] text-[#111827] dark:text-[#F1F5F9] shadow-xs'
                      : 'text-[#4B5563] dark:text-[#94A3B8]'
                  }`}
                >
                  <Mic className="w-4 h-4" />
                  <span>Dictate</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode('type')}
                  className={`min-h-[44px] rounded-lg text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
                    mode === 'type'
                      ? 'bg-white dark:bg-[#1E222E] text-[#111827] dark:text-[#F1F5F9] shadow-xs'
                      : 'text-[#4B5563] dark:text-[#94A3B8]'
                  }`}
                >
                  <Keyboard className="w-4 h-4" />
                  <span>Type Task</span>
                </button>
                <button
                  type="button"
                  data-testid="voice-mode-command"
                  onClick={() => setMode('command')}
                  className={`min-h-[44px] rounded-lg text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
                    mode === 'command'
                      ? 'bg-white dark:bg-[#1E222E] text-[#111827] dark:text-[#F1F5F9] shadow-xs'
                      : 'text-[#4B5563] dark:text-[#94A3B8]'
                  }`}
                >
                  <span>Command</span>
                </button>
              </div>

              {mode === 'voice' ? (
                <div className="rounded-2xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-6 flex flex-col items-center text-center space-y-4">
                  <button
                    type="button"
                    onClick={() => (isRecording ? stopRecording() : void startRecording())}
                    className={`w-20 h-20 rounded-full flex items-center justify-center text-white shadow-md transition-transform active:scale-95 ${
                      isRecording
                        ? 'bg-[#B91C1C] hover:bg-[#991B1B]'
                        : 'bg-[#2563EB] hover:bg-[#1D4ED8]'
                    }`}
                    aria-label={isRecording ? 'Stop recording' : 'Start voice recording'}
                  >
                    {isRecording ? <Square className="w-7 h-7 fill-current" /> : <Mic className="w-8 h-8" />}
                  </button>

                  <div className="space-y-1">
                    <div className="font-mono text-2xl font-semibold tabular-nums text-[#111827] dark:text-[#F1F5F9]">
                      {String(Math.floor(elapsedSec / 60)).padStart(2, '0')}:
                      {String(elapsedSec % 60).padStart(2, '0')}
                      <span className="text-xs font-normal text-[#6B7280] dark:text-[#94A3B8]">
                        {' '}
                        / 01:30
                      </span>
                    </div>
                    <p className="text-sm text-[#4B5563] dark:text-[#94A3B8]">
                      {isRecording
                        ? 'Listening… tap Stop when done. Keep screen unlocked while recording.'
                        : 'Tap to dictate: e.g. "Submit CS301 lab report next Tuesday before lab, worth 15%"'}
                    </p>
                  </div>

                  {/* Real live audio input meter */}
                  {isRecording && (
                    <div className="w-full max-w-xs h-2 rounded-full bg-[#E4E7EF] dark:bg-[#262B38] overflow-hidden">
                      <div
                        role="progressbar"
                        aria-valuenow={Math.round(audioLevel)}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label="Audio input level"
                        className="cadence-bar-fill h-full bg-[#2563EB] dark:bg-[#3B82F6] transition-all duration-75"
                        style={{ width: `${Math.max(8, audioLevel)}%` }}
                      />
                    </div>
                  )}

                  {!isOnline && (
                    <p className="text-xs text-[#B45309] dark:text-[#FBBF24]" aria-live="polite">
                      Offline: recording saves locally in IndexedDB and extracts when you reconnect.
                    </p>
                  )}

                  {pendingQueueCount > 0 && (
                    <p className="text-xs text-[#4B5563] dark:text-[#94A3B8]" aria-live="polite">
                      {pendingQueueCount} offline voice recording{pendingQueueCount > 1 ? 's' : ''} queued in Tasks.
                    </p>
                  )}
                </div>
              ) : mode === 'type' ? (
                <form onSubmit={(e) => void handleTypeSubmit(e)} className="space-y-3">
                  <textarea
                    rows={4}
                    value={typedText}
                    onChange={(e) => setTypedText(e.target.value)}
                    placeholder='e.g. "Algorithms problem set 4 due next Tuesday at 5pm, 15% weight, high effort" or "OS midsem quiz Friday 10 AM in LH-102"'
                    className="w-full rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3 text-[#111827] dark:text-[#F1F5F9] placeholder:text-[#6B7280]"
                  />
                  <button
                    type="submit"
                    disabled={!typedText.trim()}
                    className="w-full min-h-[44px] rounded-xl bg-[#2563EB] text-white text-sm font-medium hover:bg-[#1D4ED8] disabled:opacity-50"
                  >
                    Extract Tasks & Deadlines
                  </button>
                </form>
              ) : (
                <div className="space-y-3">
                  <form onSubmit={(e) => void handleCommandSubmit(e)} className="space-y-3">
                    <textarea
                      rows={3}
                      data-testid="voice-command-input"
                      value={commandText}
                      onChange={(e) => setCommandText(e.target.value)}
                      placeholder='Ask or act: e.g. "What is my next class?", "Log bench press 8 reps at 60 kg", "Update Lab Report weight to 20%"'
                      className="w-full rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3 text-[#111827] dark:text-[#F1F5F9] placeholder:text-[#6B7280]"
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => (isRecording ? stopRecording() : void startRecording())}
                        className={`min-h-[44px] px-4 rounded-xl text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors ${
                          isRecording
                            ? 'bg-[#B91C1C] hover:bg-[#991B1B]'
                            : 'bg-[#0D9488] hover:bg-[#0F766E]'
                        }`}
                        aria-label={isRecording ? 'Stop recording command' : 'Record voice command'}
                        data-testid="voice-command-mic"
                      >
                        {isRecording ? <Square className="w-4 h-4 fill-current" /> : <Mic className="w-4 h-4" />}
                        <span>{isRecording ? 'Stop' : 'Speak'}</span>
                      </button>
                      <button
                        type="submit"
                        disabled={commandBusy || !commandText.trim()}
                        data-testid="voice-command-submit"
                        className="flex-1 min-h-[44px] rounded-xl bg-[#2563EB] text-white text-sm font-medium hover:bg-[#1D4ED8] disabled:opacity-50 inline-flex items-center justify-center gap-2"
                      >
                        {commandBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                        <span>{commandBusy ? 'Running command…' : 'Run Cadence Command'}</span>
                      </button>
                    </div>
                  </form>

                  {/* Disambiguation Choice Chips */}
                  {commandResult?.status === 'needs_disambiguation' && (
                    <div
                      data-testid="voice-disambiguation-box"
                      className="rounded-2xl border border-[#2563EB]/30 bg-[#EFF6FF] dark:bg-[#172554]/40 p-4 space-y-3"
                    >
                      <p className="text-sm font-medium text-[#111827] dark:text-[#F1F5F9]">
                        {commandResult.disambiguation.prompt}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {commandResult.disambiguation.options.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            data-testid="voice-choice-chip"
                            onClick={() => {
                              const nextOverrides = {
                                ...commandOverrides,
                                [`${commandResult.disambiguation.callIndex}:${commandResult.disambiguation.field}`]: opt.id,
                              };
                              setCommandOverrides(nextOverrides);
                              if (activeCommandPlan) {
                                void executePlanWithEngine(activeCommandPlan, {
                                  overrideSelections: nextOverrides,
                                });
                              }
                            }}
                            className="min-h-[44px] px-3.5 rounded-xl bg-white dark:bg-[#161922] border border-[#2563EB]/40 text-xs font-semibold text-[#111827] dark:text-[#F1F5F9] hover:bg-[#DBEAFE] dark:hover:bg-[#1E3A8A]/50 text-left"
                          >
                            <div>{opt.label}</div>
                            {opt.sublabel && (
                              <div className="text-[11px] font-normal text-[#6B7280] dark:text-[#94A3B8]">
                                {opt.sublabel}
                              </div>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Overwrite / Destructive / Review 1-Tap Confirmation Card */}
                  {(commandResult?.status === 'needs_confirmation' || commandResult?.status === 'needs_review') &&
                    ConfirmCardComp && (
                      <ConfirmCardComp
                        reason={commandResult.reason}
                        pendingActions={commandResult.pendingActions}
                        busy={commandBusy}
                        onConfirm={() => {
                          if (activeCommandPlan) {
                            void executePlanWithEngine(activeCommandPlan, {
                              overrideSelections: commandOverrides,
                              confirmedByUser: true,
                            });
                          }
                        }}
                        onCancel={() => {
                          setCommandResult(null);
                          showToast('Command cancelled.');
                        }}
                      />
                    )}

                  {/* Executed / Answered / Partial — Answer Cards & Action Results */}
                  {(commandResult?.status === 'executed' ||
                    commandResult?.status === 'answered' ||
                    commandResult?.status === 'partial') && (
                    <div className="space-y-2.5">
                      {commandResult.answerCards.map((card, i) => (
                        <div
                          key={`${card.queryName}_${i}`}
                          data-testid="voice-answer-card"
                          className="rounded-2xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-4 space-y-2"
                        >
                          <div className="text-sm font-semibold text-[#111827] dark:text-[#F1F5F9]">
                            {card.title}
                          </div>
                          <p className="text-xs text-[#4B5563] dark:text-[#CBD5E1]">{card.headline}</p>
                          {card.subtitle && (
                            <p className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">{card.subtitle}</p>
                          )}
                          {card.rows.length > 0 && (
                            <ul className="space-y-1 text-xs text-[#111827] dark:text-[#F1F5F9]">
                              {card.rows.map((row, idx) => (
                                <li key={idx} className="flex justify-between gap-2">
                                  <span>{row.label}</span>
                                  <span className="font-mono text-[#6B7280] dark:text-[#94A3B8] text-right">
                                    {row.value}
                                    {row.sublabel ? ` · ${row.sublabel}` : ''}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      ))}

                      {commandResult.completedSteps.some((s) => s.kind === 'action') && (
                        <div
                          data-testid="voice-command-done"
                          className="rounded-xl bg-[#DCFCE7] dark:bg-[#052E16]/50 border border-[#15803D]/30 p-3 flex items-center justify-between gap-2 text-xs text-[#15803D] dark:text-[#34D399]"
                        >
                          <span>
                            {('toastMessage' in commandResult ? commandResult.toastMessage : null) ||
                              ('summary' in commandResult ? commandResult.summary : null) ||
                              'Command completed.'}
                          </span>
                          {commandResult.undoEntryIds.length > 0 && (
                            <button
                              type="button"
                              onClick={() => void undoLastAction()}
                              className="min-h-[44px] px-3 rounded-lg bg-white dark:bg-[#161922] text-[#111827] dark:text-[#F1F5F9] font-semibold border border-[#15803D]/30 shrink-0"
                            >
                              Undo
                            </button>
                          )}
                        </div>
                      )}
                      {commandResult.status === 'partial' && (
                        <div className="rounded-xl bg-[#FFFBEB] dark:bg-[#451A03]/40 border border-[#D97706]/40 p-3 text-xs text-[#92400E] dark:text-[#FBBF24]">
                          Stopped early: {commandResult.failedStep.error}
                        </div>
                      )}
                    </div>
                  )}

                  {commandResult?.status === 'rejected' && (
                    <div className="rounded-xl bg-[#FEE2E2] dark:bg-[#450A0A] border border-[#B91C1C]/30 p-3 text-xs text-[#B91C1C] dark:text-[#F87171]">
                      {commandResult.error}
                    </div>
                  )}

                  {latencySummary && latencySummary.count > 0 && (
                    <div
                      data-testid="voice-latency-stats"
                      className="text-[11px] font-mono tabular-nums text-[#6B7280] dark:text-[#94A3B8] text-right"
                    >
                      Local voice latency ({latencySummary.count}): p50 {latencySummary.p50Ms}ms · p95 {latencySummary.p95Ms}ms
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {phase === 'extracting' && (
            <div className="py-12 flex flex-col items-center justify-center text-center space-y-3">
              <Loader2 className="w-8 h-8 text-[#2563EB] dark:text-[#3B82F6] animate-spin" />
              <p className="text-sm font-medium text-[#111827] dark:text-[#F1F5F9]">
                Transcribing & extracting tasks, subjects, and deadlines…
              </p>
              <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                Single multimodal pass · Dates resolved deterministically in {profile.timeZone}
              </p>
            </div>
          )}

          {phase === 'review' && (
            <div className="space-y-4">
              {transcript && (
                <div className="rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] p-3 space-y-1">
                  <div className="text-xs font-medium text-[#6B7280] dark:text-[#94A3B8]">
                    Captured Transcript
                  </div>
                  <p className="text-sm text-[#111827] dark:text-[#F1F5F9] whitespace-pre-wrap">
                    {transcript}
                  </p>
                </div>
              )}

              <div className="space-y-3">
                {reviewItems.map((item, idx) => {
                  const previewUtc = item.dateLocal
                    ? localWallClockToUtcIso(item.dateLocal, item.timeLocal || '23:59', profile.timeZone)
                    : null;

                  return (
                    <div
                      key={item.id}
                      className="rounded-xl bg-white dark:bg-[#1E222E] border border-[#E4E7EF] dark:border-[#262B38] p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#4B5563] dark:text-[#94A3B8]">
                          <input
                            type="checkbox"
                            checked={item.selected}
                            onChange={(e) =>
                              setReviewItems((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, selected: e.target.checked } : x))
                              )
                            }
                            className="w-4 h-4 accent-[#2563EB]"
                          />
                          <span>{item.isExam ? 'Exam' : 'Assignment'} #{idx + 1}</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => setReviewItems((prev) => prev.filter((_, i) => i !== idx))}
                          className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[#6B7280] hover:text-[#B91C1C]"
                          aria-label="Remove extracted item"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      {/* Title */}
                      <input
                        type="text"
                        value={item.title}
                        onChange={(e) =>
                          setReviewItems((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, title: e.target.value } : x))
                          )
                        }
                        className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-[#111827] dark:text-[#F1F5F9] font-medium"
                        placeholder="Assignment title"
                      />

                      {/* Which class? prompt + 1-tap disambiguation buttons when ambiguous */}
                      <div className="space-y-1.5">
                        <label className="block text-xs font-medium text-[#4B5563] dark:text-[#94A3B8]">
                          {item.needsSubjectConfirmation && !item.courseId ? (
                            <span className="text-[#B45309] dark:text-[#FBBF24]">
                              {item.ambiguousCourseIds.length >= 2
                                ? 'Multiple courses matched — pick one:'
                                : 'Which class is this for? Pick a subject below:'}
                            </span>
                          ) : (
                            'Subject / Course'
                          )}
                        </label>
                        {item.ambiguousCourseIds.length >= 2 && !item.courseId && (
                          <div className="flex flex-wrap gap-1.5">
                            {item.ambiguousCourseIds.map((cid) => {
                              const c = courses.find((cr) => cr.id === cid);
                              if (!c) return null;
                              return (
                                <button
                                  key={cid}
                                  type="button"
                                  onClick={() =>
                                    setReviewItems((prev) =>
                                      prev.map((x, i) =>
                                        i === idx
                                          ? {
                                              ...x,
                                              courseId: cid,
                                              needsSubjectConfirmation: false,
                                              ambiguousCourseIds: [],
                                            }
                                          : x
                                      )
                                    )
                                  }
                                  className="min-h-[36px] px-2.5 rounded-lg border border-[#B45309]/40 bg-[#FEF3C7]/60 dark:bg-[#451A03]/40 text-xs font-medium text-[#92400E] dark:text-[#FCD34D]"
                                >
                                  {c.code} · {c.name}
                                </button>
                              );
                            })}
                          </div>
                        )}
                        <select
                          value={item.courseId}
                          onChange={(e) =>
                            setReviewItems((prev) =>
                              prev.map((x, i) =>
                                i === idx
                                  ? {
                                      ...x,
                                      courseId: e.target.value,
                                      needsSubjectConfirmation: false,
                                      ambiguousCourseIds: [],
                                    }
                                  : x
                              )
                            )
                          }
                          className={`w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border px-3 text-[#111827] dark:text-[#F1F5F9] ${
                            item.needsSubjectConfirmation && !item.courseId
                              ? 'border-[#B45309] dark:border-[#FBBF24]'
                              : 'border-[#E4E7EF] dark:border-[#262B38]'
                          }`}
                        >
                          <option value="">General / Unassigned</option>
                          {courses.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.code} · {c.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Deadline Date & Time + L7 Past-Date Rejection Warning */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div className="space-y-1">
                          <label className="block text-xs text-[#6B7280] dark:text-[#94A3B8]">
                            Due Date
                          </label>
                          <input
                            type="date"
                            value={item.dateLocal}
                            onChange={(e) => {
                              const newDate = e.target.value;
                              const effTime = item.timeLocal || '23:59';
                              const pastErr =
                                newDate && Date.parse(localWallClockToUtcIso(newDate, effTime, profile.timeZone)) < Date.now()
                                  ? 'Selected date is in the past. Pick a future deadline.'
                                  : null;
                              setReviewItems((prev) =>
                                prev.map((x, i) =>
                                  i === idx ? { ...x, dateLocal: newDate, rejectedPastError: pastErr } : x
                                )
                              );
                            }}
                            className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-[#111827] dark:text-[#F1F5F9]"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="block text-xs text-[#6B7280] dark:text-[#94A3B8]">
                            Due Time (leave blank for 23:59)
                          </label>
                          <input
                            type="time"
                            value={item.timeLocal}
                            onChange={(e) => {
                              const newTime = e.target.value;
                              const effTime = newTime || '23:59';
                              const pastErr =
                                item.dateLocal &&
                                Date.parse(localWallClockToUtcIso(item.dateLocal, effTime, profile.timeZone)) < Date.now()
                                  ? 'Selected time is in the past.'
                                  : null;
                              setReviewItems((prev) =>
                                prev.map((x, i) =>
                                  i === idx
                                    ? { ...x, timeLocal: newTime, hasDueTime: Boolean(newTime), rejectedPastError: pastErr }
                                    : x
                                )
                              );
                            }}
                            className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-[#111827] dark:text-[#F1F5F9]"
                          />
                        </div>
                      </div>

                      {item.rejectedPastError && (
                        <div className="text-xs font-medium text-[#B91C1C] dark:text-[#F87171] flex items-center gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>{item.rejectedPastError}</span>
                        </div>
                      )}

                      {previewUtc && !item.rejectedPastError && (
                        <div className="text-xs text-[#4B5563] dark:text-[#94A3B8] flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {formatUtcForDisplay(previewUtc, profile.timeZone, { hasDueTime: item.hasDueTime })}
                          </span>
                        </div>
                      )}

                      {/* Weight % & Effort */}
                      {!item.isExam && (
                        <div className="grid grid-cols-2 gap-2.5">
                          <div className="space-y-1">
                            <label className="block text-xs text-[#6B7280] dark:text-[#94A3B8]">
                              Weight % (optional, 0 allowed)
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={100}
                              value={item.weightPct}
                              onChange={(e) =>
                                setReviewItems((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, weightPct: e.target.value } : x))
                                )
                              }
                              placeholder="e.g. 15"
                              className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-[#111827] dark:text-[#F1F5F9]"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="block text-xs text-[#6B7280] dark:text-[#94A3B8]">
                              Effort
                            </label>
                            <select
                              value={item.effort}
                              onChange={(e) =>
                                setReviewItems((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, effort: e.target.value as TaskEffort } : x
                                  )
                                )
                              }
                              className="w-full min-h-[44px] rounded-xl bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-3 text-[#111827] dark:text-[#F1F5F9]"
                            >
                              <option value="low">Low (6 pts)</option>
                              <option value="medium">Medium (13 pts)</option>
                              <option value="high">High (20 pts)</option>
                            </select>
                          </div>
                        </div>
                      )}

                      {/* Reminder later that day + flag-gated Cadence Google Calendar alert */}
                      <div className="pt-1 space-y-2 border-t border-[#E4E7EF]/70 dark:border-[#262B38]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
                            Reminder later today (optional, HH:mm)
                          </label>
                          <input
                            type="time"
                            value={item.reminderTimeLocal}
                            onChange={(e) => {
                              const nextTime = e.target.value;
                              const todayLocal = getLocalDateParts(new Date(), profile.timeZone).dateLocal;
                              setReviewItems((prev) =>
                                prev.map((x, i) =>
                                  i === idx
                                    ? {
                                        ...x,
                                        reminderTimeLocal: nextTime,
                                        reminderDateLocal: nextTime ? x.reminderDateLocal || todayLocal : '',
                                        addCalendarAlert: nextTime ? true : x.addCalendarAlert,
                                        alertMinutesBefore: nextTime ? 5 : 60,
                                      }
                                    : x
                                )
                              );
                            }}
                            className="min-h-[38px] rounded-lg bg-[#F6F7FA] dark:bg-[#0D0F14] border border-[#E4E7EF] dark:border-[#262B38] px-2.5 text-xs text-[#111827] dark:text-[#F1F5F9]"
                          />
                        </div>
                        {(item.dateLocal || item.reminderTimeLocal) && (
                          <label className="flex items-center gap-2.5 text-xs text-[#4B5563] dark:text-[#94A3B8] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={item.addCalendarAlert}
                              disabled={!hasGoogleToken}
                              onChange={(e) =>
                                setReviewItems((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, addCalendarAlert: e.target.checked } : x
                                  )
                                )
                              }
                              className="w-4 h-4 accent-[#2563EB]"
                            />
                            <Calendar className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
                            <span>
                              {hasGoogleToken
                                ? item.reminderTimeLocal
                                  ? `Add reminder today at ${item.reminderTimeLocal} to Cadence Calendar (flag-gated)`
                                  : 'Add native iOS alert to Cadence Google Calendar (flag-gated)'
                                : 'Connect Google to add flag-gated Cadence Calendar alerts'}
                            </span>
                          </label>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        {phase === 'review' && (
          <div className="px-5 py-3.5 border-t border-[#E4E7EF] dark:border-[#262B38] bg-[#F6F7FA] dark:bg-[#0D0F14] pb-safe flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => void handleDiscard()}
              className="min-h-[44px] px-4 rounded-xl border border-[#E4E7EF] dark:border-[#262B38] text-sm font-medium text-[#4B5563] dark:text-[#94A3B8] hover:bg-white dark:hover:bg-[#1E222E]"
            >
              Discard
            </button>
            <button
              type="button"
              disabled={hasPastBlockers || reviewItems.every((i) => !i.selected)}
              onClick={() => void handleSaveSelected()}
              className="min-h-[44px] px-5 rounded-xl bg-[#2563EB] text-white text-sm font-medium hover:bg-[#1D4ED8] disabled:opacity-50 inline-flex items-center gap-2"
            >
              <Check className="w-4 h-4" />
              <span>Save to Cadence</span>
            </button>
          </div>
        )}

        {phase === 'capture' && !isOnline && (
          <div className="px-5 py-3 border-t border-[#E4E7EF] dark:border-[#262B38] text-xs text-[#6B7280] dark:text-[#94A3B8] flex items-center gap-2 pb-safe">
            <UploadCloud className="w-4 h-4 shrink-0" />
            <span>Offline voice recordings queue locally and are deleted immediately once saved.</span>
          </div>
        )}
      </div>
    </div>
  );
};
