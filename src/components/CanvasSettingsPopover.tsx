import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ImagePlus,
  Keyboard,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BeautifyStrength,
  CanvasBackground,
  EraserMode,
  NoteFontStyle,
  PressureCurveMode,
  RecognitionLang,
} from '../engine/types';
import { ERASER_SIZE_OPTIONS } from '../engine/eraser';
import {
  resolveEffectiveSettleDelayMs,
  type RecognitionEngineId,
  type RecognitionTriggerMode,
} from '../engine/recognitionEngines';
import type { LocalEngineStates } from '../engine/localOcrClient';
import { RecognitionEngineSelector } from './RecognitionEngineSelector';
import type { ActivePointerKind, PointerProfileMode } from './CanvasCursor';

interface WidthOption {
  label: string;
  title: string;
  w: number;
}

interface FontOption {
  id: NoteFontStyle;
  label: string;
  family: string;
  italic?: boolean;
}

interface CanvasSettingsPopoverProps {
  strength: BeautifyStrength;
  onStrengthChange?: (s: BeautifyStrength) => void;
  hasSmartNotes: boolean;
  hasComparableNotes: boolean;
  noteStyle: NoteFontStyle;
  fontOptions: readonly FontOption[];
  showOriginalInk: boolean;
  setNoteStyle: (style: NoteFontStyle) => void;
  setShowOriginalInk: (show: boolean) => void;
  background: CanvasBackground;
  onBackgroundChange: (bg: CanvasBackground) => void;
  hasBackgroundImage: boolean;
  onAttachBackgroundImage: (file: File) => void;
  onRemoveBackgroundImage: () => void;
  isHighlighter: boolean;
  highlighterWidth: number;
  baseWidth: number;
  widthOptions: readonly WidthOption[];
  onHighlighterWidthChange: (w: number) => void;
  onBaseWidthChange: (w: number) => void;
  eraserMode: EraserMode;
  onEraserModeChange: (mode: EraserMode) => void;
  eraserRadius: number;
  onEraserRadiusChange: (r: number) => void;
  pointerProfile: PointerProfileMode;
  effectivePointerKind: ActivePointerKind;
  onPointerProfileChange: (mode: PointerProfileMode) => void;
  pressureCurve: PressureCurveMode;
  onPressureCurveChange: (mode: PressureCurveMode) => void;
  recognitionLang: RecognitionLang;
  onRecognitionLangChange: (lang: RecognitionLang) => void;
  recognitionEngine: RecognitionEngineId;
  onRecognitionEngineChange: (engine: RecognitionEngineId) => void;
  recognitionTriggerMode?: RecognitionTriggerMode;
  onRecognitionTriggerModeChange?: (mode: RecognitionTriggerMode) => void;
  localEngineStates: LocalEngineStates;
  onLoadLocalEngine: (engine: Exclude<RecognitionEngineId, 'auto'>) => void;
  onDeactivateLocalEngine: (engine: Exclude<RecognitionEngineId, 'auto'>) => void;
  onUnloadLocalEngine: (engine: Exclude<RecognitionEngineId, 'auto'>) => void;
  onRestartLocalEngine?: (engine: Exclude<RecognitionEngineId, 'auto'>) => void;
  onSwitchEngineDevice?: (engineId: Exclude<RecognitionEngineId, 'auto'>, device: 'webgpu' | 'wasm') => void;
  personalLexiconCount: number;
  onClearPersonalLexicon: () => void;
  contextAiEnabled: boolean;
  setContextAiEnabled: (enabled: boolean) => void;
  settleDelayMs: number;
  setSettleDelayMs: (ms: number) => void;
  onLoadSample: () => void;
  onClear: () => void;
  onMarkDirty: () => void;
  onClose: () => void;
  snapGuidesEnabled?: boolean;
  onSnapGuidesChange?: (enabled: boolean) => void;
}

type SettingsTab = 'foglio' | 'strumenti' | 'scrittura';

const SETTINGS_TABS: readonly { id: SettingsTab; label: string }[] = [
  { id: 'foglio', label: 'Foglio' },
  { id: 'strumenti', label: 'Strumenti' },
  { id: 'scrittura', label: 'Scrittura' },
];

