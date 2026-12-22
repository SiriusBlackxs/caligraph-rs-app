import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  PenTool,
  Plus,
  Redo2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  CanvasCursor,
  type ActivePointerKind,
  type PointerProfileMode,
} from './CanvasCursor';
import { CanvasSettingsPopover } from './CanvasSettingsPopover';
import { CanvasToolRail } from './CanvasToolRail';
import {
  ColorWheelPopover,
  HIGHLIGHTER_WIDTH_OPTIONS,
  XOURNAL_HIGHLIGHTER_PRESETS,
  XOURNAL_PEN_PRESETS_DARK,
  XOURNAL_PEN_PRESETS_LIGHT,
} from './ColorWheelPopover';
import {
  beautifyCluster,
  beautifyClusterWithGlyphs,
  boundingBox,
  estimateReferenceXHeight,
  extractSettledClusterGroups,
  smoothClusterWithoutReplacement,
  type PendingStrokeEntry,
} from '../engine/calligraphy';
import { StylusOneEuroFilter } from '../engine/filters';
import { collectOrphanedHiddenClusterStrokeIds, HistoryStack } from '../engine/history';
import { appendLassoPoint, polygonContainsStroke, type Point2D } from '../engine/lasso';
import {
  clearPersonalLexiconStorage,
  isInPersonalLexicon,
  learnPersonalPhrase,
  loadPersonalLexicon,
  savePersonalLexicon,
} from '../engine/personalLexicon';
import { applyPressureCurve, predictNextFrame, VelocityPressureEstimator } from '../engine/prediction';
import { drawRibbonOnCanvas } from '../engine/ribbon';
import {
  buildGoogleInkPayload,
  detectMathExpression,
  findPreviousLineContext,
  rankInkCandidates,
} from '../engine/digitalInk';
import { isKnownLexiconWord } from '../engine/lexicon';
import { recognizeWithWebHandwriting } from '../engine/webHandwriting';
import {
  buildSmartNoteFromCluster,
  computeMedianNoteFontSize,
  drawSmartNoteOnCanvas,
  hitTestSmartNote,
  NOTE_FONT_OPTIONS,
  resolveNoteFontCss,
} from '../engine/smartNotes';
import {
  buildArrowPoints,
  buildEllipsePoints,
  buildLinePoints,
  buildRectPoints,
  hitTestStroke,
} from '../engine/shapes';
import { buildAiClusterPayload } from '../engine/aiBridge';
import {
  ERASER_SIZE_OPTIONS,
  splitPointsByCircle,
  splitStrokeByCapsule,
} from '../engine/eraser';
import type {
  AiClusterPayload,
  AiContextResult,
  BeautifyStrength,
  CanvasBackground,
  CanvasStroke,
  CanvasTool,
  DrawMode,
  EraserMode,
  NoteFontStyle,
  PressureCurveMode,
  RecognitionLang,
  SelectMode,
  SmartNote,
  StrokeLineStyle,
  StrokePoint,
  StrokeSemanticHint,
} from '../engine/types';

interface CanvasWorkspaceProps {
  strokes: CanvasStroke[];
  setStrokes: React.Dispatch<React.SetStateAction<CanvasStroke[]>>;
  smartNotes: SmartNote[];
  setSmartNotes: React.Dispatch<React.SetStateAction<SmartNote[]>>;
  noteStyle: NoteFontStyle;
  setNoteStyle: (style: NoteFontStyle) => void;
  showOriginalInk: boolean;
  setShowOriginalInk: (show: boolean) => void;
  background: CanvasBackground;
  setBackground: (bg: CanvasBackground) => void;
  backgroundImage?: string;
  setBackgroundImage?: (img: string | undefined) => void;
  mode: DrawMode;
  setMode: (mode: DrawMode) => void;
  strength: BeautifyStrength;
  setStrength: (strength: BeautifyStrength) => void;
  contextAiEnabled: boolean;
  setContextAiEnabled: (enabled: boolean) => void;
  settleDelayMs: number;
  setSettleDelayMs: (ms: number) => void;
  historyRef: React.MutableRefObject<HistoryStack>;
  onClusterPayload: (payload: AiClusterPayload) => void;
  onUpdateClusterPayload: (
    clusterId: number,
    aiResult?: AiContextResult,
    aiError?: string,
  ) => void;
  onLoadSample: () => void;
  docGeneration?: number;
  externalNotice?: string | null;
  onClearNotice?: () => void;
  notebookTitle?: string;
  pageIndex?: number;
  pageCount?: number;
  onPrevPage?: () => void;
  onNextPage?: () => void;
  onAddPage?: () => void;
  onOpenNotebooks?: () => void;
  hidden?: boolean;
}

interface SettleHighlight {
  bounds: [number, number, number, number];
  createdAtMs: number;
}

const QUICK_PEN_DARK = [
  XOURNAL_PEN_PRESETS_DARK[0],
  XOURNAL_PEN_PRESETS_DARK[3],
  XOURNAL_PEN_PRESETS_DARK[6],
  XOURNAL_PEN_PRESETS_DARK[9],
  XOURNAL_PEN_PRESETS_DARK[10],
  XOURNAL_PEN_PRESETS_DARK[11],
];

const QUICK_PEN_LIGHT = [
  XOURNAL_PEN_PRESETS_LIGHT[0],
  XOURNAL_PEN_PRESETS_LIGHT[2],
  XOURNAL_PEN_PRESETS_LIGHT[4],
  XOURNAL_PEN_PRESETS_LIGHT[7],
  XOURNAL_PEN_PRESETS_LIGHT[9],
  XOURNAL_PEN_PRESETS_LIGHT[11],
];

const QUICK_HIGHLIGHTER = [
  XOURNAL_HIGHLIGHTER_PRESETS[0],
  XOURNAL_HIGHLIGHTER_PRESETS[2],
  XOURNAL_HIGHLIGHTER_PRESETS[4],
  XOURNAL_HIGHLIGHTER_PRESETS[5],
  XOURNAL_HIGHLIGHTER_PRESETS[6],
  XOURNAL_HIGHLIGHTER_PRESETS[7],
];

const PEN_WIDTH_OPTIONS = [
  { label: 'XS', title: 'Extra sottile', w: 1.6 },
  { label: 'S', title: 'Sottile', w: 2.3 },
  { label: 'M', title: 'Medio', w: 3.2 },
  { label: 'L', title: 'Largo', w: 4.5 },
  { label: 'XL', title: 'Extra largo', w: 6.4 },
];

const STRENGTH_OPTIONS: Array<{ id: BeautifyStrength; label: string; title: string }> = [
  { id: 'weak', label: 'Debole', title: 'Tuo tratto naturale: leggero riordino e curva fluida' },
  { id: 'strong', label: 'Forte', title: 'Appunti ordinati: riconoscimento Google Digital Ink in bella scrittura leggibile' },
];

const TOOL_LABELS: Record<CanvasTool, string> = {
  pen: 'Penna',
  highlighter: 'Evidenziatore',
  text: 'Testo rapido',
  eraser: 'Gomma',
  select: 'Selezione',
  line: 'Linea',
  arrow: 'Freccia',
  rect: 'Rettangolo',
  ellipse: 'Cerchio',
  pan: 'Sposta foglio',
};

const STRENGTH_LABELS: Record<BeautifyStrength, string> = {
  weak: 'Debole',
  strong: 'Forte',
};

const SHAPE_TOOLS = new Set<CanvasTool>(['line', 'arrow', 'rect', 'ellipse']);

function buildShape(
  tool: CanvasTool,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  tS: number,
  constrain: boolean,
): StrokePoint[] {
  let tx = x1;
  let ty = y1;
  if (constrain) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    if (tool === 'line' || tool === 'arrow') {
      const len = Math.hypot(dx, dy);
      const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12);
      tx = x0 + Math.cos(angle) * len;
      ty = y0 + Math.sin(angle) * len;
    } else if (tool === 'rect' || tool === 'ellipse') {
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      tx = x0 + (dx >= 0 ? side : -side);
      ty = y0 + (dy >= 0 ? side : -side);
    }
  }
  switch (tool) {
    case 'line':
      return buildLinePoints(x0, y0, tx, ty, tS);
    case 'arrow':
      return buildArrowPoints(x0, y0, tx, ty, tS);
    case 'rect':
      return buildRectPoints(x0, y0, tx, ty, tS);
    case 'ellipse':
      return buildEllipsePoints(x0, y0, tx, ty, tS);
    default:
      return [];
  }
}

const SNAPSHOT_PALETTE = [
  '#1d4ed8',
  '#b91c1c',
  '#047857',
  '#7c3aed',
  '#b45309',
  '#0f766e',
];

function renderClusterContextSnapshot(
  strokes: Array<{ id: number; points: StrokePoint[] }>,
): {
  imageBase64: string;
  strokesMeta: Array<{
    id: number;
    bounds: { min_x: number; min_y: number; max_x: number; max_y: number };
    point_count: number;
    order: number;
    duration_ms: number;
    closed: boolean;
    start_x: number;
    start_y: number;
    end_x: number;
    end_y: number;
  }>;
  indexToId: Map<number, number>;
} | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes) {
    const [bx0, by0, bx1, by1] = boundingBox(s.points);
    minX = Math.min(minX, bx0);
    minY = Math.min(minY, by0);
    maxX = Math.max(maxX, bx1);
    maxY = Math.max(maxY, by1);
  }
  if (!Number.isFinite(minX)) return null;

  const spanX = Math.max(maxX - minX, 24);
  const spanY = Math.max(maxY - minY, 24);
  const padX = 40;
  const padTop = 30;
  const dividerGap = 32;
  const padBot = 40;
  const maxDim = 1200;
  const scale = Math.min((maxDim - padX * 2) / spanX, (300 - padTop) / spanY, 4.0);
  const stripH = Math.max(Math.round(spanY * scale), 68);
  const width = Math.max(Math.round(spanX * scale + padX * 2), 300);
  const strip2Top = padTop + stripH + dividerGap;
  const height = Math.max(strip2Top + stripH + padBot, 290);

  const offscreen = document.createElement('canvas');
  offscreen.width = width;
  offscreen.height = height;
  const ctx = offscreen.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  const drawSnapshotStroke = (pts: readonly StrokePoint[], topOffset: number) => {
    const [bx0, by0, bx1, by1] = boundingBox(pts);
    const isTinyDot = bx1 - bx0 < 1.2 && by1 - by0 < 1.2;
    if (isTinyDot) {
      const px = padX + (0.5 * (bx0 + bx1) - minX) * scale;
      const py = topOffset + (0.5 * (by0 + by1) - minY) * scale;
      ctx.beginPath();
      ctx.arc(px, py, 2.6, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.beginPath();
    const mapX = (x: number) => padX + (x - minX) * scale;
    const mapY = (y: number) => topOffset + (y - minY) * scale;
    ctx.moveTo(mapX(pts[0].x), mapY(pts[0].y));
    if (pts.length >= 4) {
      for (let i = 1; i < pts.length - 1; i++) {
        const cx = mapX(pts[i].x);
        const cy = mapY(pts[i].y);
        const nx = 0.5 * (cx + mapX(pts[i + 1].x));
        const ny = 0.5 * (cy + mapY(pts[i + 1].y));
        ctx.quadraticCurveTo(cx, cy, nx, ny);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(mapX(last.x), mapY(last.y));
    } else {
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(mapX(pts[i].x), mapY(pts[i].y));
      }
    }
    ctx.stroke();
  };

  // Top strip: pure clean monochrome ink with zero labels for accurate OCR
  for (const s of strokes) {
    ctx.save();
    ctx.strokeStyle = '#111827';
    ctx.fillStyle = '#111827';
    ctx.lineWidth = 3.0;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    drawSnapshotStroke(s.points, padTop);
    ctx.restore();
  }

  // Subtle horizontal divider between clean top strip and labeled bottom strip
  ctx.save();
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 4]);
  const sepY = padTop + stripH + Math.floor(dividerGap * 0.5);
  ctx.beginPath();
  ctx.moveTo(12, sepY);
  ctx.lineTo(width - 12, sepY);
  ctx.stroke();
  ctx.restore();

  // Bottom strip: aligned color-coded strokes numbered cleanly 1..N
  const indexToId = new Map<number, number>();
  const strokesMeta = strokes.map((s, idx) => {
    const shortIdx = idx + 1;
    indexToId.set(shortIdx, s.id);
    const [bx0, by0, bx1, by1] = boundingBox(s.points);
    const strokeColor = SNAPSHOT_PALETTE[idx % SNAPSHOT_PALETTE.length];

    ctx.save();
    ctx.strokeStyle = strokeColor;
    ctx.fillStyle = strokeColor;
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    drawSnapshotStroke(s.points, strip2Top);

    ctx.font = 'bold 12px monospace';
    ctx.lineWidth = 3.2;
    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = strokeColor;
    const lx = Math.max(6, Math.min(width - 20, padX + (0.5 * (bx0 + bx1) - minX) * scale - 4));
    const ly = Math.min(height - 6, strip2Top + (by1 - minY) * scale + 14 + (idx % 2) * 12);
    const label = String(shortIdx);
    ctx.strokeText(label, lx, ly);
    ctx.fillText(label, lx, ly);
    ctx.restore();

    const firstPt = s.points[0];
    const lastPt = s.points[s.points.length - 1];
    const diag = Math.max(Math.hypot(bx1 - bx0, by1 - by0), 1);
    const closed = s.points.length >= 4 && Math.hypot(lastPt.x - firstPt.x, lastPt.y - firstPt.y) / diag <= 0.34;
    const durationMs = Math.max(0, Math.round((lastPt.t_s - firstPt.t_s) * 1000));

    return {
      id: shortIdx,
      bounds: {
        min_x: ((bx0 - minX) / spanX) * 1000,
        min_y: ((by0 - minY) / spanY) * 1000,
        max_x: ((bx1 - minX) / spanX) * 1000,
        max_y: ((by1 - minY) / spanY) * 1000,
      },
      point_count: s.points.length,
      order: shortIdx,
      duration_ms: durationMs,
      closed,
      start_x: ((firstPt.x - minX) / spanX) * 1000,
      start_y: ((firstPt.y - minY) / spanY) * 1000,
      end_x: ((lastPt.x - minX) / spanX) * 1000,
      end_y: ((lastPt.y - minY) / spanY) * 1000,
    };
  });

  return {
    imageBase64: offscreen.toDataURL('image/png'),
    strokesMeta,
    indexToId,
  };
}

