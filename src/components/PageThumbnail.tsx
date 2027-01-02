import React, { useEffect, useRef, useState } from 'react';
import { getCachedBounds } from '../engine/boundsCache';
import { normalizeMathExpression } from '../engine/digitalInk';
import { isSafeBgDataUrl } from '../engine/limits';
import { drawRibbonOnCanvas } from '../engine/ribbon';
import {
  drawSmartNoteOnCanvas,
  estimateSmartNoteBounds,
  resolveNoteFontCss,
} from '../engine/smartNotes';
import type {
  BeautifyStrength,
  CanvasBackground,
  NotebookPage,
  NoteFontStyle,
} from '../engine/types';

interface PageThumbnailProps {
  page: NotebookPage;
  background: CanvasBackground;
  noteStyle: NoteFontStyle;
  strength: BeautifyStrength;
  showOriginalInk: boolean;
}

const THUMB_W = 136;
const THUMB_H = 92;
const MAX_CACHED_BG_IMAGES = 32;
const decodedBgCache = new Map<string, HTMLImageElement>();

function compactBgCacheKey(src: string): string {
  const len = src.length;
  let hash = 2166136261;
  const step = Math.max(1, Math.floor(len / 256));
  for (let i = 0; i < len; i += step) {
    hash ^= src.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${len}:${(hash >>> 0).toString(36)}:${src.slice(-24)}`;
}

function getCachedBgImage(src: string): HTMLImageElement | null {
  const key = compactBgCacheKey(src);
  const existing = decodedBgCache.get(key);
  if (!existing) return null;
  // Refresh insertion order for LRU eviction
  decodedBgCache.delete(key);
  decodedBgCache.set(key, existing);
  return existing;
}

function setCachedBgImage(src: string, img: HTMLImageElement): void {
  const key = compactBgCacheKey(src);
  if (decodedBgCache.has(key)) {
    decodedBgCache.delete(key);
  } else if (decodedBgCache.size >= MAX_CACHED_BG_IMAGES) {
    const oldest = decodedBgCache.keys().next().value;
    if (oldest !== undefined) decodedBgCache.delete(oldest);
  }
  decodedBgCache.set(key, img);
}

function measureNoteWorldBounds(
  ctx: CanvasRenderingContext2D,
  note: NotebookPage['smartNotes'][number],
  noteStyle: NoteFontStyle,
) {
  const est = estimateSmartNoteBounds(note, noteStyle);
  const displayText = note.isMath ? normalizeMathExpression(note.text) : note.text;
  ctx.font = resolveNoteFontCss(noteStyle, note.fontSize, note.isMath);
  const measuredW = Math.max(ctx.measureText(displayText).width, note.fontSize * 0.7);
  const estH = Math.max(note.fontSize * 1.25, est.maxY - est.minY);
  const halfH = estH * 0.58;
  const x0 = -8;
  const x1 = measuredW + 10;
  const cos = Math.cos(note.angleRad);
  const sin = Math.sin(note.angleRad);
  const corners = [
    [x0, -halfH],
    [x1, -halfH],
    [x1, halfH],
    [x0, halfH],
  ];
  let minX = est.minX;
  let minY = est.minY;
  let maxX = est.maxX;
  let maxY = est.maxY;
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

function drawThumbBackground(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  background: CanvasBackground,
) {
  const isDark = background === 'dark';
  ctx.fillStyle = isDark ? '#0e0f12' : background === 'paper' ? '#faf7f0' : '#f7f5ef';
  ctx.fillRect(0, 0, w, h);

  if (background === 'dotted') {
    ctx.fillStyle = 'rgba(100, 116, 139, 0.28)';
    const step = 10;
    for (let y = step * 0.5; y < h; y += step) {
      for (let x = step * 0.5; x < w; x += step) {
        ctx.fillRect(x, y, 1, 1);
      }
    }
  } else if (background === 'lined') {
    ctx.strokeStyle = 'rgba(59, 130, 246, 0.16)';
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    for (let y = 10; y < h; y += 9) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
  } else if (background === 'graph') {
    ctx.strokeStyle = 'rgba(100, 116, 139, 0.16)';
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    for (let x = 9; x < w; x += 9) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = 9; y < h; y += 9) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
  }
}

export const PageThumbnail: React.FC<PageThumbnailProps> = React.memo(
  ({ page, background, noteStyle, strength, showOriginalInk }) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const [isVisible, setIsVisible] = useState<boolean>(
      () => typeof IntersectionObserver === 'undefined',
    );

    useEffect(() => {
      if (isVisible) return;
      const el = containerRef.current;
      if (!el || typeof IntersectionObserver === 'undefined') {
        setIsVisible(true);
        return;
      }
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setIsVisible(true);
            observer.disconnect();
          }
        },
        { rootMargin: '120px' },
      );
      observer.observe(el);
      return () => observer.disconnect();
    }, [isVisible]);

    useEffect(() => {
      if (!isVisible) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      let cancelled = false;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(THUMB_W * dpr);
      canvas.height = Math.round(THUMB_H * dpr);

      const render = (bgImg?: HTMLImageElement | null) => {
        if (cancelled) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawThumbBackground(ctx, THUMB_W, THUMB_H, background);

        const isDark = background === 'dark';
        const hasBgImg = Boolean(bgImg && bgImg.naturalWidth > 0 && bgImg.naturalHeight > 0);
        const bgFitScale = hasBgImg
          ? Math.min(920 / bgImg!.naturalWidth, 680 / bgImg!.naturalHeight, 1.5)
          : 1;
        const bgW = hasBgImg ? bgImg!.naturalWidth * bgFitScale : 0;
        const bgH = hasBgImg ? bgImg!.naturalHeight * bgFitScale : 0;
        const bgRect = hasBgImg
          ? { minX: -bgW * 0.5, minY: -bgH * 0.5, maxX: bgW * 0.5, maxY: bgH * 0.5 }
          : null;

        const hiddenStrokeIds = new Set<number>();
        const hiddenClusterIds = new Set<number>();
        const visibleNotes = page.smartNotes.filter((n) => {
          if (n.sourceStrokeIds.length === 0) return true;
          if (strength === 'strong') {
            hiddenClusterIds.add(n.clusterId);
            for (const sid of n.sourceStrokeIds) hiddenStrokeIds.add(sid);
            return true;
          }
          return false;
        });

        const visibleStrokes = page.strokes.filter(
          (s) =>
            !s.deleted &&
            s.displayPoints.length > 0 &&
            (showOriginalInk ||
              (!hiddenStrokeIds.has(s.id) &&
                !(
                  s.autoSpawned &&
                  s.clusterId !== undefined &&
                  hiddenClusterIds.has(s.clusterId)
                ))),
        );

        if (!bgRect && visibleStrokes.length === 0 && visibleNotes.length === 0) {
          return;
        }

        let minX = bgRect ? bgRect.minX : Infinity;
        let minY = bgRect ? bgRect.minY : Infinity;
        let maxX = bgRect ? bgRect.maxX : -Infinity;
        let maxY = bgRect ? bgRect.maxY : -Infinity;
        for (const s of visibleStrokes) {
          const [bx0, by0, bx1, by1] = getCachedBounds(s.displayPoints);
          minX = Math.min(minX, bx0);
          minY = Math.min(minY, by0);
          maxX = Math.max(maxX, bx1);
          maxY = Math.max(maxY, by1);
        }
        for (const n of visibleNotes) {
          const b = measureNoteWorldBounds(ctx, n, noteStyle);
          minX = Math.min(minX, b.minX);
          minY = Math.min(minY, b.minY);
          maxX = Math.max(maxX, b.maxX);
          maxY = Math.max(maxY, b.maxY);
        }

        if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return;

        const pad = 10;
        const contentW = Math.max(120, maxX - minX);
        const contentH = Math.max(80, maxY - minY);
        const zoom = Math.min((THUMB_W - pad * 2) / contentW, (THUMB_H - pad * 2) / contentH, 0.35);
        const cx = (minX + maxX) * 0.5;
        const cy = (minY + maxY) * 0.5;
        const centerX = THUMB_W * 0.5;
        const centerY = THUMB_H * 0.5;
        const panX = -cx * zoom;
        const panY = -cy * zoom;

        if (bgRect && bgImg) {
          const drawX = centerX + panX + bgRect.minX * zoom;
          const drawY = centerY + panY + bgRect.minY * zoom;
          const drawW = bgW * zoom;
          const drawH = bgH * zoom;
          ctx.drawImage(bgImg, drawX, drawY, drawW, drawH);
        }

        // Pass 1: highlighters
        for (const s of visibleStrokes) {
          if (s.tool !== 'highlighter') continue;
          const alpha = hiddenStrokeIds.has(s.id) ? 0.22 : (s.opacity ?? 0.34);
          const hlWidth = s.baseWidth >= 8 ? s.baseWidth : s.baseWidth * 4.5;
          drawRibbonOnCanvas(
            ctx,
            s.displayPoints,
            hlWidth,
            s.color,
            zoom,
            panX,
            panY,
            centerX,
            centerY,
            alpha,
            THUMB_W,
            THUMB_H,
            {
              isHighlighter: true,
              lineStyle: s.lineStyle,
              compositeOp: isDark ? 'screen' : 'multiply',
            },
          );
        }

        // Pass 2: normal pen/shape strokes
        for (const s of visibleStrokes) {
          if (s.tool === 'highlighter') continue;
          const isGhost = hiddenStrokeIds.has(s.id);
          drawRibbonOnCanvas(
            ctx,
            s.displayPoints,
            Math.max(s.baseWidth, 2.6),
            s.color,
            zoom,
            panX,
            panY,
            centerX,
            centerY,
            isGhost ? 0.2 : 1,
            THUMB_W,
            THUMB_H,
            s.lineStyle && s.lineStyle !== 'solid' ? { lineStyle: s.lineStyle } : undefined,
          );
        }

        // Pass 3: smart notes rendered at true world scale then scaled down by the canvas transform
        // so resolveNoteFontCss's 12px minimum floor never inflates thumbnail typography.
        if (visibleNotes.length > 0) {
          ctx.save();
          ctx.translate(centerX + panX, centerY + panY);
          ctx.scale(zoom, zoom);
          for (const n of visibleNotes) {
            drawSmartNoteOnCanvas(
              ctx,
              n,
              noteStyle,
              1,
              0,
              0,
              0,
              0,
              isDark,
              false,
              false,
              1,
            );
          }
          ctx.restore();
        }
      };

      let pendingBgImg: HTMLImageElement | null = null;
      if (page.backgroundImage && isSafeBgDataUrl(page.backgroundImage)) {
        const src = page.backgroundImage;
        const cached = getCachedBgImage(src);
        if (cached) {
          render(cached);
        } else {
          const img = new Image();
          pendingBgImg = img;
          img.onload = () => {
            setCachedBgImage(src, img);
            render(img);
          };
          img.onerror = () => render(null);
          img.src = src;
        }
      } else {
        render(null);
      }

      return () => {
        cancelled = true;
        if (pendingBgImg) {
          pendingBgImg.onload = null;
          pendingBgImg.onerror = null;
        }
      };
    }, [background, isVisible, noteStyle, page.backgroundImage, page.smartNotes, page.strokes, showOriginalInk, strength]);

    const hasContent =
      Boolean(page.backgroundImage) ||
      page.smartNotes.length > 0 ||
      page.strokes.some((s) => !s.deleted && s.displayPoints.length > 0);

    return (
      <div
        ref={containerRef}
        className="relative w-full aspect-[136/92] rounded-lg overflow-hidden border border-white/10 bg-neutral-950/80"
      >
        <canvas
          ref={canvasRef}
          className="w-full h-full block"
          aria-hidden="true"
        />
        {!hasContent && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[10px] font-medium text-neutral-500/80">
            Pagina vuota
          </div>
        )}
      </div>
    );
  },
);

PageThumbnail.displayName = 'PageThumbnail';
