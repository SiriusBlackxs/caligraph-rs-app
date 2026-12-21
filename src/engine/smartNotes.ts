import { boundingBox } from './calligraphy';
import type { CanvasBackground, NoteFontStyle, SmartNote, StrokePoint } from './types';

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

export function getNoteFontMeta(style: NoteFontStyle) {
  return NOTE_FONT_OPTIONS.find((o) => o.id === style) ?? NOTE_FONT_OPTIONS[0];
}

export function resolveNoteFontCss(style: NoteFontStyle, fontSizePx: number, isMath = false): string {
  const safeSize = Math.max(12, Math.min(fontSizePx, 240));
  if (isMath) {
    return `italic 500 ${safeSize.toFixed(1)}px "Cormorant Garamond", Georgia, serif`;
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
        !n.isMath &&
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
  const cleaned = text.replace(/\s+/g, ' ').trim();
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
  const hasAscOrCap = /[bdfhkltA-ZÀ-Ü0-9?!]/.test(cleaned);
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
    !isMath && pageAnchorFontSize && pageAnchorFontSize >= 24
      ? pageAnchorFontSize
      : anchorFromRef;

  const blendedSize = anchorSize
    ? anchorSize * 0.78 +
      Math.min(Math.max(baseFromSpan, anchorSize * 0.85), anchorSize * 1.16) * 0.22
    : baseFromSpan;
  const minSize = 30;
  const maxSize = isMath ? 52 : 48;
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
  const visualSize = note.fontSize * (note.isMath ? 1.1 : meta.scale);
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

export function hitTestSmartNote(
  note: SmartNote,
  wx: number,
  wy: number,
  style: NoteFontStyle,
  tolerance = 8,
): boolean {
  const b = estimateSmartNoteBounds(note, style);
  return (
    wx >= b.minX - tolerance &&
    wx <= b.maxX + tolerance &&
    wy >= b.minY - tolerance &&
    wy <= b.maxY + tolerance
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
): { screenX: number; screenY: number; screenW: number; screenH: number } {
  const sx = centerX + note.x * zoom + panX;
  const sy = centerY + note.y * zoom + panY;
  const screenFontSize = note.fontSize * zoom;

  ctx.save();
  ctx.translate(sx, sy);
  if (Math.abs(note.angleRad) > 0.002) {
    ctx.rotate(note.angleRad);
  }

  ctx.font = resolveNoteFontCss(style, screenFontSize, note.isMath);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const metrics = ctx.measureText(note.text);
  const meta = getNoteFontMeta(style);
  const visualH = screenFontSize * (note.isMath ? 1.12 : meta.scale) * 1.12;
  const w = Math.max(metrics.width, screenFontSize * 0.7);

  if (isSelected || isHovered) {
    ctx.save();
    ctx.fillStyle = darkBg
      ? isSelected
        ? 'rgba(245, 158, 11, 0.12)'
        : 'rgba(245, 158, 11, 0.06)'
      : isSelected
        ? 'rgba(180, 83, 9, 0.10)'
        : 'rgba(180, 83, 9, 0.05)';
    ctx.strokeStyle = darkBg ? 'rgba(245, 158, 11, 0.78)' : 'rgba(180, 83, 9, 0.72)';
    ctx.lineWidth = isSelected ? 1.4 : 1;
    ctx.setLineDash(isSelected ? [] : [4, 3]);
    ctx.beginPath();
    ctx.roundRect(-8, -visualH * 0.56, w + 16, visualH * 1.12, 8);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  ctx.fillStyle = note.color;
  // Subtle crisp shadow on dark chalkboard only for warm legibility
  if (darkBg) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
    ctx.shadowBlur = 1.5;
    ctx.shadowOffsetY = 0.8;
  }
  ctx.fillText(note.text, 0, 0);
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
