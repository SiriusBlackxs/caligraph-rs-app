import {
  MAX_BG_IMAGE_CHARS,
  MAX_NOTEBOOKS,
  MAX_PAGES_PER_NOTEBOOK,
  MAX_POINTS_PER_STROKE,
  MAX_SMART_NOTES_PER_PAGE,
  MAX_SMART_NOTE_CHARS,
  MAX_STROKES_PER_PAGE,
  VALID_LINE_STYLES,
  isSafeBgDataUrl,
  isSafeColor,
  isSafeId,
  sanitizeNotebookTitle,
} from './limits';
import { dedupeSmartNoteIds } from './smartNotes';
import type {
  BeautifyStrength,
  CanvasBackground,
  CanvasStroke,
  DrawMode,
  Notebook,
  NotebookPage,
  NoteFontStyle,
  SmartNote,
  StrokeLineStyle,
  StrokePoint,
} from './types';

export const DEFAULT_SETTLE_DELAY_MS = 1500;

export interface SavedLibraryV2 {
  activeNotebookId: string;
  activePageId: string;
  contextAiEnabled: boolean;
  settleDelayMs: number;
  notebooks: Notebook[];
}

const VALID_BACKGROUNDS = new Set<CanvasBackground>(['dark', 'paper', 'dotted', 'lined', 'graph']);
const VALID_MODES = new Set<DrawMode>(['calligraphy', 'freehand']);
const VALID_SHAPE_KINDS = new Set(['line', 'arrow', 'rect', 'ellipse']);
const VALID_GLYPH_ROLES = new Set([
  'x_height',
  'ascender',
  'descender',
  'cap',
  'operator',
  'accent_dot',
  'diagram',
]);
const VALID_STRENGTHS = new Set<BeautifyStrength>(['weak', 'strong']);
const VALID_NOTE_STYLES = new Set<NoteFontStyle>(['caveat', 'kalam', 'cormorant']);

export function genSafeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const MAX_WORLD_COORD = 1_000_000;

function sanitizeStrokePoints(raw: unknown): StrokePoint[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_POINTS_PER_STROKE) return null;
  const out: StrokePoint[] = [];
  for (const p of raw) {
    if (!p || typeof p !== 'object') continue;
    const pt = p as Partial<StrokePoint>;
    if (
      typeof pt.x !== 'number' ||
      !Number.isFinite(pt.x) ||
      typeof pt.y !== 'number' ||
      !Number.isFinite(pt.y) ||
      typeof pt.pressure !== 'number' ||
      !Number.isFinite(pt.pressure) ||
      (pt.t_s !== undefined && (typeof pt.t_s !== 'number' || !Number.isFinite(pt.t_s)))
    ) {
      continue;
    }
    out.push({
      x: Math.max(-MAX_WORLD_COORD, Math.min(MAX_WORLD_COORD, pt.x)),
      y: Math.max(-MAX_WORLD_COORD, Math.min(MAX_WORLD_COORD, pt.y)),
      pressure: Math.max(0, Math.min(1, pt.pressure)),
      t_s: Math.max(0, pt.t_s ?? 0),
    });
  }
  return out.length === 0 && raw.length > 0 ? null : out;
}

/**
 * Validates and rebuilds a stroke array copying only explicitly allowlisted
 * fields so arbitrary extra JSON properties never enter app state or IndexedDB.
 */
