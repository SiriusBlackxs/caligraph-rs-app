import { boundingBox } from './calligraphy';
import { cleanLocalModelOutput } from './latexFormat';
import {
  LOCAL_ENGINE_IDS,
  RECOGNITION_ENGINE_MAP,
  createInitialLocalEngineState,
  isWebGpuSupported,
  type LocalEngineId,
  type LocalEngineState,
} from './recognitionEngines';
import type { StrokePoint } from './types';

const LOCAL_ENGINE_ID_SET = new Set<string>(LOCAL_ENGINE_IDS);
function isValidLocalEngineId(val: unknown): val is LocalEngineId {
  return typeof val === 'string' && LOCAL_ENGINE_ID_SET.has(val);
}

function urlMatchesModelId(url: string, modelId: string): boolean {
  try {
    const pathname = new URL(url).pathname;
    return pathname.includes(`/${modelId}/`) || pathname.endsWith(`/${modelId}`);
  } catch {
    return false;
  }
}

export type LocalEngineStates = Record<LocalEngineId, LocalEngineState>;

type StateListener = (states: LocalEngineStates) => void;

interface PendingRequest {
  resolve: (value: { text?: string; elapsedMs?: number; device?: 'webgpu' | 'wasm' }) => void;
  reject: (err: Error) => void;
  engineId: LocalEngineId;
  kind: 'load' | 'recognize' | 'unload';
}

function countPendingRecognize(engineId: LocalEngineId): number {
  let count = 0;
  for (const p of pending.values()) {
    if (p.engineId === engineId && p.kind === 'recognize') count++;
  }
  return count;
}

function makeDefaultStateForEngine(engineId: LocalEngineId): LocalEngineState {
  if (RECOGNITION_ENGINE_MAP[engineId].requiresWebGpu && !isWebGpuSupported()) {
    return {
      status: 'unsupported',
      progress: 0,
      statusText: 'Richiede WebGPU',
      error: 'WebGPU non disponibile in questo browser o dispositivo.',
    };
  }
  return createInitialLocalEngineState();
}

function createInitialStates(): LocalEngineStates {
  return {
    lighton: makeDefaultStateForEngine('lighton'),
    glm: makeDefaultStateForEngine('glm'),
    qwen: makeDefaultStateForEngine('qwen'),
  };
}

function cloneStates(src: LocalEngineStates): LocalEngineStates {
  return {
    lighton: { ...src.lighton },
    glm: { ...src.glm },
    qwen: { ...src.qwen },
  };
}

let worker: Worker | null = null;
let requestCounter = 1;
const pending = new Map<number, PendingRequest>();
const listeners = new Set<StateListener>();
let states: LocalEngineStates = createInitialStates();

function notify() {
  const snapshot = cloneStates(states);
  for (const listener of listeners) {
    listener(snapshot);
  }
}

