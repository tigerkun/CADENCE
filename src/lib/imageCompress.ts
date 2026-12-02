/**
 * Efficiency #4: Downscale uploaded photos to ~1600px max edge and JPEG-compress before
 * sending to Gemini AI routes to cut upload latency and token/bandwidth cost.
 * PDFs and non-raster files pass through cleanly without alteration.
 */

export interface PreparedUploadPayload {
  base64: string;
  mimeType: string;
  originalBytes: number;
  preparedBytes: number;
  wasCompressed: boolean;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const s = String(reader.result ?? '');
      resolve(s.includes(',') ? s.split(',')[1] : s);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export async function prepareFileForAiUpload(
  file: File,
  opts?: { maxDimensionPx?: number; jpegQuality?: number }
): Promise<PreparedUploadPayload> {
  const maxDim = opts?.maxDimensionPx ?? 1600;
  const quality = opts?.jpegQuality ?? 0.82;
  const mime = file.type || 'application/octet-stream';

  // Only compress raster images in browser contexts with Canvas support
  const isCompressibleImage =
    mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp';

  if (!isCompressibleImage || typeof window === 'undefined' || typeof document === 'undefined') {
    const base64 = await readFileAsBase64(file);
    return {
      base64,
      mimeType: mime,
      originalBytes: file.size,
      preparedBytes: Math.floor((base64.length * 3) / 4),
      wasCompressed: false,
    };
  }

  try {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image decode failed'));
        el.src = objectUrl;
      });

      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const targetW = Math.max(1, Math.round(img.naturalWidth * scale));
      const targetH = Math.max(1, Math.round(img.naturalHeight * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D unavailable');

      // White background prevents transparent PNGs turning black in JPEG
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(img, 0, 0, targetW, targetH);

      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      const preparedBytes = Math.floor((base64.length * 3) / 4);

      // Only use compressed output if it actually reduced dimensions or size
      if (scale < 1 || preparedBytes < file.size) {
        return {
          base64,
          mimeType: 'image/jpeg',
          originalBytes: file.size,
          preparedBytes,
          wasCompressed: true,
        };
      }
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    // Graceful fallback to original bytes if browser canvas fails
  }

  const fallbackBase64 = await readFileAsBase64(file);
  return {
    base64: fallbackBase64,
    mimeType: mime,
    originalBytes: file.size,
    preparedBytes: Math.floor((fallbackBase64.length * 3) / 4),
    wasCompressed: false,
  };
}
