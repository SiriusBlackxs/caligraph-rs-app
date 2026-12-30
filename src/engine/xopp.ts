import { Gunzip, gzipSync, strFromU8, strToU8 } from 'fflate';
import type {
  BeautifyStrength,
  CanvasBackground,
  CanvasStroke,
  NotebookPage,
  SmartNote,
  StrokeLineStyle,
  StrokePoint,
} from './types';

export interface XoppExportOptions {
  showOriginalInk?: boolean;
  strength?: BeautifyStrength;
}

import {
  MAX_BG_IMAGE_CHARS,
  MAX_POINTS_PER_STROKE,
  MAX_SMART_NOTES_PER_PAGE,
  MAX_SMART_NOTE_CHARS,
  MAX_STROKES_PER_PAGE,
  MAX_TOTAL_XOPP_PAGES,
  MAX_TOTAL_XOPP_POINTS,
  MAX_TOTAL_XOPP_STROKES,
  MAX_XOPP_DECOMPRESSED_BYTES,
  isSafeBgDataUrl,
  MAX_XOPP_UPLOAD_BYTES,
} from './limits';

export const MAX_XOPP_INPUT_BYTES = MAX_XOPP_UPLOAD_BYTES;
const MAX_XOPP_PAGES = MAX_TOTAL_XOPP_PAGES;
const MAX_XOPP_STROKES_PER_PAGE = MAX_STROKES_PER_PAGE;
const MAX_XOPP_POINTS_PER_STROKE = MAX_POINTS_PER_STROKE;

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|quot|apos|amp);/g, (full, ent: string) => {
    switch (ent) {
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      case 'amp':
        return '&';
      default: {
        let code = -1;
        if (ent.startsWith('#x')) {
          code = Number.parseInt(ent.slice(2), 16);
        } else if (ent.startsWith('#')) {
          code = Number.parseInt(ent.slice(1), 10);
        }
        // Only allow printable Unicode scalars (reject NUL and surrogates)
        if (
          Number.isInteger(code) &&
          code > 0 &&
          code <= 0x10ffff &&
          (code < 0xd800 || code > 0xdfff) &&
          (code >= 0x20 || code === 0x09 || code === 0x0a || code === 0x0d)
        ) {
          return String.fromCodePoint(code);
        }
        return full;
      }
    }
  });
}

