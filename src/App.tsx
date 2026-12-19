import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { AiBridgeView } from './components/AiBridgeView';
import { ArchitectureView } from './components/ArchitectureView';
import { CanvasWorkspace } from './components/CanvasWorkspace';
import { RustSourcesView } from './components/RustSourcesView';
import { buildAiClusterPayload } from './engine/aiBridge';
import { HistoryStack } from './engine/history';
import { createDemoStrokes } from './engine/sampleData';
import { createDemoSmartNotes } from './engine/smartNotes';
import type {
  AiClusterPayload,
  AiContextResult,
  BeautifyStrength,
  CanvasBackground,
  CanvasStroke,
  DrawMode,
  NoteFontStyle,
  SmartNote,
} from './engine/types';
import { encodeXoppGzip, importXoppGzip } from './engine/xopp';

type ActiveTab = 'canvas' | 'ai' | 'rust' | 'arch';

const STORAGE_KEY = 'caligraph_rs_notebook_v1';

const DEFAULT_SETTLE_DELAY_MS = 1500;

interface SavedNotebook {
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
const VALID_STRENGTHS = new Set<BeautifyStrength>(['weak', 'medium', 'strong']);
const VALID_NOTE_STYLES = new Set<NoteFontStyle>(['caveat', 'kalam', 'cormorant']);

function isValidStrokeArray(raw: unknown): raw is CanvasStroke[] {
  if (!Array.isArray(raw)) return false;
  return raw.every((s) => {
    if (!s || typeof s !== 'object') return false;
    const item = s as Partial<CanvasStroke>;
    if (
      typeof item.id !== 'number' ||
      !Number.isFinite(item.id) ||
      (item.mode !== 'calligraphy' && item.mode !== 'freehand') ||
      (item.tool !== 'pen' && item.tool !== 'highlighter') ||
      typeof item.color !== 'string' ||
      typeof item.baseWidth !== 'number' ||
      !Number.isFinite(item.baseWidth) ||
      !Array.isArray(item.rawPoints) ||
      !Array.isArray(item.displayPoints)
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

function loadSavedNotebook(): SavedNotebook | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedNotebook>;
    if (!parsed || typeof parsed !== 'object' || !isValidStrokeArray(parsed.strokes)) return null;
    const rawDelay =
      typeof parsed.settleDelayMs === 'number' && Number.isFinite(parsed.settleDelayMs)
        ? parsed.settleDelayMs
        : DEFAULT_SETTLE_DELAY_MS;
    const migratedDelay =
      !parsed.delayMigratedV2 && rawDelay <= 700 ? DEFAULT_SETTLE_DELAY_MS : rawDelay;
    const background: CanvasBackground =
      parsed.background && VALID_BACKGROUNDS.has(parsed.background) ? parsed.background : 'dark';
    const mode: DrawMode = parsed.mode && VALID_MODES.has(parsed.mode) ? parsed.mode : 'calligraphy';
    const strength: BeautifyStrength =
      parsed.strength && VALID_STRENGTHS.has(parsed.strength) ? parsed.strength : 'medium';
    const noteStyle: NoteFontStyle =
      parsed.noteStyle && VALID_NOTE_STYLES.has(parsed.noteStyle) ? parsed.noteStyle : 'caveat';
    const smartNotes = Array.isArray(parsed.smartNotes)
      ? parsed.smartNotes.filter(
          (n): n is SmartNote =>
            Boolean(n) &&
            typeof n.id === 'number' &&
            typeof n.clusterId === 'number' &&
            typeof n.text === 'string' &&
            typeof n.x === 'number' &&
            typeof n.y === 'number' &&
            typeof n.fontSize === 'number' &&
            Array.isArray(n.sourceStrokeIds),
        )
      : [];
    return {
      background,
      mode,
      strength,
      noteStyle,
      showOriginalInk: Boolean(parsed.showOriginalInk),
      smartNotes,
      contextAiEnabled:
        typeof parsed.contextAiEnabled === 'boolean' ? parsed.contextAiEnabled : true,
      settleDelayMs: Math.min(Math.max(migratedDelay, 500), 3500),
      delayMigratedV2: true,
      strokes: parsed.strokes,
    };
  } catch {
    return null;
  }
}

export default function App() {
  const initialSetupRef = useRef<{
    saved: SavedNotebook | null;
    strokes: CanvasStroke[];
    aiPayloads: AiClusterPayload[];
  } | null>(null);
  if (initialSetupRef.current === null) {
    const savedNotebook = typeof window !== 'undefined' ? loadSavedNotebook() : null;
    const initialStrokes = savedNotebook
      ? savedNotebook.strokes
      : createDemoStrokes('dark', 'medium');
    const demo = initialStrokes.filter((s) => !s.deleted && s.mode === 'calligraphy');
    const initialPayloads =
      demo.length > 0
        ? [
            buildAiClusterPayload(
              1,
              demo.map((s) => ({ id: s.id, points: s.displayPoints })),
              savedNotebook?.strength ?? 'medium',
            ),
          ]
        : [];
    initialSetupRef.current = {
      saved: savedNotebook,
      strokes: initialStrokes,
      aiPayloads: initialPayloads,
    };
  }
  const saved = initialSetupRef.current.saved;

  const [activeTab, setActiveTab] = useState<ActiveTab>('canvas');
  const [background, setBackground] = useState<CanvasBackground>(saved?.background ?? 'dark');
  const [mode, setMode] = useState<DrawMode>(saved?.mode ?? 'calligraphy');
  const [strength, setStrength] = useState<BeautifyStrength>(saved?.strength ?? 'strong');
  const [noteStyle, setNoteStyle] = useState<NoteFontStyle>(saved?.noteStyle ?? 'caveat');
  const [showOriginalInk, setShowOriginalInk] = useState<boolean>(saved?.showOriginalInk ?? false);
  const [contextAiEnabled, setContextAiEnabled] = useState<boolean>(
    saved?.contextAiEnabled ?? true,
  );
  const [settleDelayMs, setSettleDelayMs] = useState<number>(
    saved?.settleDelayMs ?? DEFAULT_SETTLE_DELAY_MS,
  );
  const [strokes, setStrokes] = useState<CanvasStroke[]>(() => initialSetupRef.current!.strokes);
  const [smartNotes, setSmartNotes] = useState<SmartNote[]>(() =>
    saved ? (saved.smartNotes ?? []) : createDemoSmartNotes('dark'),
  );
  const [aiPayloads, setAiPayloads] = useState<AiClusterPayload[]>(
    () => initialSetupRef.current!.aiPayloads,
  );
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [docGeneration, setDocGeneration] = useState<number>(0);

  const historyRef = useRef<HistoryStack>(new HistoryStack());
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const activeToPersist = strokes.filter((s) => !s.deleted);
        const payload: SavedNotebook = {
          background,
          mode,
          strength,
          noteStyle,
          showOriginalInk,
          smartNotes,
          contextAiEnabled,
          settleDelayMs,
          delayMigratedV2: true,
          strokes: activeToPersist,
        };
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // Ignore quota errors on very large drawings
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [background, contextAiEnabled, mode, noteStyle, settleDelayMs, showOriginalInk, smartNotes, strength, strokes]);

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
    const demo = createDemoStrokes(background, strength);
    setStrokes(demo);
    setSmartNotes(createDemoSmartNotes(background));
    setShowOriginalInk(false);
    setImportNotice(null);
    setDocGeneration((g) => g + 1);
    setAiPayloads([
      buildAiClusterPayload(
        1,
        demo
          .filter((s) => s.mode === 'calligraphy')
          .map((s) => ({ id: s.id, points: s.displayPoints })),
        strength,
      ),
    ]);
  }, [background, strength]);

