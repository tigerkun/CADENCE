import React, { useMemo, useRef, useState } from 'react';
import { Camera, HardDrive, Sparkles, Trash2, Upload } from 'lucide-react';
import { getLocalDateParts } from '../lib/dates';
import {
  WHITEBOARD_MAX_IMAGE_EDGE,
  compressWhiteboardImageFile,
  computeWhiteboardStorageStats,
  formatBytesCompact,
} from '../lib/whiteboardNotes';
import { useCadence } from '../services/store';
import { SCHEMA_VERSION } from '../types/cadence';

export default function WhiteboardPhotosPanel() {
  const {
    whiteboardNotes,
    courses,
    profile,
    user,
    saveWhiteboardNote,
    deleteWhiteboardNote,
    getServerAuthHeaders,
    showToast,
  } = useCadence();

  const ownerId = user?.uid ?? profile.ownerId ?? 'local';
  const todayLocal = getLocalDateParts(new Date(), profile.timeZone).dateLocal;
  const stats = useMemo(() => computeWhiteboardStorageStats(whiteboardNotes), [whiteboardNotes]);

  const [courseId, setCourseId] = useState<string>('');
  const [stagedImage, setStagedImage] = useState<{
    dataUrl: string;
    base64: string;
    mimeType: string;
    sizeBytes: number;
    width: number;
    height: number;
  } | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftExtractedText, setDraftExtractedText] = useState('');
  const [draftKeyPoints, setDraftKeyPoints] = useState('');
  const [extractedByAi, setExtractedByAi] = useState(false);
  const [isExtracting, setIsExtracting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handlePhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg(null);
    if (stats.isOverLimit) {
      setErrorMsg('Whiteboard photo storage limit reached (8 MB). Delete an older photo first.');
      return;
    }
    try {
      const compressed = await compressWhiteboardImageFile(file);
      setStagedImage(compressed);
      if (!draftTitle.trim()) {
        setDraftTitle(file.name.replace(/\.[^.]+$/, '').slice(0, 80) || 'Whiteboard Note');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to compress image.');
    }
  };

  const handleExtractWithAi = async () => {
    if (!stagedImage) return;
    setErrorMsg(null);
    setIsExtracting(true);
    try {
      const headers = await getServerAuthHeaders();
      const course = courses.find((c) => c.id === courseId);
      const res = await fetch('/api/ai/whiteboard-extract', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          imageBase64: stagedImage.base64,
          mimeType: stagedImage.mimeType,
          courseHint: course ? `${course.code} ${course.name}` : undefined,
        }),
      });
      const data = (await res.json()) as {
        title?: string;
        extractedText?: string;
        keyPoints?: string[];
        cached?: boolean;
        error?: string;
      };
      if (!res.ok) {
        setErrorMsg(data.error || `AI extraction failed (HTTP ${res.status}).`);
        return;
      }
      if (data.title) setDraftTitle(data.title);
      if (typeof data.extractedText === 'string') setDraftExtractedText(data.extractedText);
      if (Array.isArray(data.keyPoints)) setDraftKeyPoints(data.keyPoints.join('\n'));
      setExtractedByAi(true);
      showToast(data.cached ? 'Loaded cached whiteboard extraction. Review before saving.' : 'Extracted notes — review before saving.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Network error extracting whiteboard text.');
    } finally {
      setIsExtracting(false);
    }
  };

  const handleSaveNote = async () => {
    setErrorMsg(null);
    const cleanTitle = draftTitle.trim();
    if (!cleanTitle) {
      setErrorMsg('Add a title before saving this whiteboard note.');
      return;
    }
    const keyPoints = draftKeyPoints
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 20);

    await saveWhiteboardNote({
      ownerId,
      id: `wb_${Date.now().toString(36)}`,
      courseId: courseId || undefined,
      title: cleanTitle,
      dateLocal: todayLocal,
      extractedText: draftExtractedText.trim(),
      keyPoints,
      extractedByAi,
      imageDataUrl: stagedImage?.dataUrl,
      imageSizeBytes: stagedImage?.sizeBytes ?? 0,
      imageWidth: stagedImage?.width,
      imageHeight: stagedImage?.height,
      updatedAtUtc: new Date().toISOString(),
      schemaVersion: SCHEMA_VERSION,
    });

    setStagedImage(null);
    setDraftTitle('');
    setDraftExtractedText('');
    setDraftKeyPoints('');
    setExtractedByAi(false);
  };

  const courseName = (cid?: string) => {
    if (!cid) return '';
    const c = courses.find((x) => x.id === cid);
    return c ? `${c.code} · ${c.name}` : '';
  };

  return (
    <section
      data-testid="whiteboard-photos-panel"
      className="rounded-2xl bg-white dark:bg-[#161922] border border-[#E4E7EF] dark:border-[#262B38] p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-display font-bold text-sm flex items-center gap-2">
            <Camera className="w-4 h-4 cadence-accent-text shrink-0" />
            <span>Whiteboard &amp; Note Photos</span>
          </h3>
          <p className="text-xs text-[#6B7280] dark:text-[#94A3B8] mt-0.5">
            Auto-compressed to ~{WHITEBOARD_MAX_IMAGE_EDGE}px. Backups include metadata &amp; text only unless &ldquo;Include whiteboard photos&rdquo; is enabled.
          </p>
        </div>
        <div
          data-testid="whiteboard-storage-meter"
          className="text-[11px] font-mono px-2.5 py-1 rounded-lg bg-[#F6F7FA] dark:bg-[#1E222E] inline-flex items-center gap-1.5"
        >
          <HardDrive className="w-3.5 h-3.5" />
          <span>
            {formatBytesCompact(stats.usedBytes)} / {formatBytesCompact(stats.limitBytes)} ({stats.percentUsed}%)
          </span>
        </div>
      </div>

      {/* Storage bar */}
      <div className="h-2 rounded-full bg-[#ECEFF5] dark:bg-[#262B38] overflow-hidden">
        <div
          className={`cadence-bar-fill h-full transition-all ${
            stats.isOverLimit
              ? 'bg-[#B91C1C]'
              : stats.isNearLimit
                ? 'bg-[#D97706]'
                : 'cadence-accent-bg'
          }`}
          style={{ width: `${stats.percentUsed}%` }}
        />
      </div>

      {/* Upload & Review Sheet */}
      <div className="space-y-3 rounded-xl bg-[#F6F7FA] dark:bg-[#1E222E] p-3.5">
        <div className="flex flex-wrap gap-2">
          <select
            aria-label="Course for whiteboard photo"
            value={courseId}
            onChange={(e) => setCourseId(e.target.value)}
            className="flex-1 min-w-[160px] min-h-[44px] rounded-xl border border-[#D1D5DB] dark:border-[#334155] bg-white dark:bg-[#161922] px-3 text-base"
          >
            <option value="">General / No Course</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} · {c.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={stats.isOverLimit}
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[44px] px-3.5 rounded-xl cadence-accent-bg text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <Upload className="w-4 h-4" />
            <span>{stagedImage ? 'Replace Photo' : 'Add Photo'}</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            data-testid="whiteboard-file-input"
            onChange={(e) => void handlePhotoSelected(e)}
            className="hidden"
          />
        </div>

        {stagedImage && (
          <div data-testid="whiteboard-review-sheet" className="space-y-2.5 pt-1">
            <div className="flex items-center justify-between gap-2 text-[11px] text-[#4B5563] dark:text-[#CBD5E1]">
              <span>
                Compressed: {stagedImage.width}×{stagedImage.height}px · {formatBytesCompact(stagedImage.sizeBytes)}
              </span>
              <button
                type="button"
                data-testid="whiteboard-extract-btn"
                disabled={isExtracting}
                onClick={() => void handleExtractWithAi()}
                className="min-h-[44px] px-3 rounded-xl border border-[#1D4ED8] dark:border-[#60A5FA] cadence-accent-text font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{isExtracting ? 'Extracting…' : 'Extract Text (AI)'}</span>
              </button>
            </div>

            <img
              src={stagedImage.dataUrl}
              alt="Staged whiteboard preview"
              className="w-full max-h-48 object-contain rounded-xl bg-black/5 dark:bg-black/30"
            />
          </div>
        )}

        {(stagedImage || draftTitle || draftExtractedText) && (
          <div className="space-y-2">
            <input
              type="text"
              data-testid="whiteboard-title-input"
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              placeholder="Note title (review before saving)"
              className="w-full min-h-[44px] rounded-xl border border-[#D1D5DB] dark:border-[#334155] bg-white dark:bg-[#161922] px-3 text-base"
            />
            <textarea
              rows={3}
              data-testid="whiteboard-text-input"
              value={draftExtractedText}
              onChange={(e) => setDraftExtractedText(e.target.value)}
              placeholder="Extracted whiteboard text or handwritten notes…"
              className="w-full rounded-xl border border-[#D1D5DB] dark:border-[#334155] bg-white dark:bg-[#161922] p-3 text-base"
            />
            <textarea
              rows={2}
              value={draftKeyPoints}
              onChange={(e) => setDraftKeyPoints(e.target.value)}
              placeholder="Key points (one per line)"
              className="w-full rounded-xl border border-[#D1D5DB] dark:border-[#334155] bg-white dark:bg-[#161922] p-3 text-base"
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="whiteboard-save-btn"
                onClick={() => void handleSaveNote()}
                className="min-h-[44px] px-4 rounded-xl cadence-accent-bg text-xs font-semibold"
              >
                Save Whiteboard Note
              </button>
              <button
                type="button"
                onClick={() => {
                  setStagedImage(null);
                  setDraftTitle('');
                  setDraftExtractedText('');
                  setDraftKeyPoints('');
                }}
                className="min-h-[44px] px-4 rounded-xl border border-[#D1D5DB] dark:border-[#334155] text-xs font-medium"
              >
                Discard
              </button>
            </div>
          </div>
        )}

        {errorMsg && (
          <p role="alert" className="text-xs text-[#B91C1C] dark:text-[#F87171]">
            {errorMsg}
          </p>
        )}
      </div>

      {/* Saved Notes List */}
      {whiteboardNotes.length === 0 ? (
        <p className="text-xs text-[#6B7280] dark:text-[#94A3B8]">
          No whiteboard photos saved yet. Upload a board photo to compress it and optionally extract clean study notes.
        </p>
      ) : (
        <ul className="space-y-2.5">
          {whiteboardNotes.map((note) => (
            <li
              key={note.id}
              data-testid="whiteboard-note-card"
              className="rounded-xl border border-[#E4E7EF] dark:border-[#262B38] p-3 space-y-2 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold truncate">{note.title}</div>
                  <div className="text-[11px] text-[#6B7280] dark:text-[#94A3B8]">
                    {note.dateLocal}
                    {courseName(note.courseId) ? ` · ${courseName(note.courseId)}` : ''}
                    {note.imageSizeBytes > 0 ? ` · ${formatBytesCompact(note.imageSizeBytes)}` : ' · text only'}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="whiteboard-delete-btn"
                  onClick={() => void deleteWhiteboardNote(note.id)}
                  aria-label={`Delete whiteboard note ${note.title}`}
                  className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-[#B91C1C] dark:text-[#F87171] hover:bg-[#FEF2F2] dark:hover:bg-[#450A0A]/30 shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
              {note.imageDataUrl && (
                <img
                  src={note.imageDataUrl}
                  alt={note.title}
                  className="w-full max-h-40 object-contain rounded-lg bg-black/5 dark:bg-black/30"
                />
              )}
              {note.extractedText && (
                <p className="whitespace-pre-wrap text-[#374151] dark:text-[#CBD5E1]">{note.extractedText}</p>
              )}
              {note.keyPoints.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-[#4B5563] dark:text-[#CBD5E1]">
                  {note.keyPoints.map((kp, i) => (
                    <li key={i}>{kp}</li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
