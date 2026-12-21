import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate';
import type { CanvasBackground, CanvasStroke, SmartNote, StrokePoint } from './types';

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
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

export function buildXoppXml(
  strokes: readonly CanvasStroke[],
  bg: CanvasBackground,
  smartNotes?: readonly SmartNote[],
): string {
  const active = strokes.filter((s) => !s.deleted && s.displayPoints.length > 0);
  const standaloneNotes = (smartNotes ?? []).filter(
    (n) => n.sourceStrokeIds.length === 0 && n.text.trim().length > 0,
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
  for (const n of standaloneNotes) {
    if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) continue;
    if (n.x - 32 < minX) minX = n.x - 32;
    if (n.y - n.fontSize - 16 < minY) minY = n.y - n.fontSize - 16;
    if (n.x + Math.max(n.maxWidth, 160) > maxX) maxX = n.x + Math.max(n.maxWidth, 160);
    if (n.y + 32 > maxY) maxY = n.y + 32;
  }

  const pageW = Math.max(maxX - minX, 595.276);
  const pageH = Math.max(maxY - minY, 841.89);

  let bgStyle = 'plain';
  let bgColor = '#ffffffff';
  if (bg === 'dark') {
    bgStyle = 'plain';
    bgColor = '#111318ff';
  } else if (bg === 'dotted') {
    bgStyle = 'dotted';
    bgColor = '#fcfbf7ff';
  } else if (bg === 'lined') {
    bgStyle = 'lined';
    bgColor = '#faf9f5ff';
  } else if (bg === 'graph') {
    bgStyle = 'graph';
    bgColor = '#fcfbf7ff';
  }

  const lines: string[] = [
    '<?xml version="1.0" standalone="no"?>',
    '<xournal creator="caligraph-rs 0.1.0" fileversion="4">',
    '<title>caligraph-rs note</title>',
    `<page width="${pageW.toFixed(2)}" height="${pageH.toFixed(2)}">`,
    `<background type="solid" color="${bgColor}" style="${bgStyle}"/>`,
    '<layer>',
  ];

  for (const s of active) {
    const validPts = s.displayPoints.filter(
      (p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.pressure),
    );
    if (validPts.length === 0) continue;
    const isHl = s.tool === 'highlighter';
    const toolAttr = isHl ? 'highlighter' : 'pen';
    const alphaHex = isHl ? '66' : 'ff';
    const widthScale = isHl ? 3.8 : 1;
    const rgba = normalizeHexRgba(s.color, alphaHex);
    const widths = validPts
      .map((p) => Math.max(s.baseWidth * widthScale * p.pressure, 0.5).toFixed(2))
      .join(' ');
    const coords = validPts
      .map((p) => `${(p.x - minX).toFixed(2)} ${(p.y - minY).toFixed(2)}`)
      .join(' ');
    lines.push(
      `<stroke tool="${toolAttr}" ts="0" fn="" color="${rgba}" width="${widths}">${coords}</stroke>`,
    );
  }

  for (const n of standaloneNotes) {
    if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) continue;
    const rgba = normalizeHexRgba(n.color, 'ff');
    const size = Math.max(10, Math.min(72, n.fontSize * 0.65));
    const tx = (n.x - minX).toFixed(2);
    const ty = (n.y - minY).toFixed(2);
    lines.push(
      `<text font="Sans" size="${size.toFixed(1)}" x="${tx}" y="${ty}" color="${rgba}">${escapeXml(n.text)}</text>`,
    );
  }

  lines.push('</layer>', '</page>', '</xournal>');
  return lines.join('\n') + '\n';
}

export function encodeXoppGzip(
  strokes: readonly CanvasStroke[],
  bg: CanvasBackground,
  smartNotes?: readonly SmartNote[],
): Uint8Array {
  const xml = buildXoppXml(strokes, bg, smartNotes);
  return gzipSync(strToU8(xml));
}

