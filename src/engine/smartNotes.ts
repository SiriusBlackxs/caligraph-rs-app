import { boundingBox } from './geometry';
import { detectMathExpression, normalizeMathExpression } from './digitalInk';
import type {
  CanvasBackground,
  NoteEraseMark,
  NoteFontStyle,
  SmartNote,
  StrokePoint,
} from './types';

const MAX_NOTE_ERASE_MARKS = 400;
const MATH_FONT_SCALE = 1.02;

let sharedEraseScratch: HTMLCanvasElement | null = null;
function getEraseScratchCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!sharedEraseScratch) {
    sharedEraseScratch = document.createElement('canvas');
  }
  const safeW = Math.max(1, Math.min(4096, Math.ceil(w)));
  const safeH = Math.max(1, Math.min(4096, Math.ceil(h)));
  if (sharedEraseScratch.width < safeW) sharedEraseScratch.width = safeW;
  if (sharedEraseScratch.height < safeH) sharedEraseScratch.height = safeH;
  const ctx = sharedEraseScratch.getContext('2d');
  if (ctx) {
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, safeW, safeH);
  }
  return sharedEraseScratch;
}

/**
 * Converts a world-space swept eraser capsule (x0, y0) -> (x1, y1) with radius
 * into local un-rotated note coordinates and appends deduplicated erase marks
 * wherever the capsule overlaps the note's text bounds.
 * Returns null if the eraser missed or added no new marks.
 */
export function appendNoteEraseMarks(
  note: SmartNote,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
  style: NoteFontStyle,
): NoteEraseMark[] | null {
  if (radius <= 0) return null;

  const meta = getNoteFontMeta(style);
  const visualSize = note.fontSize * (note.isMath ? MATH_FONT_SCALE : meta.scale);
  const approxCharW = visualSize * (note.isMath ? 0.56 : style === 'caveat' ? 0.48 : 0.54);
  const localW = Math.max(visualSize * 0.9, note.text.length * approxCharW) + 22;
  const localHalfH = visualSize * 0.72 + 12;

  const cos = Math.cos(-note.angleRad);
  const sin = Math.sin(-note.angleRad);
  const toLocal = (wx: number, wy: number) => {
    const dx = wx - note.x;
    const dy = wy - note.y;
    return {
      x: dx * cos - dy * sin,
      y: dx * sin + dy * cos,
    };
  };

  const p0 = toLocal(x0, y0);
  const p1 = toLocal(x1, y1);

  const capMinX = Math.min(p0.x, p1.x) - radius;
  const capMaxX = Math.max(p0.x, p1.x) + radius;
  const capMinY = Math.min(p0.y, p1.y) - radius;
  const capMaxY = Math.max(p0.y, p1.y) + radius;

  if (capMaxX < -18 || capMinX > localW || capMaxY < -localHalfH || capMinY > localHalfH) {
    return null;
  }

  const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  const stepSize = Math.max(2, radius * 0.35);
  const steps = Math.min(20, Math.max(1, Math.ceil(dist / stepSize)));
  const existing = note.eraseMarks ?? [];
  const next = existing.slice();
  const minSpacingSq = Math.pow(Math.max(2, radius * 0.25), 2);
  let added = false;

  for (let i = 0; i <= steps; i++) {
    if (next.length >= MAX_NOTE_ERASE_MARKS) break;
    const t = steps === 0 ? 1 : i / steps;
    const lx = p0.x + (p1.x - p0.x) * t;
    const ly = p0.y + (p1.y - p0.y) * t;
    if (lx < -18 - radius || lx > localW + radius || ly < -localHalfH - radius || ly > localHalfH + radius) {
      continue;
    }

    let duplicate = false;
    for (let j = next.length - 1; j >= Math.max(0, next.length - 48); j--) {
      const m = next[j];
      const dx = lx - m.x;
      const dy = ly - m.y;
      if (dx * dx + dy * dy <= minSpacingSq && m.r >= radius * 0.92) {
        duplicate = true;
        break;
      }
    }
    if (duplicate) continue;

    next.push({
      x: Math.round(lx * 10) / 10,
      y: Math.round(ly * 10) / 10,
      r: Math.round(radius * 10) / 10,
    });
    added = true;
  }

  return added ? next : null;
}

