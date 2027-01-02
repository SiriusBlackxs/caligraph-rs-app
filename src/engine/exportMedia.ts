import { jsPDF } from 'jspdf';
import { isUniformPressureStroke } from './boundsCache';
import { boundingBox } from './geometry';
import { sanitizeExportFilename } from './filename';
import { isSafeBgDataUrl } from './limits';
import { buildRibbonContour, drawRibbonOnCanvas } from './ribbon';
import {
  drawSmartNoteOnCanvas,
  getRotatedSmartNoteWorldBounds,
  resolveNoteFontCss,
} from './smartNotes';
import type {
  BeautifyStrength,
  CanvasBackground,
  CanvasStroke,
  NoteFontStyle,
  SmartNote,
} from './types';

interface RenderPageOptions {
  strokes: readonly CanvasStroke[];
  smartNotes: readonly SmartNote[];
  background: CanvasBackground;
  backgroundImage?: string;
  noteStyle: NoteFontStyle;
  strength: BeautifyStrength;
  showOriginalInk: boolean;
  scale?: number;
}

function loadHtmlImage(src?: string): Promise<HTMLImageElement | null> {
  if (!isSafeBgDataUrl(src) || typeof Image === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      img.onload = null;
      img.onerror = null;
      resolve(result);
    };
    const timeout = window.setTimeout(() => finish(null), 10_000);
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

function getBackgroundHex(bg: CanvasBackground): string {
  if (bg === 'dark') return '#0c0e13';
  if (bg === 'paper' || bg === 'lined') return '#faf9f5';
  return '#fcfbf7';
}

export function computeBgImageFitRect(
  naturalWidth: number,
  naturalHeight: number,
): { drawW: number; drawH: number; fitScale: number } {
  const safeW = Math.max(1, naturalWidth);
  const safeH = Math.max(1, naturalHeight);
  const fitScale = Math.min(920 / safeW, 680 / safeH, 1.5);
  return { drawW: safeW * fitScale, drawH: safeH * fitScale, fitScale };
}

function computePageBounds(
  strokes: readonly CanvasStroke[],
  smartNotes: readonly SmartNote[],
  noteStyle: NoteFontStyle,
  strength: BeautifyStrength,
  showOriginalInk: boolean,
  bgImg?: HTMLImageElement | null,
): { minX: number; minY: number; maxX: number; maxY: number } {
  const activeForte = !showOriginalInk && strength === 'strong';
  const hiddenStrokeIds = new Set<number>();
  const hiddenClusterIds = new Set<number>();
  if (activeForte) {
    for (const n of smartNotes) {
      if (n.sourceStrokeIds.length > 0) {
        hiddenClusterIds.add(n.clusterId);
        for (const id of n.sourceStrokeIds) hiddenStrokeIds.add(id);
      }
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const s of strokes) {
    if (s.deleted || s.displayPoints.length === 0) continue;
    if (
      activeForte &&
      s.tool !== 'highlighter' &&
      (hiddenStrokeIds.has(s.id) ||
        (s.autoSpawned && s.clusterId !== undefined && hiddenClusterIds.has(s.clusterId)))
    ) {
      continue;
    }
    const [bx0, by0, bx1, by1] = boundingBox(s.displayPoints);
    minX = Math.min(minX, bx0);
    minY = Math.min(minY, by0);
    maxX = Math.max(maxX, bx1);
    maxY = Math.max(maxY, by1);
  }

  for (const n of smartNotes) {
    const isStandalone = n.sourceStrokeIds.length === 0;
    if (!isStandalone && (showOriginalInk || strength !== 'strong')) continue;
    const b = getRotatedSmartNoteWorldBounds(n, noteStyle);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }

  if (bgImg && bgImg.naturalWidth > 0 && bgImg.naturalHeight > 0) {
    const { drawW, drawH } = computeBgImageFitRect(bgImg.naturalWidth, bgImg.naturalHeight);
    const halfW = drawW * 0.5;
    const halfH = drawH * 0.5;
    minX = Math.min(minX, -halfW);
    minY = Math.min(minY, -halfH);
    maxX = Math.max(maxX, halfW);
    maxY = Math.max(maxY, halfH);
  }

  if (!Number.isFinite(minX)) {
    return { minX: -420, minY: -297, maxX: 420, maxY: 297 };
  }

  const pad = 64;
  minX -= pad;
  minY -= pad;
  maxX += pad;
  maxY += pad;

  const w = maxX - minX;
  const h = maxY - minY;
  const minW = 840;
  const minH = 560;
  if (w < minW) {
    const extra = (minW - w) * 0.5;
    minX -= extra;
    maxX += extra;
  }
  if (h < minH) {
    const extra = (minH - h) * 0.5;
    minY -= extra;
    maxY += extra;
  }

  return { minX, minY, maxX, maxY };
}

function renderPageToCanvas(
  options: RenderPageOptions,
  bgImg: HTMLImageElement | null = null,
): { canvas: HTMLCanvasElement; effectiveScale: number } {
  const {
    strokes,
    smartNotes,
    background,
    noteStyle,
    strength,
    showOriginalInk,
    scale = 2,
  } = options;

  const bounds = computePageBounds(strokes, smartNotes, noteStyle, strength, showOriginalInk, bgImg);
  const worldW = bounds.maxX - bounds.minX;
  const worldH = bounds.maxY - bounds.minY;

  // Guard maximum canvas bitmap size so huge drawings stay fast & crisp
  const maxDimPx = 4096;
  const safeScale = Math.min(scale, maxDimPx / Math.max(worldW, worldH, 1));
  const pixelW = Math.max(1, Math.round(worldW * safeScale));
  const pixelH = Math.max(1, Math.round(worldH * safeScale));

  const canvas = document.createElement('canvas');
  canvas.width = pixelW;
  canvas.height = pixelH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { canvas, effectiveScale: safeScale };

  ctx.save();
  ctx.scale(safeScale, safeScale);

  ctx.fillStyle = getBackgroundHex(background);
  ctx.fillRect(0, 0, worldW, worldH);

  // Paper patterns
  if (background === 'dotted') {
    const step = 28;
    ctx.fillStyle = 'rgba(100, 116, 139, 0.28)';
    for (let gx = 14; gx < worldW; gx += step) {
      for (let gy = 14; gy < worldH; gy += step) {
        ctx.beginPath();
        ctx.arc(gx, gy, 1.15, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (background === 'lined') {
    const step = 34;
    ctx.strokeStyle = 'rgba(59, 130, 246, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let gy = 28; gy < worldH; gy += step) {
      ctx.moveTo(0, gy);
      ctx.lineTo(worldW, gy);
    }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(239, 68, 68, 0.22)';
    ctx.beginPath();
    ctx.moveTo(54, 0);
    ctx.lineTo(54, worldH);
    ctx.stroke();
  } else if (background === 'graph') {
    const step = 28;
    ctx.strokeStyle = 'rgba(100, 116, 139, 0.17)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let gx = 0; gx < worldW; gx += step) {
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, worldH);
    }
    for (let gy = 0; gy < worldH; gy += step) {
      ctx.moveTo(0, gy);
      ctx.lineTo(worldW, gy);
    }
    ctx.stroke();
  }

  const centerX = -bounds.minX;
  const centerY = -bounds.minY;

  if (bgImg && bgImg.naturalWidth > 0 && bgImg.naturalHeight > 0) {
    const { drawW, drawH } = computeBgImageFitRect(bgImg.naturalWidth, bgImg.naturalHeight);
    ctx.save();
    ctx.globalAlpha = background === 'dark' ? 0.9 : 0.96;
    ctx.drawImage(bgImg, centerX - drawW * 0.5, centerY - drawH * 0.5, drawW, drawH);
    ctx.restore();
  }

  for (const s of strokes) {
    if (s.deleted || s.tool !== 'highlighter') continue;
    drawRibbonOnCanvas(
      ctx,
      s.displayPoints,
      s.baseWidth >= 8 ? s.baseWidth : s.baseWidth * 4.5,
      s.color,
      1,
      0,
      0,
      centerX,
      centerY,
      s.opacity ?? 0.4,
      undefined,
      undefined,
      {
        isHighlighter: true,
        compositeOp: background === 'dark' ? 'screen' : 'multiply',
        lineStyle: s.lineStyle,
      },
    );
  }

  const activeForte = !showOriginalInk && strength === 'strong';
  const hiddenStrokeIds = new Set<number>();
  const hiddenClusterIds = new Set<number>();
  if (activeForte) {
    for (const n of smartNotes) {
      if (n.sourceStrokeIds.length > 0) {
        hiddenClusterIds.add(n.clusterId);
        for (const id of n.sourceStrokeIds) hiddenStrokeIds.add(id);
      }
    }
  }

  for (const s of strokes) {
    if (s.deleted || s.tool === 'highlighter') continue;
    if (
      activeForte &&
      (hiddenStrokeIds.has(s.id) ||
        (s.autoSpawned && s.clusterId !== undefined && hiddenClusterIds.has(s.clusterId)))
    ) {
      continue;
    }
    drawRibbonOnCanvas(
      ctx,
      s.displayPoints,
      s.baseWidth,
      s.color,
      1,
      0,
      0,
      centerX,
      centerY,
      1,
      undefined,
      undefined,
      s.lineStyle && s.lineStyle !== 'solid' ? { lineStyle: s.lineStyle } : undefined,
    );
  }

  for (const note of smartNotes) {
    const isStandalone = note.sourceStrokeIds.length === 0;
    if (!isStandalone && (showOriginalInk || strength !== 'strong')) continue;
    drawSmartNoteOnCanvas(
      ctx,
      note,
      noteStyle,
      1,
      0,
      0,
      centerX,
      centerY,
      background === 'dark',
      false,
    );
  }

  ctx.restore();
  return { canvas, effectiveScale: safeScale };
}

async function ensureFontsReady(noteStyle: NoteFontStyle): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) return;
  try {
    await document.fonts.load(resolveNoteFontCss(noteStyle, 36));
    await document.fonts.ready;
  } catch {
    // Proceed cleanly if font loading throws
  }
}

export async function exportPageAsPng(
  options: RenderPageOptions,
  title: string,
): Promise<void> {
  await ensureFontsReady(options.noteStyle);
  const bgImg = await loadHtmlImage(options.backgroundImage);
  const { canvas } = renderPageToCanvas({ ...options, scale: 2 }, bgImg);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/png'),
  );
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${sanitizeExportFilename(title)}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function parseColorToRgb(color: string, fallback: [number, number, number] = [17, 24, 39]): [number, number, number] {
  const s = color.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
    } else if (hex.length >= 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
    }
  }
  const rgbMatch = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rgbMatch) {
    const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
    return [clamp(Number(rgbMatch[1])), clamp(Number(rgbMatch[2])), clamp(Number(rgbMatch[3]))];
  }
  return fallback;
}

