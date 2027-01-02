import React, { useEffect, useRef, useState } from 'react';
import {
  Copy,
  FlipVertical2,
  Minus,
  Pencil,
  Plus,
  RotateCcw,
  RotateCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { MAX_NOTE_FONT_SIZE, MIN_NOTE_FONT_SIZE } from '../engine/smartNotes';
import type { ArrowStyle, SmartNote } from '../engine/types';

const ANGLE_PRESETS = [-90, -45, -15, 15, 45, 90];

function clampNormalizeDeg(raw: number): number {
  let d = raw % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return Math.round(d * 10) / 10;
}

interface AngleBadgeControlProps {
  angleDeg: number;
  onSetAngleDeg: (deg: number, commit?: boolean) => void;
  ariaLabelPrefix?: string;
}

const AngleBadgeControl: React.FC<AngleBadgeControlProps> = ({
  angleDeg,
  onSetAngleDeg,
  ariaLabelPrefix = 'Angolo',
}) => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(String(angleDeg));
  const [sliderDeg, setSliderDeg] = useState(Math.max(-180, Math.min(180, angleDeg)));
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isDraggingSliderRef = useRef(false);

  useEffect(() => {
    if (!isDraggingSliderRef.current) {
      setSliderDeg(Math.max(-180, Math.min(180, angleDeg)));
      setDraft(String(angleDeg));
    }
  }, [angleDeg]);

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const commitDraft = (e?: React.FormEvent) => {
    e?.preventDefault();
    const rawTrimmed = draft.trim();
    if (!rawTrimmed) {
      setDraft(String(angleDeg));
      return;
    }
    const parsed = Number(rawTrimmed.replace(',', '.'));
    if (!Number.isFinite(parsed)) {
      setDraft(String(angleDeg));
      return;
    }
    const next = clampNormalizeDeg(parsed);
    setSliderDeg(next);
    setDraft(String(next));
    onSetAngleDeg(next, true);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const applyPreset = (deg: number) => {
    setSliderDeg(deg);
    setDraft(String(deg));
    onSetAngleDeg(deg, true);
  };

  const isNonZero = Math.abs(angleDeg) > 0;

  return (
    <div ref={containerRef} className="sm:relative">
      <button
        ref={triggerRef}
        type="button"
        title="Clicca per impostare un angolo personalizzato"
        aria-label={`${ariaLabelPrefix} attuale ${angleDeg} gradi. Imposta grado personalizzato`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setDraft(String(angleDeg));
          setSliderDeg(Math.max(-180, Math.min(180, angleDeg)));
          setOpen((v) => !v);
        }}
        className={`min-w-[44px] sm:min-w-[42px] h-10 sm:h-8 px-2 rounded-xl font-mono tabular-nums text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
          open
            ? 'bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/50'
            : isNonZero
              ? 'text-amber-300 bg-amber-500/10 hover:bg-amber-500/20'
              : 'text-neutral-300 hover:bg-white/10 hover:text-white'
        }`}
      >
        {angleDeg}°
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Imposta angolo personalizzato"
          className="absolute bottom-full mb-2 right-0 sm:bottom-auto sm:mb-0 sm:top-full sm:mt-2 sm:right-auto sm:left-1/2 sm:-translate-x-1/2 z-30 w-56 max-w-[calc(100vw-24px)] rounded-2xl bg-neutral-900/95 backdrop-blur-md border border-white/10 p-3 shadow-2xl text-xs text-neutral-100"
        >
          <div className="flex items-center justify-between mb-2">
            <span className="font-medium text-neutral-200">Angolo personalizzato</span>
            <button
              type="button"
              disabled={!isNonZero}
              onClick={() => applyPreset(0)}
              className="px-1.5 py-0.5 rounded-lg font-mono tabular-nums text-[11px] text-amber-300 hover:bg-amber-500/15 disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
            >
              0°
            </button>
          </div>

          <form onSubmit={commitDraft} className="flex items-center gap-1.5 mb-2.5">
            <div className="relative flex-1 min-w-0">
              <input
                ref={inputRef}
                type="number"
                min={-360}
                max={360}
                step="any"
                aria-label="Gradi di rotazione"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                className="w-full h-8 pl-2.5 pr-6 rounded-xl bg-neutral-950 border border-white/10 focus:border-amber-400/70 outline-none font-mono tabular-nums text-xs text-neutral-100 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-neutral-500 font-mono"
              >
                °
              </span>
            </div>
            <button
              type="submit"
              className="h-8 px-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-950 font-semibold transition-colors cursor-pointer shrink-0"
            >
              Applica
            </button>
          </form>

          <input
            type="range"
            min={-180}
            max={180}
            step={1}
            aria-label="Cursore angolo"
            value={sliderDeg}
            onPointerDown={() => {
              isDraggingSliderRef.current = true;
            }}
            onChange={(e) => {
              const v = Number(e.target.value);
              setSliderDeg(v);
              setDraft(String(v));
              onSetAngleDeg(v, false);
            }}
            onPointerUp={(e) => {
              isDraggingSliderRef.current = false;
              const v = Number((e.currentTarget as HTMLInputElement).value);
              onSetAngleDeg(v, true);
            }}
            onPointerCancel={() => {
              isDraggingSliderRef.current = false;
              onSetAngleDeg(sliderDeg, true);
            }}
            onBlur={() => {
              isDraggingSliderRef.current = false;
            }}
            onKeyUp={(e) => {
              if (
                e.key === 'ArrowLeft' ||
                e.key === 'ArrowRight' ||
                e.key === 'ArrowUp' ||
                e.key === 'ArrowDown' ||
                e.key === 'Home' ||
                e.key === 'End'
              ) {
                onSetAngleDeg(Number((e.currentTarget as HTMLInputElement).value), true);
              }
            }}
            className="w-full h-1.5 mb-2.5 rounded-full appearance-none bg-neutral-800 accent-amber-400 cursor-pointer"
          />

          <div className="grid grid-cols-6 gap-1">
            {ANGLE_PRESETS.map((p) => {
              const active = Math.round(angleDeg) === p;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className={`h-7 rounded-lg font-mono tabular-nums text-[10px] font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-amber-500/25 text-amber-200 border border-amber-400/50'
                      : 'bg-neutral-950/70 text-neutral-300 border border-white/10 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {p > 0 ? `+${p}` : p}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export interface ArrowStyleOptionItem {
  id: ArrowStyle;
  label: string;
  title: string;
  icon: React.ComponentType<{ className?: string }>;
}

interface ArrowStyleDockProps {
  options: ArrowStyleOptionItem[];
  arrowStyle: ArrowStyle;
  arrowCurveFlip: boolean;
  onSelectStyle: (style: ArrowStyle) => void;
  onToggleCurveFlip: () => void;
}

export const ArrowStyleDock: React.FC<ArrowStyleDockProps> = ({
  options,
  arrowStyle,
  arrowCurveFlip,
  onSelectStyle,
  onToggleCurveFlip,
}) => (
  <div
    role="group"
    aria-label="Stile freccia"
    className="absolute top-3 left-1/2 -translate-x-1/2 max-w-[calc(100%-24px)] flex items-center gap-0.5 p-1 rounded-2xl bg-neutral-900/90 backdrop-blur-md border border-white/10 text-xs text-neutral-200 shadow-2xl z-10 overflow-x-auto"
  >
    {options.map((opt) => {
      const Icon = opt.icon;
      const active = arrowStyle === opt.id;
      return (
        <button
          key={opt.id}
          type="button"
          title={opt.title}
          aria-pressed={active}
          onClick={() => onSelectStyle(opt.id)}
          className={`flex items-center gap-1.5 h-9 sm:h-8 px-2.5 rounded-xl transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            active
              ? 'bg-amber-500 text-neutral-950 font-semibold shadow-sm'
              : 'text-neutral-300 hover:bg-white/10 hover:text-white'
          }`}
        >
          <Icon className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
          <span>{opt.label}</span>
        </button>
      );
    })}
    {(arrowStyle === 'note' || arrowStyle === 'curved') && (
      <>
        <div className="w-px h-5 bg-white/10 mx-1 shrink-0" aria-hidden="true" />
        <button
          type="button"
          title="Inverti lato della curva"
          aria-label="Inverti curva"
          aria-pressed={arrowCurveFlip}
          onClick={onToggleCurveFlip}
          className={`flex items-center justify-center w-9 h-9 sm:w-8 sm:h-8 rounded-xl transition-colors shrink-0 cursor-pointer ${
            arrowCurveFlip
              ? 'bg-amber-500/20 text-amber-300 hover:bg-amber-500/30'
              : 'text-neutral-300 hover:bg-white/10 hover:text-white'
          }`}
        >
          <FlipVertical2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
        </button>
      </>
    )}
  </div>
);

interface StrokeSelectionDockProps {
  selectedCount: number;
  selectionAngleDeg: number;
  canBeautify: boolean;
  onRotateBy: (deltaRad: number | 'reset') => void;
  onSetAngleDeg: (deg: number, commit?: boolean) => void;
  onBeautify: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onClear: () => void;
}

export const StrokeSelectionDock: React.FC<StrokeSelectionDockProps> = ({
  selectedCount,
  selectionAngleDeg,
  canBeautify,
  onRotateBy,
  onSetAngleDeg,
  onBeautify,
  onDuplicate,
  onDelete,
  onClear,
}) => {
  const beautifyTitle = canBeautify
    ? 'Abbellisci selezione'
    : 'Le forme geometriche non vengono modificate';

  return (
    <div
      role="toolbar"
      aria-label="Azioni selezione"
      className="absolute bottom-16 left-3 right-3 sm:bottom-auto sm:top-3 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 z-10 flex flex-col sm:flex-row sm:items-center gap-1 p-1.5 rounded-2xl bg-neutral-900/90 backdrop-blur-md border border-white/10 text-xs text-neutral-100 shadow-2xl"
    >
      {/* Row 1 (mobile): Count label + quick actions + close */}
      <div className="flex items-center justify-between sm:justify-start gap-1 min-w-0">
        <span className="pl-2 pr-1.5 font-mono tabular-nums text-[12px] sm:text-xs font-medium text-amber-300 whitespace-nowrap">
          {selectedCount} {selectedCount === 1 ? 'tratto' : 'tratti'}
        </span>
        <div className="flex items-center gap-0.5 sm:hidden shrink-0">
          <button
            type="button"
            title={beautifyTitle}
            aria-label="Abbellisci"
            disabled={!canBeautify}
            onClick={onBeautify}
            className="flex items-center justify-center w-10 h-10 rounded-xl text-amber-300 hover:bg-amber-500/15 disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
          >
            <Sparkles className="w-4 h-4" />
          </button>
          <button
            type="button"
            title="Duplica"
            aria-label="Duplica"
            onClick={onDuplicate}
            className="flex items-center justify-center w-10 h-10 rounded-xl text-neutral-200 hover:bg-white/10 transition-colors cursor-pointer"
          >
            <Copy className="w-4 h-4" />
          </button>
          <button
            type="button"
            title="Elimina"
            aria-label="Elimina"
            onClick={onDelete}
            className="flex items-center justify-center w-10 h-10 rounded-xl text-neutral-300 hover:text-rose-300 hover:bg-rose-500/15 transition-colors cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Deseleziona"
            title="Deseleziona"
            onClick={onClear}
            className="flex items-center justify-center w-9 h-10 rounded-xl text-neutral-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="h-px bg-white/10 mx-1 sm:hidden" aria-hidden="true" />
      <div className="hidden sm:block w-px h-5 bg-white/10 mx-0.5 shrink-0" aria-hidden="true" />

      {/* Row 2 (mobile) / Inline controls (desktop): Rotate controls */}
      <div className="flex items-center justify-between sm:justify-start gap-1">
        <span className="pl-2 text-[11px] text-neutral-400 sm:hidden">Ruota</span>
        <div
          role="group"
          aria-label="Rotazione selezione"
          className="flex items-center gap-0.5"
        >
          <button
            type="button"
            title="Ruota -15°"
            aria-label="Ruota -15 gradi"
            onClick={() => onRotateBy(-Math.PI / 12)}
            className="flex items-center justify-center w-10 h-10 sm:w-8 sm:h-8 rounded-xl text-neutral-200 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
          </button>
          <button
            type="button"
            title="Ruota +15°"
            aria-label="Ruota +15 gradi"
            onClick={() => onRotateBy(Math.PI / 12)}
            className="flex items-center justify-center w-10 h-10 sm:w-8 sm:h-8 rounded-xl text-neutral-200 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
          >
            <RotateCw className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
          </button>
          <AngleBadgeControl
            angleDeg={selectionAngleDeg}
            onSetAngleDeg={onSetAngleDeg}
            ariaLabelPrefix="Angolo selezione"
          />
        </div>
      </div>

      {/* Desktop actions */}
      <div className="hidden sm:flex items-center gap-0.5">
        <div className="w-px h-5 bg-white/10 mx-0.5 shrink-0" aria-hidden="true" />
        <button
          type="button"
          title={beautifyTitle}
          disabled={!canBeautify}
          onClick={onBeautify}
          className="flex items-center gap-1.5 h-8 px-2.5 rounded-xl text-amber-300 hover:bg-amber-500/15 disabled:opacity-35 disabled:pointer-events-none font-medium transition-colors whitespace-nowrap cursor-pointer"
        >
          <Sparkles className="w-3.5 h-3.5" />
          Abbellisci
        </button>
        <button
          type="button"
          title="Duplica (Ctrl+D)"
          aria-label="Duplica"
          onClick={onDuplicate}
          className="flex items-center justify-center w-8 h-8 rounded-xl text-neutral-200 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
        >
          <Copy className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="Elimina"
          aria-label="Elimina"
          onClick={onDelete}
          className="flex items-center justify-center w-8 h-8 rounded-xl text-neutral-300 hover:text-rose-300 hover:bg-rose-500/15 transition-colors cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
        <div className="w-px h-5 bg-white/10 mx-0.5 shrink-0" aria-hidden="true" />
        <button
          type="button"
          aria-label="Deseleziona"
          title="Deseleziona"
          onClick={onClear}
          className="flex items-center justify-center w-8 h-8 rounded-xl text-neutral-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

interface SmartNoteSelectionDockProps {
  note: SmartNote;
  noteDeg: number;
  onResizeTo: (nextSize: number) => void;
  onRotateBy: (deltaRad: number | 'reset') => void;
  onSetAngleDeg: (deg: number, commit?: boolean) => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onClear: () => void;
}

const NOTE_SIZE_PRESETS = [24, 34, 48, 64, 96, 144, 256, 512, MAX_NOTE_FONT_SIZE];

function getFontSizeStep(currentSize: number, direction: 1 | -1): number {
  if (direction === 1) {
    if (currentSize < 80) return 4;
    if (currentSize < 160) return 8;
    if (currentSize < 320) return 16;
    if (currentSize < 640) return 32;
    return 64;
  }
  if (currentSize <= 80) return 4;
  if (currentSize <= 160) return 8;
  if (currentSize <= 320) return 16;
  if (currentSize <= 640) return 32;
  return 64;
}

export const SmartNoteSelectionDock: React.FC<SmartNoteSelectionDockProps> = ({
  note,
  noteDeg,
  onResizeTo,
  onRotateBy,
  onSetAngleDeg,
  onEdit,
  onDuplicate,
  onDelete,
  onClear,
}) => {
  const roundedSize = Math.round(note.fontSize);
  const cycleSize = () => {
    const next = NOTE_SIZE_PRESETS.find((s) => s > roundedSize + 2) ?? NOTE_SIZE_PRESETS[0];
    onResizeTo(next);
  };

  return (
    <div
      role="toolbar"
      aria-label="Azioni testo selezionato"
      className="absolute bottom-16 left-3 right-3 sm:bottom-auto sm:top-3 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 z-10 flex flex-col sm:flex-row sm:items-center gap-1 p-1.5 rounded-2xl bg-neutral-900/90 backdrop-blur-md border border-white/10 text-xs text-neutral-100 shadow-2xl"
    >
      {/* Row 1 (mobile): Label + primary quick actions + close */}
      <div className="flex items-center justify-between sm:justify-start gap-1 min-w-0">
        <span className="pl-2 pr-1.5 max-w-[140px] sm:max-w-[130px] truncate text-amber-300 font-medium text-[13px] sm:text-xs">
          “{note.text}”
        </span>
        <div className="flex items-center gap-0.5 sm:hidden shrink-0">
          <button
            type="button"
            onClick={onEdit}
            aria-label="Modifica testo"
            title="Modifica"
            className="flex items-center justify-center w-10 h-10 rounded-xl text-amber-300 hover:bg-amber-500/15 transition-colors cursor-pointer"
          >
            <Pencil className="w-4 h-4" />
          </button>
          <button
            type="button"
            title="Duplica"
            aria-label="Duplica"
            onClick={onDuplicate}
            className="flex items-center justify-center w-10 h-10 rounded-xl text-neutral-200 hover:bg-white/10 transition-colors cursor-pointer"
          >
            <Copy className="w-4 h-4" />
          </button>
          <button
            type="button"
            title="Elimina"
            aria-label="Elimina"
            onClick={onDelete}
            className="flex items-center justify-center w-10 h-10 rounded-xl text-neutral-300 hover:text-rose-300 hover:bg-rose-500/15 transition-colors cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label="Deseleziona nota"
            title="Deseleziona"
            onClick={onClear}
            className="flex items-center justify-center w-9 h-10 rounded-xl text-neutral-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="h-px bg-white/10 mx-1 sm:hidden" aria-hidden="true" />
      <div className="hidden sm:block w-px h-5 bg-white/10 mx-0.5 shrink-0" aria-hidden="true" />

      {/* Row 2 (mobile) / Inline controls (desktop): Size stepper + Rotate */}
      <div className="flex items-center justify-between sm:justify-start gap-1">
        <div
          role="group"
          aria-label="Dimensione testo"
          className="flex items-center gap-0.5"
        >
          <button
            type="button"
            title="Riduci dimensione"
            aria-label="Riduci dimensione testo"
            disabled={roundedSize <= MIN_NOTE_FONT_SIZE}
            onClick={() =>
              onResizeTo(Math.max(MIN_NOTE_FONT_SIZE, roundedSize - getFontSizeStep(roundedSize, -1)))
            }
            className="flex items-center justify-center w-10 h-10 sm:w-8 sm:h-8 rounded-xl text-neutral-200 hover:bg-white/10 hover:text-white disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
          >
            <Minus className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
          </button>
          <button
            type="button"
            title="Clicca per cambiare rapidamente dimensione"
            aria-label={`Dimensione attuale ${roundedSize} pixel`}
            onClick={cycleSize}
            className="min-w-[48px] sm:min-w-[46px] h-10 sm:h-8 px-1.5 rounded-xl font-mono tabular-nums text-xs font-medium text-neutral-100 hover:bg-white/10 transition-colors cursor-pointer"
          >
            {roundedSize}
          </button>
          <button
            type="button"
            title="Aumenta dimensione"
            aria-label="Aumenta dimensione testo"
            disabled={roundedSize >= MAX_NOTE_FONT_SIZE}
            onClick={() =>
              onResizeTo(Math.min(MAX_NOTE_FONT_SIZE, roundedSize + getFontSizeStep(roundedSize, 1)))
            }
            className="flex items-center justify-center w-10 h-10 sm:w-8 sm:h-8 rounded-xl text-neutral-200 hover:bg-white/10 hover:text-white disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
          </button>
        </div>

        <div className="hidden sm:block w-px h-5 bg-white/10 mx-0.5 shrink-0" aria-hidden="true" />

        <div
          role="group"
          aria-label="Rotazione testo"
          className="flex items-center gap-0.5"
        >
          <button
            type="button"
            title="Ruota -15°"
            aria-label="Ruota nota -15 gradi"
            onClick={() => onRotateBy(-Math.PI / 12)}
            className="flex items-center justify-center w-10 h-10 sm:w-8 sm:h-8 rounded-xl text-neutral-200 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
          </button>
          <button
            type="button"
            title="Ruota +15°"
            aria-label="Ruota nota +15 gradi"
            onClick={() => onRotateBy(Math.PI / 12)}
            className="flex items-center justify-center w-10 h-10 sm:w-8 sm:h-8 rounded-xl text-neutral-200 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
          >
            <RotateCw className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
          </button>
          <AngleBadgeControl
            angleDeg={noteDeg}
            onSetAngleDeg={onSetAngleDeg}
            ariaLabelPrefix="Angolo nota"
          />
        </div>
      </div>

      {/* Desktop actions */}
      <div className="hidden sm:flex items-center gap-0.5">
        <div className="w-px h-5 bg-white/10 mx-0.5 shrink-0" aria-hidden="true" />
        <button
          type="button"
          onClick={onEdit}
          className="flex items-center gap-1.5 h-8 px-2.5 rounded-xl text-amber-300 hover:bg-amber-500/15 font-medium transition-colors whitespace-nowrap cursor-pointer"
        >
          <Pencil className="w-3.5 h-3.5" />
          Modifica
        </button>
        <button
          type="button"
          title="Duplica (Ctrl+D)"
          aria-label="Duplica"
          onClick={onDuplicate}
          className="flex items-center justify-center w-8 h-8 rounded-xl text-neutral-200 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
        >
          <Copy className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="Elimina"
          aria-label="Elimina"
          onClick={onDelete}
          className="flex items-center justify-center w-8 h-8 rounded-xl text-neutral-300 hover:text-rose-300 hover:bg-rose-500/15 transition-colors cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
        <div className="w-px h-5 bg-white/10 mx-0.5 shrink-0" aria-hidden="true" />
        <button
          type="button"
          aria-label="Deseleziona nota"
          title="Deseleziona"
          onClick={onClear}
          className="flex items-center justify-center w-8 h-8 rounded-xl text-neutral-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