export const NOTE_FONT_OPTIONS: Array<{
  id: NoteFontStyle;
  label: string;
  title: string;
  family: string;
  weight: string;
  italic: boolean;
  scale: number;
}> = [
  {
    id: 'caveat',
    label: 'Corsivo',
    title: 'Scrittura corsiva naturale e fluida (Caveat)',
    family: '"Caveat", cursive',
    weight: '600',
    italic: false,
    scale: 1.24,
  },
  {
    id: 'kalam',
    label: 'Stampatello',
    title: 'Stampatello ordinato da quaderno (Patrick Hand)',
    family: '"Patrick Hand", "Plus Jakarta Sans", sans-serif',
    weight: '400',
    italic: false,
    scale: 1.04,
  },
  {
    id: 'cormorant',
    label: 'Elegante',
    title: 'Scrittura elegante stilografica (Cormorant Italic)',
    family: '"Cormorant Garamond", Georgia, serif',
    weight: '600',
    italic: true,
    scale: 1.12,
  },
];

function getNoteFontMeta(style: NoteFontStyle) {
  return NOTE_FONT_OPTIONS.find((o) => o.id === style) ?? NOTE_FONT_OPTIONS[0];
}

export const MIN_NOTE_FONT_SIZE = 16;
export const MAX_NOTE_FONT_SIZE = 1024;

export function resolveNoteFontCss(style: NoteFontStyle, fontSizePx: number, isMath = false): string {
  const safeSize = Math.max(12, Math.min(fontSizePx, 4096));
  if (isMath) {
    const scaled = safeSize * MATH_FONT_SCALE;
    return `italic 500 ${scaled.toFixed(1)}px "STIX Two Text", "Cambria Math", "Times New Roman", serif`;
  }
  const meta = getNoteFontMeta(style);
  const scaled = safeSize * meta.scale;
  return `${meta.italic ? 'italic ' : ''}${meta.weight} ${scaled.toFixed(1)}px ${meta.family}`;
}

export function estimateStrokeTiltRad(
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
): number {
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  const pts: Array<{ x: number; y: number }> = [];
  for (const s of strokes) {
    if (s.points.length === 0) continue;
    let bottomY = -Infinity;
    let bottomX = s.points[0].x;
    for (const p of s.points) {
      if (p.y > bottomY) {
        bottomY = p.y;
        bottomX = p.x;
      }
    }
    pts.push({ x: bottomX, y: bottomY });
    sumX += bottomX;
    sumY += bottomY;
    count++;
  }
  if (count < 2) return 0;
  const mx = sumX / count;
  const my = sumY / count;
  let num = 0;
  let den = 0;
  for (const p of pts) {
    const dx = p.x - mx;
    num += dx * (p.y - my);
    den += dx * dx;
  }
  if (den < 600) return 0;
  const angle = Math.atan2(num, den);
  // Keep notes neatly leveled: gently preserve tiny tilt up to ±3.5°
  const maxTilt = (3.5 * Math.PI) / 180;
  return Math.max(-maxTilt, Math.min(maxTilt, angle * 0.35));
}

export function computeMedianNoteFontSize(
  notes: ReadonlyArray<SmartNote>,
  excludeClusterId?: number,
): number | undefined {
  const sizes = notes
    .filter(
      (n) =>
        n.sourceStrokeIds.length > 0 &&
        (excludeClusterId === undefined || n.clusterId !== excludeClusterId) &&
        Number.isFinite(n.fontSize) &&
        n.fontSize >= 16,
    )
    .map((n) => n.fontSize)
    .sort((a, b) => a - b);
  if (sizes.length === 0) return undefined;
  const mid = Math.floor(sizes.length / 2);
  return sizes.length % 2 === 1 ? sizes[mid] : (sizes[mid - 1] + sizes[mid]) * 0.5;
}

