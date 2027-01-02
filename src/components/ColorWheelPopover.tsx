import { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { StrokeLineStyle } from '../engine/types';

export interface ColorSwatchOption {
  label: string;
  value: string;
}

export const XOURNAL_PEN_PRESETS_DARK: ColorSwatchOption[] = [
  { label: 'Bianco Gesso', value: '#f4f4f5' },
  { label: 'Grigio Perla', value: '#a1a1aa' },
  { label: 'Giallo Caldo', value: '#fde047' },
  { label: 'Ambra', value: '#f59e0b' },
  { label: 'Arancione', value: '#fb923c' },
  { label: 'Corallo', value: '#fb7185' },
  { label: 'Rosso', value: '#ef4444' },
  { label: 'Rosa', value: '#f472b6' },
  { label: 'Lavanda', value: '#c084fc' },
  { label: 'Blu Cielo', value: '#60a5fa' },
  { label: 'Ciano', value: '#38bdf8' },
  { label: 'Verde Menta', value: '#4ade80' },
];

export const XOURNAL_PEN_PRESETS_LIGHT: ColorSwatchOption[] = [
  { label: 'Nero Inchiostro', value: '#18181b' },
  { label: 'Grigio Grafite', value: '#52525b' },
  { label: 'Seppia', value: '#92400e' },
  { label: 'Bordeaux', value: '#9f1239' },
  { label: 'Rosso', value: '#dc2626' },
  { label: 'Arancione', value: '#ea580c' },
  { label: 'Ocra', value: '#b45309' },
  { label: 'Verde Bosco', value: '#15803d' },
  { label: 'Ottanio', value: '#0f766e' },
  { label: 'Blu Stilografica', value: '#1d4ed8' },
  { label: 'Indaco', value: '#4338ca' },
  { label: 'Viola', value: '#7e22ce' },
];

export const XOURNAL_HIGHLIGHTER_PRESETS: ColorSwatchOption[] = [
  { label: 'Giallo Fluo', value: '#fde047' },
  { label: 'Ambra Chiaro', value: '#fcd34d' },
  { label: 'Lime', value: '#bef264' },
  { label: 'Verde Menta', value: '#6ee7b7' },
  { label: 'Ciano', value: '#67e8f9' },
  { label: 'Azzurro', value: '#93c5fd' },
  { label: 'Lavanda', value: '#d8b4fe' },
  { label: 'Rosa Pastel', value: '#f9a8d4' },
];

export const HIGHLIGHTER_WIDTH_OPTIONS = [
  { label: 'S', title: 'Evidenziatore sottile', w: 14 },
  { label: 'M', title: 'Evidenziatore medio', w: 22 },
  { label: 'L', title: 'Evidenziatore largo', w: 30 },
  { label: 'XL', title: 'Evidenziatore extra largo', w: 40 },
];

const LINE_STYLE_OPTIONS: Array<{ id: StrokeLineStyle; label: string }> = [
  { id: 'solid', label: 'Continua' },
  { id: 'dashed', label: 'Tratteggiata' },
  { id: 'dotted', label: 'Punteggiata' },
];

function hslToHex(h: number, s: number, l: number): string {
  const hh = ((h % 360) + 360) % 360;
  const ss = Math.max(0, Math.min(1, s));
  const ll = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * ll - 1)) * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = ll - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hh < 60) { r = c; g = x; }
  else if (hh < 120) { r = x; g = c; }
  else if (hh < 180) { g = c; b = x; }
  else if (hh < 240) { g = x; b = c; }
  else if (hh < 300) { r = x; b = c; }
  else { r = c; b = x; }
  const toHex = (n: number) => Math.round((n + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean.split('').map((c) => c + c).join('')
      : clean.length === 6
        ? clean
        : 'ffffff';
  const num = Number.parseInt(full, 16);
  const r = ((num >> 16) & 255) / 255;
  const g = ((num >> 8) & 255) / 255;
  const b = (num & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  if (d === 0) return { h: 0, s: 0, l };
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return { h, s, l };
}

function normalizeHex(raw: string): string | null {
  const v = raw.trim().startsWith('#') ? raw.trim() : `#${raw.trim()}`;
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(v)) {
    const [, r, g, b] = v.toLowerCase();
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return null;
}

interface ColorWheelPopoverProps {
  isHighlighter: boolean;
  isDarkBg: boolean;
  activeColor: string;
  recentColors: string[];
  highlighterWidth: number;
  highlighterOpacity: number;
  penLineStyle: StrokeLineStyle;
  onSelectColor: (hex: string, remember?: boolean, recordUndo?: boolean) => void;
  onHighlighterWidthChange: (w: number) => void;
  onHighlighterOpacityChange: (op: number) => void;
  onPenLineStyleChange: (style: StrokeLineStyle) => void;
  onClose: () => void;
}

const WHEEL_SIZE = 156;
const WHEEL_RADIUS = WHEEL_SIZE / 2;

export function ColorWheelPopover({
  isHighlighter,
  isDarkBg,
  activeColor,
  recentColors,
  highlighterWidth,
  highlighterOpacity,
  penLineStyle,
  onSelectColor,
  onHighlighterWidthChange,
  onHighlighterOpacityChange,
  onPenLineStyleChange,
  onClose,
}: ColorWheelPopoverProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const wheelCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);
  const initHsl = hexToHsl(activeColor);
  const [hue, setHue] = useState(initHsl.h);
  const [sat, setSat] = useState(initHsl.s);
  const [light, setLight] = useState(initHsl.l);
  const [hexDraft, setHexDraft] = useState(activeColor.toLowerCase());

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = dialogRef.current;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && container) {
        const focusable = Array.from(
          container.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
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
    window.addEventListener('keydown', onKey);
    const raf = window.requestAnimationFrame(() => {
      const target =
        container?.querySelector<HTMLElement>('input[type="text"], [data-color-preset]') ??
        container?.querySelector<HTMLElement>('button, input');
      target?.focus();
    });
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
      if (prev?.isConnected && typeof prev.focus === 'function') prev.focus();
    };
  }, []);

  useEffect(() => {
    const next = hexToHsl(activeColor);
    setHue(next.h);
    setSat(next.s);
    setLight(next.l);
    setHexDraft((cur) =>
      normalizeHex(cur) === activeColor.toLowerCase() ? cur : activeColor.toLowerCase(),
    );
  }, [activeColor]);

  // Draw crisp HSL hue/saturation wheel once at L=0.5; lightness is composited on the GPU via CSS overlays
  useEffect(() => {
    const canvas = wheelCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = ctx.createImageData(WHEEL_SIZE, WHEEL_SIZE);
    const data = img.data;
    const l = 0.5;

    for (let y = 0; y < WHEEL_SIZE; y++) {
      for (let x = 0; x < WHEEL_SIZE; x++) {
        const dx = x - WHEEL_RADIUS;
        const dy = y - WHEEL_RADIUS;
        const dist = Math.hypot(dx, dy);
        const idx = (y * WHEEL_SIZE + x) * 4;
        if (dist > WHEEL_RADIUS) {
          data[idx + 3] = 0;
          continue;
        }
        const s = Math.min(1, dist / WHEEL_RADIUS);
        const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
        const h = (angle + 360) % 360;
        const c = (1 - Math.abs(2 * l - 1)) * s;
        const xx = c * (1 - Math.abs(((h / 60) % 2) - 1));
        const m = l - c / 2;
        let r = 0;
        let g = 0;
        let b = 0;
        if (h < 60) { r = c; g = xx; }
        else if (h < 120) { r = xx; g = c; }
        else if (h < 180) { g = c; b = xx; }
        else if (h < 240) { g = xx; b = c; }
        else if (h < 300) { r = xx; b = c; }
        else { r = c; b = xx; }
        const edgeAlpha = dist > WHEEL_RADIUS - 1.5 ? Math.max(0, (WHEEL_RADIUS - dist) / 1.5) : 1;
        data[idx] = Math.round((r + m) * 255);
        data[idx + 1] = Math.round((g + m) * 255);
        data[idx + 2] = Math.round((b + m) * 255);
        data[idx + 3] = Math.round(edgeAlpha * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  }, []);

  const pickAtEvent = useCallback(
    (clientX: number, clientY: number, remember = false) => {
      const canvas = wheelCanvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const dx = clientX - (rect.left + rect.width / 2);
      const dy = clientY - (rect.top + rect.height / 2);
      const maxR = rect.width / 2;
      const dist = Math.min(maxR, Math.hypot(dx, dy));
      const h = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
      const s = Math.min(1, dist / Math.max(maxR, 1));
      setHue(h);
      setSat(s);
      const hex = hslToHex(h, s, light);
      setHexDraft(hex);
      onSelectColor(hex, remember, remember);
    },
    [light, onSelectColor],
  );

  const presets = isHighlighter
    ? XOURNAL_HIGHLIGHTER_PRESETS
    : isDarkBg
      ? XOURNAL_PEN_PRESETS_DARK
      : XOURNAL_PEN_PRESETS_LIGHT;

  const knobRad = (hue * Math.PI) / 180;
  const knobX = WHEEL_RADIUS + Math.cos(knobRad) * sat * (WHEEL_RADIUS - 4);
  const knobY = WHEEL_RADIUS + Math.sin(knobRad) * sat * (WHEEL_RADIUS - 4);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={isHighlighter ? 'Colori e opzioni evidenziatore' : 'Ruota colori e stile tratto'}
      className="fixed sm:absolute left-3 right-3 sm:left-auto sm:right-0 top-[calc(env(safe-area-inset-top,0px)+104px)] sm:top-full sm:mt-2 mx-auto sm:mx-0 w-auto max-w-[296px] sm:w-[264px] max-h-[calc(100dvh-216px)] sm:max-h-[calc(100vh-140px)] overflow-y-auto rounded-2xl border border-white/10 bg-neutral-900/90 backdrop-blur-md shadow-2xl p-3.5 z-50 text-xs text-neutral-200"
    >
      <div className="flex items-center justify-between mb-2.5">
        <span className="font-semibold text-neutral-100">
          {isHighlighter ? 'Evidenziatore · Colori' : 'Ruota colori'}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Chiudi selettore colori"
          className="p-1.5 rounded-xl text-neutral-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Interactive HSL Color Wheel */}
      <div className="flex flex-col items-center gap-2.5 mb-3">
        <div
          className="relative select-none touch-none"
          style={{ width: WHEEL_SIZE, height: WHEEL_SIZE }}
        >
          <canvas
            ref={wheelCanvasRef}
            width={WHEEL_SIZE}
            height={WHEEL_SIZE}
            tabIndex={0}
            aria-label="Selettore ruota colori HSL"
            onKeyDown={(e) => {
              let nextH = hue;
              let nextS = sat;
              const stepH = e.shiftKey ? 15 : 5;
              const stepS = e.shiftKey ? 0.15 : 0.05;
              if (e.key === 'ArrowLeft') nextH = (hue - stepH + 360) % 360;
              else if (e.key === 'ArrowRight') nextH = (hue + stepH) % 360;
              else if (e.key === 'ArrowUp') nextS = Math.min(1, sat + stepS);
              else if (e.key === 'ArrowDown') nextS = Math.max(0, sat - stepS);
              else return;
              e.preventDefault();
              setHue(nextH);
              setSat(nextS);
              const hex = hslToHex(nextH, nextS, light);
              setHexDraft(hex);
              onSelectColor(hex, true, true);
            }}
            onPointerDown={(e) => {
              draggingRef.current = true;
              e.currentTarget.setPointerCapture(e.pointerId);
              pickAtEvent(e.clientX, e.clientY, false);
            }}
            onPointerMove={(e) => {
              if (!draggingRef.current) return;
              pickAtEvent(e.clientX, e.clientY, false);
            }}
            onPointerUp={(e) => {
              if (draggingRef.current) {
                pickAtEvent(e.clientX, e.clientY, true);
              }
              draggingRef.current = false;
            }}
            onPointerCancel={() => {
              draggingRef.current = false;
            }}
            className="w-full h-full rounded-full cursor-crosshair shadow-inner ring-1 ring-neutral-700/80 focus:outline-none focus:ring-2 focus:ring-amber-400"
          />
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-full"
            style={{
              backgroundColor: light >= 0.5 ? '#ffffff' : '#000000',
              opacity: Math.min(0.92, Math.abs(light - 0.5) * 2),
            }}
          />
          <div
            aria-hidden
            className="pointer-events-none absolute w-4 h-4 rounded-full border-2 border-white shadow-md -translate-x-1/2 -translate-y-1/2"
            style={{
              left: knobX,
              top: knobY,
              backgroundColor: activeColor,
            }}
          />
        </div>

        {/* Lightness Slider */}
        <label className="w-full flex flex-col gap-1">
          <div className="flex items-center justify-between text-[11px] text-neutral-400">
            <span>Luminosità</span>
            <span>{Math.round(light * 100)}%</span>
          </div>
          <input
            type="range"
            min={10}
            max={95}
            step={1}
            value={Math.round(light * 100)}
            onChange={(e) => {
              const nextL = Number(e.target.value) / 100;
              setLight(nextL);
              const hex = hslToHex(hue, sat, nextL);
              setHexDraft(hex);
              onSelectColor(hex, false, false);
            }}
            onPointerUp={(e) => {
              const nextL = Number((e.currentTarget as HTMLInputElement).value) / 100;
              onSelectColor(hslToHex(hue, sat, nextL), true, true);
            }}
            onKeyUp={(e) => {
              if (
                e.key === 'ArrowLeft' ||
                e.key === 'ArrowRight' ||
                e.key === 'ArrowUp' ||
                e.key === 'ArrowDown' ||
                e.key === 'Home' ||
                e.key === 'End' ||
                e.key === 'Enter'
              ) {
                const nextL = Number((e.currentTarget as HTMLInputElement).value) / 100;
                onSelectColor(hslToHex(hue, sat, nextL), true, true);
              }
            }}
            className="w-full h-2.5 rounded-full appearance-none cursor-pointer accent-amber-400 border border-neutral-700"
            style={{
              background: `linear-gradient(to right, ${hslToHex(hue, sat, 0.1)}, ${hslToHex(hue, sat, 0.5)}, ${hslToHex(hue, sat, 0.95)})`,
            }}
          />
        </label>

        {/* Hex input + live preview */}
        <form
          className="w-full flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const parsed = normalizeHex(hexDraft);
            if (parsed) {
              setHexDraft(parsed);
              onSelectColor(parsed, true, true);
            } else {
              setHexDraft(activeColor.toLowerCase());
            }
          }}
        >
          <span
            className="w-6 h-6 rounded-md border border-neutral-700 shrink-0"
            style={{ backgroundColor: activeColor }}
          />
          <input
            type="text"
            aria-label="Codice colore esadecimale"
            value={hexDraft}
            onChange={(e) => {
              const v = e.target.value;
              setHexDraft(v);
              const parsed = normalizeHex(v);
              if (parsed) onSelectColor(parsed, false, false);
            }}
            onBlur={() => {
              const parsed = normalizeHex(hexDraft);
              if (parsed) onSelectColor(parsed, true, true);
              setHexDraft(parsed ?? activeColor.toLowerCase());
            }}
            className="flex-1 min-w-0 px-2 py-1 rounded-md border border-neutral-800 bg-neutral-900 font-mono text-[11px] text-neutral-100 focus:outline-none focus:border-amber-400"
          />
        </form>
      </div>

      {/* Xournal++ Preset Palette */}
      <div className="mb-3">
        <div className="text-[11px] text-neutral-400 mb-1.5">Tavolozza rapida</div>
        <div className={`grid gap-1.5 ${isHighlighter ? 'grid-cols-4' : 'grid-cols-6'}`}>
          {presets.map((sw) => {
            const active = activeColor.toLowerCase() === sw.value.toLowerCase();
            return (
              <button
                key={sw.value}
                type="button"
                title={sw.label}
                aria-label={`Colore ${sw.label}`}
                data-color-preset="true"
                onClick={() => onSelectColor(sw.value, false, true)}
                className={`${isHighlighter ? 'w-full h-7' : 'w-7 h-7'} rounded-lg border transition-transform cursor-pointer ${
                  active
                    ? 'scale-105 ring-2 ring-amber-400 border-white'
                    : 'border-neutral-700/80 hover:scale-105'
                }`}
                style={{ backgroundColor: sw.value }}
              />
            );
          })}
        </div>
      </div>

      {/* Recent Custom Colors */}
      {recentColors.length > 0 && (
        <div className="mb-3">
          <div className="text-[11px] text-neutral-400 mb-1.5">Recenti</div>
          <div className="flex items-center gap-1.5">
            {recentColors.map((hex) => (
              <button
                key={hex}
                type="button"
                title={hex}
                aria-label={`Colore recente ${hex}`}
                onClick={() => onSelectColor(hex, false, true)}
                className={`w-6 h-6 rounded-md border cursor-pointer ${
                  activeColor.toLowerCase() === hex.toLowerCase()
                    ? 'ring-2 ring-amber-400 border-white'
                    : 'border-neutral-700'
                }`}
                style={{ backgroundColor: hex }}
              />
            ))}
          </div>
        </div>
      )}

      {/* Tool-specific Xournal++ options */}
      {isHighlighter ? (
        <div className="pt-2.5 border-t border-white/10 space-y-2.5">
          <label className="block">
            <div className="flex items-center justify-between text-[11px] text-neutral-400 mb-1">
              <span>Opacità evidenziatore</span>
              <span>{Math.round(highlighterOpacity * 100)}%</span>
            </div>
            <input
              type="range"
              min={18}
              max={65}
              step={1}
              value={Math.round(highlighterOpacity * 100)}
              onChange={(e) => onHighlighterOpacityChange(Number(e.target.value) / 100)}
              className="w-full h-1.5 rounded-full appearance-none cursor-pointer bg-neutral-800 accent-amber-400"
            />
          </label>
          <div>
            <div className="text-[11px] text-neutral-400 mb-1">Larghezza evidenziatore</div>
            <div className="grid grid-cols-4 gap-1">
              {HIGHLIGHTER_WIDTH_OPTIONS.map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => onHighlighterWidthChange(opt.w)}
                  className={`py-1 rounded-md border text-[11px] font-medium cursor-pointer transition-colors ${
                    highlighterWidth === opt.w
                      ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                      : 'border-neutral-800 bg-neutral-900 text-neutral-400 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <p className="text-[10.5px] text-neutral-500">
            Tieni <span className="text-neutral-300 font-medium">Maiusc</span> mentre evidenzii per tracciare righe dritte.
          </p>
        </div>
      ) : (
        <div className="pt-2.5 border-t border-white/10">
          <div className="text-[11px] text-neutral-400 mb-1.5">Stile tratto</div>
          <div className="grid grid-cols-3 gap-1.5">
            {LINE_STYLE_OPTIONS.map((opt) => {
              const active = penLineStyle === opt.id;
              const borderStyleClass =
                opt.id === 'dashed'
                  ? 'border-dashed'
                  : opt.id === 'dotted'
                    ? 'border-dotted'
                    : 'border-solid';
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onPenLineStyleChange(opt.id)}
                  className={`flex flex-col items-center gap-1.5 py-2 px-1 rounded-xl border text-[11px] font-medium cursor-pointer transition-colors ${
                    active
                      ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                      : 'border-neutral-800 bg-neutral-900 text-neutral-400 hover:text-white'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`w-10 border-t-2 ${borderStyleClass} ${
                      active ? 'border-amber-300' : 'border-neutral-300/80'
                    }`}
                  />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