export function sanitizeStrokeArray(
  raw: unknown,
  onTruncated?: (dropped: number) => void,
): CanvasStroke[] | null {
  if (!Array.isArray(raw)) return null;
  const source =
    raw.length > MAX_STROKES_PER_PAGE ? raw.slice(0, MAX_STROKES_PER_PAGE) : raw;
  if (raw.length > MAX_STROKES_PER_PAGE) {
    onTruncated?.(raw.length - MAX_STROKES_PER_PAGE);
  }
  const out: CanvasStroke[] = [];
  for (const s of source) {
    if (!s || typeof s !== 'object') continue;
    const item = s as Partial<CanvasStroke>;
    if (
      typeof item.id !== 'number' ||
      !Number.isFinite(item.id) ||
      (item.mode !== 'calligraphy' && item.mode !== 'freehand') ||
      (item.tool !== 'pen' && item.tool !== 'highlighter') ||
      !isSafeColor(item.color) ||
      typeof item.baseWidth !== 'number' ||
      !Number.isFinite(item.baseWidth) ||
      item.baseWidth <= 0 ||
      item.baseWidth > 120
    ) {
      continue;
    }
    if (
      item.opacity !== undefined &&
      (typeof item.opacity !== 'number' ||
        !Number.isFinite(item.opacity) ||
        item.opacity < 0 ||
        item.opacity > 1)
    ) {
      continue;
    }
    if (item.lineStyle !== undefined && !VALID_LINE_STYLES.has(item.lineStyle)) {
      continue;
    }
    if (item.deleted !== undefined && typeof item.deleted !== 'boolean') {
      continue;
    }
    if (item.isBeautified !== undefined && typeof item.isBeautified !== 'boolean') {
      continue;
    }
    if (item.usedSyntheticPressure !== undefined && typeof item.usedSyntheticPressure !== 'boolean') {
      continue;
    }
    if (item.autoSpawned !== undefined && typeof item.autoSpawned !== 'boolean') {
      continue;
    }
    if (item.isShape !== undefined && typeof item.isShape !== 'boolean') {
      continue;
    }
    if (item.shapeKind !== undefined && !VALID_SHAPE_KINDS.has(item.shapeKind)) {
      continue;
    }
    let cleanHint: CanvasStroke['semanticHint'];
    if (item.semanticHint !== undefined) {
      const h = item.semanticHint;
      if (
        h &&
        typeof h === 'object' &&
        typeof h.id === 'number' &&
        Number.isFinite(h.id) &&
        typeof h.role === 'string' &&
        VALID_GLYPH_ROLES.has(h.role)
      ) {
        cleanHint = {
          id: h.id,
          role: h.role as NonNullable<CanvasStroke['semanticHint']>['role'],
          ...(typeof h.glyph === 'string' ? { glyph: h.glyph.slice(0, 16) } : {}),
          ...(typeof h.oversizedOrMisplaced === 'boolean'
            ? { oversizedOrMisplaced: h.oversizedOrMisplaced }
            : {}),
          ...(typeof h.targetHeightRatio === 'number' &&
          Number.isFinite(h.targetHeightRatio) &&
          h.targetHeightRatio > 0 &&
          h.targetHeightRatio <= 10
            ? { targetHeightRatio: h.targetHeightRatio }
            : {}),
        };
      }
    }
    if (
      item.clusterId !== undefined &&
      (typeof item.clusterId !== 'number' || !Number.isFinite(item.clusterId))
    ) {
      continue;
    }
    const rawPoints = sanitizeStrokePoints(item.rawPoints);
    const displayPoints = sanitizeStrokePoints(item.displayPoints);
    if (!rawPoints || !displayPoints) continue;

    const cleanStroke: CanvasStroke = {
      id: item.id,
      mode: item.mode,
      tool: item.tool,
      color: item.color.trim(),
      baseWidth: item.baseWidth,
      rawPoints,
      displayPoints,
      isBeautified: Boolean(item.isBeautified),
      deleted: Boolean(item.deleted),
      usedSyntheticPressure: Boolean(item.usedSyntheticPressure),
      ...(item.opacity !== undefined ? { opacity: item.opacity } : {}),
      ...(item.lineStyle !== undefined ? { lineStyle: item.lineStyle as StrokeLineStyle } : {}),
      ...(item.isShape !== undefined ? { isShape: item.isShape } : {}),
      ...(item.shapeKind !== undefined
        ? { shapeKind: item.shapeKind as NonNullable<CanvasStroke['shapeKind']> }
        : {}),
      ...(item.clusterId !== undefined ? { clusterId: item.clusterId } : {}),
      ...(item.autoSpawned !== undefined ? { autoSpawned: item.autoSpawned } : {}),
      ...(cleanHint ? { semanticHint: cleanHint } : {}),
    };
    out.push(cleanStroke);
  }
  if (out.length <= 1) return out;
  const seenIds = new Set<number>();
  let nextId = 1;
  let hasDup = false;
  for (const s of out) {
    if (s.id >= nextId) nextId = Math.floor(s.id) + 1;
    if (seenIds.has(s.id)) hasDup = true;
    seenIds.add(s.id);
  }
  if (!hasDup) return out;
  const used = new Set<number>();
  return out.map((s) => {
    if (!used.has(s.id)) {
      used.add(s.id);
      return s;
    }
    const freshId = nextId++;
    used.add(freshId);
    return { ...s, id: freshId };
  });
}

