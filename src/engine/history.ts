import type { CanvasStroke, HistoryAction, StrokePoint } from './types';

export const MAX_HISTORY_ACTIONS = 150;

export class HistoryStack {
  private undoStack: HistoryAction[] = [];
  private redoStack: HistoryAction[] = [];

  push(action: HistoryAction): void {
    this.undoStack.push(action);
    if (this.undoStack.length > MAX_HISTORY_ACTIONS) {
      this.undoStack.splice(0, this.undoStack.length - MAX_HISTORY_ACTIONS);
    }
    this.redoStack = [];
  }

  popUndo(): HistoryAction | null {
    const action = this.undoStack.pop();
    if (!action) return null;
    this.redoStack.push(action);
    return action;
  }

  popRedo(): HistoryAction | null {
    const action = this.redoStack.pop();
    if (!action) return null;
    this.undoStack.push(action);
    return action;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  updateBeautifyClusterPoints(
    clusterId: number,
    updatedById: Map<number, StrokePoint[]>,
    spawnedStrokes?: CanvasStroke[],
  ): void {
    const patchStack = (stack: HistoryAction[]) => {
      for (let i = stack.length - 1; i >= 0; i--) {
        const action = stack[i];
        if (action.type === 'beautify_cluster' && action.clusterId === clusterId) {
          for (const ch of action.changes) {
            const nextPts = updatedById.get(ch.id);
            if (nextPts) ch.beautifiedPoints = nextPts;
          }
          if (spawnedStrokes !== undefined) {
            action.spawnedStrokes = spawnedStrokes;
          }
        }
      }
    };
    patchStack(this.undoStack);
    patchStack(this.redoStack);
  }

  counts(): { undo: number; redo: number } {
    return { undo: this.undoStack.length, redo: this.redoStack.length };
  }
}

/**
 * Given a set of stroke IDs being deleted/erased, expands the deletion list to
 * include hidden (`displayPoints.length === 0`) sibling raw strokes from any
 * cluster that will have zero active visible strokes remaining.
 */
export function collectOrphanedHiddenClusterStrokeIds(
  strokes: readonly CanvasStroke[],
  deletingIds: Iterable<number>,
): number[] {
  const deleteSet = new Set<number>(deletingIds);
  if (deleteSet.size === 0) return [];

  const affectedClusters = new Set<number>();
  for (const s of strokes) {
    if (deleteSet.has(s.id) && s.clusterId !== undefined) {
      affectedClusters.add(s.clusterId);
    }
  }
  if (affectedClusters.size === 0) return Array.from(deleteSet);

  const clustersWithVisibleRemaining = new Set<number>();
  for (const s of strokes) {
    if (
      s.clusterId !== undefined &&
      affectedClusters.has(s.clusterId) &&
      !s.deleted &&
      !deleteSet.has(s.id) &&
      s.displayPoints.length > 0
    ) {
      clustersWithVisibleRemaining.add(s.clusterId);
    }
  }

  for (const s of strokes) {
    if (
      s.clusterId !== undefined &&
      affectedClusters.has(s.clusterId) &&
      !clustersWithVisibleRemaining.has(s.clusterId) &&
      !s.deleted &&
      s.displayPoints.length === 0
    ) {
      deleteSet.add(s.id);
    }
  }

  return Array.from(deleteSet);
}