export function buildSmartNoteFromCluster(
  id: number,
  clusterId: number,
  text: string,
  strokes: ReadonlyArray<{ id: number; points: readonly StrokePoint[] }>,
  color: string,
  referenceXHeight?: number,
  isMath = false,
  pageAnchorFontSize?: number,
): SmartNote | null {
  const cleanedRaw = text.replace(/\s+/g, ' ').trim();
  const cleaned = isMath ? normalizeMathExpression(cleanedRaw) : cleanedRaw;
  if (!cleaned || strokes.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const sourceStrokeIds: number[] = [];

  for (const s of strokes) {
    if (s.points.length === 0) continue;
    sourceStrokeIds.push(s.id);
    const [bx0, by0, bx1, by1] = boundingBox(s.points);
    minX = Math.min(minX, bx0);
    minY = Math.min(minY, by0);
    maxX = Math.max(maxX, bx1);
    maxY = Math.max(maxY, by1);
  }
  if (!Number.isFinite(minX) || sourceStrokeIds.length === 0) return null;

  const spanX = Math.max(maxX - minX, 24);
  const spanY = Math.max(maxY - minY, 20);

  // Normalize vertical span by letter-zone structure so x-height-only words ("casa")
  // and tall words ("TRATTO", "giallo") produce consistent visual sizing.
  const hasAscOrCap = /[bdfhkltijìí\p{Lu}0-9?!ÀÁÈÉÌÍÒÓÙÚ]/u.test(cleaned);
  const hasDesc = /[fgjpqy]/.test(cleaned);
  const zoneFactor = isMath
    ? 1.55
    : hasAscOrCap && hasDesc
      ? 1.85
      : hasAscOrCap || hasDesc
        ? 1.38
        : 1.0;
  const xHeightFromSpan = spanY / zoneFactor;
  const baseFromSpan = xHeightFromSpan * 1.15;

  // Keep page paragraphs and concept-map nodes visually uniform by anchoring to
  // existing user Smart Notes first, falling back to page reference x-height.
  const anchorFromRef =
    referenceXHeight && referenceXHeight >= 14 ? referenceXHeight * 1.48 : null;
  const anchorSize =
    pageAnchorFontSize && pageAnchorFontSize >= 24 ? pageAnchorFontSize : anchorFromRef;

  const blendedSize = anchorSize
    ? anchorSize * 0.78 +
      Math.min(Math.max(baseFromSpan, anchorSize * 0.85), anchorSize * 1.16) * 0.22
    : baseFromSpan;
  const minSize = 30;
  const maxSize = 48;
  const fontSize = Math.round(Math.max(minSize, Math.min(blendedSize, maxSize)));

  // Level lines neatly for easy reading (tiny organic tilt <= 3.5° for multi-stroke lines)
  const angleRad = cleaned.length <= 2 ? 0 : estimateStrokeTiltRad(strokes);

  return {
    id,
    clusterId,
    text: cleaned,
    x: minX,
    y: minY + spanY * 0.52,
    fontSize,
    maxWidth: Math.max(spanX * 1.35, fontSize * cleaned.length * 0.62),
    angleRad,
    color,
    sourceStrokeIds,
    isMath,
  };
}

export function estimateSmartNoteBounds(
  note: SmartNote,
  style: NoteFontStyle,
): { minX: number; minY: number; maxX: number; maxY: number } {
  const meta = getNoteFontMeta(style);
  const visualSize = note.fontSize * (note.isMath ? MATH_FONT_SCALE : meta.scale);
  const approxCharW = visualSize * (note.isMath ? 0.52 : style === 'caveat' ? 0.44 : 0.50);
  const width = Math.max(visualSize * 0.9, note.text.length * approxCharW);
  const halfH = visualSize * 0.62;
  return {
    minX: note.x - 6,
    minY: note.y - halfH - 4,
    maxX: note.x + width + 8,
    maxY: note.y + halfH + 4,
  };
}

export function getRotatedSmartNoteWorldBounds(
  note: SmartNote,
  style: NoteFontStyle,
): { minX: number; minY: number; maxX: number; maxY: number } {
  const { width, halfH } = getSmartNoteLocalMetrics(note, style);
  const corners: Array<[number, number]> = [
    [-6, -halfH - 4],
    [width + 8, -halfH - 4],
    [width + 8, halfH + 4],
    [-6, halfH + 4],
  ];
  const cos = Math.cos(note.angleRad);
  const sin = Math.sin(note.angleRad);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [lx, ly] of corners) {
    const wx = note.x + lx * cos - ly * sin;
    const wy = note.y + lx * sin + ly * cos;
    minX = Math.min(minX, wx);
    minY = Math.min(minY, wy);
    maxX = Math.max(maxX, wx);
    maxY = Math.max(maxY, wy);
  }
  return { minX, minY, maxX, maxY };
}

