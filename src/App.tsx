import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Download, FileImage, FileText, Loader2, Upload } from 'lucide-react';
import { CanvasWorkspace } from './components/CanvasWorkspace';
import { ErrorBoundary } from './components/ErrorBoundary';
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
import { createDemoSmartNotes } from './engine/smartNotes';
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
  loadLibraryFromIdbDetailed,
  saveLibrarySelectiveToIdb,
  seedSelectiveSaveCache,
} from './engine/storageDb';
import { createSaveScheduler } from './engine/saveScheduler';
import { sanitizeExportFilename } from './engine/filename';
import {
  MAX_BACKUP_BYTES,
  MAX_NOTEBOOKS,
  MAX_PAGES_PER_NOTEBOOK,
  MAX_PDF_UPLOAD_BYTES,
  MAX_XOPP_UPLOAD_BYTES,
  sanitizeNotebookTitle,
} from './engine/limits';
import {
  DEFAULT_SETTLE_DELAY_MS,
  genSafeId,
  parseSavedLibraryPayload,
  sanitizeSmartNotes,
  sanitizeStrokeArray,
  type SavedLibraryV2,
} from './engine/librarySchema';

type ActiveTab = 'canvas' | 'ai' | 'rust' | 'arch';

const VALID_TABS = new Set<ActiveTab>(['canvas', 'ai', 'rust', 'arch']);

