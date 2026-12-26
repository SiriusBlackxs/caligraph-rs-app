import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Download, FileImage, FileText, Loader2, Upload } from 'lucide-react';
import { CanvasWorkspace } from './components/CanvasWorkspace';
import { NotebooksDrawer } from './components/NotebooksDrawer';
import { OfflineIndicator } from './components/OfflineIndicator';
import { buildAiClusterPayload } from './engine/aiBridge';
import { HistoryStack } from './engine/history';

const AiBridgeView = lazy(() =>
  import('./components/AiBridgeView').then((m) => ({ default: m.AiBridgeView })),
);
const ArchitectureView = lazy(() =>
  import('./components/ArchitectureView').then((m) => ({ default: m.ArchitectureView })),
);
const RustSourcesView = lazy(() =>
  import('./components/RustSourcesView').then((m) => ({ default: m.RustSourcesView })),
);
import { createDemoStrokes } from './engine/sampleData';
import { createDemoSmartNotes, dedupeSmartNoteIds } from './engine/smartNotes';
import type {
  AiClusterPayload,
  AiContextResult,
  BeautifyStrength,
  CanvasBackground,
  CanvasStroke,
  DrawMode,
  Notebook,
  NotebookPage,
  NoteFontStyle,
  SmartNote,
} from './engine/types';
import {
  createSelectiveSaveCache,
  invalidateSelectiveSaveCache,
  loadLibraryFromIdb,
  saveLibrarySelectiveToIdb,
  seedSelectiveSaveCache,
} from './engine/storageDb';
import { createSaveScheduler } from './engine/saveScheduler';
import { sanitizeExportFilename } from './engine/filename';

type ActiveTab = 'canvas' | 'ai' | 'rust' | 'arch';

const LEGACY_STORAGE_KEY = 'caligraph_rs_notebook_v1';
const STORAGE_KEY_V2 = 'caligraph_rs_notebooks_v2';
const DEFAULT_SETTLE_DELAY_MS = 1500;
const MAX_BACKUP_BYTES = 25 * 1024 * 1024;
const MAX_PDF_UPLOAD_BYTES = 30 * 1024 * 1024;
const MAX_XOPP_UPLOAD_BYTES = 15 * 1024 * 1024;
const MAX_PAGES_PER_NOTEBOOK = 200;
const MAX_STROKES_PER_PAGE = 20_000;
const MAX_POINTS_PER_STROKE = 15_000;
const MAX_BG_IMAGE_CHARS = 8 * 1024 * 1024;
const SAFE_COLOR_RE =
  /^(?:#[0-9a-fA-F]{3,4}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/;
const SAFE_BG_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const VALID_LINE_STYLES = new Set(['solid', 'dashed', 'dotted']);

interface SavedLibraryV2 {
  activeNotebookId: string;
  activePageId: string;
  contextAiEnabled: boolean;
  settleDelayMs: number;
  notebooks: Notebook[];
}

interface LegacySavedNotebook {
  background: CanvasBackground;
  mode: DrawMode;
  strength: BeautifyStrength;
  noteStyle?: NoteFontStyle;
  showOriginalInk?: boolean;
  smartNotes?: SmartNote[];
  contextAiEnabled: boolean;
  settleDelayMs: number;
  delayMigratedV2?: boolean;
  strokes: CanvasStroke[];
}

const VALID_BACKGROUNDS = new Set<CanvasBackground>(['dark', 'paper', 'dotted', 'lined', 'graph']);
const VALID_MODES = new Set<DrawMode>(['calligraphy', 'freehand']);
const VALID_STRENGTHS = new Set<BeautifyStrength>(['weak', 'strong']);
const VALID_NOTE_STYLES = new Set<NoteFontStyle>(['caveat', 'kalam', 'cormorant']);

function genId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isSafeColor(raw: unknown): raw is string {
  return typeof raw === 'string' && SAFE_COLOR_RE.test(raw.trim());
}

function isValidStrokeArray(raw: unknown): raw is CanvasStroke[] {
  if (!Array.isArray(raw) || raw.length > MAX_STROKES_PER_PAGE) return false;
  return raw.every((s) => {
    if (!s || typeof s !== 'object') return false;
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
      item.baseWidth > 120 ||
      !Array.isArray(item.rawPoints) ||
      !Array.isArray(item.displayPoints) ||
      item.rawPoints.length > MAX_POINTS_PER_STROKE ||
      item.displayPoints.length > MAX_POINTS_PER_STROKE
    ) {
      return false;
    }
    if (
      item.opacity !== undefined &&
      (typeof item.opacity !== 'number' ||
        !Number.isFinite(item.opacity) ||
        item.opacity < 0 ||
        item.opacity > 1)
    ) {
      return false;
    }
    if (item.lineStyle !== undefined && !VALID_LINE_STYLES.has(item.lineStyle)) {
      return false;
    }
    if (item.deleted !== undefined && typeof item.deleted !== 'boolean') {
      return false;
    }
    if (item.isBeautified !== undefined && typeof item.isBeautified !== 'boolean') {
      return false;
    }
    if (
      item.clusterId !== undefined &&
      (typeof item.clusterId !== 'number' || !Number.isFinite(item.clusterId))
    ) {
      return false;
    }
    const ptsOk = (pts: unknown[]) =>
      pts.every((p) => {
        if (!p || typeof p !== 'object') return false;
        const pt = p as Partial<CanvasStroke['displayPoints'][number]>;
        return (
          typeof pt.x === 'number' &&
          Number.isFinite(pt.x) &&
          typeof pt.y === 'number' &&
          Number.isFinite(pt.y) &&
          typeof pt.pressure === 'number' &&
          Number.isFinite(pt.pressure)
        );
      });
    return ptsOk(item.rawPoints) && ptsOk(item.displayPoints);
  });
}