export function sanitizeSmartNotes(raw: unknown): SmartNote[] {
  if (!Array.isArray(raw)) return [];
  const result: SmartNote[] = [];
  for (const n of raw) {
    if (
      !n ||
      typeof n !== 'object' ||
      typeof n.id !== 'number' ||
      !Number.isFinite(n.id) ||
      typeof n.clusterId !== 'number' ||
      !Number.isFinite(n.clusterId) ||
      typeof n.text !== 'string' ||
      typeof n.x !== 'number' ||
      !Number.isFinite(n.x) ||
      typeof n.y !== 'number' ||
      !Number.isFinite(n.y) ||
      typeof n.fontSize !== 'number' ||
      !Number.isFinite(n.fontSize) ||
      typeof n.maxWidth !== 'number' ||
      !Number.isFinite(n.maxWidth) ||
      typeof n.angleRad !== 'number' ||
      !Number.isFinite(n.angleRad) ||
      !isSafeColor(n.color) ||
      !Array.isArray(n.sourceStrokeIds)
    ) {
      continue;
    }
    const cleanSourceIds = (n.sourceStrokeIds as unknown[])
      .filter((id): id is number => typeof id === 'number' && Number.isFinite(id))
      .slice(0, 2000);
    const cleanMarks = Array.isArray(n.eraseMarks)
      ? n.eraseMarks
          .filter(
            (m: unknown): m is { x: number; y: number; r: number } =>
              Boolean(m) &&
              typeof (m as { x?: unknown }).x === 'number' &&
              Number.isFinite((m as { x: number }).x) &&
              typeof (m as { y?: unknown }).y === 'number' &&
              Number.isFinite((m as { y: number }).y) &&
              typeof (m as { r?: unknown }).r === 'number' &&
              Number.isFinite((m as { r: number }).r) &&
              (m as { r: number }).r > 0 &&
              (m as { r: number }).r <= 200,
          )
          .slice(0, 400)
          .map((m: unknown) => {
            const mark = m as { x: number; y: number; r: number };
            return { x: mark.x, y: mark.y, r: mark.r };
          })
      : undefined;
    const cleanNote: SmartNote = {
      id: n.id,
      clusterId: n.clusterId,
      text: n.text.slice(0, MAX_SMART_NOTE_CHARS),
      x: n.x,
      y: n.y,
      fontSize: Math.max(16, Math.min(1024, n.fontSize)),
      maxWidth: Math.max(20, Math.min(20_000, n.maxWidth)),
      angleRad: Math.atan2(Math.sin(n.angleRad), Math.cos(n.angleRad)),
      color: n.color.trim(),
      sourceStrokeIds: cleanSourceIds,
      ...(typeof n.isMath === 'boolean' ? { isMath: n.isMath } : {}),
      ...(cleanMarks && cleanMarks.length > 0 ? { eraseMarks: cleanMarks } : {}),
    };
    result.push(cleanNote);
    if (result.length >= MAX_SMART_NOTES_PER_PAGE) break;
  }
  return dedupeSmartNoteIds(result);
}