function updateEngineState(engineId: LocalEngineId, patch: Partial<LocalEngineState>) {
  states = {
    ...states,
    [engineId]: {
      ...states[engineId],
      ...patch,
    },
  };
  notify();
}

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./localOcr.worker.ts', import.meta.url), {
    type: 'module',
  });
  worker.addEventListener('message', (event: MessageEvent<Record<string, unknown>>) => {
    const data = event.data;
    if (!data || typeof data.type !== 'string') return;
    const rawEngineId = data.engineId;
    const engineId = isValidLocalEngineId(rawEngineId) ? rawEngineId : undefined;
    const reqId = typeof data.requestId === 'number' ? data.requestId : -1;

    if (data.type === 'progress' && engineId) {
      updateEngineState(engineId, {
        status: 'loading',
        progress: typeof data.progress === 'number' ? data.progress : 0,
        statusText: typeof data.statusText === 'string' ? data.statusText : 'Caricamento…',
        error: undefined,
      });
      return;
    }

    const p = pending.get(reqId);
    if (data.type === 'loaded' && engineId) {
      const device = data.device === 'webgpu' ? 'webgpu' : 'wasm';
      updateEngineState(engineId, {
        status: 'ready',
        progress: 100,
        statusText: device === 'webgpu' ? 'Pronto · WebGPU' : 'Pronto offline',
        device,
        error: undefined,
      });
      if (p) {
        pending.delete(reqId);
        p.resolve({ device });
      }
      return;
    }

    if (data.type === 'recognized' && engineId) {
      const text = typeof data.text === 'string' ? data.text : '';
      const elapsedMs = typeof data.elapsedMs === 'number' ? data.elapsedMs : 0;
      const wasCancelled = Boolean(data.cancelled);
      if (p) {
        pending.delete(reqId);
      }
      const stillRunning = countPendingRecognize(engineId) > 0;
      if (states[engineId].device !== undefined) {
        updateEngineState(engineId, {
          status: stillRunning ? 'running' : 'ready',
          progress: 100,
          statusText: stillRunning
            ? RECOGNITION_ENGINE_MAP[engineId].isMathOnly
              ? 'Lettura formula…'
              : 'Lettura locale…'
            : states[engineId].device === 'webgpu'
              ? 'Pronto · WebGPU'
              : 'Pronto offline',
          ...(!wasCancelled ? { error: undefined } : {}),
        });
      }
      if (p) {
        p.resolve({ text, elapsedMs });
      }
      return;
    }

    if (data.type === 'unloaded' && engineId) {
      const clearedCache = data.clearedCache !== false;
      updateEngineState(
        engineId,
        RECOGNITION_ENGINE_MAP[engineId].requiresWebGpu && !isWebGpuSupported()
          ? {
              status: 'unsupported',
              progress: 0,
              statusText: 'Richiede WebGPU',
              device: undefined,
              error: 'WebGPU non disponibile in questo browser o dispositivo.',
            }
          : clearedCache
            ? createInitialLocalEngineState()
            : {
                status: 'cached',
                progress: 0,
                statusText: 'Disattivato · RAM libera',
                device: undefined,
                error: undefined,
              },
      );
      if (p) {
        pending.delete(reqId);
        p.resolve({});
      }
      return;
    }

    if (data.type === 'error' && engineId) {
      const errorMsg = typeof data.error === 'string' ? data.error : 'Errore motore locale.';
      if (p) {
        pending.delete(reqId);
      }
      const wasReady = states[engineId].device !== undefined;
      const stillRunning = countPendingRecognize(engineId) > 0;
      updateEngineState(engineId, {
        status: wasReady ? (stillRunning ? 'running' : 'ready') : 'error',
        progress: wasReady ? 100 : 0,
        statusText: wasReady
          ? stillRunning
            ? RECOGNITION_ENGINE_MAP[engineId].isMathOnly
              ? 'Lettura formula…'
              : 'Lettura locale…'
            : 'Errore ultima lettura'
          : 'Errore caricamento',
        error: errorMsg,
      });
      if (p) {
        p.reject(new Error(errorMsg));
      }
    }
  });

  worker.addEventListener('error', (err) => {
    const msg = err.message || 'Errore imprevisto nel worker locale.';
    const deadWorker = worker;
    worker = null;
    try {
      deadWorker?.terminate();
    } catch {
      // Ignore terminate errors
    }
    const erroredEngines = new Set<LocalEngineId>();
    for (const [id, p] of pending.entries()) {
      pending.delete(id);
      erroredEngines.add(p.engineId);
      p.reject(new Error(msg));
    }
    for (const id of LOCAL_ENGINE_IDS) {
      const st = states[id].status;
      if (erroredEngines.has(id) || st === 'loading' || st === 'running') {
        updateEngineState(id, {
          status: 'error',
          progress: 0,
          device: undefined,
          statusText: 'Errore caricamento',
          error: msg,
        });
      } else if (st === 'ready') {
        updateEngineState(id, {
          status: 'cached',
          progress: 0,
          device: undefined,
          statusText: 'Disattivato · RAM libera',
          error: undefined,
        });
      }
    }
  });

  return worker;
}

export function getLocalEngineStates(): LocalEngineStates {
  return cloneStates(states);
}

let webGpuProbed = false;
async function probeWebGpuAdapterOnce() {
  if (webGpuProbed || typeof navigator === 'undefined') return;
  webGpuProbed = true;
  if (!isWebGpuSupported()) return;
  const markAllWebGpuUnsupported = (error: string) => {
    for (const engineId of LOCAL_ENGINE_IDS) {
      if (RECOGNITION_ENGINE_MAP[engineId].requiresWebGpu && states[engineId].status === 'idle') {
        updateEngineState(engineId, {
          status: 'unsupported',
          progress: 0,
          statusText: 'Richiede WebGPU',
          error,
        });
      }
    }
  };
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter?: () => Promise<unknown | null> } }).gpu;
    const adapter = await gpu?.requestAdapter?.();
    if (!adapter) {
      markAllWebGpuUnsupported('Adattatore WebGPU non disponibile su questo dispositivo.');
    }
  } catch {
    markAllWebGpuUnsupported('WebGPU non disponibile in questa finestra.');
  }
}

