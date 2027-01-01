import type { CanvasStroke, SmartNote, StrokePoint } from './types';

export type ResizeCorner = 'nw' | 'ne' | 'sw' | 'se';

export interface Bounds2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ResizeHandle {
  corner: ResizeCorner;
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
}

export function getResizeHandles(bounds: Bounds2D, padWorld: number): ResizeHandle[] {
  const x0 = bounds.minX - padWorld;
  const y0 = bounds.minY - padWorld;
  const x1 = bounds.maxX + padWorld;
  const y1 = bounds.maxY + padWorld;
  return [
    { corner: 'nw', x: x0, y: y0, anchorX: x1, anchorY: y1 },
    { corner: 'ne', x: x1, y: y0, anchorX: x0, anchorY: y1 },
    { corner: 'sw', x: x0, y: y1, anchorX: x1, anchorY: y0 },
    { corner: 'se', x: x1, y: y1, anchorX: x0, anchorY: y0 },
  ];
}

export function hitTestResizeHandle(
  bounds: Bounds2D,
  wx: number,
  wy: number,
  padWorld: number,
  hitRadiusWorld: number,
): ResizeHandle | null {
  const handles = getResizeHandles(bounds, padWorld);
  const rSq = hitRadiusWorld * hitRadiusWorld;
  for (const h of handles) {
    const dx = wx - h.x;
    const dy = wy - h.y;
    if (dx * dx + dy * dy <= rSq) {
      return h;
    }
  }
  return null;
}

export function scalePointsFromAnchor(
  points: readonly StrokePoint[],
  anchorX: number,
  anchorY: number,
  scaleX: number,
  scaleY: number,
): StrokePoint[] {
  return points.map((p) => ({
    ...p,
    x: anchorX + (p.x - anchorX) * scaleX,
    y: anchorY + (p.y - anchorY) * scaleY,
  }));
}

export interface RotateHandle {
  x: number;
  y: number;
  stemX: number;
  stemY: number;
  centerX: number;
  centerY: number;
}

export function getRotateHandle(
  bounds: Bounds2D,
  padWorld: number,
  stemWorld: number,
): RotateHandle {
  const centerX = (bounds.minX + bounds.maxX) * 0.5;
  const centerY = (bounds.minY + bounds.maxY) * 0.5;
  const stemY = bounds.minY - padWorld;
  return {
    x: centerX,
    y: stemY - stemWorld,
    stemX: centerX,
    stemY,
    centerX,
    centerY,
  };
}

export function hitTestRotateHandle(
  bounds: Bounds2D,
  wx: number,
  wy: number,
  padWorld: number,
  stemWorld: number,
  hitRadiusWorld: number,
): RotateHandle | null {
  const h = getRotateHandle(bounds, padWorld, stemWorld);
  const dx = wx - h.x;
  const dy = wy - h.y;
  if (dx * dx + dy * dy <= hitRadiusWorld * hitRadiusWorld) {
    return h;
  }
  return null;
}

export function rotatePointsAroundCenter(
  points: readonly StrokePoint[],
  centerX: number,
  centerY: number,
  angleRad: number,
): StrokePoint[] {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  return points.map((p) => {
    const dx = p.x - centerX;
    const dy = p.y - centerY;
    return {
      ...p,
      x: centerX + dx * cos - dy * sin,
      y: centerY + dx * sin + dy * cos,
    };
  });
}

export function snapAngleRad(angleRad: number, stepRad = Math.PI / 12): number {
  if (!Number.isFinite(stepRad) || stepRad <= 0) return angleRad;
  return Math.round(angleRad / stepRad) * stepRad;
}

export function normalizeAngleDeg(angleRad: number): number {
  let deg = Math.round((angleRad * 180) / Math.PI) % 360;
  if (deg > 180) deg -= 360;
  if (deg <= -180) deg += 360;
  return deg === 0 ? 0 : deg;
}