function normalizeHexRgba(hex: string, defaultAlpha = 'ff'): string {
  const clean = hex.replace(/^#/, '');
  if (clean.length === 3 && /^[0-9a-f]{3}$/i.test(clean)) {
    const expanded = clean
      .split('')
      .map((c) => c + c)
      .join('')
      .toLowerCase();
    return `#${expanded}${defaultAlpha}`;
  }
  if (clean.length === 6 && /^[0-9a-f]{6}$/i.test(clean)) {
    return `#${clean.toLowerCase()}${defaultAlpha}`;
  }
  if (clean.length === 8 && /^[0-9a-f]{8}$/i.test(clean)) {
    return `#${clean.toLowerCase()}`;
  }
  return `#111827${defaultAlpha}`;
}

function mapLineStyleToXopp(lineStyle?: StrokeLineStyle): string {
  if (lineStyle === 'dashed') return 'dash';
  if (lineStyle === 'dotted') return 'dot';
  return '';
}

function mapXoppToLineStyle(raw?: string): StrokeLineStyle | undefined {
  if (!raw) return undefined;
  const low = raw.trim().toLowerCase();
  if (low === 'dash' || low === 'dashed' || low === 'dashdot') return 'dashed';
  if (low === 'dot' || low === 'dotted') return 'dotted';
  return undefined;
}

function resolveBgAttrs(bg: CanvasBackground): { bgStyle: string; bgColor: string } {
  if (bg === 'dark') return { bgStyle: 'plain', bgColor: '#111318ff' };
  if (bg === 'dotted') return { bgStyle: 'dotted', bgColor: '#fcfbf7ff' };
  if (bg === 'lined') return { bgStyle: 'lined', bgColor: '#faf9f5ff' };
  if (bg === 'graph') return { bgStyle: 'graph', bgColor: '#fcfbf7ff' };
  return { bgStyle: 'plain', bgColor: '#ffffffff' };
}

function buildXoppPageXml(
  strokes: readonly CanvasStroke[],
  bg: CanvasBackground,
  smartNotes?: readonly SmartNote[],
  backgroundImage?: string,
  options?: XoppExportOptions,
): string {
  const hideReplaced =
    !options?.showOriginalInk && (options?.strength ?? 'strong') === 'strong';
  const exportedNotes = (smartNotes ?? []).filter(
    (n) => n.text.trim().length > 0 && (n.sourceStrokeIds.length === 0 || hideReplaced),
  );
  const replacedStrokeIds = new Set<number>();
  const replacedClusterIds = new Set<number>();
  if (hideReplaced) {
    for (const n of exportedNotes) {
      if (n.sourceStrokeIds.length > 0) {
        replacedClusterIds.add(n.clusterId);
        for (const sid of n.sourceStrokeIds) {
          replacedStrokeIds.add(sid);
        }
      }
    }
  }
  // Export active strokes, skipping raw source / autoSpawned strokes already represented by a SmartNote
  const active = strokes.filter(
    (s) =>
      !s.deleted &&
      s.displayPoints.length > 0 &&
      !(
        hideReplaced &&
        (replacedStrokeIds.has(s.id) ||
          (s.autoSpawned && s.clusterId !== undefined && replacedClusterIds.has(s.clusterId)))
      ),
  );

  let minX = 0;
  let minY = 0;
  let maxX = 595.276;
  let maxY = 841.89;

  for (const s of active) {
    for (const p of s.displayPoints) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      if (p.x - 32 < minX) minX = p.x - 32;
      if (p.y - 32 < minY) minY = p.y - 32;
      if (p.x + 32 > maxX) maxX = p.x + 32;
      if (p.y + 32 > maxY) maxY = p.y + 32;
    }
  }
  for (const n of exportedNotes) {
    if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) continue;
    if (n.x - 32 < minX) minX = n.x - 32;
    if (n.y - n.fontSize - 16 < minY) minY = n.y - n.fontSize - 16;
    if (n.x + Math.max(n.maxWidth, 160) > maxX) maxX = n.x + Math.max(n.maxWidth, 160);
    if (n.y + 32 > maxY) maxY = n.y + 32;
  }

  const pageW = Math.max(maxX - minX, 595.276);
  const pageH = Math.max(maxY - minY, 841.89);
  const { bgStyle, bgColor } = resolveBgAttrs(bg);

  const lines: string[] = [
    `<page width="${pageW.toFixed(2)}" height="${pageH.toFixed(2)}">`,
    `<background type="solid" color="${bgColor}" style="${bgStyle}"/>`,
    '<layer>',
  ];

  if (backgroundImage) {
    const m = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(backgroundImage);
    if (m) {
      const b64 = m[1].replace(/\s+/g, '');
      lines.push(
        `<image left="0" top="0" right="${pageW.toFixed(2)}" bottom="${pageH.toFixed(2)}">${b64}</image>`,
      );
    }
  }

  for (const s of active) {
    const validPts = s.displayPoints.filter(
      (p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.pressure),
    );
    if (validPts.length === 0) continue;
    const isHl = s.tool === 'highlighter';
    const toolAttr = isHl ? 'highlighter' : 'pen';
    const hlOpacity = Math.max(0.18, Math.min(0.95, s.opacity ?? 0.4));
    const alphaHex = isHl
      ? Math.round(hlOpacity * 255)
          .toString(16)
          .padStart(2, '0')
      : 'ff';
    const hlWidth = s.baseWidth >= 8 ? s.baseWidth : s.baseWidth * 4.5;
    const rgba = normalizeHexRgba(s.color, alphaHex);
    const xoppStyle = !isHl ? mapLineStyleToXopp(s.lineStyle) : '';
    const styleAttr = xoppStyle ? ` style="${xoppStyle}"` : '';
    const widths = validPts
      .map((p) =>
        isHl
          ? Math.max(hlWidth, 8).toFixed(2)
          : Math.max(s.baseWidth * p.pressure, 0.5).toFixed(2),
      )
      .join(' ');
    const coords = validPts
      .map((p) => `${(p.x - minX).toFixed(2)} ${(p.y - minY).toFixed(2)}`)
      .join(' ');
    lines.push(
      `<stroke tool="${toolAttr}" ts="0" fn="" color="${rgba}"${styleAttr} width="${widths}">${coords}</stroke>`,
    );
  }

  for (const n of exportedNotes) {
    if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) continue;
    const rgba = normalizeHexRgba(n.color, 'ff');
    const size = Math.max(10, Math.min(1024, n.fontSize * 0.65));
    const tx = (n.x - minX).toFixed(2);
    const ty = (n.y - minY).toFixed(2);
    const angleAttr =
      Number.isFinite(n.angleRad) && Math.abs(n.angleRad) >= 0.005
        ? ` angle="${n.angleRad.toFixed(4)}"`
        : '';
    lines.push(
      `<text font="Sans" size="${size.toFixed(1)}" x="${tx}" y="${ty}" color="${rgba}"${angleAttr}>${escapeXml(n.text)}</text>`,
    );
  }

  lines.push('</layer>', '</page>');
  return lines.join('\n');
}