function setDocOpacity(doc: jsPDF, opacity: number): void {
  const safe = Math.max(0.02, Math.min(1, opacity));
  try {
    const GStateCtor = (doc as unknown as { GState?: new (opts: { opacity: number }) => unknown }).GState;
    if (typeof GStateCtor === 'function') {
      doc.setGState(new GStateCtor({ opacity: safe }) as Parameters<jsPDF['setGState']>[0]);
    }
  } catch {
    // Graceful fallback if PDF renderer lacks GState
  }
}

function toRelativeSegments(pts: ReadonlyArray<{ x: number; y: number }>): Array<[number, number]> {
  const segs: Array<[number, number]> = [];
  for (let i = 1; i < pts.length; i++) {
    segs.push([pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y]);
  }
  return segs;
}

function resolveNotePdfFont(
  noteStyle: NoteFontStyle,
  isMath: boolean,
): { family: 'helvetica' | 'times'; style: 'normal' | 'italic' | 'bold' | 'bolditalic'; scale: number } {
  if (isMath) return { family: 'times', style: 'italic', scale: 1.02 };
  if (noteStyle === 'cormorant') return { family: 'times', style: 'bolditalic', scale: 1.06 };
  if (noteStyle === 'kalam') return { family: 'helvetica', style: 'normal', scale: 0.96 };
  return { family: 'helvetica', style: 'italic', scale: 1.0 };
}

