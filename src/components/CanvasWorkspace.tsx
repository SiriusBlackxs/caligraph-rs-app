import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  CornerUpRight,
  Maximize2,
  MoveUpRight,
  PenTool,
  Plus,
  Redo2,
  SlidersHorizontal,
  Sparkles,
  Spline,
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
  ArrowStyleDock,
  SmartNoteSelectionDock,
  StrokeSelectionDock,
} from './SelectionDock';
import { getCachedBounds, isGeometricShapeStroke } from '../engine/boundsCache';
import {
  boundingBox,
  estimateReferenceXHeight,
  extractSettledClusterGroups,
  groupClustersIntoOcrRows,
  type PendingStrokeEntry,
} from '../engine/geometry';
import {
  computeAlignmentGuides,
  type AlignmentResult,
} from '../engine/alignmentGuides';
import { StylusOneEuroFilter } from '../engine/filters';
import { collectOrphanedHiddenClusterStrokeIds, HistoryStack } from '../engine/history';
import { appendLassoPoint, polygonContainsStroke, type Point2D } from '../engine/lasso';
import {
  applyPersonalLexiconCorrection,
  clearPersonalLexiconStorage,
  learnPersonalPhrase,
  loadPersonalLexicon,
  savePersonalLexicon,
} from '../engine/personalLexicon';
import { applyPressureCurve, predictNextFrame, VelocityPressureEstimator } from '../engine/prediction';
import { drawRibbonOnCanvas } from '../engine/ribbon';
import { detectMathExpression } from '../engine/digitalInk';
import {
  LOCAL_ENGINE_IDS,
  RECOGNITION_ENGINE_MAP,
  computeStrokeClusterSignature,
  estimateDynamicMaxNewTokens,
  resolveEffectiveSettleDelayMs,
  resolveFallbackNotice,
} from '../engine/recognitionEngines';
import {
  isLocalEngineReady,
  recognizeStrokesWithOverlapSplit,
} from '../engine/localOcrClient';
import { useLocalOcrEngines } from '../hooks/useLocalOcrEngines';
import { useCanvasPreferences } from '../hooks/useCanvasPreferences';
import { describeEmptyOcrResult } from '../engine/latexFormat';
import { recognizeWithWebHandwritingCandidates } from '../engine/webHandwriting';
import {
  MIN_PINCH_ZOOM,
  computePinchCameraUpdate,
  computePinchSnapshot,
  shouldRejectPalmTouch,
  snapHighlighterEndpoint,
  type PinchSnapshot,
} from '../engine/touchGeometry';
import {
  alignNoteToSameLineNeighbor,
  appendNoteEraseMarks,
  buildSmartNoteFromCluster,
  computeMedianNoteFontSize,
  dedupeSmartNoteIds,
  drawSmartNoteOnCanvas,
  findMergeableRecentCluster,
  findMergeableRecentStrokeCluster,
  getRotatedSmartNoteWorldBounds,
  getSmartNoteCenter,
  getSmartNoteRotateHandle,
  hitTestSmartNote,
  NOTE_FONT_OPTIONS,
  reconcileNearbyMathNotes,
  resolveNoteFontCss,
  rotateSmartNoteAroundCenter,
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
import {
  MAX_BG_IMAGE_BYTES,
  MAX_BG_IMAGE_PIXELS,
  MAX_BG_IMAGE_SIDE,
  MAX_PDF_UPLOAD_BYTES,
  isSafeBgDataUrl,
} from '../engine/limits';
import {
  applyRotationToStrokes,
  applyScaleToStrokes,
  applyTranslationToStrokes,
  cloneSmartNoteWithOffset,
  cloneStrokesWithOffset,
  getResizeHandles,
  getRotateHandle,
  hitTestResizeHandle,
  hitTestRotateHandle,
  normalizeAngleDeg,
  rotatePointsAroundCenter,
  scalePointsFromAnchor,
  snapAngleRad,
  type Bounds2D,
  type ResizeCorner,
} from '../engine/transform';
import type {
  AiClusterPayload,
  AiContextResult,
  ArrowStyle,
  BeautifyStrength,
  CanvasBackground,
  CanvasStroke,
  CanvasTool,
  DrawMode,
  EraserMode,
  NoteEraseMark,
  NoteFontStyle,
  PressureCurveMode,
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
  externalNoticeLevel?: 'info' | 'error';
  onClearNotice?: () => void;
  notebookTitle?: string;
  pageIndex?: number;
  pageCount?: number;
  onPrevPage?: () => void;
  onNextPage?: () => void;
  onAddPage?: () => void;
  onOpenNotebooks?: () => void;
  hidden?: boolean;
  shortcutsDisabled?: boolean;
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
  { id: 'strong', label: 'Forte', title: 'Appunti ordinati: riconoscimento locale offline in bella scrittura leggibile' },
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

const ARROW_STYLE_OPTIONS: Array<{
  id: ArrowStyle;
  label: string;
  title: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'note', label: 'Appunti', title: 'Freccia da appunti morbida e curva', icon: Spline },
  { id: 'curved', label: 'Curva', title: 'Freccia ad arco pulita', icon: CornerUpRight },
  { id: 'straight', label: 'Dritta', title: 'Freccia dritta classica', icon: MoveUpRight },
  { id: 'double', label: 'Doppia', title: 'Freccia bidirezionale', icon: ArrowLeftRight },
];

function buildShape(
  tool: CanvasTool,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  tS: number,
  constrain: boolean,
  arrowStyle: ArrowStyle = 'note',
  arrowCurveFlip = false,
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
      return buildArrowPoints(x0, y0, tx, ty, tS, arrowStyle, arrowCurveFlip);
    case 'rect':
      return buildRectPoints(x0, y0, tx, ty, tS);
    case 'ellipse':
      return buildEllipsePoints(x0, y0, tx, ty, tS);
    default:
      return [];
  }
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
  externalNoticeLevel = 'info',
  onClearNotice,
  notebookTitle,
  pageIndex = 0,
  pageCount = 1,
  onPrevPage,
  onNextPage,
  onAddPage,
  onOpenNotebooks,
  hidden = false,
  shortcutsDisabled = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [tool, setTool] = useState<CanvasTool>('pen');
  const [selectMode, setSelectMode] = useState<SelectMode>('rect');
  const pendingManualOcrRef = useRef<
    Map<
      number,
      {
        clusterId: number;
        input: Array<{ id: number; points: StrokePoint[] }>;
        targetStrength: BeautifyStrength;
        refXHeight?: number;
        isMergeUpdate: boolean;
      }
    >
  >(new Map());
  const [pendingManualCount, setPendingManualCount] = useState<number>(0);
  const localOcrCacheRef = useRef<Map<string, { text: string; isMathModel: boolean }>>(new Map());
  const {
    recognitionLang,
    recognitionLangRef,
    recognitionEngine,
    recognitionEngineRef,
    recognitionTriggerMode,
    recognitionTriggerModeRef,
    localEngineStates,
    localEngineStatesRef,
    handleRecognitionLangChange,
    handleRecognitionEngineChange,
    handleRecognitionTriggerModeChange,
    handleLoadLocalEngine,
    handleDeactivateLocalEngine,
    handleUnloadLocalEngine,
    handleRestartLocalEngine,
    handleSwitchEngineDevice,
  } = useLocalOcrEngines({
    onAbortActiveEngine: () => {
      for (const ctrl of clusterAbortControllersRef.current.values()) {
        ctrl.abort();
      }
      clusterAbortControllersRef.current.clear();
      pendingManualOcrRef.current.clear();
      setPendingManualCount(0);
      setEditableCluster(null);
      setEditingWord(false);
      setContextStatus(null);
    },
  });
  const [personalLexicon, setPersonalLexicon] = useState<Set<string>>(() =>
    loadPersonalLexicon(),
  );
  const [inkColor, setInkColor] = useState<string>(
    background === 'dark' ? '#f4f4f5' : '#18181b',
  );
  const [highlighterColor, setHighlighterColor] = useState<string>('#fde047');
  const [arrowCurveFlip, setArrowCurveFlip] = useState<boolean>(false);
  const markDirtyRef = useRef<() => void>(() => {});
  const {
    eraserMode,
    eraserRadius,
    highlighterWidth,
    highlighterOpacity,
    penLineStyle,
    arrowStyle,
    snapGuidesEnabled,
    recentColors,
    pointerProfile,
    pressureCurve,
    handlePressureCurveChange,
    handlePointerProfileChange,
    handleHighlighterWidthChange,
    handleEraserModeChange,
    handleEraserRadiusChange,
    handleHighlighterOpacityChange,
    handlePenLineStyleChange,
    handleArrowStyleChange,
    handleSnapGuidesChange,
    rememberRecentColor,
  } = useCanvasPreferences({
    onSnapDisabled: () => {
      activeGuidesRef.current = null;
    },
    onMarkDirty: () => {
      markDirtyRef.current();
    },
    onExplicitPointerProfile: () => {
      setCursorTouchHidden(false);
    },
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
  const [selectionAngleRad, setSelectionAngleRad] = useState<number>(0);
  const selectionAngleRadRef = useRef<number>(0);
  selectionAngleRadRef.current = selectionAngleRad;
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
  const closeColorPicker = useCallback(() => setColorPickerOpen(false), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const [detectedPointerKind, setDetectedPointerKind] = useState<ActivePointerKind>('mouse');
  const [cursorTouchHidden, setCursorTouchHidden] = useState<boolean>(false);
  const [newTextPos, setNewTextPos] = useState<{
    id: number;
    sx: number;
    sy: number;
    wx: number;
    wy: number;
  } | null>(null);
  const [newTextDraft, setNewTextDraft] = useState<string>('');
  const newTextPosRef = useRef(newTextPos);
  newTextPosRef.current = newTextPos;
  const newTextDraftRef = useRef(newTextDraft);
  newTextDraftRef.current = newTextDraft;
  const newTextInputRef = useRef<HTMLInputElement | null>(null);
  const newTextSessionSeqRef = useRef<number>(1);
  const newTextCommittedIdRef = useRef<number>(-1);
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
      const rect = containerRectRef.current ?? container.getBoundingClientRect();
      containerRectRef.current = rect;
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

  const [confirmClearToolbar, setConfirmClearToolbar] = useState<boolean>(false);
  useEffect(() => {
    if (!confirmClearToolbar) return;
    const t = window.setTimeout(() => setConfirmClearToolbar(false), 3000);
    return () => window.clearTimeout(t);
  }, [confirmClearToolbar]);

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
  const dragNoteRef = useRef<{
    noteId: number;
    startPointerX: number;
    startPointerY: number;
    startNoteX: number;
    startNoteY: number;
  } | null>(null);
  const snapGuidesEnabledRef = useRef<boolean>(snapGuidesEnabled);
  snapGuidesEnabledRef.current = snapGuidesEnabled;
  const activeGuidesRef = useRef<AlignmentResult | null>(null);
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
  const arrowStyleRef = useRef<ArrowStyle>(arrowStyle);
  arrowStyleRef.current = arrowStyle;
  const arrowCurveFlipRef = useRef<boolean>(arrowCurveFlip);
  arrowCurveFlipRef.current = arrowCurveFlip;
  const hlSnappedRef = useRef<boolean>(false);
  const hlShiftStartRef = useRef<boolean>(false);
  const touchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStateRef = useRef<PinchSnapshot | null>(null);
  const finishStrokeRef = useRef<((e?: React.PointerEvent<HTMLCanvasElement>) => void) | null>(null);
  const widthRef = useRef(baseWidth);
  widthRef.current = baseWidth;
  const settleDelayRef = useRef(settleDelayMs);
  settleDelayRef.current = settleDelayMs;
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  const shortcutsDisabledRef = useRef(shortcutsDisabled);
  shortcutsDisabledRef.current = shortcutsDisabled;

  const allocateNextNoteId = useCallback((existing: ReadonlyArray<SmartNote> = smartNotesRef.current): number => {
    let maxExisting = 9999;
    for (const n of existing) {
      if (n.id > maxExisting) maxExisting = n.id;
      if (n.clusterId > maxExisting) maxExisting = n.clusterId;
    }
    if (maxExisting >= nextNoteIdRef.current) {
      nextNoteIdRef.current = maxExisting + 1;
    }
    return nextNoteIdRef.current++;
  }, []);

  const upsertSmartNote = useCallback(
    (
      clusterId: number,
      text: string,
      clusterStrokes: ReadonlyArray<{ id: number; points: readonly StrokePoint[] }>,
      refXHeight?: number,
      isMath = false,
      preferredColor?: string,
    ): SmartNote | null => {
      const firstId = clusterStrokes[0]?.id;
      const strokeMatch =
        firstId !== undefined ? strokesRef.current.find((s) => s.id === firstId) : undefined;
      const color = preferredColor ?? strokeMatch?.color ?? inkRef.current;
      const prev = smartNotesRef.current;
      const assignedId = allocateNextNoteId(prev);
      const effectiveIsMath = isMath || detectMathExpression(text);
      const pageAnchorFontSize = computeMedianNoteFontSize(prev, clusterId);
      const built = buildSmartNoteFromCluster(
        assignedId,
        clusterId,
        text,
        clusterStrokes,
        color,
        refXHeight,
        effectiveIsMath,
        pageAnchorFontSize,
      );
      if (!built) return null;
      const aligned = alignNoteToSameLineNeighbor(built, prev, noteStyleRef.current);
      const existingIdx = prev.findIndex((n) => n.clusterId === clusterId);
      const savedNote: SmartNote =
        existingIdx >= 0 ? { ...aligned, id: prev[existingIdx].id } : aligned;
      let nextNotes: SmartNote[];
      if (existingIdx >= 0) {
        nextNotes = [...prev];
        nextNotes[existingIdx] = savedNote;
      } else {
        nextNotes = [...prev, savedNote];
      }
      const reconciled = savedNote.isMath ? reconcileNearbyMathNotes(nextNotes, savedNote) : nextNotes;
      smartNotesRef.current = reconciled;
      setSmartNotes(reconciled);
      const nowReveal = performance.now();
      noteRevealStartRef.current.set(clusterId, nowReveal);
      recentClusterTimeRef.current.set(clusterId, nowReveal);
      dirtyRef.current = true;
      scheduleRenderRef.current();
      return savedNote;
    },
    [allocateNextNoteId, setSmartNotes],
  );

  const activePointsRef = useRef<StrokePoint[]>([]);
  const activeRawPointsRef = useRef<StrokePoint[]>([]);
  const isDrawingRef = useRef<boolean>(false);
  const isErasingRef = useRef<boolean>(false);
  const erasedIdsRef = useRef<Set<number>>(new Set());
  const precisionOriginalRemovedRef = useRef<Set<number>>(new Set());
  const precisionAddedIdsRef = useRef<Set<number>>(new Set());
  const precisionNotePrevMarksRef = useRef<Map<number, NoteEraseMark[] | undefined>>(new Map());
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
  const personalLexiconRef = useRef<Set<string>>(personalLexicon);
  personalLexiconRef.current = personalLexicon;
  const bgImageElRef = useRef<HTMLImageElement | null>(null);
  const docGenerationRef = useRef<number>(docGeneration);
  docGenerationRef.current = docGeneration;
  const editingNoteCancelledRef = useRef<boolean>(false);
  const editingNoteCommittedRef = useRef<boolean>(false);
  const editWordCommittedRef = useRef<boolean>(false);
  const selectMarqueeRef = useRef<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    lasso?: Point2D[];
  } | null>(null);
  const moveSelectionRef = useRef<{
    startPointerX: number;
    startPointerY: number;
    totalDx: number;
    totalDy: number;
    snapshots: Map<number, { prevRaw: StrokePoint[]; prevDisplay: StrokePoint[] }>;
  } | null>(null);
  const resizeSelectionRef = useRef<{
    corner: ResizeCorner;
    anchorX: number;
    anchorY: number;
    initHandleDx: number;
    initHandleDy: number;
    lastScaleX: number;
    lastScaleY: number;
    changed: boolean;
    snapshots: Map<number, { prevRaw: StrokePoint[]; prevDisplay: StrokePoint[] }>;
  } | null>(null);
  const rotateSelectionRef = useRef<{
    centerX: number;
    centerY: number;
    startPointerAngle: number;
    deltaAngleRad: number;
    changed: boolean;
    snapshots: Map<number, { prevRaw: StrokePoint[]; prevDisplay: StrokePoint[] }>;
  } | null>(null);
  const rotateNoteRef = useRef<{
    noteId: number;
    centerX: number;
    centerY: number;
    startPointerAngle: number;
    prevAngleRad: number;
    prevX: number;
    prevY: number;
    nextAngleRad: number;
    nextX: number;
    nextY: number;
    changed: boolean;
  } | null>(null);
  const clipboardRef = useRef<{
    strokes: CanvasStroke[];
    note: SmartNote | null;
    pasteCount: number;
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
  const clusterAbortControllersRef = useRef<Map<number, AbortController>>(new Map());
  const clusterRequestSeqRef = useRef<Map<number, number>>(new Map());
  const recentClusterTimeRef = useRef<Map<number, number>>(new Map());
  const noteRevealStartRef = useRef<Map<number, number>>(new Map());
  const isMountedRef = useRef<boolean>(true);
  const clusterTimerRef = useRef<number | null>(null);
  const scheduleClusterCheckRef = useRef<() => void>(() => {});
  const latestAiRequestClusterIdRef = useRef<number | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const lastPenActivityMsRef = useRef<number>(0);
  const highlightsRef = useRef<SettleHighlight[]>([]);
  const containerRectRef = useRef<DOMRect | null>(null);
  const canvasRectRef = useRef<DOMRect | null>(null);
  const cameraRafRef = useRef<number>(0);
  const flushCameraToReact = useCallback(() => {
    if (cameraRafRef.current !== 0) {
      window.cancelAnimationFrame(cameraRafRef.current);
      cameraRafRef.current = 0;
    }
    setPan(panRef.current);
    setZoom(zoomRef.current);
  }, []);
  const scheduleCameraToReact = useCallback(() => {
    if (cameraRafRef.current !== 0) return;
    cameraRafRef.current = window.requestAnimationFrame(() => {
      cameraRafRef.current = 0;
      setPan(panRef.current);
      setZoom(zoomRef.current);
    });
  }, []);
  const pendingStrokesCommitRef = useRef<CanvasStroke[] | null>(null);
  const pendingNotesCommitRef = useRef<SmartNote[] | null>(null);
  const flushPendingTransformsToReact = useCallback(() => {
    if (pendingStrokesCommitRef.current !== null) {
      const next = pendingStrokesCommitRef.current;
      pendingStrokesCommitRef.current = null;
      strokesRef.current = next;
      setStrokes(next);
    }
    if (pendingNotesCommitRef.current !== null) {
      const next = pendingNotesCommitRef.current;
      pendingNotesCommitRef.current = null;
      smartNotesRef.current = next;
      setSmartNotes(next);
    }
  }, [setSmartNotes, setStrokes]);
  const calligraphyModRef = useRef<typeof import('../engine/calligraphy') | null>(null);
  const lexiconModRef = useRef<typeof import('../engine/lexicon') | null>(null);
  const calligraphyLoadPromiseRef = useRef<Promise<{
    calligraphy: typeof import('../engine/calligraphy');
    lexicon: typeof import('../engine/lexicon');
  }> | null>(null);
  const ensureCalligraphyModules = useCallback(() => {
    if (calligraphyModRef.current && lexiconModRef.current) {
      return Promise.resolve({
        calligraphy: calligraphyModRef.current,
        lexicon: lexiconModRef.current,
      });
    }
    if (!calligraphyLoadPromiseRef.current) {
      calligraphyLoadPromiseRef.current = Promise.all([
        import('../engine/calligraphy'),
        import('../engine/lexicon'),
      ])
        .then(([calligraphy, lexicon]) => {
          calligraphyModRef.current = calligraphy;
          lexiconModRef.current = lexicon;
          return { calligraphy, lexicon };
        })
        .catch((err) => {
          calligraphyLoadPromiseRef.current = null;
          throw err;
        });
    }
    return calligraphyLoadPromiseRef.current;
  }, []);
  const staticCacheCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const staticCacheDirtyRef = useRef<boolean>(true);
  const dirtyRef = useRef<boolean>(true);
  const scheduleRenderRef = useRef<() => void>(() => {});
  const markDirty = useCallback(() => {
    staticCacheDirtyRef.current = true;
    dirtyRef.current = true;
    scheduleRenderRef.current();
  }, []);
  markDirtyRef.current = markDirty;
  const markOverlayDirty = useCallback(() => {
    dirtyRef.current = true;
    scheduleRenderRef.current();
  }, []);

  const handleClearPersonalLexicon = useCallback(() => {
    setPersonalLexicon(new Set());
    clearPersonalLexiconStorage();
  }, []);

  const handleAttachBackgroundImage = useCallback(
    (file: File) => {
      if (!setBackgroundImage) return;
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
      const maxBytes = isPdf ? MAX_PDF_UPLOAD_BYTES : MAX_BG_IMAGE_BYTES;
      if (file.size > maxBytes) {
        setContextStatus(isPdf ? 'PDF troppo grande (limite 30 MB)' : 'Immagine troppo grande (limite 15 MB)');
        return;
      }
      const startDocGen = docGenerationRef.current;
      const isStale = () => docGenerationRef.current !== startDocGen || !isMountedRef.current;
      if (isPdf) {
        void import('../engine/pdfImport')
          .then(({ renderPdfFileToImages }) => renderPdfFileToImages(file, { maxPages: 1 }))
          .then((pages) => {
            if (isStale()) return;
            if (pages[0]) {
              setBackgroundImage(pages[0].dataUrl);
            } else {
              setContextStatus('Nessuna pagina leggibile nel PDF');
            }
          })
          .catch(() => {
            if (isStale()) return;
            setContextStatus('Impossibile leggere il PDF selezionato');
          });
        return;
      }
      const isSupportedImageType =
        /^image\/(?:png|jpeg|webp)$/i.test(file.type) ||
        (!file.type && /\.(?:png|jpe?g|webp)$/i.test(file.name));
      if (!isSupportedImageType) {
        setContextStatus('Usa immagini PNG, JPEG o WebP');
        return;
      }

      const drawToDataUrl = (source: CanvasImageSource, srcW: number, srcH: number): boolean => {
        if (isStale()) return false;
        if (
          srcW <= 0 ||
          srcH <= 0 ||
          srcW > MAX_BG_IMAGE_SIDE ||
          srcH > MAX_BG_IMAGE_SIDE ||
          srcW * srcH > MAX_BG_IMAGE_PIXELS
        ) {
          setContextStatus('Risoluzione immagine troppo elevata (max 8192 px)');
          return false;
        }
        const maxDim = 1400;
        const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
        const w = Math.max(1, Math.round(srcW * scale));
        const h = Math.max(1, Math.round(srcH * scale));
        const off = document.createElement('canvas');
        off.width = w;
        off.height = h;
        const ctx = off.getContext('2d');
        if (ctx && !isStale()) {
          // Fill white behind transparent PNG/WebP before encoding as JPEG so transparency doesn't turn black
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(source, 0, 0, w, h);
          setBackgroundImage(off.toDataURL('image/jpeg', 0.78));
        }
        off.width = 0;
        off.height = 0;
        return true;
      };

      // Prefer createImageBitmap with resize check when supported to avoid decoding huge rasters directly
      if (typeof createImageBitmap === 'function') {
        let settled = false;
        const timeout = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          setContextStatus('Tempo scaduto nel caricamento dell’immagine');
        }, 12_000);
        void createImageBitmap(file)
          .then((bitmap) => {
            if (settled) {
              bitmap.close();
              return;
            }
            settled = true;
            window.clearTimeout(timeout);
            try {
              drawToDataUrl(bitmap, bitmap.width, bitmap.height);
            } finally {
              bitmap.close();
            }
          })
          .catch(() => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timeout);
            setContextStatus('Impossibile aprire l’immagine selezionata');
          });
        return;
      }

      const objUrl = URL.createObjectURL(file);
      const img = new Image();
      let settled = false;
      const cleanup = () => {
        window.clearTimeout(timeout);
        img.onload = null;
        img.onerror = null;
        URL.revokeObjectURL(objUrl);
      };
      const timeout = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        setContextStatus('Tempo scaduto nel caricamento dell’immagine');
      }, 12_000);
      img.onload = () => {
        if (settled) return;
        settled = true;
        try {
          drawToDataUrl(img, img.naturalWidth, img.naturalHeight);
        } finally {
          cleanup();
        }
      };
      img.onerror = () => {
        if (settled) return;
        settled = true;
        cleanup();
        setContextStatus('Impossibile aprire l’immagine selezionata');
      };
      img.src = objUrl;
    },
    [setBackgroundImage],
  );

  useEffect(() => {
    bgImageElRef.current = null;
    markDirty();
    if (!backgroundImage || !isSafeBgDataUrl(backgroundImage)) {
      return;
    }
    const img = new Image();
    img.onload = () => {
      bgImageElRef.current = img;
      markDirty();
    };
    img.onerror = () => {
      bgImageElRef.current = null;
      markDirty();
    };
    img.src = backgroundImage;
    return () => {
      img.onload = null;
      img.onerror = null;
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
    for (const controller of clusterAbortControllersRef.current.values()) {
      controller.abort();
    }
    clusterAbortControllersRef.current.clear();
    clusterRequestSeqRef.current.clear();
    recentClusterTimeRef.current.clear();
    noteRevealStartRef.current.clear();
    if (clusterTimerRef.current !== null) {
      window.clearTimeout(clusterTimerRef.current);
      clusterTimerRef.current = null;
    }
    latestAiRequestClusterIdRef.current = null;
    pendingClustersRef.current.clear();
    pendingManualOcrRef.current.clear();
    setPendingManualCount(0);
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
      isMergeUpdate = false,
    ) => {
      if (input.length === 0) return;
      const existingCtrl = clusterAbortControllersRef.current.get(clusterId);
      if (existingCtrl) {
        existingCtrl.abort();
        clusterAbortControllersRef.current.delete(clusterId);
      }
      // Snapshot input device type from the cluster's actual strokes instead of reading mutable ref later
      const inputIdSet = new Set(input.map((s) => s.id));
      let mouseCount = 0;
      let stylusCount = 0;
      for (const s of strokesRef.current) {
        if (inputIdSet.has(s.id)) {
          if (s.usedSyntheticPressure) mouseCount++;
          else stylusCount++;
        }
      }
      const capturedInputKind: 'mouse' | 'stylus' =
        mouseCount > 0 || stylusCount > 0
          ? mouseCount >= stylusCount
            ? 'mouse'
            : 'stylus'
          : activeUsedSyntheticRef.current
            ? 'mouse'
            : 'stylus';
      const requestEpoch = sessionEpochRef.current;
      const requestSeq = (clusterRequestSeqRef.current.get(clusterId) ?? 0) + 1;
      clusterRequestSeqRef.current.set(clusterId, requestSeq);
      latestAiRequestClusterIdRef.current = clusterId;
      const selectedAtStart = recognitionEngineRef.current;
      const willUseLocalAtStart =
        selectedAtStart !== 'auto' && isLocalEngineReady(selectedAtStart);
      setEditableCluster(null);
      setEditingWord(false);
      setContextStatus(
        willUseLocalAtStart
          ? `Lettura con ${RECOGNITION_ENGINE_MAP[selectedAtStart].label}…`
          : 'Riconoscimento testo...',
      );
      const controller = new AbortController();
      clusterAbortControllersRef.current.set(clusterId, controller);
      const timeoutMs = 16000;
      const timeoutId = willUseLocalAtStart
        ? null
        : window.setTimeout(() => controller.abort(), timeoutMs);

      const isStaleRequest = () =>
        !isMountedRef.current ||
        controller.signal.aborted ||
        requestEpoch !== sessionEpochRef.current ||
        clusterRequestSeqRef.current.get(clusterId) !== requestSeq;

      const applyResolvedAiResult = (remappedResult: AiContextResult, engineLabel?: string) => {
        if (isStaleRequest()) return;
        const inputIdSet = new Set(input.map((s) => s.id));
        const liveSourceMap = new Map<number, { id: number; points: StrokePoint[] }>();
        for (const s of strokesRef.current) {
          if (
            !s.deleted &&
            !s.autoSpawned &&
            (s.clusterId === clusterId || inputIdSet.has(s.id)) &&
            s.mode === 'calligraphy' &&
            s.tool !== 'highlighter' &&
            s.rawPoints.length >= 2
          ) {
            liveSourceMap.set(s.id, { id: s.id, points: s.rawPoints });
          }
        }
        // Never recreate ghost SmartNotes or status labels if all strokes were deleted/undone mid-OCR
        if (liveSourceMap.size === 0) return;

        clusterAiResultsRef.current.set(clusterId, remappedResult);
        onUpdateClusterPayload(clusterId, remappedResult);

        if (remappedResult.recognized_text) {
          const hasAutoSpawned = strokesRef.current.some(
            (s) => s.autoSpawned && s.clusterId === clusterId,
          );
          if (hasAutoSpawned) {
            setStrokes((prev) => prev.filter((s) => !(s.autoSpawned && s.clusterId === clusterId)));
            historyRef.current.updateBeautifyClusterPoints(clusterId, new Map(), []);
            markDirty();
          }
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
          const sourceForNote = Array.from(liveSourceMap.values());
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
        const selectedEngine = recognitionEngineRef.current;
        const inputKind = capturedInputKind;
        let localFallbackError: string | null = null;
        let fallbackOriginLabel: string | null = null;

        // Start lazy calligraphy/lexicon loading in parallel so local OCR starts immediately
        const modulesPromise = ensureCalligraphyModules();

        // 0) Selected local offline engine (LFM2.5-VL / Qwen3.5-2B / LightOnOCR-3 4B / TexTeller 3) when ready
        if (selectedEngine !== 'auto') {
          const metaLabel = RECOGNITION_ENGINE_MAP[selectedEngine].label;
          if (isLocalEngineReady(selectedEngine)) {
            const rawBounds = boundingBox(input.flatMap((s) => s.points));
            const rawSpanX = Math.max(1, rawBounds[2] - rawBounds[0]);
            const rawSpanY = Math.max(1, rawBounds[3] - rawBounds[1]);
            const maxExpectedChars = Math.min(480, Math.max(160, input.length * 48));
            const aspectRatio = rawSpanX / rawSpanY;
            const dynamicMaxTokens = estimateDynamicMaxNewTokens(
              selectedEngine,
              input.length,
              aspectRatio,
            );
            const cacheSig = computeStrokeClusterSignature(
              selectedEngine,
              recognitionLangRef.current,
              input,
            );
            const cachedOcr = cacheSig ? localOcrCacheRef.current.get(cacheSig) : undefined;
            if (cacheSig && cachedOcr) {
              // Refresh insertion order for true LRU eviction
              localOcrCacheRef.current.delete(cacheSig);
              localOcrCacheRef.current.set(cacheSig, cachedOcr);
            }
            try {
              const localRes = cachedOcr
                ? {
                    text: cachedOcr.text,
                    rawText: cachedOcr.text,
                    elapsedMs: 0,
                    isMathModel: cachedOcr.isMathModel,
                    truncatedByLength: false,
                    chunkCount: 1,
                  }
                : await recognizeStrokesWithOverlapSplit(
                    selectedEngine,
                    input,
                    recognitionLangRef.current,
                    controller.signal,
                    maxExpectedChars,
                    { clusterId, maxNewTokens: dynamicMaxTokens },
                  );
              if (localRes === null) {
                // Non-text stroke (divider or tiny speck): keep ink cleanly without sending to VLM
                if (latestAiRequestClusterIdRef.current === clusterId && !isStaleRequest()) {
                  setEditableCluster(null);
                  setContextStatus(null);
                }
                return;
              }
              if (isStaleRequest()) return;
              if (localRes.text) {
                if (cacheSig && !cachedOcr) {
                  if (localOcrCacheRef.current.size >= 64) {
                    const oldestKey = localOcrCacheRef.current.keys().next().value;
                    if (oldestKey !== undefined) localOcrCacheRef.current.delete(oldestKey);
                  }
                  localOcrCacheRef.current.set(cacheSig, {
                    text: localRes.text,
                    isMathModel: localRes.isMathModel,
                  });
                }
                clusterAlternativesRef.current.delete(clusterId);
                const isMath =
                  localRes.isMathModel ||
                  detectMathExpression(localRes.text);
                const finalText = isMath
                  ? localRes.text
                  : applyPersonalLexiconCorrection(
                      localRes.text,
                      personalLexiconRef.current,
                      (await modulesPromise).lexicon.isKnownLexiconWord,
                    );
                if (isStaleRequest()) return;
                applyResolvedAiResult(
                  {
                    cluster_id: clusterId,
                    recognized_text: finalText,
                    context_type: isMath ? 'math' : 'word',
                    notes: `${metaLabel} offline (${Math.round(localRes.elapsedMs)} ms)`,
                    words: [
                      {
                        text: finalText,
                        stroke_ids: input.map((s) => s.id),
                        is_diagram: false,
                      },
                    ],
                    stroke_corrections: [],
                  },
                  metaLabel,
                );
                return;
              }
              localFallbackError = localRes.truncatedByLength
                ? `${metaLabel}: output troppo lungo per il tratto (scartato)`
                : `${metaLabel}: ${describeEmptyOcrResult(localRes.rawText)}`;
              fallbackOriginLabel = metaLabel;
            } catch (localErr) {
              if (isStaleRequest()) return;
              localFallbackError =
                localErr instanceof Error && localErr.message
                  ? `${metaLabel}: ${localErr.message}`
                  : `${metaLabel}: errore lettura`;
              fallbackOriginLabel = metaLabel;
            }
            if (localFallbackError && !isStaleRequest()) {
              setContextStatus(`${localFallbackError} · provo fallback locale…`);
            }
          } else {
            fallbackOriginLabel = metaLabel;
            const hint = resolveFallbackNotice(
              selectedEngine,
              localEngineStatesRef.current[selectedEngine],
            );
            if (hint && !isStaleRequest()) {
              setContextStatus(hint);
            }
          }
        }

        const { calligraphy: calMod, lexicon: lexMod } = await modulesPromise;
        if (isStaleRequest()) return;
        const isKnownWord = lexMod.isKnownLexiconWord;

        const withFallbackLabel = (base: string) =>
          fallbackOriginLabel ? `${base} (fallback da ${fallbackOriginLabel})` : base;

        // 1) Local browser Web Handwriting API when supported (100% offline, zero API calls)
        const webRes = await recognizeWithWebHandwritingCandidates(
          input,
          inputKind,
          1200,
          (w) => isKnownWord(w, personalLexiconRef.current),
          recognitionLangRef.current,
        );
        if (isStaleRequest()) return;
        if (webRes) {
          if (webRes.alternatives.length > 0) {
            clusterAlternativesRef.current.set(clusterId, webRes.alternatives);
          } else {
            clusterAlternativesRef.current.delete(clusterId);
          }
          const webText = webRes.isMath
            ? webRes.text
            : applyPersonalLexiconCorrection(
                webRes.text,
                personalLexiconRef.current,
                (w) => isKnownWord(w),
              );
          applyResolvedAiResult(
            {
              cluster_id: clusterId,
              recognized_text: webText,
              context_type: webRes.isMath ? 'math' : 'word',
              notes: 'Riconoscimento locale del browser',
              words: [
                {
                  text: webText,
                  stroke_ids: input.map((s) => s.id),
                  is_diagram: false,
                },
              ],
              stroke_corrections: [],
            },
            withFallbackLabel('Browser locale'),
          );
          return;
        }

        // 2) Built-in offline Int8 MLP + DTW + lexicon recognizer fallback (works on all browsers)
        const offlineRes = calMod.beautifyClusterWithGlyphs(
          input,
          targetStrength,
          undefined,
          refXHeight,
          personalLexiconRef.current,
        );
        if (isStaleRequest()) return;
        if (offlineRes.recognized.trim()) {
          const text = offlineRes.recognized.trim();
          clusterAlternativesRef.current.delete(clusterId);
          if (targetStrength !== 'strong' && offlineRes.updates.length > 0) {
            const ptsMap = new Map(offlineRes.updates.map((u) => [u.id, u.points]));
            setStrokes((prev) =>
              prev.map((s) => {
                const nextPts = ptsMap.get(s.id);
                if (!nextPts || s.deleted || s.autoSpawned) return s;
                return { ...s, displayPoints: nextPts, isBeautified: true };
              }),
            );
            historyRef.current.updateBeautifyClusterPoints(clusterId, ptsMap, []);
            markDirty();
          }
          applyResolvedAiResult(
            {
              cluster_id: clusterId,
              recognized_text: text,
              context_type: detectMathExpression(text) ? 'math' : 'word',
              notes: 'Riconoscimento offline integrato (MLP+DTW)',
              words: [
                {
                  text,
                  stroke_ids: input.map((s) => s.id),
                  is_diagram: false,
                },
              ],
              stroke_corrections: [],
            },
            withFallbackLabel('Offline MLP'),
          );
          return;
        }

        // No external API fallback: keep smoothed handwritten ink locally
        throw new Error(
          localFallbackError ??
            'Nessun motore locale pronto: scarica un modello in Impostazioni → Scrittura',
        );
      };

      void runPipeline()
        .catch((err: unknown) => {
          if (isStaleRequest()) return;
          const isAbort = err instanceof Error && err.name === 'AbortError';
          const isExplicitCancel =
            isAbort &&
            err instanceof Error &&
            /annullat|sostituit|interrott/i.test(err.message);
          const timeoutSec = Math.round(timeoutMs / 1000);
          const msg = isExplicitCancel
            ? 'Riconoscimento annullato'
            : isAbort
              ? `Timeout riconoscimento (${timeoutSec}s)`
              : err instanceof Error
                ? err.message
                : 'Errore riconoscimento';
          onUpdateClusterPayload(clusterId, undefined, msg);

          if (latestAiRequestClusterIdRef.current === clusterId) {
            setEditableCluster(null);
            const hasPrevNote =
              isMergeUpdate && smartNotesRef.current.some((n) => n.clusterId === clusterId);
            setContextStatus(
              hasPrevNote
                ? `${msg} — nota precedente non aggiornata`
                : isExplicitCancel
                  ? null
                  : isAbort
                    ? 'Riconoscimento lento — tratto mantenuto'
                    : `${msg} — tratto mantenuto`,
            );
          }
        })
        .finally(() => {
          if (timeoutId !== null) window.clearTimeout(timeoutId);
          if (clusterAbortControllersRef.current.get(clusterId) === controller) {
            clusterAbortControllersRef.current.delete(clusterId);
          }
        });
    },
    [ensureCalligraphyModules, markDirty, onUpdateClusterPayload, setStrokes, upsertSmartNote],
  );

  const handleStrengthChange = useCallback(
    (nextStrength: BeautifyStrength) => {
      strengthRef.current = nextStrength;
      setStrength(nextStrength);
      const calMod = calligraphyModRef.current;
      if (!calMod) {
        setContextStatus('Caricamento motore calligrafico…');
        void ensureCalligraphyModules()
          .then(() => {
            if (!isMountedRef.current) return;
            setContextStatus(null);
            if (strengthRef.current === nextStrength) {
              handleStrengthChange(nextStrength);
            }
          })
          .catch(() => {
            if (isMountedRef.current) setContextStatus(null);
          });
        return;
      }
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
        for (const item of calMod.beautifyCluster(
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
            // Request local recognition for any uncached cluster when switching to Forte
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
    [computePageRefXHeight, ensureCalligraphyModules, historyRef, markDirty, requestClusterAiCorrection, setStrength, setStrokes, upsertSmartNote],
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

  useEffect(() => {
    const deduped = dedupeSmartNoteIds(smartNotes);
    if (deduped !== smartNotes) {
      setSmartNotes(deduped);
      return;
    }
    const maxNoteId = smartNotes.reduce((m, n) => Math.max(m, n.id, n.clusterId), 9999);
    if (maxNoteId >= nextNoteIdRef.current) {
      nextNoteIdRef.current = maxNoteId + 1;
    }
    markDirty();
  }, [setSmartNotes, smartNotes]);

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
      pendingStrokesCommitRef.current = null;
      pendingNotesCommitRef.current = null;
      resizeSelectionRef.current = null;
      rotateSelectionRef.current = null;
      rotateNoteRef.current = null;
      dragNoteRef.current = null;
      moveSelectionRef.current = null;
      activeGuidesRef.current = null;
      setSelectedIds([]);
      setSelectedNoteId(null);
      editingNoteCancelledRef.current = false;
      editingNoteCommittedRef.current = false;
      editWordCommittedRef.current = false;
      setEditingNoteId(null);
      if (newTextPosRef.current) {
        newTextCommittedIdRef.current = newTextPosRef.current.id;
      }
      newTextPosRef.current = null;
      newTextDraftRef.current = '';
      setNewTextPos(null);
      setNewTextDraft('');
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
    void document.fonts.load(resolveNoteFontCss('caveat', 36, true)).then(triggerRedraw, () => {});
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

        const mapInkColor = (color: string, isNote: boolean): string => {
          if (!willBeDark && color === '#f4f4f5') return '#18181b';
          if (willBeDark && color === '#18181b') return '#f4f4f5';
          if (!willBeDark && (color === '#f59e0b' || (isNote && color === '#fbbf24'))) {
            return '#b45309';
          }
          if (willBeDark && color === '#b45309') return isNote ? '#fbbf24' : '#f59e0b';
          return color;
        };

        const strokeColorChanges: Array<{ id: number; prevColor: string; nextColor: string }> = [];
        for (const s of strokesRef.current) {
          if (s.deleted || s.tool === 'highlighter') continue;
          const mapped = mapInkColor(s.color, false);
          if (mapped !== s.color) {
            strokeColorChanges.push({ id: s.id, prevColor: s.color, nextColor: mapped });
          }
        }
        const noteColorChanges: Array<{ id: number; prevColor: string; nextColor: string }> = [];
        for (const n of smartNotesRef.current) {
          const mapped = mapInkColor(n.color, true);
          if (mapped !== n.color) {
            noteColorChanges.push({ id: n.id, prevColor: n.color, nextColor: mapped });
          }
        }

        if (strokeColorChanges.length > 0) {
          const scMap = new Map(strokeColorChanges.map((c) => [c.id, c.nextColor]));
          setStrokes((prev) =>
            prev.map((s) => {
              const c = scMap.get(s.id);
              return c ? { ...s, color: c } : s;
            }),
          );
        }
        if (noteColorChanges.length > 0) {
          const ncMap = new Map(noteColorChanges.map((c) => [c.id, c.nextColor]));
          setSmartNotes((prev) =>
            prev.map((n) => {
              const c = ncMap.get(n.id);
              return c ? { ...n, color: c } : n;
            }),
          );
        }
        historyRef.current.push({
          type: 'theme_change',
          prevBackground: background,
          nextBackground: nextBg,
          strokeColorChanges,
          noteColorChanges,
        });
        setHistoryTick((t) => t + 1);
        markDirty();
      }
    },
    [background, historyRef, inkColor, setBackground, setSmartNotes, setStrokes],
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
      if (action.noteMaskChanges && action.noteMaskChanges.length > 0) {
        const maskMap = new Map(action.noteMaskChanges.map((c) => [c.id, c.prevMarks]));
        setSmartNotes((prev) =>
          prev.map((n) => (maskMap.has(n.id) ? { ...n, eraseMarks: maskMap.get(n.id) } : n)),
        );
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
            ? {
                ...n,
                text: action.prevText,
                isMath: action.prevIsMath,
                ...(action.prevEraseMarks !== undefined
                  ? { eraseMarks: action.prevEraseMarks }
                  : {}),
              }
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
    } else if (action.type === 'move_smart_note') {
      setSmartNotes((prev) =>
        prev.map((n) =>
          n.id === action.id ? { ...n, x: action.prevX, y: action.prevY } : n,
        ),
      );
      markDirty();
    } else if (action.type === 'theme_change') {
      setBackground(action.prevBackground);
      if (action.strokeColorChanges.length > 0) {
        const scMap = new Map(action.strokeColorChanges.map((c) => [c.id, c.prevColor]));
        setStrokes((prev) =>
          prev.map((s) => {
            const c = scMap.get(s.id);
            return c ? { ...s, color: c } : s;
          }),
        );
      }
      if (action.noteColorChanges.length > 0) {
        const ncMap = new Map(action.noteColorChanges.map((c) => [c.id, c.prevColor]));
        setSmartNotes((prev) =>
          prev.map((n) => {
            const c = ncMap.get(n.id);
            return c ? { ...n, color: c } : n;
          }),
        );
      }
      markDirty();
    } else if (action.type === 'rotate_smart_note') {
      setSmartNotes((prev) =>
        prev.map((n) =>
          n.id === action.id
            ? { ...n, angleRad: action.prevAngleRad, x: action.prevX, y: action.prevY }
            : n,
        ),
      );
      markDirty();
    } else if (action.type === 'resize_smart_note') {
      setSmartNotes((prev) =>
        prev.map((n) =>
          n.id === action.id
            ? { ...n, fontSize: action.prevFontSize, maxWidth: action.prevMaxWidth }
            : n,
        ),
      );
      markDirty();
    } else if (action.type === 'transform_strokes') {
      const chMap = new Map(action.changes.map((c) => [c.id, c]));
      setStrokes((prev) =>
        prev.map((s) => {
          const ch = chMap.get(s.id);
          return ch ? { ...s, rawPoints: ch.prevRaw, displayPoints: ch.prevDisplay } : s;
        }),
      );
      markDirty();
    } else if (action.type === 'paste_items') {
      if (action.strokeIds.length > 0) {
        const sidSet = new Set(action.strokeIds);
        setStrokes((prev) => prev.map((s) => (sidSet.has(s.id) ? { ...s, deleted: true } : s)));
        setSelectedIds((prev) => prev.filter((id) => !sidSet.has(id)));
      }
      if (action.noteIds.length > 0) {
        const nidSet = new Set(action.noteIds);
        const removed = smartNotesRef.current.filter((n) => nidSet.has(n.id));
        if (removed.length > 0) {
          action.notes = removed;
        }
        setSmartNotes((prev) => prev.filter((n) => !nidSet.has(n.id)));
        setSelectedNoteId((cur) => (cur !== null && nidSet.has(cur) ? null : cur));
      }
      markDirty();
    } else if (action.type === 'beautify_cluster') {
      const map = new Map(action.changes.map((c) => [c.id, c.rawPoints]));
      const spawnedSet = new Set((action.spawnedStrokes ?? []).map((sp) => sp.id));
      const clusterNote = smartNotesRef.current.find(
        (n) => n.clusterId === action.clusterId && n.sourceStrokeIds.length > 0,
      );
      if (action.prevClusterNote) {
        const prevNote = action.prevClusterNote;
        if (clusterNote) action.removedSmartNote = clusterNote;
        setSmartNotes((prev) => {
          const withoutCurrent = clusterNote ? prev.filter((n) => n.id !== clusterNote.id) : prev;
          return withoutCurrent.some((n) => n.id === prevNote.id)
            ? withoutCurrent
            : [...withoutCurrent, prevNote];
        });
      } else if (clusterNote) {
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
  }, [historyRef, setBackground, setSmartNotes, setStrokes]);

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
      if (action.noteMaskChanges && action.noteMaskChanges.length > 0) {
        const maskMap = new Map(action.noteMaskChanges.map((c) => [c.id, c.nextMarks]));
        setSmartNotes((prev) =>
          prev.map((n) => (maskMap.has(n.id) ? { ...n, eraseMarks: maskMap.get(n.id) } : n)),
        );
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
            ? { ...n, text: action.nextText, isMath: action.nextIsMath, eraseMarks: undefined }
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
    } else if (action.type === 'move_smart_note') {
      setSmartNotes((prev) =>
        prev.map((n) =>
          n.id === action.id ? { ...n, x: action.nextX, y: action.nextY } : n,
        ),
      );
      markDirty();
    } else if (action.type === 'theme_change') {
      setBackground(action.nextBackground);
      if (action.strokeColorChanges.length > 0) {
        const scMap = new Map(action.strokeColorChanges.map((c) => [c.id, c.nextColor]));
        setStrokes((prev) =>
          prev.map((s) => {
            const c = scMap.get(s.id);
            return c ? { ...s, color: c } : s;
          }),
        );
      }
      if (action.noteColorChanges.length > 0) {
        const ncMap = new Map(action.noteColorChanges.map((c) => [c.id, c.nextColor]));
        setSmartNotes((prev) =>
          prev.map((n) => {
            const c = ncMap.get(n.id);
            return c ? { ...n, color: c } : n;
          }),
        );
      }
      markDirty();
    } else if (action.type === 'rotate_smart_note') {
      setSmartNotes((prev) =>
        prev.map((n) =>
          n.id === action.id
            ? { ...n, angleRad: action.nextAngleRad, x: action.nextX, y: action.nextY }
            : n,
        ),
      );
      markDirty();
    } else if (action.type === 'resize_smart_note') {
      setSmartNotes((prev) =>
        prev.map((n) =>
          n.id === action.id
            ? { ...n, fontSize: action.nextFontSize, maxWidth: action.nextMaxWidth }
            : n,
        ),
      );
      markDirty();
    } else if (action.type === 'transform_strokes') {
      const chMap = new Map(action.changes.map((c) => [c.id, c]));
      setStrokes((prev) =>
        prev.map((s) => {
          const ch = chMap.get(s.id);
          return ch ? { ...s, rawPoints: ch.nextRaw, displayPoints: ch.nextDisplay } : s;
        }),
      );
      markDirty();
    } else if (action.type === 'paste_items') {
      if (action.strokeIds.length > 0) {
        const sidSet = new Set(action.strokeIds);
        setStrokes((prev) => prev.map((s) => (sidSet.has(s.id) ? { ...s, deleted: false } : s)));
      }
      if (action.notes && action.notes.length > 0) {
        const restored = action.notes;
        setSmartNotes((prev) => {
          const existing = new Set(prev.map((n) => n.id));
          return [...prev, ...restored.filter((n) => !existing.has(n.id))];
        });
      }
      markDirty();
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
        setSmartNotes((prev) => {
          const filtered = action.prevClusterNote
            ? prev.filter((n) => n.id !== action.prevClusterNote!.id)
            : prev;
          return filtered.some((n) => n.id === restored.id) ? filtered : [...filtered, restored];
        });
      }
      markDirty();
    }
    setHistoryTick((t) => t + 1);
  }, [historyRef, setBackground, setSmartNotes, setStrokes]);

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

  const handleCopySelection = useCallback((): boolean => {
    const ids = selectedIdsRef.current;
    if (ids.length > 0) {
      const idSet = new Set(ids);
      const selected = strokesRef.current.filter((s) => !s.deleted && idSet.has(s.id));
      if (selected.length === 0) return false;
      clipboardRef.current = {
        strokes: selected.map((s) => ({
          ...s,
          rawPoints: s.rawPoints.map((p) => ({ ...p })),
          displayPoints: s.displayPoints.map((p) => ({ ...p })),
        })),
        note: null,
        pasteCount: 0,
      };
      return true;
    }
    const selNoteId = selectedNoteIdRef.current;
    if (selNoteId !== null) {
      const targetNote = smartNotesRef.current.find((n) => n.id === selNoteId);
      if (!targetNote) return false;
      clipboardRef.current = {
        strokes: [],
        note: {
          ...targetNote,
          ...(targetNote.eraseMarks
            ? { eraseMarks: targetNote.eraseMarks.map((m) => ({ ...m })) }
            : {}),
        },
        pasteCount: 0,
      };
      return true;
    }
    return false;
  }, []);

  const handlePasteSelection = useCallback(() => {
    const clip = clipboardRef.current;
    if (!clip) return;
    clip.pasteCount += 1;
    const offset = 24 * clip.pasteCount;
    if (clip.strokes.length > 0) {
      const maxExistingStrokeId = strokesRef.current.reduce((m, s) => Math.max(m, s.id), 99);
      if (maxExistingStrokeId >= nextStrokeIdRef.current) {
        nextStrokeIdRef.current = maxExistingStrokeId + 1;
      }
      const cloned = cloneStrokesWithOffset(
        clip.strokes,
        offset,
        offset,
        () => nextStrokeIdRef.current++,
      );
      const newIds = cloned.map((s) => s.id);
      setStrokes((prev) => [...prev, ...cloned]);
      setSelectedIds(newIds);
      setSelectedNoteId(null);
      historyRef.current.push({
        type: 'paste_items',
        strokeIds: newIds,
        noteIds: [],
      });
      setHistoryTick((t) => t + 1);
      markDirty();
    } else if (clip.note) {
      const newId = allocateNextNoteId();
      const clonedNote = cloneSmartNoteWithOffset(clip.note, offset, offset, newId);
      setSmartNotes((prev) => [...prev, clonedNote]);
      setSelectedIds([]);
      setSelectedNoteId(clonedNote.id);
      historyRef.current.push({
        type: 'paste_items',
        strokeIds: [],
        noteIds: [clonedNote.id],
        notes: [clonedNote],
      });
      setHistoryTick((t) => t + 1);
      markDirty();
    }
  }, [allocateNextNoteId, historyRef, markDirty, setSmartNotes, setStrokes]);

  const handleDuplicateSelection = useCallback(() => {
    if (handleCopySelection()) {
      handlePasteSelection();
    }
  }, [handleCopySelection, handlePasteSelection]);

  const strokeAngleDragRef = useRef<{
    startAngleRad: number;
    centerX: number;
    centerY: number;
    snapshots: Map<number, { prevRaw: StrokePoint[]; prevDisplay: StrokePoint[] }>;
  } | null>(null);
  const noteAngleDragRef = useRef<{
    id: number;
    prevAngleRad: number;
    prevX: number;
    prevY: number;
    center: { x: number; y: number };
  } | null>(null);

  const selectionIdsKey = useMemo(() => selectedIds.join(','), [selectedIds]);
  useEffect(() => {
    strokeAngleDragRef.current = null;
    selectionAngleRadRef.current = 0;
    setSelectionAngleRad(0);
  }, [selectionIdsKey, docGeneration]);

  useEffect(() => {
    noteAngleDragRef.current = null;
  }, [selectedNoteId, docGeneration]);

  const canBeautifySelection = useMemo(() => {
    if (selectedIds.length === 0) return false;
    const selSet = new Set(selectedIds);
    return strokes.some(
      (s) =>
        selSet.has(s.id) &&
        !s.deleted &&
        s.tool !== 'highlighter' &&
        !isGeometricShapeStroke(s),
    );
  }, [selectedIds, strokes]);

  const rotateSelectedStrokesBy = useCallback(
    (deltaRadOrReset: number | 'reset') => {
      const selIds = selectedIdsRef.current;
      const deltaRad =
        deltaRadOrReset === 'reset' ? -selectionAngleRadRef.current : deltaRadOrReset;
      if (selIds.length === 0 || Math.abs(deltaRad) < 1e-5) return;
      const selSet = new Set(selIds);
      let sMinX = Infinity;
      let sMinY = Infinity;
      let sMaxX = -Infinity;
      let sMaxY = -Infinity;
      const targets: CanvasStroke[] = [];
      for (const s of strokesRef.current) {
        if (s.deleted || !selSet.has(s.id) || s.displayPoints.length === 0) continue;
        targets.push(s);
        const [bx0, by0, bx1, by1] = getCachedBounds(s.displayPoints);
        sMinX = Math.min(sMinX, bx0);
        sMinY = Math.min(sMinY, by0);
        sMaxX = Math.max(sMaxX, bx1);
        sMaxY = Math.max(sMaxY, by1);
      }
      if (targets.length === 0 || !Number.isFinite(sMinX)) return;
      const cx = (sMinX + sMaxX) * 0.5;
      const cy = (sMinY + sMaxY) * 0.5;
      const changes = targets.map((s) => ({
        id: s.id,
        prevRaw: s.rawPoints,
        prevDisplay: s.displayPoints,
        nextRaw: rotatePointsAroundCenter(s.rawPoints, cx, cy, deltaRad),
        nextDisplay: rotatePointsAroundCenter(s.displayPoints, cx, cy, deltaRad),
      }));
      const chMap = new Map(changes.map((c) => [c.id, c]));
      setStrokes((prev) =>
        prev.map((s) => {
          const ch = chMap.get(s.id);
          return ch ? { ...s, rawPoints: ch.nextRaw, displayPoints: ch.nextDisplay } : s;
        }),
      );
      const nextAngle = deltaRadOrReset === 'reset' ? 0 : selectionAngleRadRef.current + deltaRad;
      selectionAngleRadRef.current = nextAngle;
      setSelectionAngleRad(nextAngle);
      historyRef.current.push({ type: 'transform_strokes', changes });
      setHistoryTick((t) => t + 1);
      markDirty();
    },
    [historyRef, markDirty, setStrokes],
  );

  const setSelectedStrokesAngleDeg = useCallback(
    (targetDeg: number, commit = true) => {
      const selIds = selectedIdsRef.current;
      if (selIds.length === 0 || !Number.isFinite(targetDeg)) return;
      const targetRad = (targetDeg * Math.PI) / 180;

      if (!strokeAngleDragRef.current) {
        const selSet = new Set(selIds);
        let sMinX = Infinity;
        let sMinY = Infinity;
        let sMaxX = -Infinity;
        let sMaxY = -Infinity;
        const snapshots = new Map<
          number,
          { prevRaw: StrokePoint[]; prevDisplay: StrokePoint[] }
        >();
        for (const s of strokesRef.current) {
          if (s.deleted || !selSet.has(s.id) || s.displayPoints.length === 0) continue;
          snapshots.set(s.id, { prevRaw: s.rawPoints, prevDisplay: s.displayPoints });
          const [bx0, by0, bx1, by1] = getCachedBounds(s.displayPoints);
          sMinX = Math.min(sMinX, bx0);
          sMinY = Math.min(sMinY, by0);
          sMaxX = Math.max(sMaxX, bx1);
          sMaxY = Math.max(sMaxY, by1);
        }
        if (snapshots.size === 0 || !Number.isFinite(sMinX)) return;
        strokeAngleDragRef.current = {
          startAngleRad: selectionAngleRadRef.current,
          centerX: (sMinX + sMaxX) * 0.5,
          centerY: (sMinY + sMaxY) * 0.5,
          snapshots,
        };
      }

      const drag = strokeAngleDragRef.current;
      const deltaRad = targetRad - drag.startAngleRad;

      const changes = Array.from(drag.snapshots.entries()).map(([id, snap]) => ({
        id,
        prevRaw: snap.prevRaw,
        prevDisplay: snap.prevDisplay,
        nextRaw: rotatePointsAroundCenter(snap.prevRaw, drag.centerX, drag.centerY, deltaRad),
        nextDisplay: rotatePointsAroundCenter(
          snap.prevDisplay,
          drag.centerX,
          drag.centerY,
          deltaRad,
        ),
      }));
      const chMap = new Map(changes.map((c) => [c.id, c]));
      setStrokes((prev) =>
        prev.map((s) => {
          const ch = chMap.get(s.id);
          return ch ? { ...s, rawPoints: ch.nextRaw, displayPoints: ch.nextDisplay } : s;
        }),
      );
      selectionAngleRadRef.current = targetRad;
      setSelectionAngleRad(targetRad);

      if (commit) {
        strokeAngleDragRef.current = null;
        if (Math.abs(deltaRad) > 1e-5) {
          historyRef.current.push({ type: 'transform_strokes', changes });
          setHistoryTick((t) => t + 1);
        }
      }
      markDirty();
    },
    [historyRef, markDirty, setStrokes],
  );

  const rotateSelectedNoteBy = useCallback(
    (deltaRad: number | 'reset') => {
      const targetId = selectedNoteIdRef.current;
      if (targetId === null) return;
      const note = smartNotesRef.current.find((n) => n.id === targetId);
      if (!note) return;
      const center = getSmartNoteCenter(note, noteStyleRef.current);
      const nextAngleRad = deltaRad === 'reset' ? 0 : note.angleRad + deltaRad;
      if (Math.abs(nextAngleRad - note.angleRad) < 1e-4) return;
      const rotated = rotateSmartNoteAroundCenter(note, noteStyleRef.current, nextAngleRad, center);
      setSmartNotes((prev) =>
        prev.map((n) =>
          n.id === note.id ? { ...n, x: rotated.x, y: rotated.y, angleRad: rotated.angleRad } : n,
        ),
      );
      historyRef.current.push({
        type: 'rotate_smart_note',
        id: note.id,
        prevAngleRad: note.angleRad,
        nextAngleRad: rotated.angleRad,
        prevX: note.x,
        prevY: note.y,
        nextX: rotated.x,
        nextY: rotated.y,
      });
      setHistoryTick((t) => t + 1);
      markDirty();
    },
    [historyRef, markDirty, setSmartNotes],
  );

  const setSelectedNoteAngleDeg = useCallback(
    (targetDeg: number, commit = true) => {
      const targetId = selectedNoteIdRef.current;
      if (targetId === null || !Number.isFinite(targetDeg)) return;
      const note = smartNotesRef.current.find((n) => n.id === targetId);
      if (!note) return;
      const targetRad = (targetDeg * Math.PI) / 180;

      if (!noteAngleDragRef.current || noteAngleDragRef.current.id !== note.id) {
        noteAngleDragRef.current = {
          id: note.id,
          prevAngleRad: note.angleRad,
          prevX: note.x,
          prevY: note.y,
          center: getSmartNoteCenter(note, noteStyleRef.current),
        };
      }

      const drag = noteAngleDragRef.current;
      const rotated = rotateSmartNoteAroundCenter(note, noteStyleRef.current, targetRad, drag.center);
      setSmartNotes((prev) =>
        prev.map((n) =>
          n.id === note.id ? { ...n, x: rotated.x, y: rotated.y, angleRad: rotated.angleRad } : n,
        ),
      );

      if (commit) {
        noteAngleDragRef.current = null;
        if (Math.abs(rotated.angleRad - drag.prevAngleRad) > 1e-4) {
          historyRef.current.push({
            type: 'rotate_smart_note',
            id: note.id,
            prevAngleRad: drag.prevAngleRad,
            nextAngleRad: rotated.angleRad,
            prevX: drag.prevX,
            prevY: drag.prevY,
            nextX: rotated.x,
            nextY: rotated.y,
          });
          setHistoryTick((t) => t + 1);
        }
      }
      markDirty();
    },
    [historyRef, markDirty, setSmartNotes],
  );

  const resizeSelectedNoteTo = useCallback(
    (requestedSize: number) => {
      const targetId = selectedNoteIdRef.current;
      if (targetId === null) return;
      const note = smartNotesRef.current.find((n) => n.id === targetId);
      if (!note) return;
      const nextFontSize = Math.max(16, Math.min(1024, Math.round(requestedSize)));
      if (nextFontSize === Math.round(note.fontSize)) return;
      const ratio = nextFontSize / Math.max(1, note.fontSize);
      const nextMaxWidth = Math.max(nextFontSize * 2, Math.round(note.maxWidth * ratio));
      setSmartNotes((prev) =>
        prev.map((n) =>
          n.id === note.id
            ? { ...n, fontSize: nextFontSize, maxWidth: nextMaxWidth }
            : n,
        ),
      );
      historyRef.current.push({
        type: 'resize_smart_note',
        id: note.id,
        prevFontSize: note.fontSize,
        nextFontSize,
        prevMaxWidth: note.maxWidth,
        nextMaxWidth,
      });
      setHistoryTick((t) => t + 1);
      markDirty();
    },
    [historyRef, markDirty, setSmartNotes],
  );

  const handleBeautifySelection = useCallback(() => {
    const ids = new Set(selectedIdsRef.current);
    if (ids.size === 0) return;
    const calMod = calligraphyModRef.current;
    if (!calMod) {
      setContextStatus('Caricamento motore calligrafico…');
      void ensureCalligraphyModules()
        .then(() => {
          if (!isMountedRef.current) return;
          setContextStatus(null);
          handleBeautifySelection();
        })
        .catch(() => {
          if (isMountedRef.current) setContextStatus(null);
        });
      return;
    }
    const targetStrokes = strokesRef.current.filter(
      (s) =>
        ids.has(s.id) &&
        !s.deleted &&
        s.tool !== 'highlighter' &&
        !isGeometricShapeStroke(s),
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
    const beautified = calMod.beautifyCluster(input, 'weak', hints, refXHeight);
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
  }, [computePageRefXHeight, ensureCalligraphyModules, historyRef, markDirty, requestClusterAiCorrection, setStrokes]);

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

  const commitNewTextSession = useCallback(
    (
      targetPos: { id: number; sx: number; sy: number; wx: number; wy: number },
      rawDraft: string,
    ): boolean => {
      if (newTextCommittedIdRef.current === targetPos.id) return false;
      newTextCommittedIdRef.current = targetPos.id;
      if (newTextPosRef.current?.id === targetPos.id) {
        newTextPosRef.current = null;
        newTextDraftRef.current = '';
        setNewTextPos(null);
        setNewTextDraft('');
      }
      const cleaned = rawDraft.replace(/\s+/g, ' ').trim();
      if (!cleaned) return false;
      const assignedId = allocateNextNoteId();
      const note: SmartNote = {
        id: assignedId,
        clusterId: assignedId,
        text: cleaned,
        x: targetPos.wx,
        y: targetPos.wy,
        fontSize: widthRef.current >= 4 ? 42 : widthRef.current <= 2.5 ? 28 : 34,
        maxWidth: Math.max(240, cleaned.length * 22),
        angleRad: 0,
        color: inkRef.current,
        sourceStrokeIds: [],
        isMath: detectMathExpression(cleaned),
      };
      const nextNotes = [...smartNotesRef.current, note];
      smartNotesRef.current = nextNotes;
      setSmartNotes(nextNotes);
      historyRef.current.push({ type: 'add_smart_note', note });
      setHistoryTick((t) => t + 1);
      markDirty();
      return true;
    },
    [allocateNextNoteId, historyRef, markDirty, setSmartNotes],
  );

  const handleClear = useCallback(() => {
    abortInFlightAiAndResetQueue();
    historyRef.current.clear();
    setSelectedIds([]);
    setSelectedNoteId(null);
    setEditingNoteId(null);
    if (newTextPosRef.current) {
      newTextCommittedIdRef.current = newTextPosRef.current.id;
    }
    newTextPosRef.current = null;
    newTextDraftRef.current = '';
    setNewTextPos(null);
    setNewTextDraft('');
    setStrokes([]);
    setSmartNotes([]);
    onClearNotice?.();
    setHistoryTick((t) => t + 1);
    markDirty();
  }, [abortInFlightAiAndResetQueue, historyRef, onClearNotice, setSmartNotes, setStrokes]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (hiddenRef.current || shortcutsDisabledRef.current) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }
      if (e.code === 'Space') {
        const target = e.target;
        const isInteractive =
          target instanceof HTMLButtonElement ||
          target instanceof HTMLAnchorElement ||
          (target instanceof HTMLElement &&
            (target.getAttribute('role') === 'button' ||
              target.getAttribute('role') === 'radio' ||
              target.getAttribute('role') === 'tab'));
        if (!isInteractive) {
          e.preventDefault();
          setIsSpaceDown(true);
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if (
        (e.metaKey || e.ctrlKey) &&
        (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))
      ) {
        e.preventDefault();
        handleRedo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        const allIds = strokesRef.current
          .filter((s) => !s.deleted && s.displayPoints.length > 0)
          .map((s) => s.id);
        if (allIds.length > 0) {
          e.preventDefault();
          setTool('select');
          setSelectedNoteId(null);
          setSelectedIds(allIds);
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'x') {
        if (handleCopySelection()) {
          e.preventDefault();
          if (selectedIdsRef.current.length > 0) {
            handleDeleteSelection();
          } else if (selectedNoteIdRef.current !== null) {
            const targetNote = smartNotesRef.current.find((n) => n.id === selectedNoteIdRef.current);
            if (targetNote) deleteSmartNote(targetNote);
          }
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
        if (handleCopySelection()) e.preventDefault();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') {
        if (clipboardRef.current) {
          e.preventDefault();
          handlePasteSelection();
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
        if (selectedIdsRef.current.length > 0 || selectedNoteIdRef.current !== null) {
          e.preventDefault();
          handleDuplicateSelection();
        }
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
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey) {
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
      if (
        isDrawingRef.current ||
        shapeDragRef.current ||
        isErasingRef.current ||
        rotateNoteRef.current ||
        rotateSelectionRef.current ||
        resizeSelectionRef.current ||
        moveSelectionRef.current
      ) {
        finishStrokeRef.current?.();
      }
      flushPendingTransformsToReact();
      activePointerIdRef.current = null;
      touchPointersRef.current.clear();
      pinchStateRef.current = null;
      isPanningRef.current = false;
      isDrawingRef.current = false;
      isErasingRef.current = false;
      activePointsRef.current = [];
      activeRawPointsRef.current = [];
      hlShiftStartRef.current = false;
      shapeDragRef.current = null;
      selectMarqueeRef.current = null;
      moveSelectionRef.current = null;
      resizeSelectionRef.current = null;
      rotateSelectionRef.current = null;
      rotateNoteRef.current = null;
      dragNoteRef.current = null;
      activeGuidesRef.current = null;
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
  }, [
    deleteSmartNote,
    flushPendingTransformsToReact,
    handleCopySelection,
    handleDeleteSelection,
    handleDuplicateSelection,
    handleEraserModeChange,
    handlePasteSelection,
    handleRedo,
    handleUndo,
    setMode,
    syncCustomCursor,
  ]);

  // Clean up transient pointer/keyboard gestures when switching away from the Foglio tab
  useEffect(() => {
    if (!hidden) {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (container) containerRectRef.current = container.getBoundingClientRect();
      if (canvas) canvasRectRef.current = canvas.getBoundingClientRect();
      return;
    }
    if (cameraRafRef.current !== 0) {
      window.cancelAnimationFrame(cameraRafRef.current);
      cameraRafRef.current = 0;
    }
    setIsSpaceDown(false);
    isSpaceDownRef.current = false;
    if (
      isDrawingRef.current ||
      isErasingRef.current ||
      shapeDragRef.current ||
      rotateNoteRef.current ||
      rotateSelectionRef.current ||
      resizeSelectionRef.current ||
      moveSelectionRef.current
    ) {
      finishStrokeRef.current?.();
    }
    flushPendingTransformsToReact();
    activePointerIdRef.current = null;
    touchPointersRef.current.clear();
    pinchStateRef.current = null;
    isPanningRef.current = false;
    isDrawingRef.current = false;
    isErasingRef.current = false;
    activePointsRef.current = [];
    activeRawPointsRef.current = [];
    hlShiftStartRef.current = false;
    shapeDragRef.current = null;
    selectMarqueeRef.current = null;
    moveSelectionRef.current = null;
    resizeSelectionRef.current = null;
    rotateSelectionRef.current = null;
    rotateNoteRef.current = null;
    dragNoteRef.current = null;
    activeGuidesRef.current = null;
    syncCustomCursor(null, null, undefined, false, 0.5, false);
  }, [flushPendingTransformsToReact, hidden, syncCustomCursor]);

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
      const effectiveSettleDelayMs = resolveEffectiveSettleDelayMs(
        settleDelayRef.current,
        recognitionTriggerModeRef.current,
        recognitionEngineRef.current,
      );
      // Never transform earlier strokes while the user is actively writing continuously
      const waitQuiet = Math.min(effectiveSettleDelayMs, 2600);
      const quietElapsed = now - lastPenActivityMsRef.current;
      if (quietElapsed < waitQuiet) {
        scheduleNext(Math.max(40, Math.round(waitQuiet - quietElapsed)));
        return;
      }

      const calMod = calligraphyModRef.current;
      if (!calMod) {
        void ensureCalligraphyModules()
          .then(() => {
            if (isMountedRef.current && pendingClustersRef.current.size > 0) {
              scheduleNext(20);
            }
          })
          .catch(() => {});
        return;
      }

      const settled = extractSettledClusterGroups(
        pendingClustersRef.current,
        now,
        effectiveSettleDelayMs,
      );

      if (settled.length === 0) {
        if (pendingClustersRef.current.size > 0) scheduleNext(60);
        return;
      }

      const activeStrength = strengthRef.current;

      for (const group of settled) {
        const rawGroupBounds = boundingBox(group.flatMap((g) => g.points));
        const mergeTargetId =
          contextAiRef.current &&
          activeStrength === 'strong' &&
          Number.isFinite(rawGroupBounds[0])
            ? findMergeableRecentCluster(
                smartNotesRef.current,
                rawGroupBounds,
                now,
                recentClusterTimeRef.current,
                noteStyleRef.current,
                3500,
              ) ??
              findMergeableRecentStrokeCluster(
                strokesRef.current
                  .filter(
                    (s) =>
                      !s.deleted &&
                      !s.autoSpawned &&
                      s.clusterId !== undefined &&
                      s.mode === 'calligraphy' &&
                      s.tool !== 'highlighter',
                  )
                  .map((s) => ({ clusterId: s.clusterId, points: s.rawPoints })),
                rawGroupBounds,
                now,
                recentClusterTimeRef.current,
                3500,
              )
            : null;
        const clusterId = mergeTargetId ?? nextClusterIdRef.current++;
        const mergedExisting =
          mergeTargetId !== null
            ? strokesRef.current
                .filter(
                  (s) =>
                    !s.deleted &&
                    s.clusterId === mergeTargetId &&
                    !s.autoSpawned &&
                    s.mode === 'calligraphy' &&
                    s.tool !== 'highlighter',
                )
                .map((s) => ({ id: s.id, points: s.rawPoints }))
            : [];
        const inputMap = new Map<number, { id: number; points: StrokePoint[] }>();
        for (const s of mergedExisting) inputMap.set(s.id, s);
        for (const g of group) inputMap.set(g.id, { id: g.id, points: g.points });
        const input = Array.from(inputMap.values());
        const groupIdSet = new Set(input.map((g) => g.id));
        const refXHeight = computePageRefXHeight(groupIdSet);
        const useContextAi = contextAiRef.current;

        if (mergeTargetId !== null) {
          const prevCtrl = clusterAbortControllersRef.current.get(mergeTargetId);
          if (prevCtrl) {
            prevCtrl.abort();
            clusterAbortControllersRef.current.delete(mergeTargetId);
          }
        }
        recentClusterTimeRef.current.set(clusterId, now);

        // Phase 1: When Context AI is active, apply gentle non-destructive geometric smoothing
        // first so whole-word AI recognition replaces raw ink cleanly without wrong DTW flashes.
        const prevClusterNote =
          mergeTargetId !== null
            ? smartNotesRef.current.find(
                (n) => n.clusterId === mergeTargetId && n.sourceStrokeIds.length > 0,
              )
            : undefined;
        const newStrokeIds = new Set(group.map((g) => g.id));
        let initialRecognized = '';
        let initialBeautified: Array<{ id: number; points: StrokePoint[] }>;
        if (useContextAi) {
          initialBeautified = calMod.smoothClusterWithoutReplacement(input, refXHeight);
        } else {
          const localRes = calMod.beautifyClusterWithGlyphs(
            input,
            activeStrength,
            undefined,
            refXHeight,
            personalLexiconRef.current,
          );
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
          // On merged clusters, only record newly added strokes in undo history so prior strokes stay intact
          if (mergeTargetId === null || newStrokeIds.has(s.id)) {
            changes.push({
              id: s.id,
              rawPoints: s.rawPoints,
              beautifiedPoints: nextPts,
            });
          }
          updatesById.set(s.id, nextPts);
        }

        if (updatesById.size > 0) {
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
          if (changes.length > 0) {
            historyRef.current.push({
              type: 'beautify_cluster',
              clusterId,
              changes,
              ...(prevClusterNote ? { prevClusterNote } : {}),
            });
            setHistoryTick((t) => t + 1);
          }
        }
        markDirty();

        // Phase 2: Recognize strictly locally (downloaded WebGPU model or native browser API)
        if (useContextAi && activeStrength === 'strong' && changes.length > 0) {
          if (
            recognitionTriggerModeRef.current === 'manual' &&
            recognitionEngineRef.current !== 'auto'
          ) {
            pendingManualOcrRef.current.set(clusterId, {
              clusterId,
              input,
              targetStrength: activeStrength,
              refXHeight,
              isMergeUpdate: mergeTargetId !== null,
            });
            setPendingManualCount(pendingManualOcrRef.current.size);
          } else {
            requestClusterAiCorrection(
              clusterId,
              input,
              activeStrength,
              refXHeight,
              mergeTargetId !== null,
            );
          }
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
      for (const controller of clusterAbortControllersRef.current.values()) {
        controller.abort();
      }
      clusterAbortControllersRef.current.clear();
      clusterRequestSeqRef.current.clear();
    };
  }, [computePageRefXHeight, historyRef, onClusterPayload, requestClusterAiCorrection, setStrokes, upsertSmartNote]);

  // High-DPI ResizeObserver + on-demand / active-stroke rAF render loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const refreshRects = () => {
      containerRectRef.current = container.getBoundingClientRect();
      canvasRectRef.current = canvas.getBoundingClientRect();
    };

    const resize = () => {
      const rect = container.getBoundingClientRect();
      containerRectRef.current = rect;
      canvasRectRef.current = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      markDirty();
    };

    const observer = new ResizeObserver(resize);
    observer.observe(container);
    window.addEventListener('resize', refreshRects, { passive: true });
    window.addEventListener('scroll', refreshRects, { capture: true, passive: true });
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
      const hasNoteFades = noteRevealStartRef.current.size > 0;

      if (
        dirtyRef.current ||
        isDrawingRef.current ||
        shapeDragRef.current !== null ||
        selectMarqueeRef.current !== null ||
        moveSelectionRef.current !== null ||
        resizeSelectionRef.current !== null ||
        hasHighlights ||
        hasNoteFades
      ) {
        dirtyRef.current = false;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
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
                const revealStart = noteRevealStartRef.current.get(note.clusterId);
                if (revealStart !== undefined && now - revealStart < 180) {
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

          // Draw smoothly fading SmartNotes on live overlay so static cache stays untouched
          if (noteRevealStartRef.current.size > 0) {
            let finishedFade = false;
            for (const [cid, startedAt] of noteRevealStartRef.current.entries()) {
              const elapsed = now - startedAt;
              const isDone = elapsed >= 180;
              const note = smartNotesRef.current.find((n) => n.clusterId === cid);
              if (!note) {
                noteRevealStartRef.current.delete(cid);
                continue;
              }
              const isStandalone = note.sourceStrokeIds.length === 0;
              if (!isStandalone && (showOriginalInkRef.current || strengthRef.current !== 'strong')) {
                noteRevealStartRef.current.delete(cid);
                continue;
              }
              const t = Math.max(0, Math.min(1, elapsed / 180));
              const eased = isDone ? 1 : 1 - Math.pow(1 - t, 3);
              drawSmartNoteOnCanvas(
                ctx,
                note,
                noteStyleRef.current,
                z,
                p.x,
                p.y,
                centerX,
                centerY,
                bg === 'dark',
                selectedNoteIdRef.current === note.id,
                false,
                eased,
              );
              if (isDone) {
                noteRevealStartRef.current.delete(cid);
                finishedFade = true;
              }
            }
            if (finishedFade) {
              staticCacheDirtyRef.current = true;
              dirtyRef.current = true;
            }
          }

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
            const predicted = !isHl ? predictNextFrame(activePts, 1 / 144) : null;
            const previewPts = predicted ? [...activePts, predicted] : activePts;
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
              arrowStyleRef.current,
              arrowCurveFlipRef.current,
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
              const [bx0, by0, bx1, by1] = getCachedBounds(s.displayPoints);
              sMinX = Math.min(sMinX, bx0);
              sMinY = Math.min(sMinY, by0);
              sMaxX = Math.max(sMaxX, bx1);
              sMaxY = Math.max(sMaxY, by1);
            }
            if (Number.isFinite(sMinX)) {
              const padWorld = 10 / z;
              const rx = centerX + (sMinX - padWorld) * z + p.x;
              const ry = centerY + (sMinY - padWorld) * z + p.y;
              const rw = (sMaxX - sMinX + padWorld * 2) * z;
              const rh = (sMaxY - sMinY + padWorld * 2) * z;
              const strokeCol = bg === 'dark' ? 'rgba(251, 191, 36, 0.86)' : 'rgba(217, 119, 6, 0.86)';
              ctx.save();
              ctx.fillStyle = bg === 'dark' ? 'rgba(245, 158, 11, 0.10)' : 'rgba(180, 83, 9, 0.08)';
              ctx.strokeStyle = strokeCol;
              ctx.lineWidth = 1.4;
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
              ctx.beginPath();
              ctx.roundRect(rx, ry, rw, rh, 10);
              ctx.fill();
              ctx.stroke();
              const handles = getResizeHandles(
                { minX: sMinX, minY: sMinY, maxX: sMaxX, maxY: sMaxY },
                padWorld,
              );
              ctx.fillStyle = bg === 'dark' ? '#18181b' : '#ffffff';
              ctx.lineWidth = 1.6;
              for (const h of handles) {
                const hx = centerX + h.x * z + p.x;
                const hy = centerY + h.y * z + p.y;
                ctx.beginPath();
                ctx.arc(hx, hy, 4.75, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
              }
              const rotHandle = getRotateHandle(
                { minX: sMinX, minY: sMinY, maxX: sMaxX, maxY: sMaxY },
                padWorld,
                24 / z,
              );
              const rhx = centerX + rotHandle.x * z + p.x;
              const rhy = centerY + rotHandle.y * z + p.y;
              const rsx = centerX + rotHandle.stemX * z + p.x;
              const rsy = centerY + rotHandle.stemY * z + p.y;
              ctx.lineWidth = 1.25;
              ctx.beginPath();
              ctx.moveTo(rsx, rsy);
              ctx.lineTo(rhx, rhy + 5.5);
              ctx.stroke();
              ctx.fillStyle = bg === 'dark' ? '#18181b' : '#ffffff';
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.arc(rhx, rhy, 5.5, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
              ctx.fillStyle = bg === 'dark' ? '#fbbf24' : '#d97706';
              ctx.beginPath();
              ctx.arc(rhx, rhy, 2, 0, Math.PI * 2);
              ctx.fill();
              const activeRot = rotateSelectionRef.current;
              if (activeRot) {
                const label = `${normalizeAngleDeg(activeRot.deltaAngleRad)}°`;
                ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
                const tw = ctx.measureText(label).width;
                const bx = rhx + 12;
                const by = rhy - 10;
                ctx.fillStyle = bg === 'dark' ? 'rgba(23, 23, 23, 0.90)' : 'rgba(255, 255, 255, 0.94)';
                ctx.strokeStyle = bg === 'dark' ? 'rgba(255, 255, 255, 0.14)' : 'rgba(217, 119, 6, 0.45)';
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.roundRect(bx, by, tw + 14, 20, 10);
                ctx.fill();
                ctx.stroke();
                ctx.fillStyle = bg === 'dark' ? '#fbbf24' : '#b45309';
                ctx.textBaseline = 'middle';
                ctx.textAlign = 'left';
                ctx.fillText(label, bx + 7, by + 10);
              }
              ctx.restore();
            }
          }

          const activeNoteRot = rotateNoteRef.current;
          if (activeNoteRot) {
            const note = smartNotesRef.current.find((n) => n.id === activeNoteRot.noteId);
            if (note) {
              const nh = getSmartNoteRotateHandle(note, noteStyleRef.current, z);
              const nx = centerX + nh.x * z + p.x;
              const ny = centerY + nh.y * z + p.y;
              const label = `${normalizeAngleDeg(activeNoteRot.nextAngleRad)}°`;
              ctx.save();
              ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
              const tw = ctx.measureText(label).width;
              const bx = nx + 12;
              const by = ny - 10;
              ctx.fillStyle = bg === 'dark' ? 'rgba(23, 23, 23, 0.90)' : 'rgba(255, 255, 255, 0.94)';
              ctx.strokeStyle = bg === 'dark' ? 'rgba(255, 255, 255, 0.14)' : 'rgba(217, 119, 6, 0.45)';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.roundRect(bx, by, tw + 14, 20, 10);
              ctx.fill();
              ctx.stroke();
              ctx.fillStyle = bg === 'dark' ? '#fbbf24' : '#b45309';
              ctx.textBaseline = 'middle';
              ctx.textAlign = 'left';
              ctx.fillText(label, bx + 7, by + 10);
              ctx.restore();
            }
          }

          const activeGuides = activeGuidesRef.current;
          if (activeGuides && activeGuides.guides.length > 0) {
            ctx.save();
            const isDarkBg = bg === 'dark';
            const centerHex = isDarkBg ? '251, 191, 36' : '217, 119, 6';
            const alignHex = isDarkBg ? '56, 189, 248' : '2, 132, 199';
            ctx.lineCap = 'round';
            for (const g of activeGuides.guides) {
              const rgb = g.kind === 'center' ? centerHex : alignHex;
              if (g.axis === 'x') {
                const gx = centerX + g.pos * z + p.x;
                const y0 = g.kind === 'center' ? 0 : Math.max(0, centerY + g.from * z + p.y);
                const y1 = g.kind === 'center' ? cssH : Math.min(cssH, centerY + g.to * z + p.y);
                const grad = ctx.createLinearGradient(gx, y0, gx, y1);
                if (g.kind === 'center') {
                  grad.addColorStop(0, `rgba(${rgb}, 0)`);
                  grad.addColorStop(0.14, `rgba(${rgb}, 0.78)`);
                  grad.addColorStop(0.86, `rgba(${rgb}, 0.78)`);
                  grad.addColorStop(1, `rgba(${rgb}, 0)`);
                } else {
                  grad.addColorStop(0, `rgba(${rgb}, 0.35)`);
                  grad.addColorStop(0.15, `rgba(${rgb}, 0.90)`);
                  grad.addColorStop(0.85, `rgba(${rgb}, 0.90)`);
                  grad.addColorStop(1, `rgba(${rgb}, 0.35)`);
                }
                // Soft luminous halo
                ctx.setLineDash([]);
                ctx.strokeStyle = `rgba(${rgb}, ${isDarkBg ? 0.16 : 0.12})`;
                ctx.lineWidth = g.kind === 'center' ? 4 : 3.5;
                ctx.beginPath();
                ctx.moveTo(gx, y0);
                ctx.lineTo(gx, y1);
                ctx.stroke();
                // Crisp rounded dashed line
                ctx.strokeStyle = grad;
                ctx.lineWidth = 1.15;
                ctx.setLineDash(g.kind === 'center' ? [7, 5] : [4, 4]);
                ctx.beginPath();
                ctx.moveTo(gx, y0);
                ctx.lineTo(gx, y1);
                ctx.stroke();
                // Subtle end ticks / anchors on object alignment guides
                if (g.kind === 'align') {
                  ctx.setLineDash([]);
                  ctx.strokeStyle = `rgba(${rgb}, 0.85)`;
                  ctx.lineWidth = 1.15;
                  ctx.beginPath();
                  ctx.moveTo(gx - 4, y0);
                  ctx.lineTo(gx + 4, y0);
                  ctx.moveTo(gx - 4, y1);
                  ctx.lineTo(gx + 4, y1);
                  ctx.stroke();
                  ctx.fillStyle = isDarkBg ? '#0f172a' : '#ffffff';
                  ctx.beginPath();
                  ctx.arc(gx, (y0 + y1) * 0.5, 2.8, 0, Math.PI * 2);
                  ctx.fill();
                  ctx.stroke();
                }
              } else {
                const gy = centerY + g.pos * z + p.y;
                const x0 = g.kind === 'center' ? 0 : Math.max(0, centerX + g.from * z + p.x);
                const x1 = g.kind === 'center' ? cssW : Math.min(cssW, centerX + g.to * z + p.x);
                const grad = ctx.createLinearGradient(x0, gy, x1, gy);
                if (g.kind === 'center') {
                  grad.addColorStop(0, `rgba(${rgb}, 0)`);
                  grad.addColorStop(0.14, `rgba(${rgb}, 0.78)`);
                  grad.addColorStop(0.86, `rgba(${rgb}, 0.78)`);
                  grad.addColorStop(1, `rgba(${rgb}, 0)`);
                } else {
                  grad.addColorStop(0, `rgba(${rgb}, 0.35)`);
                  grad.addColorStop(0.15, `rgba(${rgb}, 0.90)`);
                  grad.addColorStop(0.85, `rgba(${rgb}, 0.90)`);
                  grad.addColorStop(1, `rgba(${rgb}, 0.35)`);
                }
                ctx.setLineDash([]);
                ctx.strokeStyle = `rgba(${rgb}, ${isDarkBg ? 0.16 : 0.12})`;
                ctx.lineWidth = g.kind === 'center' ? 4 : 3.5;
                ctx.beginPath();
                ctx.moveTo(x0, gy);
                ctx.lineTo(x1, gy);
                ctx.stroke();
                ctx.strokeStyle = grad;
                ctx.lineWidth = 1.15;
                ctx.setLineDash(g.kind === 'center' ? [7, 5] : [4, 4]);
                ctx.beginPath();
                ctx.moveTo(x0, gy);
                ctx.lineTo(x1, gy);
                ctx.stroke();
                if (g.kind === 'align') {
                  ctx.setLineDash([]);
                  ctx.strokeStyle = `rgba(${rgb}, 0.85)`;
                  ctx.lineWidth = 1.15;
                  ctx.beginPath();
                  ctx.moveTo(x0, gy - 4);
                  ctx.lineTo(x0, gy + 4);
                  ctx.moveTo(x1, gy - 4);
                  ctx.lineTo(x1, gy + 4);
                  ctx.stroke();
                  ctx.fillStyle = isDarkBg ? '#0f172a' : '#ffffff';
                  ctx.beginPath();
                  ctx.arc((x0 + x1) * 0.5, gy, 2.8, 0, Math.PI * 2);
                  ctx.fill();
                  ctx.stroke();
                }
              }
            }
            ctx.setLineDash([]);
            if (activeGuides.centeredX && activeGuides.centeredY) {
              const cx = centerX + p.x;
              const cy = centerY + p.y;
              ctx.fillStyle = `rgba(${centerHex}, 0.22)`;
              ctx.beginPath();
              ctx.arc(cx, cy, 8, 0, Math.PI * 2);
              ctx.fill();
              ctx.fillStyle = isDarkBg ? '#18181b' : '#ffffff';
              ctx.strokeStyle = `rgba(${centerHex}, 0.95)`;
              ctx.lineWidth = 1.4;
              ctx.beginPath();
              ctx.moveTo(cx, cy - 4.5);
              ctx.lineTo(cx + 4.5, cy);
              ctx.lineTo(cx, cy + 4.5);
              ctx.lineTo(cx - 4.5, cy);
              ctx.closePath();
              ctx.fill();
              ctx.stroke();
            }
            if (activeGuides.centeredX || activeGuides.centeredY) {
              const label = 'Centro';
              ctx.font = '600 10px ui-sans-serif, system-ui, -apple-system, sans-serif';
              const tw = ctx.measureText(label).width;
              const pw = tw + 22;
              const lx = activeGuides.centeredX
                ? Math.max(8, Math.min(cssW - pw - 8, centerX + p.x + 10))
                : 12;
              const ly = activeGuides.centeredY
                ? Math.max(8, Math.min(cssH - 28, centerY + p.y - 26))
                : 12;
              ctx.fillStyle = isDarkBg ? 'rgba(23, 23, 23, 0.90)' : 'rgba(255, 255, 255, 0.94)';
              ctx.strokeStyle = `rgba(${centerHex}, 0.55)`;
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.roundRect(lx, ly, pw, 20, 10);
              ctx.fill();
              ctx.stroke();
              ctx.fillStyle = `rgba(${centerHex}, 1)`;
              ctx.beginPath();
              ctx.arc(lx + 8.5, ly + 10, 2.25, 0, Math.PI * 2);
              ctx.fill();
              ctx.fillStyle = isDarkBg ? '#fde68a' : '#b45309';
              ctx.textBaseline = 'middle';
              ctx.textAlign = 'left';
              ctx.fillText(label, lx + 15, ly + 10.5);
            }
            ctx.restore();
          }

          const marquee = selectMarqueeRef.current;
          if (marquee) {
            ctx.save();
            ctx.fillStyle = 'rgba(56, 189, 248, 0.09)';
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
            ctx.lineWidth = 1.3;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.setLineDash([4, 4]);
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
              ctx.beginPath();
              ctx.roundRect(rx, ry, rw, rh, 8);
              ctx.fill();
              ctx.stroke();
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
        resizeSelectionRef.current !== null ||
        hasHighlights ||
        noteRevealStartRef.current.size > 0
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
      if (cameraRafRef.current !== 0) {
        window.cancelAnimationFrame(cameraRafRef.current);
        cameraRafRef.current = 0;
      }
      observer.disconnect();
      window.removeEventListener('resize', refreshRects);
      window.removeEventListener('scroll', refreshRects, { capture: true });
      if (staticCacheCanvasRef.current) {
        staticCacheCanvasRef.current.width = 0;
        staticCacheCanvasRef.current.height = 0;
        staticCacheCanvasRef.current = null;
      }
    };
  }, []);

  const screenToWorld = (clientX: number, clientY: number): { x: number; y: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvasRectRef.current ?? canvas.getBoundingClientRect();
    canvasRectRef.current = rect;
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

      let notesChanged = false;
      const x0 = prevPos ? prevPos.x : wx;
      const y0 = prevPos ? prevPos.y : wy;
      const nextNotes = smartNotesRef.current.map((n) => {
        const isStandalone = n.sourceStrokeIds.length === 0;
        if (!isStandalone && !activeForteTypography) return n;
        const updatedMarks = appendNoteEraseMarks(n, x0, y0, wx, wy, radius, noteStyleRef.current);
        if (!updatedMarks) return n;
        if (!precisionNotePrevMarksRef.current.has(n.id)) {
          precisionNotePrevMarksRef.current.set(
            n.id,
            n.eraseMarks ? n.eraseMarks.map((m) => ({ ...m })) : undefined,
          );
        }
        notesChanged = true;
        return { ...n, eraseMarks: updatedMarks };
      });
      if (notesChanged) {
        smartNotesRef.current = nextNotes;
        pendingNotesCommitRef.current = nextNotes;
      }

      if (changed) {
        const nextStrokes = [
          ...strokesRef.current.map((s) => (removedHere.has(s.id) ? { ...s, deleted: true } : s)),
          ...replacements,
        ];
        // Update ref synchronously so rapid 144Hz pointer events never double-split stale strokes
        // and defer React commit until pointer-up via pendingStrokesCommitRef
        strokesRef.current = nextStrokes;
        pendingStrokesCommitRef.current = nextStrokes;
      }
      if (changed || notesChanged) {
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
      pendingStrokesCommitRef.current = nextStrokes;
      markDirty();
    }
    if (!showOriginalInkRef.current) {
      const hitNote = smartNotesRef.current.find(
        (n) =>
          (n.sourceStrokeIds.length === 0 || strengthRef.current === 'strong') &&
          hitTestSmartNote(n, wx, wy, noteStyleRef.current, 6),
      );
      if (hitNote) {
        flushPendingTransformsToReact();
        deleteSmartNote(hitNote);
      }
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'pen') {
      lastPenActivityMsRef.current = performance.now();
    } else if (e.pointerType === 'touch') {
      if (
        shouldRejectPalmTouch(
          performance.now(),
          lastPenActivityMsRef.current,
          isDrawingRef.current && activePointerIdRef.current !== null,
          touchPointersRef.current.size,
        )
      ) {
        return;
      }
      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic or automated pointer events may not have a capturable OS pointerId
      }
      if (touchPointersRef.current.size >= 2) {
        // Commit any active single-pointer edit cleanly before switching to two-finger pinch
        if (dragNoteRef.current) {
          const dn = dragNoteRef.current;
          const moved = smartNotesRef.current.find((n) => n.id === dn.noteId);
          dragNoteRef.current = null;
          flushPendingTransformsToReact();
          if (
            moved &&
            Math.hypot(moved.x - dn.startNoteX, moved.y - dn.startNoteY) > 0.5
          ) {
            historyRef.current.push({
              type: 'move_smart_note',
              id: moved.id,
              prevX: dn.startNoteX,
              prevY: dn.startNoteY,
              nextX: moved.x,
              nextY: moved.y,
            });
            setHistoryTick((t) => t + 1);
          }
        } else if (
          isDrawingRef.current ||
          isErasingRef.current ||
          shapeDragRef.current ||
          moveSelectionRef.current ||
          resizeSelectionRef.current ||
          rotateSelectionRef.current ||
          rotateNoteRef.current
        ) {
          finishStrokeRef.current?.();
          flushPendingTransformsToReact();
        }
        const pts = Array.from(touchPointersRef.current.values());
        pinchStateRef.current = computePinchSnapshot(pts[0], pts[1]);
        isDrawingRef.current = false;
        isErasingRef.current = false;
        isPanningRef.current = false;
        hlShiftStartRef.current = false;
        shapeDragRef.current = null;
        selectMarqueeRef.current = null;
        moveSelectionRef.current = null;
        resizeSelectionRef.current = null;
        rotateSelectionRef.current = null;
        rotateNoteRef.current = null;
        dragNoteRef.current = null;
        activeGuidesRef.current = null;
        activePointsRef.current = [];
        activeRawPointsRef.current = [];
        activePointerIdRef.current = null;
        markOverlayDirty();
        return;
      }
    }
    const activeCanvas = canvasRef.current;
    const activeContainer = containerRef.current;
    if (activeCanvas) canvasRectRef.current = activeCanvas.getBoundingClientRect();
    if (activeContainer) containerRectRef.current = activeContainer.getBoundingClientRect();
    syncCustomCursor(
      e.clientX,
      e.clientY,
      e.pointerType,
      true,
      e.pressure,
      true,
    );
    if (toolRef.current === 'text' && e.button === 0 && !isSpaceDownRef.current) {
      // Keep canvas pointerdown from stealing focus away from the newly mounted inline text input
      e.preventDefault();
      const prevPos = newTextPosRef.current;
      if (prevPos) {
        commitNewTextSession(prevPos, newTextDraftRef.current);
      }
      const world = screenToWorld(e.clientX, e.clientY);
      const rect = canvasRectRef.current ?? canvasRef.current?.getBoundingClientRect();
      if (rect) {
        const clampedSx = Math.max(12, Math.min(Math.max(12, rect.width - 236), e.clientX - rect.left));
        const clampedSy = Math.max(12, Math.min(Math.max(12, rect.height - 56), e.clientY - rect.top - 18));
        const nextPos = {
          id: newTextSessionSeqRef.current++,
          sx: clampedSx,
          sy: clampedSy,
          wx: world.x,
          wy: world.y,
        };
        setSelectedIds([]);
        setSelectedNoteId(null);
        setEditingNoteId(null);
        newTextDraftRef.current = '';
        setNewTextDraft('');
        newTextPosRef.current = nextPos;
        setNewTextPos(nextPos);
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

    if (e.button === 1 || e.button === 2 || isSpaceDownRef.current || toolRef.current === 'pan') {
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
      precisionNotePrevMarksRef.current = new Map();
      lastEraserPosRef.current = null;
      eraseAt(world.x, world.y);
      return;
    }

    if (activeTool === 'select') {
      if (!showOriginalInkRef.current) {
        if (selectedNoteIdRef.current !== null) {
          const selNote = smartNotesRef.current.find(
            (n) =>
              n.id === selectedNoteIdRef.current &&
              (n.sourceStrokeIds.length === 0 || strengthRef.current === 'strong'),
          );
          if (selNote) {
            const nh = getSmartNoteRotateHandle(selNote, noteStyleRef.current, zoomRef.current);
            const hitR = 15 / zoomRef.current;
            if (Math.hypot(world.x - nh.x, world.y - nh.y) <= hitR) {
              rotateNoteRef.current = {
                noteId: selNote.id,
                centerX: nh.centerX,
                centerY: nh.centerY,
                startPointerAngle: Math.atan2(world.y - nh.centerY, world.x - nh.centerX),
                prevAngleRad: selNote.angleRad,
                prevX: selNote.x,
                prevY: selNote.y,
                nextAngleRad: selNote.angleRad,
                nextX: selNote.x,
                nextY: selNote.y,
                changed: false,
              };
              markDirty();
              return;
            }
          }
        }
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
          dragNoteRef.current = {
            noteId: hitNote.id,
            startPointerX: world.x,
            startPointerY: world.y,
            startNoteX: hitNote.x,
            startNoteY: hitNote.y,
          };
          activeGuidesRef.current = null;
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
          const [bx0, by0, bx1, by1] = getCachedBounds(s.displayPoints);
          sMinX = Math.min(sMinX, bx0);
          sMinY = Math.min(sMinY, by0);
          sMaxX = Math.max(sMaxX, bx1);
          sMaxY = Math.max(sMaxY, by1);
        }
        const padWorld = 10 / zoomRef.current;
        if (Number.isFinite(sMinX)) {
          const hitRot = hitTestRotateHandle(
            { minX: sMinX, minY: sMinY, maxX: sMaxX, maxY: sMaxY },
            world.x,
            world.y,
            padWorld,
            24 / zoomRef.current,
            15 / zoomRef.current,
          );
          if (hitRot) {
            const snapshots = new Map<
              number,
              { prevRaw: StrokePoint[]; prevDisplay: StrokePoint[] }
            >();
            for (const s of strokesRef.current) {
              if (s.deleted || !selSet.has(s.id)) continue;
              snapshots.set(s.id, {
                prevRaw: s.rawPoints.map((pt) => ({ ...pt })),
                prevDisplay: s.displayPoints.map((pt) => ({ ...pt })),
              });
            }
            if (snapshots.size > 0) {
              rotateSelectionRef.current = {
                centerX: hitRot.centerX,
                centerY: hitRot.centerY,
                startPointerAngle: Math.atan2(world.y - hitRot.centerY, world.x - hitRot.centerX),
                deltaAngleRad: 0,
                changed: false,
                snapshots,
              };
              markDirty();
              return;
            }
          }
          const hitHandle = hitTestResizeHandle(
            { minX: sMinX, minY: sMinY, maxX: sMaxX, maxY: sMaxY },
            world.x,
            world.y,
            padWorld,
            14 / zoomRef.current,
          );
          if (hitHandle) {
            const snapshots = new Map<
              number,
              { prevRaw: StrokePoint[]; prevDisplay: StrokePoint[] }
            >();
            for (const s of strokesRef.current) {
              if (s.deleted || !selSet.has(s.id)) continue;
              snapshots.set(s.id, {
                prevRaw: s.rawPoints.map((pt) => ({ ...pt })),
                prevDisplay: s.displayPoints.map((pt) => ({ ...pt })),
              });
            }
            if (snapshots.size > 0) {
              resizeSelectionRef.current = {
                corner: hitHandle.corner,
                anchorX: hitHandle.anchorX,
                anchorY: hitHandle.anchorY,
                initHandleDx: hitHandle.x - hitHandle.anchorX,
                initHandleDy: hitHandle.y - hitHandle.anchorY,
                lastScaleX: 1,
                lastScaleY: 1,
                changed: false,
                snapshots,
              };
              markDirty();
              return;
            }
          }
          const hitPad = 12 / zoomRef.current;
          if (
            world.x >= sMinX - hitPad &&
            world.x <= sMaxX + hitPad &&
            world.y >= sMinY - hitPad &&
            world.y <= sMaxY + hitPad
          ) {
            const snapshots = new Map<
              number,
              { prevRaw: StrokePoint[]; prevDisplay: StrokePoint[] }
            >();
            for (const s of strokesRef.current) {
              if (s.deleted || !selSet.has(s.id)) continue;
              snapshots.set(s.id, {
                prevRaw: s.rawPoints.map((pt) => ({ ...pt })),
                prevDisplay: s.displayPoints.map((pt) => ({ ...pt })),
              });
            }
            moveSelectionRef.current = {
              startPointerX: world.x,
              startPointerY: world.y,
              totalDx: 0,
              totalDy: 0,
              snapshots,
            };
            activeGuidesRef.current = null;
            markDirty();
            return;
          }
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
    hlShiftStartRef.current = e.shiftKey && activeTool === 'highlighter';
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
      pressure: rawPressure,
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
    if (e.pointerType === 'pen') {
      lastPenActivityMsRef.current = performance.now();
    } else if (e.pointerType === 'touch' && touchPointersRef.current.has(e.pointerId)) {
      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPointersRef.current.size >= 2 && pinchStateRef.current) {
        const pts = Array.from(touchPointersRef.current.values());
        const nextSnap = computePinchSnapshot(pts[0], pts[1]);
        const prevSnap = pinchStateRef.current;
        const canvas = canvasRef.current;
        if (canvas) {
          const rect = canvasRectRef.current ?? canvas.getBoundingClientRect();
          canvasRectRef.current = rect;
          const updated = computePinchCameraUpdate(
            prevSnap,
            nextSnap,
            rect.left,
            rect.top,
            rect.width,
            rect.height,
            zoomRef.current,
            panRef.current,
          );
          // Sync refs immediately and redraw directly; coalesce React state sync to 1 update/frame
          zoomRef.current = updated.zoom;
          panRef.current = updated.pan;
          markDirty();
          scheduleCameraToReact();
        }
        pinchStateRef.current = nextSnap;
        return;
      }
    }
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
      panRef.current = { x: panRef.current.x + dx, y: panRef.current.y + dy };
      markDirty();
      scheduleCameraToReact();
      return;
    }

    if (isErasingRef.current) {
      const world = screenToWorld(e.clientX, e.clientY);
      eraseAt(world.x, world.y);
      return;
    }

    if (rotateNoteRef.current) {
      const rn = rotateNoteRef.current;
      const world = screenToWorld(e.clientX, e.clientY);
      const pointerAngle = Math.atan2(world.y - rn.centerY, world.x - rn.centerX);
      const rawNext = rn.prevAngleRad + (pointerAngle - rn.startPointerAngle);
      const nextAngle = e.shiftKey ? snapAngleRad(rawNext) : rawNext;
      const note = smartNotesRef.current.find((n) => n.id === rn.noteId);
      if (note) {
        const rotated = rotateSmartNoteAroundCenter(note, noteStyleRef.current, nextAngle, {
          x: rn.centerX,
          y: rn.centerY,
        });
        rn.nextAngleRad = rotated.angleRad;
        rn.nextX = rotated.x;
        rn.nextY = rotated.y;
        rn.changed = true;
        const nextNotes = smartNotesRef.current.map((n) =>
          n.id === rn.noteId
            ? { ...n, x: rotated.x, y: rotated.y, angleRad: rotated.angleRad }
            : n,
        );
        smartNotesRef.current = nextNotes;
        pendingNotesCommitRef.current = nextNotes;
        markDirty();
      }
      return;
    }

    if (dragNoteRef.current) {
      const dn = dragNoteRef.current;
      const world = screenToWorld(e.clientX, e.clientY);
      const rawX = dn.startNoteX + (world.x - dn.startPointerX);
      const rawY = dn.startNoteY + (world.y - dn.startPointerY);
      const targetNote = smartNotesRef.current.find((n) => n.id === dn.noteId);
      if (targetNote) {
        let nextX = rawX;
        let nextY = rawY;
        if (snapGuidesEnabledRef.current && !e.altKey) {
          const candidateBounds = getRotatedSmartNoteWorldBounds(
            { ...targetNote, x: rawX, y: rawY },
            noteStyleRef.current,
          );
          const otherBounds: Bounds2D[] = [];
          const hiddenIds = new Set<number>();
          for (const n of smartNotesRef.current) {
            if (n.id === dn.noteId) continue;
            if (n.sourceStrokeIds.length === 0 || strengthRef.current === 'strong') {
              otherBounds.push(getRotatedSmartNoteWorldBounds(n, noteStyleRef.current));
              for (const sid of n.sourceStrokeIds) hiddenIds.add(sid);
            }
          }
          for (const sid of targetNote.sourceStrokeIds) hiddenIds.add(sid);
          for (const s of strokesRef.current) {
            if (s.deleted || hiddenIds.has(s.id) || s.displayPoints.length === 0) continue;
            const [bx0, by0, bx1, by1] = getCachedBounds(s.displayPoints);
            otherBounds.push({ minX: bx0, minY: by0, maxX: bx1, maxY: by1 });
          }
          const snap = computeAlignmentGuides(candidateBounds, otherBounds, 10 / zoomRef.current);
          nextX = rawX + snap.snapDx;
          nextY = rawY + snap.snapDy;
          activeGuidesRef.current = snap.guides.length > 0 ? snap : null;
        } else {
          activeGuidesRef.current = null;
        }
        const nextNotes = smartNotesRef.current.map((n) =>
          n.id === dn.noteId ? { ...n, x: nextX, y: nextY } : n,
        );
        smartNotesRef.current = nextNotes;
        pendingNotesCommitRef.current = nextNotes;
        markDirty();
      }
      return;
    }

    if (rotateSelectionRef.current) {
      const rot = rotateSelectionRef.current;
      const world = screenToWorld(e.clientX, e.clientY);
      const rawDelta = Math.atan2(world.y - rot.centerY, world.x - rot.centerX) - rot.startPointerAngle;
      const delta = e.shiftKey ? snapAngleRad(rawDelta) : rawDelta;
      rot.deltaAngleRad = delta;
      rot.changed = true;
      const nextStrokes = applyRotationToStrokes(
        strokesRef.current,
        rot.snapshots,
        rot.centerX,
        rot.centerY,
        delta,
      );
      strokesRef.current = nextStrokes;
      pendingStrokesCommitRef.current = nextStrokes;
      markDirty();
      return;
    }

    if (resizeSelectionRef.current) {
      const drag = resizeSelectionRef.current;
      const world = screenToWorld(e.clientX, e.clientY);
      const denomX = Math.abs(drag.initHandleDx) < 1e-3 ? 1 : drag.initHandleDx;
      const denomY = Math.abs(drag.initHandleDy) < 1e-3 ? 1 : drag.initHandleDy;
      const rawSx = (world.x - drag.anchorX) / denomX;
      const rawSy = (world.y - drag.anchorY) / denomY;
      const clampScale = (v: number) => Math.max(0.15, Math.min(8.0, v));
      let sx: number;
      let sy: number;
      if (e.shiftKey) {
        sx = clampScale(rawSx);
        sy = clampScale(rawSy);
      } else {
        const uniform = clampScale(
          Math.abs(rawSx - 1) >= Math.abs(rawSy - 1) ? rawSx : rawSy,
        );
        sx = uniform;
        sy = uniform;
      }
      drag.lastScaleX = sx;
      drag.lastScaleY = sy;
      drag.changed = true;
      const nextStrokes = applyScaleToStrokes(
        strokesRef.current,
        drag.snapshots,
        drag.anchorX,
        drag.anchorY,
        sx,
        sy,
      );
      strokesRef.current = nextStrokes;
      pendingStrokesCommitRef.current = nextStrokes;
      markDirty();
      return;
    }

    if (moveSelectionRef.current) {
      const ms = moveSelectionRef.current;
      const world = screenToWorld(e.clientX, e.clientY);
      const rawDx = world.x - ms.startPointerX;
      const rawDy = world.y - ms.startPointerY;
      let nextDx = rawDx;
      let nextDy = rawDy;
      if (snapGuidesEnabledRef.current && !e.altKey && ms.snapshots.size > 0) {
        let mMinX = Infinity;
        let mMinY = Infinity;
        let mMaxX = -Infinity;
        let mMaxY = -Infinity;
        for (const snap of ms.snapshots.values()) {
          if (snap.prevDisplay.length === 0) continue;
          const [bx0, by0, bx1, by1] = getCachedBounds(snap.prevDisplay);
          mMinX = Math.min(mMinX, bx0 + rawDx);
          mMinY = Math.min(mMinY, by0 + rawDy);
          mMaxX = Math.max(mMaxX, bx1 + rawDx);
          mMaxY = Math.max(mMaxY, by1 + rawDy);
        }
        if (Number.isFinite(mMinX)) {
          const otherBounds: Bounds2D[] = [];
          const hiddenIds = new Set<number>();
          for (const n of smartNotesRef.current) {
            if (n.sourceStrokeIds.length === 0 || strengthRef.current === 'strong') {
              otherBounds.push(getRotatedSmartNoteWorldBounds(n, noteStyleRef.current));
              for (const sid of n.sourceStrokeIds) hiddenIds.add(sid);
            }
          }
          for (const s of strokesRef.current) {
            if (
              s.deleted ||
              ms.snapshots.has(s.id) ||
              hiddenIds.has(s.id) ||
              s.displayPoints.length === 0
            ) {
              continue;
            }
            const [bx0, by0, bx1, by1] = getCachedBounds(s.displayPoints);
            otherBounds.push({ minX: bx0, minY: by0, maxX: bx1, maxY: by1 });
          }
          const snap = computeAlignmentGuides(
            { minX: mMinX, minY: mMinY, maxX: mMaxX, maxY: mMaxY },
            otherBounds,
            10 / zoomRef.current,
          );
          nextDx = rawDx + snap.snapDx;
          nextDy = rawDy + snap.snapDy;
          activeGuidesRef.current = snap.guides.length > 0 ? snap : null;
        } else {
          activeGuidesRef.current = null;
        }
      } else {
        activeGuidesRef.current = null;
      }
      ms.totalDx = nextDx;
      ms.totalDy = nextDy;
      const nextStrokes = applyTranslationToStrokes(
        strokesRef.current,
        ms.snapshots,
        nextDx,
        nextDy,
      );
      strokesRef.current = nextStrokes;
      pendingStrokesCommitRef.current = nextStrokes;
      markDirty();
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
      (ev) => Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY),
    );
    const events = validCoalesced.length > 0 ? validCoalesced : [e.nativeEvent];

    // Hold Shift while highlighting to snap to a ruler-straight horizontal or vertical line
    if (
      (e.shiftKey || hlShiftStartRef.current || hlSnappedRef.current) &&
      toolRef.current === 'highlighter' &&
      activeRawPointsRef.current.length > 0
    ) {
      const origin = activeRawPointsRef.current[0];
      const world = screenToWorld(e.clientX, e.clientY);
      const snapped = snapHighlighterEndpoint(origin, world);
      const tS = Math.max(lastSampleTsRef.current + 0.008, (e.timeStamp - startTimeRef.current) / 1000);
      lastSampleTsRef.current = tS;
      hlSnappedRef.current = true;
      activePointsRef.current = [
        origin,
        { x: snapped.x, y: snapped.y, pressure: 0.65, t_s: tS },
      ];
      lastRawWorldRef.current = snapped;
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
      const tS = Math.max(evTs, lastSampleTsRef.current + 0.001);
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
        pressure: rawPressure,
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

      if (
        precisionOriginalRemovedRef.current.size > 0 ||
        precisionAddedIdsRef.current.size > 0 ||
        precisionNotePrevMarksRef.current.size > 0
      ) {
        const tempAddedSet = precisionAddedIdsRef.current;
        const removedOrigIds = Array.from(precisionOriginalRemovedRef.current);
        const prevMarksMap = precisionNotePrevMarksRef.current;
        precisionOriginalRemovedRef.current = new Set();
        precisionAddedIdsRef.current = new Set();
        precisionNotePrevMarksRef.current = new Map();

        const noteMaskChanges: Array<{
          id: number;
          prevMarks?: NoteEraseMark[];
          nextMarks?: NoteEraseMark[];
        }> = [];
        for (const [noteId, prevMarks] of prevMarksMap.entries()) {
          const curNote = smartNotesRef.current.find((n) => n.id === noteId);
          noteMaskChanges.push({
            id: noteId,
            prevMarks,
            nextMarks: curNote?.eraseMarks ? curNote.eraseMarks.map((m) => ({ ...m })) : undefined,
          });
        }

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
          pendingStrokesCommitRef.current = cleaned;
          markDirty();
        }
        flushPendingTransformsToReact();

        if (
          expandedRemovedIds.length > 0 ||
          survivingAddedIds.length > 0 ||
          noteMaskChanges.length > 0
        ) {
          historyRef.current.push({
            type: 'erase_segments',
            removedIds: expandedRemovedIds,
            addedIds: survivingAddedIds,
            ...(noteMaskChanges.length > 0 ? { noteMaskChanges } : {}),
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
          const updated = strokesRef.current.map((s) =>
            extraSet.has(s.id) ? { ...s, deleted: true } : s,
          );
          strokesRef.current = updated;
          pendingStrokesCommitRef.current = updated;
          markDirty();
        }
        flushPendingTransformsToReact();
        historyRef.current.push({ type: 'delete_strokes', ids: expandedIds });
        setHistoryTick((t) => t + 1);
      } else {
        flushPendingTransformsToReact();
      }
      return;
    }

    if (rotateNoteRef.current) {
      const rn = rotateNoteRef.current;
      rotateNoteRef.current = null;
      flushPendingTransformsToReact();
      if (rn.changed && Math.abs(rn.nextAngleRad - rn.prevAngleRad) > 0.004) {
        historyRef.current.push({
          type: 'rotate_smart_note',
          id: rn.noteId,
          prevAngleRad: rn.prevAngleRad,
          nextAngleRad: rn.nextAngleRad,
          prevX: rn.prevX,
          prevY: rn.prevY,
          nextX: rn.nextX,
          nextY: rn.nextY,
        });
        setHistoryTick((t) => t + 1);
      }
      markDirty();
      return;
    }

    if (rotateSelectionRef.current) {
      const rot = rotateSelectionRef.current;
      rotateSelectionRef.current = null;
      flushPendingTransformsToReact();
      if (rot.changed && Math.abs(rot.deltaAngleRad) > 0.004) {
        const changes = Array.from(rot.snapshots.entries()).map(([id, snap]) => ({
          id,
          prevRaw: snap.prevRaw,
          prevDisplay: snap.prevDisplay,
          nextRaw: rotatePointsAroundCenter(
            snap.prevRaw,
            rot.centerX,
            rot.centerY,
            rot.deltaAngleRad,
          ),
          nextDisplay: rotatePointsAroundCenter(
            snap.prevDisplay,
            rot.centerX,
            rot.centerY,
            rot.deltaAngleRad,
          ),
        }));
        const nextAngle = selectionAngleRadRef.current + rot.deltaAngleRad;
        selectionAngleRadRef.current = nextAngle;
        setSelectionAngleRad(nextAngle);
        historyRef.current.push({ type: 'transform_strokes', changes });
        setHistoryTick((t) => t + 1);
      }
      markDirty();
      return;
    }

    if (resizeSelectionRef.current) {
      const drag = resizeSelectionRef.current;
      resizeSelectionRef.current = null;
      flushPendingTransformsToReact();
      if (
        drag.changed &&
        (Math.abs(drag.lastScaleX - 1) > 0.005 || Math.abs(drag.lastScaleY - 1) > 0.005)
      ) {
        const changes = Array.from(drag.snapshots.entries()).map(([id, snap]) => ({
          id,
          prevRaw: snap.prevRaw,
          prevDisplay: snap.prevDisplay,
          nextRaw: scalePointsFromAnchor(
            snap.prevRaw,
            drag.anchorX,
            drag.anchorY,
            drag.lastScaleX,
            drag.lastScaleY,
          ),
          nextDisplay: scalePointsFromAnchor(
            snap.prevDisplay,
            drag.anchorX,
            drag.anchorY,
            drag.lastScaleX,
            drag.lastScaleY,
          ),
        }));
        historyRef.current.push({ type: 'transform_strokes', changes });
        setHistoryTick((t) => t + 1);
      }
      markDirty();
      return;
    }

    if (moveSelectionRef.current) {
      const moved = moveSelectionRef.current;
      moveSelectionRef.current = null;
      activeGuidesRef.current = null;
      flushPendingTransformsToReact();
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
      const hiddenStrokeIds = new Set<number>();
      if (strengthRef.current === 'strong' && !showOriginalInkRef.current) {
        for (const n of smartNotesRef.current) {
          for (const sid of n.sourceStrokeIds) hiddenStrokeIds.add(sid);
        }
      }
      const dist = Math.hypot(m.x1 - m.x0, m.y1 - m.y0);
      if (m.lasso && m.lasso.length >= 3) {
        const hits: number[] = [];
        for (const s of strokesRef.current) {
          if (s.deleted || hiddenStrokeIds.has(s.id) || s.displayPoints.length === 0) continue;
          if (polygonContainsStroke(s.displayPoints, m.lasso)) {
            hits.push(s.id);
          }
        }
        setSelectedIds(hits);
      } else if (dist < 6) {
        const thresh = Math.max(14 / zoomRef.current, 6);
        const hit = [...strokesRef.current]
          .reverse()
          .find(
            (s) =>
              !s.deleted &&
              !hiddenStrokeIds.has(s.id) &&
              hitTestStroke(s.displayPoints, m.x0, m.y0, thresh),
          );
        setSelectedIds(hit ? [hit.id] : []);
      } else {
        const rx0 = Math.min(m.x0, m.x1);
        const ry0 = Math.min(m.y0, m.y1);
        const rx1 = Math.max(m.x0, m.x1);
        const ry1 = Math.max(m.y0, m.y1);
        const hits: number[] = [];
        for (const s of strokesRef.current) {
          if (s.deleted || hiddenStrokeIds.has(s.id) || s.displayPoints.length === 0) continue;
          const [bx0, by0, bx1, by1] = getCachedBounds(s.displayPoints);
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
          arrowStyleRef.current,
          arrowCurveFlipRef.current,
        );
        if (pts.length >= 2) {
          const id = nextStrokeIdRef.current++;
          const shapeKind = SHAPE_TOOLS.has(toolRef.current)
            ? (toolRef.current as 'line' | 'arrow' | 'rect' | 'ellipse')
            : undefined;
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
            ...(shapeKind ? { isShape: true, shapeKind } : {}),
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
    const wasHlSnapped = isHlTool && (Boolean(e?.shiftKey) || hlShiftStartRef.current || hlSnappedRef.current);
    const hadShiftStart = hlShiftStartRef.current;
    hlSnappedRef.current = false;
    hlShiftStartRef.current = false;

    // Capture the final pointerup endpoint so fast short mouse/stylus strokes never lose their end segment
    if (
      wasHlSnapped &&
      activeRawPointsRef.current.length > 0
    ) {
      if (
        e &&
        e.type === 'pointerup' &&
        (e.shiftKey || hadShiftStart) &&
        Number.isFinite(e.clientX) &&
        Number.isFinite(e.clientY) &&
        (e.clientX !== 0 || e.clientY !== 0)
      ) {
        const origin = activeRawPointsRef.current[0];
        const worldEnd = screenToWorld(e.clientX, e.clientY);
        const snapped = snapHighlighterEndpoint(origin, worldEnd);
        const tS = lastSampleTsRef.current + 0.008;
        activePointsRef.current = [
          origin,
          { x: snapped.x, y: snapped.y, pressure: 0.65, t_s: tS },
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
          pressure: rawPressure,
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

  finishStrokeRef.current = finishStroke;

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvasRectRef.current ?? canvas.getBoundingClientRect();
    canvasRectRef.current = rect;
    const cx = rect.width * 0.5;
    const cy = rect.height * 0.5;
    const cursorOffsetX = e.clientX - rect.left - cx;
    const cursorOffsetY = e.clientY - rect.top - cy;

    const factor = e.deltaY < 0 ? 1.09 : 0.92;
    const prevZoom = zoomRef.current;
    const nextZoom = Math.min(Math.max(prevZoom * factor, MIN_PINCH_ZOOM), 4);
    const scale = nextZoom / prevZoom;
    const prevPan = panRef.current;

    zoomRef.current = nextZoom;
    panRef.current = {
      x: cursorOffsetX - (cursorOffsetX - prevPan.x) * scale,
      y: cursorOffsetY - (cursorOffsetY - prevPan.y) * scale,
    };
    markDirty();
    scheduleCameraToReact();
  };

  const handleFitToContent = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const s of strokesRef.current) {
      if (s.deleted || s.displayPoints.length === 0) continue;
      const [bx0, by0, bx1, by1] = getCachedBounds(s.displayPoints);
      minX = Math.min(minX, bx0);
      minY = Math.min(minY, by0);
      maxX = Math.max(maxX, bx1);
      maxY = Math.max(maxY, by1);
    }
    for (const n of smartNotesRef.current) {
      const b = getRotatedSmartNoteWorldBounds(n, noteStyleRef.current);
      minX = Math.min(minX, b.minX);
      minY = Math.min(minY, b.minY);
      maxX = Math.max(maxX, b.maxX);
      maxY = Math.max(maxY, b.maxY);
    }
    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
      const bgImg = bgImageElRef.current;
      if (bgImg && bgImg.naturalWidth > 0 && bgImg.naturalHeight > 0) {
        const fitScale = Math.min(920 / bgImg.naturalWidth, 680 / bgImg.naturalHeight, 1.5);
        const halfW = bgImg.naturalWidth * fitScale * 0.5;
        const halfH = bgImg.naturalHeight * fitScale * 0.5;
        minX = -halfW;
        maxX = halfW;
        minY = -halfH;
        maxY = halfH;
      }
    }
    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    const contentW = Math.max(80, maxX - minX);
    const contentH = Math.max(80, maxY - minY);
    const padX = Math.min(56, rect.width * 0.1);
    const padY = Math.min(72, rect.height * 0.14);
    const fitZ = Math.min(
      (rect.width - padX * 2) / contentW,
      (rect.height - padY * 2) / contentH,
    );
    const nextZ = Math.max(0.35, Math.min(1.25, Number(fitZ.toFixed(2))));
    const midX = (minX + maxX) * 0.5;
    const midY = (minY + maxY) * 0.5;
    setZoom(nextZ);
    setPan({ x: -midX * nextZ, y: -midY * nextZ });
  }, []);

  // Automatically frame page content on narrow mobile/tablet viewports on mount & doc switch
  const didAutoFitRef = useRef<number>(-1);
  useEffect(() => {
    if (typeof window === 'undefined' || window.innerWidth >= 640) return;
    if (didAutoFitRef.current === docGeneration) return;
    didAutoFitRef.current = docGeneration;
    const rafId = window.requestAnimationFrame(() => {
      handleFitToContent();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [docGeneration, handleFitToContent]);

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
    (hex: string, rememberRecent = false, recordUndo = rememberRecent) => {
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
        if (recordUndo && (styleChanges.length > 0 || noteColorChange)) {
          historyRef.current.push({
            type: 'style_strokes',
            changes: styleChanges,
            ...(noteColorChange ? { noteColorChange } : {}),
          });
          setHistoryTick((t) => t + 1);
        }
      }
      if (rememberRecent) {
        rememberRecentColor(normalized);
      }
    },
    [historyRef, isHighlighter, markDirty, rememberRecentColor, selectedIds, selectedNoteId, setSmartNotes, setStrokes, tool],
  );

  return (
    <div
      className={
        hidden
          ? 'hidden'
          : 'flex flex-col flex-1 min-h-[540px] w-full bg-neutral-950'
      }
    >
      {/* Clean Responsive Studio Toolbar — zero overlap on mobile, calm on desktop */}
      <div className="relative z-20 flex items-center justify-between gap-2 h-12 sm:h-11 px-2.5 md:px-4 bg-neutral-900/90 backdrop-blur-md border-b border-white/10 text-xs">
        {/* Left: Core Mode, AI Strength (sm+), and Typography style (xl+) */}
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
              className={`flex items-center gap-1 h-9 px-2.5 sm:h-auto sm:px-2 sm:py-1 rounded-md font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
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
              className={`flex items-center gap-1 h-9 px-2.5 sm:h-auto sm:px-2 sm:py-1 rounded-md font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                mode === 'freehand'
                  ? 'bg-neutral-100 text-neutral-950'
                  : 'text-neutral-300 hover:text-white'
              }`}
            >
              <PenTool className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Libero</span>
            </button>
          </div>

          <div className="hidden sm:block w-px h-4 bg-neutral-800 shrink-0" />

          {/* Compact AI Strength Selector (sm+ inline; inside Foglio popover on mobile) */}
          <div
            role="group"
            aria-label="Forza algoritmo AI e contesto"
            className="hidden sm:flex items-center gap-0.5 shrink-0"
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

          {/* Handwritten Typography Style inline on wide desktop only */}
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
                </div>
              </>
            );
          })()}
        </div>

        {/* Right: Color Dots (sm+) / Wheel Trigger, Tool Width (lg+), Undo/Redo, Safe Clear & Settings */}
        <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
          {/* Ink / Highlighter Swatches (sm+) + Color Wheel Popover */}
          <div ref={colorPickerRef} className="relative flex items-center gap-1.5 px-0.5 sm:px-1">
            <div className="hidden sm:flex items-center gap-1.5">
              {swatches.map((sw) => {
                const active = activeSwatchColor.toLowerCase() === sw.value.toLowerCase();
                return (
                  <button
                    key={sw.value}
                    type="button"
                    title={sw.label}
                    aria-label={`Colore ${sw.label}`}
                    onClick={() => applyPickedColor(sw.value, false, true)}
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
            </div>
            <button
              type="button"
              onClick={() => setColorPickerOpen((o) => !o)}
              aria-expanded={colorPickerOpen}
              aria-label="Apri ruota colori e opzioni tratto"
              title="Ruota colori, opacità evidenziatore e stile tratto"
              className={`relative w-8 h-8 sm:w-5 sm:h-5 rounded-full flex items-center justify-center cursor-pointer transition-transform ${
                colorPickerOpen || isCustomColorActive
                  ? 'scale-110 ring-2 ring-amber-400 ring-offset-1 ring-offset-neutral-900'
                  : 'hover:scale-105 opacity-95 hover:opacity-100'
              }`}
              style={{
                background:
                  'conic-gradient(#ef4444, #f59e0b, #fde047, #4ade80, #38bdf8, #818cf8, #ec4899, #ef4444)',
              }}
            >
              <span
                className="w-3.5 h-3.5 sm:w-2.5 sm:h-2.5 rounded-full border border-neutral-950/70 shadow-sm"
                style={{ backgroundColor: activeSwatchColor }}
              />
            </button>

            {!isHighlighter && tool !== 'eraser' && penLineStyle !== 'solid' && (
              <button
                type="button"
                onClick={() => setColorPickerOpen(true)}
                title={`Stile tratto attivo: ${penLineStyle === 'dashed' ? 'Tratteggiata' : 'Punteggiata'} (clicca per cambiare)`}
                aria-label={`Stile tratto ${penLineStyle === 'dashed' ? 'tratteggiata' : 'punteggiata'}`}
                className="flex items-center gap-1.5 h-7 px-2 rounded-lg border border-amber-400/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20 text-[10.5px] font-medium whitespace-nowrap transition-colors cursor-pointer shrink-0"
              >
                <span
                  aria-hidden="true"
                  className={`w-4 border-t-2 ${penLineStyle === 'dashed' ? 'border-dashed' : 'border-dotted'} border-amber-300`}
                />
                <span className="hidden md:inline">
                  {penLineStyle === 'dashed' ? 'Tratteggiata' : 'Punteggiata'}
                </span>
              </button>
            )}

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
                onClose={closeColorPicker}
              />
            )}
          </div>

          {/* Tool-aware Width / Eraser Controls */}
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
                  className={`h-8 px-2.5 sm:h-auto sm:px-2 sm:py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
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
                  className={`h-8 px-2.5 sm:h-auto sm:px-2 sm:py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    eraserMode === 'precision'
                      ? 'bg-amber-500 text-neutral-950'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  Normale
                </button>
              </div>
              <div className="hidden lg:flex items-center gap-0.5 shrink-0">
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
            <div className="hidden lg:flex items-center gap-0.5 shrink-0">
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

          {/* Ghost Icon Actions: Undo / Redo / Two-Step Clear (sm+) */}
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={handleUndo}
              disabled={!canUndo}
              aria-label="Annulla"
              title="Annulla (Ctrl+Z)"
              className="p-2 sm:p-1.5 rounded-md text-neutral-300 hover:text-white hover:bg-neutral-800 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <Undo2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={!canRedo}
              aria-label="Ripristina"
              title="Ripristina (Ctrl+Y)"
              className="p-2 sm:p-1.5 rounded-md text-neutral-300 hover:text-white hover:bg-neutral-800 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              <Redo2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
            </button>
            {confirmClearToolbar ? (
              <button
                type="button"
                onClick={() => {
                  setConfirmClearToolbar(false);
                  handleClear();
                }}
                onBlur={() => setConfirmClearToolbar(false)}
                className="hidden sm:inline-flex items-center px-2 py-1 rounded-md bg-rose-500/20 border border-rose-500/50 text-rose-200 hover:bg-rose-500/30 text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer"
              >
                Sicuro?
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearToolbar(true)}
                aria-label="Pulisci foglio"
                title="Pulisci foglio"
                className="hidden sm:inline-flex p-1.5 rounded-md text-neutral-300 hover:text-rose-300 hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Foglio & AI Settings Popover */}
          <div ref={settingsRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setSettingsOpen((o) => !o)}
              aria-expanded={settingsOpen}
              aria-label="Impostazioni foglio e scrittura"
              title="Sfondo, stile scrittura, AI e opzioni foglio"
              className={`flex items-center gap-1 p-2 sm:px-2 sm:py-1 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer ${
                settingsOpen
                  ? 'bg-neutral-800 text-amber-300'
                  : 'text-neutral-300 hover:text-white hover:bg-neutral-800'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
              <span className="hidden lg:inline">Foglio</span>
            </button>

            {settingsOpen && (
              <CanvasSettingsPopover
                strength={strength}
                onStrengthChange={handleStrengthChange}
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
                recognitionEngine={recognitionEngine}
                onRecognitionEngineChange={handleRecognitionEngineChange}
                recognitionTriggerMode={recognitionTriggerMode}
                onRecognitionTriggerModeChange={handleRecognitionTriggerModeChange}
                localEngineStates={localEngineStates}
                onLoadLocalEngine={handleLoadLocalEngine}
                onDeactivateLocalEngine={handleDeactivateLocalEngine}
                onUnloadLocalEngine={handleUnloadLocalEngine}
                onRestartLocalEngine={handleRestartLocalEngine}
                onSwitchEngineDevice={handleSwitchEngineDevice}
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
                snapGuidesEnabled={snapGuidesEnabled}
                onSnapGuidesChange={handleSnapGuidesChange}
                onMarkDirty={markDirty}
                onClose={closeSettings}
              />
            )}
          </div>
        </div>
      </div>

      {/* Main Workspace: Bottom thumb dock on mobile, Left tool rail on tablet/desktop */}
      <div className="flex flex-col-reverse sm:flex-row flex-1 min-h-0 w-full">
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
            data-recognition-engine={recognitionEngine}
            data-background={background}
            data-pointer-type={effectivePointerKind}
            data-pointer-profile={pointerProfile}
            onPointerEnter={(ev) => {
              syncCustomCursor(ev.clientX, ev.clientY, ev.pointerType, ev.buttons > 0, ev.pressure, true);
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(ev) => {
              const wasPinching = pinchStateRef.current !== null;
              const hadDragOrGuides =
                dragNoteRef.current !== null || activeGuidesRef.current !== null;
              const wasPanning = isPanningRef.current;
              if (ev.pointerType === 'touch') {
                touchPointersRef.current.delete(ev.pointerId);
                if (touchPointersRef.current.size < 2) {
                  pinchStateRef.current = null;
                }
              }
              const completedDragNote = dragNoteRef.current;
              dragNoteRef.current = null;
              activeGuidesRef.current = null;
              syncCustomCursor(ev.clientX, ev.clientY, ev.pointerType, false, 0.5, true);
              if (wasPinching || wasPanning) {
                flushCameraToReact();
              }
              flushPendingTransformsToReact();
              if (completedDragNote) {
                const movedNote = smartNotesRef.current.find((n) => n.id === completedDragNote.noteId);
                if (
                  movedNote &&
                  Math.hypot(
                    movedNote.x - completedDragNote.startNoteX,
                    movedNote.y - completedDragNote.startNoteY,
                  ) > 0.5
                ) {
                  historyRef.current.push({
                    type: 'move_smart_note',
                    id: movedNote.id,
                    prevX: completedDragNote.startNoteX,
                    prevY: completedDragNote.startNoteY,
                    nextX: movedNote.x,
                    nextY: movedNote.y,
                  });
                  setHistoryTick((t) => t + 1);
                }
              }
              if (!wasPinching) {
                finishStroke(ev);
              } else {
                activePointerIdRef.current = null;
              }
              if (wasPinching || hadDragOrGuides) {
                markDirty();
              }
            }}
            onPointerCancel={(ev) => {
              const wasPinching = pinchStateRef.current !== null;
              const hadDragOrGuides =
                dragNoteRef.current !== null || activeGuidesRef.current !== null;
              const wasPanning = isPanningRef.current;
              if (ev.pointerType === 'touch') {
                touchPointersRef.current.delete(ev.pointerId);
                if (touchPointersRef.current.size < 2) {
                  pinchStateRef.current = null;
                }
              }
              const cancelledDragNote = dragNoteRef.current;
              dragNoteRef.current = null;
              activeGuidesRef.current = null;
              syncCustomCursor(null, null, ev.pointerType, false, 0.5, false);
              if (wasPinching || wasPanning) {
                flushCameraToReact();
              }
              flushPendingTransformsToReact();
              if (cancelledDragNote) {
                const movedNote = smartNotesRef.current.find((n) => n.id === cancelledDragNote.noteId);
                if (
                  movedNote &&
                  Math.hypot(
                    movedNote.x - cancelledDragNote.startNoteX,
                    movedNote.y - cancelledDragNote.startNoteY,
                  ) > 0.5
                ) {
                  historyRef.current.push({
                    type: 'move_smart_note',
                    id: movedNote.id,
                    prevX: cancelledDragNote.startNoteX,
                    prevY: cancelledDragNote.startNoteY,
                    nextX: movedNote.x,
                    nextY: movedNote.y,
                  });
                  setHistoryTick((t) => t + 1);
                }
              }
              // On pointercancel (OS gesture / palm cancel), discard in-progress stroke rather than committing it
              isDrawingRef.current = false;
              isErasingRef.current = false;
              isPanningRef.current = false;
              hlShiftStartRef.current = false;
              hlSnappedRef.current = false;
              shapeDragRef.current = null;
              selectMarqueeRef.current = null;
              moveSelectionRef.current = null;
              resizeSelectionRef.current = null;
              rotateSelectionRef.current = null;
              rotateNoteRef.current = null;
              activePointsRef.current = [];
              activeRawPointsRef.current = [];
              activePointerIdRef.current = null;
              markOverlayDirty();
              if (wasPinching || hadDragOrGuides) {
                markDirty();
              }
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
                setStrokes((prev) =>
                  prev.map((s) => (dotIdsToDrop.has(s.id) ? { ...s, deleted: true } : s)),
                );
                markDirty();
              }

              const rect = canvasRef.current?.getBoundingClientRect();
              if (!rect) return;
              const sx = rect.width * 0.5 + hitNote.x * zoomRef.current + panRef.current.x;
              const sy = rect.height * 0.5 + hitNote.y * zoomRef.current + panRef.current.y;
              editingNoteCancelledRef.current = false;
              editingNoteCommittedRef.current = false;
              setEditingNoteId(hitNote.id);
              setEditingNoteDraft(hitNote.text);
              setEditingNotePos({
                x: Math.max(12, Math.min(Math.max(12, rect.width - 216), sx)),
                y: Math.max(12, Math.min(Math.max(12, rect.height - 52), sy - 20)),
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
              key={newTextPos.id}
              style={{
                left: `${newTextPos.sx}px`,
                top: `${newTextPos.sy}px`,
              }}
              className="absolute z-20"
              onSubmit={(ev) => {
                ev.preventDefault();
                commitNewTextSession(newTextPos, newTextDraftRef.current);
              }}
            >
              <input
                ref={newTextInputRef}
                autoFocus
                type="text"
                placeholder="Scrivi titolo o nota..."
                value={newTextDraft}
                onChange={(ev) => {
                  const v = ev.target.value;
                  newTextDraftRef.current = v;
                  setNewTextDraft(v);
                }}
                onKeyDown={(ev) => {
                  if (ev.key === 'Escape') {
                    ev.stopPropagation();
                    newTextCommittedIdRef.current = newTextPos.id;
                    if (newTextPosRef.current?.id === newTextPos.id) {
                      newTextPosRef.current = null;
                      newTextDraftRef.current = '';
                      setNewTextPos(null);
                      setNewTextDraft('');
                    }
                  }
                }}
                onBlur={() => {
                  commitNewTextSession(newTextPos, newTextDraftRef.current);
                }}
                style={{
                  fontFamily:
                    (NOTE_FONT_OPTIONS.find((o) => o.id === noteStyle) ?? NOTE_FONT_OPTIONS[0]).family,
                  fontStyle: (NOTE_FONT_OPTIONS.find((o) => o.id === noteStyle) ?? NOTE_FONT_OPTIONS[0]).italic
                    ? 'italic'
                    : 'normal',
                  fontSize: '26px',
                  color: inkColor,
                }}
                className={`min-w-[180px] max-w-[calc(100vw-32px)] px-3 py-1.5 rounded-xl border backdrop-blur-md outline-none shadow-2xl ${
                  background === 'dark'
                    ? 'bg-neutral-900/90 border-amber-400/75 placeholder:text-neutral-500'
                    : 'bg-white/92 border-amber-600/80 placeholder:text-neutral-400'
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
              if (editingNoteCommittedRef.current) {
                return;
              }
              editingNoteCommittedRef.current = true;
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
                    n.id === targetId
                      ? { ...n, text: cleaned, isMath: nextIsMath, eraseMarks: undefined }
                      : n,
                  ),
                );
                historyRef.current.push({
                  type: 'edit_smart_note',
                  id: targetId,
                  prevText: existing.text,
                  nextText: cleaned,
                  prevIsMath: existing.isMath,
                  nextIsMath,
                  ...(existing.eraseMarks ? { prevEraseMarks: existing.eraseMarks } : {}),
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
                    editingNoteCommittedRef.current = false;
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
                  className={`min-w-[180px] px-3 py-1.5 rounded-xl border backdrop-blur-md outline-none shadow-2xl ${
                    background === 'dark'
                      ? 'bg-neutral-900/90 border-amber-400/75 text-amber-100'
                      : 'bg-white/92 border-amber-600/80 text-neutral-900'
                  }`}
                />
              </form>
            );
          })()}

          {/* Floating Arrow Style Dock (only visible when Arrow tool is active) */}
          {tool === 'arrow' && selectedIds.length === 0 && selectedNoteId === null && (
            <ArrowStyleDock
              options={ARROW_STYLE_OPTIONS}
              arrowStyle={arrowStyle}
              arrowCurveFlip={arrowCurveFlip}
              onSelectStyle={handleArrowStyleChange}
              onToggleCurveFlip={() => setArrowCurveFlip((cur) => !cur)}
            />
          )}

          {/* Floating Selection Dock for strokes/arrows/shapes */}
          {selectedIds.length > 0 && (
            <StrokeSelectionDock
              selectedCount={selectedIds.length}
              selectionAngleDeg={normalizeAngleDeg(selectionAngleRad)}
              canBeautify={canBeautifySelection}
              onRotateBy={rotateSelectedStrokesBy}
              onSetAngleDeg={setSelectedStrokesAngleDeg}
              onBeautify={handleBeautifySelection}
              onDuplicate={handleDuplicateSelection}
              onDelete={handleDeleteSelection}
              onClear={() => setSelectedIds([])}
            />
          )}

          {/* Floating Selected Smart Note Dock */}
          {selectedIds.length === 0 && selectedNoteId !== null && (() => {
            const note = smartNotes.find((n) => n.id === selectedNoteId);
            if (!note) return null;
            const openEditor = () => {
              const rect = canvasRef.current?.getBoundingClientRect();
              if (!rect) return;
              const sx = rect.width * 0.5 + note.x * zoomRef.current + panRef.current.x;
              const sy = rect.height * 0.5 + note.y * zoomRef.current + panRef.current.y;
              editingNoteCancelledRef.current = false;
              editingNoteCommittedRef.current = false;
              setEditingNoteId(note.id);
              setEditingNoteDraft(note.text);
              setEditingNotePos({
                x: Math.max(12, Math.min(rect.width - 204, sx)),
                y: Math.max(12, Math.min(rect.height - 56, sy - 20)),
                fontSize: Math.max(16, Math.min(34, note.fontSize * zoomRef.current * 0.72)),
              });
            };
            return (
              <SmartNoteSelectionDock
                note={note}
                noteDeg={normalizeAngleDeg(note.angleRad)}
                onResizeTo={resizeSelectedNoteTo}
                onRotateBy={rotateSelectedNoteBy}
                onSetAngleDeg={setSelectedNoteAngleDeg}
                onEdit={openEditor}
                onDuplicate={handleDuplicateSelection}
                onDelete={() => deleteSmartNote(note)}
                onClear={() => setSelectedNoteId(null)}
              />
            );
          })()}

          {/* Quiet unboxed metadata overlay at bottom-left (sm+) + collision-free mobile status pill */}
          {(() => {
            const loadingEntry = LOCAL_ENGINE_IDS.find(
              (id) => localEngineStates[id].status === 'loading',
            );
            const runningEntry =
              recognitionEngine !== 'auto'
                ? localEngineStates[recognitionEngine].status === 'running'
                  ? recognitionEngine
                  : null
                : (LOCAL_ENGINE_IDS.find((id) => localEngineStates[id].status === 'running') ?? null);
            const runningLabel = runningEntry
              ? `${RECOGNITION_ENGINE_MAP[runningEntry].label} · ${localEngineStates[runningEntry].statusText || 'Lettura…'}`
              : null;
            const loadingLabel = loadingEntry
              ? `Preparazione ${RECOGNITION_ENGINE_MAP[loadingEntry].label} · ${Math.round(localEngineStates[loadingEntry].progress)}%`
              : null;
            const hasExternalError =
              Boolean(externalNotice) && externalNoticeLevel === 'error';
            const displayStatus = hasExternalError
              ? externalNotice
              : (runningLabel ?? contextStatus ?? loadingLabel ?? externalNotice);
            const hasSelectionDock = selectedIds.length > 0 || selectedNoteId !== null;
            const showMobilePill =
              (Boolean(displayStatus) || pendingManualCount > 0) &&
              (hasExternalError ||
                Boolean(runningEntry) ||
                pendingManualCount > 0 ||
                !hasSelectionDock ||
                editingWord);

            return (
              <div
                className={`pointer-events-none absolute ${
                  showMobilePill
                    ? `${hasSelectionDock ? 'bottom-[152px]' : 'bottom-16'} left-3 right-3 flex sm:bottom-3 sm:left-4 sm:right-72`
                    : 'hidden sm:flex bottom-3 left-4 right-72'
                } items-center gap-2 whitespace-nowrap text-xs tabular-nums ${
                  editingWord ? 'flex-wrap overflow-visible' : 'overflow-hidden'
                } ${
                  background === 'dark' ? 'text-neutral-400' : 'text-neutral-600'
                }`}
              >
                {notebookTitle && (
                  <>
                    <span className="hidden md:inline font-medium truncate max-w-[160px]">
                      {notebookTitle}
                    </span>
                    <span className="hidden md:inline" aria-hidden="true">·</span>
                  </>
                )}
                <span className="hidden sm:inline">{activeStrokes.length} tratti</span>
                <span className="hidden lg:inline" aria-hidden="true">·</span>
                <span className="hidden lg:inline truncate">
                  {tool === 'pen'
                    ? mode === 'calligraphy'
                      ? `Calligrafia · ${STRENGTH_LABELS[strength]}`
                      : 'Libero'
                    : TOOL_LABELS[tool]}
                </span>
                {displayStatus && (
                  <>
                    <span className="hidden sm:inline" aria-hidden="true">·</span>
                    {editingWord && editableCluster ? (() => {
                      const applyManualClusterWord = (rawNext: string) => {
                        if (editWordCommittedRef.current) return;
                        editWordCommittedRef.current = true;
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
                          const prevNote = smartNotesRef.current.find(
                            (n) => n.clusterId === cid && n.sourceStrokeIds.length > 0,
                          );
                          const savedNote = upsertSmartNote(cid, nextText, rawGroup, refXHeight, isMath);
                          if (prevNote && (prevNote.text !== nextText || prevNote.isMath !== isMath)) {
                            historyRef.current.push({
                              type: 'edit_smart_note',
                              id: prevNote.id,
                              prevText: prevNote.text,
                              nextText,
                              prevIsMath: prevNote.isMath,
                              nextIsMath: isMath,
                              ...(prevNote.eraseMarks ? { prevEraseMarks: prevNote.eraseMarks } : {}),
                            });
                            setHistoryTick((t) => t + 1);
                          } else if (!prevNote && savedNote) {
                            historyRef.current.push({
                              type: 'add_smart_note',
                              note: savedNote,
                            });
                            setHistoryTick((t) => t + 1);
                          }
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
                              if (ev.key === 'Escape') {
                                ev.currentTarget.dataset.cancelled = '1';
                                setEditingWord(false);
                              }
                            }}
                            onBlur={(ev) => {
                              if (ev.currentTarget.dataset.cancelled === '1') {
                                ev.currentTarget.dataset.cancelled = '';
                                setEditingWord(false);
                                return;
                              }
                              applyManualClusterWord(editDraft);
                            }}
                            className={`px-2 py-1 sm:py-0.5 text-xs border rounded-lg backdrop-blur-md outline-none shadow-lg ${
                              background === 'dark'
                                ? 'bg-neutral-900/90 border-amber-500/70 text-amber-200'
                                : 'bg-white/92 border-amber-500 text-neutral-900'
                            }`}
                          />
                          {alts.map((alt) => (
                            <button
                              key={alt}
                              type="button"
                              onPointerDown={(ev) => {
                                ev.preventDefault();
                              }}
                              onClick={() => {
                                applyManualClusterWord(alt);
                              }}
                              title={`Usa "${alt}"`}
                              className={`px-2 py-1 sm:py-0.5 rounded-lg border backdrop-blur-md text-[11px] font-medium cursor-pointer transition-colors ${
                                background === 'dark'
                                  ? 'border-white/10 bg-neutral-900/90 text-neutral-200 hover:border-amber-400 hover:text-amber-200'
                                  : 'border-neutral-300 bg-white/92 text-neutral-700 hover:border-amber-500 hover:text-amber-700'
                              }`}
                            >
                              {alt}
                            </button>
                          ))}
                        </form>
                      );
                    })() : !hasExternalError && editableCluster && contextStatus ? (
                      <button
                        type="button"
                        title="Clicca per correggere la parola riconosciuta"
                        onClick={() => {
                          editWordCommittedRef.current = false;
                          setEditDraft(editableCluster.text);
                          setEditingWord(true);
                        }}
                        className={`pointer-events-auto truncate underline decoration-dotted underline-offset-2 font-medium cursor-pointer rounded-xl px-2.5 py-1 sm:p-0 border sm:border-0 backdrop-blur-md sm:backdrop-blur-none ${
                          background === 'dark'
                            ? 'bg-neutral-900/90 sm:bg-transparent border-white/10 text-amber-400 hover:text-amber-300'
                            : 'bg-white/90 sm:bg-transparent border-neutral-300/80 text-amber-700 hover:text-amber-800'
                        }`}
                      >
                        {contextStatus}
                      </button>
                    ) : (() => {
                      const isExternalError = hasExternalError;
                      return (
                        <span
                          role={isExternalError ? 'alert' : 'status'}
                          aria-live={isExternalError ? 'assertive' : 'polite'}
                          className={`inline-flex items-center gap-1 max-w-full truncate font-medium rounded-xl px-2.5 py-1 sm:p-0 border sm:border-0 backdrop-blur-md sm:backdrop-blur-none ${
                            isExternalError
                              ? background === 'dark'
                                ? 'bg-rose-950/90 sm:bg-transparent border-rose-500/40 text-rose-300'
                                : 'bg-rose-50/95 sm:bg-transparent border-rose-300 text-rose-700'
                              : background === 'dark'
                                ? 'bg-neutral-900/90 sm:bg-transparent border-white/10 text-amber-400'
                                : 'bg-white/90 sm:bg-transparent border-neutral-300/80 text-amber-700'
                          }`}
                        >
                          <span className="truncate">{displayStatus}</span>
                          {runningEntry && !isExternalError && (
                            <button
                              type="button"
                              onClick={() => handleRestartLocalEngine(runningEntry)}
                              title="Interrompi lettura e riavvia il motore mantenendo i file in cache"
                              className="pointer-events-auto ml-1 underline decoration-dotted underline-offset-2 hover:text-amber-200 cursor-pointer shrink-0"
                            >
                              Riavvia
                            </button>
                          )}
                          {(isExternalError || (!contextStatus && !runningLabel && !loadingLabel && externalNotice)) && onClearNotice && (
                            <button
                              type="button"
                              aria-label="Chiudi avviso"
                              onClick={onClearNotice}
                              className="pointer-events-auto p-0.5 rounded hover:bg-neutral-800/40 cursor-pointer shrink-0"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </span>
                      );
                    })()}
                  </>
                )}
                {pendingManualCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const items = Array.from(pendingManualOcrRef.current.values());
                      pendingManualOcrRef.current.clear();
                      setPendingManualCount(0);
                      const isMathEngine =
                        recognitionEngineRef.current !== 'auto' &&
                        Boolean(RECOGNITION_ENGINE_MAP[recognitionEngineRef.current].isMathOnly);
                      const rows = isMathEngine
                        ? items.map((item) => [item])
                        : groupClustersIntoOcrRows(
                            items.map((item) => ({
                              ...item,
                              bounds: boundingBox(item.input.flatMap((s) => s.points)),
                            })),
                          );
                      for (const row of rows) {
                        if (row.length === 1) {
                          const item = row[0];
                          requestClusterAiCorrection(
                            item.clusterId,
                            item.input,
                            item.targetStrength,
                            item.refXHeight,
                            item.isMergeUpdate,
                          );
                        } else {
                          const primary = row[0];
                          const absorbedIds = new Set(row.slice(1).map((r) => r.clusterId));
                          if (absorbedIds.size > 0) {
                            const nextNotes = smartNotesRef.current.filter(
                              (n) => !absorbedIds.has(n.clusterId),
                            );
                            if (nextNotes.length !== smartNotesRef.current.length) {
                              smartNotesRef.current = nextNotes;
                              setSmartNotes(nextNotes);
                            }
                          }
                          const seenStrokeIds = new Set<number>();
                          const mergedInput = row
                            .flatMap((r) => r.input)
                            .filter((s) => {
                              if (seenStrokeIds.has(s.id)) return false;
                              seenStrokeIds.add(s.id);
                              return true;
                            });
                          if (absorbedIds.size > 0) {
                            const mergedStrokes = strokesRef.current.map((s) =>
                              s.clusterId !== undefined && absorbedIds.has(s.clusterId)
                                ? { ...s, clusterId: primary.clusterId }
                                : s,
                            );
                            strokesRef.current = mergedStrokes;
                            setStrokes(mergedStrokes);
                            markDirty();
                          }
                          const xhs = row
                            .map((r) => r.refXHeight)
                            .filter((v): v is number => typeof v === 'number');
                          const refXHeight = xhs.length > 0 ? Math.max(...xhs) : undefined;
                          requestClusterAiCorrection(
                            primary.clusterId,
                            mergedInput,
                            primary.targetStrength,
                            refXHeight,
                            false,
                          );
                        }
                      }
                    }}
                    className={`pointer-events-auto inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer shrink-0 shadow-sm ${
                      background === 'dark'
                        ? 'bg-amber-500/20 border-amber-500/50 text-amber-200 hover:bg-amber-500/30'
                        : 'bg-amber-500/15 border-amber-600/40 text-amber-900 hover:bg-amber-500/25'
                    }`}
                    title="Avvia il riconoscimento OCR sui blocchi in attesa"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>Riconosci ({pendingManualCount})</span>
                  </button>
                )}
              </div>
            );
          })()}

          {/* Subtle floating page pager + zoom & fit controls at bottom-right */}
          <div className="absolute bottom-2.5 right-2.5 sm:bottom-3 sm:right-4 flex items-center gap-1.5">
            {onAddPage && (
              <div
                role="group"
                aria-label="Navigazione pagine"
                className={`flex items-center gap-0.5 rounded-xl border px-1 py-0.5 text-xs backdrop-blur-md ${
                  background === 'dark'
                    ? 'bg-neutral-900/85 border-white/10 text-neutral-300 shadow-lg'
                    : 'bg-white/90 border-neutral-300/80 text-neutral-700 shadow-sm'
                }`}
              >
                <button
                  type="button"
                  aria-label="Pagina precedente"
                  title="Pagina precedente"
                  disabled={pageIndex <= 0}
                  onClick={onPrevPage}
                  className={`p-1.5 sm:p-1 rounded-lg sm:rounded-md transition-colors cursor-pointer disabled:opacity-30 disabled:pointer-events-none ${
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
                  className={`px-1.5 sm:px-1 py-1 sm:py-0.5 rounded-lg sm:rounded-md font-mono tabular-nums text-[11px] font-medium transition-colors cursor-pointer ${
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
                  className={`p-1.5 sm:p-1 rounded-lg sm:rounded-md transition-colors cursor-pointer disabled:opacity-30 disabled:pointer-events-none ${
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
                  className={`p-1.5 sm:p-1 rounded-lg sm:rounded-md transition-colors cursor-pointer ${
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
              className={`flex items-center gap-0.5 rounded-xl border px-1 py-0.5 text-xs backdrop-blur-md ${
                background === 'dark'
                  ? 'bg-neutral-900/85 border-white/10 text-neutral-300 shadow-lg'
                  : 'bg-white/90 border-neutral-300/80 text-neutral-700 shadow-sm'
              }`}
            >
              <button
                type="button"
                aria-label="Riduci zoom"
                title="Riduci zoom"
                onClick={() => {
                  const prevZ = zoomRef.current;
                  const nextZ = Math.max(MIN_PINCH_ZOOM, Number((prevZ / 1.15).toFixed(2)));
                  const scale = nextZ / prevZ;
                  setZoom(nextZ);
                  setPan((p) => ({ x: p.x * scale, y: p.y * scale }));
                }}
                className={`p-1.5 sm:p-1 rounded-lg sm:rounded-md transition-colors cursor-pointer ${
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
                className={`min-w-[42px] px-1 py-1 sm:py-0.5 rounded-lg sm:rounded-md font-mono tabular-nums text-[11px] font-medium transition-colors cursor-pointer ${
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
                onClick={() => {
                  const prevZ = zoomRef.current;
                  const nextZ = Math.min(4, Number((prevZ * 1.15).toFixed(2)));
                  const scale = nextZ / prevZ;
                  setZoom(nextZ);
                  setPan((p) => ({ x: p.x * scale, y: p.y * scale }));
                }}
                className={`p-1.5 sm:p-1 rounded-lg sm:rounded-md transition-colors cursor-pointer ${
                  background === 'dark'
                    ? 'hover:text-white hover:bg-neutral-800'
                    : 'hover:text-neutral-950 hover:bg-neutral-200/70'
                }`}
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="Adatta contenuto al foglio"
                title="Adatta e centra tutto il contenuto"
                onClick={handleFitToContent}
                className={`p-1.5 sm:p-1 rounded-lg sm:rounded-md transition-colors cursor-pointer ${
                  background === 'dark'
                    ? 'hover:text-white hover:bg-neutral-800'
                    : 'hover:text-neutral-950 hover:bg-neutral-200/70'
                }`}
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