let cacheProbed = false;
async function probeCachedEnginesOnce() {
  if (cacheProbed || typeof caches === 'undefined') return;
  cacheProbed = true;
  try {
    const keys = await caches.keys();
    const transformerKeys = keys.filter((k) => k.includes('transformers'));
    if (transformerKeys.length === 0) return;
    const urls: string[] = [];
    for (const key of transformerKeys) {
      const cache = await caches.open(key);
      const reqs = await cache.keys();
      for (const req of reqs) {
        urls.push(req.url);
      }
    }
    for (const engineId of LOCAL_ENGINE_IDS) {
      if (states[engineId].status !== 'idle') continue;
      const modelId = RECOGNITION_ENGINE_MAP[engineId].modelId;
      if (!modelId) continue;
      const hasWeights = urls.some((u) => {
        const lower = u.toLowerCase();
        return urlMatchesModelId(u, modelId) && (lower.endsWith('.onnx') || lower.includes('.onnx_data'));
      });
      if (hasWeights) {
        updateEngineState(engineId, {
          status: 'cached',
          progress: 0,
          statusText: 'Disattivato · RAM libera',
          device: undefined,
          error: undefined,
        });
      }
    }
  } catch {
    // Cache API may be restricted in sandboxed iframes or private mode
  }
}

export function subscribeLocalEngineStates(listener: StateListener): () => void {
  listeners.add(listener);
  listener(getLocalEngineStates());
  void probeWebGpuAdapterOnce();
  void probeCachedEnginesOnce();
  return () => {
    listeners.delete(listener);
  };
}

export function isLocalEngineReady(engineId: LocalEngineId): boolean {
  const st = states[engineId].status;
  return st === 'ready' || st === 'running';
}

export async function loadLocalEngine(engineId: LocalEngineId): Promise<void> {
  if (states[engineId].status === 'unsupported') {
    throw new Error(states[engineId].error || 'Motore non supportato su questo dispositivo.');
  }
  if (
    states[engineId].status === 'ready' ||
    states[engineId].status === 'running' ||
    states[engineId].status === 'loading'
  ) {
    return;
  }
  const w = ensureWorker();
  const requestId = requestCounter++;
  updateEngineState(engineId, {
    status: 'loading',
    progress: 0,
    statusText: 'Avvio download…',
    error: undefined,
  });
  await new Promise<void>((resolve, reject) => {
    pending.set(requestId, {
      engineId,
      kind: 'load',
      resolve: () => resolve(),
      reject,
    });
    w.postMessage({ type: 'load', requestId, engineId });
  });
}

function maybeTerminateIdleWorker() {
  if (!worker || pending.size > 0) return;
  const anyActive = LOCAL_ENGINE_IDS.some((id) => {
    const st = states[id].status;
    return st === 'ready' || st === 'running' || st === 'loading';
  });
  if (!anyActive) {
    // Terminating the worker returns WebAssembly linear memory back to the OS
    worker.terminate();
    worker = null;
  }
}

export async function deactivateLocalEngine(engineId: LocalEngineId): Promise<void> {
  const current = states[engineId].status;
  if (current !== 'ready' && current !== 'running') {
    return;
  }
  // If no other model is loaded/loading, terminate worker immediately to reclaim WASM heap too
  const otherActive = LOCAL_ENGINE_IDS.some(
    (id) =>
      id !== engineId &&
      (states[id].status === 'ready' ||
        states[id].status === 'running' ||
        states[id].status === 'loading'),
  );
  if (!otherActive && pending.size === 0 && worker) {
    worker.terminate();
    worker = null;
    updateEngineState(engineId, {
      status: 'cached',
      progress: 0,
      statusText: 'Disattivato · RAM libera',
      device: undefined,
      error: undefined,
    });
    return;
  }
  if (!worker) {
    updateEngineState(engineId, {
      status: 'cached',
      progress: 0,
      statusText: 'Disattivato · RAM libera',
      device: undefined,
      error: undefined,
    });
    return;
  }
  const requestId = requestCounter++;
  await new Promise<void>((resolve) => {
    pending.set(requestId, {
      engineId,
      kind: 'unload',
      resolve: () => resolve(),
      reject: () => resolve(),
    });
    worker!.postMessage({ type: 'unload', requestId, engineId, clearCache: false });
  });
  maybeTerminateIdleWorker();
}