export function buildXoppXml(
  strokes: readonly CanvasStroke[],
  bg: CanvasBackground,
  smartNotes?: readonly SmartNote[],
  backgroundImage?: string,
  options?: XoppExportOptions,
): string {
  return [
    '<?xml version="1.0" standalone="no"?>',
    '<xournal creator="caligraph-rs 0.1.0" fileversion="4">',
    '<title>caligraph-rs note</title>',
    buildXoppPageXml(strokes, bg, smartNotes, backgroundImage, options),
    '</xournal>',
  ].join('\n') + '\n';
}

export function buildNotebookXoppXml(
  pages: ReadonlyArray<Pick<NotebookPage, 'strokes' | 'smartNotes' | 'backgroundImage'>>,
  bg: CanvasBackground,
  title = 'caligraph-rs note',
  options?: XoppExportOptions,
): string {
  const safePages = pages.length > 0 ? pages : [{ strokes: [], smartNotes: [] }];
  return [
    '<?xml version="1.0" standalone="no"?>',
    '<xournal creator="caligraph-rs 0.1.0" fileversion="4">',
    `<title>${escapeXml(title || 'caligraph-rs note')}</title>`,
    ...safePages.map((pg) =>
      buildXoppPageXml(pg.strokes, bg, pg.smartNotes, pg.backgroundImage, options),
    ),
    '</xournal>',
  ].join('\n') + '\n';
}

export function encodeXoppGzip(
  strokes: readonly CanvasStroke[],
  bg: CanvasBackground,
  smartNotes?: readonly SmartNote[],
  backgroundImage?: string,
  options?: XoppExportOptions,
): Uint8Array {
  const xml = buildXoppXml(strokes, bg, smartNotes, backgroundImage, options);
  return gzipSync(strToU8(xml));
}

export function encodeNotebookXoppGzip(
  pages: ReadonlyArray<Pick<NotebookPage, 'strokes' | 'smartNotes' | 'backgroundImage'>>,
  bg: CanvasBackground,
  title = 'caligraph-rs note',
  options?: XoppExportOptions,
): Uint8Array {
  const xml = buildNotebookXoppXml(pages, bg, title, options);
  return gzipSync(strToU8(xml));
}

export function decodeXoppGzip(bytes: Uint8Array): string {
  if (bytes.length > MAX_XOPP_INPUT_BYTES) {
    throw new Error('File .xopp troppo grande.');
  }
  // Support both GZIP-compressed .xopp and raw plain XML .xoj/.xopp
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    const gunzip = new Gunzip((chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_XOPP_DECOMPRESSED_BYTES) {
        throw new Error('Contenuto .xopp decompresso troppo grande.');
      }
      chunks.push(chunk);
    });
    // Push in slices so large zip bombs abort early without allocating everything first
    const sliceSize = 64 * 1024;
    for (let offset = 0; offset < bytes.length; offset += sliceSize) {
      const end = Math.min(offset + sliceSize, bytes.length);
      gunzip.push(bytes.subarray(offset, end), end === bytes.length);
    }
    const merged = new Uint8Array(totalBytes);
    let pos = 0;
    for (const c of chunks) {
      merged.set(c, pos);
      pos += c.length;
    }
    return strFromU8(merged);
  }
  if (bytes.length > MAX_XOPP_DECOMPRESSED_BYTES) {
    throw new Error('Contenuto XML .xopp troppo grande.');
  }
  return strFromU8(bytes);
}

