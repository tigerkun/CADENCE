/**
 * Spike (a) & Spike (b) helpers for iOS Safari voice recording & Shortcut launch detection.
 */

export const MAX_VOICE_RECORD_SECONDS = 90;

export function shouldAutoStopRecording(nextElapsedSeconds: number): boolean {
  return nextElapsedSeconds >= MAX_VOICE_RECORD_SECONDS;
}

export const GEMINI_SUPPORTED_AUDIO_MIMES = new Set<string>([
  'audio/mp4',
  'audio/aac',
  'audio/wav',
  'audio/webm',
  'audio/ogg',
  'audio/mpeg',
  'audio/flac',
]);

/**
 * Normalizes browser MediaRecorder MIME strings (including iOS Safari's
 * `audio/mp4;codecs=mp4a.40.2`, `audio/x-m4a`, `audio/m4a`, or empty string)
 * to clean bare MIME types accepted by Gemini `inlineData`.
 */
export function normalizeVoiceAudioMimeType(
  rawMime: string | undefined | null,
  fallbackMime: 'audio/mp4' | 'audio/webm' | 'audio/wav' = 'audio/mp4'
): string {
  const base = String(rawMime ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  if (!base) return fallbackMime;

  if (
    base === 'audio/m4a' ||
    base === 'audio/x-m4a' ||
    base === 'audio/mp4a-latm' ||
    base === 'video/mp4'
  ) {
    return 'audio/mp4';
  }
  if (base === 'audio/x-wav' || base === 'audio/wave') {
    return 'audio/wav';
  }
  if (base === 'audio/mp3') {
    return 'audio/mpeg';
  }
  if (GEMINI_SUPPORTED_AUDIO_MIMES.has(base)) {
    return base;
  }

  return fallbackMime;
}

/**
 * Spike (a) iOS Safari finding:
 * Passing a timeslice (e.g. `recorder.start(250)`) to iOS Safari's `audio/mp4`
 * MediaRecorder emits fragmented MP4 chunks whose concatenated Blob can fail
 * `decodeAudioData` or server-side MP4 demuxing. Calling `recorder.start()` without
 * a timeslice for `audio/mp4` / `audio/aac` emits a single valid MP4 container on stop.
 */
export function shouldUseMediaRecorderTimeslice(mimeType: string | undefined | null): boolean {
  const normalized = normalizeVoiceAudioMimeType(mimeType, 'audio/webm');
  return normalized !== 'audio/mp4' && normalized !== 'audio/aac';
}

/**
 * Detects Gemini / API error messages indicating the audio container/codec was rejected
 * (distinct from auth 401/403 or quota 429 errors, which must NOT trigger a WAV re-upload).
 */
export function isLikelyAudioFormatRejection(errorMessage: string, httpStatus?: number): boolean {
  if (httpStatus === 401 || httpStatus === 403 || httpStatus === 429 || httpStatus === 503) {
    return false;
  }
  const lower = errorMessage.toLowerCase();
  return (
    lower.includes('unsupported') ||
    lower.includes('mime') ||
    lower.includes('audio') ||
    lower.includes('invalid_argument') ||
    lower.includes('unable to process') ||
    lower.includes('decode') ||
    lower.includes('codec')
  );
}

/**
 * Spike (b) helper: detects whether Cadence is running inside an installed
 * Home Screen standalone PWA vs a regular Mobile Safari / browser tab.
 */
export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia('(display-mode: standalone)').matches;
  }
  return false;
}