function sanitizeSmartNotes(raw: unknown): SmartNote[] {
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
      .slice(0, 200);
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
    // Copy only explicitly allowlisted fields to avoid carrying arbitrary JSON properties
    const cleanNote: SmartNote = {
      id: n.id,
      clusterId: n.clusterId,
      text: n.text.slice(0, 8000),
      x: n.x,
      y: n.y,
      fontSize: Math.max(8, Math.min(1024, n.fontSize)),
      maxWidth: Math.max(20, Math.min(20_000, n.maxWidth)),
      angleRad: n.angleRad,
      color: n.color,
      sourceStrokeIds: cleanSourceIds,
      ...(typeof n.isMath === 'boolean' ? { isMath: n.isMath } : {}),
      ...(cleanMarks && cleanMarks.length > 0 ? { eraseMarks: cleanMarks } : {}),
    };
    result.push(cleanNote);
    if (result.length >= 2000) break;
  }
  return dedupeSmartNoteIds(result);
}

function createDefaultLibrary(): SavedLibraryV2 {
  const nbId = 'nb-default';
  const pgId = 'pg-1';
  const demoStrokes = createDemoStrokes('dark', 'strong');
  const demoNotes = createDemoSmartNotes('dark');
  return {
    activeNotebookId: nbId,
    activePageId: pgId,
    contextAiEnabled: true,
    settleDelayMs: DEFAULT_SETTLE_DELAY_MS,
    notebooks: [
      {
        id: nbId,
        title: 'Appunti principali',
        updatedAt: Date.now(),
        background: 'dark',
        mode: 'calligraphy',
        strength: 'strong',
        noteStyle: 'caveat',
        showOriginalInk: false,
        pages: [
          {
            id: pgId,
            title: 'Pagina 1',
            strokes: demoStrokes,
            smartNotes: demoNotes,
          },
        ],
      },
    ],
  };
}