function detectImageFormat(dataUrl: string): 'PNG' | 'JPEG' | 'WEBP' {
  const lower = dataUrl.slice(0, 40).toLowerCase();
  if (lower.includes('image/png')) return 'PNG';
  if (lower.includes('image/webp')) return 'WEBP';
  return 'JPEG';
}

function renderVectorPageToPdf(
  doc: jsPDF,
  options: RenderPageOptions,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  bgImg: HTMLImageElement | null,
): void {
  const { strokes, smartNotes, background, backgroundImage, noteStyle, strength, showOriginalInk } = options;
  const worldW = bounds.maxX - bounds.minX;
  const worldH = bounds.maxY - bounds.minY;
  const centerX = -bounds.minX;
  const centerY = -bounds.minY;

  // 1. Vector background fill
  const [bgR, bgG, bgB] = parseColorToRgb(getBackgroundHex(background), [252, 251, 247]);
  setDocOpacity(doc, 1);
  doc.setFillColor(bgR, bgG, bgB);
  doc.rect(0, 0, worldW, worldH, 'F');

  // 2. Vector paper patterns
  if (background === 'dotted') {
    doc.setFillColor(100, 116, 139);
    setDocOpacity(doc, 0.28);
    const step = 28;
    for (let gx = 14; gx < worldW; gx += step) {
      for (let gy = 14; gy < worldH; gy += step) {
        doc.circle(gx, gy, 1.15, 'F');
      }
    }
    setDocOpacity(doc, 1);
  } else if (background === 'lined') {
    const step = 34;
    doc.setDrawColor(59, 130, 246);
    doc.setLineWidth(0.9);
    setDocOpacity(doc, 0.16);
    for (let gy = 28; gy < worldH; gy += step) {
      doc.line(0, gy, worldW, gy);
    }
    doc.setDrawColor(239, 68, 68);
    setDocOpacity(doc, 0.22);
    doc.line(54, 0, 54, worldH);
    setDocOpacity(doc, 1);
  } else if (background === 'graph') {
    const step = 28;
    doc.setDrawColor(100, 116, 139);
    doc.setLineWidth(0.8);
    setDocOpacity(doc, 0.17);
    for (let gx = 0; gx < worldW; gx += step) {
      doc.line(gx, 0, gx, worldH);
    }
    for (let gy = 0; gy < worldH; gy += step) {
      doc.line(0, gy, worldW, gy);
    }
    setDocOpacity(doc, 1);
  }

  // 3. Optional imported background image/PDF raster page
  if (bgImg && bgImg.naturalWidth > 0 && bgImg.naturalHeight > 0 && isSafeBgDataUrl(backgroundImage)) {
    const { drawW, drawH } = computeBgImageFitRect(bgImg.naturalWidth, bgImg.naturalHeight);
    setDocOpacity(doc, background === 'dark' ? 0.9 : 0.96);
    try {
      doc.addImage(
        backgroundImage,
        detectImageFormat(backgroundImage),
        centerX - drawW * 0.5,
        centerY - drawH * 0.5,
        drawW,
        drawH,
        undefined,
        'FAST',
      );
    } catch {
      // Ignore invalid embedded background images cleanly
    }
    setDocOpacity(doc, 1);
  }

  // 4. Vector highlighters (flat butt cap, round join, alpha transparency)
  for (const s of strokes) {
    if (s.deleted || s.tool !== 'highlighter' || s.displayPoints.length === 0) continue;
    const [r, g, b] = parseColorToRgb(s.color, [253, 224, 71]);
    const width = s.baseWidth >= 8 ? s.baseWidth : s.baseWidth * 4.5;
    setDocOpacity(doc, s.opacity ?? 0.4);
    doc.setDrawColor(r, g, b);
    doc.setFillColor(r, g, b);
    doc.setLineCap('butt');
    doc.setLineJoin('round');
    doc.setLineWidth(Math.max(4, width));
    if (s.lineStyle === 'dashed') {
      doc.setLineDashPattern([width * 1.4, width * 0.9], 0);
    } else if (s.lineStyle === 'dotted') {
      doc.setLineDashPattern([Math.max(1.5, width * 0.3), width * 0.8], 0);
    } else {
      doc.setLineDashPattern([], 0);
    }
    const pts = s.displayPoints.map((p) => ({ x: p.x + centerX, y: p.y + centerY }));
    if (pts.length === 1) {
      doc.rect(pts[0].x - width * 0.25, pts[0].y - width * 0.5, width * 0.5, width, 'F');
    } else {
      const segs = toRelativeSegments(pts);
      if (segs.length > 0) doc.lines(segs, pts[0].x, pts[0].y, [1, 1], 'S', false);
    }
  }
  doc.setLineDashPattern([], 0);
  setDocOpacity(doc, 1);

  const activeForte = !showOriginalInk && strength === 'strong';
  const hiddenStrokeIds = new Set<number>();
  const hiddenClusterIds = new Set<number>();
  if (activeForte) {
    for (const n of smartNotes) {
      if (n.sourceStrokeIds.length > 0) {
        hiddenClusterIds.add(n.clusterId);
        for (const id of n.sourceStrokeIds) hiddenStrokeIds.add(id);
      }
    }
  }

  // 5. Vector pen & calligraphy strokes
  for (const s of strokes) {
    if (s.deleted || s.tool === 'highlighter' || s.displayPoints.length === 0) continue;
    if (
      activeForte &&
      (hiddenStrokeIds.has(s.id) ||
        (s.autoSpawned && s.clusterId !== undefined && hiddenClusterIds.has(s.clusterId)))
    ) {
      continue;
    }
    const [r, g, b] = parseColorToRgb(s.color, [17, 24, 39]);
    doc.setDrawColor(r, g, b);
    doc.setFillColor(r, g, b);

    const pts = s.displayPoints;
    if (pts.length === 1) {
      const rad = Math.max(0.75, s.baseWidth * (pts[0].pressure || 0.5) * 0.5);
      doc.circle(pts[0].x + centerX, pts[0].y + centerY, rad, 'F');
      continue;
    }

    const lineStyle = s.lineStyle ?? 'solid';
    const isUniform = lineStyle !== 'solid' || isUniformPressureStroke(pts, 0.045);

    if (isUniform) {
      let sumP = 0;
      for (let i = 0; i < pts.length; i++) sumP += Number.isFinite(pts[i].pressure) ? pts[i].pressure : 0.5;
      const avgP = sumP / pts.length;
      const strokeW = Math.max(0.9, s.baseWidth * avgP);
      doc.setLineCap('round');
      doc.setLineJoin('round');
      doc.setLineWidth(strokeW);
      if (lineStyle === 'dashed') {
        doc.setLineDashPattern([strokeW * 2.6, strokeW * 1.9], 0);
      } else if (lineStyle === 'dotted') {
        doc.setLineDashPattern([Math.max(0.8, strokeW * 0.25), strokeW * 1.9], 0);
      } else {
        doc.setLineDashPattern([], 0);
      }
      const shifted = pts.map((p) => ({ x: p.x + centerX, y: p.y + centerY }));
      const segs = toRelativeSegments(shifted);
      if (segs.length > 0) doc.lines(segs, shifted[0].x, shifted[0].y, [1, 1], 'S', false);
      doc.setLineDashPattern([], 0);
      continue;
    }

    // Variable-width calligraphy ribbon as a filled closed vector polygon
    const contour = buildRibbonContour(pts, s.baseWidth, 1);
    if (contour.left.length >= 2) {
      const outline: Array<{ x: number; y: number }> = [];
      for (let i = 0; i < contour.left.length; i++) {
        outline.push({ x: contour.left[i].x + centerX, y: contour.left[i].y + centerY });
      }
      for (let i = contour.right.length - 1; i >= 0; i--) {
        outline.push({ x: contour.right[i].x + centerX, y: contour.right[i].y + centerY });
      }
      const segs = toRelativeSegments(outline);
      if (segs.length >= 2) {
        doc.lines(segs, outline[0].x, outline[0].y, [1, 1], 'F', true);
      }
      const firstR = Math.max(0.45, s.baseWidth * (pts[0].pressure || 0.5) * 0.36);
      const last = pts[pts.length - 1];
      const lastR = Math.max(0.45, s.baseWidth * (last.pressure || 0.5) * 0.36);
      doc.circle(pts[0].x + centerX, pts[0].y + centerY, firstR, 'F');
      doc.circle(last.x + centerX, last.y + centerY, lastR, 'F');
    }
  }

  // 6. Selectable vector SmartNote text nodes (rasterized transparently when eraseMarks or non-WinAnsi Unicode glyphs exist)
  const WIN_ANSI_SAFE_RE = /^[\t\n\r\u0020-\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/;
  for (const note of smartNotes) {
    const isStandalone = note.sourceStrokeIds.length === 0;
    if (!isStandalone && (showOriginalInk || strength !== 'strong')) continue;
    const hasEraseMarks = Boolean(note.eraseMarks && note.eraseMarks.length > 0);
    const needsUnicodeRaster = !WIN_ANSI_SAFE_RE.test(note.text);

    if ((hasEraseMarks || needsUnicodeRaster) && typeof document !== 'undefined') {
      const wb = getRotatedSmartNoteWorldBounds(note, noteStyle);
      const pad = Math.max(16, note.fontSize * 0.45);
      const boxLeft = wb.minX - pad;
      const boxTop = wb.minY - pad;
      const boxW = Math.max(24, wb.maxX - wb.minX + pad * 2);
      const boxH = Math.max(24, wb.maxY - wb.minY + pad * 2);
      const rasterScale = Math.min(3, 2048 / Math.max(boxW, boxH, 1));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.ceil(boxW * rasterScale));
      c.height = Math.max(1, Math.ceil(boxH * rasterScale));
      const cCtx = c.getContext('2d');
      if (cCtx) {
        cCtx.scale(rasterScale, rasterScale);
        drawSmartNoteOnCanvas(
          cCtx,
          note,
          noteStyle,
          1,
          0,
          0,
          -boxLeft,
          -boxTop,
          background === 'dark',
          false,
        );
        try {
          const dataUrl = c.toDataURL('image/png');
          setDocOpacity(doc, 1);
          doc.addImage(dataUrl, 'PNG', boxLeft + centerX, boxTop + centerY, boxW, boxH, undefined, 'FAST');
          c.width = 0;
          c.height = 0;
          continue;
        } catch {
          c.width = 0;
          c.height = 0;
        }
      }
    }

    const defaultColor = background === 'dark' ? '#f8fafc' : '#111827';
    const [r, g, b] = parseColorToRgb(note.color || defaultColor, background === 'dark' ? [248, 250, 252] : [17, 24, 39]);
    const pdfFont = resolveNotePdfFont(noteStyle, Boolean(note.isMath));
    const fontSize = Math.max(8, note.fontSize * pdfFont.scale);
    doc.setTextColor(r, g, b);
    doc.setFont(pdfFont.family, pdfFont.style);
    doc.setFontSize(fontSize);
    setDocOpacity(doc, 1);
    const angleDeg = Number.isFinite(note.angleRad) ? (-note.angleRad * 180) / Math.PI : 0;
    const textX = note.x + centerX;
    const textY = note.y + centerY + fontSize * 0.28;
    const lines = note.text.split(/\r?\n/);
    const lineHeight = fontSize * 1.18;
    const angleRad = Number.isFinite(note.angleRad) ? note.angleRad : 0;
    const sinA = Math.sin(angleRad);
    const cosA = Math.cos(angleRad);
    for (let li = 0; li < lines.length; li++) {
      const dy = li * lineHeight;
      const lx = textX - sinA * dy;
      const ly = textY + cosA * dy;
      doc.text(lines[li], lx, ly, angleDeg !== 0 ? { angle: angleDeg } : undefined);
    }
  }
}