const BACKGROUND_OPTIONS: readonly {
  id: CanvasBackground;
  label: string;
  swatchClass: string;
  swatchStyle?: React.CSSProperties;
}[] = [
  {
    id: 'dark',
    label: 'Scuro',
    swatchClass: 'bg-[#0f1115]',
  },
  {
    id: 'paper',
    label: 'Carta',
    swatchClass: 'bg-[#f6f1e6]',
  },
  {
    id: 'dotted',
    label: 'Punti',
    swatchClass: 'bg-[#f6f1e6]',
    swatchStyle: {
      backgroundImage: 'radial-gradient(circle, rgba(28,25,23,0.42) 1px, transparent 1px)',
      backgroundSize: '6px 6px',
    },
  },
  {
    id: 'lined',
    label: 'Righe',
    swatchClass: 'bg-[#f6f1e6]',
    swatchStyle: {
      backgroundImage: 'linear-gradient(to bottom, transparent 5px, rgba(59,130,246,0.35) 6px)',
      backgroundSize: '100% 6px',
    },
  },
  {
    id: 'graph',
    label: 'Quadri',
    swatchClass: 'bg-[#f6f1e6]',
    swatchStyle: {
      backgroundImage:
        'linear-gradient(to right, rgba(59,130,246,0.28) 1px, transparent 1px), linear-gradient(to bottom, rgba(59,130,246,0.28) 1px, transparent 1px)',
      backgroundSize: '6px 6px',
    },
  },
];

const SHORTCUTS = [
  { keys: 'P / H / T', action: 'Penna / Evidenziatore / Testo' },
  { keys: 'M', action: 'Calligrafia / Libero' },
  { keys: 'E · Shift+E', action: 'Gomma / Cambia modalità' },
  { keys: 'V · Shift+V', action: 'Selezione / Lazzo libero' },
  { keys: 'L / A / R / C', action: 'Linea / Freccia / Rettangolo / Cerchio' },
  { keys: 'Ctrl+C / V / D', action: 'Copia / Incolla / Duplica' },
  { keys: 'Ctrl+Z / Y', action: 'Annulla / Ripristina' },
  { keys: 'Spazio', action: 'Sposta foglio (pan)' },
];

