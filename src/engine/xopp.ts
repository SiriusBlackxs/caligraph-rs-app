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

function decodeB64Prefix(b64: string, maxBytes: number): Uint8Array | null {
  if (typeof atob !== 'function') return null;
  const maxChars = Math.min(b64.length, Math.ceil(maxBytes / 3) * 4);
  const alignedLen = maxChars - (maxChars % 4);
  if (alignedLen < 4) return null;
  try {
    const bin = atob(b64.slice(0, alignedLen));
    const out = new Uint8Array(Math.min(bin.length, maxBytes));
    for (let i = 0; i < out.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function readImageDimensionsFromB64(
  mime: 'image/png' | 'image/jpeg' | 'image/webp',
  b64: string,
): { width: number; height: number } | null {
  const maxBytes = mime === 'image/jpeg' ? 65536 : 64;
  const bytes = decodeB64Prefix(b64, maxBytes);
  if (!bytes) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (mime === 'image/png') {
    if (bytes.length < 24) return null;
    if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
    const width = dv.getUint32(16, false);
    const height = dv.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (mime === 'image/jpeg') {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      if (offset >= bytes.length) break;
      const marker = bytes[offset++];
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (offset + 2 > bytes.length) break;
      const segLen = dv.getUint16(offset, false);
      if (segLen < 2) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 7 <= bytes.length) {
        const height = dv.getUint16(offset + 3, false);
        const width = dv.getUint16(offset + 5, false);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += segLen;
    }
    return null;
  }

  // WebP
  if (bytes.length < 30) return null;
  const isRiff =
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  if (!isRiff) return null;
  const fourcc = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (fourcc === 'VP8X') {
    const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
    const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (fourcc === 'VP8L' && bytes[20] === 0x2f) {
    const b0 = bytes[21];
    const b1 = bytes[22];
    const b2 = bytes[23];
    const b3 = bytes[24];
    const width = 1 + (((b1 & 0x3f) << 8) | b0);
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (fourcc === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    const width = dv.getUint16(26, true) & 0x3fff;
    const height = dv.getUint16(28, true) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

function validateBackgroundImageForXopp(backgroundImage?: string): {
  b64: string;
  worldRect: ImportedImageBounds | null;
} | null {
  if (!backgroundImage) return null;
  const marker = ';base64,';
  const b64Idx = backgroundImage.indexOf(marker);
  if (b64Idx === -1) return null;
  let mime: 'image/png' | 'image/jpeg' | 'image/webp' | null = null;
  if (backgroundImage.startsWith('data:image/png;base64,')) mime = 'image/png';
  else if (backgroundImage.startsWith('data:image/jpeg;base64,')) mime = 'image/jpeg';
  else if (backgroundImage.startsWith('data:image/webp;base64,')) mime = 'image/webp';
  if (!mime) return null;

  const rawB64 = backgroundImage.slice(b64Idx + marker.length);
  let valid = rawB64.length > 0;
  const chunks: string[] = [];
  let segStart = 0;
  for (let i = 0; i < rawB64.length; i++) {
    const c = rawB64.charCodeAt(i);
    const isWs = c === 32 || c === 10 || c === 13 || c === 9;
    if (isWs) {
      if (i > segStart) chunks.push(rawB64.slice(segStart, i));
      segStart = i + 1;
      continue;
    }
    const isB64 =
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      (c >= 48 && c <= 57) ||
      c === 43 ||
      c === 47 ||
      c === 61;
    if (!isB64) {
      valid = false;
      break;
    }
  }
  if (!valid) return null;
  if (segStart < rawB64.length) chunks.push(rawB64.slice(segStart));
  const b64 = chunks.length === 1 ? chunks[0] : chunks.join('');
  if (b64.length === 0) return null;

  const dims = readImageDimensionsFromB64(mime, b64);
  if (!dims) return { b64, worldRect: null };
  const safeW = Math.max(1, dims.width);
  const safeH = Math.max(1, dims.height);
  const fitScale = Math.min(920 / safeW, 680 / safeH, 1.5);
  const drawW = safeW * fitScale;
  const drawH = safeH * fitScale;
  return {
    b64,
    worldRect: {
      left: -drawW * 0.5,
      top: -drawH * 0.5,
      right: drawW * 0.5,
      bottom: drawH * 0.5,
    },
  };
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
        s.tool !== 'highlighter' &&
        (replacedStrokeIds.has(s.id) ||
          (s.autoSpawned && s.clusterId !== undefined && replacedClusterIds.has(s.clusterId)))
      ),
  );

  const bgValidated = validateBackgroundImageForXopp(backgroundImage);

  let minX = 0;
  let minY = 0;
  let maxX = 595.276;
  let maxY = 841.89;

  if (bgValidated?.worldRect) {
    const r = bgValidated.worldRect;
    if (r.left < minX) minX = r.left;
    if (r.top < minY) minY = r.top;
    if (r.right > maxX) maxX = r.right;
    if (r.bottom > maxY) maxY = r.bottom;
  }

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

  if (bgValidated) {
    if (bgValidated.worldRect) {
      const r = bgValidated.worldRect;
      const left = (r.left - minX).toFixed(2);
      const top = (r.top - minY).toFixed(2);
      const right = (r.right - minX).toFixed(2);
      const bottom = (r.bottom - minY).toFixed(2);
      lines.push(
        `<image left="${left}" top="${top}" right="${right}" bottom="${bottom}">${bgValidated.b64}</image>`,
      );
    } else {
      lines.push(
        `<image left="0" top="0" right="${pageW.toFixed(2)}" bottom="${pageH.toFixed(2)}">${bgValidated.b64}</image>`,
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
    if (n.eraseMarks && n.eraseMarks.length > 0) {
      lines.push(
        `<!-- Warning: ${n.eraseMarks.length} erase mark(s) on this note are not preserved in Xournal++ text -->`,
      );
    }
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

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function decodeXoppGzip(bytes: Uint8Array): string {
  if (bytes.length > MAX_XOPP_INPUT_BYTES) {
    throw new Error('File .xopp troppo grande.');
  }
  // Support both GZIP-compressed .xopp and raw plain XML .xoj/.xopp
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (bytes.length < 18 || bytes[2] !== 0x08) {
      throw new Error('File .xopp compresso non valido o troncato.');
    }
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let sawFinal = false;
    const gunzip = new Gunzip((chunk, final) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_XOPP_DECOMPRESSED_BYTES) {
        throw new Error('Contenuto .xopp decompresso troppo grande.');
      }
      if (chunk.length > 0) chunks.push(chunk);
      if (final) sawFinal = true;
    });
    // Push in slices so large zip bombs abort early without allocating everything first
    const sliceSize = 64 * 1024;
    for (let offset = 0; offset < bytes.length; offset += sliceSize) {
      const end = Math.min(offset + sliceSize, bytes.length);
      gunzip.push(bytes.subarray(offset, end), end === bytes.length);
    }
    if (!sawFinal) {
      throw new Error('File .xopp compresso non valido o troncato.');
    }
    const merged = new Uint8Array(totalBytes);
    let pos = 0;
    for (const c of chunks) {
      merged.set(c, pos);
      pos += c.length;
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const expectedCrc = dv.getUint32(bytes.length - 8, true);
    const expectedSize = dv.getUint32(bytes.length - 4, true);
    if (expectedSize !== (totalBytes >>> 0) || computeCrc32(merged) !== expectedCrc) {
      throw new Error('File .xopp compresso corrotto o troncato.');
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
  if (Object.prototype.hasOwnProperty.call(XOPP_NAMED_COLORS, trimmed)) {
    return XOPP_NAMED_COLORS[trimmed];
  }
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{8}$/.test(trimmed)) return trimmed.slice(0, 7);
  return '#18181b';
}

function isDarkBackgroundColor(raw: string): boolean {
  const c = raw.trim().toLowerCase();
  if (c === 'black') return true;
  if (/^#[0-9a-f]{3}$/.test(c)) {
    const r = Number.parseInt(c[1] + c[1], 16);
    const g = Number.parseInt(c[2] + c[2], 16);
    const b = Number.parseInt(c[3] + c[3], 16);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 64;
  }
  if (/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/.test(c)) {
    const r = Number.parseInt(c.slice(1, 3), 16);
    const g = Number.parseInt(c.slice(3, 5), 16);
    const b = Number.parseInt(c.slice(5, 7), 16);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 64;
  }
  return false;
}

function findClosingTag(xml: string, tagName: string, fromPos: number): { index: number; end: number } | null {
  const needle = `</${tagName}`;
  const lowerXml = xml;
  let searchFrom = fromPos;
  while (searchFrom < lowerXml.length) {
    const lt = lowerXml.indexOf('<', searchFrom);
    if (lt === -1) return null;
    if (
      lt + needle.length < lowerXml.length &&
      lowerXml.slice(lt, lt + needle.length).toLowerCase() === needle
    ) {
      let cur = lt + needle.length;
      while (cur < lowerXml.length && lowerXml.charCodeAt(cur) <= 32) cur++;
      if (cur < lowerXml.length && lowerXml.charCodeAt(cur) === 62 /* '>' */) {
        return { index: lt, end: cur + 1 };
      }
    }
    searchFrom = lt + 1;
  }
  return null;
}

function forEachNumberToken(raw: string, onNumber: (value: number) => boolean): void {
  const len = raw.length;
  let i = 0;
  while (i < len) {
    while (i < len && raw.charCodeAt(i) <= 32) i++;
    if (i >= len) break;
    let end = i + 1;
    while (end < len && raw.charCodeAt(end) > 32) end++;
    const num = Number(raw.slice(i, end));
    if (!onNumber(num)) return;
    i = end + 1;
  }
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
    if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) continue;
    const estW = Math.max(n.fontSize * 0.58 * Math.min(n.text.length, 48), Math.min(n.maxWidth || 0, 1200));
    const estH = Math.max(n.fontSize * 1.15, 16);
    const cos = Math.cos(n.angleRad || 0);
    const sin = Math.sin(n.angleRad || 0);
    const corners: Array<[number, number]> = [
      [0, -estH * 0.85],
      [estW, -estH * 0.85],
      [0, estH * 0.25],
      [estW, estH * 0.25],
    ];
    for (const [lx, ly] of corners) {
      const wx = n.x + lx * cos - ly * sin;
      const wy = n.y + lx * sin + ly * cos;
      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wx > maxX) maxX = wx;
      if (wy > maxY) maxY = wy;
    }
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
  if (imageBounds) {
    imageBounds.left -= cx;
    imageBounds.right -= cx;
    imageBounds.top -= cy;
    imageBounds.bottom -= cy;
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
    const color = attrs.color ?? '';
    const isDarkColor = isDarkBackgroundColor(color);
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
          importedOpacity = Math.max(0.18, Math.min(0.95, Number((alphaByte / 255).toFixed(2))));
        }
      }
    }

    // Parse width tokens iteratively without allocating intermediate split arrays
    const widthRaw = (attrs.width ?? '2.4').trim();
    const widthTokens: number[] = [];
    let peakWidth = 0;
    if (widthRaw) {
      let seen = 0;
      forEachNumberToken(widthRaw, (n) => {
        if (seen >= MAX_XOPP_POINTS_PER_STROKE) return false;
        seen++;
        if (Number.isFinite(n) && n > 0) {
          widthTokens.push(n);
          if (n > peakWidth) peakWidth = n;
        }
        return true;
      });
    }
    if (peakWidth <= 0) peakWidth = isHl ? 22 : 2.4;
    const nominalWidth = widthTokens[0] ?? peakWidth;
    const baseWidth = isHl
      ? Math.min(Math.max(peakWidth, 8), 60)
      : Math.min(Math.max(peakWidth, 1.5), 8.0);

    const remainingGlobalPoints = MAX_TOTAL_XOPP_POINTS - totalPoints;
    const maxPts = Math.min(MAX_XOPP_POINTS_PER_STROKE, remainingGlobalPoints);
    const pts: StrokePoint[] = [];
    let pendingX: number | null = null;
    forEachNumberToken(trimmedBody, (n) => {
      if (pts.length >= maxPts) return false;
      if (pendingX === null) {
        pendingX = n;
        return true;
      }
      const x = pendingX;
      pendingX = null;
      if (!Number.isFinite(x) || !Number.isFinite(n)) return true;
      const pIdx = pts.length;
      const wSample = widthTokens[pIdx] ?? nominalWidth;
      const pressure = isHl
        ? 0.65
        : Math.min(Math.max(wSample / Math.max(baseWidth, 0.5), 0.2), 1.0);
      pts.push({ x, y: n, pressure, t_s: pIdx * 0.008 });
      return pts.length < maxPts;
    });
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
      const close = findClosingTag(xml, 'stroke', pos);
      if (!close) continue;
      handleStroke(parseAttrsMap(attrsRaw), xml.slice(pos, close.index));
      pos = close.end;
      continue;
    }

    if (tag === 'text' && !selfClosing) {
      const close = findClosingTag(xml, 'text', pos);
      if (!close) continue;
      handleText(parseAttrsMap(attrsRaw), xml.slice(pos, close.index));
      pos = close.end;
      continue;
    }

    if (tag === 'image' && !selfClosing) {
      const close = findClosingTag(xml, 'image', pos);
      if (!close) continue;
      handleImage(parseAttrsMap(attrsRaw), xml.slice(pos, close.index));
      pos = close.end;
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