export async function exportPagesAsPdf(
  pages: ReadonlyArray<{
    strokes: readonly CanvasStroke[];
    smartNotes: readonly SmartNote[];
    backgroundImage?: string;
  }>,
  shared: {
    background: CanvasBackground;
    noteStyle: NoteFontStyle;
    strength: BeautifyStrength;
    showOriginalInk: boolean;
  },
  title: string,
): Promise<void> {
  if (pages.length === 0) return;
  if (typeof document !== 'undefined' && document.fonts?.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // Proceed with fallback fonts if Font Loading API rejects
    }
  }

  let doc: jsPDF | null = null;
  for (let i = 0; i < pages.length; i++) {
    const bgImg = await loadHtmlImage(pages[i].backgroundImage);
    const bounds = computePageBounds(
      pages[i].strokes,
      pages[i].smartNotes,
      shared.noteStyle,
      shared.strength,
      shared.showOriginalInk,
      bgImg,
    );
    const worldW = Math.max(100, bounds.maxX - bounds.minX);
    const worldH = Math.max(100, bounds.maxY - bounds.minY);
    const isLandscape = worldW >= worldH;
    const orientation = isLandscape ? 'landscape' : 'portrait';
    const format: [number, number] = [worldW, worldH];

    if (!doc) {
      doc = new jsPDF({ orientation, unit: 'px', format, hotfixes: ['px_scaling'] });
    } else {
      doc.addPage(format, orientation);
    }

    renderVectorPageToPdf(
      doc,
      {
        strokes: pages[i].strokes,
        smartNotes: pages[i].smartNotes,
        backgroundImage: pages[i].backgroundImage,
        ...shared,
      },
      bounds,
      bgImg,
    );
  }

  if (doc) {
    doc.save(`${sanitizeExportFilename(title)}.pdf`);
  }
}
