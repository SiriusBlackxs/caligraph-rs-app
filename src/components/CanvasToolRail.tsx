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

  return (
    <aside
      aria-label="Strumenti Xournal++"
      className="flex flex-col items-center gap-1.5 px-1.5 py-3 bg-neutral-900/90 border-r border-neutral-800 shrink-0"
    >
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
            className={`relative w-9 h-9 flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
              active
                ? 'bg-amber-500 text-neutral-950'
                : 'text-neutral-400 hover:text-white hover:bg-neutral-800'
            }`}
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
        className={`w-9 h-9 flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
          isRectSelect
            ? 'bg-amber-500 text-neutral-950'
            : 'text-neutral-400 hover:text-white hover:bg-neutral-800'
        }`}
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
        className={`w-9 h-9 flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
          isLassoSelect
            ? 'bg-amber-500 text-neutral-950'
            : 'text-neutral-400 hover:text-white hover:bg-neutral-800'
        }`}
      >
        <Lasso className="w-4 h-4" />
      </button>

      <div className="w-6 h-px bg-neutral-800 my-1" />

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
            className={`w-9 h-9 flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
              active
                ? 'bg-amber-500 text-neutral-950'
                : 'text-neutral-400 hover:text-white hover:bg-neutral-800'
            }`}
          >
            <Icon className="w-4 h-4" />
          </button>
        );
      })}

      <div className="w-6 h-px bg-neutral-800 my-1" />

      <button
        type="button"
        title="Sposta foglio (Spazio)"
        aria-label="Sposta foglio"
        aria-pressed={tool === 'pan'}
        onClick={() => setTool('pan')}
        className={`w-9 h-9 flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
          tool === 'pan'
            ? 'bg-amber-500 text-neutral-950'
            : 'text-neutral-400 hover:text-white hover:bg-neutral-800'
        }`}
      >
        <Hand className="w-4 h-4" />
      </button>

      {onOpenNotebooks && (
        <>
          <div className="flex-1" />
          <div className="w-6 h-px bg-neutral-800 my-1" />
          <button
            type="button"
            title={notebookTitle ? `Quaderni (${notebookTitle})` : 'Quaderni e pagine'}
            aria-label="Apri quaderni e pagine"
            onClick={onOpenNotebooks}
            className="w-9 h-9 flex items-center justify-center rounded-lg text-neutral-400 hover:text-amber-300 hover:bg-neutral-800 transition-colors cursor-pointer"
          >
            <BookOpen className="w-4 h-4" />
          </button>
        </>
      )}
    </aside>
  );
};
