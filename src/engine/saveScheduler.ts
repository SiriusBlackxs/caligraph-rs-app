export interface SaveScheduler<T> {
  schedule: (snapshot: T) => void;
  flush: () => boolean;
  hasPending: () => boolean;
  dispose: () => void;
}

/**
 * Coordinates debounced persistence with an immediate flush hook so pending edits
 * are never lost if the user reloads or closes the tab inside the debounce window.
 */
export function createSaveScheduler<T>(
  onSave: (snapshot: T) => void,
  delayMs = 350,
  setTimer: (fn: () => void, ms: number) => number = (fn, ms) =>
    globalThis.setTimeout(fn, ms) as unknown as number,
  clearTimer: (id: number) => void = (id) =>
    globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
): SaveScheduler<T> {
  let timerId: number | null = null;
  let pendingSnapshot: T | null = null;
  let dirty = false;

  const cancel = () => {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
  };

  const flush = (): boolean => {
    if (!dirty || pendingSnapshot === null) {
      cancel();
      return false;
    }
    const snapshot = pendingSnapshot;
    dirty = false;
    pendingSnapshot = null;
    cancel();
    onSave(snapshot);
    return true;
  };

  const schedule = (snapshot: T) => {
    pendingSnapshot = snapshot;
    dirty = true;
    cancel();
    timerId = setTimer(() => {
      timerId = null;
      flush();
    }, delayMs);
  };

  const dispose = () => {
    cancel();
    pendingSnapshot = null;
    dirty = false;
  };

  return {
    schedule,
    flush,
    hasPending: () => dirty,
    dispose,
  };
}
