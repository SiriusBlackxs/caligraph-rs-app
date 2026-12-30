import { boundingBox } from './calligraphy';
import { isLikelyNonTextStroke } from './digitalInk';
import { cleanLocalModelOutput } from './latexFormat';
import {
  LIGHTON_MANUAL_CPU_STORAGE_KEY,
  LIGHTON_PREFER_CPU_STORAGE_KEY,
  LOCAL_ENGINE_IDS,
  RECOGNITION_ENGINE_MAP,
  collectValidCachedModelUrls,
  createInitialLocalEngineState,
  findCachedDtypeForEngine,
  formatRecognizeStatusText,
  isValidLocalEngineId,
  isWebGpuSupported,
  shouldTerminateUnresponsiveWorker,
  urlMatchesModelId,
  type LocalEngineId,
  type LocalEngineState,
  type RecognizePhase,
} from './recognitionEngines';
import type { StrokePoint } from './types';

function readLightOnPreferCpu(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    // Clear legacy auto-fallback flag that permanently locked desktop GPUs onto 1-thread CPU WASM
    if (localStorage.getItem(LIGHTON_PREFER_CPU_STORAGE_KEY) !== null) {
      localStorage.removeItem(LIGHTON_PREFER_CPU_STORAGE_KEY);
    }
    return localStorage.getItem(LIGHTON_MANUAL_CPU_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeLightOnPreferCpu(preferCpu: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(LIGHTON_PREFER_CPU_STORAGE_KEY);
    if (preferCpu) {
      localStorage.setItem(LIGHTON_MANUAL_CPU_STORAGE_KEY, '1');
    } else {
      localStorage.removeItem(LIGHTON_MANUAL_CPU_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in private/sandboxed contexts
  }
}

function formatReadyStatusText(device: 'webgpu' | 'wasm'): string {
  return device === 'webgpu' ? 'Pronto · WebGPU' : 'Pronto · CPU (stabile)';
}

async function isEngineFullyCachedInBrowser(engineId: LocalEngineId): Promise<boolean> {
  const modelId = RECOGNITION_ENGINE_MAP[engineId].modelId;
  if (!modelId || typeof caches === 'undefined') return false;
  try {
    const urls = await collectValidCachedModelUrls(modelId, true);
    return findCachedDtypeForEngine(urls, engineId) !== null;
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
  workerMode: 'webgpu' | 'wasm';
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

const workers: Record<'webgpu' | 'wasm', Worker | null> = {
  webgpu: null,
  wasm: null,
};
const engineWorkerMode: Partial<Record<LocalEngineId, 'webgpu' | 'wasm'>> = {};
let sessionLightOnPreferCpu: boolean | null = null;
let requestCounter = 1;
const pending = new Map<number, PendingRequest>();
const pendingRecognizePayloads = new Map<number, { imageDataUrl: string; language: 'it' | 'en' }>();
const inFlightLoads = new Map<LocalEngineId, Promise<void>>();
const listeners = new Set<StateListener>();
let states: LocalEngineStates = createInitialStates();

interface ActiveRecognizeMeta {
  requestId: number;
  startedAt: number;
  phase: RecognizePhase;
  tokens: number;
  isMathOnly: boolean;
}

const activeRecognizeMeta: Partial<Record<LocalEngineId, ActiveRecognizeMeta>> = {};
let recognizeHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
let pingCounter = 1;
const pendingPings = new Map<
  number,
  {
    mode: 'webgpu' | 'wasm';
    workerRef: Worker;
    timerId: ReturnType<typeof setTimeout>;
  }
>();

function clearPendingPingsForMode(mode: 'webgpu' | 'wasm') {
  for (const [id, entry] of pendingPings.entries()) {
    if (entry.mode === mode) {
      globalThis.clearTimeout(entry.timerId);
      pendingPings.delete(id);
    }
  }
}

function formatCurrentRunningText(engineId: LocalEngineId): string {
  const meta = activeRecognizeMeta[engineId];
  const isMathOnly = Boolean(RECOGNITION_ENGINE_MAP[engineId].isMathOnly);
  if (!meta) {
    return isMathOnly ? 'Lettura formula…' : 'Lettura locale…';
  }
  const elapsedSec = Math.max(0, Math.floor((Date.now() - meta.startedAt) / 1000));
  return formatRecognizeStatusText(meta.phase, meta.tokens, elapsedSec, isMathOnly);
}

function syncRecognizeHeartbeat() {
  const hasRunning = LOCAL_ENGINE_IDS.some(
    (id) => activeRecognizeMeta[id] !== undefined && states[id].status === 'running',
  );
  if (hasRunning && recognizeHeartbeatTimer === null) {
    recognizeHeartbeatTimer = globalThis.setInterval(() => {
      let anyUpdated = false;
      for (const id of LOCAL_ENGINE_IDS) {
        const meta = activeRecognizeMeta[id];
        if (!meta || states[id].status !== 'running') continue;
        const nextText = formatCurrentRunningText(id);
        if (states[id].statusText !== nextText) {
          states = {
            ...states,
            [id]: {
              ...states[id],
              statusText: nextText,
            },
          };
          anyUpdated = true;
        }
      }
      if (anyUpdated) {
        notify();
      } else if (!LOCAL_ENGINE_IDS.some((id) => activeRecognizeMeta[id] !== undefined)) {
        if (recognizeHeartbeatTimer !== null) {
          globalThis.clearInterval(recognizeHeartbeatTimer);
          recognizeHeartbeatTimer = null;
        }
      }
    }, 1000);
  } else if (!hasRunning && recognizeHeartbeatTimer !== null) {
    globalThis.clearInterval(recognizeHeartbeatTimer);
    recognizeHeartbeatTimer = null;
  }
}

function clearRecognizeMeta(engineId: LocalEngineId, requestId?: number) {
  const current = activeRecognizeMeta[engineId];
  if (!current) return;
  if (requestId !== undefined && current.requestId !== requestId) return;
  delete activeRecognizeMeta[engineId];
  syncRecognizeHeartbeat();
}

function getEngineMode(engineId: LocalEngineId): 'webgpu' | 'wasm' {
  return engineWorkerMode[engineId] ?? (engineId === 'lighton' && (sessionLightOnPreferCpu ?? readLightOnPreferCpu()) ? 'wasm' : 'webgpu');
}

function getActiveEnginesOnMode(
  mode: 'webgpu' | 'wasm',
  excludeEngineId?: LocalEngineId,
): LocalEngineId[] {
  return LOCAL_ENGINE_IDS.filter((id) => {
    if (id === excludeEngineId) return false;
    if (engineWorkerMode[id] !== mode) return false;
    const st = states[id].status;
    return st === 'ready' || st === 'running' || st === 'loading';
  });
}

function hasPendingOnMode(mode: 'webgpu' | 'wasm', excludeEngineId?: LocalEngineId): boolean {
  for (const req of pending.values()) {
    if (req.workerMode === mode && req.engineId !== excludeEngineId) return true;
  }
  return false;
}

function rejectPendingForMode(mode: 'webgpu' | 'wasm', reason: string, excludeRequestId?: number) {
  for (const [id, req] of pending.entries()) {
    if (req.workerMode !== mode) continue;
    if (excludeRequestId !== undefined && id === excludeRequestId) continue;
    pending.delete(id);
    pendingRecognizePayloads.delete(id);
    req.reject(new Error(reason));
  }
}

function terminateWorkerInstance(mode: 'webgpu' | 'wasm') {
  clearPendingPingsForMode(mode);
  const dead = workers[mode];
  workers[mode] = null;
  if (dead) {
    try {
      dead.terminate();
    } catch {
      // Ignore terminate errors
    }
  }
}

const WORKER_PING_GRACE_MS = 2500;

function probeWorkerLivenessAfterTimeout(
  mode: 'webgpu' | 'wasm',
  engineId: LocalEngineId,
  stalledPhaseLabel: string,
) {
  const targetWorker = workers[mode];
  if (!targetWorker) return;
  const pingId = pingCounter++;
  const timerId = globalThis.setTimeout(() => {
    const entry = pendingPings.get(pingId);
    if (!entry) return;
    pendingPings.delete(pingId);
    if (workers[mode] !== entry.workerRef) return;
    if (!shouldTerminateUnresponsiveWorker(false, hasPendingOnMode(mode))) return;
    terminateWorkerInstance(mode);
    const affected: LocalEngineId[] = [];
    for (const id of LOCAL_ENGINE_IDS) {
      if (id !== engineId && engineWorkerMode[id] !== mode) continue;
      affected.push(id);
      clearRecognizeMeta(id);
      delete engineWorkerMode[id];
    }
    const reason = `Il motore ${RECOGNITION_ENGINE_MAP[engineId].label} non rispondeva (${stalledPhaseLabel}) ed è stato riavviato. I file restano in cache.`;
    void (async () => {
      for (const id of affected) {
        const cached = await isEngineFullyCachedInBrowser(id);
        updateEngineState(
          id,
          cached
            ? {
                status: 'cached',
                progress: 0,
                statusText: 'Riavviato · pronto in cache',
                device: undefined,
                error: id === engineId ? reason : undefined,
              }
            : makeDefaultStateForEngine(id),
        );
      }
    })();
  }, WORKER_PING_GRACE_MS);

  pendingPings.set(pingId, { mode, workerRef: targetWorker, timerId });
  try {
    targetWorker.postMessage({ type: 'ping', pingId });
  } catch {
    globalThis.clearTimeout(timerId);
    pendingPings.delete(pingId);
  }
}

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

function ensureWorker(mode: 'webgpu' | 'wasm'): Worker {
  const existing = workers[mode];
  if (existing) {
    return existing;
  }
  const w = new Worker(new URL('./localOcr.worker.ts', import.meta.url), {
    type: 'module',
  });
  workers[mode] = w;

  w.addEventListener('message', (event: MessageEvent<Record<string, unknown>>) => {
    // Ignore stale messages if this worker instance was already replaced/terminated
    if (workers[mode] !== w) return;
    const data = event.data;
    if (!data || typeof data.type !== 'string') return;
    const rawEngineId = data.engineId;
    const engineId = isValidLocalEngineId(rawEngineId) ? rawEngineId : undefined;
    const reqId = typeof data.requestId === 'number' ? data.requestId : -1;

    if (data.type === 'pong') {
      const pingId = typeof data.pingId === 'number' ? data.pingId : -1;
      const entry = pendingPings.get(pingId);
      if (entry) {
        globalThis.clearTimeout(entry.timerId);
        pendingPings.delete(pingId);
      }
      return;
    }

    if (data.type === 'progress' && engineId) {
      updateEngineState(engineId, {
        status: 'loading',
        progress: typeof data.progress === 'number' ? data.progress : 0,
        statusText: typeof data.statusText === 'string' ? data.statusText : 'Caricamento…',
        error: undefined,
      });
      return;
    }

    if (data.type === 'recognize_progress' && engineId) {
      const rawPhase = data.phase;
      const phase: RecognizePhase =
        rawPhase === 'image' || rawPhase === 'processor' || rawPhase === 'generate' || rawPhase === 'decode'
          ? rawPhase
          : 'generate';
      const tokens = typeof data.tokens === 'number' && data.tokens >= 0 ? Math.floor(data.tokens) : 0;
      const prev = activeRecognizeMeta[engineId];
      if (!pending.has(reqId)) return;
      activeRecognizeMeta[engineId] = {
        requestId: reqId,
        startedAt: prev?.requestId === reqId ? prev.startedAt : Date.now(),
        phase,
        tokens,
        isMathOnly: Boolean(RECOGNITION_ENGINE_MAP[engineId].isMathOnly),
      };
      if (states[engineId].status === 'running') {
        updateEngineState(engineId, {
          statusText: formatCurrentRunningText(engineId),
        });
      }
      syncRecognizeHeartbeat();
      return;
    }

    const p = pending.get(reqId);
    if (data.type === 'loaded' && engineId) {
      const device = data.device === 'webgpu' ? 'webgpu' : 'wasm';
      engineWorkerMode[engineId] = device;
      const isCached = typeof data.isCached === 'boolean' ? data.isCached : undefined;
      if (engineId === 'lighton') {
        sessionLightOnPreferCpu = device === 'wasm';
      }
      updateEngineState(engineId, {
        status: 'ready',
        progress: 100,
        statusText: formatReadyStatusText(device),
        device,
        isCached,
        error: undefined,
        warning: undefined,
      });
      if (p) {
        pending.delete(reqId);
        p.resolve({ device });
      }
      return;
    }

    if (data.type === 'restart_for_cpu' && engineId === 'lighton') {
      if (mode === 'wasm') {
        const msg = 'Impossibile avviare LightOn 3 in modalità CPU stabile su questo browser.';
        updateEngineState('lighton', {
          status: 'error',
          progress: 0,
          device: undefined,
          statusText: 'Errore avvio CPU',
          error: msg,
        });
        if (p) {
          pending.delete(reqId);
          pendingRecognizePayloads.delete(reqId);
          p.reject(new Error(msg));
        }
        return;
      }
      const reason = typeof data.reason === 'string' ? data.reason : 'load_failed';
      const origPending = pending.get(reqId);
      const origPayload = pendingRecognizePayloads.get(reqId);
      // Session-only CPU fallback so transient WebGPU glitches don't permanently lock future sessions
      sessionLightOnPreferCpu = true;
      engineWorkerMode.lighton = 'wasm';

      // Keep the WebGPU worker alive when GLM/Qwen are active or queued on it;
      // only terminate it when LightOn was its sole tenant.
      const otherOnWebGpu =
        getActiveEnginesOnMode('webgpu', 'lighton').length > 0 ||
        hasPendingOnMode('webgpu', 'lighton');
      if (otherOnWebGpu) {
        try {
          w.postMessage({ type: 'unload', requestId: -1, engineId: 'lighton', clearCache: false });
        } catch {
          // Best-effort memory release inside shared WebGPU worker
        }
      } else {
        terminateWorkerInstance('webgpu');
        rejectPendingForMode('webgpu', 'Passaggio a modalità CPU stabile in corso.', reqId);
      }

      const statusText =
        reason === 'gpu_nan'
          ? 'GPU instabile · avvio CPU…'
          : reason === 'device_lost'
            ? 'GPU persa · avvio CPU…'
            : 'GPU non disponibile · avvio CPU…';
      updateEngineState('lighton', {
        status: 'loading',
        progress: 99,
        device: undefined,
        statusText,
        error: undefined,
      });

      const freshWorker = ensureWorker('wasm');
      const loadReqId = requestCounter++;
      const note =
        reason === 'gpu_nan'
          ? 'La GPU del portatile ha dato valori errati (NaN): passaggio automatico a CPU stabile.'
          : reason === 'device_lost'
            ? 'La GPU del browser si è interrotta: passaggio automatico a CPU stabile.'
            : 'WebGPU non utilizzabile su questo dispositivo: attivo in modalità CPU stabile.';

      if (origPending && pending.has(reqId)) {
        origPending.workerMode = 'wasm';
      }

      pending.set(loadReqId, {
        engineId: 'lighton',
        workerMode: 'wasm',
        kind: 'load',
        resolve: () => {
          if (origPending?.kind === 'recognize' && origPayload && pending.has(reqId)) {
            updateEngineState('lighton', {
              status: 'running',
              progress: 100,
              device: 'wasm',
              statusText: 'Lettura locale (CPU)…',
              error: undefined,
              warning: note,
            });
            freshWorker.postMessage({
              type: 'recognize',
              requestId: reqId,
              engineId: 'lighton',
              imageDataUrl: origPayload.imageDataUrl,
              language: origPayload.language,
            });
          } else if (origPending?.kind === 'load' && pending.has(reqId)) {
            pending.delete(reqId);
            updateEngineState('lighton', {
              status: 'ready',
              progress: 100,
              device: 'wasm',
              statusText: formatReadyStatusText('wasm'),
              error: undefined,
              warning: note,
            });
            origPending.resolve({ device: 'wasm' });
          } else {
            // Original request was cancelled while restarting; leave engine ready on CPU
            updateEngineState('lighton', {
              status: 'ready',
              progress: 100,
              device: 'wasm',
              statusText: formatReadyStatusText('wasm'),
              error: undefined,
              warning: note,
            });
          }
        },
        reject: (err) => {
          if (origPending && pending.has(reqId)) {
            pending.delete(reqId);
            pendingRecognizePayloads.delete(reqId);
            origPending.reject(err);
          }
        },
      });
      freshWorker.postMessage({ type: 'load', requestId: loadReqId, engineId: 'lighton', preferCpu: true });
      return;
    }

    if (data.type === 'recognized' && engineId) {
      const text = typeof data.text === 'string' ? data.text : '';
      const elapsedMs = typeof data.elapsedMs === 'number' ? data.elapsedMs : 0;
      const wasCancelled = Boolean(data.cancelled);
      if (p) {
        pending.delete(reqId);
        pendingRecognizePayloads.delete(reqId);
      }
      clearRecognizeMeta(engineId, reqId);
      const stillRunning = countPendingRecognize(engineId) > 0;
      const currentDevice = states[engineId].device;
      if (currentDevice !== undefined) {
        updateEngineState(engineId, {
          status: stillRunning ? 'running' : 'ready',
          progress: 100,
          statusText: stillRunning
            ? formatCurrentRunningText(engineId)
            : formatReadyStatusText(currentDevice),
          ...(!wasCancelled ? { error: undefined } : {}),
        });
      }
      if (p) {
        p.resolve({ text, elapsedMs });
      }
      return;
    }

    if (data.type === 'unloaded' && engineId) {
      if (reqId < 0) {
        // Internal best-effort unload (e.g. releasing LightOn from shared WebGPU worker)
        return;
      }
      const clearedCache = data.clearedCache !== false;
      const isCached = typeof data.isCached === 'boolean' ? data.isCached : !clearedCache;
      clearRecognizeMeta(engineId);
      delete engineWorkerMode[engineId];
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
          : clearedCache || !isCached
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

    if (data.type === 'device_lost' && engineId) {
      const errorMsg =
        typeof data.error === 'string'
          ? data.error
          : 'La GPU del browser si è interrotta. Ricarica il modello dalla cache.';
      const reportedCached = typeof data.isCached === 'boolean' ? data.isCached : undefined;
      terminateWorkerInstance(mode);
      const hadReadyState = new Set<LocalEngineId>([engineId]);
      for (const [id, req] of pending.entries()) {
        if (req.workerMode !== mode) continue;
        pending.delete(id);
        pendingRecognizePayloads.delete(id);
        if (states[req.engineId].device !== undefined) {
          hadReadyState.add(req.engineId);
        }
        req.reject(new Error(errorMsg));
      }
      for (const id of LOCAL_ENGINE_IDS) {
        if (engineWorkerMode[id] !== mode && id !== engineId) continue;
        const st = states[id].status;
        clearRecognizeMeta(id);
        delete engineWorkerMode[id];
        if (id === engineId) {
          updateEngineState(id, {
            status: reportedCached === false ? 'error' : 'cached',
            progress: 0,
            device: undefined,
            statusText: reportedCached === false ? 'GPU resettata' : 'GPU resettata · riattiva',
            error: errorMsg,
          });
        } else if (st === 'ready' || st === 'running' || hadReadyState.has(id)) {
          updateEngineState(id, {
            status: 'cached',
            progress: 0,
            device: undefined,
            statusText: 'Disattivato · RAM libera',
            error: undefined,
          });
        } else if (st === 'loading') {
          updateEngineState(id, {
            status: 'error',
            progress: 0,
            device: undefined,
            statusText: 'GPU resettata',
            error: errorMsg,
          });
        }
      }
      return;
    }

    if (data.type === 'error' && engineId) {
      if (!p) {
        return;
      }
      const errorMsg = typeof data.error === 'string' ? data.error : 'Errore motore locale.';
      pending.delete(reqId);
      pendingRecognizePayloads.delete(reqId);
      clearRecognizeMeta(engineId, reqId);
      const wasReady = states[engineId].device !== undefined;
      const stillRunning = countPendingRecognize(engineId) > 0;
      const isStalledLoad = !wasReady && errorMsg.includes('si è bloccato');
      if (isStalledLoad && getActiveEnginesOnMode(mode, engineId).length === 0 && !hasPendingOnMode(mode, engineId)) {
        // Hard-terminate the stalled worker so orphaned downloads/allocations release memory immediately
        terminateWorkerInstance(mode);
        delete engineWorkerMode[engineId];
      }
      updateEngineState(engineId, {
        status: wasReady ? (stillRunning ? 'running' : 'ready') : 'error',
        progress: wasReady ? 100 : 0,
        statusText: wasReady
          ? stillRunning
            ? formatCurrentRunningText(engineId)
            : 'Errore ultima lettura'
          : isStalledLoad
            ? 'Avvio bloccato · riavviato'
            : 'Errore caricamento',
        error: errorMsg,
      });
      p.reject(new Error(errorMsg));
    }
  });

  w.addEventListener('error', (err) => {
    if (workers[mode] !== w) return;
    const msg = err.message || 'Errore imprevisto nel worker locale.';
    terminateWorkerInstance(mode);
    const erroredEngines = new Set<LocalEngineId>();
    for (const [id, p] of pending.entries()) {
      if (p.workerMode !== mode) continue;
      pending.delete(id);
      pendingRecognizePayloads.delete(id);
      erroredEngines.add(p.engineId);
      p.reject(new Error(msg));
    }
    for (const id of LOCAL_ENGINE_IDS) {
      if (engineWorkerMode[id] !== mode && !erroredEngines.has(id)) continue;
      const st = states[id].status;
      clearRecognizeMeta(id);
      delete engineWorkerMode[id];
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

  return w;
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
      const st = states[engineId].status;
      if (RECOGNITION_ENGINE_MAP[engineId].requiresWebGpu && (st === 'idle' || st === 'cached')) {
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
    const urls = await collectValidCachedModelUrls(undefined, true);
    if (urls.length === 0) return;
    for (const engineId of LOCAL_ENGINE_IDS) {
      if (states[engineId].status !== 'idle') continue;
      if (findCachedDtypeForEngine(urls, engineId) !== null) {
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

export async function loadLocalEngine(
  engineId: LocalEngineId,
  options?: { preferCpu?: boolean },
): Promise<void> {
  if (states[engineId].status === 'unsupported') {
    throw new Error(states[engineId].error || 'Motore non supportato su questo dispositivo.');
  }
  const preferCpu =
    engineId === 'lighton'
      ? (options?.preferCpu ?? sessionLightOnPreferCpu ?? readLightOnPreferCpu())
      : false;
  if (engineId === 'lighton' && options?.preferCpu !== undefined) {
    sessionLightOnPreferCpu = options.preferCpu;
    writeLightOnPreferCpu(options.preferCpu);
  }
  if (states[engineId].status === 'ready' || states[engineId].status === 'running') {
    return;
  }
  const existingLoad = inFlightLoads.get(engineId);
  if (existingLoad) {
    return existingLoad;
  }
  const desiredMode: 'webgpu' | 'wasm' =
    engineId === 'lighton' && preferCpu ? 'wasm' : 'webgpu';
  engineWorkerMode[engineId] = desiredMode;
  const w = ensureWorker(desiredMode);
  const requestId = requestCounter++;
  updateEngineState(engineId, {
    status: 'loading',
    progress: 0,
    statusText: desiredMode === 'wasm' ? 'Avvio CPU stabile…' : 'Avvio download…',
    error: undefined,
    warning: undefined,
  });
  const loadPromise = new Promise<void>((resolve, reject) => {
    pending.set(requestId, {
      engineId,
      workerMode: desiredMode,
      kind: 'load',
      resolve: () => resolve(),
      reject,
    });
    try {
      w.postMessage({ type: 'load', requestId, engineId, preferCpu });
    } catch (err) {
      pending.delete(requestId);
      const message = err instanceof Error ? err.message : 'Errore di comunicazione con il worker locale.';
      updateEngineState(engineId, {
        status: 'error',
        progress: 0,
        statusText: 'Errore avvio',
        error: message,
      });
      reject(err instanceof Error ? err : new Error(message));
    }
  }).finally(() => {
    if (inFlightLoads.get(engineId) === loadPromise) {
      inFlightLoads.delete(engineId);
    }
  });
  inFlightLoads.set(engineId, loadPromise);
  return loadPromise;
}

export async function switchLightOnDevice(device: 'webgpu' | 'wasm'): Promise<void> {
  const preferCpu = device === 'wasm';
  sessionLightOnPreferCpu = preferCpu;
  writeLightOnPreferCpu(preferCpu);
  const current = states.lighton.status;
  if (current === 'running' || current === 'loading') {
    return;
  }
  if (current === 'ready' && states.lighton.device === device) {
    return;
  }
  if (current === 'ready') {
    await deactivateLocalEngine('lighton');
  }
  await loadLocalEngine('lighton', { preferCpu });
}

function maybeTerminateIdleWorker(mode: 'webgpu' | 'wasm') {
  if (!workers[mode] || hasPendingOnMode(mode)) return;
  if (getActiveEnginesOnMode(mode).length === 0) {
    // Terminating the idle backend worker returns WebAssembly linear memory back to the OS
    terminateWorkerInstance(mode);
  }
}

export async function deactivateLocalEngine(engineId: LocalEngineId): Promise<void> {
  const current = states[engineId].status;
  if (current !== 'ready' && current !== 'running') {
    return;
  }
  const mode = getEngineMode(engineId);
  const otherActive = getActiveEnginesOnMode(mode, engineId).length > 0;
  const activeWorker = workers[mode];
  if (!otherActive && !hasPendingOnMode(mode) && activeWorker) {
    terminateWorkerInstance(mode);
    delete engineWorkerMode[engineId];
    const cached = await isEngineFullyCachedInBrowser(engineId);
    updateEngineState(
      engineId,
      cached
        ? {
            status: 'cached',
            progress: 0,
            statusText: 'Disattivato · RAM libera',
            device: undefined,
            error: undefined,
          }
        : makeDefaultStateForEngine(engineId),
    );
    return;
  }
  if (!activeWorker) {
    delete engineWorkerMode[engineId];
    const cached = await isEngineFullyCachedInBrowser(engineId);
    updateEngineState(
      engineId,
      cached
        ? {
            status: 'cached',
            progress: 0,
            statusText: 'Disattivato · RAM libera',
            device: undefined,
            error: undefined,
          }
        : makeDefaultStateForEngine(engineId),
    );
    return;
  }
  const requestId = requestCounter++;
  await new Promise<void>((resolve) => {
    pending.set(requestId, {
      engineId,
      workerMode: mode,
      kind: 'unload',
      resolve: () => resolve(),
      reject: () => resolve(),
    });
    activeWorker.postMessage({ type: 'unload', requestId, engineId, clearCache: false });
  });
  maybeTerminateIdleWorker(mode);
}

export async function unloadLocalEngine(engineId: LocalEngineId): Promise<void> {
  const mode = getEngineMode(engineId);
  // Abort pending UI waiters immediately if the user cancels a download
  for (const [id, p] of pending.entries()) {
    if (p.engineId === engineId) {
      pending.delete(id);
      pendingRecognizePayloads.delete(id);
      clearRecognizeMeta(p.engineId, id);
      p.reject(new Error('Caricamento annullato.'));
    }
  }
  if (states[engineId].status === 'loading') {
    // Hard-terminate only this backend worker so active fetch/download stops right away
    // without disrupting models running on the other backend worker.
    for (const [id, p] of pending.entries()) {
      if (p.workerMode !== mode) continue;
      pending.delete(id);
      pendingRecognizePayloads.delete(id);
      clearRecognizeMeta(p.engineId, id);
      p.reject(new Error('Caricamento annullato.'));
    }
    terminateWorkerInstance(mode);
    for (const id of LOCAL_ENGINE_IDS) {
      if (id !== engineId && engineWorkerMode[id] !== mode) continue;
      const st = states[id].status;
      clearRecognizeMeta(id);
      delete engineWorkerMode[id];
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
  const activeWorker = workers[mode];
  if (!activeWorker) {
    clearRecognizeMeta(engineId);
    delete engineWorkerMode[engineId];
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
      workerMode: mode,
      kind: 'unload',
      resolve: () => resolve(),
      reject: () => resolve(),
    });
    activeWorker.postMessage({ type: 'unload', requestId, engineId, clearCache: true });
  });
  maybeTerminateIdleWorker(mode);
}

/**
 * Hard-restarts only the backend worker hosting `engineId` (leaving the other
 * backend worker untouched), aborting any hung inference and keeping weights
 * cached so recovery is instant.
 */
export async function restartLocalEngine(engineId: LocalEngineId): Promise<void> {
  const mode = getEngineMode(engineId);
  rejectPendingForMode(mode, 'Motore locale riavviato.');
  terminateWorkerInstance(mode);
  const affected: LocalEngineId[] = [];
  for (const id of LOCAL_ENGINE_IDS) {
    if (id !== engineId && engineWorkerMode[id] !== mode) continue;
    affected.push(id);
    clearRecognizeMeta(id);
    delete engineWorkerMode[id];
  }
  for (const id of affected) {
    const cached = await isEngineFullyCachedInBrowser(id);
    updateEngineState(
      id,
      cached
        ? {
            status: 'cached',
            progress: 0,
            statusText: 'Riavviato · pronto in cache',
            device: undefined,
            error: undefined,
            warning: undefined,
          }
        : makeDefaultStateForEngine(id),
    );
  }
}

export interface OcrCanvasLayout {
  outW: number;
  outH: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  strokeWidth: number;
}

/**
 * Computes a Pixtral-friendly (28px patch aligned) canvas layout with bold,
 * document-like pen strokes and balanced whitespace margins for both small
 * 100%-zoom words and large zoomed-out drawings (e.g. 34% zoom).
 */
export function computeOcrCanvasLayout(
  rawSpanX: number,
  rawSpanY: number,
  maxWidth = 1008,
  maxHeight = 392,
): OcrCanvasLayout {
  const safeSpanX = Math.max(rawSpanX, 1);
  const safeSpanY = Math.max(rawSpanY, 1);
  const spanX = Math.max(safeSpanX, 24);
  const spanY = Math.max(safeSpanY, 24);
  const aspect = spanX / spanY;

  // Normal words/lines render crisp at ~140px tall so accents/dots stay sharp;
  // square/tall blocks (fractions, single tall symbols) keep extra vertical resolution (~180px).
  const targetGlyphH = aspect >= 1.35 ? 140 : 180;
  const estScale = Math.max(0.32, Math.min(2.6, targetGlyphH / spanY));
  const estPadOut = Math.max(30, Math.min(56, Math.round(Math.min(spanX, spanY) * estScale * 0.30)));
  const maxAllowedW = Math.max(140, Math.floor(maxWidth / 28) * 28);
  const maxAllowedH = Math.max(112, Math.floor(maxHeight / 28) * 28);

  const capScaleW = Math.max(0.01, (maxAllowedW - estPadOut * 2) / spanX);
  const capScaleH = Math.max(0.01, (maxAllowedH - estPadOut * 2) / spanY);
  const fitCap = Math.min(capScaleW, capScaleH);
  const desiredScale = Math.max(0.28, Math.min(2.6, targetGlyphH / spanY));
  const scale = Math.min(desiredScale, fitCap);

  const renderedGlyphW = spanX * scale;
  const renderedGlyphH = spanY * scale;
  const preferredPad = Math.max(
    30,
    Math.min(56, Math.round(Math.min(renderedGlyphW, renderedGlyphH) * 0.30)),
  );
  const maxPadW = Math.max(0, Math.floor((maxAllowedW - safeSpanX * scale) * 0.5));
  const maxPadH = Math.max(0, Math.floor((maxAllowedH - safeSpanY * scale) * 0.5));
  const padOut = Math.min(preferredPad, maxPadW, maxPadH);

  // Align strictly to Pixtral's 28px merged patch grid (zero aspect-ratio stretching).
  const align28 = (v: number, minV: number, maxV: number) =>
    Math.max(minV, Math.min(maxV, Math.ceil(v / 28) * 28));
  const outW = align28(safeSpanX * scale + padOut * 2, 140, maxAllowedW);
  const outH = align28(safeSpanY * scale + padOut * 2, 112, maxAllowedH);
  const offsetX = Math.max(0, (outW - safeSpanX * scale) * 0.5);
  const offsetY = Math.max(0, (outH - safeSpanY * scale) * 0.5);

  // Empirically tuned pen thickness (~3.1% of rendered glyph height) for LightOnOCR-3:
  // thicker strokes (5-7px) close tight gaps like I+A into H/CHAD, while ~3% keeps every letter distinct.
  const strokeWidth = Math.max(
    2.2,
    Math.min(4.0, Math.max(2.4, safeSpanY * scale * 0.031)),
  );
  return { outW, outH, scale, offsetX, offsetY, strokeWidth };
}

/**
 * Renders handwritten strokes onto a crisp white, high-contrast canvas tailored
 * for LightOnOCR-3, GLM-OCR, and Qwen3.5 vision encoders.
 */
export function renderStrokesForOcr(
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
  maxWidth = 1008,
  maxHeight = 392,
): string | null {
  const usable = strokes.filter((s) => s.points.length >= 1);
  if (usable.length === 0 || isLikelyNonTextStroke(usable)) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let totalPoints = 0;
  for (const s of usable) {
    totalPoints += s.points.length;
    const [bx0, by0, bx1, by1] = boundingBox(s.points);
    if (!Number.isFinite(bx0) || !Number.isFinite(by0)) continue;
    minX = Math.min(minX, bx0);
    minY = Math.min(minY, by0);
    maxX = Math.max(maxX, bx1);
    maxY = Math.max(maxY, by1);
  }
  if (!Number.isFinite(minX)) return null;

  const rawSpanX = Math.max(maxX - minX, 1);
  const rawSpanY = Math.max(maxY - minY, 1);
  // Skip lone tiny dots/specks that trigger figure captioning hallucinations in VLMs
  if (usable.length === 1 && totalPoints < 3 && rawSpanX < 10 && rawSpanY < 10) {
    return null;
  }

  const { outW, outH, scale, offsetX, offsetY, strokeWidth } = computeOcrCanvasLayout(
    rawSpanX,
    rawSpanY,
    maxWidth,
    maxHeight,
  );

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

export const LOCAL_RECOGNITION_TIMEOUT_MS = 45_000;

export async function recognizeWithLocalEngine(
  engineId: LocalEngineId,
  imageDataUrl: string,
  language: 'it' | 'en',
  signal?: AbortSignal,
  maxExpectedChars?: number,
): Promise<{
  text: string;
  rawText: string;
  elapsedMs: number;
  isMathModel: boolean;
  truncatedByLength?: boolean;
}> {
  if (!isLocalEngineReady(engineId)) {
    throw new Error(`${RECOGNITION_ENGINE_MAP[engineId].label} non è ancora pronto.`);
  }
  if (signal?.aborted) {
    const abortErr = new Error('Richiesta annullata.');
    abortErr.name = 'AbortError';
    throw abortErr;
  }
  const mode = getEngineMode(engineId);
  const w = ensureWorker(mode);
  const requestId = requestCounter++;
  const isMathModel = Boolean(RECOGNITION_ENGINE_MAP[engineId].isMathOnly);
  activeRecognizeMeta[engineId] = {
    requestId,
    startedAt: Date.now(),
    phase: 'image',
    tokens: 0,
    isMathOnly: isMathModel,
  };
  updateEngineState(engineId, {
    status: 'running',
    statusText: formatCurrentRunningText(engineId),
    error: undefined,
  });
  syncRecognizeHeartbeat();

  const res = await new Promise<{ text?: string; elapsedMs?: number }>((resolve, reject) => {
    const cancelRequest = (err: Error, isTimeout = false) => {
      if (!pending.has(requestId)) return;
      const targetMode = pending.get(requestId)?.workerMode ?? mode;
      const stalledPhase = activeRecognizeMeta[engineId];
      const stalledPhaseLabel = stalledPhase
        ? formatRecognizeStatusText(
            stalledPhase.phase,
            stalledPhase.tokens,
            Math.floor((Date.now() - stalledPhase.startedAt) / 1000),
            stalledPhase.isMathOnly,
          ).replace(/…/g, '')
        : 'inferenza';
      pending.delete(requestId);
      pendingRecognizePayloads.delete(requestId);
      clearRecognizeMeta(engineId, requestId);
      try {
        workers[targetMode]?.postMessage({ type: 'cancel', requestId });
      } catch {
        // Ignore postMessage failure if worker was terminated
      }
      const stillRunning = countPendingRecognize(engineId) > 0;
      const currentDevice = states[engineId].device;
      if (currentDevice !== undefined) {
        updateEngineState(engineId, {
          status: stillRunning ? 'running' : 'ready',
          statusText: stillRunning
            ? formatCurrentRunningText(engineId)
            : formatReadyStatusText(currentDevice),
        });
      }
      if (isTimeout) {
        probeWorkerLivenessAfterTimeout(targetMode, engineId, stalledPhaseLabel);
      }
      reject(err);
    };
    const onAbort = () => {
      const abortErr = new Error('Richiesta annullata.');
      abortErr.name = 'AbortError';
      cancelRequest(abortErr, false);
    };
    const timeoutId = globalThis.setTimeout(() => {
      cancelRequest(
        new Error(`Timeout riconoscimento locale (${RECOGNITION_ENGINE_MAP[engineId].label}).`),
        true,
      );
    }, LOCAL_RECOGNITION_TIMEOUT_MS);
    const cleanup = () => {
      globalThis.clearTimeout(timeoutId);
      pendingRecognizePayloads.delete(requestId);
      signal?.removeEventListener('abort', onAbort);
    };
    pendingRecognizePayloads.set(requestId, { imageDataUrl, language });
    pending.set(requestId, {
      engineId,
      workerMode: mode,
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
    try {
      w.postMessage({
        type: 'recognize',
        requestId,
        engineId,
        imageDataUrl,
        language,
      });
    } catch (err) {
      const error = err instanceof Error ? err : new Error('Errore invio richiesta al worker locale.');
      cancelRequest(error, false);
    }
  });

  const rawText = res.text ?? '';
  const cleaned = cleanLocalModelOutput(rawText, isMathModel, maxExpectedChars);
  const truncatedByLength =
    !cleaned &&
    !isMathModel &&
    typeof maxExpectedChars === 'number' &&
    maxExpectedChars > 0 &&
    cleanLocalModelOutput(rawText, isMathModel).length > maxExpectedChars;
  return {
    text: cleaned,
    rawText,
    elapsedMs: res.elapsedMs ?? 0,
    isMathModel,
    ...(truncatedByLength ? { truncatedByLength: true } : {}),
  };
}
