import { Gunzip, gzipSync, strFromU8, strToU8 } from 'fflate';
import type {
  CanvasBackground,
  CanvasStroke,
  NotebookPage,
  SmartNote,
  StrokeLineStyle,
  StrokePoint,
} from './types';

export const MAX_XOPP_INPUT_BYTES = 15 * 1024 * 1024;
const MAX_XOPP_DECOMPRESSED_BYTES = 20 * 1024 * 1024;
const MAX_XOPP_PAGES = 100;
const MAX_XOPP_STROKES_PER_PAGE = 20_000;
const MAX_XOPP_POINTS_PER_STROKE = 15_000;

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(raw: string): string {
  return raw
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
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
  const { bgStyle, bgColor } = resolveBgAttrs(bg);

  const lines: string[] = [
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

  for (const n of standaloneNotes) {
    if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) continue;
    const rgba = normalizeHexRgba(n.color, 'ff');
    const size = Math.max(10, Math.min(1024, n.fontSize * 0.65));
    const tx = (n.x - minX).toFixed(2);
    const ty = (n.y - minY).toFixed(2);
    lines.push(
      `<text font="Sans" size="${size.toFixed(1)}" x="${tx}" y="${ty}" color="${rgba}">${escapeXml(n.text)}</text>`,
    );
  }

  lines.push('</layer>', '</page>');
  return lines.join('\n');
}

export function buildXoppXml(
  strokes: readonly CanvasStroke[],
  bg: CanvasBackground,
  smartNotes?: readonly SmartNote[],
): string {
  return [
    '<?xml version="1.0" standalone="no"?>',
    '<xournal creator="caligraph-rs 0.1.0" fileversion="4">',
    '<title>caligraph-rs note</title>',
    buildXoppPageXml(strokes, bg, smartNotes),
    '</xournal>',
  ].join('\n') + '\n';
}

export function buildNotebookXoppXml(
  pages: ReadonlyArray<Pick<NotebookPage, 'strokes' | 'smartNotes'>>,
  bg: CanvasBackground,
  title = 'caligraph-rs note',
): string {
  const safePages = pages.length > 0 ? pages : [{ strokes: [], smartNotes: [] }];
  return [
    '<?xml version="1.0" standalone="no"?>',
    '<xournal creator="caligraph-rs 0.1.0" fileversion="4">',
    `<title>${escapeXml(title || 'caligraph-rs note')}</title>`,
    ...safePages.map((pg) => buildXoppPageXml(pg.strokes, bg, pg.smartNotes)),
    '</xournal>',
  ].join('\n') + '\n';
}

export function encodeXoppGzip(
  strokes: readonly CanvasStroke[],
  bg: CanvasBackground,
  smartNotes?: readonly SmartNote[],
): Uint8Array {
  const xml = buildXoppXml(strokes, bg, smartNotes);
  return gzipSync(strToU8(xml));
}

export function encodeNotebookXoppGzip(
  pages: ReadonlyArray<Pick<NotebookPage, 'strokes' | 'smartNotes'>>,
  bg: CanvasBackground,
  title = 'caligraph-rs note',
): Uint8Array {
  const xml = buildNotebookXoppXml(pages, bg, title);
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

function parseAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}=["']([^"']*)["']`, 'i');
  const m = re.exec(attrs);
  return m?.[1];
}

export interface ImportedXoppPage {
  strokes: CanvasStroke[];
  smartNotes: SmartNote[];
}

interface ImportedXoppDocument {
  background: CanvasBackground;
  strokes: CanvasStroke[];
  pages: ImportedXoppPage[];
  pageCount: number;
}

function centerPageContent(strokes: CanvasStroke[], smartNotes: SmartNote[]): void {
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

  let nextId = startStrokeId;
  let nextNoteId = 1;
  const pages: ImportedXoppPage[] = [];

  const extractBlock = (block: string): ImportedXoppPage => {
    const pageStrokes: CanvasStroke[] = [];
    const pageNotes: SmartNote[] = [];

    const strokeRe = /<stroke\b([^>]*)>([\s\S]*?)<\/stroke>/gi;
    let m: RegExpExecArray | null;
    while ((m = strokeRe.exec(block)) !== null) {
      if (pageStrokes.length >= MAX_XOPP_STROKES_PER_PAGE) break;
      const attrs = m[1];
      const body = m[2].trim();
      if (!body) continue;

      const toolAttr = (parseAttr(attrs, 'tool') ?? 'pen').toLowerCase();
      const isHl = toolAttr === 'highlighter';
      const rawColorAttr = parseAttr(attrs, 'color');
      const color = parseXoppColor(rawColorAttr);
      const importedLineStyle = !isHl ? mapXoppToLineStyle(parseAttr(attrs, 'style')) : undefined;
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
      const widthTokens = (parseAttr(attrs, 'width') ?? '2.4')
        .trim()
        .split(/\s+/)
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0);
      const peakWidth =
        widthTokens.length > 0 ? Math.max(...widthTokens) : isHl ? 22 : 2.4;
      const nominalWidth = widthTokens[0] ?? peakWidth;
      const baseWidth = isHl
        ? Math.min(Math.max(peakWidth, 8), 60)
        : Math.min(Math.max(peakWidth, 1.5), 8.0);

      const rawTokens = body.split(/\s+/);
      const pts: StrokePoint[] = [];
      for (let i = 0; i + 1 < rawTokens.length && pts.length < MAX_XOPP_POINTS_PER_STROKE; i += 2) {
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
      if (pts.length < 2) continue;

      pageStrokes.push({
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
    }

    const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
    let tm: RegExpExecArray | null;
    while ((tm = textRe.exec(block)) !== null) {
      if (pageNotes.length >= 2000) break;
      const attrs = tm[1];
      const text = unescapeXml(tm[2]).trim().slice(0, 8000);
      if (!text) continue;
      const x = Number(parseAttr(attrs, 'x') ?? 0);
      const y = Number(parseAttr(attrs, 'y') ?? 0);
      const rawSize = Number(parseAttr(attrs, 'size') ?? 20);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const fontSize = Math.max(16, Math.min(1024, Number.isFinite(rawSize) ? rawSize / 0.65 : 32));
      const color = parseXoppColor(parseAttr(attrs, 'color'));
      const id = nextNoteId++;
      pageNotes.push({
        id,
        clusterId: id,
        text,
        x,
        y,
        fontSize,
        maxWidth: Math.max(200, text.length * fontSize * 0.58),
        angleRad: 0,
        color,
        sourceStrokeIds: [],
      });
    }

    return { strokes: pageStrokes, smartNotes: pageNotes };
  };

  const pageRe = /<page\b([^>]*)>([\s\S]*?)<\/page>/gi;
  let pageMatch: RegExpExecArray | null;
  while ((pageMatch = pageRe.exec(xml)) !== null) {
    if (pages.length >= MAX_XOPP_PAGES) break;
    const pg = extractBlock(pageMatch[2]);
    centerPageContent(pg.strokes, pg.smartNotes);
    pages.push(pg);
  }

  if (pages.length === 0) {
    const pg = extractBlock(xml);
    centerPageContent(pg.strokes, pg.smartNotes);
    pages.push(pg);
  }

  const allStrokes = pages.flatMap((p) => p.strokes);
  return {
    background: detectedBg,
    strokes: allStrokes,
    pages,
    pageCount: pages.length,
  };
}

export function importXoppGzip(
  bytes: Uint8Array,
  startStrokeId = 100,
): ImportedXoppDocument {
  const xml = decodeXoppGzip(bytes);
  return parseXoppXml(xml, startStrokeId);
}