export const CanvasWorkspace: React.FC<CanvasWorkspaceProps> = ({
  strokes,
  setStrokes,
  smartNotes,
  setSmartNotes,
  noteStyle,
  setNoteStyle,
  showOriginalInk,
  setShowOriginalInk,
  background,
  setBackground,
  backgroundImage,
  setBackgroundImage,
  mode,
  setMode,
  strength,
  setStrength,
  contextAiEnabled,
  setContextAiEnabled,
  settleDelayMs,
  setSettleDelayMs,
  historyRef,
  onClusterPayload,
  onUpdateClusterPayload,
  onLoadSample,
  docGeneration = 0,
  externalNotice,
  onClearNotice,
  notebookTitle,
  pageIndex = 0,
  pageCount = 1,
  onPrevPage,
  onNextPage,
  onAddPage,
  onOpenNotebooks,
  hidden = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [tool, setTool] = useState<CanvasTool>('pen');
  const [selectMode, setSelectMode] = useState<SelectMode>('rect');
  const [eraserMode, setEraserMode] = useState<EraserMode>(() => {
    try {
      const saved = window.localStorage.getItem('caligraph.eraserMode');
      if (saved === 'stroke' || saved === 'precision') return saved;
    } catch {
      // Ignore storage failures
    }
    return 'stroke';
  });
  const [eraserRadius, setEraserRadius] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('caligraph.eraserRadius'));
      if ([8, 16, 26, 40].includes(saved)) return saved;
    } catch {
      // Ignore storage failures
    }
    return 16;
  });
  const [recognitionLang, setRecognitionLang] = useState<RecognitionLang>(() => {
    try {
      const saved = window.localStorage.getItem('caligraph.recognitionLang');
      if (saved === 'it' || saved === 'en') return saved;
    } catch {
      // Ignore storage failures
    }
    return 'it';
  });
  const [personalLexicon, setPersonalLexicon] = useState<Set<string>>(() =>
    loadPersonalLexicon(),
  );
  const [inkColor, setInkColor] = useState<string>(
    background === 'dark' ? '#f4f4f5' : '#18181b',
  );
  const [highlighterColor, setHighlighterColor] = useState<string>('#fde047');
  const [highlighterWidth, setHighlighterWidth] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('caligraph.highlighterWidth'));
      if ([14, 22, 30, 40].includes(saved)) return saved;
    } catch {
      // Ignore storage failures
    }
    return 22;
  });
  const [highlighterOpacity, setHighlighterOpacity] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('caligraph.highlighterOpacity'));
      if (Number.isFinite(saved) && saved >= 0.18 && saved <= 0.65) return saved;
    } catch {
      // Ignore storage failures
    }
    return 0.4;
  });
  const [penLineStyle, setPenLineStyle] = useState<StrokeLineStyle>(() => {
    try {
      const saved = window.localStorage.getItem('caligraph.penLineStyle');
      if (saved === 'solid' || saved === 'dashed' || saved === 'dotted') return saved;
    } catch {
      // Ignore storage failures
    }
    return 'solid';
  });
  const [recentColors, setRecentColors] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('caligraph.recentColors');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter((c): c is string => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c)).slice(0, 6);
        }
      }
    } catch {
      // Ignore storage failures
    }
    return [];
  });
  const [colorPickerOpen, setColorPickerOpen] = useState<boolean>(false);
  const colorPickerRef = useRef<HTMLDivElement | null>(null);
  const [baseWidth, setBaseWidth] = useState<number>(3.2);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [historyTick, setHistoryTick] = useState<number>(0);
  const [isSpaceDown, setIsSpaceDown] = useState<boolean>(false);
  const [contextStatus, setContextStatus] = useState<string | null>(null);
  const [editableCluster, setEditableCluster] = useState<{ clusterId: number; text: string } | null>(null);
  const [editingWord, setEditingWord] = useState<boolean>(false);
  const [editDraft, setEditDraft] = useState<string>('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState<number | null>(null);
  const [editingNoteId, setEditingNoteId] = useState<number | null>(null);
  const [editingNoteDraft, setEditingNoteDraft] = useState<string>('');
  const [editingNotePos, setEditingNotePos] = useState<{ x: number; y: number; fontSize: number }>({
    x: 0,
    y: 0,
    fontSize: 24,
  });
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const settingsRef = useRef<HTMLDivElement | null>(null);
  const [pointerProfile, setPointerProfile] = useState<PointerProfileMode>(() => {
    try {
      const saved = window.localStorage.getItem('caligraph.pointerProfile');
      if (saved === 'mouse' || saved === 'tablet' || saved === 'auto') return saved;
    } catch {
      // Ignore storage failures
    }
    return 'auto';
  });
  const [detectedPointerKind, setDetectedPointerKind] = useState<ActivePointerKind>('mouse');
  const [cursorTouchHidden, setCursorTouchHidden] = useState<boolean>(false);
  const [pressureCurve, setPressureCurve] = useState<PressureCurveMode>(() => {
    try {
      const saved = window.localStorage.getItem('caligraph.pressureCurve');
      if (saved === 'soft' || saved === 'normal' || saved === 'firm') return saved;
    } catch {
      // Ignore storage failures
    }
    return 'normal';
  });
  const [newTextPos, setNewTextPos] = useState<{
    sx: number;
    sy: number;
    wx: number;
    wy: number;
  } | null>(null);
  const [newTextDraft, setNewTextDraft] = useState<string>('');
  const newTextInputRef = useRef<HTMLInputElement | null>(null);
  const newTextCommittedRef = useRef<boolean>(false);
  const pressureCurveRef = useRef<PressureCurveMode>(pressureCurve);
  pressureCurveRef.current = pressureCurve;
  const cursorRootRef = useRef<HTMLDivElement | null>(null);
  const cursorPressureGroupRef = useRef<SVGGElement | null>(null);
  const cursorNibBodyRef = useRef<SVGGElement | null>(null);
  const cursorVisibleRef = useRef<boolean>(false);
  const cursorPressedRef = useRef<boolean>(false);
  const cursorPressureRef = useRef<number>(0.5);
  const cursorLastClientRef = useRef<{ x: number; y: number } | null>(null);
  const pointerProfileRef = useRef<PointerProfileMode>(pointerProfile);
  pointerProfileRef.current = pointerProfile;
  const detectedPointerKindRef = useRef<ActivePointerKind>(detectedPointerKind);
  detectedPointerKindRef.current = detectedPointerKind;
  const effectivePointerKind: ActivePointerKind =
    pointerProfile === 'auto' ? detectedPointerKind : pointerProfile;
  const isSpaceDownRef = useRef<boolean>(isSpaceDown);
  isSpaceDownRef.current = isSpaceDown;
  const usesCustomCursor = !isSpaceDown && tool !== 'pan' && tool !== 'select' && tool !== 'text';

  const handlePressureCurveChange = useCallback((next: PressureCurveMode) => {
    setPressureCurve(next);
    try {
      window.localStorage.setItem('caligraph.pressureCurve', next);
    } catch {
      // Ignore storage failures
    }
  }, []);

  const handlePointerProfileChange = useCallback((next: PointerProfileMode) => {
    setPointerProfile(next);
    if (next !== 'auto') setCursorTouchHidden(false);
    try {
      window.localStorage.setItem('caligraph.pointerProfile', next);
    } catch {
      // Ignore storage failures
    }
  }, []);

  const syncCustomCursor = useCallback(
    (
      clientX: number | null,
      clientY: number | null,
      pointerType: string | undefined,
      isPressed: boolean,
      pressure: number | undefined,
      visible: boolean,
    ) => {
      const profile = pointerProfileRef.current;
      let nextKind = detectedPointerKindRef.current;
      let hideForTouch = false;

      if (pointerType === 'pen') {
        if (nextKind !== 'tablet') {
          nextKind = 'tablet';
          detectedPointerKindRef.current = 'tablet';
          setDetectedPointerKind('tablet');
        }
        setCursorTouchHidden((prev) => (prev ? false : prev));
      } else if (pointerType === 'mouse') {
        if (nextKind !== 'mouse') {
          nextKind = 'mouse';
          detectedPointerKindRef.current = 'mouse';
          setDetectedPointerKind('mouse');
        }
        setCursorTouchHidden((prev) => (prev ? false : prev));
      } else if (pointerType === 'touch' && profile === 'auto') {
        hideForTouch = true;
        setCursorTouchHidden((prev) => (prev ? prev : true));
      }

      const activeKind: ActivePointerKind = profile === 'auto' ? nextKind : profile;
      const shouldShow =
        visible &&
        !hideForTouch &&
        !isSpaceDownRef.current &&
        toolRef.current !== 'pan' &&
        toolRef.current !== 'select' &&
        toolRef.current !== 'text' &&
        !isPanningRef.current;

      cursorVisibleRef.current = shouldShow;
      cursorPressedRef.current = isPressed;
      if (typeof pressure === 'number' && Number.isFinite(pressure) && pressure > 0) {
        cursorPressureRef.current = pressure;
      }

      const node = cursorRootRef.current;
      if (!node) return;

      if (!shouldShow) {
        node.style.opacity = '0';
        return;
      }

      const targetX = clientX ?? cursorLastClientRef.current?.x ?? null;
      const targetY = clientY ?? cursorLastClientRef.current?.y ?? null;
      if (targetX === null || targetY === null) {
        node.style.opacity = '0';
        return;
      }
      cursorLastClientRef.current = { x: targetX, y: targetY };

      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const lx = targetX - rect.left;
      const ly = targetY - rect.top;
      node.style.transform = `translate3d(${lx}px, ${ly}px, 0)`;
      node.style.opacity = '1';

      if (cursorPressureGroupRef.current) {
        const pNorm = applyPressureCurve(
          Math.max(0.15, Math.min(1, cursorPressureRef.current)),
          pressureCurveRef.current,
        );
        const scale = activeKind === 'tablet'
          ? isPressed
            ? 0.72 + pNorm * 0.92
            : 1
          : isPressed
            ? 0.86
            : 1;
        cursorPressureGroupRef.current.setAttribute('transform', `scale(${scale.toFixed(3)})`);
      }
      if (cursorNibBodyRef.current) {
        cursorNibBodyRef.current.style.opacity = isPressed ? '0.28' : '0.96';
      }
    },
    [],
  );

  // Hide custom cursor when switching to Space-pan or select/pan tools, or update when profile changes
  useEffect(() => {
    const node = cursorRootRef.current;
    if (!node) return;
    if (!usesCustomCursor || cursorTouchHidden) {
      node.style.opacity = '0';
    } else if (cursorVisibleRef.current && cursorLastClientRef.current) {
      syncCustomCursor(
        cursorLastClientRef.current.x,
        cursorLastClientRef.current.y,
        undefined,
        cursorPressedRef.current,
        cursorPressureRef.current,
        true,
      );
    }
  }, [cursorTouchHidden, effectivePointerKind, syncCustomCursor, usesCustomCursor]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        setSettingsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSettingsOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [settingsOpen]);

  useEffect(() => {
    if (!colorPickerOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (colorPickerRef.current && !colorPickerRef.current.contains(e.target as Node)) {
        setColorPickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setColorPickerOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [colorPickerOpen]);

  const handleHighlighterWidthChange = useCallback((w: number) => {
    setHighlighterWidth(w);
    try {
      window.localStorage.setItem('caligraph.highlighterWidth', String(w));
    } catch {
      // Ignore storage failures
    }
  }, []);

  const handleEraserModeChange = useCallback((nextMode: EraserMode) => {
    setEraserMode(nextMode);
    try {
      window.localStorage.setItem('caligraph.eraserMode', nextMode);
    } catch {
      // Ignore storage failures
    }
  }, []);

  const handleEraserRadiusChange = useCallback((radius: number) => {
    setEraserRadius(radius);
    try {
      window.localStorage.setItem('caligraph.eraserRadius', String(radius));
    } catch {
      // Ignore storage failures
    }
  }, []);

  const handleHighlighterOpacityChange = useCallback((op: number) => {
    const clamped = Math.max(0.18, Math.min(0.65, op));
    setHighlighterOpacity(clamped);
    try {
      window.localStorage.setItem('caligraph.highlighterOpacity', String(clamped));
    } catch {
      // Ignore storage failures
    }
  }, []);

  const handlePenLineStyleChange = useCallback((style: StrokeLineStyle) => {
    setPenLineStyle(style);
    try {
      window.localStorage.setItem('caligraph.penLineStyle', style);
    } catch {
      // Ignore storage failures
    }
  }, []);

  // Refs for zero-allocation 144Hz pointer & animation loop
  const strokesRef = useRef<CanvasStroke[]>(strokes);
  strokesRef.current = strokes;
  const smartNotesRef = useRef<SmartNote[]>(smartNotes);
  smartNotesRef.current = smartNotes;
  const noteStyleRef = useRef<NoteFontStyle>(noteStyle);
  noteStyleRef.current = noteStyle;
  const showOriginalInkRef = useRef<boolean>(showOriginalInk);
  showOriginalInkRef.current = showOriginalInk;
  const selectedNoteIdRef = useRef<number | null>(selectedNoteId);
  selectedNoteIdRef.current = selectedNoteId;
  const dragNoteRef = useRef<{ noteId: number; lastX: number; lastY: number } | null>(null);
  const nextNoteIdRef = useRef<number>(10000);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(pan);
  panRef.current = pan;
  const bgRef = useRef(background);
  bgRef.current = background;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const strengthRef = useRef(strength);
  strengthRef.current = strength;
  const contextAiRef = useRef(contextAiEnabled);
  contextAiRef.current = contextAiEnabled;
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const inkRef = useRef(inkColor);
  inkRef.current = inkColor;
  const highlighterRef = useRef(highlighterColor);
  highlighterRef.current = highlighterColor;
  const highlighterWidthRef = useRef(highlighterWidth);
  highlighterWidthRef.current = highlighterWidth;
  const highlighterOpacityRef = useRef(highlighterOpacity);
  highlighterOpacityRef.current = highlighterOpacity;
  const penLineStyleRef = useRef<StrokeLineStyle>(penLineStyle);
  penLineStyleRef.current = penLineStyle;
  const hlSnappedRef = useRef<boolean>(false);
  const widthRef = useRef(baseWidth);
  widthRef.current = baseWidth;
  const settleDelayRef = useRef(settleDelayMs);
  settleDelayRef.current = settleDelayMs;
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;

  const upsertSmartNote = useCallback(
    (
      clusterId: number,
      text: string,
      clusterStrokes: ReadonlyArray<{ id: number; points: readonly StrokePoint[] }>,
      refXHeight?: number,
      isMath = false,
      preferredColor?: string,
    ) => {
      const firstId = clusterStrokes[0]?.id;
      const strokeMatch =
        firstId !== undefined ? strokesRef.current.find((s) => s.id === firstId) : undefined;
      const color = preferredColor ?? strokeMatch?.color ?? inkRef.current;
      const assignedId = nextNoteIdRef.current++;
      setSmartNotes((prev) => {
        const pageAnchorFontSize = isMath ? undefined : computeMedianNoteFontSize(prev, clusterId);
        const built = buildSmartNoteFromCluster(
          assignedId,
          clusterId,
          text,
          clusterStrokes,
          color,
          refXHeight,
          isMath,
          pageAnchorFontSize,
        );
        if (!built) return prev;
        const existingIdx = prev.findIndex((n) => n.clusterId === clusterId);
        if (existingIdx >= 0) {
          const updated = [...prev];
          updated[existingIdx] = { ...built, id: prev[existingIdx].id };
          return updated;
        }
        return [...prev, built];
      });
      dirtyRef.current = true;
      scheduleRenderRef.current();
    },
    [setSmartNotes],
  );

  const activePointsRef = useRef<StrokePoint[]>([]);
  const activeRawPointsRef = useRef<StrokePoint[]>([]);
  const isDrawingRef = useRef<boolean>(false);
  const isErasingRef = useRef<boolean>(false);
  const erasedIdsRef = useRef<Set<number>>(new Set());
  const precisionOriginalRemovedRef = useRef<Set<number>>(new Set());
  const precisionAddedIdsRef = useRef<Set<number>>(new Set());
  const lastEraserPosRef = useRef<Point2D | null>(null);
  const eraserModeRef = useRef<EraserMode>(eraserMode);
  eraserModeRef.current = eraserMode;
  const eraserRadiusRef = useRef<number>(eraserRadius);
  eraserRadiusRef.current = eraserRadius;
  const shapeDragRef = useRef<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    constrain: boolean;
  } | null>(null);
  const selectedIdsRef = useRef<number[]>(selectedIds);
  selectedIdsRef.current = selectedIds;
  const selectModeRef = useRef<SelectMode>(selectMode);
  selectModeRef.current = selectMode;
  const recognitionLangRef = useRef<RecognitionLang>(recognitionLang);
  recognitionLangRef.current = recognitionLang;
  const personalLexiconRef = useRef<Set<string>>(personalLexicon);
  personalLexiconRef.current = personalLexicon;
  const bgImageElRef = useRef<HTMLImageElement | null>(null);
  const editingNoteCancelledRef = useRef<boolean>(false);
  const selectMarqueeRef = useRef<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    lasso?: Point2D[];
  } | null>(null);
  const moveSelectionRef = useRef<{
    lastX: number;
    lastY: number;
    totalDx: number;
    totalDy: number;
  } | null>(null);
  const isPanningRef = useRef<boolean>(false);
  const lastPanPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const activeUsedSyntheticRef = useRef<boolean>(false);
  const lastRawWorldRef = useRef<{ x: number; y: number } | null>(null);
  const filterRef = useRef<StylusOneEuroFilter>(new StylusOneEuroFilter(3.4, 0.045));
  const pressureEstRef = useRef<VelocityPressureEstimator>(new VelocityPressureEstimator());
  const startTimeRef = useRef<number>(performance.now());
  const lastSampleTsRef = useRef<number>(0);
  const nextStrokeIdRef = useRef<number>(100);
  const nextClusterIdRef = useRef<number>(10);
  const pendingClustersRef = useRef<Map<number, PendingStrokeEntry>>(new Map());
  const clusterAiResultsRef = useRef<Map<number, AiContextResult>>(new Map());
  const clusterAlternativesRef = useRef<Map<number, string[]>>(new Map());
  const sessionEpochRef = useRef<number>(0);
  const activeAbortControllersRef = useRef<Set<AbortController>>(new Set());
  const inFlightClusterIdsRef = useRef<Set<number>>(new Set());
  const isMountedRef = useRef<boolean>(true);
  const clusterTimerRef = useRef<number | null>(null);
  const scheduleClusterCheckRef = useRef<() => void>(() => {});
  const latestAiRequestClusterIdRef = useRef<number | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const lastPenActivityMsRef = useRef<number>(0);
  const highlightsRef = useRef<SettleHighlight[]>([]);
  const staticCacheCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const staticCacheDirtyRef = useRef<boolean>(true);
  const dirtyRef = useRef<boolean>(true);
  const scheduleRenderRef = useRef<() => void>(() => {});
  const markDirty = useCallback(() => {
    staticCacheDirtyRef.current = true;
    dirtyRef.current = true;
    scheduleRenderRef.current();
  }, []);
  const markOverlayDirty = useCallback(() => {
    dirtyRef.current = true;
    scheduleRenderRef.current();
  }, []);

  const handleRecognitionLangChange = useCallback((lang: RecognitionLang) => {
    setRecognitionLang(lang);
    try {
      window.localStorage.setItem('caligraph.recognitionLang', lang);
    } catch {
      // Ignore storage failures
    }
  }, []);

  const handleClearPersonalLexicon = useCallback(() => {
    setPersonalLexicon(new Set());
    clearPersonalLexiconStorage();
  }, []);

  const handleAttachBackgroundImage = useCallback(
    (file: File) => {
      if (!setBackgroundImage) return;
      const objUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = 1400;
          const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
          const w = Math.max(1, Math.round(img.naturalWidth * scale));
          const h = Math.max(1, Math.round(img.naturalHeight * scale));
          const off = document.createElement('canvas');
          off.width = w;
          off.height = h;
          const ctx = off.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, w, h);
            const dataUrl = off.toDataURL('image/jpeg', 0.78);
            setBackgroundImage(dataUrl);
          }
        } finally {
          URL.revokeObjectURL(objUrl);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
      };
      img.src = objUrl;
    },
    [setBackgroundImage],
  );

  useEffect(() => {
    if (!backgroundImage) {
      bgImageElRef.current = null;
      markDirty();
      return;
    }
    const img = new Image();
    img.onload = () => {
      bgImageElRef.current = img;
      markDirty();
    };
    img.src = backgroundImage;
    return () => {
      img.onload = null;
    };
  }, [backgroundImage, markDirty]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const abortInFlightAiAndResetQueue = useCallback(() => {
    sessionEpochRef.current += 1;
    for (const controller of activeAbortControllersRef.current) {
      controller.abort();
    }
    activeAbortControllersRef.current.clear();
    inFlightClusterIdsRef.current.clear();
    if (clusterTimerRef.current !== null) {
      window.clearTimeout(clusterTimerRef.current);
      clusterTimerRef.current = null;
    }
    latestAiRequestClusterIdRef.current = null;
    pendingClustersRef.current.clear();
    clusterAiResultsRef.current.clear();
    clusterAlternativesRef.current.clear();
    setContextStatus(null);
    setEditableCluster(null);
    setEditingWord(false);
  }, []);

  const computePageRefXHeight = useCallback((excludeIds?: Set<number>): number | undefined => {
    const userCalligraphy = strokesRef.current.filter(
      (s) =>
        !s.deleted &&
        !s.autoSpawned &&
        s.mode === 'calligraphy' &&
        s.tool !== 'highlighter' &&
        // Exclude the large display math demo ("f(x)=∫e", clusterId 1) so it never inflates user words
        s.clusterId !== 1 &&
        (s.rawPoints.length >= 2 || s.displayPoints.length >= 2),
    );
    const others = excludeIds
      ? userCalligraphy.filter((s) => !excludeIds.has(s.id))
      : userCalligraphy;
    if (others.length < 3) return undefined;
    return estimateReferenceXHeight(
      others.map((s) => ({
        points: s.rawPoints.length >= 2 ? s.rawPoints : s.displayPoints,
        semanticHint: s.semanticHint,
      })),
    );
  }, []);

  const requestClusterAiCorrection = useCallback(
    (
      clusterId: number,
      input: Array<{ id: number; points: StrokePoint[] }>,
      targetStrength: BeautifyStrength,
      refXHeight?: number,
    ) => {
      if (input.length === 0 || inFlightClusterIdsRef.current.has(clusterId)) return;
      const requestEpoch = sessionEpochRef.current;
      inFlightClusterIdsRef.current.add(clusterId);
      latestAiRequestClusterIdRef.current = clusterId;
      setContextStatus('Riconoscimento testo...');
      const controller = new AbortController();
      activeAbortControllersRef.current.add(controller);
      const timeoutId = window.setTimeout(() => controller.abort(), 16000);

      const applyResolvedAiResult = (remappedResult: AiContextResult, engineLabel?: string) => {
        if (!isMountedRef.current || requestEpoch !== sessionEpochRef.current) return;
        clusterAiResultsRef.current.set(clusterId, remappedResult);
        onUpdateClusterPayload(clusterId, remappedResult);

        const hasAutoSpawned = strokesRef.current.some(
          (s) => s.autoSpawned && s.clusterId === clusterId,
        );
        if (hasAutoSpawned) {
          setStrokes((prev) => prev.filter((s) => !(s.autoSpawned && s.clusterId === clusterId)));
          markDirty();
        }

        if (latestAiRequestClusterIdRef.current === clusterId) {
          const fixedCount = remappedResult.stroke_corrections.filter(
            (c) => c.oversized_or_misplaced,
          ).length;
          if (remappedResult.recognized_text) {
            setEditableCluster({
              clusterId,
              text: remappedResult.recognized_text,
            });
            setEditingWord(false);
            setContextStatus(
              fixedCount > 0
                ? `Contesto: "${remappedResult.recognized_text}" · ${fixedCount} correzioni`
                : engineLabel
                  ? `${engineLabel}: "${remappedResult.recognized_text}"`
                  : `Contesto: "${remappedResult.recognized_text}"`,
            );
          } else {
            setEditableCluster(null);
            setContextStatus(null);
          }
        }
        if (
          strengthRef.current === 'strong' &&
          remappedResult.recognized_text &&
          remappedResult.context_type !== 'diagram'
        ) {
          const sourceForNote = strokesRef.current
            .filter(
              (s) =>
                !s.deleted &&
                !s.autoSpawned &&
                s.clusterId === clusterId &&
                s.mode === 'calligraphy' &&
                s.tool !== 'highlighter' &&
                s.rawPoints.length >= 2,
            )
            .map((s) => ({ id: s.id, points: s.rawPoints }));
          if (sourceForNote.length > 0) {
            upsertSmartNote(
              clusterId,
              remappedResult.recognized_text,
              sourceForNote,
              refXHeight,
              remappedResult.context_type === 'math',
            );
          }
        }
      };

      const runPipeline = async () => {
        // 1) Primary fast engine: free Google Digital Ink on real (x, y, t) strokes
        //    enhanced with same-line pre_context and local IT/EN lexicon reranking
        const clusterBounds = boundingBox(input.flatMap((s) => s.points));
        const preContext = Number.isFinite(clusterBounds[0])
          ? findPreviousLineContext(smartNotesRef.current, clusterId, clusterBounds)
          : '';
        const inkPayload = buildGoogleInkPayload(
          input,
          recognitionLangRef.current,
          preContext || undefined,
        );
        if (inkPayload) {
          try {
            const inkRes = await fetch('/api/ink-recognize', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: controller.signal,
              body: JSON.stringify(inkPayload),
            });
            if (inkRes.ok) {
              const inkJson = (await inkRes.json()) as {
                text?: string;
                candidates?: string[];
                elapsed_ms?: number;
              };
              const isKnownWithPersonal = (w: string) =>
                isKnownLexiconWord(w) || isInPersonalLexicon(personalLexiconRef.current, w);
              const ranked = rankInkCandidates(
                Array.isArray(inkJson.candidates) && inkJson.candidates.length > 0
                  ? inkJson.candidates
                  : inkJson.text
                    ? [inkJson.text]
                    : [],
                input,
                isKnownWithPersonal,
              );
              if (ranked) {
                if (ranked.isDiagram) {
                  clusterAlternativesRef.current.delete(clusterId);
                  applyResolvedAiResult({
                    cluster_id: clusterId,
                    recognized_text: '',
                    context_type: 'diagram',
                    notes: 'Tratto geometrico o separatore mantenuto.',
                    words: [],
                    stroke_corrections: [],
                  });
                  return;
                }
                if (ranked.text) {
                  if (ranked.alternatives.length > 0) {
                    clusterAlternativesRef.current.set(clusterId, ranked.alternatives);
                  } else {
                    clusterAlternativesRef.current.delete(clusterId);
                  }
                  applyResolvedAiResult(
                    {
                      cluster_id: clusterId,
                      recognized_text: ranked.text,
                      context_type: ranked.isMath ? 'math' : 'word',
                      notes: `Riconoscimento tratti digitali (${Math.round(inkJson.elapsed_ms ?? 0)} ms)`,
                      words: [
                        {
                          text: ranked.text,
                          stroke_ids: input.map((s) => s.id),
                          is_diagram: false,
                        },
                      ],
                      stroke_corrections: [],
                    },
                    'Riconosciuto',
                  );
                  return;
                }
              }
            }
          } catch (inkErr) {
            if (inkErr instanceof Error && inkErr.name === 'AbortError') {
              throw inkErr;
            }
            // Fall through smoothly to Gemini Vision fallback
          }
        }

        // 2) Secondary fallback: Gemini Vision multimodal recognition
        const snapshot = renderClusterContextSnapshot(input);
        if (!snapshot) {
          throw new Error('Impossibile acquisire lo snapshot del cluster.');
        }
        const inputKind = activeUsedSyntheticRef.current ? 'mouse' : 'stylus';
        const webHint = await recognizeWithWebHandwriting(input, inputKind);
        const res = await fetch('/api/context-correct', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            cluster_id: clusterId,
            strength: targetStrength,
            image_base64: snapshot.imageBase64,
            strokes: snapshot.strokesMeta,
            ...(webHint ? { web_hint: webHint } : {}),
          }),
        });
        const aiResult = (await res.json()) as AiContextResult & { error?: string };
        if (!res.ok) {
          throw new Error(aiResult.error || `Errore ${res.status}`);
        }
        const mappedCorrections = (aiResult.stroke_corrections ?? []).map((c) => {
          const cleanGlyph = (c.glyph ?? '').trim();
          return {
            ...c,
            id: snapshot.indexToId.get(c.id) ?? c.id,
            glyph: cleanGlyph.length === 1 ? cleanGlyph : '',
          };
        });
        const mappedWords = (aiResult.words ?? []).map((w) => ({
          text: (w.text ?? '').trim(),
          stroke_ids: (w.stroke_ids ?? []).map((sid) => snapshot.indexToId.get(sid) ?? sid),
          is_diagram: Boolean(w.is_diagram),
        }));
        applyResolvedAiResult({
          ...aiResult,
          words: mappedWords,
          stroke_corrections: mappedCorrections,
        });
      };

      void runPipeline()
        .catch((err: unknown) => {
          if (!isMountedRef.current || requestEpoch !== sessionEpochRef.current) return;
          const isAbort = err instanceof Error && err.name === 'AbortError';
          const msg = isAbort
            ? 'Timeout riconoscimento (16s)'
            : err instanceof Error
              ? err.message
              : 'Errore riconoscimento';
          onUpdateClusterPayload(clusterId, undefined, msg);

          // Never silently overwrite real handwriting with unreliable local guesses
          // when both online engines fail or time out.
          if (latestAiRequestClusterIdRef.current === clusterId) {
            setEditableCluster(null);
            setContextStatus(
              isAbort
                ? 'Riconoscimento lento — tratto mantenuto'
                : 'Riconoscimento AI non disponibile — tratto mantenuto',
            );
          }
        })
        .finally(() => {
          window.clearTimeout(timeoutId);
          activeAbortControllersRef.current.delete(controller);
          inFlightClusterIdsRef.current.delete(clusterId);
        });
    },
    [markDirty, onUpdateClusterPayload, setStrokes, upsertSmartNote],
  );

  const handleStrengthChange = useCallback(
    (nextStrength: BeautifyStrength) => {
      setStrength(nextStrength);
      const groups = new Map<
        number,
        {
          strokes: Array<{ id: number; points: StrokePoint[] }>;
          hints: StrokeSemanticHint[];
          template?: CanvasStroke;
        }
      >();
      const activeVisibleClusters = new Set<number>();
      for (const s of strokesRef.current) {
        if (!s.deleted && s.displayPoints.length > 0 && s.clusterId !== undefined) {
          activeVisibleClusters.add(s.clusterId);
        }
      }
      for (const s of strokesRef.current) {
        if (
          !s.deleted &&
          !s.autoSpawned &&
          s.isBeautified &&
          s.mode === 'calligraphy' &&
          s.tool !== 'highlighter' &&
          s.rawPoints.length >= 2 &&
          (s.clusterId === undefined || activeVisibleClusters.has(s.clusterId))
        ) {
          const cid = s.clusterId ?? 0;
          const entry = groups.get(cid) ?? { strokes: [], hints: [], template: s };
          entry.strokes.push({ id: s.id, points: s.rawPoints });
          if (s.semanticHint) entry.hints.push(s.semanticHint);
          groups.set(cid, entry);
        }
      }
      if (groups.size === 0) return;

      const updatedPts = new Map<number, StrokePoint[]>();
      const processedCids = new Set<number>();

      for (const [cid, group] of groups.entries()) {
        processedCids.add(cid);
        const clusterRefXHeight = computePageRefXHeight(new Set(group.strokes.map((s) => s.id)));
        const cachedAi = clusterAiResultsRef.current.get(cid);
        const cidPtsMap = new Map<number, StrokePoint[]>();

        // Always keep underlying ink cleanly smoothed without spawning zombie vector strokes
        for (const item of beautifyCluster(
          group.strokes,
          'weak',
          group.hints,
          clusterRefXHeight,
        )) {
          updatedPts.set(item.id, item.points);
          cidPtsMap.set(item.id, item.points);
        }

        if (nextStrength === 'strong') {
          if (cachedAi) {
            if (cachedAi.recognized_text && cachedAi.context_type !== 'diagram') {
              upsertSmartNote(
                cid,
                cachedAi.recognized_text,
                group.strokes,
                clusterRefXHeight,
                cachedAi.context_type === 'math',
                group.template?.color,
              );
            }
          } else if (contextAiRef.current && cid > 0) {
            // Request Google Digital Ink recognition for any uncached cluster when switching to Forte
            requestClusterAiCorrection(cid, group.strokes, nextStrength, clusterRefXHeight);
          }
        }
        historyRef.current.updateBeautifyClusterPoints(cid, cidPtsMap, []);
      }

      const removedSpawnedIds = new Set(
        strokesRef.current
          .filter((s) => s.autoSpawned && processedCids.has(s.clusterId ?? -1))
          .map((s) => s.id),
      );
      if (
        removedSpawnedIds.size > 0 &&
        selectedIdsRef.current.some((id) => removedSpawnedIds.has(id))
      ) {
        setSelectedIds((prev) => prev.filter((id) => !removedSpawnedIds.has(id)));
      }

      setStrokes((prev) =>
        prev
          .filter((s) => !(s.autoSpawned && processedCids.has(s.clusterId ?? -1)))
          .map((s) => {
            const pts = updatedPts.get(s.id);
            return pts ? { ...s, displayPoints: pts } : s;
          }),
      );
      markDirty();
    },
    [computePageRefXHeight, historyRef, markDirty, requestClusterAiCorrection, setStrength, setStrokes, upsertSmartNote],
  );

  useEffect(() => {
    const maxId = strokes.reduce((m, s) => Math.max(m, s.id), 99);
    if (maxId >= nextStrokeIdRef.current) {
      nextStrokeIdRef.current = maxId + 1;
    }
    const maxClusterId = strokes.reduce((m, s) => Math.max(m, s.clusterId ?? 0), 9);
    if (maxClusterId >= nextClusterIdRef.current) {
      nextClusterIdRef.current = maxClusterId + 1;
    }
    markDirty();
  }, [strokes]);

  const prevIsDarkRef = useRef<boolean>(background === 'dark');
  useEffect(() => {
    const isDarkNow = background === 'dark';
    if (prevIsDarkRef.current !== isDarkNow) {
      prevIsDarkRef.current = isDarkNow;
      setInkColor((cur) => {
        if (isDarkNow && cur === '#18181b') return '#f4f4f5';
        if (!isDarkNow && cur === '#f4f4f5') return '#18181b';
        return cur;
      });
    }
  }, [background]);

  useEffect(() => {
    if (docGeneration > 0) {
      abortInFlightAiAndResetQueue();
      setSelectedIds([]);
      setSelectedNoteId(null);
      setEditingNoteId(null);
      setNewTextPos(null);
      setHistoryTick((t) => t + 1);
      markDirty();
    }
  }, [abortInFlightAiAndResetQueue, docGeneration]);

  useEffect(() => {
    if (newTextPos === null) return;
    const rafId = window.requestAnimationFrame(() => {
      newTextInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [newTextPos]);

  useEffect(() => {
    markDirty();
  }, [background, hidden, zoom, pan, selectedIds, selectedNoteId, noteStyle, showOriginalInk, smartNotes, strength]);

  // Preload Smart Note fonts and repaint canvas whenever fonts finish loading
  useEffect(() => {
    if (typeof document === 'undefined' || !('fonts' in document)) return;
    let active = true;
    const triggerRedraw = () => {
      if (active) markDirty();
    };
    for (const opt of NOTE_FONT_OPTIONS) {
      void document.fonts.load(resolveNoteFontCss(opt.id, 36)).then(triggerRedraw, () => {});
    }
    void document.fonts.ready.then(triggerRedraw, () => {});
    document.fonts.addEventListener('loadingdone', triggerRedraw);
    return () => {
      active = false;
      document.fonts.removeEventListener('loadingdone', triggerRedraw);
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined' || !('fonts' in document)) return;
    let active = true;
    void document.fonts.load(resolveNoteFontCss(noteStyle, 36)).then(
      () => {
        if (active) markDirty();
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [noteStyle]);

  useEffect(() => {
    if (tool !== 'select' && selectedIdsRef.current.length > 0) {
      setSelectedIds([]);
    }
  }, [tool]);

  const handleBackgroundChange = useCallback(
    (nextBg: CanvasBackground) => {
      const wasDark = background === 'dark';
      const willBeDark = nextBg === 'dark';
      setBackground(nextBg);

      if (wasDark !== willBeDark) {
        if (willBeDark && inkColor === '#18181b') {
          setInkColor('#f4f4f5');
        } else if (!willBeDark && inkColor === '#f4f4f5') {
          setInkColor('#18181b');
        }

        setStrokes((prev) =>
          prev.map((s) => {
            if (s.tool === 'highlighter') return s;
            if (!willBeDark && s.color === '#f4f4f5') return { ...s, color: '#18181b' };
            if (willBeDark && s.color === '#18181b') return { ...s, color: '#f4f4f5' };
            if (!willBeDark && s.color === '#f59e0b') return { ...s, color: '#b45309' };
            if (willBeDark && s.color === '#b45309') return { ...s, color: '#f59e0b' };
            return s;
          }),
        );
        setSmartNotes((prev) =>
          prev.map((n) => {
            if (!willBeDark && n.color === '#f4f4f5') return { ...n, color: '#18181b' };
            if (willBeDark && n.color === '#18181b') return { ...n, color: '#f4f4f5' };
            if (!willBeDark && (n.color === '#fbbf24' || n.color === '#f59e0b')) {
              return { ...n, color: '#b45309' };
            }
            if (willBeDark && n.color === '#b45309') return { ...n, color: '#fbbf24' };
            return n;
          }),
        );
        markDirty();
      }
    },
    [background, inkColor, setBackground, setSmartNotes, setStrokes],
  );

  // Two-stage, Move & Eraser Undo / Redo
  const handleUndo = useCallback(() => {
    const action = historyRef.current.popUndo();
    if (!action) return;

    if (action.type === 'add_stroke') {
      pendingClustersRef.current.delete(action.id);
      setStrokes((prev) =>
        prev.map((s) => (s.id === action.id ? { ...s, deleted: true } : s)),
      );
    } else if (action.type === 'delete_strokes') {
      const idSet = new Set(action.ids);
      setStrokes((prev) =>
        prev.map((s) => (idSet.has(s.id) ? { ...s, deleted: false } : s)),
      );
      if (action.removedSmartNotes && action.removedSmartNotes.length > 0) {
        const restored = action.removedSmartNotes;
        setSmartNotes((prev) => {
          const existing = new Set(prev.map((n) => n.id));
          return [...prev, ...restored.filter((n) => !existing.has(n.id))];
        });
      }
      markDirty();
    } else if (action.type === 'erase_segments') {
      const remSet = new Set(action.removedIds);
      const addSet = new Set(action.addedIds);
      setStrokes((prev) =>
        prev.map((s) => {
          if (remSet.has(s.id)) return { ...s, deleted: false };
          if (addSet.has(s.id)) return { ...s, deleted: true };
          return s;
        }),
      );
      if (action.removedSmartNotes && action.removedSmartNotes.length > 0) {
        const restored = action.removedSmartNotes;
        setSmartNotes((prev) => {
          const existing = new Set(prev.map((n) => n.id));
          return [...prev, ...restored.filter((n) => !existing.has(n.id))];
        });
      }
      markDirty();
    } else if (action.type === 'delete_smart_note') {
      setSmartNotes((prev) =>
        prev.some((n) => n.id === action.note.id) ? prev : [...prev, action.note],
      );
      if (action.sourceIds.length > 0) {
        const srcSet = new Set(action.sourceIds);
        setStrokes((prev) =>
          prev.map((s) => (srcSet.has(s.id) ? { ...s, deleted: false } : s)),
        );
      }
      markDirty();
    } else if (action.type === 'add_smart_note') {
      setSmartNotes((prev) => prev.filter((n) => n.id !== action.note.id));
      setSelectedNoteId((cur) => (cur === action.note.id ? null : cur));
      markDirty();
    } else if (action.type === 'edit_smart_note') {
      setSmartNotes((prev) =>
        prev.map((n) =>
          n.id === action.id
            ? { ...n, text: action.prevText, isMath: action.prevIsMath }
            : n,
        ),
      );
      markDirty();
    } else if (action.type === 'style_strokes') {
      const changeMap = new Map(action.changes.map((c) => [c.id, c]));
      setStrokes((prev) =>
        prev.map((s) => {
          const ch = changeMap.get(s.id);
          return ch ? { ...s, color: ch.prevColor, baseWidth: ch.prevWidth } : s;
        }),
      );
      if (action.noteColorChange) {
        const nc = action.noteColorChange;
        setSmartNotes((prev) =>
          prev.map((n) => (n.id === nc.id ? { ...n, color: nc.prevColor } : n)),
        );
      }
      markDirty();
    } else if (action.type === 'move_strokes') {
      const idSet = new Set(action.ids);
      setStrokes((prev) =>
        prev.map((s) =>
          idSet.has(s.id)
            ? {
                ...s,
                rawPoints: s.rawPoints.map((p) => ({
                  ...p,
                  x: p.x - action.dx,
                  y: p.y - action.dy,
                })),
                displayPoints: s.displayPoints.map((p) => ({
                  ...p,
                  x: p.x - action.dx,
                  y: p.y - action.dy,
                })),
              }
            : s,
        ),
      );
    } else if (action.type === 'beautify_cluster') {
      const map = new Map(action.changes.map((c) => [c.id, c.rawPoints]));
      const spawnedSet = new Set((action.spawnedStrokes ?? []).map((sp) => sp.id));
      const clusterNote = smartNotesRef.current.find(
        (n) => n.clusterId === action.clusterId && n.sourceStrokeIds.length > 0,
      );
      if (clusterNote) {
        action.removedSmartNote = clusterNote;
        setSmartNotes((prev) => prev.filter((n) => n.id !== clusterNote.id));
        setSelectedNoteId((cur) => (cur === clusterNote.id ? null : cur));
      }
      setStrokes((prev) =>
        prev.map((s) => {
          if (spawnedSet.has(s.id)) return { ...s, deleted: true };
          const raw = map.get(s.id);
          return raw ? { ...s, displayPoints: raw, isBeautified: false } : s;
        }),
      );
      markDirty();
    }
    setHistoryTick((t) => t + 1);
  }, [historyRef, setSmartNotes, setStrokes]);

  const handleRedo = useCallback(() => {
    const action = historyRef.current.popRedo();
    if (!action) return;

    if (action.type === 'add_stroke') {
      setStrokes((prev) =>
        prev.map((s) => (s.id === action.id ? { ...s, deleted: false } : s)),
      );
    } else if (action.type === 'delete_strokes') {
      const idSet = new Set(action.ids);
      for (const id of action.ids) {
        pendingClustersRef.current.delete(id);
      }
      setStrokes((prev) =>
        prev.map((s) => (idSet.has(s.id) ? { ...s, deleted: true } : s)),
      );
      if (action.removedSmartNotes && action.removedSmartNotes.length > 0) {
        const remSet = new Set(action.removedSmartNotes.map((n) => n.id));
        setSmartNotes((prev) => prev.filter((n) => !remSet.has(n.id)));
        setSelectedNoteId((cur) => (cur !== null && remSet.has(cur) ? null : cur));
      }
      markDirty();
    } else if (action.type === 'erase_segments') {
      const remSet = new Set(action.removedIds);
      const addSet = new Set(action.addedIds);
      for (const id of action.removedIds) {
        pendingClustersRef.current.delete(id);
      }
      setStrokes((prev) =>
        prev.map((s) => {
          if (remSet.has(s.id)) return { ...s, deleted: true };
          if (addSet.has(s.id)) return { ...s, deleted: false };
          return s;
        }),
      );
      if (action.removedSmartNotes && action.removedSmartNotes.length > 0) {
        const remNoteSet = new Set(action.removedSmartNotes.map((n) => n.id));
        setSmartNotes((prev) => prev.filter((n) => !remNoteSet.has(n.id)));
        setSelectedNoteId((cur) => (cur !== null && remNoteSet.has(cur) ? null : cur));
      }
      markDirty();
    } else if (action.type === 'delete_smart_note') {
      setSmartNotes((prev) => prev.filter((n) => n.id !== action.note.id));
      if (action.sourceIds.length > 0) {
        const srcSet = new Set(action.sourceIds);
        setStrokes((prev) =>
          prev.map((s) => (srcSet.has(s.id) ? { ...s, deleted: true } : s)),
        );
      }
      setSelectedNoteId((cur) => (cur === action.note.id ? null : cur));
      markDirty();
    } else if (action.type === 'add_smart_note') {
      setSmartNotes((prev) =>
        prev.some((n) => n.id === action.note.id) ? prev : [...prev, action.note],
      );
      markDirty();
    } else if (action.type === 'edit_smart_note') {
      setSmartNotes((prev) =>
        prev.map((n) =>
          n.id === action.id
            ? { ...n, text: action.nextText, isMath: action.nextIsMath }
            : n,
        ),
      );
      markDirty();
    } else if (action.type === 'style_strokes') {
      const changeMap = new Map(action.changes.map((c) => [c.id, c]));
      setStrokes((prev) =>
        prev.map((s) => {
          const ch = changeMap.get(s.id);
          return ch ? { ...s, color: ch.nextColor, baseWidth: ch.nextWidth } : s;
        }),
      );
      if (action.noteColorChange) {
        const nc = action.noteColorChange;
        setSmartNotes((prev) =>
          prev.map((n) => (n.id === nc.id ? { ...n, color: nc.nextColor } : n)),
        );
      }
      markDirty();
    } else if (action.type === 'move_strokes') {
      const idSet = new Set(action.ids);
      setStrokes((prev) =>
        prev.map((s) =>
          idSet.has(s.id)
            ? {
                ...s,
                rawPoints: s.rawPoints.map((p) => ({
                  ...p,
                  x: p.x + action.dx,
                  y: p.y + action.dy,
                })),
                displayPoints: s.displayPoints.map((p) => ({
                  ...p,
                  x: p.x + action.dx,
                  y: p.y + action.dy,
                })),
              }
            : s,
        ),
      );
    } else if (action.type === 'beautify_cluster') {
      const map = new Map(action.changes.map((c) => [c.id, c.beautifiedPoints]));
      const spawnedList = action.spawnedStrokes ?? [];
      const spawnedSet = new Set(spawnedList.map((sp) => sp.id));
      setStrokes((prev) => {
        const presentIds = new Set(prev.map((s) => s.id));
        const mapped = prev.map((s) => {
          if (spawnedSet.has(s.id)) return { ...s, deleted: false };
          const beau = map.get(s.id);
          return beau ? { ...s, displayPoints: beau, isBeautified: true } : s;
        });
        const missing = spawnedList
          .filter((sp) => !presentIds.has(sp.id))
          .map((sp) => ({ ...sp, deleted: false }));
        return missing.length > 0 ? [...mapped, ...missing] : mapped;
      });
      if (action.removedSmartNote) {
        const restored = action.removedSmartNote;
        action.removedSmartNote = undefined;
        setSmartNotes((prev) =>
          prev.some((n) => n.id === restored.id) ? prev : [...prev, restored],
        );
      }
      markDirty();
    }
    setHistoryTick((t) => t + 1);
  }, [historyRef, setSmartNotes, setStrokes]);

  const handleDeleteSelection = useCallback(() => {
    const ids = selectedIdsRef.current;
    if (ids.length === 0) return;
    const expandedIds = collectOrphanedHiddenClusterStrokeIds(strokesRef.current, ids);
    const idSet = new Set(expandedIds);
    for (const id of expandedIds) {
      pendingClustersRef.current.delete(id);
    }
    const orphanedNotes = smartNotesRef.current.filter(
      (n) => n.sourceStrokeIds.length > 0 && n.sourceStrokeIds.every((sid) => idSet.has(sid)),
    );
    if (orphanedNotes.length > 0) {
      const remIds = new Set(orphanedNotes.map((n) => n.id));
      setSmartNotes((prev) => prev.filter((n) => !remIds.has(n.id)));
      setSelectedNoteId((cur) => (cur !== null && remIds.has(cur) ? null : cur));
    }
    setStrokes((prev) => prev.map((s) => (idSet.has(s.id) ? { ...s, deleted: true } : s)));
    historyRef.current.push({
      type: 'delete_strokes',
      ids: expandedIds,
      ...(orphanedNotes.length > 0 ? { removedSmartNotes: orphanedNotes } : {}),
    });
    setSelectedIds([]);
    setHistoryTick((t) => t + 1);
    markDirty();
  }, [historyRef, markDirty, setSmartNotes, setStrokes]);

  const handleBeautifySelection = useCallback(() => {
    const ids = new Set(selectedIdsRef.current);
    if (ids.size === 0) return;
    const targetStrokes = strokesRef.current.filter(
      (s) => ids.has(s.id) && !s.deleted && s.tool !== 'highlighter',
    );
    if (targetStrokes.length === 0) return;

    const clusterId = nextClusterIdRef.current++;
    const origPointsById = new Map<number, StrokePoint[]>();
    const input = targetStrokes.map((s) => {
      const origPts = s.rawPoints.length >= 2 ? s.rawPoints : s.displayPoints;
      origPointsById.set(s.id, origPts);
      return { id: s.id, points: origPts };
    });
    const hints = targetStrokes
      .map((s) => s.semanticHint)
      .filter((h): h is StrokeSemanticHint => Boolean(h));
    const refXHeight = computePageRefXHeight(ids);
    const beautified = beautifyCluster(input, 'weak', hints, refXHeight);
    const byId = new Map(beautified.map((b) => [b.id, b.points]));

    const changes = targetStrokes
      .map((s) => {
        const nextPts = byId.get(s.id);
        const origPts = origPointsById.get(s.id);
        if (!nextPts || !origPts) return null;
        return { id: s.id, rawPoints: origPts, beautifiedPoints: nextPts };
      })
      .filter((c): c is NonNullable<typeof c> => c !== null);

    if (changes.length > 0) {
      setStrokes((prev) =>
        prev.map((s) => {
          const nextPts = byId.get(s.id);
          return nextPts
            ? {
                ...s,
                mode: 'calligraphy',
                rawPoints: origPointsById.get(s.id) ?? s.rawPoints,
                displayPoints: nextPts,
                isBeautified: true,
                clusterId,
                autoSpawned: false,
              }
            : s;
        }),
      );
      historyRef.current.push({ type: 'beautify_cluster', clusterId, changes });
      setHistoryTick((t) => t + 1);
      markDirty();
      if (strengthRef.current === 'strong' && contextAiRef.current) {
        requestClusterAiCorrection(clusterId, input, 'strong', refXHeight);
      }
    }
  }, [computePageRefXHeight, historyRef, markDirty, requestClusterAiCorrection, setStrokes]);

  const deleteSmartNote = useCallback(
    (note: SmartNote) => {
      const sourceIds = note.sourceStrokeIds.length > 0 ? [...note.sourceStrokeIds] : [];
      setSmartNotes((prev) => prev.filter((n) => n.id !== note.id));
      if (sourceIds.length > 0) {
        const srcSet = new Set(sourceIds);
        setStrokes((prev) => prev.map((s) => (srcSet.has(s.id) ? { ...s, deleted: true } : s)));
      }
      historyRef.current.push({ type: 'delete_smart_note', note, sourceIds });
      setSelectedNoteId((cur) => (cur === note.id ? null : cur));
      setHistoryTick((t) => t + 1);
      markDirty();
    },
    [historyRef, setSmartNotes, setStrokes],
  );

  const handleClear = useCallback(() => {
    abortInFlightAiAndResetQueue();
    historyRef.current.clear();
    setSelectedIds([]);
    setSelectedNoteId(null);
    setEditingNoteId(null);
    setStrokes([]);
    setSmartNotes([]);
    onClearNotice?.();
    setHistoryTick((t) => t + 1);
    markDirty();
  }, [abortInFlightAiAndResetQueue, historyRef, onClearNotice, setSmartNotes, setStrokes]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'Space') {
        setIsSpaceDown(true);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if (
        (e.metaKey || e.ctrlKey) &&
        (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))
      ) {
        e.preventDefault();
        handleRedo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIdsRef.current.length > 0) {
        e.preventDefault();
        handleDeleteSelection();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedNoteIdRef.current !== null) {
        e.preventDefault();
        const targetId = selectedNoteIdRef.current;
        const targetNote = smartNotesRef.current.find((n) => n.id === targetId);
        if (targetNote) {
          deleteSmartNote(targetNote);
        }
      } else if (e.key === 'Escape' && (selectedIdsRef.current.length > 0 || selectedNoteIdRef.current !== null)) {
        setSelectedIds([]);
        setSelectedNoteId(null);
      } else if (!e.metaKey && !e.ctrlKey) {
        const k = e.key.toLowerCase();
        if (k === 'm') setMode(modeRef.current === 'calligraphy' ? 'freehand' : 'calligraphy');
        else if (k === 'p') setTool('pen');
        else if (k === 'h') setTool('highlighter');
        else if (k === 't') setTool('text');
        else if (k === 'e') {
          if (e.shiftKey) {
            handleEraserModeChange(eraserModeRef.current === 'stroke' ? 'precision' : 'stroke');
          }
          setTool('eraser');
        }
        else if (k === 'v') {
          if (e.shiftKey) {
            setSelectMode('lasso');
          } else {
            setSelectMode('rect');
          }
          setTool('select');
        }
        else if (k === 'l') setTool('line');
        else if (k === 'a') setTool('arrow');
        else if (k === 'r') setTool('rect');
        else if (k === 'c') setTool('ellipse');
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setIsSpaceDown(false);
    };
    const onBlur = () => {
      setIsSpaceDown(false);
      activePointerIdRef.current = null;
      isPanningRef.current = false;
      isDrawingRef.current = false;
      isErasingRef.current = false;
      shapeDragRef.current = null;
      selectMarqueeRef.current = null;
      moveSelectionRef.current = null;
      syncCustomCursor(null, null, undefined, false, 0.5, false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [deleteSmartNote, handleDeleteSelection, handleRedo, handleUndo, setMode, syncCustomCursor]);

  // Demand-driven background clustering timer (zero idle wakeups when nothing is pending)
  useEffect(() => {
    const scheduleNext = (delayMs = 45) => {
      if (clusterTimerRef.current !== null || pendingClustersRef.current.size === 0) return;
      clusterTimerRef.current = window.setTimeout(runTick, delayMs);
    };

    const runTick = () => {
      clusterTimerRef.current = null;
      if (pendingClustersRef.current.size === 0) return;
      if (isDrawingRef.current) {
        scheduleNext(60);
        return;
      }

      const now = performance.now();
      // Never transform earlier strokes while the user is actively writing continuously
      const waitQuiet = Math.min(settleDelayRef.current, 1200);
      const quietElapsed = now - lastPenActivityMsRef.current;
      if (quietElapsed < waitQuiet) {
        scheduleNext(Math.max(40, Math.round(waitQuiet - quietElapsed)));
        return;
      }

      const settled = extractSettledClusterGroups(
        pendingClustersRef.current,
        now,
        settleDelayRef.current,
      );

      if (settled.length === 0) {
        if (pendingClustersRef.current.size > 0) scheduleNext(60);
        return;
      }

      const activeStrength = strengthRef.current;

      for (const group of settled) {
        const clusterId = nextClusterIdRef.current++;
        const input = group.map((g) => ({ id: g.id, points: g.points }));
        const groupIdSet = new Set(group.map((g) => g.id));
        const refXHeight = computePageRefXHeight(groupIdSet);
        const useContextAi = contextAiRef.current;

        // Phase 1: When Context AI is active, apply gentle non-destructive geometric smoothing
        // first so whole-word AI recognition replaces raw ink cleanly without wrong DTW flashes.
        let initialRecognized = '';
        let initialBeautified: Array<{ id: number; points: StrokePoint[] }>;
        if (useContextAi) {
          initialBeautified = smoothClusterWithoutReplacement(input, refXHeight);
        } else {
          const localRes = beautifyClusterWithGlyphs(input, activeStrength, undefined, refXHeight);
          initialBeautified = localRes.updates;
          initialRecognized = localRes.recognized;
        }
        const beautifiedMap = new Map(initialBeautified.map((b) => [b.id, b.points]));

        if (!useContextAi && initialRecognized) {
          latestAiRequestClusterIdRef.current = clusterId;
          setEditableCluster({ clusterId, text: initialRecognized });
          setEditingWord(false);
          setContextStatus(`Riconosciuto: "${initialRecognized}"`);
          if (activeStrength === 'strong') {
            upsertSmartNote(clusterId, initialRecognized, input, refXHeight);
          }
        }

        onClusterPayload(buildAiClusterPayload(clusterId, input, activeStrength));

        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const b of initialBeautified) {
          if (b.points.length === 0) continue;
          const [bx0, by0, bx1, by1] = boundingBox(b.points);
          minX = Math.min(minX, bx0);
          minY = Math.min(minY, by0);
          maxX = Math.max(maxX, bx1);
          maxY = Math.max(maxY, by1);
        }
        if (Number.isFinite(minX)) {
          highlightsRef.current.push({
            bounds: [minX, minY, maxX, maxY],
            createdAtMs: now,
          });
        }

        const changes: Array<{
          id: number;
          rawPoints: StrokePoint[];
          beautifiedPoints: StrokePoint[];
        }> = [];
        const updatesById = new Map<number, StrokePoint[]>();

        for (const s of strokesRef.current) {
          const nextPts = beautifiedMap.get(s.id);
          if (!nextPts || s.deleted || s.mode !== 'calligraphy' || s.tool === 'highlighter') continue;
          changes.push({
            id: s.id,
            rawPoints: s.rawPoints,
            beautifiedPoints: nextPts,
          });
          updatesById.set(s.id, nextPts);
        }

        if (changes.length > 0) {
          setStrokes((prev) =>
            prev.map((s) => {
              const nextPts = updatesById.get(s.id);
              if (!nextPts || s.deleted || s.mode !== 'calligraphy' || s.tool === 'highlighter') {
                return s;
              }
              return {
                ...s,
                displayPoints: nextPts,
                isBeautified: true,
                clusterId,
              };
            }),
          );
          historyRef.current.push({
            type: 'beautify_cluster',
            clusterId,
            changes,
          });
          setHistoryTick((t) => t + 1);
        }
        markDirty();

        // Phase 2: Recognize via Google Digital Ink (with Gemini Vision fallback) only in Forte mode
        if (useContextAi && activeStrength === 'strong' && changes.length > 0) {
          requestClusterAiCorrection(clusterId, input, activeStrength, refXHeight);
        }
      }
      if (pendingClustersRef.current.size > 0) {
        scheduleNext(60);
      }
    };

    scheduleClusterCheckRef.current = () => scheduleNext(45);
    if (pendingClustersRef.current.size > 0) {
      scheduleNext(45);
    }

    return () => {
      scheduleClusterCheckRef.current = () => {};
      if (clusterTimerRef.current !== null) {
        window.clearTimeout(clusterTimerRef.current);
        clusterTimerRef.current = null;
      }
      for (const controller of activeAbortControllersRef.current) {
        controller.abort();
      }
      activeAbortControllersRef.current.clear();
      inFlightClusterIdsRef.current.clear();
    };
  }, [computePageRefXHeight, historyRef, onClusterPayload, requestClusterAiCorrection, setStrokes, upsertSmartNote]);

  // High-DPI ResizeObserver + on-demand / active-stroke rAF render loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      markDirty();
    };

    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();

    let rafId = 0;

    const scheduleRender = () => {
      if (rafId !== 0 || hiddenRef.current) return;
      rafId = window.requestAnimationFrame(render);
    };
    scheduleRenderRef.current = scheduleRender;

    const render = () => {
      rafId = 0;
      if (hiddenRef.current) return;
      const now = performance.now();
      const hasHighlights =
        highlightsRef.current.length > 0 &&
        highlightsRef.current.some((h) => now - h.createdAtMs < 420);

      if (
        dirtyRef.current ||
        isDrawingRef.current ||
        shapeDragRef.current !== null ||
        selectMarqueeRef.current !== null ||
        moveSelectionRef.current !== null ||
        hasHighlights
      ) {
        dirtyRef.current = false;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const dpr = window.devicePixelRatio || 1;
          const cssW = canvas.width / dpr;
          const cssH = canvas.height / dpr;
          const centerX = cssW * 0.5;
          const centerY = cssH * 0.5;
          const z = zoomRef.current;
          const p = panRef.current;
          const bg = bgRef.current;

          // Offscreen static-layer cache: redraw background + committed strokes + notes only when mutated
          let cacheCanvas = staticCacheCanvasRef.current;
          if (!cacheCanvas) {
            cacheCanvas = document.createElement('canvas');
            staticCacheCanvasRef.current = cacheCanvas;
            staticCacheDirtyRef.current = true;
          }
          if (cacheCanvas.width !== canvas.width || cacheCanvas.height !== canvas.height) {
            cacheCanvas.width = canvas.width;
            cacheCanvas.height = canvas.height;
            staticCacheDirtyRef.current = true;
          }

          const hlComposite: GlobalCompositeOperation = bg === 'dark' ? 'screen' : 'multiply';

          if (staticCacheDirtyRef.current) {
            staticCacheDirtyRef.current = false;
            const cCtx = cacheCanvas.getContext('2d');
            if (cCtx) {
              cCtx.save();
              cCtx.setTransform(1, 0, 0, 1, 0, 0);
              cCtx.scale(dpr, dpr);

              if (bg === 'dark') {
                cCtx.fillStyle = '#0c0e13';
              } else if (bg === 'paper' || bg === 'lined') {
                cCtx.fillStyle = '#faf9f5';
              } else {
                cCtx.fillStyle = '#fcfbf7';
              }
              cCtx.fillRect(0, 0, cssW, cssH);

              if (bg === 'dotted') {
                const step = Math.max(28 * z, 10);
                const ox = (((centerX + p.x) % step) + step) % step;
                const oy = (((centerY + p.y) % step) + step) % step;
                cCtx.fillStyle = 'rgba(100, 116, 139, 0.28)';
                cCtx.beginPath();
                for (let gx = ox; gx < cssW; gx += step) {
                  for (let gy = oy; gy < cssH; gy += step) {
                    cCtx.moveTo(gx + 1.15, gy);
                    cCtx.arc(gx, gy, 1.15, 0, Math.PI * 2);
                  }
                }
                cCtx.fill();
              } else if (bg === 'lined') {
                const step = Math.max(34 * z, 12);
                const oy = (((centerY + p.y) % step) + step) % step;
                cCtx.strokeStyle = 'rgba(59, 130, 246, 0.16)';
                cCtx.lineWidth = 1;
                cCtx.beginPath();
                for (let gy = oy; gy < cssH; gy += step) {
                  cCtx.moveTo(0, gy);
                  cCtx.lineTo(cssW, gy);
                }
                cCtx.stroke();

                const marginX = centerX - 280 * z + p.x;
                if (marginX >= 0 && marginX <= cssW) {
                  cCtx.strokeStyle = 'rgba(239, 68, 68, 0.22)';
                  cCtx.beginPath();
                  cCtx.moveTo(marginX, 0);
                  cCtx.lineTo(marginX, cssH);
                  cCtx.stroke();
                }
              } else if (bg === 'graph') {
                const step = Math.max(28 * z, 10);
                const ox = (((centerX + p.x) % step) + step) % step;
                const oy = (((centerY + p.y) % step) + step) % step;
                cCtx.strokeStyle = 'rgba(100, 116, 139, 0.17)';
                cCtx.lineWidth = 1;
                cCtx.beginPath();
                for (let gx = ox; gx < cssW; gx += step) {
                  cCtx.moveTo(gx, 0);
                  cCtx.lineTo(gx, cssH);
                }
                for (let gy = oy; gy < cssH; gy += step) {
                  cCtx.moveTo(0, gy);
                  cCtx.lineTo(cssW, gy);
                }
                cCtx.stroke();
              }

              // Annotatable background image centered in world space
              const bgImg = bgImageElRef.current;
              if (bgImg && bgImg.naturalWidth > 0 && bgImg.naturalHeight > 0) {
                const fitScale = Math.min(920 / bgImg.naturalWidth, 680 / bgImg.naturalHeight, 1.5);
                const drawW = bgImg.naturalWidth * fitScale * z;
                const drawH = bgImg.naturalHeight * fitScale * z;
                const drawX = centerX + p.x - drawW * 0.5;
                const drawY = centerY + p.y - drawH * 0.5;
                cCtx.save();
                cCtx.globalAlpha = bg === 'dark' ? 0.9 : 0.96;
                cCtx.drawImage(bgImg, drawX, drawY, drawW, drawH);
                cCtx.restore();
              }

              // Highlighters beneath ink strokes (multiply on paper, screen on dark)
              for (const s of strokesRef.current) {
                if (s.deleted || s.tool !== 'highlighter') continue;
                drawRibbonOnCanvas(
                  cCtx,
                  s.displayPoints,
                  s.baseWidth >= 8 ? s.baseWidth : s.baseWidth * 4.5,
                  s.color,
                  z,
                  p.x,
                  p.y,
                  centerX,
                  centerY,
                  s.opacity ?? 0.4,
                  cssW,
                  cssH,
                  { isHighlighter: true, compositeOp: hlComposite },
                );
              }

              const notesList = smartNotesRef.current;
              const activeForteTypography = !showOriginalInkRef.current && strengthRef.current === 'strong';
              let hiddenStrokeIds: Set<number> | null = null;
              let hiddenClusterIds: Set<number> | null = null;
              if (activeForteTypography && notesList.length > 0) {
                for (const n of notesList) {
                  if (n.sourceStrokeIds.length > 0) {
                    if (hiddenClusterIds === null) hiddenClusterIds = new Set<number>();
                    if (hiddenStrokeIds === null) hiddenStrokeIds = new Set<number>();
                    hiddenClusterIds.add(n.clusterId);
                    for (const id of n.sourceStrokeIds) hiddenStrokeIds.add(id);
                  }
                }
              }

              for (const s of strokesRef.current) {
                if (s.deleted || s.tool === 'highlighter') continue;
                if (
                  hiddenStrokeIds !== null &&
                  (hiddenStrokeIds.has(s.id) ||
                    (s.autoSpawned &&
                      s.clusterId !== undefined &&
                      hiddenClusterIds !== null &&
                      hiddenClusterIds.has(s.clusterId)))
                ) {
                  continue;
                }
                drawRibbonOnCanvas(
                  cCtx,
                  s.displayPoints,
                  s.baseWidth,
                  s.color,
                  z,
                  p.x,
                  p.y,
                  centerX,
                  centerY,
                  1,
                  cssW,
                  cssH,
                  s.lineStyle && s.lineStyle !== 'solid' ? { lineStyle: s.lineStyle } : undefined,
                );
              }

              for (const note of smartNotesRef.current) {
                const isStandalone = note.sourceStrokeIds.length === 0;
                if (!isStandalone && (showOriginalInkRef.current || strengthRef.current !== 'strong')) {
                  continue;
                }
                drawSmartNoteOnCanvas(
                  cCtx,
                  note,
                  noteStyleRef.current,
                  z,
                  p.x,
                  p.y,
                  centerX,
                  centerY,
                  bg === 'dark',
                  selectedNoteIdRef.current === note.id,
                );
              }
              cCtx.restore();
            }
          }

          // Blit cached static layer onto visible canvas before drawing live overlays
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.drawImage(cacheCanvas, 0, 0);
          ctx.scale(dpr, dpr);

          // Transient cluster settle highlight
          if (highlightsRef.current.length > 0) {
            highlightsRef.current = highlightsRef.current.filter((h) => now - h.createdAtMs < 420);
          }
          for (const h of highlightsRef.current) {
            const progress = (now - h.createdAtMs) / 420;
            const alpha = (1 - progress) * 0.55;
            const x0 = centerX + h.bounds[0] * z + p.x - 10;
            const y0 = centerY + h.bounds[1] * z + p.y - 10;
            const w = (h.bounds[2] - h.bounds[0]) * z + 20;
            const hRect = (h.bounds[3] - h.bounds[1]) * z + 20;

            ctx.save();
            ctx.strokeStyle =
              bg === 'dark'
                ? `rgba(245, 158, 11, ${alpha})`
                : `rgba(180, 83, 9, ${alpha})`;
            ctx.lineWidth = 1.25;
            ctx.setLineDash([4, 4]);
            ctx.strokeRect(x0, y0, w, hRect);
            ctx.restore();
          }

          // Active pen/highlighter stroke + 1-frame kinematic prediction
          const activePts = activePointsRef.current;
          if (activePts.length > 0) {
            const isHl = toolRef.current === 'highlighter';
            const previewPts = [...activePts];
            if (!isHl) {
              const predicted = predictNextFrame(activePts, 1 / 144);
              if (predicted) previewPts.push(predicted);
            }
            drawRibbonOnCanvas(
              ctx,
              previewPts,
              isHl ? highlighterWidthRef.current : widthRef.current,
              isHl ? highlighterRef.current : inkRef.current,
              z,
              p.x,
              p.y,
              centerX,
              centerY,
              isHl ? highlighterOpacityRef.current : 1,
              undefined,
              undefined,
              isHl
                ? { isHighlighter: true, compositeOp: hlComposite }
                : penLineStyleRef.current !== 'solid'
                  ? { lineStyle: penLineStyleRef.current }
                  : undefined,
            );
          }

          // Active geometric shape drag preview
          const drag = shapeDragRef.current;
          if (drag && Math.hypot(drag.x1 - drag.x0, drag.y1 - drag.y0) > 2) {
            const shapePts = buildShape(
              toolRef.current,
              drag.x0,
              drag.y0,
              drag.x1,
              drag.y1,
              0,
              drag.constrain,
            );
            drawRibbonOnCanvas(
              ctx,
              shapePts,
              widthRef.current,
              inkRef.current,
              z,
              p.x,
              p.y,
              centerX,
              centerY,
              0.88,
              undefined,
              undefined,
              penLineStyleRef.current !== 'solid'
                ? { lineStyle: penLineStyleRef.current }
                : undefined,
            );
          }

          // Selected strokes bounding box + active marquee
          if (selectedIdsRef.current.length > 0) {
            const selSet = new Set(selectedIdsRef.current);
            let sMinX = Infinity;
            let sMinY = Infinity;
            let sMaxX = -Infinity;
            let sMaxY = -Infinity;
            for (const s of strokesRef.current) {
              if (s.deleted || !selSet.has(s.id) || s.displayPoints.length === 0) continue;
              const [bx0, by0, bx1, by1] = boundingBox(s.displayPoints);
              sMinX = Math.min(sMinX, bx0);
              sMinY = Math.min(sMinY, by0);
              sMaxX = Math.max(sMaxX, bx1);
              sMaxY = Math.max(sMaxY, by1);
            }
            if (Number.isFinite(sMinX)) {
              const rx = centerX + sMinX * z + p.x - 10;
              const ry = centerY + sMinY * z + p.y - 10;
              const rw = (sMaxX - sMinX) * z + 20;
              const rh = (sMaxY - sMinY) * z + 20;
              ctx.save();
              ctx.fillStyle = 'rgba(245, 158, 11, 0.08)';
              ctx.strokeStyle = bg === 'dark' ? 'rgba(251, 191, 36, 0.85)' : 'rgba(217, 119, 6, 0.9)';
              ctx.lineWidth = 1.5;
              ctx.setLineDash([5, 4]);
              ctx.fillRect(rx, ry, rw, rh);
              ctx.strokeRect(rx, ry, rw, rh);
              ctx.restore();
            }
          }

          const marquee = selectMarqueeRef.current;
          if (marquee) {
            ctx.save();
            ctx.fillStyle = 'rgba(56, 189, 248, 0.10)';
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
            ctx.lineWidth = 1.4;
            ctx.setLineDash([4, 3]);
            if (marquee.lasso && marquee.lasso.length >= 2) {
              ctx.beginPath();
              for (let i = 0; i < marquee.lasso.length; i++) {
                const vx = centerX + marquee.lasso[i].x * z + p.x;
                const vy = centerY + marquee.lasso[i].y * z + p.y;
                if (i === 0) ctx.moveTo(vx, vy);
                else ctx.lineTo(vx, vy);
              }
              ctx.closePath();
              ctx.fill();
              ctx.stroke();
            } else {
              const mx0 = Math.min(marquee.x0, marquee.x1);
              const my0 = Math.min(marquee.y0, marquee.y1);
              const mx1 = Math.max(marquee.x0, marquee.x1);
              const my1 = Math.max(marquee.y0, marquee.y1);
              const rx = centerX + mx0 * z + p.x;
              const ry = centerY + my0 * z + p.y;
              const rw = (mx1 - mx0) * z;
              const rh = (my1 - my0) * z;
              ctx.fillRect(rx, ry, rw, rh);
              ctx.strokeRect(rx, ry, rw, rh);
            }
            ctx.restore();
          }

          ctx.restore();
        }
      }

      if (
        dirtyRef.current ||
        isDrawingRef.current ||
        shapeDragRef.current !== null ||
        selectMarqueeRef.current !== null ||
        moveSelectionRef.current !== null ||
        hasHighlights
      ) {
        scheduleRender();
      }
    };

    scheduleRender();
    return () => {
      scheduleRenderRef.current = () => {};
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      observer.disconnect();
    };
  }, []);

  const screenToWorld = (clientX: number, clientY: number): { x: number; y: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const cx = rect.width * 0.5;
    const cy = rect.height * 0.5;
    return {
      x: (clientX - rect.left - cx - panRef.current.x) / zoomRef.current,
      y: (clientY - rect.top - cy - panRef.current.y) / zoomRef.current,
    };
  };

  const eraseAt = (wx: number, wy: number) => {
    const activeForteTypography = !showOriginalInkRef.current && strengthRef.current === 'strong';
    let hiddenStrokeIds: Set<number> | null = null;
    let hiddenClusterIds: Set<number> | null = null;
    if (activeForteTypography && smartNotesRef.current.length > 0) {
      for (const n of smartNotesRef.current) {
        if (n.sourceStrokeIds.length > 0) {
          if (hiddenStrokeIds === null) hiddenStrokeIds = new Set<number>();
          if (hiddenClusterIds === null) hiddenClusterIds = new Set<number>();
          hiddenClusterIds.add(n.clusterId);
          for (const id of n.sourceStrokeIds) hiddenStrokeIds.add(id);
        }
      }
    }

    if (eraserModeRef.current === 'precision') {
      const radius = Math.max(4, eraserRadiusRef.current);
      const prevPos = lastEraserPosRef.current;
      lastEraserPosRef.current = { x: wx, y: wy };

      let changed = false;
      const replacements: CanvasStroke[] = [];
      const removedHere = new Set<number>();

      for (const s of strokesRef.current) {
        if (s.deleted || s.displayPoints.length === 0) continue;
        if (
          hiddenStrokeIds !== null &&
          (hiddenStrokeIds.has(s.id) ||
            (s.autoSpawned &&
              s.clusterId !== undefined &&
              hiddenClusterIds !== null &&
              hiddenClusterIds.has(s.clusterId)))
        ) {
          continue;
        }
        const split = prevPos
          ? splitStrokeByCapsule(s.displayPoints, prevPos.x, prevPos.y, wx, wy, radius)
          : splitPointsByCircle(s.displayPoints, wx, wy, radius);

        if (!split.hit) continue;

        changed = true;
        removedHere.add(s.id);
        pendingClustersRef.current.delete(s.id);
        if (!precisionAddedIdsRef.current.has(s.id)) {
          precisionOriginalRemovedRef.current.add(s.id);
        }

        for (const seg of split.segments) {
          const newId = nextStrokeIdRef.current++;
          precisionAddedIdsRef.current.add(newId);
          replacements.push({
            ...s,
            id: newId,
            rawPoints: seg,
            displayPoints: seg,
            deleted: false,
            isBeautified: s.isBeautified,
            clusterId: undefined,
            autoSpawned: undefined,
            semanticHint: undefined,
          });
        }
      }

      if (changed) {
        const nextStrokes = [
          ...strokesRef.current.map((s) => (removedHere.has(s.id) ? { ...s, deleted: true } : s)),
          ...replacements,
        ];
        // Update ref synchronously so rapid 144Hz pointer events never double-split stale strokes
        strokesRef.current = nextStrokes;
        setStrokes(nextStrokes);
        markDirty();
      }
      return;
    }

    const threshold = Math.max(eraserRadiusRef.current, 10 / zoomRef.current, 6);
    const newlyErased: number[] = [];
    for (const s of strokesRef.current) {
      if (s.deleted || erasedIdsRef.current.has(s.id)) continue;
      if (
        hiddenStrokeIds !== null &&
        (hiddenStrokeIds.has(s.id) ||
          (s.autoSpawned &&
            s.clusterId !== undefined &&
            hiddenClusterIds !== null &&
            hiddenClusterIds.has(s.clusterId)))
      ) {
        continue;
      }
      if (hitTestStroke(s.displayPoints, wx, wy, threshold)) {
        newlyErased.push(s.id);
        erasedIdsRef.current.add(s.id);
        pendingClustersRef.current.delete(s.id);
      }
    }
    if (newlyErased.length > 0) {
      const hitSet = new Set(newlyErased);
      const nextStrokes = strokesRef.current.map((s) => (hitSet.has(s.id) ? { ...s, deleted: true } : s));
      strokesRef.current = nextStrokes;
      setStrokes(nextStrokes);
      markDirty();
    }
    if (!showOriginalInkRef.current) {
      const hitNote = smartNotesRef.current.find(
        (n) =>
          (n.sourceStrokeIds.length === 0 || strengthRef.current === 'strong') &&
          hitTestSmartNote(n, wx, wy, noteStyleRef.current, 6),
      );
      if (hitNote) {
        deleteSmartNote(hitNote);
      }
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    syncCustomCursor(
      e.clientX,
      e.clientY,
      e.pointerType,
      true,
      e.pressure,
      true,
    );
    if (toolRef.current === 'text' && e.button === 0 && !isSpaceDown) {
      e.preventDefault();
      const world = screenToWorld(e.clientX, e.clientY);
      const rect = canvasRef.current?.getBoundingClientRect();
      if (rect) {
        setSelectedIds([]);
        setSelectedNoteId(null);
        setEditingNoteId(null);
        setNewTextDraft('');
        newTextCommittedRef.current = false;
        setNewTextPos({
          sx: Math.max(12, Math.min(rect.width - 260, e.clientX - rect.left)),
          sy: Math.max(12, Math.min(rect.height - 56, e.clientY - rect.top - 18)),
          wx: world.x,
          wy: world.y,
        });
      }
      return;
    }

    if (activePointerIdRef.current !== null && activePointerIdRef.current !== e.pointerId) {
      return;
    }
    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic or automated pointer events may not have a capturable OS pointerId
    }

    if (e.button === 1 || e.button === 2 || isSpaceDown || toolRef.current === 'pan') {
      isPanningRef.current = true;
      lastPanPosRef.current = { x: e.clientX, y: e.clientY };
      syncCustomCursor(e.clientX, e.clientY, e.pointerType, true, e.pressure, false);
      return;
    }
    if (e.button !== 0) {
      activePointerIdRef.current = null;
      return;
    }

    const world = screenToWorld(e.clientX, e.clientY);
    const activeTool = toolRef.current;

    if (activeTool === 'eraser') {
      isErasingRef.current = true;
      erasedIdsRef.current = new Set();
      precisionOriginalRemovedRef.current = new Set();
      precisionAddedIdsRef.current = new Set();
      lastEraserPosRef.current = null;
      eraseAt(world.x, world.y);
      return;
    }

    if (activeTool === 'select') {
      if (!showOriginalInkRef.current) {
        const hitNote = [...smartNotesRef.current]
          .reverse()
          .find(
            (n) =>
              (n.sourceStrokeIds.length === 0 || strengthRef.current === 'strong') &&
              hitTestSmartNote(n, world.x, world.y, noteStyleRef.current, 6),
          );
        if (hitNote) {
          setSelectedIds([]);
          setSelectedNoteId(hitNote.id);
          dragNoteRef.current = { noteId: hitNote.id, lastX: world.x, lastY: world.y };
          markDirty();
          return;
        }
        setSelectedNoteId(null);
      }
      const selSet = new Set(selectedIdsRef.current);
      if (selSet.size > 0) {
        let sMinX = Infinity;
        let sMinY = Infinity;
        let sMaxX = -Infinity;
        let sMaxY = -Infinity;
        for (const s of strokesRef.current) {
          if (s.deleted || !selSet.has(s.id) || s.displayPoints.length === 0) continue;
          const [bx0, by0, bx1, by1] = boundingBox(s.displayPoints);
          sMinX = Math.min(sMinX, bx0);
          sMinY = Math.min(sMinY, by0);
          sMaxX = Math.max(sMaxX, bx1);
          sMaxY = Math.max(sMaxY, by1);
        }
        const padWorld = 12 / zoomRef.current;
        if (
          Number.isFinite(sMinX) &&
          world.x >= sMinX - padWorld &&
          world.x <= sMaxX + padWorld &&
          world.y >= sMinY - padWorld &&
          world.y <= sMaxY + padWorld
        ) {
          moveSelectionRef.current = {
            lastX: world.x,
            lastY: world.y,
            totalDx: 0,
            totalDy: 0,
          };
          markDirty();
          return;
        }
      }
      selectMarqueeRef.current = {
        x0: world.x,
        y0: world.y,
        x1: world.x,
        y1: world.y,
        ...(selectModeRef.current === 'lasso' ? { lasso: [{ x: world.x, y: world.y }] } : {}),
      };
      markOverlayDirty();
      return;
    }

    if (SHAPE_TOOLS.has(activeTool)) {
      shapeDragRef.current = {
        x0: world.x,
        y0: world.y,
        x1: world.x,
        y1: world.y,
        constrain: e.shiftKey,
      };
      markOverlayDirty();
      return;
    }

    isDrawingRef.current = true;
    lastPenActivityMsRef.current = performance.now();
    activePointsRef.current = [];
    activeRawPointsRef.current = [];
    activeUsedSyntheticRef.current = false;
    hlSnappedRef.current = false;
    lastRawWorldRef.current = { x: world.x, y: world.y };
    if (e.pointerType === 'pen') {
      filterRef.current.configure(5.5, 0.08, 7.0);
    } else {
      filterRef.current.configure(3.4, 0.045, 3.0);
    }
    filterRef.current.reset();
    pressureEstRef.current.reset();

    const tS = Math.max((e.timeStamp - startTimeRef.current) / 1000, 0);
    lastSampleTsRef.current = tS;
    const { pressure: rawPressure, synthetic } = pressureEstRef.current.resolvePressure(
      e.pressure,
      e.pointerType,
      undefined,
      world.x,
      world.y,
      tS,
    );
    const pressure = synthetic ? rawPressure : applyPressureCurve(rawPressure, pressureCurveRef.current);
    activeUsedSyntheticRef.current = synthetic;
    const filtered = filterRef.current.filterSample(world.x, world.y, pressure, tS);
    activeRawPointsRef.current.push({
      x: world.x,
      y: world.y,
      pressure: filtered.pressure,
      t_s: tS,
    });
    activePointsRef.current.push({
      x: filtered.x,
      y: filtered.y,
      pressure: filtered.pressure,
      t_s: tS,
    });
    markOverlayDirty();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    syncCustomCursor(
      e.clientX,
      e.clientY,
      e.pointerType,
      isDrawingRef.current || isErasingRef.current || shapeDragRef.current !== null,
      e.pressure,
      !isPanningRef.current,
    );
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
      return;
    }
    if (isPanningRef.current) {
      const dx = e.clientX - lastPanPosRef.current.x;
      const dy = e.clientY - lastPanPosRef.current.y;
      lastPanPosRef.current = { x: e.clientX, y: e.clientY };
      setPan((prev) => ({ x: prev.x + dx, y: prev.y + dy }));
      return;
    }

    if (isErasingRef.current) {
      const world = screenToWorld(e.clientX, e.clientY);
      eraseAt(world.x, world.y);
      return;
    }

    if (dragNoteRef.current) {
      const world = screenToWorld(e.clientX, e.clientY);
      const dx = world.x - dragNoteRef.current.lastX;
      const dy = world.y - dragNoteRef.current.lastY;
      dragNoteRef.current.lastX = world.x;
      dragNoteRef.current.lastY = world.y;
      const targetId = dragNoteRef.current.noteId;
      if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
        setSmartNotes((prev) =>
          prev.map((n) => (n.id === targetId ? { ...n, x: n.x + dx, y: n.y + dy } : n)),
        );
        markDirty();
      }
      return;
    }

    if (moveSelectionRef.current) {
      const world = screenToWorld(e.clientX, e.clientY);
      const dx = world.x - moveSelectionRef.current.lastX;
      const dy = world.y - moveSelectionRef.current.lastY;
      moveSelectionRef.current.lastX = world.x;
      moveSelectionRef.current.lastY = world.y;
      moveSelectionRef.current.totalDx += dx;
      moveSelectionRef.current.totalDy += dy;
      const idSet = new Set(selectedIdsRef.current);
      if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
        setStrokes((prev) =>
          prev.map((s) =>
            idSet.has(s.id)
              ? {
                  ...s,
                  rawPoints: s.rawPoints.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
                  displayPoints: s.displayPoints.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
                }
              : s,
          ),
        );
        markDirty();
      }
      return;
    }

    if (selectMarqueeRef.current) {
      const world = screenToWorld(e.clientX, e.clientY);
      const cur = selectMarqueeRef.current;
      selectMarqueeRef.current = {
        ...cur,
        x1: world.x,
        y1: world.y,
        ...(cur.lasso ? { lasso: appendLassoPoint(cur.lasso, world.x, world.y, 4) } : {}),
      };
      markOverlayDirty();
      return;
    }

    if (shapeDragRef.current) {
      const world = screenToWorld(e.clientX, e.clientY);
      shapeDragRef.current = {
        ...shapeDragRef.current,
        x1: world.x,
        y1: world.y,
        constrain: e.shiftKey,
      };
      markOverlayDirty();
      return;
    }

    if (!isDrawingRef.current) return;

    const coalesced =
      typeof e.nativeEvent.getCoalescedEvents === 'function'
        ? e.nativeEvent.getCoalescedEvents()
        : [];
    const validCoalesced = coalesced.filter(
      (ev) => Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY) && (ev.clientX !== 0 || ev.clientY !== 0),
    );
    const events = validCoalesced.length > 0 ? validCoalesced : [e.nativeEvent];

    // Hold Shift while highlighting to snap to a ruler-straight line (horizontal by default when close)
    if (e.shiftKey && toolRef.current === 'highlighter' && activeRawPointsRef.current.length > 0) {
      const origin = activeRawPointsRef.current[0];
      const world = screenToWorld(e.clientX, e.clientY);
      const dx = world.x - origin.x;
      const dy = world.y - origin.y;
      const tx = world.x;
      const ty = Math.abs(dy) < Math.abs(dx) * 0.45 ? origin.y : world.y;
      const tS = Math.max(lastSampleTsRef.current + 0.008, (e.timeStamp - startTimeRef.current) / 1000);
      lastSampleTsRef.current = tS;
      hlSnappedRef.current = true;
      activePointsRef.current = [
        origin,
        { x: tx, y: ty, pressure: 0.65, t_s: tS },
      ];
      lastRawWorldRef.current = { x: tx, y: ty };
      markOverlayDirty();
      return;
    }

    for (let idx = 0; idx < events.length; idx++) {
      const ev = events[idx];
      const world = screenToWorld(ev.clientX, ev.clientY);
      const lastRaw = lastRawWorldRef.current;
      const rawStepDist = lastRaw ? Math.hypot(world.x - lastRaw.x, world.y - lastRaw.y) : Infinity;
      if (rawStepDist < 0.28) {
        continue;
      }
      // Ignore feather-light digitizer lift-off tail drift when real pen lifts off the tablet surface
      if (
        ev.pointerType === 'pen' &&
        typeof ev.pressure === 'number' &&
        ev.pressure > 0 &&
        ev.pressure < 0.018 &&
        activePointsRef.current.length >= 6 &&
        rawStepDist < 4.5
      ) {
        continue;
      }
      lastRawWorldRef.current = { x: world.x, y: world.y };

      const rawPrev = activeRawPointsRef.current[activeRawPointsRef.current.length - 1]
        ?? activePointsRef.current[activePointsRef.current.length - 1];
      const evTs = Number.isFinite(ev.timeStamp) && ev.timeStamp > 0
        ? (ev.timeStamp - startTimeRef.current) / 1000
        : lastSampleTsRef.current + 0.008;
      const tS = Math.max(evTs, lastSampleTsRef.current + 0.008);
      lastSampleTsRef.current = tS;

      const { pressure: rawPressure, synthetic } = pressureEstRef.current.resolvePressure(
        ev.pressure,
        ev.pointerType,
        rawPrev,
        world.x,
        world.y,
        tS,
      );
      const pressure = synthetic ? rawPressure : applyPressureCurve(rawPressure, pressureCurveRef.current);
      if (synthetic) activeUsedSyntheticRef.current = true;
      const filtered = filterRef.current.filterSample(world.x, world.y, pressure, tS);
      activeRawPointsRef.current.push({
        x: world.x,
        y: world.y,
        pressure: filtered.pressure,
        t_s: tS,
      });
      const dispPrev = activePointsRef.current[activePointsRef.current.length - 1];
      if (!dispPrev || Math.hypot(filtered.x - dispPrev.x, filtered.y - dispPrev.y) >= 0.35) {
        activePointsRef.current.push({
          x: filtered.x,
          y: filtered.y,
          pressure: filtered.pressure,
          t_s: tS,
        });
      }
    }
    markOverlayDirty();
  };

  const finishStroke = (e?: React.PointerEvent<HTMLCanvasElement>) => {
    if (e && activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
      return;
    }
    activePointerIdRef.current = null;

    if (isPanningRef.current) {
      isPanningRef.current = false;
      return;
    }

    if (isErasingRef.current) {
      isErasingRef.current = false;
      lastEraserPosRef.current = null;

      if (precisionOriginalRemovedRef.current.size > 0 || precisionAddedIdsRef.current.size > 0) {
        const tempAddedSet = precisionAddedIdsRef.current;
        const removedOrigIds = Array.from(precisionOriginalRemovedRef.current);
        precisionOriginalRemovedRef.current = new Set();
        precisionAddedIdsRef.current = new Set();

        const survivingAddedIds: number[] = [];
        const deadTempIds = new Set<number>();
        for (const s of strokesRef.current) {
          if (tempAddedSet.has(s.id)) {
            if (s.deleted) {
              deadTempIds.add(s.id);
            } else {
              survivingAddedIds.push(s.id);
            }
          }
        }

        const expandedRemovedIds = collectOrphanedHiddenClusterStrokeIds(
          strokesRef.current,
          removedOrigIds,
        );
        const extraRemovedSet = new Set(expandedRemovedIds);
        if (deadTempIds.size > 0 || expandedRemovedIds.length > removedOrigIds.length) {
          for (const id of expandedRemovedIds) {
            pendingClustersRef.current.delete(id);
          }
          const cleaned = strokesRef.current
            .filter((s) => !deadTempIds.has(s.id))
            .map((s) => (extraRemovedSet.has(s.id) ? { ...s, deleted: true } : s));
          strokesRef.current = cleaned;
          setStrokes(cleaned);
          markDirty();
        }

        if (expandedRemovedIds.length > 0 || survivingAddedIds.length > 0) {
          historyRef.current.push({
            type: 'erase_segments',
            removedIds: expandedRemovedIds,
            addedIds: survivingAddedIds,
          });
          setHistoryTick((t) => t + 1);
        }
        return;
      }

      const erasedIds = Array.from(erasedIdsRef.current);
      erasedIdsRef.current = new Set();
      if (erasedIds.length > 0) {
        const expandedIds = collectOrphanedHiddenClusterStrokeIds(strokesRef.current, erasedIds);
        if (expandedIds.length > erasedIds.length) {
          const extraSet = new Set(expandedIds);
          for (const id of expandedIds) {
            pendingClustersRef.current.delete(id);
          }
          setStrokes((prev) => prev.map((s) => (extraSet.has(s.id) ? { ...s, deleted: true } : s)));
          markDirty();
        }
        historyRef.current.push({ type: 'delete_strokes', ids: expandedIds });
        setHistoryTick((t) => t + 1);
      }
      return;
    }

    if (moveSelectionRef.current) {
      const moved = moveSelectionRef.current;
      moveSelectionRef.current = null;
      if (Math.hypot(moved.totalDx, moved.totalDy) > 0.5 && selectedIdsRef.current.length > 0) {
        historyRef.current.push({
          type: 'move_strokes',
          ids: [...selectedIdsRef.current],
          dx: moved.totalDx,
          dy: moved.totalDy,
        });
        setHistoryTick((t) => t + 1);
      }
      markDirty();
      return;
    }

    if (selectMarqueeRef.current) {
      const m = selectMarqueeRef.current;
      selectMarqueeRef.current = null;
      const dist = Math.hypot(m.x1 - m.x0, m.y1 - m.y0);
      if (m.lasso && m.lasso.length >= 3) {
        const hits: number[] = [];
        for (const s of strokesRef.current) {
          if (s.deleted || s.displayPoints.length === 0) continue;
          if (polygonContainsStroke(s.displayPoints, m.lasso)) {
            hits.push(s.id);
          }
        }
        setSelectedIds(hits);
      } else if (dist < 6) {
        const thresh = Math.max(14 / zoomRef.current, 6);
        const hit = [...strokesRef.current]
          .reverse()
          .find((s) => !s.deleted && hitTestStroke(s.displayPoints, m.x0, m.y0, thresh));
        setSelectedIds(hit ? [hit.id] : []);
      } else {
        const rx0 = Math.min(m.x0, m.x1);
        const ry0 = Math.min(m.y0, m.y1);
        const rx1 = Math.max(m.x0, m.x1);
        const ry1 = Math.max(m.y0, m.y1);
        const hits: number[] = [];
        for (const s of strokesRef.current) {
          if (s.deleted || s.displayPoints.length === 0) continue;
          const [bx0, by0, bx1, by1] = boundingBox(s.displayPoints);
          if (!(bx1 < rx0 || bx0 > rx1 || by1 < ry0 || by0 > ry1)) {
            hits.push(s.id);
          }
        }
        setSelectedIds(hits);
      }
      markDirty();
      return;
    }

    if (shapeDragRef.current) {
      const drag = shapeDragRef.current;
      shapeDragRef.current = null;
      if (Math.hypot(drag.x1 - drag.x0, drag.y1 - drag.y0) > 4) {
        const tS = (performance.now() - startTimeRef.current) / 1000;
        const pts = buildShape(
          toolRef.current,
          drag.x0,
          drag.y0,
          drag.x1,
          drag.y1,
          tS,
          drag.constrain,
        );
        if (pts.length >= 2) {
          const id = nextStrokeIdRef.current++;
          const stroke: CanvasStroke = {
            id,
            mode: 'freehand',
            tool: 'pen',
            color: inkRef.current,
            baseWidth: widthRef.current,
            rawPoints: pts,
            displayPoints: pts,
            isBeautified: false,
            deleted: false,
            usedSyntheticPressure: false,
            lineStyle: penLineStyleRef.current,
          };
          setStrokes((prev) => [...prev, stroke]);
          historyRef.current.push({ type: 'add_stroke', id });
          setHistoryTick((t) => t + 1);
        }
      }
      markDirty();
      return;
    }

    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;

    const isHlTool = toolRef.current === 'highlighter';
    const wasHlSnapped = isHlTool && (Boolean(e?.shiftKey) || hlSnappedRef.current);
    hlSnappedRef.current = false;

    // Capture the final pointerup endpoint so fast short mouse/stylus strokes never lose their end segment
    if (
      wasHlSnapped &&
      activeRawPointsRef.current.length > 0
    ) {
      if (
        e &&
        e.type === 'pointerup' &&
        e.shiftKey &&
        Number.isFinite(e.clientX) &&
        Number.isFinite(e.clientY) &&
        (e.clientX !== 0 || e.clientY !== 0)
      ) {
        const origin = activeRawPointsRef.current[0];
        const worldEnd = screenToWorld(e.clientX, e.clientY);
        const dx = worldEnd.x - origin.x;
        const dy = worldEnd.y - origin.y;
        const tx = worldEnd.x;
        const ty = Math.abs(dy) < Math.abs(dx) * 0.45 ? origin.y : worldEnd.y;
        const tS = lastSampleTsRef.current + 0.008;
        activePointsRef.current = [
          origin,
          { x: tx, y: ty, pressure: 0.65, t_s: tS },
        ];
      }
      activeRawPointsRef.current = [...activePointsRef.current];
    } else if (
      e &&
      e.type === 'pointerup' &&
      Number.isFinite(e.clientX) &&
      Number.isFinite(e.clientY) &&
      (e.clientX !== 0 || e.clientY !== 0)
    ) {
      const worldEnd = screenToWorld(e.clientX, e.clientY);
      const lastRaw = lastRawWorldRef.current;
      const endDist = lastRaw ? Math.hypot(worldEnd.x - lastRaw.x, worldEnd.y - lastRaw.y) : 0;
      const isTabletLiftNoise =
        e.pointerType === 'pen' &&
        typeof e.pressure === 'number' &&
        e.pressure > 0 &&
        e.pressure < 0.015 &&
        activePointsRef.current.length >= 6 &&
        endDist < 4.5;
      if (!isTabletLiftNoise && endDist >= 0.75) {
        const rawPrev = activeRawPointsRef.current[activeRawPointsRef.current.length - 1]
          ?? activePointsRef.current[activePointsRef.current.length - 1];
        const evTs = Number.isFinite(e.timeStamp) && e.timeStamp > 0
          ? (e.timeStamp - startTimeRef.current) / 1000
          : lastSampleTsRef.current + 0.008;
        const tS = Math.max(evTs, lastSampleTsRef.current + 0.008);
        lastSampleTsRef.current = tS;
        const { pressure: rawPressure, synthetic } = pressureEstRef.current.resolvePressure(
          e.pressure,
          e.pointerType,
          rawPrev,
          worldEnd.x,
          worldEnd.y,
          tS,
        );
        const pressure = synthetic ? rawPressure : applyPressureCurve(rawPressure, pressureCurveRef.current);
        const filtered = filterRef.current.filterSample(worldEnd.x, worldEnd.y, pressure, tS);
        activeRawPointsRef.current.push({
          x: worldEnd.x,
          y: worldEnd.y,
          pressure: filtered.pressure,
          t_s: tS,
        });
        const dispPrev = activePointsRef.current[activePointsRef.current.length - 1];
        if (!dispPrev || Math.hypot(filtered.x - dispPrev.x, filtered.y - dispPrev.y) >= 0.45) {
          activePointsRef.current.push({
            x: filtered.x,
            y: filtered.y,
            pressure: filtered.pressure,
            t_s: tS,
          });
        }
      }
    }
    lastRawWorldRef.current = null;

    const dispPts = activePointsRef.current;
    const capturedRawPts = activeRawPointsRef.current;
    activePointsRef.current = [];
    activeRawPointsRef.current = [];
    const isHl = toolRef.current === 'highlighter';
    if (dispPts.length === 0 || (dispPts.length < 2 && capturedRawPts.length < 2 && isHl)) {
      markDirty();
      return;
    }
    const padSingle = (src: StrokePoint[]) =>
      src.length === 1
        ? [
            src[0],
            {
              x: src[0].x + 0.6,
              y: src[0].y + 0.6,
              pressure: src[0].pressure,
              t_s: src[0].t_s + 0.008,
            },
          ]
        : src;
    const rawPts = padSingle(capturedRawPts.length > 0 ? capturedRawPts : dispPts);
    const pts = padSingle(dispPts);
    const id = nextStrokeIdRef.current++;
    const currentMode: DrawMode = isHl ? 'freehand' : modeRef.current;
    const stroke: CanvasStroke = {
      id,
      mode: currentMode,
      tool: isHl ? 'highlighter' : 'pen',
      color: isHl ? highlighterRef.current : inkRef.current,
      baseWidth: isHl ? highlighterWidthRef.current : widthRef.current,
      rawPoints: rawPts,
      displayPoints: pts,
      isBeautified: false,
      deleted: false,
      usedSyntheticPressure: activeUsedSyntheticRef.current,
      opacity: isHl ? highlighterOpacityRef.current : undefined,
      lineStyle: !isHl ? penLineStyleRef.current : undefined,
    };

    setStrokes((prev) => [...prev, stroke]);
    historyRef.current.push({ type: 'add_stroke', id });
    setHistoryTick((t) => t + 1);

    const nowUp = performance.now();
    lastPenActivityMsRef.current = nowUp;

    if (currentMode === 'calligraphy' && !isHl) {
      pendingClustersRef.current.set(id, {
        id,
        points: rawPts,
        completedAtMs: nowUp,
      });
      scheduleClusterCheckRef.current();
    }
    markDirty();
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cx = rect.width * 0.5;
    const cy = rect.height * 0.5;
    const cursorOffsetX = e.clientX - rect.left - cx;
    const cursorOffsetY = e.clientY - rect.top - cy;

    const factor = e.deltaY < 0 ? 1.09 : 0.92;
    const prevZoom = zoomRef.current;
    const nextZoom = Math.min(Math.max(prevZoom * factor, 0.3), 4);
    const scale = nextZoom / prevZoom;

    setPan((prevPan) => ({
      x: cursorOffsetX - (cursorOffsetX - prevPan.x) * scale,
      y: cursorOffsetY - (cursorOffsetY - prevPan.y) * scale,
    }));
    setZoom(nextZoom);
  };

  const activeStrokes = useMemo(
    () => strokes.filter((s) => !s.deleted && s.displayPoints.length > 0),
    [strokes],
  );
  const beautifiedCount = useMemo(
    () => activeStrokes.filter((s) => s.isBeautified).length,
    [activeStrokes],
  );

  const canUndo = historyTick >= 0 && historyRef.current.canUndo();
  const canRedo = historyTick >= 0 && historyRef.current.canRedo();

  const isHighlighter = tool === 'highlighter';
  const swatches = isHighlighter
    ? QUICK_HIGHLIGHTER
    : background === 'dark'
      ? QUICK_PEN_DARK
      : QUICK_PEN_LIGHT;
  const activeSwatchColor = isHighlighter ? highlighterColor : inkColor;
  const isCustomColorActive = !swatches.some(
    (sw) => sw.value.toLowerCase() === activeSwatchColor.toLowerCase(),
  );

  const applyPickedColor = useCallback(
    (hex: string, rememberRecent = false) => {
      const normalized = hex.toLowerCase();
      if (isHighlighter) {
        setHighlighterColor(normalized);
      } else {
        setInkColor(normalized);
        let noteColorChange: { id: number; prevColor: string; nextColor: string } | undefined;
        if (selectedNoteId !== null) {
          const targetNote = smartNotesRef.current.find((n) => n.id === selectedNoteId);
          if (targetNote && targetNote.color.toLowerCase() !== normalized) {
            noteColorChange = { id: targetNote.id, prevColor: targetNote.color, nextColor: normalized };
          }
          setSmartNotes((prev) =>
            prev.map((n) => (n.id === selectedNoteId ? { ...n, color: normalized } : n)),
          );
          markDirty();
        }
        const styleChanges: Array<{
          id: number;
          prevColor: string;
          nextColor: string;
          prevWidth: number;
          nextWidth: number;
        }> = [];
        if (tool === 'select' && selectedIds.length > 0) {
          const selSet = new Set(selectedIds);
          for (const s of strokesRef.current) {
            if (selSet.has(s.id) && s.tool !== 'highlighter' && s.color.toLowerCase() !== normalized) {
              styleChanges.push({
                id: s.id,
                prevColor: s.color,
                nextColor: normalized,
                prevWidth: s.baseWidth,
                nextWidth: s.baseWidth,
              });
            }
          }
          setStrokes((prev) =>
            prev.map((s) =>
              selSet.has(s.id) && s.tool !== 'highlighter' ? { ...s, color: normalized } : s,
            ),
          );
          markDirty();
        }
        if (rememberRecent && (styleChanges.length > 0 || noteColorChange)) {
          historyRef.current.push({
            type: 'style_strokes',
            changes: styleChanges,
            ...(noteColorChange ? { noteColorChange } : {}),
          });
          setHistoryTick((t) => t + 1);
        }
      }
      if (rememberRecent) {
        setRecentColors((prev) => {
          const next = [normalized, ...prev.filter((c) => c.toLowerCase() !== normalized)].slice(0, 6);
          try {
            window.localStorage.setItem('caligraph.recentColors', JSON.stringify(next));
          } catch {
            // Ignore storage failures
          }
          return next;
        });
      }
    },
    [historyRef, isHighlighter, markDirty, selectedIds, selectedNoteId, setSmartNotes, setStrokes, tool],
  );

  return (
    <div
      className={
        hidden
          ? 'hidden'
          : 'flex flex-col flex-1 min-h-[540px] w-full bg-neutral-950'
      }
    >
      {/* Calm Single-Row Studio Toolbar — never wraps into stacked rows */}
      <div className="relative z-20 flex items-center justify-between gap-2 h-11 px-2.5 md:px-3 bg-neutral-900/95 border-b border-neutral-800 text-xs">
        {/* Left: Core Mode, AI Strength, and (on wide screens) Bella Scrittura style */}
        <div className="flex items-center gap-1.5 md:gap-2 min-w-0">
          {/* Calligraphy vs Freehand Toggle */}
          <div
            role="group"
            aria-label="Modalità di scrittura"
            className="flex items-center p-0.5 bg-neutral-950/90 border border-neutral-800 rounded-lg shrink-0"
          >
            <button
              type="button"
              onClick={() => setMode('calligraphy')}
              aria-pressed={mode === 'calligraphy'}
              aria-label="Calligrafia"
              title="Calligrafia"
              className={`flex items-center gap-1 px-2 py-1 rounded-md font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                mode === 'calligraphy'
                  ? 'bg-amber-500 text-neutral-950'
                  : 'text-neutral-300 hover:text-white'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Calligrafia</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('freehand')}
              aria-pressed={mode === 'freehand'}
              aria-label="Libero"
              title="Disegno Libero (nessuna trasformazione calligrafica)"
              className={`flex items-center gap-1 px-2 py-1 rounded-md font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                mode === 'freehand'
                  ? 'bg-neutral-100 text-neutral-950'
                  : 'text-neutral-300 hover:text-white'
              }`}
            >
              <PenTool className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Libero</span>
            </button>
          </div>

          <div className="w-px h-4 bg-neutral-800 shrink-0" />

          {/* Compact AI Strength Selector */}
          <div
            role="group"
            aria-label="Forza algoritmo AI e contesto"
            className="flex items-center gap-0.5 shrink-0"
          >
            {STRENGTH_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                title={opt.title}
                onClick={() => handleStrengthChange(opt.id)}
                aria-pressed={strength === opt.id}
                className={`px-2 py-1 rounded-md font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  strength === opt.id
                    ? 'bg-amber-500/20 text-amber-300'
                    : 'text-neutral-400 hover:text-white hover:bg-neutral-800/70'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Handwritten Typography Style inline on wide desktop only (otherwise inside Opzioni popover) */}
          {(strength === 'strong' || smartNotes.length > 0) && (() => {
            const hasComparableNotes = smartNotes.some((n) => n.sourceStrokeIds.length > 0);
            return (
              <>
                <div className="hidden xl:block w-px h-4 bg-neutral-800 shrink-0" />
                <div
                  role="group"
                  aria-label="Stile bella scrittura"
                  className="hidden xl:flex items-center gap-0.5 shrink-0"
                >
                  {NOTE_FONT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      title={opt.title}
                      style={{
                        fontFamily: opt.family,
                        fontStyle: opt.italic ? 'italic' : 'normal',
                        fontSize: opt.id === 'caveat' ? '14.5px' : opt.id === 'cormorant' ? '14px' : '13px',
                      }}
                      onClick={() => {
                        setNoteStyle(opt.id);
                        setShowOriginalInk(false);
                        markDirty();
                      }}
                      aria-pressed={noteStyle === opt.id && !(showOriginalInk && hasComparableNotes)}
                      className={`px-2 py-0.5 leading-5 rounded-md font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                        noteStyle === opt.id && !(showOriginalInk && hasComparableNotes)
                          ? 'bg-neutral-800 text-amber-300'
                          : 'text-neutral-400 hover:text-white hover:bg-neutral-800/60'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={!hasComparableNotes}
                    title={
                      hasComparableNotes
                        ? 'Confronta la tua scrittura originale con la versione ordinata'
                        : 'Scrivi una parola in modalità Forte per confrontare i tratti originali'
                    }
                    onClick={() => {
                      setShowOriginalInk(!showOriginalInk);
                      markDirty();
                    }}
                    aria-pressed={showOriginalInk && hasComparableNotes}
                    className={`ml-0.5 px-2 py-1 rounded-md font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                      showOriginalInk && hasComparableNotes
                        ? 'bg-amber-500/20 text-amber-300'
                        : 'text-neutral-400 hover:text-white hover:bg-neutral-800/60'
                    }`}
                  >
                    Originale
                  </button>
                </div>
              </>
            );
          })()}
        </div>

        {/* Right: Color Dots, Stroke Width, Undo/Redo, Clear & Settings Popover */}
        <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
          {/* Ink / Highlighter Swatches + Xournal++ Color Wheel Popover */}
          <div ref={colorPickerRef} className="relative flex items-center gap-1.5 px-1">
            {swatches.map((sw) => {
              const active = activeSwatchColor.toLowerCase() === sw.value.toLowerCase();
              return (
                <button
                  key={sw.value}
                  type="button"
                  title={sw.label}
                  aria-label={`Colore ${sw.label}`}
                  onClick={() => applyPickedColor(sw.value, false)}
                  className={`w-3.5 h-3.5 rounded-full transition-transform cursor-pointer border ${
                    sw.value === '#18181b' ? 'border-neutral-500/80' : 'border-transparent'
                  } ${
                    active
                      ? 'scale-110 ring-2 ring-amber-400 ring-offset-2 ring-offset-neutral-900'
                      : 'opacity-80 hover:opacity-100'
                  }`}
                  style={{ backgroundColor: sw.value }}
                />
              );
            })}
            <button
              type="button"
              onClick={() => setColorPickerOpen((o) => !o)}
              aria-expanded={colorPickerOpen}
              aria-label="Apri ruota colori e opzioni tratto"
              title="Ruota colori, opacità evidenziatore e stile tratto"
              className={`relative w-5 h-5 rounded-full flex items-center justify-center cursor-pointer transition-transform ${
                colorPickerOpen || isCustomColorActive
                  ? 'scale-110 ring-2 ring-amber-400 ring-offset-1 ring-offset-neutral-900'
                  : 'hover:scale-105 opacity-90 hover:opacity-100'
              }`}
              style={{
                background:
                  'conic-gradient(#ef4444, #f59e0b, #fde047, #4ade80, #38bdf8, #818cf8, #ec4899, #ef4444)',
              }}
            >
              <span
                className="w-2.5 h-2.5 rounded-full border border-neutral-950/70 shadow-sm"
                style={{ backgroundColor: activeSwatchColor }}
              />
            </button>

            {colorPickerOpen && (
              <ColorWheelPopover
                isHighlighter={isHighlighter}
                isDarkBg={background === 'dark'}
                activeColor={activeSwatchColor}
                recentColors={recentColors}
                highlighterWidth={highlighterWidth}
                highlighterOpacity={highlighterOpacity}
                penLineStyle={penLineStyle}
                onSelectColor={(hex, remember) => applyPickedColor(hex, Boolean(remember))}
                onHighlighterWidthChange={handleHighlighterWidthChange}
                onHighlighterOpacityChange={handleHighlighterOpacityChange}
                onPenLineStyleChange={handlePenLineStyleChange}
                onClose={() => setColorPickerOpen(false)}
              />
            )}
          </div>

          {/* Tool-aware Width / Eraser Controls (Eraser: mode + S..XL, Highlighter: S..XL, Pen: XS..XL) */}
          {tool === 'eraser' ? (
            <div className="flex items-center gap-1 shrink-0">
              <div
                role="group"
                aria-label="Modalità gomma"
                className="flex items-center p-0.5 bg-neutral-950/90 border border-neutral-800 rounded-lg shrink-0"
              >
                <button
                  type="button"
                  title="Gomma tratti interi (elimina tutto il tratto toccato)"
                  aria-pressed={eraserMode === 'stroke'}
                  onClick={() => handleEraserModeChange('stroke')}
                  className={`px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    eraserMode === 'stroke'
                      ? 'bg-neutral-800 text-amber-300'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  Tratto
                </button>
                <button
                  type="button"
                  title="Gomma normale (cancella solo la parte toccata dal cerchio)"
                  aria-pressed={eraserMode === 'precision'}
                  onClick={() => handleEraserModeChange('precision')}
                  className={`px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    eraserMode === 'precision'
                      ? 'bg-amber-500 text-neutral-950'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  Normale
                </button>
              </div>
              <div className="hidden md:flex items-center gap-0.5 shrink-0">
                {ERASER_SIZE_OPTIONS.map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    title={`Dimensione gomma ${opt.title}`}
                    aria-label={`Dimensione gomma ${opt.title}`}
                    aria-pressed={eraserRadius === opt.radius}
                    onClick={() => handleEraserRadiusChange(opt.radius)}
                    className={`min-w-6 h-6 px-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      eraserRadius === opt.radius
                        ? 'bg-neutral-800 text-amber-300'
                        : 'text-neutral-400 hover:text-white hover:bg-neutral-800/60'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="hidden md:flex items-center gap-0.5 shrink-0">
              {(isHighlighter ? HIGHLIGHTER_WIDTH_OPTIONS : PEN_WIDTH_OPTIONS).map((opt) => {
                const active = isHighlighter ? highlighterWidth === opt.w : baseWidth === opt.w;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    title={opt.title}
                    aria-label={`Spessore ${opt.title}`}
                    onClick={() =>
                      isHighlighter ? handleHighlighterWidthChange(opt.w) : setBaseWidth(opt.w)
                    }
                    className={`min-w-6 h-6 px-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      active
                        ? 'bg-neutral-800 text-amber-300'
                        : 'text-neutral-400 hover:text-white hover:bg-neutral-800/60'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          )}

          <div className="w-px h-4 bg-neutral-800 shrink-0" />

          {/* Ghost Icon Actions: Undo / Redo / Clear */}
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={handleUndo}
              disabled={!canUndo}
              aria-label="Annulla"
              title="Annulla (Ctrl+Z)"
              className="p-1.5 rounded-md text-neutral-300 hover:text-white hover:bg-neutral-800 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={!canRedo}
              aria-label="Ripristina"
              title="Ripristina (Ctrl+Y)"
              className="p-1.5 rounded-md text-neutral-300 hover:text-white hover:bg-neutral-800 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleClear}
              aria-label="Pulisci foglio"
              title="Pulisci foglio"
              className="p-1.5 rounded-md text-neutral-300 hover:text-rose-300 hover:bg-neutral-800 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Foglio & AI Settings Popover */}
          <div ref={settingsRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setSettingsOpen((o) => !o)}
              aria-expanded={settingsOpen}
              aria-label="Impostazioni foglio e scrittura"
              title="Sfondo, stile scrittura, AI e opzioni foglio"
              className={`flex items-center gap-1 px-2 py-1 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer ${
                settingsOpen
                  ? 'bg-neutral-800 text-amber-300'
                  : 'text-neutral-300 hover:text-white hover:bg-neutral-800'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Foglio</span>
            </button>

            {settingsOpen && (
              <CanvasSettingsPopover
                strength={strength}
                hasSmartNotes={smartNotes.length > 0}
                hasComparableNotes={smartNotes.some((n) => n.sourceStrokeIds.length > 0)}
                noteStyle={noteStyle}
                fontOptions={NOTE_FONT_OPTIONS}
                showOriginalInk={showOriginalInk}
                setNoteStyle={setNoteStyle}
                setShowOriginalInk={setShowOriginalInk}
                background={background}
                onBackgroundChange={handleBackgroundChange}
                hasBackgroundImage={Boolean(backgroundImage)}
                onAttachBackgroundImage={handleAttachBackgroundImage}
                onRemoveBackgroundImage={() => setBackgroundImage?.(undefined)}
                isHighlighter={isHighlighter}
                highlighterWidth={highlighterWidth}
                baseWidth={baseWidth}
                widthOptions={isHighlighter ? HIGHLIGHTER_WIDTH_OPTIONS : PEN_WIDTH_OPTIONS}
                onHighlighterWidthChange={handleHighlighterWidthChange}
                onBaseWidthChange={setBaseWidth}
                eraserMode={eraserMode}
                onEraserModeChange={handleEraserModeChange}
                eraserRadius={eraserRadius}
                onEraserRadiusChange={handleEraserRadiusChange}
                pointerProfile={pointerProfile}
                effectivePointerKind={effectivePointerKind}
                onPointerProfileChange={handlePointerProfileChange}
                pressureCurve={pressureCurve}
                onPressureCurveChange={handlePressureCurveChange}
                recognitionLang={recognitionLang}
                onRecognitionLangChange={handleRecognitionLangChange}
                personalLexiconCount={personalLexicon.size}
                onClearPersonalLexicon={handleClearPersonalLexicon}
                contextAiEnabled={contextAiEnabled}
                setContextAiEnabled={setContextAiEnabled}
                settleDelayMs={settleDelayMs}
                setSettleDelayMs={setSettleDelayMs}
                onLoadSample={() => {
                  abortInFlightAiAndResetQueue();
                  historyRef.current.clear();
                  setSelectedIds([]);
                  onLoadSample();
                  setHistoryTick((t) => t + 1);
                }}
                onClear={handleClear}
                onMarkDirty={markDirty}
                onClose={() => setSettingsOpen(false)}
              />
            )}
          </div>
        </div>
      </div>

      {/* Main Workspace: Left Xournal++ Tool Rail + Freeform Infinite Canvas */}
      <div className="flex flex-1 min-h-0 w-full">
        <CanvasToolRail
          tool={tool}
          setTool={setTool}
          selectMode={selectMode}
          setSelectMode={setSelectMode}
          eraserMode={eraserMode}
          notebookTitle={notebookTitle}
          onOpenNotebooks={onOpenNotebooks}
        />

        {/* Freeform Infinite Canvas */}
        <div
          ref={containerRef}
          className="relative flex-1 min-w-0 min-h-0 self-stretch overflow-hidden select-none"
          data-testid="canvas-container"
        >
          <canvas
            ref={canvasRef}
            data-testid="caligraph-canvas"
            data-stroke-count={activeStrokes.length}
            data-beautified-count={beautifiedCount}
            data-mode={mode}
            data-tool={tool}
            data-strength={strength}
            data-context-ai={contextAiEnabled ? 'on' : 'off'}
            data-background={background}
            data-pointer-type={effectivePointerKind}
            data-pointer-profile={pointerProfile}
            onPointerEnter={(ev) => {
              syncCustomCursor(ev.clientX, ev.clientY, ev.pointerType, ev.buttons > 0, ev.pressure, true);
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(ev) => {
              dragNoteRef.current = null;
              syncCustomCursor(ev.clientX, ev.clientY, ev.pointerType, false, 0.5, true);
              finishStroke(ev);
            }}
            onPointerCancel={(ev) => {
              dragNoteRef.current = null;
              syncCustomCursor(null, null, ev.pointerType, false, 0.5, false);
              finishStroke(ev);
            }}
            onPointerLeave={(ev) => {
              if (!isDrawingRef.current && !isErasingRef.current && !shapeDragRef.current) {
                syncCustomCursor(null, null, ev.pointerType, false, 0.5, false);
              }
            }}
            onDoubleClick={(ev) => {
              if (showOriginalInkRef.current) return;
              const world = screenToWorld(ev.clientX, ev.clientY);
              const hitNote = [...smartNotesRef.current]
                .reverse()
                .find(
                  (n) =>
                    (n.sourceStrokeIds.length === 0 || strengthRef.current === 'strong') &&
                    hitTestSmartNote(n, world.x, world.y, noteStyleRef.current, 10),
                );
              if (!hitNote) return;

              // Remove accidental tiny tap-dots left by Pen tool clicks during double-click
              const dotIdsToDrop = new Set<number>();
              const nowMs = performance.now();
              for (const [sid, entry] of pendingClustersRef.current.entries()) {
                if (nowMs - entry.completedAtMs > 1200) continue;
                const [bx0, by0, bx1, by1] = boundingBox(entry.points);
                if (
                  Math.hypot(bx1 - bx0, by1 - by0) < 8 &&
                  hitTestSmartNote(hitNote, (bx0 + bx1) * 0.5, (by0 + by1) * 0.5, noteStyleRef.current, 14)
                ) {
                  dotIdsToDrop.add(sid);
                }
              }
              if (dotIdsToDrop.size > 0) {
                for (const sid of dotIdsToDrop) {
                  pendingClustersRef.current.delete(sid);
                }
                setStrokes((prev) => prev.filter((s) => !dotIdsToDrop.has(s.id)));
                markDirty();
              }

              const rect = canvasRef.current?.getBoundingClientRect();
              if (!rect) return;
              const sx = rect.width * 0.5 + hitNote.x * zoomRef.current + panRef.current.x;
              const sy = rect.height * 0.5 + hitNote.y * zoomRef.current + panRef.current.y;
              setEditingNoteId(hitNote.id);
              setEditingNoteDraft(hitNote.text);
              setEditingNotePos({
                x: Math.max(12, Math.min(rect.width - 260, sx)),
                y: Math.max(12, Math.min(rect.height - 52, sy - 20)),
                fontSize: Math.max(16, Math.min(34, hitNote.fontSize * zoomRef.current * 0.72)),
              });
            }}
            onWheel={handleWheel}
            onContextMenu={(e) => e.preventDefault()}
            className={`absolute inset-0 w-full h-full block touch-none ${
              tool === 'pan' || isSpaceDown
                ? 'cursor-grab active:cursor-grabbing'
                : tool === 'select'
                  ? 'cursor-default'
                  : tool === 'text'
                    ? 'cursor-text'
                    : usesCustomCursor && !cursorTouchHidden
                      ? 'cursor-none'
                      : tool === 'eraser'
                        ? 'cursor-cell'
                        : 'cursor-crosshair'
            }`}
          />

          <CanvasCursor
            rootRef={cursorRootRef}
            pressureGroupRef={cursorPressureGroupRef}
            nibBodyRef={cursorNibBodyRef}
            pointerKind={effectivePointerKind}
            tool={tool}
            isDark={background === 'dark'}
            inkColor={inkColor}
            highlighterColor={highlighterColor}
            baseWidth={baseWidth}
            highlighterWidth={highlighterWidth}
            eraserMode={eraserMode}
            eraserRadius={eraserRadius}
            zoom={zoom}
          />

          {/* Inline Composer for Quick Text Tool (T) */}
          {newTextPos !== null && (
            <form
              style={{
                left: `${newTextPos.sx}px`,
                top: `${newTextPos.sy}px`,
              }}
              className="absolute z-20"
              onSubmit={(ev) => {
                ev.preventDefault();
                if (newTextCommittedRef.current) return;
                newTextCommittedRef.current = true;
                const cleaned = newTextDraft.replace(/\s+/g, ' ').trim();
                const targetPos = newTextPos;
                setNewTextPos(null);
                setNewTextDraft('');
                if (!cleaned) return;
                const assignedId = nextNoteIdRef.current++;
                const note: SmartNote = {
                  id: assignedId,
                  clusterId: assignedId,
                  text: cleaned,
                  x: targetPos.wx,
                  y: targetPos.wy,
                  fontSize: baseWidth >= 4 ? 42 : baseWidth <= 2.5 ? 28 : 34,
                  maxWidth: Math.max(240, cleaned.length * 22),
                  angleRad: 0,
                  color: inkColor,
                  sourceStrokeIds: [],
                  isMath: detectMathExpression(cleaned),
                };
                setSmartNotes((prev) => [...prev, note]);
                historyRef.current.push({ type: 'add_smart_note', note });
                setHistoryTick((t) => t + 1);
                markDirty();
              }}
            >
              <input
                ref={newTextInputRef}
                autoFocus
                type="text"
                placeholder="Scrivi titolo o nota..."
                value={newTextDraft}
                onChange={(ev) => setNewTextDraft(ev.target.value)}
                onKeyDown={(ev) => {
                  if (ev.key === 'Escape') {
                    ev.stopPropagation();
                    newTextCommittedRef.current = true;
                    setNewTextPos(null);
                    setNewTextDraft('');
                  }
                }}
                onBlur={() => {
                  if (newTextCommittedRef.current) return;
                  newTextCommittedRef.current = true;
                  const cleaned = newTextDraft.replace(/\s+/g, ' ').trim();
                  const targetPos = newTextPos;
                  setNewTextPos(null);
                  setNewTextDraft('');
                  if (!cleaned || !targetPos) return;
                  const assignedId = nextNoteIdRef.current++;
                  const note: SmartNote = {
                    id: assignedId,
                    clusterId: assignedId,
                    text: cleaned,
                    x: targetPos.wx,
                    y: targetPos.wy,
                    fontSize: baseWidth >= 4 ? 42 : baseWidth <= 2.5 ? 28 : 34,
                    maxWidth: Math.max(240, cleaned.length * 22),
                    angleRad: 0,
                    color: inkColor,
                    sourceStrokeIds: [],
                    isMath: detectMathExpression(cleaned),
                  };
                  setSmartNotes((prev) => [...prev, note]);
                  historyRef.current.push({ type: 'add_smart_note', note });
                  setHistoryTick((t) => t + 1);
                  markDirty();
                }}
                style={{
                  fontFamily:
                    noteStyle === 'caveat'
                      ? '"Caveat", cursive'
                      : noteStyle === 'cormorant'
                        ? '"Cormorant Garamond", Georgia, serif'
                        : '"Patrick Hand", "Plus Jakarta Sans", sans-serif',
                  fontStyle: noteStyle === 'cormorant' ? 'italic' : 'normal',
                  fontSize: '26px',
                  color: inkColor,
                }}
                className={`min-w-[220px] px-2.5 py-1 rounded-lg border outline-none shadow-xl ${
                  background === 'dark'
                    ? 'bg-neutral-900/95 border-amber-500 placeholder:text-neutral-500'
                    : 'bg-white/95 border-amber-600 placeholder:text-neutral-400'
                }`}
              />
            </form>
          )}

          {/* Direct Inline Editor for Double-Clicked Smart Notes (saves on Enter or blur, Escape cancels) */}
          {editingNoteId !== null && (() => {
            const commitInlineNoteEdit = () => {
              if (editingNoteCancelledRef.current) {
                editingNoteCancelledRef.current = false;
                return;
              }
              const cleaned = editingNoteDraft.replace(/\s+/g, ' ').trim();
              const targetId = editingNoteId;
              const existing = smartNotesRef.current.find((n) => n.id === targetId);
              setEditingNoteId(null);
              if (!existing) return;
              if (!cleaned) {
                deleteSmartNote(existing);
                return;
              }
              const nextIsMath = detectMathExpression(cleaned);
              if (cleaned !== existing.text || nextIsMath !== existing.isMath) {
                setSmartNotes((prev) =>
                  prev.map((n) =>
                    n.id === targetId ? { ...n, text: cleaned, isMath: nextIsMath } : n,
                  ),
                );
                historyRef.current.push({
                  type: 'edit_smart_note',
                  id: targetId,
                  prevText: existing.text,
                  nextText: cleaned,
                  prevIsMath: existing.isMath,
                  nextIsMath,
                });
                setHistoryTick((t) => t + 1);
                const updatedLex = learnPersonalPhrase(personalLexiconRef.current, cleaned);
                if (updatedLex !== personalLexiconRef.current) {
                  setPersonalLexicon(updatedLex);
                  savePersonalLexicon(updatedLex);
                }
              }
              markDirty();
            };
            return (
              <form
                style={{
                  left: `${editingNotePos.x}px`,
                  top: `${editingNotePos.y}px`,
                }}
                className="absolute z-20"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  commitInlineNoteEdit();
                }}
              >
                <input
                  autoFocus
                  type="text"
                  value={editingNoteDraft}
                  onFocus={(ev) => {
                    editingNoteCancelledRef.current = false;
                    ev.currentTarget.select();
                  }}
                  onChange={(ev) => setEditingNoteDraft(ev.target.value)}
                  onKeyDown={(ev) => {
                    if (ev.key === 'Escape') {
                      editingNoteCancelledRef.current = true;
                      setEditingNoteId(null);
                    }
                  }}
                  onBlur={commitInlineNoteEdit}
                  style={{ fontSize: `${editingNotePos.fontSize}px` }}
                  className={`min-w-[180px] px-2.5 py-1 rounded-lg border outline-none shadow-xl ${
                    background === 'dark'
                      ? 'bg-neutral-900/95 border-amber-500 text-amber-100'
                      : 'bg-white/95 border-amber-600 text-neutral-900'
                  }`}
                />
              </form>
            );
          })()}

          {/* Floating Selection Action Strip (only visible when strokes are selected) */}
          {selectedIds.length > 0 && (
            <div className="absolute top-3 right-4 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-neutral-900/95 border border-neutral-700 text-xs text-neutral-200 shadow-lg">
              <span className="font-mono tabular-nums text-amber-400 font-medium whitespace-nowrap">
                {selectedIds.length} selezionati
              </span>
              <span className="text-neutral-600" aria-hidden="true">·</span>
              <button
                type="button"
                onClick={handleBeautifySelection}
                className="flex items-center gap-1 px-2 py-1 rounded bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 whitespace-nowrap cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Abbellisci
              </button>
              <button
                type="button"
                onClick={handleDeleteSelection}
                className="flex items-center gap-1 px-2 py-1 rounded bg-rose-500/20 text-rose-300 hover:bg-rose-500/30 whitespace-nowrap cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Elimina
              </button>
              <button
                type="button"
                aria-label="Deseleziona"
                onClick={() => setSelectedIds([])}
                className="p-1 text-neutral-400 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Floating Selected Smart Note Action Strip */}
          {selectedIds.length === 0 && selectedNoteId !== null && (() => {
            const note = smartNotes.find((n) => n.id === selectedNoteId);
            if (!note) return null;
            return (
              <div className="absolute top-3 right-4 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-neutral-900/95 border border-neutral-700 text-xs text-neutral-200 shadow-lg">
                <span className="max-w-[140px] truncate text-amber-300 font-medium">
                  “{note.text}”
                </span>
                <span className="text-neutral-600" aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => {
                    const rect = canvasRef.current?.getBoundingClientRect();
                    if (!rect) return;
                    const sx = rect.width * 0.5 + note.x * zoomRef.current + panRef.current.x;
                    const sy = rect.height * 0.5 + note.y * zoomRef.current + panRef.current.y;
                    setEditingNoteId(note.id);
                    setEditingNoteDraft(note.text);
                    setEditingNotePos({
                      x: Math.max(12, Math.min(rect.width - 260, sx)),
                      y: Math.max(12, Math.min(rect.height - 52, sy - 20)),
                      fontSize: Math.max(16, Math.min(34, note.fontSize * zoomRef.current * 0.72)),
                    });
                  }}
                  className="px-2 py-1 rounded bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 whitespace-nowrap cursor-pointer"
                >
                  Modifica
                </button>
                <button
                  type="button"
                  onClick={() => deleteSmartNote(note)}
                  className="flex items-center gap-1 px-2 py-1 rounded bg-rose-500/20 text-rose-300 hover:bg-rose-500/30 whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Elimina
                </button>
                <button
                  type="button"
                  aria-label="Deseleziona nota"
                  onClick={() => setSelectedNoteId(null)}
                  className="p-1 text-neutral-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })()}

          {/* Quiet unboxed metadata overlay at bottom-left */}
          <div
            className={`pointer-events-none absolute bottom-3 left-4 right-64 flex items-center gap-2 whitespace-nowrap text-xs tabular-nums ${
              editingWord ? 'flex-wrap overflow-visible' : 'overflow-hidden'
            } ${
              background === 'dark' ? 'text-neutral-400' : 'text-neutral-600'
            }`}
          >
            <span>{activeStrokes.length} tratti</span>
            <span className="hidden sm:inline" aria-hidden="true">·</span>
            <span className="hidden sm:inline">{beautifiedCount} calligrafici</span>
            <span className="hidden md:inline" aria-hidden="true">·</span>
            <span className="hidden md:inline truncate">
              {tool === 'pen'
                ? mode === 'calligraphy'
                  ? `Calligrafia · ${STRENGTH_LABELS[strength]} (${settleDelayMs} ms)`
                  : 'Disegno Libero'
                : TOOL_LABELS[tool]}
            </span>
            {(contextStatus || externalNotice) && (
              <>
                <span aria-hidden="true">·</span>
                {editingWord && editableCluster ? (() => {
                  const applyManualClusterWord = (rawNext: string) => {
                    const nextText = rawNext.trim();
                    const cid = editableCluster.clusterId;
                    setEditingWord(false);
                    if (!nextText) return;
                    const rawGroup = strokesRef.current
                      .filter(
                        (s) =>
                          !s.deleted &&
                          !s.autoSpawned &&
                          s.clusterId === cid &&
                          s.mode === 'calligraphy' &&
                          s.tool !== 'highlighter' &&
                          s.rawPoints.length > 0,
                      )
                      .map((s) => ({ id: s.id, points: s.rawPoints }));
                    if (rawGroup.length === 0) return;
                    const groupIdSet = new Set(rawGroup.map((g) => g.id));
                    const refXHeight = computePageRefXHeight(groupIdSet);
                    const isMath = detectMathExpression(nextText);
                    const manualAi: AiContextResult = {
                      cluster_id: cid,
                      recognized_text: nextText,
                      context_type: isMath ? 'math' : 'word',
                      notes: 'Correzione manuale',
                      words: [{ text: nextText, stroke_ids: rawGroup.map((g) => g.id), is_diagram: false }],
                      stroke_corrections: [],
                    };
                    clusterAiResultsRef.current.set(cid, manualAi);
                    onUpdateClusterPayload(cid, manualAi);
                    setEditableCluster({ clusterId: cid, text: nextText });
                    setContextStatus(`Contesto: "${nextText}"`);
                    const updatedLex = learnPersonalPhrase(personalLexiconRef.current, nextText);
                    if (updatedLex !== personalLexiconRef.current) {
                      setPersonalLexicon(updatedLex);
                      savePersonalLexicon(updatedLex);
                    }
                    if (strengthRef.current === 'strong') {
                      upsertSmartNote(cid, nextText, rawGroup, refXHeight, isMath);
                    }
                    markDirty();
                  };
                  const alts = (clusterAlternativesRef.current.get(editableCluster.clusterId) ?? [])
                    .filter((a) => a !== editableCluster.text)
                    .slice(0, 4);
                  return (
                    <form
                      className="pointer-events-auto inline-flex items-center gap-1 flex-wrap"
                      onSubmit={(ev) => {
                        ev.preventDefault();
                        applyManualClusterWord(editDraft);
                      }}
                    >
                      <input
                        autoFocus
                        type="text"
                        value={editDraft}
                        onFocus={(ev) => ev.currentTarget.select()}
                        onChange={(ev) => setEditDraft(ev.target.value)}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Escape') setEditingWord(false);
                        }}
                        onBlur={() => setEditingWord(false)}
                        className={`px-1.5 py-0.5 text-xs border rounded outline-none ${
                          background === 'dark'
                            ? 'bg-neutral-900 border-amber-500/70 text-amber-200'
                            : 'bg-white border-amber-500 text-neutral-900'
                        }`}
                      />
                      {alts.map((alt) => (
                        <button
                          key={alt}
                          type="button"
                          onMouseDown={(ev) => {
                            ev.preventDefault();
                            applyManualClusterWord(alt);
                          }}
                          title={`Usa "${alt}"`}
                          className={`px-1.5 py-0.5 rounded border text-[11px] font-medium cursor-pointer transition-colors ${
                            background === 'dark'
                              ? 'border-neutral-700 bg-neutral-900 text-neutral-300 hover:border-amber-400 hover:text-amber-200'
                              : 'border-neutral-300 bg-white text-neutral-700 hover:border-amber-500 hover:text-amber-700'
                          }`}
                        >
                          {alt}
                        </button>
                      ))}
                    </form>
                  );
                })() : editableCluster && contextStatus ? (
                  <button
                    type="button"
                    title="Clicca per correggere la parola riconosciuta"
                    onClick={() => {
                      setEditDraft(editableCluster.text);
                      setEditingWord(true);
                    }}
                    className={`pointer-events-auto truncate underline decoration-dotted underline-offset-2 font-medium cursor-pointer ${
                      background === 'dark'
                        ? 'text-amber-400 hover:text-amber-300'
                        : 'text-amber-700 hover:text-amber-800'
                    }`}
                  >
                    {contextStatus}
                  </button>
                ) : (
                  <span
                    className={`truncate font-medium ${
                      background === 'dark' ? 'text-amber-400' : 'text-amber-700'
                    }`}
                  >
                    {contextStatus ?? externalNotice}
                  </span>
                )}
              </>
            )}
            <span className="hidden xl:inline" aria-hidden="true">·</span>
            <span className="hidden xl:inline">Spazio+trascina pan · rotella zoom</span>
          </div>

          {/* Subtle floating page pager + zoom control at bottom-right */}
          <div className="absolute bottom-3 right-4 flex items-center gap-1.5">
            {onAddPage && (
              <div
                role="group"
                aria-label="Navigazione pagine"
                className={`flex items-center gap-0.5 rounded-lg border px-1 py-0.5 text-xs backdrop-blur-sm ${
                  background === 'dark'
                    ? 'bg-neutral-900/85 border-neutral-800 text-neutral-300'
                    : 'bg-white/85 border-neutral-300/80 text-neutral-700 shadow-sm'
                }`}
              >
                <button
                  type="button"
                  aria-label="Pagina precedente"
                  title="Pagina precedente"
                  disabled={pageIndex <= 0}
                  onClick={onPrevPage}
                  className={`p-1 rounded-md transition-colors cursor-pointer disabled:opacity-30 disabled:pointer-events-none ${
                    background === 'dark'
                      ? 'hover:text-white hover:bg-neutral-800'
                      : 'hover:text-neutral-950 hover:bg-neutral-200/70'
                  }`}
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={onOpenNotebooks}
                  title="Gestisci pagine e quaderni"
                  className={`px-1 py-0.5 rounded-md font-mono tabular-nums text-[11px] font-medium transition-colors cursor-pointer ${
                    background === 'dark'
                      ? 'hover:text-white hover:bg-neutral-800'
                      : 'hover:text-neutral-950 hover:bg-neutral-200/70'
                  }`}
                >
                  {pageIndex + 1}/{pageCount}
                </button>
                <button
                  type="button"
                  aria-label="Pagina successiva"
                  title="Pagina successiva"
                  disabled={pageIndex >= pageCount - 1}
                  onClick={onNextPage}
                  className={`p-1 rounded-md transition-colors cursor-pointer disabled:opacity-30 disabled:pointer-events-none ${
                    background === 'dark'
                      ? 'hover:text-white hover:bg-neutral-800'
                      : 'hover:text-neutral-950 hover:bg-neutral-200/70'
                  }`}
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Nuova pagina"
                  title="Aggiungi nuova pagina"
                  onClick={onAddPage}
                  className={`p-1 rounded-md transition-colors cursor-pointer ${
                    background === 'dark'
                      ? 'text-amber-400 hover:bg-neutral-800'
                      : 'text-amber-700 hover:bg-neutral-200/70'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <div
              role="group"
              aria-label="Controllo zoom"
              className={`flex items-center gap-0.5 rounded-lg border px-1 py-0.5 text-xs backdrop-blur-sm ${
                background === 'dark'
                  ? 'bg-neutral-900/85 border-neutral-800 text-neutral-300'
                  : 'bg-white/85 border-neutral-300/80 text-neutral-700 shadow-sm'
              }`}
            >
              <button
                type="button"
                aria-label="Riduci zoom"
                title="Riduci zoom"
                onClick={() => setZoom((z) => Math.max(0.25, Number((z / 1.15).toFixed(2))))}
                className={`p-1 rounded-md transition-colors cursor-pointer ${
                  background === 'dark'
                    ? 'hover:text-white hover:bg-neutral-800'
                    : 'hover:text-neutral-950 hover:bg-neutral-200/70'
                }`}
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="Reimposta zoom al 100%"
                title="Reimposta zoom (100%)"
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
                className={`min-w-[42px] px-1 py-0.5 rounded-md font-mono tabular-nums text-[11px] font-medium transition-colors cursor-pointer ${
                  background === 'dark'
                    ? 'hover:text-white hover:bg-neutral-800'
                    : 'hover:text-neutral-950 hover:bg-neutral-200/70'
                }`}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                aria-label="Aumenta zoom"
                title="Aumenta zoom"
                onClick={() => setZoom((z) => Math.min(4, Number((z * 1.15).toFixed(2))))}
                className={`p-1 rounded-md transition-colors cursor-pointer ${
                  background === 'dark'
                    ? 'hover:text-white hover:bg-neutral-800'
                    : 'hover:text-neutral-950 hover:bg-neutral-200/70'
                }`}
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
