export const MAX_PDF_UPLOAD_BYTES = 30 * 1024 * 1024;
export const MAX_XOPP_UPLOAD_BYTES = 15 * 1024 * 1024;
export const MAX_XOPP_DECOMPRESSED_BYTES = 20 * 1024 * 1024;
export const MAX_BG_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_BG_IMAGE_CHARS = 8 * 1024 * 1024;
export const MAX_BG_IMAGE_SIDE = 8192;
export const MAX_BG_IMAGE_PIXELS = 40_000_000;

export const MAX_NOTEBOOKS = 100;
export const MAX_PAGES_PER_NOTEBOOK = 200;
export const MAX_STROKES_PER_PAGE = 20_000;
export const MAX_POINTS_PER_STROKE = 15_000;
export const MAX_TOTAL_XOPP_PAGES = 100;
export const MAX_TOTAL_XOPP_STROKES = 100_000;
export const MAX_TOTAL_XOPP_POINTS = 500_000;
export const MAX_SMART_NOTES_PER_PAGE = 2000;
export const MAX_SMART_NOTE_CHARS = 8000;
export const MAX_TITLE_CHARS = 120;
export const MAX_ID_CHARS = 80;
export const MAX_BACKUP_BYTES = 25 * 1024 * 1024;

export const SAFE_COLOR_RE = /^(#[0-9a-f]{3}|#[0-9a-f]{6}|#[0-9a-f]{8}|rgba?\([\d\s.,%]+\))$/i;
// Strict base64 PNG/JPEG/WebP only (explicitly excludes SVG and whitespace tricks)
export const SAFE_BG_DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
export const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
export const VALID_LINE_STYLES = new Set(['solid', 'dashed', 'dotted']);

export function isSafeColor(val: unknown): val is string {
  return typeof val === 'string' && val.length <= 64 && SAFE_COLOR_RE.test(val.trim());
}

export function isSafeBgDataUrl(val: unknown): val is string {
  if (typeof val !== 'string' || val.length === 0 || val.length > MAX_BG_IMAGE_CHARS) {
    return false;
  }
  return SAFE_BG_DATA_URL_RE.test(val);
}

export function sanitizeNotebookTitle(raw: unknown, fallback = 'Appunti'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    // Strip ASCII control characters
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE_CHARS);
  return cleaned || fallback;
}

export function isSafeId(raw: unknown): raw is string {
  return typeof raw === 'string' && SAFE_ID_RE.test(raw);
}
