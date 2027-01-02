export interface PinchSnapshot {
  dist: number;
  midX: number;
  midY: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export const MIN_PINCH_ZOOM = 0.25;
export const MAX_PINCH_ZOOM = 4.0;
export const PALM_REJECTION_WINDOW_MS = 300;
export const HIGHLIGHTER_SNAP_RATIO = 0.45;

/**
 * Computes distance and midpoint for a two-finger touch gesture.
 */
export function computePinchSnapshot(p0: Point2D, p1: Point2D): PinchSnapshot {
  return {
    dist: Math.max(1, Math.hypot(p1.x - p0.x, p1.y - p0.y)),
    midX: (p0.x + p1.x) * 0.5,
    midY: (p0.y + p1.y) * 0.5,
  };
}

/**
 * Applies a two-finger pinch-to-zoom/pan update while keeping the world point
 * under the previous finger midpoint anchored under the new finger midpoint.
 */
export function computePinchCameraUpdate(
  prev: PinchSnapshot,
  next: PinchSnapshot,
  rectLeft: number,
  rectTop: number,
  rectWidth: number,
  rectHeight: number,
  prevZoom: number,
  prevPan: Point2D,
): { zoom: number; pan: Point2D } {
  const cx = rectWidth * 0.5;
  const cy = rectHeight * 0.5;
  const prevMidOffsetX = prev.midX - rectLeft - cx;
  const prevMidOffsetY = prev.midY - rectTop - cy;
  const newMidOffsetX = next.midX - rectLeft - cx;
  const newMidOffsetY = next.midY - rectTop - cy;
  const safePrevZoom = Math.max(MIN_PINCH_ZOOM, Math.min(MAX_PINCH_ZOOM, prevZoom));
  const nextZoom = Math.min(
    Math.max(safePrevZoom * (next.dist / Math.max(1, prev.dist)), MIN_PINCH_ZOOM),
    MAX_PINCH_ZOOM,
  );
  const scale = nextZoom / safePrevZoom;
  return {
    zoom: nextZoom,
    pan: {
      x: newMidOffsetX - (prevMidOffsetX - prevPan.x) * scale,
      y: newMidOffsetY - (prevMidOffsetY - prevPan.y) * scale,
    },
  };
}

/**
 * Returns true if a touch pointerdown should be ignored as accidental palm contact.
 * A second finger added to an already active single-touch gesture is never rejected
 * so two-finger pinch-to-zoom remains responsive.
 */
export function shouldRejectPalmTouch(
  nowMs: number,
  lastPenActivityMs: number,
  isPenDrawingActive: boolean,
  existingTouchCount: number,
): boolean {
  if (lastPenActivityMs > 0) {
    const dt = nowMs - lastPenActivityMs;
    if (dt >= 0 && dt < PALM_REJECTION_WINDOW_MS) {
      return true;
    }
  }
  return isPenDrawingActive && existingTouchCount === 0;
}

/**
 * Snaps a Shift+highlighter stroke endpoint cleanly to horizontal or vertical
 * when close to either axis; preserves free-angle ruler lines otherwise.
 */
export function snapHighlighterEndpoint(
  origin: Point2D,
  target: Point2D,
  snapRatio = HIGHLIGHTER_SNAP_RATIO,
): Point2D {
  const absDx = Math.abs(target.x - origin.x);
  const absDy = Math.abs(target.y - origin.y);
  return {
    x: absDx < absDy * snapRatio ? origin.x : target.x,
    y: absDy < absDx * snapRatio ? origin.y : target.y,
  };
}