export const CanvasSettingsPopover: React.FC<CanvasSettingsPopoverProps> = ({
  strength,
  onStrengthChange,
  hasSmartNotes,
  hasComparableNotes,
  noteStyle,
  fontOptions,
  showOriginalInk,
  setNoteStyle,
  setShowOriginalInk,
  background,
  onBackgroundChange,
  hasBackgroundImage,
  onAttachBackgroundImage,
  onRemoveBackgroundImage,
  isHighlighter,
  highlighterWidth,
  baseWidth,
  widthOptions,
  onHighlighterWidthChange,
  onBaseWidthChange,
  eraserMode,
  onEraserModeChange,
  eraserRadius,
  onEraserRadiusChange,
  pointerProfile,
  effectivePointerKind,
  onPointerProfileChange,
  pressureCurve,
  onPressureCurveChange,
  recognitionLang,
  onRecognitionLangChange,
  recognitionEngine,
  onRecognitionEngineChange,
  recognitionTriggerMode,
  onRecognitionTriggerModeChange,
  localEngineStates,
  onLoadLocalEngine,
  onDeactivateLocalEngine,
  onUnloadLocalEngine,
  onRestartLocalEngine,
  onSwitchEngineDevice,
  personalLexiconCount,
  onClearPersonalLexicon,
  contextAiEnabled,
  setContextAiEnabled,
  settleDelayMs,
  setSettleDelayMs,
  onLoadSample,
  onClear,
  onMarkDirty,
  onClose,
  snapGuidesEnabled = true,
  onSnapGuidesChange,
}) => {
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const [activeTab, setActiveTab] = useState<SettingsTab>('foglio');
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = dialogRef.current;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (showShortcuts) {
          setShowShortcuts(false);
        } else {
          onClose();
        }
        return;
      }
      if (e.key === 'Tab' && container) {
        const focusable = Array.from(
          container.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || !container.contains(active) || active === first) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || !container.contains(active) || active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      if (prev?.isConnected && typeof prev.focus === 'function') prev.focus();
    };
  }, [onClose, showShortcuts]);

  const effectiveSettleDelayMs = resolveEffectiveSettleDelayMs(
    settleDelayMs,
    recognitionTriggerMode ?? 'auto',
    recognitionEngine,
  );

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Impostazioni foglio e scrittura"
      className="fixed sm:absolute left-3 right-3 sm:left-auto sm:right-0 top-[calc(env(safe-area-inset-top,0px)+104px)] sm:top-full sm:mt-2 mx-auto sm:mx-0 w-auto max-w-[336px] sm:w-[312px] max-h-[calc(100dvh-160px)] sm:max-h-[calc(100vh-120px)] flex flex-col rounded-2xl bg-neutral-900/90 backdrop-blur-md border border-white/10 shadow-2xl z-50 text-xs overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-white/10 shrink-0">
        {showShortcuts ? (
          <button
            type="button"
            onClick={() => setShowShortcuts(false)}
            className="flex items-center gap-1.5 text-xs font-semibold text-neutral-100 hover:text-amber-300 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Scorciatoie da tastiera
          </button>
        ) : (
          <span className="text-xs font-semibold text-neutral-100">Impostazioni</span>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Chiudi impostazioni"
          className="p-1.5 rounded-xl text-neutral-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Tab Bar (hidden when viewing shortcuts) */}
      {!showShortcuts && (
        <div className="px-3 pt-2.5 pb-1 shrink-0">
          <div
            role="tablist"
            aria-label="Categorie impostazioni"
            className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-neutral-950/80 border border-white/10"
          >
            {SETTINGS_TABS.map((tab, idx) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                      e.preventDefault();
                      const delta = e.key === 'ArrowRight' ? 1 : -1;
                      const nextIdx = (idx + delta + SETTINGS_TABS.length) % SETTINGS_TABS.length;
                      setActiveTab(SETTINGS_TABS[nextIdx].id);
                      e.currentTarget.parentElement
                        ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                        [nextIdx]?.focus();
                    }
                  }}
                  className={`py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    selected
                      ? 'bg-neutral-800 text-amber-300 shadow-sm'
                      : 'text-neutral-400 hover:text-neutral-100'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Body */}
      <div className="p-3.5 overflow-y-auto flex-1 flex flex-col gap-4">
        {showShortcuts ? (
          <div className="flex flex-col gap-2">
            {SHORTCUTS.map((s) => (
              <div
                key={s.keys}
                className="flex items-center justify-between gap-3 py-1 border-b border-neutral-800/60 last:border-b-0"
              >
                <span className="text-neutral-300">{s.action}</span>
                <kbd className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-neutral-950 border border-neutral-800 text-amber-200/90 whitespace-nowrap shrink-0">
                  {s.keys}
                </kbd>
              </div>
            ))}
          </div>
        ) : activeTab === 'foglio' ? (
          <>
            {/* Sfondo con anteprime visive */}
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-neutral-300">Sfondo foglio</span>
              <div className="grid grid-cols-5 gap-1.5">
                {BACKGROUND_OPTIONS.map((bgOpt) => {
                  const selected = background === bgOpt.id;
                  return (
                    <button
                      key={bgOpt.id}
                      type="button"
                      onClick={() => onBackgroundChange(bgOpt.id)}
                      aria-pressed={selected}
                      className={`flex flex-col items-center gap-1 p-1 rounded-lg border transition-colors cursor-pointer ${
                        selected
                          ? 'bg-amber-500/10 border-amber-500/70 text-amber-200'
                          : 'bg-neutral-950/60 border-neutral-800 text-neutral-400 hover:border-neutral-700 hover:text-neutral-200'
                      }`}
                    >
                      <span
                        className={`w-full h-7 rounded-[5px] border border-black/25 ${bgOpt.swatchClass}`}
                        style={bgOpt.swatchStyle}
                        aria-hidden="true"
                      />
                      <span className="text-[10px] font-medium leading-none pb-0.5">
                        {bgOpt.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Immagine / PDF di sfondo */}
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-neutral-300">Sovrimpressione pagina</span>
              <div className="flex items-center gap-1.5">
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) {
                      onAttachBackgroundImage(file);
                    }
                  }}
                />
                <button
                  type="button"
                  onClick={() => imageInputRef.current?.click()}
                  className="flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg border border-neutral-800 bg-neutral-950 text-neutral-200 hover:bg-neutral-800 hover:text-white text-xs font-medium transition-colors cursor-pointer"
                >
                  <ImagePlus className="w-3.5 h-3.5 text-amber-400" />
                  {hasBackgroundImage ? 'Cambia immagine o PDF' : 'Allega immagine o PDF'}
                </button>
                {hasBackgroundImage && (
                  <button
                    type="button"
                    aria-label="Rimuovi immagine di sfondo"
                    title="Rimuovi immagine di sfondo"
                    onClick={onRemoveBackgroundImage}
                    className="p-2.5 rounded-lg border border-neutral-800 bg-neutral-950 text-rose-300 hover:bg-rose-500/15 transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {onSnapGuidesChange && (
              <div className="flex items-center justify-between gap-3 pt-0.5">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-neutral-300">Guide di posizionamento</div>
                  <div className="text-[11px] text-neutral-500">Allinea al centro e agli altri elementi</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={snapGuidesEnabled}
                  aria-label="Guide di posizionamento"
                  onClick={() => onSnapGuidesChange(!snapGuidesEnabled)}
                  className={`relative w-9 h-5 rounded-full transition-colors shrink-0 cursor-pointer ${
                    snapGuidesEnabled ? 'bg-amber-500' : 'bg-neutral-700'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                      snapGuidesEnabled ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            )}

            <div className="h-px bg-neutral-800" />

            {/* Azioni pagina */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onLoadSample();
                  onClose();
                }}
                className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg border border-neutral-800 bg-neutral-950 text-neutral-200 hover:bg-neutral-800 font-medium transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-neutral-400" />
                Carica esempio
              </button>
              {confirmClear ? (
                <button
                  type="button"
                  onClick={() => {
                    setConfirmClear(false);
                    onClear();
                    onClose();
                  }}
                  className="flex items-center justify-center gap-1 px-3.5 py-2 rounded-lg border border-rose-500/60 bg-rose-500/20 text-rose-200 hover:bg-rose-500/30 font-semibold transition-colors cursor-pointer whitespace-nowrap"
                >
                  Sicuro?
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  className="flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-neutral-800 bg-neutral-950 text-rose-300 hover:bg-rose-500/15 font-medium transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Pulisci
                </button>
              )}
            </div>
          </>
        ) : activeTab === 'strumenti' ? (
          <>
            {/* Spessore penna / evidenziatore */}
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-neutral-300">
                {isHighlighter ? 'Larghezza evidenziatore' : 'Spessore penna'}
              </span>
              <div className="grid grid-cols-5 gap-1">
                {widthOptions.map((opt) => {
                  const active = isHighlighter ? highlighterWidth === opt.w : baseWidth === opt.w;
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      title={opt.title}
                      aria-label={`Spessore ${opt.title}`}
                      aria-pressed={active}
                      onClick={() =>
                        isHighlighter ? onHighlighterWidthChange(opt.w) : onBaseWidthChange(opt.w)
                      }
                      className={`py-2 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                          : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Gomma */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-neutral-300">Gomma</span>
                <span className="text-[11px] text-amber-300/90 tabular-nums">
                  {eraserMode === 'precision' ? `${eraserRadius} px` : 'Tratto intero'}
                </span>
              </div>
              <div role="group" aria-label="Modalità gomma" className="grid grid-cols-2 gap-1">
                {(
                  [
                    {
                      id: 'stroke',
                      label: 'Tratto intero',
                      title: 'Elimina l’intero tratto toccato',
                    },
                    {
                      id: 'precision',
                      label: 'Normale',
                      title: 'Cancella solo la parte di tratto dentro il cerchio',
                    },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    title={opt.title}
                    aria-pressed={eraserMode === opt.id}
                    onClick={() => onEraserModeChange(opt.id)}
                    className={`py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      eraserMode === opt.id
                        ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                        : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div role="group" aria-label="Dimensione gomma" className="grid grid-cols-4 gap-1">
                {ERASER_SIZE_OPTIONS.map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    title={opt.title}
                    aria-label={`Gomma ${opt.title}`}
                    aria-pressed={eraserRadius === opt.radius}
                    onClick={() => onEraserRadiusChange(opt.radius)}
                    className={`py-1.5 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
                      eraserRadius === opt.radius
                        ? 'bg-neutral-800 border-neutral-600 text-amber-300'
                        : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="h-px bg-neutral-800" />

            {/* Puntatore */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-neutral-300">Puntatore</span>
                <span className="text-[11px] text-neutral-400">
                  {effectivePointerKind === 'tablet' ? 'Tavoletta' : 'Mouse'}
                </span>
              </div>
              <div role="group" aria-label="Profilo puntatore" className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: 'auto', label: 'Auto', title: 'Riconosce mouse o tavoletta grafica' },
                    { id: 'mouse', label: 'Mouse', title: 'Mirino di precisione per mouse' },
                    { id: 'tablet', label: 'Penna', title: 'Punta stilo reattiva alla pressione' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    title={opt.title}
                    onClick={() => onPointerProfileChange(opt.id)}
                    aria-pressed={pointerProfile === opt.id}
                    className={`py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      pointerProfile === opt.id
                        ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                        : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Pressione */}
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-neutral-300">Pressione penna</span>
              <div role="group" aria-label="Curva pressione penna" className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: 'soft', label: 'Morbida', title: 'Tratti pieni con tocco leggero' },
                    { id: 'normal', label: 'Media', title: 'Risposta lineare standard' },
                    { id: 'firm', label: 'Rigida', title: 'Tratti sottili finché non premi' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    title={opt.title}
                    onClick={() => onPressureCurveChange(opt.id)}
                    aria-pressed={pressureCurve === opt.id}
                    className={`py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      pressureCurve === opt.id
                        ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                        : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </>
        ) : (
          <>
            {/* Forza calligrafia */}
            {onStrengthChange && (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-neutral-300">Forza calligrafia</span>
                <div className="grid grid-cols-2 gap-1">
                  {(
                    [
                      { id: 'weak', label: 'Debole' },
                      { id: 'strong', label: 'Forte' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={strength === opt.id}
                      onClick={() => onStrengthChange(opt.id)}
                      className={`py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                        strength === opt.id
                          ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                          : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Stile scrittura */}
            {(strength === 'strong' || hasSmartNotes) && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-neutral-300">Stile scrittura</span>
                  <button
                    type="button"
                    disabled={!hasComparableNotes}
                    onClick={() => {
                      setShowOriginalInk(!showOriginalInk);
                      onMarkDirty();
                    }}
                    aria-pressed={showOriginalInk && hasComparableNotes}
                    className={`px-2 py-0.5 rounded border text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                      showOriginalInk && hasComparableNotes
                        ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                        : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                    }`}
                  >
                    Originale
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {fontOptions.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      style={{
                        fontFamily: opt.family,
                        fontStyle: opt.italic ? 'italic' : 'normal',
                        fontSize:
                          opt.id === 'caveat' ? '15px' : opt.id === 'cormorant' ? '14px' : '13px',
                      }}
                      onClick={() => {
                        setNoteStyle(opt.id);
                        setShowOriginalInk(false);
                        onMarkDirty();
                      }}
                      aria-pressed={noteStyle === opt.id && !(showOriginalInk && hasComparableNotes)}
                      className={`py-2 rounded-lg border text-center transition-colors cursor-pointer ${
                        noteStyle === opt.id && !(showOriginalInk && hasComparableNotes)
                          ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                          : 'bg-neutral-950 border-neutral-800 text-neutral-300 hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="h-px bg-neutral-800" />

            {/* Motore riconoscimento & Lingua */}
            <div className="flex flex-col gap-3">
              <RecognitionEngineSelector
                selectedEngine={recognitionEngine}
                onSelectEngine={onRecognitionEngineChange}
                localStates={localEngineStates}
                onLoadEngine={onLoadLocalEngine}
                onDeactivateEngine={onDeactivateLocalEngine}
                onUnloadEngine={onUnloadLocalEngine}
                onRestartEngine={onRestartLocalEngine}
                onSwitchEngineDevice={onSwitchEngineDevice}
                contextAiEnabled={contextAiEnabled}
                onToggleContextAi={() => setContextAiEnabled(!contextAiEnabled)}
                recognitionTriggerMode={recognitionTriggerMode}
                onRecognitionTriggerModeChange={onRecognitionTriggerModeChange}
              />

              <div className="flex items-center justify-between gap-2">
                <span className="text-neutral-300">Lingua</span>
                <div
                  role="group"
                  aria-label="Lingua riconoscimento scrittura"
                  className="flex items-center gap-1"
                >
                  {(['it', 'en'] as const).map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => onRecognitionLangChange(lang)}
                      aria-pressed={recognitionLang === lang}
                      className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold uppercase transition-colors cursor-pointer ${
                        recognitionLang === lang
                          ? 'bg-amber-500/20 border-amber-500/45 text-amber-300'
                          : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                      }`}
                    >
                      {lang}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex flex-col gap-1 text-neutral-300">
                <div className="flex items-center justify-between">
                  <span>Pausa riconoscimento</span>
                  <span className="font-mono tabular-nums text-amber-400">
                    {recognitionTriggerMode === 'manual' && recognitionEngine !== 'auto'
                      ? 'Manuale'
                      : `${(effectiveSettleDelayMs / 1000).toFixed(1)}s`}
                  </span>
                </div>
                <input
                  type="range"
                  min={500}
                  max={3500}
                  step={100}
                  value={settleDelayMs}
                  disabled={recognitionTriggerMode === 'manual' && recognitionEngine !== 'auto'}
                  onChange={(e) => setSettleDelayMs(Number(e.target.value))}
                  className="w-full accent-amber-500 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                />
                {recognitionTriggerMode === 'long_pause' && effectiveSettleDelayMs > settleDelayMs && (
                  <span className="text-[10.5px] text-amber-300/80">
                    Minimo effettivo {(effectiveSettleDelayMs / 1000).toFixed(1)}s in modalità Pausa lunga.
                  </span>
                )}
              </label>

              <div className="flex items-center justify-between text-[11px] pt-0.5">
                <span className="text-neutral-400">
                  Dizionario personale:{' '}
                  <strong className="text-neutral-200 tabular-nums">{personalLexiconCount}</strong>
                </span>
                {personalLexiconCount > 0 && (
                  <button
                    type="button"
                    onClick={onClearPersonalLexicon}
                    className="text-neutral-400 hover:text-rose-300 underline decoration-dotted cursor-pointer"
                  >
                    Svuota
                  </button>
                )}
              </div>

              <p className="pt-2 border-t border-neutral-800/70 text-[11px] leading-relaxed text-neutral-500">
                Tutto funziona solo in locale nel browser: quaderni e tratti non vengono mai inviati
                a servizi esterni né consumano quote API.
              </p>
            </div>
          </>
        )}
      </div>

      {/* Quiet Footer Link for Shortcuts */}
      {!showShortcuts && (
        <button
          type="button"
          onClick={() => setShowShortcuts(true)}
          className="flex items-center justify-between px-3.5 py-2.5 border-t border-white/10 bg-neutral-950/50 text-[11px] text-neutral-400 hover:text-amber-300 transition-colors shrink-0 cursor-pointer"
        >
          <span className="flex items-center gap-1.5 font-medium">
            <Keyboard className="w-3.5 h-3.5 text-amber-400/80" />
            Scorciatoie da tastiera
          </span>
          <span className="text-neutral-500">→</span>
        </button>
      )}
    </div>
  );
};