export function parseSavedLibraryPayload(raw: unknown): SavedLibraryV2 | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = raw as Partial<SavedLibraryV2>;
  if (!Array.isArray(parsed.notebooks) || parsed.notebooks.length === 0) return null;

  const seenNbIds = new Set<string>();
  const seenPgIds = new Set<string>();
  const cleanNotebooks: Notebook[] = [];

  for (const nb of parsed.notebooks) {
    if (cleanNotebooks.length >= MAX_NOTEBOOKS) break;
    if (!nb || typeof nb !== 'object' || !Array.isArray(nb.pages)) {
      continue;
    }

    let nbId = isSafeId(nb.id) ? nb.id : genSafeId('nb');
    while (seenNbIds.has(nbId)) {
      nbId = genSafeId('nb');
    }
    seenNbIds.add(nbId);

    const cleanPages: NotebookPage[] = [];
    for (let idx = 0; idx < nb.pages.length && cleanPages.length < MAX_PAGES_PER_NOTEBOOK; idx++) {
      const pg = nb.pages[idx];
      if (!pg || typeof pg !== 'object') continue;
      const cleanStrokes = sanitizeStrokeArray(pg.strokes, (dropped) => {
        console.warn(`[librarySchema] Pagina troncata: scartati ${dropped} tratti oltre il limite.`);
      });
      if (!cleanStrokes) continue;

      let pgId = isSafeId(pg.id) ? pg.id : genSafeId('pg');
      // Prevent cross-notebook page ID collisions on IndexedDB page_strokes:<id> / page_bg:<id>
      while (seenPgIds.has(pgId)) {
        pgId = genSafeId('pg');
      }
      seenPgIds.add(pgId);

      const safeBg =
        typeof pg.backgroundImage === 'string' &&
        pg.backgroundImage.length <= MAX_BG_IMAGE_CHARS &&
        isSafeBgDataUrl(pg.backgroundImage)
          ? pg.backgroundImage
          : undefined;

      cleanPages.push({
        id: pgId,
        title: sanitizeNotebookTitle(pg.title, `Pagina ${cleanPages.length + 1}`),
        strokes: cleanStrokes,
        smartNotes: sanitizeSmartNotes(pg.smartNotes),
        ...(safeBg ? { backgroundImage: safeBg } : {}),
      });
    }
    if (cleanPages.length === 0) continue;

    cleanNotebooks.push({
      id: nbId,
      title: sanitizeNotebookTitle(nb.title, 'Quaderno'),
      updatedAt:
        typeof nb.updatedAt === 'number' && Number.isFinite(nb.updatedAt) && nb.updatedAt > 0
          ? nb.updatedAt
          : Date.now(),
      background: nb.background && VALID_BACKGROUNDS.has(nb.background) ? nb.background : 'dark',
      mode: nb.mode && VALID_MODES.has(nb.mode) ? nb.mode : 'calligraphy',
      strength: nb.strength && VALID_STRENGTHS.has(nb.strength) ? nb.strength : 'strong',
      noteStyle: nb.noteStyle && VALID_NOTE_STYLES.has(nb.noteStyle) ? nb.noteStyle : 'caveat',
      showOriginalInk: Boolean(nb.showOriginalInk),
      pages: cleanPages,
    });
  }

  if (cleanNotebooks.length === 0) return null;
  const activeNb =
    cleanNotebooks.find((n) => n.id === parsed.activeNotebookId) ?? cleanNotebooks[0];
  const activePg =
    activeNb.pages.find((p) => p.id === parsed.activePageId) ?? activeNb.pages[0];
  const rawDelay =
    typeof parsed.settleDelayMs === 'number' && Number.isFinite(parsed.settleDelayMs)
      ? parsed.settleDelayMs
      : DEFAULT_SETTLE_DELAY_MS;
  return {
    activeNotebookId: activeNb.id,
    activePageId: activePg.id,
    contextAiEnabled:
      typeof parsed.contextAiEnabled === 'boolean' ? parsed.contextAiEnabled : true,
    settleDelayMs: Math.min(Math.max(rawDelay, 500), 3500),
    notebooks: cleanNotebooks,
  };
}