export async function unloadLocalEngine(engineId: LocalEngineId): Promise<void> {
  // Abort pending UI waiters immediately if the user cancels a download
  for (const [id, p] of pending.entries()) {
    if (p.engineId === engineId) {
      pending.delete(id);
      p.reject(new Error('Caricamento annullato.'));
    }
  }
  if (states[engineId].status === 'loading') {
    // Hard-terminate shared worker so active fetch/download stops right away
    for (const [id, p] of pending.entries()) {
      pending.delete(id);
      p.reject(new Error('Caricamento annullato.'));
    }
    if (worker) {
      worker.terminate();
      worker = null;
    }
    for (const id of LOCAL_ENGINE_IDS) {
      const st = states[id].status;
      if (id === engineId || st === 'loading') {
        updateEngineState(id, makeDefaultStateForEngine(id));
      } else if (st === 'ready' || st === 'running') {
        updateEngineState(id, {
          status: 'cached',
          progress: 0,
          statusText: 'Disattivato · RAM libera',
          device: undefined,
          error: undefined,
        });
      }
    }
    return;
  }
  if (!worker) {
    // Still attempt best-effort cache cleanup from the main thread when worker is stopped
    const modelId = RECOGNITION_ENGINE_MAP[engineId].modelId;
    if (modelId && typeof caches !== 'undefined') {
      try {
        const keys = await caches.keys();
        for (const key of keys) {
          if (!key.includes('transformers')) continue;
          const cache = await caches.open(key);
          const reqs = await cache.keys();
          for (const req of reqs) {
            if (urlMatchesModelId(req.url, modelId)) {
              await cache.delete(req);
            }
          }
        }
      } catch {
        // Cache cleanup is best-effort
      }
    }
    updateEngineState(engineId, makeDefaultStateForEngine(engineId));
    return;
  }
  const requestId = requestCounter++;
  await new Promise<void>((resolve) => {
    pending.set(requestId, {
      engineId,
      kind: 'unload',
      resolve: () => resolve(),
      reject: () => resolve(),
    });
    worker!.postMessage({ type: 'unload', requestId, engineId, clearCache: true });
  });
  maybeTerminateIdleWorker();
}

/**
 * Renders handwritten strokes onto a crisp white, high-contrast canvas tailored
 * for LightOnOCR-3, GLM-OCR, and Qwen3.5 vision encoders.
 */