function readTabFromHash(): ActiveTab {
  if (typeof window === 'undefined') return 'canvas';
  const raw = window.location.hash.replace(/^#/, '');
  return VALID_TABS.has(raw as ActiveTab) ? (raw as ActiveTab) : 'canvas';
}

const LEGACY_STORAGE_KEY = 'caligraph_rs_notebook_v1';
const STORAGE_KEY_V2 = 'caligraph_rs_notebooks_v2';
const STORAGE_KEY_V2_FALLBACK_TS = 'caligraph_rs_notebooks_v2_fallback_ts';

interface NoticeState {
  message: string;
  level: 'info' | 'error';
  persistent: boolean;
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

function createDefaultLibrary(): SavedLibraryV2 {
  const nbId = 'nb-default';
  const pgId = 'pg-1';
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
            strokes: [],
            smartNotes: demoNotes,
          },
        ],
      },
    ],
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
      const cleanLegacyStrokes = legacy && typeof legacy === 'object' ? sanitizeStrokeArray(legacy.strokes) : null;
      if (legacy && cleanLegacyStrokes) {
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
                  strokes: cleanLegacyStrokes,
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

  const [activeTab, setActiveTabState] = useState<ActiveTab>(() => readTabFromHash());
  const setActiveTab = useCallback((next: ActiveTab) => {
    setActiveTabState(next);
    if (typeof window === 'undefined') return;
    const nextHash = next === 'canvas' ? '' : `#${next}`;
    if (window.location.hash !== nextHash) {
      const nextUrl = `${window.location.pathname}${window.location.search}${nextHash}`;
      try {
        window.history.pushState({ tab: next }, '', nextUrl);
      } catch {
        // Ignore history restrictions in sandboxed iframes
      }
    }
  }, []);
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
  const [importNotice, setImportNotice] = useState<NoticeState | null>(null);
  const showNotice = useCallback(
    (message: string, opts?: { level?: 'info' | 'error'; persistent?: boolean }) => {
      const level = opts?.level ?? 'info';
      const persistent = opts?.persistent ?? level === 'error';
      setImportNotice({ message, level, persistent });
    },
    [],
  );
  const [docGeneration, setDocGeneration] = useState<number>(0);
  const [notebooksOpen, setNotebooksOpen] = useState<boolean>(false);
  const [exportOpen, setExportOpen] = useState<boolean>(false);
  const [exportBusy, setExportBusy] = useState<boolean>(false);

  const historyRef = useRef<HistoryStack>(new HistoryStack());
  const pageHistoriesRef = useRef<Map<string, HistoryStack>>(new Map());
  if (pageHistoriesRef.current.size === 0 && initialRef.current) {
    pageHistoriesRef.current.set(initialRef.current.lib.activePageId, historyRef.current);
  }
  const getOrCreatePageHistory = useCallback((pageId: string): HistoryStack => {
    let stack = pageHistoriesRef.current.get(pageId);
    if (!stack) {
      stack = new HistoryStack();
      pageHistoriesRef.current.set(pageId, stack);
    }
    return stack;
  }, []);
  const switchHistoryToPage = useCallback(
    (nextPageId: string) => {
      historyRef.current = getOrCreatePageHistory(nextPageId);
    },
    [getOrCreatePageHistory],
  );
  const resetAllHistories = useCallback(() => {
    pageHistoriesRef.current.clear();
    historyRef.current = new HistoryStack();
  }, []);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const exportTriggerRef = useRef<HTMLButtonElement | null>(null);
  const pdfImportingRef = useRef<boolean>(false);
  const xoppImportingRef = useRef<boolean>(false);
  const xoppBusyRef = useRef<boolean>(false);
  const skipNextAutosaveRef = useRef<boolean>(false);
  const quotaWarnedRef = useRef<boolean>(false);
  const idbReadyRef = useRef<boolean>(false);
  const userEditedBeforeIdbRef = useRef<boolean>(false);
  const notebooksRef = useRef<Notebook[]>(notebooks);
  notebooksRef.current = notebooks;

  const activeNotebook = useMemo(
    () => notebooks.find((n) => n.id === activeNotebookId) ?? notebooks[0],
    [activeNotebookId, notebooks],
  );
  const activePageIndex = useMemo(() => {
    const idx = activeNotebook.pages.findIndex((p) => p.id === activePageId);
    return idx >= 0 ? idx : 0;
  }, [activeNotebook.pages, activePageId]);
  const activePage = activeNotebook.pages[activePageIndex];
  const latestPersistedRef = useRef<SavedLibraryV2>({
    activeNotebookId: activeNotebook.id,
    activePageId: activePage.id,
    contextAiEnabled,
    settleDelayMs,
    notebooks,
  });
  latestPersistedRef.current = {
    activeNotebookId: activeNotebook.id,
    activePageId: activePage.id,
    contextAiEnabled,
    settleDelayMs,
    notebooks,
  };

  const markUserEdited = useCallback(() => {
    if (!idbReadyRef.current) {
      userEditedBeforeIdbRef.current = true;
    }
  }, []);

  const updateActiveNotebook = useCallback(
    (updater: (nb: Notebook) => Notebook) => {
      markUserEdited();
      setNotebooks((prev) =>
        prev.map((nb) =>
          nb.id === activeNotebook.id ? { ...updater(nb), updatedAt: Date.now() } : nb,
        ),
      );
    },
    [activeNotebook.id, markUserEdited],
  );

  const updateActivePage = useCallback(
    (updater: (pg: NotebookPage) => NotebookPage) => {
      markUserEdited();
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
    [activeNotebook.id, activePage.id, markUserEdited],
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
    loadLibraryFromIdbDetailed().then((res) => {
      if (cancelled) return;
      if (res.status === 'error') {
        // Do not mark IDB ready on read error so autosaves cannot wipe an existing library
        showNotice('Impossibile leggere i quaderni locali: riapri la pagina o esporta un backup', {
          level: 'error',
          persistent: true,
        });
        return;
      }
      const restoredIdb = res.data ? parseSavedLibraryPayload(res.data) : null;
      let restored = restoredIdb;
      let usingNewerFallback = false;
      try {
        const fallbackTsRaw = window.localStorage.getItem(STORAGE_KEY_V2_FALLBACK_TS);
        const fallbackTs = fallbackTsRaw ? Number(fallbackTsRaw) : 0;
        const rawFallback = window.localStorage.getItem(STORAGE_KEY_V2);
        if (Number.isFinite(fallbackTs) && fallbackTs > 0 && rawFallback) {
          const parsedFallback = parseSavedLibraryPayload(JSON.parse(rawFallback));
          const maxIdbUpdatedAt = restoredIdb
            ? restoredIdb.notebooks.reduce((m, nb) => Math.max(m, nb.updatedAt || 0), 0)
            : 0;
          if (parsedFallback && fallbackTs > maxIdbUpdatedAt) {
            restored = parsedFallback;
            usingNewerFallback = true;
          }
        }
      } catch {
        // Ignore private-mode storage read errors
      }
      if (restored && userEditedBeforeIdbRef.current) {
        // Never overwrite an existing IndexedDB library with an early pre-hydration edit
        showNotice('Quaderni locali caricati in ritardo: ricarica la pagina per ripristinarli senza sovrascriverli', {
          level: 'error',
          persistent: true,
        });
        return;
      }
      if (restored) {
        resetAllHistories();
        pageHistoriesRef.current.set(restored.activePageId, historyRef.current);
        if (!usingNewerFallback) {
          seedSelectiveSaveCache(saveCacheRef.current, restored.notebooks);
        } else {
          invalidateSelectiveSaveCache(saveCacheRef.current);
        }
        setNotebooks(restored.notebooks);
        setActiveNotebookId(restored.activeNotebookId);
        setActivePageId(restored.activePageId);
        setContextAiEnabled(restored.contextAiEnabled);
        setSettleDelayMs(restored.settleDelayMs);
        setAiPayloads([]);
        setDocGeneration((g) => g + 1);
        if (usingNewerFallback) {
          showNotice(
            'Ripristinate le ultime modifiche dal salvataggio temporaneo locale (eventuali sfondi PDF potrebbero mancare).',
            { level: 'error', persistent: true },
          );
        } else if (res.missingPageIds && res.missingPageIds.length > 0) {
          showNotice(
            `${res.missingPageIds.length === 1 ? '1 pagina aveva' : `${res.missingPageIds.length} pagine avevano`} tratti mancanti nell’archivio locale ed è stata aperta vuota. Controlla o esporta un backup.`,
            { level: 'error', persistent: true },
          );
        } else if (res.missingBgPageIds && res.missingBgPageIds.length > 0) {
          showNotice(
            `${res.missingBgPageIds.length === 1 ? '1 immagine di sfondo mancava' : `${res.missingBgPageIds.length} immagini di sfondo mancavano`} nell’archivio locale. Verifica o ripristina un backup.`,
            { level: 'error', persistent: true },
          );
        }
      }
      idbReadyRef.current = true;
      if (usingNewerFallback && restored) {
        saveSchedulerRef.current?.schedule(restored);
      }
      if (!restored && !userEditedBeforeIdbRef.current) {
        void import('./engine/sampleData').then(({ createDemoStrokes }) => {
          if (cancelled || userEditedBeforeIdbRef.current) return;
          const demo = createDemoStrokes('dark', 'strong');
          setNotebooks((prev) =>
            prev.map((nb) =>
              nb.id === 'nb-default'
                ? {
                    ...nb,
                    pages: nb.pages.map((pg) =>
                      pg.id === 'pg-1' && pg.strokes.length === 0 ? { ...pg, strokes: demo } : pg,
                    ),
                  }
                : nb,
            ),
          );
        });
      }
      if (!restored && userEditedBeforeIdbRef.current) {
        saveSchedulerRef.current?.schedule(latestPersistedRef.current);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [resetAllHistories, showNotice]);

  const saveSchedulerRef = useRef<ReturnType<typeof createSaveScheduler<SavedLibraryV2>> | null>(
    null,
  );
  if (!saveSchedulerRef.current) {
    saveSchedulerRef.current = createSaveScheduler<SavedLibraryV2>(
      (persisted) => {
        if (!idbReadyRef.current) return Promise.resolve(true);
        return saveLibrarySelectiveToIdb(persisted, saveCacheRef.current).then((ok) => {
          if (ok) {
            quotaWarnedRef.current = false;
            try {
              window.localStorage.removeItem(STORAGE_KEY_V2);
              window.localStorage.removeItem(STORAGE_KEY_V2_FALLBACK_TS);
            } catch {
              // Ignore private-mode storage removal errors
            }
            return true;
          }
          try {
            // Omit backgroundImage in localStorage fallback to avoid blowing the ~5 MB quota
            const droppedBg = persisted.notebooks.some((nb) =>
              nb.pages.some((pg) => Boolean(pg.backgroundImage)),
            );
            const fallbackTs = Math.max(
              Date.now(),
              ...persisted.notebooks.map((nb) => nb.updatedAt || 0),
            );
            const compact: SavedLibraryV2 = {
              ...persisted,
              notebooks: persisted.notebooks.map((nb) => ({
                ...nb,
                pages: nb.pages.map((pg) => {
                  const { backgroundImage: _bg, ...rest } = pg;
                  return {
                    ...rest,
                    strokes: pg.strokes.some((s) => s.deleted)
                      ? pg.strokes.filter((s) => !s.deleted)
                      : pg.strokes,
                  };
                }),
              })),
            };
            window.localStorage.setItem(STORAGE_KEY_V2, JSON.stringify(compact));
            window.localStorage.setItem(STORAGE_KEY_V2_FALLBACK_TS, String(fallbackTs));
            if (droppedBg && !quotaWarnedRef.current) {
              quotaWarnedRef.current = true;
              showNotice(
                'Archivio locale non disponibile: tratti salvati temporaneamente, ma immagini e PDF di sfondo non vengono salvati. Usa Backup JSON.',
                { level: 'error', persistent: true },
              );
            } else if (!droppedBg) {
              quotaWarnedRef.current = false;
            }
            return true;
          } catch {
            if (!quotaWarnedRef.current) {
              quotaWarnedRef.current = true;
              showNotice('Spazio locale pieno: usa Backup JSON per salvare i quaderni', {
                level: 'error',
                persistent: true,
              });
            }
            return false;
          }
        });
      },
      350,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        maxRetries: 5,
        onRetryExhausted: () => {
          showNotice(
            'Salvataggio automatico non riuscito dopo più tentativi: esporta subito un Backup JSON per non perdere le modifiche.',
            { level: 'error', persistent: true },
          );
        },
      },
    );
  }

  // Persist multi-notebook library selectively per page to IndexedDB (with safe localStorage fallback)
  useEffect(() => {
    if (!idbReadyRef.current) return;
    if (skipNextAutosaveRef.current) {
      skipNextAutosaveRef.current = false;
      return;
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
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!idbReadyRef.current) return;
      const scheduler = saveSchedulerRef.current;
      if (!scheduler) return;
      const hadPending = scheduler.hasUncommitted();
      scheduler.flush();
      if (hadPending && scheduler.hasUncommitted()) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushNow();
      }
    };
    window.addEventListener('pagehide', flushNow);
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      saveSchedulerRef.current?.dispose();
    };
  }, []);

  useEffect(() => {
    const syncFromHash = () => setActiveTabState(readTabFromHash());
    window.addEventListener('popstate', syncFromHash);
    window.addEventListener('hashchange', syncFromHash);
    return () => {
      window.removeEventListener('popstate', syncFromHash);
      window.removeEventListener('hashchange', syncFromHash);
    };
  }, []);

  useEffect(() => {
    if (!exportOpen) return;
    const onDown = (e: PointerEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setExportOpen(false);
        exportTriggerRef.current?.focus();
      } else if (e.key === 'Tab') {
        window.requestAnimationFrame(() => {
          if (exportMenuRef.current && !exportMenuRef.current.contains(document.activeElement)) {
            setExportOpen(false);
          }
        });
      }
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [exportOpen]);

  useEffect(() => {
    if (!importNotice || importNotice.persistent) return;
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
    const targetBg = activeNotebook.background;
    const targetStrength = activeNotebook.strength;
    const targetPageId = activePage.id;
    void import('./engine/sampleData').then(({ createDemoStrokes }) => {
      const demo = createDemoStrokes(targetBg, targetStrength);
      const demoNotes = createDemoSmartNotes(targetBg);
      updateActiveNotebook((nb) => ({
        ...nb,
        showOriginalInk: false,
        pages: nb.pages.map((pg) =>
          pg.id === targetPageId ? { ...pg, strokes: demo, smartNotes: demoNotes } : pg,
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
          targetStrength,
        ),
      ]);
    });
  }, [activeNotebook.background, activeNotebook.strength, activePage.id, updateActiveNotebook]);

  const handleSelectNotebook = useCallback(
    (notebookId: string) => {
      const target = notebooks.find((n) => n.id === notebookId);
      if (!target) return;
      if (target.id === activeNotebookId) {
        setNotebooksOpen(false);
        return;
      }
      switchHistoryToPage(target.pages[0].id);
      setActiveNotebookId(target.id);
      setActivePageId(target.pages[0].id);
      setAiPayloads([]);
      setDocGeneration((g) => g + 1);
      setNotebooksOpen(false);
    },
    [activeNotebookId, notebooks, switchHistoryToPage],
  );

  const handleCreateNotebook = useCallback(() => {
    if (notebooks.length >= MAX_NOTEBOOKS) {
      showNotice(`Limite raggiunto: massimo ${MAX_NOTEBOOKS} quaderni`, {
        level: 'error',
        persistent: true,
      });
      return;
    }
    markUserEdited();
    const nbId = genSafeId('nb');
    const pgId = genSafeId('pg');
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
    switchHistoryToPage(pgId);
    setNotebooks((prev) => [...prev, nextNb]);
    setActiveNotebookId(nbId);
    setActivePageId(pgId);
    setAiPayloads([]);
    setImportNotice(null);
    setDocGeneration((g) => g + 1);
  }, [activeNotebook.background, activeNotebook.noteStyle, markUserEdited, notebooks.length, showNotice, switchHistoryToPage]);

  const handleRenameNotebook = useCallback(
    (notebookId: string, nextTitle: string) => {
      markUserEdited();
      const safeTitle = sanitizeNotebookTitle(nextTitle, 'Quaderno');
      setNotebooks((prev) =>
        prev.map((nb) =>
          nb.id === notebookId ? { ...nb, title: safeTitle, updatedAt: Date.now() } : nb,
        ),
      );
    },
    [markUserEdited],
  );

  const handleRenamePage = useCallback(
    (pageId: string, nextTitle: string) => {
      markUserEdited();
      const safeTitle = sanitizeNotebookTitle(nextTitle, 'Pagina');
      setNotebooks((prev) =>
        prev.map((nb) =>
          nb.id === activeNotebook.id
            ? {
                ...nb,
                updatedAt: Date.now(),
                pages: nb.pages.map((pg) => (pg.id === pageId ? { ...pg, title: safeTitle } : pg)),
              }
            : nb,
        ),
      );
    },
    [activeNotebook.id, markUserEdited],
  );

  const handleDeleteNotebook = useCallback(
    (notebookId: string) => {
      let nextActiveNbId: string | null = null;
      let nextActivePgId: string | null = null;
      let deletedPageIds: string[] = [];
      let didDelete = false;
      setNotebooks((prev) => {
        if (prev.length <= 1) return prev;
        const targetNb = prev.find((n) => n.id === notebookId);
        if (!targetNb) return prev;
        didDelete = true;
        deletedPageIds = targetNb.pages.map((pg) => pg.id);
        const remaining = prev.filter((n) => n.id !== notebookId);
        if (notebookId === activeNotebook.id) {
          nextActiveNbId = remaining[0].id;
          nextActivePgId = remaining[0].pages[0].id;
        }
        return remaining;
      });
      if (!didDelete) return;
      for (const pgId of deletedPageIds) pageHistoriesRef.current.delete(pgId);
      markUserEdited();
      if (nextActiveNbId && nextActivePgId) {
        switchHistoryToPage(nextActivePgId);
        setActiveNotebookId(nextActiveNbId);
        setActivePageId(nextActivePgId);
        setAiPayloads([]);
        setDocGeneration((g) => g + 1);
      }
    },
    [activeNotebook.id, markUserEdited, switchHistoryToPage],
  );

  const handleSelectPage = useCallback(
    (pageId: string) => {
      if (pageId === activePageId) return;
      switchHistoryToPage(pageId);
      setActivePageId(pageId);
      setAiPayloads([]);
      setDocGeneration((g) => g + 1);
    },
    [activePageId, switchHistoryToPage],
  );

  const handleAddPage = useCallback(() => {
    const currentNb = notebooksRef.current.find((n) => n.id === activeNotebook.id) ?? activeNotebook;
    if (currentNb.pages.length >= MAX_PAGES_PER_NOTEBOOK) {
      showNotice(`Limite raggiunto: massimo ${MAX_PAGES_PER_NOTEBOOK} pagine per quaderno`, {
        level: 'error',
        persistent: true,
      });
      return;
    }
    const pgId = genSafeId('pg');
    let added = false;
    setNotebooks((prev) =>
      prev.map((nb) => {
        if (nb.id !== activeNotebook.id || nb.pages.length >= MAX_PAGES_PER_NOTEBOOK) return nb;
        added = true;
        return {
          ...nb,
          updatedAt: Date.now(),
          pages: [
            ...nb.pages,
            { id: pgId, title: `Pagina ${nb.pages.length + 1}`, strokes: [], smartNotes: [] },
          ],
        };
      }),
    );
    if (!added) {
      showNotice(`Limite raggiunto: massimo ${MAX_PAGES_PER_NOTEBOOK} pagine per quaderno`, {
        level: 'error',
        persistent: true,
      });
      return;
    }
    markUserEdited();
    switchHistoryToPage(pgId);
    setActivePageId(pgId);
    setAiPayloads([]);
    setImportNotice(null);
    setDocGeneration((g) => g + 1);
  }, [activeNotebook, markUserEdited, showNotice, switchHistoryToPage]);

  const handleDeletePage = useCallback(
    (pageId: string) => {
      let didDelete = false;
      let nextActivePgId: string | null = null;
      setNotebooks((prev) =>
        prev.map((nb) => {
          if (nb.id !== activeNotebook.id || nb.pages.length <= 1) return nb;
          const curIdx = nb.pages.findIndex((p) => p.id === activePage.id);
          const nextPages = nb.pages.filter((p) => p.id !== pageId);
          if (nextPages.length === nb.pages.length) return nb;
          didDelete = true;
          if (pageId === activePage.id) {
            nextActivePgId = nextPages[Math.min(Math.max(0, curIdx), nextPages.length - 1)].id;
          }
          return { ...nb, updatedAt: Date.now(), pages: nextPages };
        }),
      );
      if (!didDelete) return;
      pageHistoriesRef.current.delete(pageId);
      markUserEdited();
      if (nextActivePgId) {
        switchHistoryToPage(nextActivePgId);
        setActivePageId(nextActivePgId);
        setAiPayloads([]);
        setDocGeneration((g) => g + 1);
      }
    },
    [activeNotebook.id, activePage.id, markUserEdited, switchHistoryToPage],
  );

  const handleImportPdfFile = useCallback(
    async (file: File) => {
      if (pdfImportingRef.current) {
        showNotice('Importazione PDF già in corso…');
        return;
      }
      if (notebooksRef.current.length >= MAX_NOTEBOOKS) {
        showNotice(`Limite raggiunto: massimo ${MAX_NOTEBOOKS} quaderni`, {
          level: 'error',
          persistent: true,
        });
        return;
      }
      if (file.size > MAX_PDF_UPLOAD_BYTES) {
        showNotice('File PDF troppo grande (limite 30 MB)', { level: 'error', persistent: true });
        return;
      }
      pdfImportingRef.current = true;
      try {
        showNotice('Preparazione pagine PDF…', { persistent: true });
        let truncatedTotal: number | null = null;
        const { renderPdfFileToImages } = await import('./engine/pdfImport');
        const rendered = await renderPdfFileToImages(file, {
          maxPages: 25,
          onProgress: (cur, total) =>
            showNotice(`Conversione PDF ${cur}/${total}…`, { persistent: true }),
          onTruncated: (totalPdfPages) => {
            truncatedTotal = totalPdfPages;
          },
        });
        if (rendered.length === 0) {
          showNotice('Nessuna pagina leggibile nel file PDF', { level: 'error', persistent: true });
          return;
        }
        if (notebooksRef.current.length >= MAX_NOTEBOOKS) {
          showNotice(`Limite raggiunto: massimo ${MAX_NOTEBOOKS} quaderni`, {
            level: 'error',
            persistent: true,
          });
          return;
        }
        markUserEdited();
        const nbId = genSafeId('nb');
        const pages: NotebookPage[] = rendered.map((pg) => ({
          id: genSafeId('pg'),
          title: `Pagina ${pg.pageNumber}`,
          strokes: [],
          smartNotes: [],
          backgroundImage: pg.dataUrl,
        }));
        const title = sanitizeNotebookTitle(file.name.replace(/\.pdf$/i, ''), 'PDF annotato');
        let added = false;
        setNotebooks((prev) => {
          if (prev.length >= MAX_NOTEBOOKS) return prev;
          added = true;
          return [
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
          ];
        });
        if (!added) {
          showNotice(`Limite raggiunto: massimo ${MAX_NOTEBOOKS} quaderni`, {
            level: 'error',
            persistent: true,
          });
          return;
        }
        markUserEdited();
        switchHistoryToPage(pages[0].id);
        setActiveNotebookId(nbId);
        setActivePageId(pages[0].id);
        setAiPayloads([]);
        setDocGeneration((g) => g + 1);
        setNotebooksOpen(false);
        setActiveTab('canvas');
        if (truncatedTotal !== null) {
          showNotice(
            `PDF importato parzialmente: prime ${pages.length} pagine su ${truncatedTotal} (limite 25 pagine).`,
            { persistent: true },
          );
        } else {
          showNotice(
            `PDF importato (${pages.length} ${pages.length === 1 ? 'pagina' : 'pagine'})`,
          );
        }
      } catch (err) {
        const isPassword =
          err instanceof Error &&
          (err.name === 'PasswordException' || /password/i.test(err.message));
        showNotice(
          isPassword
            ? 'PDF protetto da password: rimuovi la password prima di importarlo.'
            : 'Impossibile leggere il file PDF',
          { level: 'error', persistent: true },
        );
      } finally {
        pdfImportingRef.current = false;
      }
    },
    [markUserEdited, setActiveTab, showNotice, switchHistoryToPage],
  );

  const handleJumpToPage = useCallback((notebookId: string, pageId: string) => {
    const nb = notebooksRef.current.find((n) => n.id === notebookId);
    const pg = nb?.pages.find((p) => p.id === pageId);
    if (!nb || !pg) {
      showNotice('Pagina non più disponibile', { level: 'error' });
      return;
    }
    switchHistoryToPage(pg.id);
    setActiveNotebookId(nb.id);
    setActivePageId(pg.id);
    setAiPayloads([]);
    setDocGeneration((g) => g + 1);
    setNotebooksOpen(false);
    setActiveTab('canvas');
  }, [setActiveTab, showNotice, switchHistoryToPage]);

  const handleImportXoppFile = useCallback(
    async (file: File) => {
      if (xoppImportingRef.current) {
        showNotice('Importazione .xopp già in corso…');
        return;
      }
      if (notebooksRef.current.length >= MAX_NOTEBOOKS) {
        showNotice(`Limite raggiunto: massimo ${MAX_NOTEBOOKS} quaderni`, {
          level: 'error',
          persistent: true,
        });
        return;
      }
      if (file.size > MAX_XOPP_UPLOAD_BYTES) {
        showNotice('File .xopp troppo grande (limite 15 MB)', { level: 'error', persistent: true });
        return;
      }
      xoppImportingRef.current = true;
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
          showNotice('Nessun tratto trovato nel file .xopp', { level: 'error', persistent: true });
          return;
        }
        if (notebooksRef.current.length >= MAX_NOTEBOOKS) {
          showNotice(`Limite raggiunto: massimo ${MAX_NOTEBOOKS} quaderni`, {
            level: 'error',
            persistent: true,
          });
          return;
        }
        const nbId = genSafeId('nb');
        const importedPages: NotebookPage[] = doc.pages.map((pg, idx) => ({
          id: genSafeId('pg'),
          title: `Pagina ${idx + 1}`,
          strokes: pg.strokes,
          smartNotes: pg.smartNotes,
          ...(pg.backgroundImage ? { backgroundImage: pg.backgroundImage } : {}),
        }));
        const importedTitle = sanitizeNotebookTitle(
          file.name.replace(/\.(xopp|xoj|xml)$/i, ''),
          'Importato',
        );
        let added = false;
        setNotebooks((prev) => {
          if (prev.length >= MAX_NOTEBOOKS) return prev;
          added = true;
          return [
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
          ];
        });
        if (!added) {
          showNotice(`Limite raggiunto: massimo ${MAX_NOTEBOOKS} quaderni`, {
            level: 'error',
            persistent: true,
          });
          return;
        }
        markUserEdited();
        switchHistoryToPage(importedPages[0].id);
        setActiveNotebookId(nbId);
        setActivePageId(importedPages[0].id);
        setAiPayloads([]);
        setDocGeneration((g) => g + 1);
        setActiveTab('canvas');
        if (doc.warnings && doc.warnings.length > 0) {
          showNotice(
            `Importati ${doc.strokes.length} tratti (${doc.pageCount} pag.) da ${importedTitle}. ${doc.warnings.join(' ')}`,
            { persistent: true },
          );
        } else {
          showNotice(
            `Importati ${doc.strokes.length} tratti (${doc.pageCount} pag.) da ${importedTitle}`,
          );
        }
      } catch {
        showNotice('Impossibile leggere il file .xopp selezionato', {
          level: 'error',
          persistent: true,
        });
      } finally {
        xoppImportingRef.current = false;
      }
    },
    [markUserEdited, setActiveTab, showNotice, switchHistoryToPage],
  );

  const handleExportXopp = useCallback(async () => {
    if (xoppBusyRef.current) return;
    setExportOpen(false);
    xoppBusyRef.current = true;
    setExportBusy(true);
    try {
      const { encodeNotebookXoppGzip } = await import('./engine/xopp');
      const gz = encodeNotebookXoppGzip(
        activeNotebook.pages,
        activeNotebook.background,
        activeNotebook.title,
        {
          showOriginalInk: activeNotebook.showOriginalInk,
          strength: activeNotebook.strength,
        },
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
      showNotice('File .xopp esportato');
    } catch {
      showNotice('Errore durante esportazione .xopp', { level: 'error', persistent: true });
    } finally {
      xoppBusyRef.current = false;
      setExportBusy(false);
    }
  }, [
    activeNotebook.background,
    activeNotebook.pages,
    activeNotebook.showOriginalInk,
    activeNotebook.strength,
    activeNotebook.title,
    showNotice,
  ]);

  const handleExportBackup = useCallback(() => {
    try {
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
      const blob = new Blob([JSON.stringify(snapshot)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `caligraph-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showNotice(`Backup esportato (${notebooks.length} quaderni)`);
    } catch {
      showNotice('Errore durante creazione del backup JSON', { level: 'error', persistent: true });
    }
  }, [activeNotebook.id, activePage.id, contextAiEnabled, notebooks, settleDelayMs, showNotice]);

  const handleImportBackup = useCallback(
    async (file: File) => {
      if (file.size > MAX_BACKUP_BYTES) {
        showNotice('File di backup troppo grande (limite 25 MB)', {
          level: 'error',
          persistent: true,
        });
        return;
      }
      try {
        const text = await file.text();
        const rawParsed = JSON.parse(text) as {
          notebooks?: Array<{
            pages?: Array<{
              strokes?: unknown[];
              backgroundImage?: unknown;
            }>;
          }>;
        };
        const rawNotebookCount = Array.isArray(rawParsed?.notebooks)
          ? rawParsed.notebooks.length
          : 0;
        const rawPageCount = Array.isArray(rawParsed?.notebooks)
          ? rawParsed.notebooks.reduce(
              (acc, nb) => acc + (Array.isArray(nb?.pages) ? nb.pages.length : 0),
              0,
            )
          : 0;
        const rawStrokeCount = Array.isArray(rawParsed?.notebooks)
          ? rawParsed.notebooks.reduce(
              (acc, nb) =>
                acc +
                (Array.isArray(nb?.pages)
                  ? nb.pages.reduce(
                      (pAcc, pg) => pAcc + (Array.isArray(pg?.strokes) ? pg.strokes.length : 0),
                      0,
                    )
                  : 0),
              0,
            )
          : 0;
        const rawBgCount = Array.isArray(rawParsed?.notebooks)
          ? rawParsed.notebooks.reduce(
              (acc, nb) =>
                acc +
                (Array.isArray(nb?.pages)
                  ? nb.pages.filter((pg) => typeof pg?.backgroundImage === 'string').length
                  : 0),
              0,
            )
          : 0;

        const restored = parseSavedLibraryPayload(rawParsed);
        if (!restored) {
          showNotice('File di backup non valido', { level: 'error', persistent: true });
          return;
        }

        const prevSnapshot = latestPersistedRef.current;
        const restoredPages = restored.notebooks.reduce((acc, nb) => acc + nb.pages.length, 0);
        const restoredStrokes = restored.notebooks.reduce(
          (acc, nb) => acc + nb.pages.reduce((pAcc, pg) => pAcc + pg.strokes.length, 0),
          0,
        );
        const restoredBgs = restored.notebooks.reduce(
          (acc, nb) => acc + nb.pages.filter((pg) => Boolean(pg.backgroundImage)).length,
          0,
        );

        const nextCache = createSelectiveSaveCache();
        if (idbReadyRef.current) {
          const savedOk = await saveLibrarySelectiveToIdb(restored, nextCache);
          if (!savedOk) {
            invalidateSelectiveSaveCache(saveCacheRef.current);
            await saveLibrarySelectiveToIdb(prevSnapshot, saveCacheRef.current).catch(() => {});
            showNotice(
              'Spazio insufficiente per ripristinare il backup: i quaderni attuali sono stati mantenuti.',
              { level: 'error', persistent: true },
            );
            return;
          }
          saveCacheRef.current = nextCache;
          skipNextAutosaveRef.current = true;
        } else {
          // Explicit user restore before hydration finishes: allow saving the restored backup safely
          idbReadyRef.current = true;
          userEditedBeforeIdbRef.current = false;
          saveCacheRef.current = nextCache;
          saveSchedulerRef.current?.schedule(restored);
        }

        resetAllHistories();
        pageHistoriesRef.current.set(restored.activePageId, historyRef.current);
        setNotebooks(restored.notebooks);
        setActiveNotebookId(restored.activeNotebookId);
        setActivePageId(restored.activePageId);
        setContextAiEnabled(restored.contextAiEnabled);
        setSettleDelayMs(restored.settleDelayMs);
        setAiPayloads([]);
        setDocGeneration((g) => g + 1);
        setNotebooksOpen(false);
        setActiveTab('canvas');

        const droppedParts: string[] = [];
        if (rawNotebookCount > restored.notebooks.length) {
          droppedParts.push(`${rawNotebookCount - restored.notebooks.length} quaderni`);
        }
        if (rawPageCount > restoredPages) {
          droppedParts.push(`${rawPageCount - restoredPages} pagine`);
        }
        if (rawStrokeCount > restoredStrokes) {
          droppedParts.push(`${rawStrokeCount - restoredStrokes} tratti`);
        }
        if (rawBgCount > restoredBgs) {
          droppedParts.push(`${rawBgCount - restoredBgs} sfondi`);
        }

        if (droppedParts.length > 0) {
          showNotice(
            `Backup ripristinato (${restored.notebooks.length} quaderni). Scartati elementi non validi: ${droppedParts.join(', ')}.`,
            { persistent: true },
          );
        } else {
          showNotice(`Backup ripristinato (${restored.notebooks.length} quaderni)`);
        }
      } catch {
        showNotice('Impossibile leggere il file di backup JSON', {
          level: 'error',
          persistent: true,
        });
      }
    },
    [resetAllHistories, setActiveTab, showNotice],
  );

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
      showNotice('Immagine PNG esportata');
    } catch {
      showNotice('Errore durante esportazione PNG', { level: 'error', persistent: true });
    } finally {
      setExportBusy(false);
    }
  }, [activeNotebook, activePage, activePageIndex, showNotice]);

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
      showNotice(
        activeNotebook.pages.length > 1
          ? `PDF esportato (${activeNotebook.pages.length} pagine)`
          : 'PDF esportato',
      );
    } catch {
      showNotice('Errore durante esportazione PDF', { level: 'error', persistent: true });
    } finally {
      setExportBusy(false);
    }
  }, [activeNotebook, showNotice]);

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
              ref={exportTriggerRef}
              type="button"
              disabled={exportBusy}
              onClick={() => setExportOpen((o) => !o)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setExportOpen(true);
                  window.requestAnimationFrame(() => {
                    const first = exportMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
                    first?.focus();
                  });
                }
              }}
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
                onKeyDown={(e) => {
                  const items = Array.from(
                    e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
                  );
                  if (items.length === 0) return;
                  const idx = items.indexOf(document.activeElement as HTMLButtonElement);
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    items[(idx + 1) % items.length].focus();
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    items[(idx - 1 + items.length) % items.length].focus();
                  } else if (e.key === 'Home') {
                    e.preventDefault();
                    items[0].focus();
                  } else if (e.key === 'End') {
                    e.preventDefault();
                    items[items.length - 1].focus();
                  }
                }}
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
          shortcutsDisabled={notebooksOpen}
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
          externalNotice={importNotice?.message ?? null}
          externalNoticeLevel={importNotice?.level}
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
          <ErrorBoundary key={activeTab} inline onBack={() => setActiveTab('canvas')}>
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
          </ErrorBoundary>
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
        onRenamePage={handleRenamePage}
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
