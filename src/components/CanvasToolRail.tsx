import React from 'react';
import {
  BookOpen,
  Circle,
  Eraser,
  Hand,
  Highlighter,
  Lasso,
  Minus,
  MousePointer2,
  MoveUpRight,
  PenTool,
  Square,
  Type,
} from 'lucide-react';
import type { CanvasTool, EraserMode, SelectMode } from '../engine/types';

interface CanvasToolRailProps {
  tool: CanvasTool;
  setTool: (tool: CanvasTool) => void;
  selectMode: SelectMode;
  setSelectMode: (mode: SelectMode) => void;
  eraserMode?: EraserMode;
  notebookTitle?: string;
  onOpenNotebooks?: () => void;
}

const PRIMARY_TOOLS = [
  { id: 'pen', label: 'Penna (P)', icon: PenTool },
  { id: 'highlighter', label: 'Evidenziatore (H)', icon: Highlighter },
  { id: 'text', label: 'Testo rapido (T)', icon: Type },
  { id: 'eraser', label: 'Gomma (E · Shift+E cambia modo)', icon: Eraser },
] as const;

const SHAPE_TOOLS = [
  { id: 'line', label: 'Linea (L · Maiusc vincola angolo)', icon: Minus },
  { id: 'arrow', label: 'Freccia (A · Maiusc vincola angolo)', icon: MoveUpRight },
  { id: 'rect', label: 'Rettangolo (R · Maiusc quadrato)', icon: Square },
  { id: 'ellipse', label: 'Cerchio / Ellisse (C · Maiusc cerchio)', icon: Circle },
] as const;

export const CanvasToolRail: React.FC<CanvasToolRailProps> = ({
  tool,
  setTool,
  selectMode,
  setSelectMode,
  eraserMode = 'stroke',
  notebookTitle,
  onOpenNotebooks,
}) => {
  const isRectSelect = tool === 'select' && selectMode === 'rect';
  const isLassoSelect = tool === 'select' && selectMode === 'lasso';

  const btnClass = (active: boolean) =>
    `relative w-11 h-11 sm:w-9 sm:h-9 shrink-0 flex items-center justify-center rounded-xl sm:rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
      active
        ? 'bg-amber-500 text-neutral-950 shadow-sm'
        : 'text-neutral-400 hover:text-white hover:bg-neutral-800/80'
    }`;

  return (
    <aside
      aria-label="Strumenti di disegno"
      className="flex flex-row sm:flex-col items-center gap-1 sm:gap-1.5 px-2 sm:px-1.5 py-1.5 sm:py-3 bg-neutral-900/90 backdrop-blur-md border-t sm:border-t-0 sm:border-r border-white/10 shrink-0 overflow-x-auto sm:overflow-x-visible sm:overflow-y-auto"
    >
      {/* Mobile-first pinned Notebooks shortcut on the far left of bottom thumb dock */}
      {onOpenNotebooks && (
        <>
          <button
            type="button"
            title={notebookTitle ? `Quaderni (${notebookTitle})` : 'Quaderni e pagine'}
            aria-label="Apri quaderni e pagine"
            onClick={onOpenNotebooks}
            className="sm:hidden w-11 h-11 shrink-0 flex items-center justify-center rounded-xl text-amber-400 bg-amber-500/10 hover:bg-amber-500/20 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            <BookOpen className="w-4 h-4" />
          </button>
          <div className="sm:hidden w-px h-6 bg-neutral-800 mx-0.5 shrink-0" />
        </>
      )}

      {PRIMARY_TOOLS.map((item) => {
        const Icon = item.icon;
        const active = tool === item.id;
        const isEraser = item.id === 'eraser';
        const title = isEraser
          ? eraserMode === 'precision'
            ? 'Gomma normale / precisa (E · Shift+E passa a tratto intero)'
            : 'Gomma tratti interi (E · Shift+E passa a gomma normale)'
          : item.label;
        return (
          <button
            key={item.id}
            type="button"
            title={title}
            aria-label={isEraser ? (eraserMode === 'precision' ? 'Gomma normale (E)' : 'Gomma tratti (E)') : item.label}
            aria-pressed={active}
            onClick={() => setTool(item.id)}
            className={btnClass(active)}
          >
            <Icon className="w-4 h-4" />
            {isEraser && eraserMode === 'precision' && (
              <span
                aria-hidden="true"
                className={`absolute bottom-1 right-1 w-1.5 h-1.5 rounded-full ${
                  active ? 'bg-neutral-950' : 'bg-amber-400'
                }`}
              />
            )}
          </button>
        );
      })}

      {/* Rectangular selection vs Freehand Lasso selection */}
      <button
        type="button"
        title="Selezione rettangolare (V)"
        aria-label="Selezione (V)"
        aria-pressed={isRectSelect}
        onClick={() => {
          setSelectMode('rect');
          setTool('select');
        }}
        className={btnClass(isRectSelect)}
      >
        <MousePointer2 className="w-4 h-4" />
      </button>

      <button
        type="button"
        title="Selezione a lazzo libero (Shift+V)"
        aria-label="Selezione a lazzo"
        aria-pressed={isLassoSelect}
        onClick={() => {
          setSelectMode('lasso');
          setTool('select');
        }}
        className={btnClass(isLassoSelect)}
      >
        <Lasso className="w-4 h-4" />
      </button>

      <div className="w-px h-6 sm:w-6 sm:h-px bg-neutral-800 mx-0.5 sm:mx-0 sm:my-1 shrink-0" />

      {SHAPE_TOOLS.map((item) => {
        const Icon = item.icon;
        const active = tool === item.id;
        return (
          <button
            key={item.id}
            type="button"
            title={item.label}
            aria-label={item.label}
            aria-pressed={active}
            onClick={() => setTool(item.id)}
            className={btnClass(active)}
          >
            <Icon className="w-4 h-4" />
          </button>
        );
      })}

      <div className="w-px h-6 sm:w-6 sm:h-px bg-neutral-800 mx-0.5 sm:mx-0 sm:my-1 shrink-0" />

      <button
        type="button"
        title="Sposta foglio (Spazio)"
        aria-label="Sposta foglio"
        aria-pressed={tool === 'pan'}
        onClick={() => setTool('pan')}
        className={btnClass(tool === 'pan')}
      >
        <Hand className="w-4 h-4" />
      </button>

      {onOpenNotebooks && (
        <div className="hidden sm:flex flex-col items-center mt-auto w-full gap-1.5 pt-2">
          <div className="w-6 h-px bg-neutral-800" />
          <button
            type="button"
            title={notebookTitle ? `Quaderni (${notebookTitle})` : 'Quaderni e pagine'}
            aria-label="Apri quaderni e pagine"
            onClick={onOpenNotebooks}
            className="w-9 h-9 flex items-center justify-center rounded-lg text-neutral-400 hover:text-amber-300 hover:bg-neutral-800 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            <BookOpen className="w-4 h-4" />
          </button>
        </div>
      )}
    </aside>
  );
};