export function decodeXoppGzip(bytes: Uint8Array): string {
  // Support both GZIP-compressed .xopp and raw plain XML .xoj/.xopp
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    return strFromU8(gunzipSync(bytes));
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

function parseAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}=["']([^"']*)["']`, 'i');
  const m = re.exec(attrs);
  return m?.[1];
}

interface ImportedXoppDocument {
  background: CanvasBackground;
  strokes: CanvasStroke[];
  pageCount: number;
}

function parseXoppXml(xml: string, startStrokeId = 100): ImportedXoppDocument {
  let detectedBg: CanvasBackground = 'paper';
  const bgMatch = /<background\b([^>]*)\/?>/i.exec(xml);
  if (bgMatch) {
    const attrs = bgMatch[1];
    const style = (parseAttr(attrs, 'style') ?? '').toLowerCase();
    const color = (parseAttr(attrs, 'color') ?? '').toLowerCase();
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
  }

  const strokes: CanvasStroke[] = [];
  let nextId = startStrokeId;
  let pageCount = 0;

  const pageRe = /<page\b([^>]*)>([\s\S]*?)<\/page>/gi;
  let pageMatch: RegExpExecArray | null;
  let pageOffsetY = 0;

  const extractPageStrokes = (block: string, offsetY: number) => {
    const strokeRe = /<stroke\b([^>]*)>([\s\S]*?)<\/stroke>/gi;
    let m: RegExpExecArray | null;
    while ((m = strokeRe.exec(block)) !== null) {
      const attrs = m[1];
      const body = m[2].trim();
      if (!body) continue;

      const toolAttr = (parseAttr(attrs, 'tool') ?? 'pen').toLowerCase();
      const isHl = toolAttr === 'highlighter';
      const color = parseXoppColor(parseAttr(attrs, 'color'));
      const widthTokens = (parseAttr(attrs, 'width') ?? '2.4')
        .trim()
        .split(/\s+/)
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0);
      const peakWidth =
        widthTokens.length > 0 ? Math.max(...widthTokens) : 2.4;
      const nominalWidth = widthTokens[0] ?? peakWidth;
      const baseWidth = isHl
        ? Math.max(peakWidth / 3.8, 2.0)
        : Math.min(Math.max(peakWidth, 1.5), 6.0);

      const rawTokens = body.split(/\s+/);
      const pts: StrokePoint[] = [];
      for (let i = 0; i + 1 < rawTokens.length; i += 2) {
        const x = Number(rawTokens[i]);
        const yRaw = Number(rawTokens[i + 1]);
        if (!Number.isFinite(x) || !Number.isFinite(yRaw)) continue;
        const pIdx = pts.length;
        const y = yRaw + offsetY;
        const wSample = widthTokens[pIdx] ?? nominalWidth;
        const pressure = Math.min(
          Math.max(wSample / Math.max(baseWidth * (isHl ? 3.8 : 1), 0.5), 0.2),
          1.0,
        );
        pts.push({ x, y, pressure, t_s: pIdx * 0.008 });
      }
      if (pts.length < 2) continue;

      strokes.push({
        id: nextId++,
        mode: 'freehand',
        tool: isHl ? 'highlighter' : 'pen',
        color,
        baseWidth,
        rawPoints: pts,
        displayPoints: pts.map((p) => ({ ...p })),
        isBeautified: false,
        deleted: false,
        usedSyntheticPressure: false,
      });
    }
  };

  while ((pageMatch = pageRe.exec(xml)) !== null) {
    pageCount++;
    const pageAttrs = pageMatch[1];
    const pageH = Number(parseAttr(pageAttrs, 'height') ?? 841.89);
    extractPageStrokes(pageMatch[2], pageOffsetY);
    pageOffsetY += Number.isFinite(pageH) && pageH > 100 ? pageH + 40 : 880;
  }

  if (pageCount === 0) {
    extractPageStrokes(xml, 0);
    pageCount = 1;
  }

  // Center imported document bounding box on canvas viewport origin (0, 0)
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
  if (Number.isFinite(minX)) {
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
  }

  return { background: detectedBg, strokes, pageCount };
}

export function importXoppGzip(
  bytes: Uint8Array,
  startStrokeId = 100,
): ImportedXoppDocument {
  const xml = decodeXoppGzip(bytes);
  return parseXoppXml(xml, startStrokeId);
}

