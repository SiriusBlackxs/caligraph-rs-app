import { jsPDF } from 'jspdf';
import { boundingBox } from './calligraphy';
import { sanitizeExportFilename } from './filename';
import { isSafeBgDataUrl } from './limits';
import { drawRibbonOnCanvas } from './ribbon';
import { drawSmartNoteOnCanvas, estimateSmartNoteBounds, resolveNoteFontCss } from './smartNotes';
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
    const b = estimateSmartNoteBounds(n, noteStyle);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }

  if (bgImg && bgImg.naturalWidth > 0 && bgImg.naturalHeight > 0) {
    const fitScale = Math.min(920 / bgImg.naturalWidth, 680 / bgImg.naturalHeight, 1.5);
    const halfW = bgImg.naturalWidth * fitScale * 0.5;
    const halfH = bgImg.naturalHeight * fitScale * 0.5;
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
  const maxDimPx = 3200;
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
    const fitScale = Math.min(920 / bgImg.naturalWidth, 680 / bgImg.naturalHeight, 1.5);
    const drawW = bgImg.naturalWidth * fitScale;
    const drawH = bgImg.naturalHeight * fitScale;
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
  await ensureFontsReady(shared.noteStyle);

  let doc: jsPDF | null = null;
  for (let i = 0; i < pages.length; i++) {
    const bgImg = await loadHtmlImage(pages[i].backgroundImage);
    const { canvas, effectiveScale } = renderPageToCanvas(
      {
        strokes: pages[i].strokes,
        smartNotes: pages[i].smartNotes,
        backgroundImage: pages[i].backgroundImage,
        ...shared,
        scale: 2,
      },
      bgImg,
    );
    const useJpeg = Boolean(bgImg);
    const imgData = useJpeg
      ? canvas.toDataURL('image/jpeg', 0.88)
      : canvas.toDataURL('image/png');
    const cw = canvas.width;
    const ch = canvas.height;
    canvas.width = 0;
    canvas.height = 0;

    const invScale = effectiveScale > 0 ? 1 / effectiveScale : 0.5;
    const isLandscape = cw >= ch;
    const orientation = isLandscape ? 'landscape' : 'portrait';
    const format: [number, number] = [cw * invScale, ch * invScale];

    if (!doc) {
      doc = new jsPDF({ orientation, unit: 'px', format, hotfixes: ['px_scaling'] });
    } else {
      doc.addPage(format, orientation);
    }

    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    doc.addImage(imgData, useJpeg ? 'JPEG' : 'PNG', 0, 0, pageW, pageH, undefined, 'FAST');
  }

  if (doc) {
    doc.save(`${sanitizeExportFilename(title)}.pdf`);
  }
}