const XOPP_NAMED_COLORS: Record<string, string> = {
  black: '#18181b',
  blue: '#2563eb',
  red: '#dc2626',
  green: '#16a34a',
  gray: '#64748b',
  lightblue: '#38bdf8',
  lightgreen: '#4ade80',
  magenta: '#ec4899',
  orange: '#f97316',
  yellow: '#facc15',
  white: '#f4f4f5',
};

function parseXoppColor(raw: string | undefined): string {
  if (!raw) return '#18181b';
  const trimmed = raw.trim().toLowerCase();
  if (XOPP_NAMED_COLORS[trimmed]) return XOPP_NAMED_COLORS[trimmed];
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{8}$/.test(trimmed)) return trimmed.slice(0, 7);
  return '#18181b';
}

export interface ImportedXoppPage {
  strokes: CanvasStroke[];
  smartNotes: SmartNote[];
  backgroundImage?: string;
}

interface ImportedImageBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ImportedXoppDocument {
  background: CanvasBackground;
  strokes: CanvasStroke[];
  pages: ImportedXoppPage[];
  pageCount: number;
  warnings?: string[];
}

function centerPageContent(
  strokes: CanvasStroke[],
  smartNotes: SmartNote[],
  imageBounds?: ImportedImageBounds,
): void {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes) {
    for (const p of s.displayPoints) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  for (const n of smartNotes) {
    if (n.x < minX) minX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.x > maxX) maxX = n.x;
    if (n.y > maxY) maxY = n.y;
  }
  if (imageBounds) {
    if (imageBounds.left < minX) minX = imageBounds.left;
    if (imageBounds.top < minY) minY = imageBounds.top;
    if (imageBounds.right > maxX) maxX = imageBounds.right;
    if (imageBounds.bottom > maxY) maxY = imageBounds.bottom;
  }
  if (!Number.isFinite(minX)) return;
  const cx = 0.5 * (minX + maxX);
  const cy = 0.5 * (minY + maxY);
  for (const s of strokes) {
    for (const p of s.rawPoints) {
      p.x -= cx;
      p.y -= cy;
    }
    for (const p of s.displayPoints) {
      p.x -= cx;
      p.y -= cy;
    }
  }
  for (const n of smartNotes) {
    n.x -= cx;
    n.y -= cy;
  }
}

function parseAttrsMap(rawAttrs: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  let i = 0;
  const len = rawAttrs.length;
  while (i < len) {
    while (i < len && rawAttrs.charCodeAt(i) <= 32) i++;
    if (i >= len) break;
    const nameStart = i;
    while (i < len && rawAttrs.charCodeAt(i) > 32 && rawAttrs[i] !== '=' && rawAttrs[i] !== '/') {
      i++;
    }
    const name = rawAttrs.slice(nameStart, i).toLowerCase();
    while (i < len && rawAttrs.charCodeAt(i) <= 32) i++;
    if (!name || i >= len || rawAttrs[i] !== '=') {
      if (i < len && rawAttrs[i] !== '/') i++;
      continue;
    }
    i++; // skip '='
    while (i < len && rawAttrs.charCodeAt(i) <= 32) i++;
    if (i >= len) break;
    const quote = rawAttrs[i];
    if (quote === '"' || quote === "'") {
      i++;
      const valEnd = rawAttrs.indexOf(quote, i);
      if (valEnd === -1) break;
      out[name] = rawAttrs.slice(i, valEnd);
      i = valEnd + 1;
    } else {
      const valStart = i;
      while (i < len && rawAttrs.charCodeAt(i) > 32 && rawAttrs[i] !== '/') i++;
      out[name] = rawAttrs.slice(valStart, i);
    }
  }
  return out;
}

