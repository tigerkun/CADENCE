import { z } from 'zod';
import type { LectureRecap } from '../types/cadence';

export const MAX_LECTURE_AUDIO_SECONDS = 30 * 60; // 30-minute strict cap (1800s)

export const LECTURE_RECORDING_NOTICE =
  'Check your college and professor recording policy before recording any lecture. Audio is deleted automatically after recap processing unless you opt in to keep it.';

export const LectureRecapTaskDraftSchema = z.object({
  title: z.string().min(1).max(160),
  dueDateHint: z.string().max(80).nullable().optional(),
  effort: z.enum(['low', 'medium', 'high']).optional(),
});

export const LectureRecapResponseSchema = z.object({
  title: z.string().min(1).max(160),
  summaryBullets: z.array(z.string().min(1).max(300)).min(1).max(12),
  keyTerms: z.array(z.string().min(1).max(120)).max(20),
  examHints: z.array(z.string().min(1).max(260)).max(10),
  extractedTasks: z.array(LectureRecapTaskDraftSchema).max(12),
});

export type LectureRecapResponse = z.infer<typeof LectureRecapResponseSchema>;

export function validateLectureAudioDuration(durationSeconds: number): {
  ok: boolean;
  error?: string;
} {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return { ok: false, error: 'Recording duration must be greater than 0 seconds.' };
  }
  if (durationSeconds > MAX_LECTURE_AUDIO_SECONDS) {
    return {
      ok: false,
      error: `Lecture audio exceeds the 30-minute cap (${Math.ceil(durationSeconds / 60)} min). Trim or split the recording before processing.`,
    };
  }
  return { ok: true };
}

/**
 * Ensures audio data is ALWAYS purged after processing unless `keepAudio === true`.
 */
export function prepareLectureRecapForSave(
  recap: LectureRecap,
  keepAudio: boolean
): LectureRecap {
  if (keepAudio && recap.audioDataUrl) {
    return {
      ...recap,
      audioKept: true,
    };
  }
  const { audioDataUrl: _deleted, ...rest } = recap;
  return {
    ...rest,
    audioKept: false,
  };
}

export function formatDurationMmSs(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