function getSmartNoteLocalMetrics(note: SmartNote, style: NoteFontStyle) {
  const meta = getNoteFontMeta(style);
  const visualSize = note.fontSize * (note.isMath ? MATH_FONT_SCALE : meta.scale);
  const approxCharW = visualSize * (note.isMath ? 0.52 : style === 'caveat' ? 0.44 : 0.50);
  const width = Math.max(visualSize * 0.9, note.text.length * approxCharW);
  const visualH = visualSize * 1.12;
  const halfH = visualSize * 0.62;
  return { visualSize, width, visualH, halfH };
}

export function getSmartNoteCenter(note: SmartNote, style: NoteFontStyle): { x: number; y: number } {
  const { width } = getSmartNoteLocalMetrics(note, style);
  const localCx = width * 0.5;
  const cos = Math.cos(note.angleRad);
  const sin = Math.sin(note.angleRad);
  return {
    x: note.x + localCx * cos,
    y: note.y + localCx * sin,
  };
}

export function rotateSmartNoteAroundCenter(
  note: SmartNote,
  style: NoteFontStyle,
  nextAngleRad: number,
  fixedCenter?: { x: number; y: number },
): { x: number; y: number; angleRad: number } {
  const { width } = getSmartNoteLocalMetrics(note, style);
  const center = fixedCenter ?? getSmartNoteCenter(note, style);
  const localCx = width * 0.5;
  return {
    x: center.x - localCx * Math.cos(nextAngleRad),
    y: center.y - localCx * Math.sin(nextAngleRad),
    angleRad: nextAngleRad,
  };
}

export function getSmartNoteRotateHandle(
  note: SmartNote,
  style: NoteFontStyle,
  zoom: number,
): { x: number; y: number; centerX: number; centerY: number } {
  const { width, visualH } = getSmartNoteLocalMetrics(note, style);
  const safeZoom = Math.max(zoom, 0.2);
  const localX = width * 0.5;
  const localY = -(visualH * 0.56 + 24 / safeZoom);
  const cos = Math.cos(note.angleRad);
  const sin = Math.sin(note.angleRad);
  const center = getSmartNoteCenter(note, style);
  return {
    x: note.x + localX * cos - localY * sin,
    y: note.y + localX * sin + localY * cos,
    centerX: center.x,
    centerY: center.y,
  };
}

export function hitTestSmartNote(
  note: SmartNote,
  wx: number,
  wy: number,
  style: NoteFontStyle,
  tolerance = 8,
): boolean {
  const { width, halfH } = getSmartNoteLocalMetrics(note, style);
  const dx = wx - note.x;
  const dy = wy - note.y;
  const cos = Math.cos(-note.angleRad);
  const sin = Math.sin(-note.angleRad);
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;
  return (
    lx >= -6 - tolerance &&
    lx <= width + 8 + tolerance &&
    ly >= -halfH - 4 - tolerance &&
    ly <= halfH + 4 + tolerance
  );
}