function parseSavedLibraryPayload(raw: unknown): SavedLibraryV2 | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = raw as Partial<SavedLibraryV2>;
  if (!Array.isArray(parsed.notebooks) || parsed.notebooks.length === 0) return null;
  const cleanNotebooks: Notebook[] = [];
  for (const nb of parsed.notebooks) {
    if (!nb || typeof nb !== 'object' || typeof nb.id !== 'string' || !Array.isArray(nb.pages)) {
      continue;
    }
    const cleanPages: NotebookPage[] = nb.pages
      .slice(0, MAX_PAGES_PER_NOTEBOOK)
      .filter((pg) => pg && typeof pg === 'object' && typeof pg.id === 'string' && isValidStrokeArray(pg.strokes))
      .map((pg, idx) => ({
        id: pg.id,
        title: typeof pg.title === 'string' && pg.title.trim() ? pg.title.slice(0, 120) : `Pagina ${idx + 1}`,
        strokes: pg.strokes,
        smartNotes: sanitizeSmartNotes(pg.smartNotes),
        ...(typeof pg.backgroundImage === 'string' &&
        pg.backgroundImage.length <= MAX_BG_IMAGE_CHARS &&
        SAFE_BG_DATA_URL_RE.test(pg.backgroundImage)
          ? { backgroundImage: pg.backgroundImage }
          : {}),
      }));
    if (cleanPages.length === 0) continue;
    cleanNotebooks.push({
      id: nb.id,
      title: typeof nb.title === 'string' && nb.title.trim() ? nb.title : 'Quaderno',
      updatedAt: typeof nb.updatedAt === 'number' ? nb.updatedAt : Date.now(),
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

function loadSavedLibrary(): SavedLibraryV2 {
  try {
    const rawV2 = window.localStorage.getItem(STORAGE_KEY_V2);
    if (rawV2) {
      const restored = parseSavedLibraryPayload(JSON.parse(rawV2));
      if (restored) return restored;
    }

    // Migrate legacy single-page notebook cleanly
    const rawLegacy = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (rawLegacy) {
      const legacy = JSON.parse(rawLegacy) as Partial<LegacySavedNotebook>;
      if (legacy && typeof legacy === 'object' && isValidStrokeArray(legacy.strokes)) {
        const rawDelay =
          typeof legacy.settleDelayMs === 'number' && Number.isFinite(legacy.settleDelayMs)
            ? legacy.settleDelayMs
            : DEFAULT_SETTLE_DELAY_MS;
        const migratedDelay =
          !legacy.delayMigratedV2 && rawDelay <= 700 ? DEFAULT_SETTLE_DELAY_MS : rawDelay;
        return {
          activeNotebookId: 'nb-default',
          activePageId: 'pg-1',
          contextAiEnabled:
            typeof legacy.contextAiEnabled === 'boolean' ? legacy.contextAiEnabled : true,
          settleDelayMs: Math.min(Math.max(migratedDelay, 500), 3500),
          notebooks: [
            {
              id: 'nb-default',
              title: 'Appunti principali',
              updatedAt: Date.now(),
              background:
                legacy.background && VALID_BACKGROUNDS.has(legacy.background)
                  ? legacy.background
                  : 'dark',
              mode: legacy.mode && VALID_MODES.has(legacy.mode) ? legacy.mode : 'calligraphy',
              strength:
                legacy.strength && VALID_STRENGTHS.has(legacy.strength) ? legacy.strength : 'strong',
              noteStyle:
                legacy.noteStyle && VALID_NOTE_STYLES.has(legacy.noteStyle)
                  ? legacy.noteStyle
                  : 'caveat',
              showOriginalInk: Boolean(legacy.showOriginalInk),
              pages: [
                {
                  id: 'pg-1',
                  title: 'Pagina 1',
                  strokes: legacy.strokes,
                  smartNotes: sanitizeSmartNotes(legacy.smartNotes),
                },
              ],
            },
          ],
        };
      }
    }
  } catch {
    // Fallback to clean demo notebook
  }
  return createDefaultLibrary();
}

export default function App() {
  const initialRef = useRef<{ lib: SavedLibraryV2; payloads: AiClusterPayload[] } | null>(null);
  if (initialRef.current === null) {
    const lib = typeof window !== 'undefined' ? loadSavedLibrary() : createDefaultLibrary();
    const activeNb =
      lib.notebooks.find((n) => n.id === lib.activeNotebookId) ?? lib.notebooks[0];
    const activePg =
      activeNb.pages.find((p) => p.id === lib.activePageId) ?? activeNb.pages[0];
    const demo = activePg.strokes.filter((s) => !s.deleted && s.mode === 'calligraphy');
    const payloads =
      demo.length > 0
        ? [
            buildAiClusterPayload(
              1,
              demo.map((s) => ({ id: s.id, points: s.displayPoints })),
              activeNb.strength,
            ),
          ]
        : [];
    initialRef.current = { lib, payloads };
  }

  const [activeTab, setActiveTab] = useState<ActiveTab>('canvas');
  const [notebooks, setNotebooks] = useState<Notebook[]>(() => initialRef.current!.lib.notebooks);
  const [activeNotebookId, setActiveNotebookId] = useState<string>(
    () => initialRef.current!.lib.activeNotebookId,
  );
  const [activePageId, setActivePageId] = useState<string>(
    () => initialRef.current!.lib.activePageId,
  );
  const [contextAiEnabled, setContextAiEnabled] = useState<boolean>(
    () => initialRef.current!.lib.contextAiEnabled,
  );
  const [settleDelayMs, setSettleDelayMs] = useState<number>(
    () => initialRef.current!.lib.settleDelayMs,
  );
  const [aiPayloads, setAiPayloads] = useState<AiClusterPayload[]>(
    () => initialRef.current!.payloads,
  );
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [docGeneration, setDocGeneration] = useState<number>(0);
  const [notebooksOpen, setNotebooksOpen] = useState<boolean>(false);
  const [exportOpen, setExportOpen] = useState<boolean>(false);
  const [exportBusy, setExportBusy] = useState<boolean>(false);

  const historyRef = useRef<HistoryStack>(new HistoryStack());
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const quotaWarnedRef = useRef<boolean>(false);
  const idbReadyRef = useRef<boolean>(false);
  const userEditedBeforeIdbRef = useRef<boolean>(false);

  const activeNotebook = useMemo(
    () => notebooks.find((n) => n.id === activeNotebookId) ?? notebooks[0],
    [activeNotebookId, notebooks],
  );
  const activePageIndex = useMemo(() => {
    const idx = activeNotebook.pages.findIndex((p) => p.id === activePageId);
    return idx >= 0 ? idx : 0;
  }, [activeNotebook.pages, activePageId]);
  const activePage = activeNotebook.pages[activePageIndex];

  const updateActiveNotebook = useCallback(
    (updater: (nb: Notebook) => Notebook) => {
      setNotebooks((prev) =>
        prev.map((nb) =>
          nb.id === activeNotebook.id ? { ...updater(nb), updatedAt: Date.now() } : nb,
        ),
      );
    },
    [activeNotebook.id],
  );

  const updateActivePage = useCallback(
    (updater: (pg: NotebookPage) => NotebookPage) => {
      setNotebooks((prev) =>
        prev.map((nb) =>
          nb.id === activeNotebook.id
            ? {
                ...nb,
                updatedAt: Date.now(),
                pages: nb.pages.map((pg) => (pg.id === activePage.id ? updater(pg) : pg)),
              }
            : nb,
        ),
      );
    },
    [activeNotebook.id, activePage.id],
  );

  const setStrokes = useCallback<React.Dispatch<React.SetStateAction<CanvasStroke[]>>>(
    (action) => {
      updateActivePage((pg) => ({
        ...pg,
        strokes: typeof action === 'function' ? action(pg.strokes) : action,
      }));
    },
    [updateActivePage],
  );

  const setSmartNotes = useCallback<React.Dispatch<React.SetStateAction<SmartNote[]>>>(
    (action) => {
      updateActivePage((pg) => ({
        ...pg,
        smartNotes: typeof action === 'function' ? action(pg.smartNotes) : action,
      }));
    },
    [updateActivePage],
  );

  const setBackground = useCallback(
    (bg: CanvasBackground) => updateActiveNotebook((nb) => ({ ...nb, background: bg })),
    [updateActiveNotebook],
  );
  const setMode = useCallback(
    (mode: DrawMode) => updateActiveNotebook((nb) => ({ ...nb, mode })),
    [updateActiveNotebook],
  );
  const setStrength = useCallback(
    (strength: BeautifyStrength) => updateActiveNotebook((nb) => ({ ...nb, strength })),
    [updateActiveNotebook],
  );
  const setNoteStyle = useCallback(
    (noteStyle: NoteFontStyle) => updateActiveNotebook((nb) => ({ ...nb, noteStyle })),
    [updateActiveNotebook],
  );
  const setShowOriginalInk = useCallback(
    (showOriginalInk: boolean) => updateActiveNotebook((nb) => ({ ...nb, showOriginalInk })),
    [updateActiveNotebook],
  );
  const setBackgroundImage = useCallback(
    (backgroundImage: string | undefined) =>
      updateActivePage((pg) => ({ ...pg, backgroundImage })),
    [updateActivePage],
  );

  const saveCacheRef = useRef(createSelectiveSaveCache());

  // Hydrate once from IndexedDB (auto-migrating from localStorage if empty)
  useEffect(() => {
    let cancelled = false;
    loadLibraryFromIdb().then((rawIdb) => {
      if (cancelled) return;
      const restored = rawIdb ? parseSavedLibraryPayload(rawIdb) : null;
      if (restored && !userEditedBeforeIdbRef.current) {
        historyRef.current.clear();
        seedSelectiveSaveCache(saveCacheRef.current, restored.notebooks);
        setNotebooks(restored.notebooks);
        setActiveNotebookId(restored.activeNotebookId);
        setActivePageId(restored.activePageId);
        setContextAiEnabled(restored.contextAiEnabled);
        setSettleDelayMs(restored.settleDelayMs);
        setDocGeneration((g) => g + 1);
      }
      idbReadyRef.current = true;
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const saveSchedulerRef = useRef<ReturnType<typeof createSaveScheduler<SavedLibraryV2>> | null>(
    null,
  );
  if (!saveSchedulerRef.current) {
    saveSchedulerRef.current = createSaveScheduler<SavedLibraryV2>((persisted) => {
      if (!idbReadyRef.current) return;
      saveLibrarySelectiveToIdb(persisted, saveCacheRef.current).then((ok) => {
        if (ok) {
          quotaWarnedRef.current = false;
          return;
        }
        try {
          const compact: SavedLibraryV2 = {
            ...persisted,
            notebooks: persisted.notebooks.map((nb) => ({
              ...nb,
              pages: nb.pages.map((pg) => ({
                ...pg,
                strokes: pg.strokes.some((s) => s.deleted)
                  ? pg.strokes.filter((s) => !s.deleted)
                  : pg.strokes,
              })),
            })),
          };
          window.localStorage.setItem(STORAGE_KEY_V2, JSON.stringify(compact));
          quotaWarnedRef.current = false;
        } catch {
          if (!quotaWarnedRef.current) {
            quotaWarnedRef.current = true;
            setImportNotice('Spazio locale pieno: usa Backup JSON per salvare i quaderni');
          }
        }
      });
    }, 350);
  }

  // Persist multi-notebook library selectively per page to IndexedDB (with safe localStorage fallback)
  useEffect(() => {
    if (idbReadyRef.current) {
      userEditedBeforeIdbRef.current = true;
    }
    const persisted: SavedLibraryV2 = {
      activeNotebookId: activeNotebook.id,
      activePageId: activePage.id,
      contextAiEnabled,
      settleDelayMs,
      notebooks,
    };
    saveSchedulerRef.current?.schedule(persisted);
  }, [activeNotebook.id, activePage.id, contextAiEnabled, notebooks, settleDelayMs]);

  // Flush any pending debounced save immediately when hiding, reloading, or closing the tab
  useEffect(() => {
    const flushNow = () => {
      if (!idbReadyRef.current) return;
      saveSchedulerRef.current?.flush();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushNow();
      }
    };
    window.addEventListener('pagehide', flushNow);
    window.addEventListener('beforeunload', flushNow);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      window.removeEventListener('beforeunload', flushNow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      saveSchedulerRef.current?.dispose();
    };
  }, []);

  useEffect(() => {
    if (!exportOpen) return;
    const onDown = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [exportOpen]);

  useEffect(() => {
    if (!importNotice) return;
    const isPersistent = /Spazio locale pieno|Impossibile|Errore|non valido|…/i.test(importNotice);
    if (isPersistent) return;
    const timer = window.setTimeout(() => {
      setImportNotice(null);
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [importNotice]);

  const handleClusterPayload = useCallback((payload: AiClusterPayload) => {
    setAiPayloads((prev) => [payload, ...prev].slice(0, 30));
  }, []);

  const handleUpdateClusterPayload = useCallback(
    (clusterId: number, aiResult?: AiContextResult, aiError?: string) => {
      setAiPayloads((prev) =>
        prev.map((p) =>
          p.cluster_id === clusterId
            ? {
                ...p,
                ...(aiResult ? { ai_result: aiResult, ai_error: undefined } : {}),
                ...(aiError ? { ai_error: aiError } : {}),
              }
            : p,
        ),
      );
    },
    [],
  );

  const handleLoadSample = useCallback(() => {
    const demo = createDemoStrokes(activeNotebook.background, activeNotebook.strength);
    const demoNotes = createDemoSmartNotes(activeNotebook.background);
    updateActiveNotebook((nb) => ({
      ...nb,
      showOriginalInk: false,
      pages: nb.pages.map((pg) =>
        pg.id === activePage.id ? { ...pg, strokes: demo, smartNotes: demoNotes } : pg,
      ),
    }));
    setImportNotice(null);
    setDocGeneration((g) => g + 1);
    setAiPayloads([
      buildAiClusterPayload(
        1,
        demo
          .filter((s) => s.mode === 'calligraphy')
          .map((s) => ({ id: s.id, points: s.displayPoints })),
        activeNotebook.strength,
      ),
    ]);
  }, [activeNotebook.background, activeNotebook.strength, activePage.id, updateActiveNotebook]);

  const handleSelectNotebook = useCallback(
    (notebookId: string) => {
      const target = notebooks.find((n) => n.id === notebookId);
      if (!target) return;
      if (target.id === activeNotebookId) {
        setNotebooksOpen(false);
        return;
      }
      historyRef.current.clear();
      setActiveNotebookId(target.id);
      setActivePageId(target.pages[0].id);
      setDocGeneration((g) => g + 1);
      setNotebooksOpen(false);
    },
    [activeNotebookId, notebooks],
  );

  const handleCreateNotebook = useCallback(() => {
    const nbId = genId('nb');
    const pgId = genId('pg');
    const nextNb: Notebook = {
      id: nbId,
      title: `Quaderno ${notebooks.length + 1}`,
      updatedAt: Date.now(),
      background: activeNotebook.background,
      mode: 'calligraphy',
      strength: 'strong',
      noteStyle: activeNotebook.noteStyle,
      showOriginalInk: false,
      pages: [{ id: pgId, title: 'Pagina 1', strokes: [], smartNotes: [] }],
    };
    historyRef.current.clear();
    setNotebooks((prev) => [...prev, nextNb]);
    setActiveNotebookId(nbId);
    setActivePageId(pgId);
    setImportNotice(null);
    setDocGeneration((g) => g + 1);
  }, [activeNotebook.background, activeNotebook.noteStyle, notebooks.length]);

  const handleRenameNotebook = useCallback((notebookId: string, nextTitle: string) => {
    setNotebooks((prev) =>
      prev.map((nb) =>
        nb.id === notebookId ? { ...nb, title: nextTitle, updatedAt: Date.now() } : nb,
      ),
    );
  }, []);

  const handleDeleteNotebook = useCallback(
    (notebookId: string) => {
      if (notebooks.length <= 1) return;
      const remaining = notebooks.filter((n) => n.id !== notebookId);
      setNotebooks(remaining);
      if (notebookId === activeNotebook.id) {
        historyRef.current.clear();
        setActiveNotebookId(remaining[0].id);
        setActivePageId(remaining[0].pages[0].id);
        setDocGeneration((g) => g + 1);
      }
    },
    [activeNotebook.id, notebooks],
  );

  const handleSelectPage = useCallback(
    (pageId: string) => {
      if (pageId === activePageId) return;
      historyRef.current.clear();
      setActivePageId(pageId);
      setDocGeneration((g) => g + 1);
    },
    [activePageId],
  );

  const handleAddPage = useCallback(() => {
    const pgId = genId('pg');
    historyRef.current.clear();
    setNotebooks((prev) =>
      prev.map((nb) =>
        nb.id === activeNotebook.id
          ? {
              ...nb,
              updatedAt: Date.now(),
              pages: [
                ...nb.pages,
                { id: pgId, title: `Pagina ${nb.pages.length + 1}`, strokes: [], smartNotes: [] },
              ],
            }
          : nb,
      ),
    );
    setActivePageId(pgId);
    setImportNotice(null);
    setDocGeneration((g) => g + 1);
  }, [activeNotebook.id]);

  const handleDeletePage = useCallback(
    (pageId: string) => {
      if (activeNotebook.pages.length <= 1) return;
      const nextPages = activeNotebook.pages.filter((p) => p.id !== pageId);
      setNotebooks((prev) =>
        prev.map((nb) =>
          nb.id === activeNotebook.id
            ? { ...nb, updatedAt: Date.now(), pages: nextPages }
            : nb,
        ),
      );
      if (pageId === activePage.id) {
        historyRef.current.clear();
        setActivePageId(nextPages[Math.min(activePageIndex, nextPages.length - 1)].id);
        setDocGeneration((g) => g + 1);
      }
    },
    [activeNotebook.id, activeNotebook.pages, activePage.id, activePageIndex],
  );

  const handleImportPdfFile = useCallback(async (file: File) => {
    if (file.size > MAX_PDF_UPLOAD_BYTES) {
      setImportNotice('File PDF troppo grande (limite 30 MB)');
      return;
    }
    try {
      setImportNotice('Preparazione pagine PDF…');
      const { renderPdfFileToImages } = await import('./engine/pdfImport');
      const rendered = await renderPdfFileToImages(file, {
        maxPages: 25,
        onProgress: (cur, total) => setImportNotice(`Conversione PDF ${cur}/${total}…`),
      });
      if (rendered.length === 0) {
        setImportNotice('Nessuna pagina leggibile nel file PDF');
        return;
      }
      historyRef.current.clear();
      const nbId = genId('nb');
      const pages: NotebookPage[] = rendered.map((pg) => ({
        id: genId('pg'),
        title: `Pagina ${pg.pageNumber}`,
        strokes: [],
        smartNotes: [],
        backgroundImage: pg.dataUrl,
      }));
      const title = file.name.replace(/\.pdf$/i, '') || 'PDF annotato';
      setNotebooks((prev) => [
        ...prev,
        {
          id: nbId,
          title,
          updatedAt: Date.now(),
          background: 'paper',
          mode: 'freehand',
          strength: 'weak',
          noteStyle: 'caveat',
          showOriginalInk: false,
          pages,
        },
      ]);
      setActiveNotebookId(nbId);
      setActivePageId(pages[0].id);
      setDocGeneration((g) => g + 1);
      setNotebooksOpen(false);
      setActiveTab('canvas');
      setImportNotice(
        `PDF importato (${pages.length} ${pages.length === 1 ? 'pagina' : 'pagine'})`,
      );
    } catch {
      setImportNotice('Impossibile leggere il file PDF');
    }
  }, []);

  const handleJumpToPage = useCallback((notebookId: string, pageId: string) => {
    historyRef.current.clear();
    setActiveNotebookId(notebookId);
    setActivePageId(pageId);
    setDocGeneration((g) => g + 1);
    setNotebooksOpen(false);
    setActiveTab('canvas');
  }, []);

  const handleImportXoppFile = useCallback(async (file: File) => {
    if (file.size > MAX_XOPP_UPLOAD_BYTES) {
      setImportNotice('File .xopp troppo grande (limite 15 MB)');
      return;
    }
    try {
      const [{ importXoppGzip }, buf] = await Promise.all([
        import('./engine/xopp'),
        file.arrayBuffer().then((ab) => new Uint8Array(ab)),
      ]);
      const doc = importXoppGzip(buf, 100);
      const totalItems = doc.pages.reduce(
        (acc, p) => acc + p.strokes.length + p.smartNotes.length,
        0,
      );
      if (totalItems === 0) {
        setImportNotice('Nessun tratto trovato nel file .xopp');
        return;
      }
      historyRef.current.clear();
      const nbId = genId('nb');
      const importedPages: NotebookPage[] = doc.pages.map((pg, idx) => ({
        id: genId('pg'),
        title: `Pagina ${idx + 1}`,
        strokes: pg.strokes,
        smartNotes: pg.smartNotes,
      }));
      const importedTitle = file.name.replace(/\.(xopp|xoj|xml)$/i, '') || 'Importato';
      setNotebooks((prev) => [
        ...prev,
        {
          id: nbId,
          title: importedTitle,
          updatedAt: Date.now(),
          background: doc.background,
          mode: 'freehand',
          strength: 'weak',
          noteStyle: 'caveat',
          showOriginalInk: false,
          pages: importedPages,
        },
      ]);
      setActiveNotebookId(nbId);
      setActivePageId(importedPages[0].id);
      setAiPayloads([]);
      setDocGeneration((g) => g + 1);
      setActiveTab('canvas');
      setImportNotice(
        `Importati ${doc.strokes.length} tratti (${doc.pageCount} pag.) da ${file.name}`,
      );
    } catch {
      setImportNotice('Impossibile leggere il file .xopp selezionato');
    }
  }, []);

  const handleExportXopp = useCallback(async () => {
    setExportOpen(false);
    try {
      const { encodeNotebookXoppGzip } = await import('./engine/xopp');
      const gz = encodeNotebookXoppGzip(
        activeNotebook.pages,
        activeNotebook.background,
        activeNotebook.title,
      );
      const blob = new Blob([new Uint8Array(gz)], { type: 'application/gzip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${sanitizeExportFilename(activeNotebook.title)}.xopp`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setImportNotice('Errore durante esportazione .xopp');
    }
  }, [activeNotebook.background, activeNotebook.pages, activeNotebook.title]);

  const handleExportBackup = useCallback(() => {
    const snapshot: SavedLibraryV2 = {
      activeNotebookId: activeNotebook.id,
      activePageId: activePage.id,
      contextAiEnabled,
      settleDelayMs,
      notebooks: notebooks.map((nb) => ({
        ...nb,
        pages: nb.pages.map((pg) => ({
          ...pg,
          strokes: pg.strokes.filter((s) => !s.deleted),
        })),
      })),
    };
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `caligraph-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setImportNotice(`Backup esportato (${notebooks.length} quaderni)`);
  }, [activeNotebook.id, activePage.id, contextAiEnabled, notebooks, settleDelayMs]);

  const handleImportBackup = useCallback(async (file: File) => {
    if (file.size > MAX_BACKUP_BYTES) {
      setImportNotice('File di backup troppo grande (limite 25 MB)');
      return;
    }
    try {
      const text = await file.text();
      const restored = parseSavedLibraryPayload(JSON.parse(text));
      if (!restored) {
        setImportNotice('File di backup non valido');
        return;
      }
      historyRef.current.clear();
      invalidateSelectiveSaveCache(saveCacheRef.current);
      setNotebooks(restored.notebooks);
      setActiveNotebookId(restored.activeNotebookId);
      setActivePageId(restored.activePageId);
      setContextAiEnabled(restored.contextAiEnabled);
      setSettleDelayMs(restored.settleDelayMs);
      setAiPayloads([]);
      setDocGeneration((g) => g + 1);
      setNotebooksOpen(false);
      setActiveTab('canvas');
      setImportNotice(`Backup ripristinato (${restored.notebooks.length} quaderni)`);
    } catch {
      setImportNotice('Impossibile leggere il file di backup JSON');
    }
  }, []);

  const handleExportPng = useCallback(async () => {
    setExportOpen(false);
    setExportBusy(true);
    try {
      const { exportPageAsPng } = await import('./engine/exportMedia');
      await exportPageAsPng(
        {
          strokes: activePage.strokes,
          smartNotes: activePage.smartNotes,
          background: activeNotebook.background,
          backgroundImage: activePage.backgroundImage,
          noteStyle: activeNotebook.noteStyle,
          strength: activeNotebook.strength,
          showOriginalInk: activeNotebook.showOriginalInk,
        },
        `${activeNotebook.title}-pag-${activePageIndex + 1}`,
      );
      setImportNotice('Immagine PNG esportata');
    } catch {
      setImportNotice('Errore durante esportazione PNG');
    } finally {
      setExportBusy(false);
    }
  }, [activeNotebook, activePage, activePageIndex]);

  const handleExportPdf = useCallback(async () => {
    setExportOpen(false);
    setExportBusy(true);
    try {
      const { exportPagesAsPdf } = await import('./engine/exportMedia');
      await exportPagesAsPdf(
        activeNotebook.pages,
        {
          background: activeNotebook.background,
          noteStyle: activeNotebook.noteStyle,
          strength: activeNotebook.strength,
          showOriginalInk: activeNotebook.showOriginalInk,
        },
        activeNotebook.title,
      );
      setImportNotice(
        activeNotebook.pages.length > 1
          ? `PDF esportato (${activeNotebook.pages.length} pagine)`
          : 'PDF esportato',
      );
    } catch {
      setImportNotice('Errore durante esportazione PDF');
    } finally {
      setExportBusy(false);
    }
  }, [activeNotebook]);

  return (
    <div className="min-h-screen flex flex-col bg-neutral-950 text-neutral-100">
      {/* Three-Zone Top Bar Contract */}
      <header className="relative z-30 flex items-center justify-between gap-2.5 md:gap-6 px-3 sm:px-5 py-2 min-h-[50px] sm:min-h-[48px] border-b border-white/10 bg-neutral-950/95 backdrop-blur-md">
        {/* Zone 1: Single text element wordmark */}
        <button
          type="button"
          onClick={() => setActiveTab('canvas')}
          className="text-base md:text-lg font-display font-bold tracking-tight text-neutral-100 whitespace-nowrap shrink-0 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70 rounded"
        >
          caligraph-rs
        </button>

        {/* Zone 2: Concise single-line navigation links */}
        <nav
          aria-label="Navigazione principale"
          className="flex items-center gap-3 md:gap-6 text-xs md:text-sm font-medium min-w-0 overflow-x-auto"
        >
          {(
            [
              { id: 'canvas', label: 'Foglio', short: 'Foglio' },
              { id: 'ai', label: 'Bridge AI', short: 'AI' },
              { id: 'rust', label: 'Sorgenti Rust', short: 'Rust' },
              { id: 'arch', label: 'Architettura', short: 'Info' },
            ] as const
          ).map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                aria-current={active ? 'page' : undefined}
                title={item.label}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-amber-500 text-white'
                    : 'border-transparent text-neutral-400 hover:text-neutral-100'
                }`}
              >
                <span className="hidden lg:inline">{item.label}</span>
                <span className="lg:hidden">{item.short}</span>
              </button>
            );
          })}
        </nav>

        {/* Zone 3: File Actions (Open .xopp & Export Menu: PDF / PNG / .xopp) */}
        <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
          <input
            ref={importInputRef}
            type="file"
            accept=".xopp,.xoj,.xml"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                void handleImportXoppFile(file);
              }
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            aria-label="Apri .xopp"
            title="Apri file .xopp come nuovo quaderno"
            className="flex items-center gap-1.5 px-2 md:px-3 py-1.5 md:py-2 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-lg hover:bg-neutral-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Apri</span>
            <span className="hidden lg:inline">.xopp</span>
          </button>

          <div ref={exportMenuRef} className="relative shrink-0">
            <button
              type="button"
              disabled={exportBusy}
              onClick={() => setExportOpen((o) => !o)}
              aria-expanded={exportOpen}
              aria-label={exportBusy ? 'Esportazione in corso' : 'Esporta'}
              title="Esporta in PDF, PNG o Xournal++ (.xopp)"
              className="flex items-center gap-1 px-2.5 md:px-3.5 py-1.5 md:py-2 text-xs font-semibold text-neutral-950 bg-amber-500 rounded-lg hover:bg-amber-400 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {exportBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span className="hidden sm:inline">{exportBusy ? 'Esporto...' : 'Esporta'}</span>
              <ChevronDown className="w-3.5 h-3.5" />
            </button>

            {exportOpen && (
              <div
                role="menu"
                aria-label="Formati di esportazione"
                className="absolute right-0 top-full mt-2 w-56 p-1.5 rounded-2xl bg-neutral-900/90 backdrop-blur-md border border-white/10 shadow-2xl flex flex-col gap-0.5 text-xs z-50"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void handleExportPdf()}
                  className="flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left text-neutral-100 hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <FileText className="w-4 h-4 text-amber-400 shrink-0" />
                  <div>
                    <div className="font-medium">Documento PDF</div>
                    <div className="text-[11px] text-neutral-400">
                      {activeNotebook.pages.length > 1
                        ? `Tutte le ${activeNotebook.pages.length} pagine`
                        : 'Pronto da stampare'}
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void handleExportPng()}
                  className="flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left text-neutral-100 hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <FileImage className="w-4 h-4 text-sky-400 shrink-0" />
                  <div>
                    <div className="font-medium">Immagine PNG (HD)</div>
                    <div className="text-[11px] text-neutral-400">Pagina corrente 2×</div>
                  </div>
                </button>
                <div className="h-px bg-white/10 my-1" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void handleExportXopp()}
                  className="flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left text-neutral-200 hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4 text-neutral-400 shrink-0" />
                  <div>
                    <div className="font-medium">Xournal++ (.xopp)</div>
                    <div className="text-[11px] text-neutral-400">Tratti modificabili</div>
                  </div>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Content Viewport */}
      <main className="flex-1 min-h-0 flex flex-col">
        <CanvasWorkspace
          hidden={activeTab !== 'canvas'}
          strokes={activePage.strokes}
          setStrokes={setStrokes}
          smartNotes={activePage.smartNotes}
          setSmartNotes={setSmartNotes}
          noteStyle={activeNotebook.noteStyle}
          setNoteStyle={setNoteStyle}
          showOriginalInk={activeNotebook.showOriginalInk}
          setShowOriginalInk={setShowOriginalInk}
          background={activeNotebook.background}
          setBackground={setBackground}
          backgroundImage={activePage.backgroundImage}
          setBackgroundImage={setBackgroundImage}
          mode={activeNotebook.mode}
          setMode={setMode}
          strength={activeNotebook.strength}
          setStrength={setStrength}
          contextAiEnabled={contextAiEnabled}
          setContextAiEnabled={setContextAiEnabled}
          settleDelayMs={settleDelayMs}
          setSettleDelayMs={setSettleDelayMs}
          historyRef={historyRef}
          onClusterPayload={handleClusterPayload}
          onUpdateClusterPayload={handleUpdateClusterPayload}
          onLoadSample={handleLoadSample}
          docGeneration={docGeneration}
          externalNotice={importNotice}
          onClearNotice={() => setImportNotice(null)}
          notebookTitle={activeNotebook.title}
          pageIndex={activePageIndex}
          pageCount={activeNotebook.pages.length}
          onPrevPage={() => {
            if (activePageIndex > 0) {
              handleSelectPage(activeNotebook.pages[activePageIndex - 1].id);
            }
          }}
          onNextPage={() => {
            if (activePageIndex < activeNotebook.pages.length - 1) {
              handleSelectPage(activeNotebook.pages[activePageIndex + 1].id);
            }
          }}
          onAddPage={handleAddPage}
          onOpenNotebooks={() => setNotebooksOpen(true)}
        />
        {activeTab !== 'canvas' && (
          <Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center text-neutral-400 text-xs gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
                <span>Caricamento vista…</span>
              </div>
            }
          >
            {activeTab === 'ai' && (
              <AiBridgeView
                payloads={aiPayloads}
                onClearPayloads={() => setAiPayloads([])}
              />
            )}
            {activeTab === 'rust' && <RustSourcesView />}
            {activeTab === 'arch' && <ArchitectureView />}
          </Suspense>
        )}
      </main>

      <NotebooksDrawer
        open={notebooksOpen}
        onClose={() => setNotebooksOpen(false)}
        notebooks={notebooks}
        activeNotebookId={activeNotebook.id}
        activePageId={activePage.id}
        background={activeNotebook.background}
        noteStyle={activeNotebook.noteStyle}
        strength={activeNotebook.strength}
        showOriginalInk={activeNotebook.showOriginalInk}
        onSelectNotebook={handleSelectNotebook}
        onCreateNotebook={handleCreateNotebook}
        onRenameNotebook={handleRenameNotebook}
        onDeleteNotebook={handleDeleteNotebook}
        onSelectPage={(pgId) => {
          handleSelectPage(pgId);
          setNotebooksOpen(false);
        }}
        onAddPage={() => {
          handleAddPage();
          setNotebooksOpen(false);
        }}
        onDeletePage={handleDeletePage}
        onSelectSearchResult={handleJumpToPage}
        onImportPdf={handleImportPdfFile}
        onExportBackup={handleExportBackup}
        onImportBackup={handleImportBackup}
      />
      <OfflineIndicator />
    </div>
  );
}
