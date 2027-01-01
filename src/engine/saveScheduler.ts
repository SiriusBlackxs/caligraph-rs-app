export interface SaveScheduler<T> {
  schedule: (snapshot: T) => void;
  flush: () => boolean;
  hasPending: () => boolean;
  isSaving: () => boolean;
  hasUncommitted: () => boolean;
  dispose: () => void;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * Coordinates debounced persistence with:
 * - a bounded max-wait ceiling (single timer) so continuous drawing still saves periodically
 * - async commit acknowledgement (failed saves stay dirty and are retried)
 * - an immediate flush hook and uncommitted state check for tab close/hide
 */
export function createSaveScheduler<T>(
  onSave: (snapshot: T) => Promise<boolean> | unknown,
  delayMs = 350,
  setTimer: (fn: () => void, ms: number) => number = (fn, ms) =>
    globalThis.setTimeout(fn, ms) as unknown as number,
  clearTimer: (id: number) => void = (id) =>
    globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
  maxDelayMs = Math.max(delayMs, 1500),
  now: () => number = () => Date.now(),
): SaveScheduler<T> {
  let timerId: number | null = null;
  let pendingSnapshot: T | null = null;
  let firstDirtyAt: number | null = null;
  let dirty = false;
  let inFlight = false;
  let disposed = false;

  const cancel = () => {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
  };

  const restoreFailedSnapshot = (failed: T) => {
    if (disposed) return;
    // Preserve newer edits if schedule() was called while the failed save ran
    if (!dirty || pendingSnapshot === null) {
      pendingSnapshot = failed;
      dirty = true;
      if (firstDirtyAt === null) {
        firstDirtyAt = now();
      }
    }
  };

  const flush = (): boolean => {
    if (disposed || !dirty || pendingSnapshot === null) {
      cancel();
      return false;
    }
    const snapshot = pendingSnapshot;
    dirty = false;
    pendingSnapshot = null;
    firstDirtyAt = null;
    cancel();

    let result: unknown;
    try {
      result = onSave(snapshot);
    } catch {
      restoreFailedSnapshot(snapshot);
      return false;
    }

    if (isPromiseLike(result)) {
      inFlight = true;
      result.then(
        (outcome) => {
          inFlight = false;
          if (outcome === false) {
            restoreFailedSnapshot(snapshot);
          } else if (dirty && pendingSnapshot !== null && timerId === null && !disposed) {
            timerId = setTimer(() => {
              timerId = null;
              flush();
            }, delayMs);
          }
        },
        () => {
          inFlight = false;
          restoreFailedSnapshot(snapshot);
        },
      );
    }
    return true;
  };

  const schedule = (snapshot: T) => {
    if (disposed) return;
    const t = now();
    if (firstDirtyAt === null) {
      firstDirtyAt = t;
    }
    pendingSnapshot = snapshot;
    dirty = true;
    cancel();

    const elapsed = t - firstDirtyAt;
    if (maxDelayMs > 0 && elapsed >= maxDelayMs) {
      flush();
      return;
    }
    const waitMs = maxDelayMs > 0 ? Math.min(delayMs, Math.max(0, maxDelayMs - elapsed)) : delayMs;
    timerId = setTimer(() => {
      timerId = null;
      flush();
    }, waitMs);
  };

  const dispose = () => {
    disposed = true;
    cancel();
    pendingSnapshot = null;
    firstDirtyAt = null;
    dirty = false;
    inFlight = false;
  };

  return {
    schedule,
    flush,
    hasPending: () => dirty,
    isSaving: () => inFlight,
    hasUncommitted: () => dirty || inFlight,
    dispose,
  };
}