export function drawSmartNoteOnCanvas(
  ctx: CanvasRenderingContext2D,
  note: SmartNote,
  style: NoteFontStyle,
  zoom: number,
  panX: number,
  panY: number,
  centerX: number,
  centerY: number,
  darkBg: boolean,
  isSelected = false,
  isHovered = false,
  alpha = 1,
): { screenX: number; screenY: number; screenW: number; screenH: number } {
  const sx = centerX + note.x * zoom + panX;
  const sy = centerY + note.y * zoom + panY;
  const screenFontSize = note.fontSize * zoom;

  ctx.save();
  if (alpha < 1) {
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  }
  ctx.translate(sx, sy);
  if (Math.abs(note.angleRad) > 0.002) {
    ctx.rotate(note.angleRad);
  }

  const displayText = note.isMath ? normalizeMathExpression(note.text) : note.text;
  ctx.font = resolveNoteFontCss(style, screenFontSize, note.isMath);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const metrics = ctx.measureText(displayText);
  const meta = getNoteFontMeta(style);
  const visualH = screenFontSize * (note.isMath ? MATH_FONT_SCALE : meta.scale) * 1.12;
  const w = Math.max(metrics.width, screenFontSize * 0.7);

  if (isSelected || isHovered) {
    ctx.save();
    ctx.fillStyle = darkBg
      ? isSelected
        ? 'rgba(245, 158, 11, 0.10)'
        : 'rgba(245, 158, 11, 0.05)'
      : isSelected
        ? 'rgba(180, 83, 9, 0.08)'
        : 'rgba(180, 83, 9, 0.04)';
    ctx.strokeStyle = darkBg
      ? isSelected
        ? 'rgba(251, 191, 36, 0.86)'
        : 'rgba(251, 191, 36, 0.55)'
      : isSelected
        ? 'rgba(217, 119, 6, 0.86)'
        : 'rgba(217, 119, 6, 0.52)';
    ctx.lineWidth = isSelected ? 1.4 : 1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash(isSelected ? [] : [4, 4]);
    ctx.beginPath();
    ctx.roundRect(-8, -visualH * 0.56, w + 16, visualH * 1.12, 10);
    ctx.fill();
    ctx.stroke();
    if (isSelected) {
      const midX = w * 0.5;
      const topY = -visualH * 0.56;
      const handleY = topY - 24;
      ctx.setLineDash([]);
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(midX, topY);
      ctx.lineTo(midX, handleY + 5.5);
      ctx.stroke();
      ctx.fillStyle = darkBg ? '#18181b' : '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(midX, handleY, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = darkBg ? '#fbbf24' : '#d97706';
      ctx.beginPath();
      ctx.arc(midX, handleY, 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  const marks = note.eraseMarks;
  if (marks && marks.length > 0) {
    const pad = Math.max(16, screenFontSize * 0.5);
    const localLeft = -pad;
    const localTop = -visualH * 0.65 - pad;
    const boxW = w + pad * 2;
    const boxH = visualH * 1.3 + pad * 2;
    const tf = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
    const dprScale = tf ? Math.max(1, Math.min(3, Math.hypot(tf.a, tf.b))) : 1;
    const effScale = Math.min(dprScale, 4096 / Math.max(1, boxW), 4096 / Math.max(1, boxH));
    const scratch = getEraseScratchCanvas(boxW * effScale, boxH * effScale);
    const sCtx = scratch?.getContext('2d');
    if (scratch && sCtx) {
      sCtx.setTransform(1, 0, 0, 1, 0, 0);
      sCtx.clearRect(0, 0, scratch.width, scratch.height);
      sCtx.save();
      sCtx.scale(effScale, effScale);
      sCtx.translate(-localLeft, -localTop);
      sCtx.font = ctx.font;
      sCtx.textBaseline = 'middle';
      sCtx.textAlign = 'left';
      sCtx.fillStyle = note.color;
      if (darkBg) {
        sCtx.shadowColor = 'rgba(0, 0, 0, 0.35)';
        sCtx.shadowBlur = 1.5;
        sCtx.shadowOffsetY = 0.8;
      }
      sCtx.fillText(displayText, 0, 0);
      sCtx.shadowColor = 'transparent';
      sCtx.shadowBlur = 0;
      sCtx.shadowOffsetY = 0;
      sCtx.globalCompositeOperation = 'destination-out';
      sCtx.fillStyle = '#000';
      sCtx.beginPath();
      for (const m of marks) {
        const mx = m.x * zoom;
        const my = m.y * zoom;
        const mr = Math.max(1, m.r * zoom);
        sCtx.moveTo(mx + mr, my);
        sCtx.arc(mx, my, mr, 0, Math.PI * 2);
      }
      sCtx.fill();
      sCtx.restore();
      ctx.drawImage(scratch, localLeft, localTop, boxW, boxH);
    } else {
      ctx.fillStyle = note.color;
      ctx.fillText(displayText, 0, 0);
    }
  } else {
    ctx.fillStyle = note.color;
    // Subtle crisp shadow on dark chalkboard only for warm legibility
    if (darkBg) {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
      ctx.shadowBlur = 1.5;
      ctx.shadowOffsetY = 0.8;
    }
    ctx.fillText(displayText, 0, 0);
  }
  ctx.restore();

  return {
    screenX: sx,
    screenY: sy - visualH * 0.5,
    screenW: w,
    screenH: visualH,
  };
}

export function createDemoSmartNotes(bg: CanvasBackground): SmartNote[] {
  const ink = bg === 'dark' ? '#f4f4f5' : '#18181b';
  const accent = bg === 'dark' ? '#fbbf24' : '#b45309';
  return [
    {
      id: 9001,
      clusterId: 9001,
      text: 'Idea chiave',
      x: -225,
      y: -124,
      fontSize: 38,
      maxWidth: 260,
      angleRad: 0,
      color: accent,
      sourceStrokeIds: [],
    },
    {
      id: 9002,
      clusterId: 9002,
      text: 'Appunti ordinati e leggibili',
      x: -225,
      y: 158,
      fontSize: 30,
      maxWidth: 380,
      angleRad: 0,
      color: ink,
      sourceStrokeIds: [],
    },
  ];
}

/**
 * Ensures every SmartNote on a page has a unique numeric `id` so selecting,
 * dragging, resizing, rotating, or editing one text note never accidentally
 * affects another note that collided with the same ID after reload.
 */
export function dedupeSmartNoteIds(notes: SmartNote[]): SmartNote[] {
  const seenIds = new Set<number>();
  let hasDuplicate = false;
  let nextId = 10000;
  for (const n of notes) {
    if (n.id >= nextId) nextId = n.id + 1;
    if (n.clusterId >= nextId) nextId = n.clusterId + 1;
    if (seenIds.has(n.id)) hasDuplicate = true;
    seenIds.add(n.id);
  }
  if (!hasDuplicate) return notes;

  const used = new Set<number>();
  return notes.map((n) => {
    if (!used.has(n.id)) {
      used.add(n.id);
      return n;
    }
    const freshId = nextId++;
    used.add(freshId);
    const isStandalone = n.sourceStrokeIds.length === 0;
    return {
      ...n,
      id: freshId,
      ...(isStandalone ? { clusterId: freshId } : {}),
    };
  });
}

/**
 * Aligns a newly recognized SmartNote to the baseline, tilt angle, and
 * readable spacing of the closest neighboring note immediately to its left on
 * the same horizontal line.
 */
export function alignNoteToSameLineNeighbor(
  note: SmartNote,
  existingNotes: ReadonlyArray<SmartNote>,
  style: NoteFontStyle,
): SmartNote {
  const verticalTol = Math.max(note.fontSize * 0.65, 22);
  let bestNeighbor: SmartNote | null = null;
  let bestGap = Infinity;

  for (const cand of existingNotes) {
    if (cand.clusterId === note.clusterId || cand.sourceStrokeIds.length === 0) continue;
    if (Math.abs(cand.y - note.y) > verticalTol) continue;
    if (cand.x >= note.x) continue;
    const nb = estimateSmartNoteBounds(cand, style);
    const gap = note.x - nb.maxX;
    if (gap >= -20 && gap <= 120 && Math.abs(gap) < Math.abs(bestGap)) {
      bestGap = gap;
      bestNeighbor = cand;
    }
  }

  if (!bestNeighbor) return note;

  const neighborBounds = estimateSmartNoteBounds(bestNeighbor, style);
  const minGap = Math.max(8, note.fontSize * 0.22);
  const nextX = note.x < neighborBounds.maxX + minGap ? neighborBounds.maxX + minGap : note.x;

  return {
    ...note,
    x: nextX,
    y: bestNeighbor.y,
    angleRad: bestNeighbor.angleRad,
  };
}

/**
 * Finds a recently settled non-standalone cluster immediately to the left or
 * overlapping on the same horizontal baseline so quick follow-up strokes (like
 * finishing "3x+5x =8x" after a brief pause) merge into one clean recognition
 * cluster instead of splitting in two.
 */
export function findMergeableRecentCluster(
  notes: ReadonlyArray<SmartNote>,
  bounds: readonly [number, number, number, number],
  nowMs: number,
  recentClusterTimes: ReadonlyMap<number, number>,
  style: NoteFontStyle,
  maxAgeMs = 2800,
): number | null {
  const [minX, minY, maxX, maxY] = bounds;
  const clusterCenterY = (minY + maxY) * 0.5;
  const clusterHeight = Math.max(maxY - minY, 24);
  const verticalTol = Math.max(clusterHeight * 0.85, 36);
  const maxHorizontalGap = Math.max(clusterHeight * 0.95, 42);

  let bestClusterId: number | null = null;
  let bestDist = Infinity;

  for (const n of notes) {
    if (n.sourceStrokeIds.length === 0 || n.text.length > 48) continue;
    const settledAt = recentClusterTimes.get(n.clusterId);
    if (settledAt === undefined || nowMs - settledAt > maxAgeMs) continue;
    if (Math.abs(n.y - clusterCenterY) > verticalTol) continue;

    const nb = estimateSmartNoteBounds(n, style);
    const horizontalGap =
      minX > nb.maxX ? minX - nb.maxX : nb.minX > maxX ? nb.minX - maxX : 0;
    if (horizontalGap <= maxHorizontalGap && horizontalGap < bestDist) {
      bestDist = horizontalGap;
      bestClusterId = n.clusterId;
    }
  }

  return bestClusterId;
}

/**
 * Finds a recently settled calligraphy cluster from raw strokes even before its
 * SmartNote has been finalized (e.g., while a local WebGPU VLM is still running),
 * so a brief pause mid-word ("C" ... "IAO") merges into one full recognition call.
 */
export function findMergeableRecentStrokeCluster(
  strokes: ReadonlyArray<{
    clusterId?: number;
    points: readonly StrokePoint[];
  }>,
  bounds: readonly [number, number, number, number],
  nowMs: number,
  recentClusterTimes: ReadonlyMap<number, number>,
  maxAgeMs = 3500,
): number | null {
  const [minX, minY, maxX, maxY] = bounds;
  const clusterCenterY = (minY + maxY) * 0.5;
  const clusterHeight = Math.max(maxY - minY, 24);

  const clusterBoxes = new Map<number, [number, number, number, number]>();
  for (const s of strokes) {
    const cid = s.clusterId;
    if (cid === undefined || s.points.length === 0) continue;
    const settledAt = recentClusterTimes.get(cid);
    if (settledAt === undefined || nowMs - settledAt > maxAgeMs) continue;
    const [bx0, by0, bx1, by1] = boundingBox(s.points);
    if (!Number.isFinite(bx0)) continue;
    const existing = clusterBoxes.get(cid);
    if (existing) {
      existing[0] = Math.min(existing[0], bx0);
      existing[1] = Math.min(existing[1], by0);
      existing[2] = Math.max(existing[2], bx1);
      existing[3] = Math.max(existing[3], by1);
    } else {
      clusterBoxes.set(cid, [bx0, by0, bx1, by1]);
    }
  }

  let bestClusterId: number | null = null;
  let bestDist = Infinity;

  for (const [cid, cb] of clusterBoxes.entries()) {
    const refH = Math.max(clusterHeight, cb[3] - cb[1], 24);
    const verticalTol = Math.max(refH * 0.78, 36);
    const maxHorizontalGap = Math.max(refH * 0.75, 42);
    const cbCenterY = (cb[1] + cb[3]) * 0.5;
    if (Math.abs(cbCenterY - clusterCenterY) > verticalTol) continue;

    const horizontalGap =
      minX > cb[2] ? minX - cb[2] : cb[0] > maxX ? cb[0] - maxX : 0;
    if (horizontalGap <= maxHorizontalGap && horizontalGap < bestDist) {
      bestDist = horizontalGap;
      bestClusterId = cid;
    }
  }

  return bestClusterId;
}

const COMPACT_MATH_TERM_RE = /^[+-]?\d*[a-zA-Z](?:\^\d+)?$/;
const ITALIAN_SINGLE_VOWEL_PARTICLES = new Set(['a', 'e', 'i', 'o']);

/**
 * When a newly recognized note is mathematical, promotes adjacent algebraic
 * terms on the same line or immediately above to consistent math typography
 * and harmonizes their fontSize so multi-step equations look unified.
 */
export function reconcileNearbyMathNotes(
  notes: ReadonlyArray<SmartNote>,
  anchorNote: SmartNote,
): SmartNote[] {
  if (!anchorNote.isMath) return notes.slice();
  const sameLineTol = Math.max(anchorNote.fontSize * 0.85, 36);
  const prevLineMaxGap = Math.max(anchorNote.fontSize * 3.8, 160);
  let changed = false;

  const updated = notes.map((n) => {
    if (n.clusterId === anchorNote.clusterId || n.sourceStrokeIds.length === 0) return n;
    const dy = Math.abs(anchorNote.y - n.y);
    const dx = Math.abs(anchorNote.x - n.x);
    const isNear = (dy <= sameLineTol && dx <= 520) || (dy <= prevLineMaxGap && dx <= 420);
    if (!isNear) return n;

    const trimmed = n.text.trim();
    if (ITALIAN_SINGLE_VOWEL_PARTICLES.has(trimmed.toLowerCase())) return n;

    const looksMath =
      Boolean(n.isMath) ||
      detectMathExpression(trimmed) ||
      (trimmed.length <= 8 && COMPACT_MATH_TERM_RE.test(trimmed));
    if (!looksMath) return n;

    const normalizedText = normalizeMathExpression(n.text);
    const needsMathFlag = !n.isMath;
    const needsSizeAlign = Math.abs(n.fontSize - anchorNote.fontSize) > 2;
    const needsTextNorm = normalizedText !== n.text;
    if (!needsMathFlag && !needsSizeAlign && !needsTextNorm) return n;

    changed = true;
    return {
      ...n,
      text: normalizedText,
      isMath: true,
      fontSize: anchorNote.fontSize,
    };
  });

  return changed ? updated : notes.slice();
}