export function renderStrokesForOcr(
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
  maxWidth = 960,
): string | null {
  const usable = strokes.filter((s) => s.points.length >= 1);
  if (usable.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of usable) {
    const [bx0, by0, bx1, by1] = boundingBox(s.points);
    if (!Number.isFinite(bx0) || !Number.isFinite(by0)) continue;
    minX = Math.min(minX, bx0);
    minY = Math.min(minY, by0);
    maxX = Math.max(maxX, bx1);
    maxY = Math.max(maxY, by1);
  }
  if (!Number.isFinite(minX)) return null;

  const spanX = Math.max(maxX - minX, 24);
  const spanY = Math.max(maxY - minY, 24);
  const pad = Math.max(22, Math.round(Math.min(spanX, spanY) * 0.22));
  const rawW = spanX + pad * 2;
  const rawH = spanY + pad * 2;

  // Ensure enough height so thin cursive strokes remain crisp for ViT patch grids
  const minTargetH = 128;
  const scaleUp = rawH < minTargetH ? minTargetH / rawH : 1;
  const scaleDown = rawW * scaleUp > maxWidth ? maxWidth / rawW : scaleUp;
  const scale = Math.max(0.4, Math.min(3.0, scaleDown));

  const outW = Math.max(96, Math.round(rawW * scale));
  const outH = Math.max(64, Math.round(rawH * scale));
  const offsetX = (outW - (maxX - minX) * scale) * 0.5;
  const offsetY = (outH - (maxY - minY) * scale) * 0.5;

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, outW, outH);

  ctx.strokeStyle = '#111111';
  ctx.fillStyle = '#111111';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const strokeWidth = Math.max(2.6, Math.min(6.5, outH * 0.032));
  ctx.lineWidth = strokeWidth;

  for (const s of usable) {
    const pts = s.points;
    if (pts.length === 1) {
      const px = (pts[0].x - minX) * scale + offsetX;
      const py = (pts[0].y - minY) * scale + offsetY;
      ctx.beginPath();
      ctx.arc(px, py, strokeWidth * 0.6, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo((pts[0].x - minX) * scale + offsetX, (pts[0].y - minY) * scale + offsetY);
    for (let i = 1; i < pts.length - 1; i++) {
      const currX = (pts[i].x - minX) * scale + offsetX;
      const currY = (pts[i].y - minY) * scale + offsetY;
      const nextX = (pts[i + 1].x - minX) * scale + offsetX;
      const nextY = (pts[i + 1].y - minY) * scale + offsetY;
      ctx.quadraticCurveTo(currX, currY, (currX + nextX) * 0.5, (currY + nextY) * 0.5);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo((last.x - minX) * scale + offsetX, (last.y - minY) * scale + offsetY);
    ctx.stroke();
  }

  const dataUrl = canvas.toDataURL('image/png');
  canvas.width = 0;
  canvas.height = 0;
  return dataUrl;
}

export async function recognizeWithLocalEngine(
  engineId: LocalEngineId,
  imageDataUrl: string,
  language: 'it' | 'en',
  signal?: AbortSignal,
): Promise<{ text: string; elapsedMs: number; isMathModel: boolean }> {
  if (!isLocalEngineReady(engineId)) {
    throw new Error(`${RECOGNITION_ENGINE_MAP[engineId].label} non è ancora pronto.`);
  }
  if (signal?.aborted) {
    const abortErr = new Error('Richiesta annullata.');
    abortErr.name = 'AbortError';
    throw abortErr;
  }
  const w = ensureWorker();
  const requestId = requestCounter++;
  updateEngineState(engineId, {
    status: 'running',
    statusText: RECOGNITION_ENGINE_MAP[engineId].isMathOnly ? 'Lettura formula…' : 'Lettura locale…',
    error: undefined,
  });

  const res = await new Promise<{ text?: string; elapsedMs?: number }>((resolve, reject) => {
    const cancelRequest = (err: Error) => {
      if (!pending.has(requestId)) return;
      pending.delete(requestId);
      try {
        w.postMessage({ type: 'cancel', requestId });
      } catch {
        // Ignore postMessage failure if worker was terminated
      }
      const stillRunning = countPendingRecognize(engineId) > 0;
      if (states[engineId].device !== undefined) {
        updateEngineState(engineId, {
          status: stillRunning ? 'running' : 'ready',
          statusText: stillRunning
            ? RECOGNITION_ENGINE_MAP[engineId].isMathOnly
              ? 'Lettura formula…'
              : 'Lettura locale…'
            : states[engineId].device === 'webgpu'
              ? 'Pronto · WebGPU'
              : 'Pronto offline',
        });
      }
      reject(err);
    };
    const onAbort = () => {
      const abortErr = new Error('Richiesta annullata.');
      abortErr.name = 'AbortError';
      cancelRequest(abortErr);
    };
    const timeoutId = globalThis.setTimeout(() => {
      cancelRequest(new Error(`Timeout riconoscimento locale (${RECOGNITION_ENGINE_MAP[engineId].label}).`));
    }, 90_000);
    const cleanup = () => {
      globalThis.clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onAbort);
    };
    pending.set(requestId, {
      engineId,
      kind: 'recognize',
      resolve: (val) => {
        cleanup();
        resolve(val);
      },
      reject: (err) => {
        cleanup();
        reject(err);
      },
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    w.postMessage({
      type: 'recognize',
      requestId,
      engineId,
      imageDataUrl,
      language,
    });
  });

  const isMathModel = Boolean(RECOGNITION_ENGINE_MAP[engineId].isMathOnly);
  const cleaned = cleanLocalModelOutput(res.text ?? '', isMathModel);
  return {
    text: cleaned,
    elapsedMs: res.elapsedMs ?? 0,
    isMathModel,
  };
}
