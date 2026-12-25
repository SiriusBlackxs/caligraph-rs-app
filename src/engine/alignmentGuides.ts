import type { Bounds2D } from './transform';

export interface AlignmentGuide {
  axis: 'x' | 'y';
  pos: number;
  from: number;
  to: number;
  kind: 'center' | 'align';
}

export interface AlignmentResult {
  snapDx: number;
  snapDy: number;
  guides: AlignmentGuide[];
  centeredX: boolean;
  centeredY: boolean;
}

interface SnapCandidate {
  delta: number;
  absDelta: number;
  pos: number;
  from: number;
  to: number;
  kind: 'center' | 'align';
}

/**
 * Computes subtle Xournal++ / design-tool style alignment and page-center snap
 * guides for a moving bounding box relative to the sheet center and other
 * visible items on the page.
 */
export function computeAlignmentGuides(
  movingBounds: Bounds2D,
  otherBounds: ReadonlyArray<Bounds2D>,
  snapThresholdWorld: number,
  pageCenter: { x: number; y: number } = { x: 0, y: 0 },
): AlignmentResult {
  const threshold = Math.max(0.5, snapThresholdWorld);
  const mCx = (movingBounds.minX + movingBounds.maxX) * 0.5;
  const mCy = (movingBounds.minY + movingBounds.maxY) * 0.5;

  let bestX: SnapCandidate | null = null;
  let bestY: SnapCandidate | null = null;

  const considerX = (cand: SnapCandidate) => {
    if (cand.absDelta > threshold) return;
    if (!bestX) {
      bestX = cand;
      return;
    }
    // Prefer center guide on very close ties for intuitive sheet centering
    const bias = cand.kind === 'center' && bestX.kind !== 'center' ? -0.5 : 0;
    const prevBias = bestX.kind === 'center' && cand.kind !== 'center' ? -0.5 : 0;
    if (cand.absDelta + bias < bestX.absDelta + prevBias) {
      bestX = cand;
    }
  };

  const considerY = (cand: SnapCandidate) => {
    if (cand.absDelta > threshold) return;
    if (!bestY) {
      bestY = cand;
      return;
    }
    const bias = cand.kind === 'center' && bestY.kind !== 'center' ? -0.5 : 0;
    const prevBias = bestY.kind === 'center' && cand.kind !== 'center' ? -0.5 : 0;
    if (cand.absDelta + bias < bestY.absDelta + prevBias) {
      bestY = cand;
    }
  };

  // 1. Page center axes (vertical center line x=pageCenter.x, horizontal center line y=pageCenter.y)
  considerX({
    delta: pageCenter.x - mCx,
    absDelta: Math.abs(pageCenter.x - mCx),
    pos: pageCenter.x,
    from: movingBounds.minY,
    to: movingBounds.maxY,
    kind: 'center',
  });

  considerY({
    delta: pageCenter.y - mCy,
    absDelta: Math.abs(pageCenter.y - mCy),
    pos: pageCenter.y,
    from: movingBounds.minX,
    to: movingBounds.maxX,
    kind: 'center',
  });

  // 2. Align edges & centers with other notes / strokes on the sheet
  const xAnchorsMoving = [movingBounds.minX, mCx, movingBounds.maxX];
  const yAnchorsMoving = [movingBounds.minY, mCy, movingBounds.maxY];

  for (const ob of otherBounds) {
    const oCx = (ob.minX + ob.maxX) * 0.5;
    const oCy = (ob.minY + ob.maxY) * 0.5;
    const xAnchorsOther = [ob.minX, oCx, ob.maxX];
    const yAnchorsOther = [ob.minY, oCy, ob.maxY];

    for (const ma of xAnchorsMoving) {
      for (const oa of xAnchorsOther) {
        const delta = oa - ma;
        const absDelta = Math.abs(delta);
        if (absDelta <= threshold) {
          considerX({
            delta,
            absDelta,
            pos: oa,
            from: Math.min(movingBounds.minY, ob.minY) - 16,
            to: Math.max(movingBounds.maxY, ob.maxY) + 16,
            kind: 'align',
          });
        }
      }
    }

    for (const ma of yAnchorsMoving) {
      for (const oa of yAnchorsOther) {
        const delta = oa - ma;
        const absDelta = Math.abs(delta);
        if (absDelta <= threshold) {
          considerY({
            delta,
            absDelta,
            pos: oa,
            from: Math.min(movingBounds.minX, ob.minX) - 16,
            to: Math.max(movingBounds.maxX, ob.maxX) + 16,
            kind: 'align',
          });
        }
      }
    }
  }

  const guides: AlignmentGuide[] = [];
  if (bestX !== null) {
    const bx = bestX as SnapCandidate;
    guides.push({
      axis: 'x',
      pos: bx.pos,
      from: bx.from,
      to: bx.to,
      kind: bx.kind,
    });
  }
  if (bestY !== null) {
    const by = bestY as SnapCandidate;
    guides.push({
      axis: 'y',
      pos: by.pos,
      from: by.from,
      to: by.to,
      kind: by.kind,
    });
  }

  return {
    snapDx: bestX !== null ? (bestX as SnapCandidate).delta : 0,
    snapDy: bestY !== null ? (bestY as SnapCandidate).delta : 0,
    guides,
    centeredX: bestX !== null && (bestX as SnapCandidate).kind === 'center',
    centeredY: bestY !== null && (bestY as SnapCandidate).kind === 'center',
  };
}