export function cloneStrokesWithOffset(
  strokes: readonly CanvasStroke[],
  offsetX: number,
  offsetY: number,
  allocateId: () => number,
): CanvasStroke[] {
  return strokes.map((s) => {
    const shift = (pts: readonly StrokePoint[]) =>
      pts.map((p) => ({ ...p, x: p.x + offsetX, y: p.y + offsetY }));
    return {
      ...s,
      id: allocateId(),
      rawPoints: shift(s.rawPoints),
      displayPoints: shift(s.displayPoints),
      deleted: false,
      clusterId: undefined,
      autoSpawned: undefined,
      semanticHint: undefined,
    };
  });
}

export function cloneSmartNoteWithOffset(
  note: SmartNote,
  offsetX: number,
  offsetY: number,
  newId: number,
): SmartNote {
  return {
    ...note,
    id: newId,
    clusterId: newId,
    x: note.x + offsetX,
    y: note.y + offsetY,
    sourceStrokeIds: [],
    ...(note.eraseMarks ? { eraseMarks: note.eraseMarks.map((m) => ({ ...m })) } : {}),
  };
}

export interface StrokeTransformSnapshot {
  prevRaw: StrokePoint[];
  prevDisplay: StrokePoint[];
}

export function applyTranslationToStrokes(
  strokes: readonly CanvasStroke[],
  snapshots: ReadonlyMap<number, StrokeTransformSnapshot>,
  dx: number,
  dy: number,
): CanvasStroke[] {
  return strokes.map((s) => {
    const snap = snapshots.get(s.id);
    if (!snap) return s;
    return {
      ...s,
      rawPoints: snap.prevRaw.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
      displayPoints: snap.prevDisplay.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })),
    };
  });
}

export function applyScaleToStrokes(
  strokes: readonly CanvasStroke[],
  snapshots: ReadonlyMap<number, StrokeTransformSnapshot>,
  anchorX: number,
  anchorY: number,
  scaleX: number,
  scaleY: number,
): CanvasStroke[] {
  return strokes.map((s) => {
    const snap = snapshots.get(s.id);
    if (!snap) return s;
    return {
      ...s,
      rawPoints: scalePointsFromAnchor(snap.prevRaw, anchorX, anchorY, scaleX, scaleY),
      displayPoints: scalePointsFromAnchor(snap.prevDisplay, anchorX, anchorY, scaleX, scaleY),
    };
  });
}

export function applyRotationToStrokes(
  strokes: readonly CanvasStroke[],
  snapshots: ReadonlyMap<number, StrokeTransformSnapshot>,
  centerX: number,
  centerY: number,
  angleRad: number,
): CanvasStroke[] {
  return strokes.map((s) => {
    const snap = snapshots.get(s.id);
    if (!snap) return s;
    return {
      ...s,
      rawPoints: rotatePointsAroundCenter(snap.prevRaw, centerX, centerY, angleRad),
      displayPoints: rotatePointsAroundCenter(snap.prevDisplay, centerX, centerY, angleRad),
    };
  });
}

export interface CommitBatcher<T> {
  queue: (value: T) => void;
  flush: () => boolean;
  cancel: () => void;
  hasPending: () => boolean;
}

/**
 * Coalesces high-frequency pointermove updates (drag/resize/rotate) into at most
 * one React commit per frame while supporting immediate flush on pointerup/blur.
 */
export function createCommitBatcher<T>(
  onCommit: (value: T) => void,
  scheduleFrame: (cb: () => void) => number,
  cancelFrame: (id: number) => void,
): CommitBatcher<T> {
  let frameId: number | null = null;
  let pending: T | null = null;
  let hasValue = false;

  const flush = (): boolean => {
    if (frameId !== null) {
      cancelFrame(frameId);
      frameId = null;
    }
    if (!hasValue) return false;
    const value = pending as T;
    pending = null;
    hasValue = false;
    onCommit(value);
    return true;
  };

  const queue = (value: T) => {
    pending = value;
    hasValue = true;
    if (frameId !== null) return;
    frameId = scheduleFrame(() => {
      frameId = null;
      if (!hasValue) return;
      const next = pending as T;
      pending = null;
      hasValue = false;
      onCommit(next);
    });
  };

  const cancel = () => {
    if (frameId !== null) {
      cancelFrame(frameId);
      frameId = null;
    }
    pending = null;
    hasValue = false;
  };

  return {
    queue,
    flush,
    cancel,
    hasPending: () => hasValue,
  };
}