function parseXoppXml(xml: string, startStrokeId = 100): ImportedXoppDocument {
  // Reject DTD / entity declarations upfront to prevent entity expansion attacks
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new Error('File .xopp non valido: dichiarazioni DTD/ENTITY non consentite.');
  }

  let detectedBg: CanvasBackground = 'paper';
  let sawBg = false;
  let nextId = startStrokeId;
  let nextNoteId = 1;
  let totalStrokes = 0;
  let totalPoints = 0;

  const pages: ImportedXoppPage[] = [];
  const pageImageBounds = new WeakMap<ImportedXoppPage, ImportedImageBounds>();
  let hasExplicitPages = false;
  let currentPage: ImportedXoppPage | null = null;
  let fallbackPage: ImportedXoppPage = { strokes: [], smartNotes: [] };
  let currentPageLayerCount = 0;
  let mergedMultiLayerPages = 0;

  const getTargetPage = (): ImportedXoppPage | null => {
    if (currentPage) return currentPage;
    if (!hasExplicitPages) return fallbackPage;
    return null;
  };

  const handleBackground = (attrs: Record<string, string>) => {
    if (sawBg) return;
    sawBg = true;
    const style = (attrs.style ?? '').toLowerCase();
    const color = (attrs.color ?? '').toLowerCase();
    const isDarkColor =
      color.startsWith('#0') || color.startsWith('#1') || color === 'black';
    if (isDarkColor) {
      detectedBg = 'dark';
    } else if (style === 'dotted') {
      detectedBg = 'dotted';
    } else if (style === 'lined' || style === 'ruled') {
      detectedBg = 'lined';
    } else if (style === 'graph') {
      detectedBg = 'graph';
    } else {
      detectedBg = 'paper';
    }
  };

  const handleStroke = (attrs: Record<string, string>, body: string) => {
    const target = getTargetPage();
    if (!target) return;
    if (target.strokes.length >= MAX_XOPP_STROKES_PER_PAGE) return;
    if (totalStrokes >= MAX_TOTAL_XOPP_STROKES || totalPoints >= MAX_TOTAL_XOPP_POINTS) return;
    const trimmedBody = body.trim();
    if (!trimmedBody) return;

    const toolAttr = (attrs.tool ?? 'pen').toLowerCase();
    const isHl = toolAttr === 'highlighter';
    const rawColorAttr = attrs.color;
    const color = parseXoppColor(rawColorAttr);
    const importedLineStyle = !isHl ? mapXoppToLineStyle(attrs.style) : undefined;
    let importedOpacity: number | undefined;
    if (isHl && rawColorAttr) {
      const trimmedColor = rawColorAttr.trim().toLowerCase();
      if (/^#[0-9a-f]{8}$/.test(trimmedColor)) {
        const alphaByte = Number.parseInt(trimmedColor.slice(7, 9), 16);
        if (Number.isFinite(alphaByte)) {
          importedOpacity = Math.max(0.18, Math.min(0.65, Number((alphaByte / 255).toFixed(2))));
        }
      }
    }

    // Parse width tokens iteratively (never spread into Math.max to avoid stack overflow)
    const widthRaw = (attrs.width ?? '2.4').trim();
    const widthTokens: number[] = [];
    let peakWidth = 0;
    if (widthRaw) {
      const parts = widthRaw.split(/\s+/);
      const maxWidthTokens = Math.min(parts.length, MAX_XOPP_POINTS_PER_STROKE);
      for (let i = 0; i < maxWidthTokens; i++) {
        const n = Number(parts[i]);
        if (Number.isFinite(n) && n > 0) {
          widthTokens.push(n);
          if (n > peakWidth) peakWidth = n;
        }
      }
    }
    if (peakWidth <= 0) peakWidth = isHl ? 22 : 2.4;
    const nominalWidth = widthTokens[0] ?? peakWidth;
    const baseWidth = isHl
      ? Math.min(Math.max(peakWidth, 8), 60)
      : Math.min(Math.max(peakWidth, 1.5), 8.0);

    const rawTokens = trimmedBody.split(/\s+/);
    const remainingGlobalPoints = MAX_TOTAL_XOPP_POINTS - totalPoints;
    const maxPts = Math.min(MAX_XOPP_POINTS_PER_STROKE, remainingGlobalPoints);
    const pts: StrokePoint[] = [];
    for (let i = 0; i + 1 < rawTokens.length && pts.length < maxPts; i += 2) {
      const x = Number(rawTokens[i]);
      const yRaw = Number(rawTokens[i + 1]);
      if (!Number.isFinite(x) || !Number.isFinite(yRaw)) continue;
      const pIdx = pts.length;
      const wSample = widthTokens[pIdx] ?? nominalWidth;
      const pressure = isHl
        ? 0.65
        : Math.min(Math.max(wSample / Math.max(baseWidth, 0.5), 0.2), 1.0);
      pts.push({ x, y: yRaw, pressure, t_s: pIdx * 0.008 });
    }
    if (pts.length < 2) return;

    totalStrokes += 1;
    totalPoints += pts.length;
    target.strokes.push({
      id: nextId++,
      mode: 'freehand',
      tool: isHl ? 'highlighter' : 'pen',
      color,
      baseWidth,
      ...(importedOpacity !== undefined ? { opacity: importedOpacity } : {}),
      ...(importedLineStyle ? { lineStyle: importedLineStyle } : {}),
      rawPoints: pts,
      displayPoints: pts.map((p) => ({ ...p })),
      isBeautified: false,
      deleted: false,
      usedSyntheticPressure: false,
    });
  };

  const handleText = (attrs: Record<string, string>, body: string) => {
    const target = getTargetPage();
    if (!target || target.smartNotes.length >= MAX_SMART_NOTES_PER_PAGE) return;
    const text = unescapeXml(body).trim().slice(0, MAX_SMART_NOTE_CHARS);
    if (!text) return;
    const x = Number(attrs.x ?? 0);
    const y = Number(attrs.y ?? 0);
    const rawSize = Number(attrs.size ?? 20);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const fontSize = Math.max(16, Math.min(1024, Number.isFinite(rawSize) ? rawSize / 0.65 : 32));
    const rawAngle = attrs.angle !== undefined ? Number(attrs.angle) : 0;
    const angleRad = Number.isFinite(rawAngle)
      ? Math.max(-Math.PI, Math.min(Math.PI, rawAngle))
      : 0;
    const color = parseXoppColor(attrs.color);
    const id = nextNoteId++;
    target.smartNotes.push({
      id,
      clusterId: id,
      text,
      x,
      y,
      fontSize,
      maxWidth: Math.max(200, text.length * fontSize * 0.58),
      angleRad,
      color,
      sourceStrokeIds: [],
    });
  };

  const handleImage = (attrs: Record<string, string>, body: string) => {
    const target = getTargetPage();
    if (!target || target.backgroundImage) return;
    const b64 = body.replace(/\s+/g, '');
    if (!b64 || b64.length > MAX_BG_IMAGE_CHARS) return;
    if (!/^[A-Za-z0-9+/=]+$/.test(b64)) return;
    const mime = b64.startsWith('/9j/')
      ? 'image/jpeg'
      : b64.startsWith('UklGR')
        ? 'image/webp'
        : b64.startsWith('iVBORw0KGgo')
          ? 'image/png'
          : null;
    if (!mime) return;
    const dataUrl = `data:${mime};base64,${b64}`;
    if (!isSafeBgDataUrl(dataUrl)) return;
    target.backgroundImage = dataUrl;
    const left = Number(attrs.left);
    const top = Number(attrs.top);
    const right = Number(attrs.right);
    const bottom = Number(attrs.bottom);
    if (
      Number.isFinite(left) &&
      Number.isFinite(top) &&
      Number.isFinite(right) &&
      Number.isFinite(bottom) &&
      right > left &&
      bottom > top
    ) {
      pageImageBounds.set(target, { left, top, right, bottom });
    }
  };

  // Single-pass linear scanner: O(n) even on malformed files with unclosed tags
  let pos = 0;
  const len = xml.length;
  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) break;

    // Skip XML comments <!-- ... -->
    if (xml.startsWith('<!--', lt)) {
      const endComment = xml.indexOf('-->', lt + 4);
      pos = endComment === -1 ? len : endComment + 3;
      continue;
    }
    // Skip processing instructions <? ... ?>
    if (xml.startsWith('<?', lt)) {
      const endPi = xml.indexOf('?>', lt + 2);
      pos = endPi === -1 ? len : endPi + 2;
      continue;
    }
    // Skip CDATA sections
    if (xml.startsWith('<![CDATA[', lt)) {
      const endCdata = xml.indexOf(']]>', lt + 9);
      pos = endCdata === -1 ? len : endCdata + 3;
      continue;
    }

    const gt = xml.indexOf('>', lt + 1);
    if (gt === -1) break;
    const inner = xml.slice(lt + 1, gt);
    pos = gt + 1;

    if (!inner) continue;
    const isClosing = inner[0] === '/';
    const selfClosing = !isClosing && inner[inner.length - 1] === '/';
    const trimmed = inner.slice(isClosing ? 1 : 0, selfClosing ? -1 : undefined).trim();
    if (!trimmed) continue;

    let nameEnd = 0;
    while (nameEnd < trimmed.length && trimmed.charCodeAt(nameEnd) > 32) nameEnd++;
    const tag = trimmed.slice(0, nameEnd).toLowerCase();
    const attrsRaw = trimmed.slice(nameEnd);

    if (tag === 'page') {
      if (isClosing) {
        if (currentPage && pages.length < MAX_XOPP_PAGES) {
          if (currentPageLayerCount > 1) mergedMultiLayerPages++;
          centerPageContent(
            currentPage.strokes,
            currentPage.smartNotes,
            pageImageBounds.get(currentPage),
          );
          pages.push(currentPage);
        }
        currentPage = null;
        currentPageLayerCount = 0;
      } else if (!selfClosing) {
        if (currentPage && pages.length < MAX_XOPP_PAGES) {
          if (currentPageLayerCount > 1) mergedMultiLayerPages++;
          centerPageContent(
            currentPage.strokes,
            currentPage.smartNotes,
            pageImageBounds.get(currentPage),
          );
          pages.push(currentPage);
        }
        hasExplicitPages = true;
        currentPageLayerCount = 0;
        currentPage = pages.length < MAX_XOPP_PAGES ? { strokes: [], smartNotes: [] } : null;
      }
      continue;
    }

    if (isClosing) continue;

    if (tag === 'layer') {
      currentPageLayerCount++;
      continue;
    }

    if (tag === 'background') {
      handleBackground(parseAttrsMap(attrsRaw));
      continue;
    }

    if (tag === 'stroke' && !selfClosing) {
      const closeIdx = xml.indexOf('</stroke>', pos);
      if (closeIdx === -1) continue;
      handleStroke(parseAttrsMap(attrsRaw), xml.slice(pos, closeIdx));
      pos = closeIdx + 9;
      continue;
    }

    if (tag === 'text' && !selfClosing) {
      const closeIdx = xml.indexOf('</text>', pos);
      if (closeIdx === -1) continue;
      handleText(parseAttrsMap(attrsRaw), xml.slice(pos, closeIdx));
      pos = closeIdx + 7;
      continue;
    }

    if (tag === 'image' && !selfClosing) {
      const closeIdx = xml.indexOf('</image>', pos);
      if (closeIdx === -1) continue;
      handleImage(parseAttrsMap(attrsRaw), xml.slice(pos, closeIdx));
      pos = closeIdx + 8;
      continue;
    }
  }

  // Handle unclosed trailing <page> gracefully without losing parsed strokes
  if (currentPage && pages.length < MAX_XOPP_PAGES) {
    if (currentPageLayerCount > 1) mergedMultiLayerPages++;
    centerPageContent(
      currentPage.strokes,
      currentPage.smartNotes,
      pageImageBounds.get(currentPage),
    );
    pages.push(currentPage);
  }

  if (pages.length === 0) {
    if (currentPageLayerCount > 1) mergedMultiLayerPages++;
    centerPageContent(
      fallbackPage.strokes,
      fallbackPage.smartNotes,
      pageImageBounds.get(fallbackPage),
    );
    pages.push(fallbackPage);
  }

  const warnings: string[] = [];
  if (mergedMultiLayerPages > 0) {
    warnings.push(
      `${mergedMultiLayerPages === 1 ? '1 pagina conteneva più livelli' : `${mergedMultiLayerPages} pagine contenevano più livelli`}: i livelli sono stati uniti su uno solo.`,
    );
  }

  const allStrokes = pages.flatMap((p) => p.strokes);
  return {
    background: detectedBg,
    strokes: allStrokes,
    pages,
    pageCount: pages.length,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export function importXoppGzip(
  bytes: Uint8Array,
  startStrokeId = 100,
): ImportedXoppDocument {
  const xml = decodeXoppGzip(bytes);
  return parseXoppXml(xml, startStrokeId);
}
