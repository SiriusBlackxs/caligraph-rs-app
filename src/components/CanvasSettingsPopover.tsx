import React, { useRef } from 'react';
import { Brain, ImagePlus, RotateCcw, Trash2, X } from 'lucide-react';
import type {
  BeautifyStrength,
  CanvasBackground,
  EraserMode,
  NoteFontStyle,
  PressureCurveMode,
  RecognitionLang,
} from '../engine/types';
import { ERASER_SIZE_OPTIONS } from '../engine/eraser';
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
}

export const CanvasSettingsPopover: React.FC<CanvasSettingsPopoverProps> = ({
  strength,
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
}) => {
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div
      role="dialog"
      aria-label="Impostazioni foglio e scrittura"
      className="absolute right-0 top-full mt-2 w-72 max-h-[calc(100vh-110px)] overflow-y-auto p-3 rounded-xl bg-neutral-900 border border-neutral-800 shadow-2xl flex flex-col gap-3 z-40"
    >
      {/* Stile bella scrittura */}
      {(strength === 'strong' || hasSmartNotes) && (
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-400">
            Stile scrittura
          </span>
          <div className="grid grid-cols-3 gap-1">
            {fontOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                style={{
                  fontFamily: opt.family,
                  fontStyle: opt.italic ? 'italic' : 'normal',
                  fontSize: opt.id === 'caveat' ? '15px' : opt.id === 'cormorant' ? '14px' : '13px',
                }}
                onClick={() => {
                  setNoteStyle(opt.id);
                  setShowOriginalInk(false);
                  onMarkDirty();
                }}
                aria-pressed={noteStyle === opt.id && !(showOriginalInk && hasComparableNotes)}
                className={`py-1.5 rounded-lg border text-center transition-colors cursor-pointer ${
                  noteStyle === opt.id && !(showOriginalInk && hasComparableNotes)
                    ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                    : 'bg-neutral-950 border-neutral-800 text-neutral-300 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={!hasComparableNotes}
            onClick={() => {
              setShowOriginalInk(!showOriginalInk);
              onMarkDirty();
            }}
            className={`mt-0.5 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
              showOriginalInk && hasComparableNotes
                ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                : 'bg-neutral-950 border-neutral-800 text-neutral-300 hover:text-white'
            }`}
          >
            Mostra scrittura originale
          </button>
        </div>
      )}

      {/* Sfondo foglio */}
      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-400">
          Sfondo foglio
        </span>
        <div className="grid grid-cols-5 gap-1">
          {(
            [
              { id: 'dark', label: 'Dark' },
              { id: 'paper', label: 'Carta' },
              { id: 'dotted', label: 'Punti' },
              { id: 'lined', label: 'Righe' },
              { id: 'graph', label: 'Quadri' },
            ] as const
          ).map((bgOpt) => (
            <button
              key={bgOpt.id}
              type="button"
              onClick={() => onBackgroundChange(bgOpt.id)}
              aria-pressed={background === bgOpt.id}
              className={`py-1.5 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
                background === bgOpt.id
                  ? 'bg-neutral-800 border-neutral-600 text-white'
                  : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
              }`}
            >
              {bgOpt.label}
            </button>
          ))}
        </div>

        {/* Immagine annotabile di sfondo */}
        <div className="flex items-center gap-1.5 pt-0.5">
          <input
            ref={imageInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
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
            className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg border border-neutral-800 bg-neutral-950 text-neutral-300 hover:text-white hover:bg-neutral-800 text-[11px] font-medium transition-colors cursor-pointer"
          >
            <ImagePlus className="w-3.5 h-3.5 text-amber-400" />
            {hasBackgroundImage ? 'Cambia immagine sfondo' : 'Allega immagine sfondo'}
          </button>
          {hasBackgroundImage && (
            <button
              type="button"
              aria-label="Rimuovi immagine di sfondo"
              title="Rimuovi immagine di sfondo"
              onClick={onRemoveBackgroundImage}
              className="p-1.5 rounded-lg border border-neutral-800 bg-neutral-950 text-rose-300 hover:bg-rose-500/15 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Spessore (visible in popover on narrow screens) */}
      <div className="flex md:hidden items-center justify-between gap-2">
        <span className="text-neutral-300 shrink-0">
          {isHighlighter ? 'Larghezza' : 'Spessore'}
        </span>
        <div className="flex items-center gap-1 flex-wrap justify-end">
          {widthOptions.map((opt) => {
            const active = isHighlighter ? highlighterWidth === opt.w : baseWidth === opt.w;
            return (
              <button
                key={opt.label}
                type="button"
                aria-label={`Spessore ${opt.title}`}
                onClick={() =>
                  isHighlighter ? onHighlighterWidthChange(opt.w) : onBaseWidthChange(opt.w)
                }
                className={`min-w-7 h-7 px-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-neutral-800 border-neutral-600 text-amber-300'
                    : 'bg-neutral-950 border-neutral-800 text-neutral-400'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="h-px bg-neutral-800" />

      {/* Impostazioni Gomma */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-400">
            Gomma
          </span>
          <span className="text-[11px] text-amber-300/90">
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
              className={`py-1.5 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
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
              className={`py-1 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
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

      {/* Puntatore Mouse / Tavoletta Grafica */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-400">
            Puntatore
          </span>
          <span className="text-[11px] text-amber-300/90">
            {effectivePointerKind === 'tablet' ? 'Tavoletta' : 'Mouse'}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1">
          {(
            [
              { id: 'auto', label: 'Auto', title: 'Riconosce automaticamente mouse o tavoletta grafica' },
              { id: 'mouse', label: 'Mouse', title: 'Mirino di precisione per mouse' },
              { id: 'tablet', label: 'Penna', title: 'Punta stilo reattiva alla pressione per tavoletta' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              title={opt.title}
              onClick={() => onPointerProfileChange(opt.id)}
              aria-pressed={pointerProfile === opt.id}
              className={`py-1.5 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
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

      {/* Calibrazione Pressione Penna */}
      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-400">
          Pressione penna
        </span>
        <div className="grid grid-cols-3 gap-1">
          {(
            [
              { id: 'soft', label: 'Morbida', title: 'Tratti pieni anche con tocco leggero' },
              { id: 'normal', label: 'Media', title: 'Risposta lineare standard' },
              { id: 'firm', label: 'Rigida', title: 'Tratti sottili finché non premi con forza' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              title={opt.title}
              onClick={() => onPressureCurveChange(opt.id)}
              aria-pressed={pressureCurve === opt.id}
              className={`py-1.5 rounded-lg border text-[11px] font-medium transition-colors cursor-pointer ${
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

      <div className="h-px bg-neutral-800" />

      {/* Contesto AI, Lingua riconoscimento & Dizionario personale */}
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-neutral-200">
          <Brain className="w-3.5 h-3.5 text-amber-400" />
          Contesto AI
        </span>
        <button
          type="button"
          onClick={() => setContextAiEnabled(!contextAiEnabled)}
          aria-pressed={contextAiEnabled}
          className={`px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors cursor-pointer ${
            contextAiEnabled
              ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
              : 'bg-neutral-950 border-neutral-800 text-neutral-400'
          }`}
        >
          {contextAiEnabled ? 'Attivo' : 'Spento'}
        </button>
      </div>

      <div className="flex items-center justify-between">
        <span className="text-neutral-300">Lingua scrittura</span>
        <div role="group" aria-label="Lingua riconoscimento scrittura" className="flex items-center gap-1">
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

      <div className="flex items-center justify-between text-[11px]">
        <span className="text-neutral-400">
          Dizionario personale: <strong className="text-neutral-200 tabular-nums">{personalLexiconCount}</strong>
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

      <label className="flex flex-col gap-1 text-neutral-300">
        <div className="flex items-center justify-between">
          <span>Pausa riconoscimento</span>
          <span className="font-mono tabular-nums text-amber-400">{settleDelayMs}ms</span>
        </div>
        <input
          type="range"
          min={500}
          max={3500}
          step={100}
          value={settleDelayMs}
          onChange={(e) => setSettleDelayMs(Number(e.target.value))}
          className="w-full accent-amber-500 cursor-pointer"
        />
      </label>

      <div className="h-px bg-neutral-800" />

      {/* Secondary Canvas Actions */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            onLoadSample();
            onClose();
          }}
          className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg border border-neutral-800 bg-neutral-950 text-neutral-200 hover:bg-neutral-800 transition-colors cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Carica esempio
        </button>
        <button
          type="button"
          onClick={() => {
            onClear();
            onClose();
          }}
          className="flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg border border-neutral-800 bg-neutral-950 text-rose-300 hover:bg-rose-500/15 transition-colors cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Pulisci
        </button>
      </div>
    </div>
  );
};