  const handleImportXoppFile = useCallback(async (file: File) => {
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const doc = importXoppGzip(buf, 100);
      if (doc.strokes.length === 0) {
        setImportNotice('Nessun tratto trovato nel file .xopp');
        return;
      }
      historyRef.current.clear();
      setBackground(doc.background);
      setStrokes(doc.strokes);
      setSmartNotes([]);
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

  const handleExportXopp = useCallback(() => {
    const gz = encodeXoppGzip(strokes, background);
    const blob = new Blob([gz.buffer as ArrayBuffer], { type: 'application/gzip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'caligraph-appunti.xopp';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [background, strokes]);

  return (
    <div className="min-h-screen flex flex-col bg-neutral-950 text-neutral-100">
      {/* Three-Zone Top Bar Contract */}
      <header className="flex items-center justify-between gap-8 px-6 py-3 border-b border-neutral-800 bg-neutral-950">
        {/* Zone 1: Single text element wordmark */}
        <button
          type="button"
          onClick={() => setActiveTab('canvas')}
          className="text-lg font-display font-bold tracking-tight text-neutral-100 whitespace-nowrap shrink-0 text-left cursor-pointer"
        >
          caligraph-rs
        </button>

        {/* Zone 2: Concise single-line navigation links */}
        <nav aria-label="Navigazione principale" className="flex items-center gap-6 text-sm font-medium">
          {(
            [
              { id: 'canvas', label: 'Foglio' },
              { id: 'ai', label: 'Bridge AI' },
              { id: 'rust', label: 'Sorgenti Rust' },
              { id: 'arch', label: 'Architettura' },
            ] as const
          ).map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-amber-500 text-white'
                    : 'border-transparent text-neutral-400 hover:text-neutral-100'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: File Actions (.xopp Open & Export) */}
        <div className="flex items-center gap-2 shrink-0">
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
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-lg hover:bg-neutral-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Apri .xopp
          </button>
          <button
            type="button"
            onClick={handleExportXopp}
            className="flex items-center gap-2 px-4 py-2 text-xs font-semibold text-neutral-950 bg-amber-500 rounded-lg hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Esporta .xopp
          </button>
        </div>
      </header>

      {/* Main Content Viewport */}
      <main className="flex-1 min-h-0">
        <CanvasWorkspace
          hidden={activeTab !== 'canvas'}
          strokes={strokes}
          setStrokes={setStrokes}
          smartNotes={smartNotes}
          setSmartNotes={setSmartNotes}
          noteStyle={noteStyle}
          setNoteStyle={setNoteStyle}
          showOriginalInk={showOriginalInk}
          setShowOriginalInk={setShowOriginalInk}
          background={background}
          setBackground={setBackground}
          mode={mode}
          setMode={setMode}
          strength={strength}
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
        />
        {activeTab === 'ai' && (
          <AiBridgeView
            payloads={aiPayloads}
            onClearPayloads={() => setAiPayloads([])}
          />
        )}
        {activeTab === 'rust' && <RustSourcesView />}
        {activeTab === 'arch' && <ArchitectureView />}
      </main>
    </div>
  );
}
