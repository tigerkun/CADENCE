import { z } from 'zod';
import type { WhiteboardNote } from '../types/cadence';

export const WHITEBOARD_MAX_IMAGE_EDGE = 1600;
export const WHITEBOARD_STORAGE_LIMIT_BYTES = 8 * 1024 * 1024; // 8 MB local/Firestore-safe cap
export const WHITEBOARD_MAX_SINGLE_IMAGE_BYTES = 900 * 1024; // ~900 KB per compressed note (fits safely under 1 MiB Firestore doc limit)

export const WhiteboardExtractResponseSchema = z.object({
  title: z.string().min(1).max(160),
  extractedText: z.string().max(8000),
  keyPoints: z.array(z.string().min(1).max(240)).max(20),
});

export type WhiteboardExtractResponse = z.infer<typeof WhiteboardExtractResponseSchema>;

export interface WhiteboardStorageStats {
  count: number;
  usedBytes: number;
  limitBytes: number;
  remainingBytes: number;
  percentUsed: number;
  isNearLimit: boolean;
  isOverLimit: boolean;
}

export function computeWhiteboardStorageStats(notes: WhiteboardNote[]): WhiteboardStorageStats {
  const usedBytes = notes.reduce((acc, n) => acc + Math.max(0, Math.round(n.imageSizeBytes || 0)), 0);
  const remainingBytes = Math.max(0, WHITEBOARD_STORAGE_LIMIT_BYTES - usedBytes);
  const percentUsed = Math.min(100, Math.round((usedBytes / WHITEBOARD_STORAGE_LIMIT_BYTES) * 100));
  return {
    count: notes.length,
    usedBytes,
    limitBytes: WHITEBOARD_STORAGE_LIMIT_BYTES,
    remainingBytes,
    percentUsed,
    isNearLimit: percentUsed >= 80,
    isOverLimit: usedBytes >= WHITEBOARD_STORAGE_LIMIT_BYTES,
  };
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Backup hygiene: omit binary imageDataUrl unless user explicitly checks "Include images".
 * Metadata, extractedText, and keyPoints are ALWAYS preserved.
 */
export function stripWhiteboardImagesForBackup(
  notes: WhiteboardNote[],
  includeImages: boolean
): WhiteboardNote[] {
  if (includeImages) return notes.map((n) => ({ ...n }));
  return notes.map((n) => {
    const { imageDataUrl: _omit, ...rest } = n;
    return { ...rest };
  });
}

export function computeScaledDimensions(
  width: number,
  height: number,
  maxEdge: number = WHITEBOARD_MAX_IMAGE_EDGE
): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: maxEdge, height: maxEdge };
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width: Math.round(width), height: Math.round(height) };
  const ratio = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  };
}

/**
 * Browser-side compressor: scales photo to max 1600px edge and exports JPEG data URL.
 */
export async function compressWhiteboardImageFile(file: File): Promise<{
  dataUrl: string;
  base64: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
}> {
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    const base64 = rawDataUrl.split(',')[1] || '';
    return {
      dataUrl: rawDataUrl,
      base64,
      mimeType: file.type || 'image/jpeg',
      sizeBytes: Math.round((base64.length * 3) / 4),
      width: 0,
      height: 0,
    };
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Could not decode image.'));
    el.src = rawDataUrl;
  });

  const dims = computeScaledDimensions(img.naturalWidth || img.width, img.naturalHeight || img.height);
  const canvas = document.createElement('canvas');
  canvas.width = dims.width;
  canvas.height = dims.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable.');
  }
  ctx.drawImage(img, 0, 0, dims.width, dims.height);

  let quality = 0.82;
  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  let base64 = dataUrl.split(',')[1] || '';
  let sizeBytes = Math.round((base64.length * 3) / 4);

  while (sizeBytes > WHITEBOARD_MAX_SINGLE_IMAGE_BYTES && quality > 0.4) {
    quality -= 0.12;
    dataUrl = canvas.toDataURL('image/jpeg', quality);
    base64 = dataUrl.split(',')[1] || '';
    sizeBytes = Math.round((base64.length * 3) / 4);
  }

  return {
    dataUrl,
    base64,
    mimeType: 'image/jpeg',
    sizeBytes,
    width: dims.width,
    height: dims.height,
  };
}
