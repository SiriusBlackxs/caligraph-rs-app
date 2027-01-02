import { boundingBox } from './geometry';
import { isLikelyNonTextStroke } from './digitalInk';
import { cleanLocalModelOutput } from './latexFormat';
import { readStorageItem, removeStorageItem, writeStorageItem } from './preferences';
import {
  ENGINE_PREFER_CPU_STORAGE_PREFIX,
  LIGHTON_MANUAL_CPU_STORAGE_KEY,
  LIGHTON_PREFER_CPU_STORAGE_KEY,
  LOCAL_ENGINE_IDS,
  RECOGNITION_ENGINE_MAP,
  collectValidCachedModelUrls,
  createInitialLocalEngineState,
  findCachedDtypeForEngine,
  formatRecognizeStatusText,
  getEngineRecognizeTimeoutMs,
  isEngineNotReadyError,
  isValidLocalEngineId,
  isWebGpuSupported,
  resolveDefaultPreferCpu,
  shouldProbeWebGpuOnPlatform,
  urlMatchesModelId,
  type LocalEngineId,
  type LocalEngineState,
  type RecognizePhase,
} from './recognitionEngines';
import type { StrokePoint } from './types';
import {
  computeVisionCanvasLayout,
  planHorizontalOcrChunks,
  stitchOverlappingOcrChunks,
  validatePixelImage,
  type OcrPixelImage,
} from './visionEncode';

export type { OcrPixelImage };
export type LocalEngineStates = Record<LocalEngineId, LocalEngineState>;

export interface OcrCanvasLayout {
  outW: number;
  outH: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  strokeWidth: number;
}

export const LOCAL_RECOGNITION_TIMEOUT_MS = 45_000;
const CANCEL_ABORT_GRACE_MS = 4_000;
const LOAD_IDLE_TIMEOUT_MS = 90_000;
const LOAD_INIT_WEBGPU_TIMEOUT_MS = 45_000;

type StateListener = (states: LocalEngineStates) => void;

interface WorkerSession {
  id: number;
  mode: 'webgpu' | 'wasm';
  worker: Worker;
  loadedEngineId: LocalEngineId | null;
  device: 'webgpu' | 'wasm' | null;
}

interface LoadJob {
  requestId: number;
  engineId: LocalEngineId;
  workerMode: 'webgpu' | 'wasm';
  timeoutId: ReturnType<typeof setTimeout> | null;
  resolve: (device: 'webgpu' | 'wasm') => void;
  reject: (err: Error) => void;
}

interface RecognizeJob {
  requestId: number;
  engineId: LocalEngineId;
  pixels?: OcrPixelImage;
  imageDataUrl?: string;
  language: 'it' | 'en';
  signal?: AbortSignal;
  onAbort?: () => void;
  settled: boolean;
  cancelled: boolean;
  startedAt: number;
  phase: RecognizePhase;
  tokens: number;
  isMathOnly: boolean;
  clusterId?: number;
  maxNewTokens?: number;
  timeoutId: ReturnType<typeof setTimeout> | null;
  resolve: (value: { text: string; elapsedMs: number; confidence?: number }) => void;
  reject: (err: Error) => void;
}

interface UnloadJob {
  requestId: number;
  engineId: LocalEngineId;
  resolve: () => void;
}

// ---------------------------------------------------------------------------
// Storage & WebGPU capability helpers
// ---------------------------------------------------------------------------

function cleanupLegacyLightOnStorage(): void {
  removeStorageItem(LIGHTON_PREFER_CPU_STORAGE_KEY);
  removeStorageItem(LIGHTON_MANUAL_CPU_STORAGE_KEY);
}

function readEnginePreferCpu(engineId: LocalEngineId): boolean {
  if (engineId === 'ppocr') return true;
  cleanupLegacyLightOnStorage();
  return resolveDefaultPreferCpu(
    readStorageItem(`${ENGINE_PREFER_CPU_STORAGE_PREFIX}${engineId}`),
    undefined,
    undefined,
    readSessionWebGpuProbe(),
  );
}

function writeEnginePreferCpu(engineId: LocalEngineId, preferCpu: boolean): void {
  cleanupLegacyLightOnStorage();
  const key = `${ENGINE_PREFER_CPU_STORAGE_PREFIX}${engineId}`;
  // Persist explicit '0' when user opts into WebGPU so platform defaults never override it
  writeStorageItem(key, preferCpu ? '1' : '0');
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

async function clearModelCacheOnMainThread(engineId: LocalEngineId): Promise<void> {
  const modelId = RECOGNITION_ENGINE_MAP[engineId].modelId;
  if (!modelId || typeof caches === 'undefined') return;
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
    // Best-effort cleanup
  }
}

const WEBGPU_PROBE_SESSION_KEY = 'caligraph.webgpuProbe.v1';
const WEBGPU_PROBE_TIMEOUT_MS = 2500;
let cachedProbeResult: 'gpu' | 'cpu' | null = null;
let webGpuAdapterPromise: Promise<boolean> | null = null;

function readSessionWebGpuProbe(): 'gpu' | 'cpu' | null {
  if (cachedProbeResult) return cachedProbeResult;
  try {
    if (typeof sessionStorage !== 'undefined') {
      const val = sessionStorage.getItem(WEBGPU_PROBE_SESSION_KEY);
      if (val === 'gpu' || val === 'cpu') {
        cachedProbeResult = val;
        return val;
      }
    }
  } catch {
    // Ignore restricted storage environments
  }
  return null;
}

function writeSessionWebGpuProbe(result: 'gpu' | 'cpu'): void {
  cachedProbeResult = result;
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(WEBGPU_PROBE_SESSION_KEY, result);
    }
  } catch {
    // Ignore restricted storage environments
  }
}

interface MinimalGpuDevice {
  lost?: Promise<{ reason?: string; message?: string }>;
  createBuffer?: (desc: { size: number; usage: number }) => {
    destroy?: () => void;
    mapAsync?: (mode: number) => Promise<void>;
    getMappedRange?: () => ArrayBuffer;
    unmap?: () => void;
  };
  createShaderModule?: (desc: { code: string }) => unknown;
  createComputePipeline?: (desc: unknown) => {
    getBindGroupLayout: (idx: number) => unknown;
  };
  createBindGroup?: (desc: unknown) => unknown;
  createCommandEncoder?: () => {
    beginComputePass: () => {
      setPipeline: (p: unknown) => void;
      setBindGroup: (idx: number, bg: unknown) => void;
      dispatchWorkgroups: (x: number) => void;
      end: () => void;
    };
    copyBufferToBuffer: (
      src: unknown,
      srcOffset: number,
      dst: unknown,
      dstOffset: number,
      size: number,
    ) => void;
    finish: () => unknown;
  };
  queue?: {
    submit: (cmds: unknown[]) => void;
  };
  destroy?: () => void;
}

/**
 * Runs a fast, self-contained 1-invocation WGSL compute micro-shader with a short
 * timeout so experimental platforms (e.g. desktop Linux) auto-enable WebGPU when
 * the hardware driver truly works, and fall back cleanly to CPU WASM otherwise.
 */
function hasUsableWebGpuAdapter(): Promise<boolean> {
  if (!isWebGpuSupported()) return Promise.resolve(false);
  const existing = readSessionWebGpuProbe();
  if (existing !== null) return Promise.resolve(existing === 'gpu');
  if (!webGpuAdapterPromise) {
    webGpuAdapterPromise = (async () => {
      let device: MinimalGpuDevice | null = null;
      let timerId: ReturnType<typeof setTimeout> | null = null;
      const runProbe = async (): Promise<boolean> => {
        const gpu = (
          navigator as unknown as {
            gpu?: {
              requestAdapter?: () => Promise<unknown | null>;
            };
          }
        ).gpu;
        const adapter = (await gpu?.requestAdapter?.()) as
          | {
              isFallbackAdapter?: boolean;
              info?: { isFallbackAdapter?: boolean };
              requestDevice?: () => Promise<unknown>;
            }
          | null
          | undefined;
        if (!adapter) return false;
        if (adapter.isFallbackAdapter || adapter.info?.isFallbackAdapter) return false;
        if (typeof adapter.requestDevice !== 'function') return true;
        device = (await adapter.requestDevice()) as MinimalGpuDevice | null;
        if (
          !device ||
          typeof device.createBuffer !== 'function' ||
          typeof device.createShaderModule !== 'function' ||
          typeof device.createComputePipeline !== 'function' ||
          typeof device.createBindGroup !== 'function' ||
          typeof device.createCommandEncoder !== 'function' ||
          !device.queue
        ) {
          return Boolean(device);
        }
        let deviceLost = false;
        device.lost?.then(() => {
          deviceLost = true;
        }).catch(() => {
          deviceLost = true;
        });

        const STORAGE = 0x0080;
        const COPY_SRC = 0x0004;
        const COPY_DST = 0x0008;
        const MAP_READ = 0x0001;

        const outBuf = device.createBuffer({ size: 4, usage: STORAGE | COPY_SRC });
        const stageBuf = device.createBuffer({ size: 4, usage: MAP_READ | COPY_DST });
        try {
          const module = device.createShaderModule({
            code: '@group(0) @binding(0) var<storage, read_write> out: array<u32>; @compute @workgroup_size(1) fn main() { out[0] = 42u; }',
          });
          const pipeline = device.createComputePipeline({
            layout: 'auto',
            compute: { module, entryPoint: 'main' },
          });
          const bindGroup = device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: { buffer: outBuf } }],
          });
          const encoder = device.createCommandEncoder();
          const pass = encoder.beginComputePass();
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, bindGroup);
          pass.dispatchWorkgroups(1);
          pass.end();
          encoder.copyBufferToBuffer(outBuf, 0, stageBuf, 0, 4);
          device.queue.submit([encoder.finish()]);
          if (typeof stageBuf.mapAsync !== 'function' || typeof stageBuf.getMappedRange !== 'function') {
            return !deviceLost;
          }
          await stageBuf.mapAsync(1 /* MAP_READ */);
          const result = new Uint32Array(stageBuf.getMappedRange())[0];
          stageBuf.unmap?.();
          return !deviceLost && result === 42;
        } finally {
          outBuf.destroy?.();
          stageBuf.destroy?.();
        }
      };

      try {
        const timeoutPromise = new Promise<'gpu' | 'cpu' | 'timeout'>((resolve) => {
          timerId = setTimeout(() => resolve('timeout'), WEBGPU_PROBE_TIMEOUT_MS);
        });
        const outcome = await Promise.race([
          runProbe().then((ok): 'gpu' | 'cpu' => (ok ? 'gpu' : 'cpu')),
          timeoutPromise,
        ]);
        if (outcome === 'timeout') {
          // Transient timeout (e.g. cold GPU process / background tab) should not pin CPU permanently
          webGpuAdapterPromise = null;
          return false;
        }
        writeSessionWebGpuProbe(outcome);
        return outcome === 'gpu';
      } catch {
        writeSessionWebGpuProbe('cpu');
        return false;
      } finally {
        if (timerId !== null) clearTimeout(timerId);
        try {
          (device as MinimalGpuDevice | null)?.destroy?.();
        } catch {
          // Ignore driver teardown errors
        }
      }
    })();
  }
  return webGpuAdapterPromise;
}

// ---------------------------------------------------------------------------
// Module state (single authoritative worker + explicit FIFO recognize queue)
// ---------------------------------------------------------------------------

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
    ppocr: makeDefaultStateForEngine('ppocr'),
    lfm: makeDefaultStateForEngine('lfm'),
    qwen35: makeDefaultStateForEngine('qwen35'),
    lighton4b: makeDefaultStateForEngine('lighton4b'),
    texteller: makeDefaultStateForEngine('texteller'),
  };
}

function cloneStates(src: LocalEngineStates): LocalEngineStates {
  return {
    ppocr: { ...src.ppocr },
    lfm: { ...src.lfm },
    qwen35: { ...src.qwen35 },
    lighton4b: { ...src.lighton4b },
    texteller: { ...src.texteller },
  };
}

let states: LocalEngineStates = createInitialStates();
const listeners = new Set<StateListener>();
const sessionPreferCpu: Partial<Record<LocalEngineId, boolean>> = {};

let sessionSeq = 1;
let requestSeq = 1;
let workerSession: WorkerSession | null = null;

let activeLoad: LoadJob | null = null;
let activeUnload: UnloadJob | null = null;
let activeRecognize: RecognizeJob | null = null;
const recognizeQueue: RecognizeJob[] = [];
let inFlightLoadPromise: {
  engineId: LocalEngineId;
  preferCpu: boolean;
  promise: Promise<void>;
} | null = null;
const loadGenerations: Partial<Record<LocalEngineId, number>> = {};
let fallbackInProgress = false;

let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

function notify() {
  const snapshot = cloneStates(states);
  for (const listener of listeners) {
    listener(snapshot);
  }
}

function updateEngineState(engineId: LocalEngineId, patch: Partial<LocalEngineState>) {
  const prev = states[engineId];
  let changed = false;
  for (const key of Object.keys(patch) as Array<keyof LocalEngineState>) {
    if (prev[key] !== patch[key]) {
      changed = true;
      break;
    }
  }
  if (!changed) return;
  states = {
    ...states,
    [engineId]: {
      ...prev,
      ...patch,
    },
  };
  notify();
}

function formatActiveRecognizeStatus(job: RecognizeJob): string {
  const elapsedSec = Math.max(0, Math.floor((Date.now() - job.startedAt) / 1000));
  const base = formatRecognizeStatusText(job.phase, job.tokens, elapsedSec, job.isMathOnly);
  const queuedForEngine = recognizeQueue.filter((q) => q.engineId === job.engineId).length;
  return queuedForEngine > 0 ? `${base} (${queuedForEngine} in coda)` : base;
}

function syncHeartbeat() {
  const job = activeRecognize;
  const shouldRun = Boolean(job && !job.cancelled && !fallbackInProgress && states[job.engineId].status === 'running');
  if (shouldRun && heartbeatTimer === null) {
    heartbeatTimer = globalThis.setInterval(() => {
      const cur = activeRecognize;
      if (!cur || cur.cancelled || fallbackInProgress || states[cur.engineId].status !== 'running') {
        if (heartbeatTimer !== null) {
          globalThis.clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        return;
      }
      const nextText = formatActiveRecognizeStatus(cur);
      if (states[cur.engineId].statusText !== nextText) {
        updateEngineState(cur.engineId, { statusText: nextText });
      }
    }, 2000);
  } else if (!shouldRun && heartbeatTimer !== null) {
    globalThis.clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function clearJobTimeout(job: RecognizeJob | null) {
  if (job && job.timeoutId !== null) {
    globalThis.clearTimeout(job.timeoutId);
    job.timeoutId = null;
  }
}

function detachAbort(job: RecognizeJob) {
  if (job.signal && job.onAbort) {
    job.signal.removeEventListener('abort', job.onAbort);
    job.onAbort = undefined;
  }
}

function settleRecognizeReject(job: RecognizeJob, err: Error) {
  clearJobTimeout(job);
  detachAbort(job);
  if (job.settled) return;
  job.settled = true;
  job.reject(err);
}

function settleRecognizeResolve(
  job: RecognizeJob,
  val: { text: string; elapsedMs: number; confidence?: number },
) {
  clearJobTimeout(job);
  detachAbort(job);
  if (job.settled) return;
  job.settled = true;
  job.resolve(val);
}

function clearLoadTimeout(job: LoadJob | null) {
  if (job && job.timeoutId !== null) {
    globalThis.clearTimeout(job.timeoutId);
    job.timeoutId = null;
  }
}

function armLoadWatchdog(job: LoadJob, progress: number) {
  clearLoadTimeout(job);
  const timeoutMs =
    job.workerMode === 'webgpu' && progress >= 99
      ? LOAD_INIT_WEBGPU_TIMEOUT_MS
      : LOAD_IDLE_TIMEOUT_MS;
  job.timeoutId = globalThis.setTimeout(() => {
    job.timeoutId = null;
    if (activeLoad !== job) return;
    if (job.workerMode === 'webgpu') {
      activeLoad = null;
      triggerCpuFallback(job.engineId, 'gpu_timeout', job, null);
      return;
    }
    const msg = `L'avvio di ${RECOGNITION_ENGINE_MAP[job.engineId].label} non rispondeva ed è stato interrotto. Riprova.`;
    terminateSession(msg);
    updateEngineState(job.engineId, {
      status: 'error',
      progress: 0,
      device: undefined,
      statusText: 'Avvio bloccato · riavviato',
      error: msg,
    });
  }, timeoutMs);
}

function terminateSession(reason?: string) {
  const dead = workerSession;
  workerSession = null;
  fallbackInProgress = false;
  if (dead) {
    try {
      dead.worker.terminate();
    } catch {
      // Ignore terminate errors
    }
  }
  const err = reason ? new Error(reason) : new Error('Motore locale interrotto.');
  if (activeLoad) {
    const job = activeLoad;
    activeLoad = null;
    clearLoadTimeout(job);
    job.reject(err);
  }
  if (activeUnload) {
    const job = activeUnload;
    activeUnload = null;
    job.resolve();
  }
  if (activeRecognize) {
    const job = activeRecognize;
    activeRecognize = null;
    settleRecognizeReject(job, err);
  }
  while (recognizeQueue.length > 0) {
    const q = recognizeQueue.shift()!;
    settleRecognizeReject(q, err);
  }
  syncHeartbeat();
}

function resetReadyStateToCached(engineId: LocalEngineId, error?: string, statusText = 'Riattiva modello') {
  updateEngineState(engineId, {
    status: 'cached',
    progress: 0,
    device: undefined,
    statusText,
    error,
  });
  void (async () => {
    const cached = await isEngineFullyCachedInBrowser(engineId);
    if (!cached && states[engineId].status === 'cached' && states[engineId].error === error) {
      updateEngineState(engineId, {
        ...makeDefaultStateForEngine(engineId),
        error,
      });
    }
  })();
}

function restoreReadyStatusAfterJob(engineId: LocalEngineId, lastError?: string) {
  const session = workerSession;
  if (!session || session.loadedEngineId !== engineId || !session.device) {
    return;
  }
  updateEngineState(engineId, {
    status: 'ready',
    progress: 100,
    device: session.device,
    statusText: lastError ? 'Errore ultima lettura' : formatReadyStatusText(session.device),
    ...(lastError ? { error: lastError } : { error: undefined }),
  });
}

// ---------------------------------------------------------------------------
// Queue dispatching & automatic GPU -> CPU fallback
// ---------------------------------------------------------------------------

function startRecognizeTimeout(job: RecognizeJob, session: WorkerSession) {
  clearJobTimeout(job);
  job.timeoutId = globalThis.setTimeout(() => {
    job.timeoutId = null;
    if (activeRecognize !== job || job.cancelled || fallbackInProgress) return;
    const elapsedSec = Math.max(0, Math.floor((Date.now() - job.startedAt) / 1000));
    const phaseLabel = formatRecognizeStatusText(
      job.phase,
      job.tokens,
      elapsedSec,
      job.isMathOnly,
    ).replace(/…/g, '');
    // Async WebGPU hangs still answer ping/pong, so always recycle the wedged worker
    // and switch automatically to stable CPU mode, retrying the active job on CPU
    // (keep job.cancelled = false so CPU fallback does not leave the promise hanging).
    if (session.mode === 'webgpu') {
      activeRecognize = null;
      syncHeartbeat();
      triggerCpuFallback(job.engineId, 'gpu_timeout', null, job);
      return;
    }

    job.cancelled = true;
    activeRecognize = null;
    syncHeartbeat();
    const reason = `Timeout riconoscimento locale (${RECOGNITION_ENGINE_MAP[job.engineId].label}, ${phaseLabel}): motore riavviato, i file restano in cache.`;
    settleRecognizeReject(job, new Error(reason));
    terminateSession(reason);
    resetReadyStateToCached(job.engineId, reason, 'Riavviato · pronto in cache');
  }, getEngineRecognizeTimeoutMs(job.engineId, LOCAL_RECOGNITION_TIMEOUT_MS));
}

function armCancelGraceTimeout(job: RecognizeJob, session: WorkerSession) {
  clearJobTimeout(job);
  const graceMs = session.mode === 'wasm' ? 2_500 : CANCEL_ABORT_GRACE_MS;
  job.timeoutId = globalThis.setTimeout(() => {
    job.timeoutId = null;
    if (activeRecognize !== job || fallbackInProgress) return;
    activeRecognize = null;
    syncHeartbeat();
    const reason = `Il motore ${RECOGNITION_ENGINE_MAP[job.engineId].label} era bloccato durante l'annullamento ed è stato riavviato.`;
    terminateSession(reason);
    resetReadyStateToCached(job.engineId, reason, 'Riavviato · pronto in cache');
  }, graceMs);
}

function sendRecognizeToWorker(job: RecognizeJob, session: WorkerSession) {
  job.startedAt = Date.now();
  job.phase = 'image';
  job.tokens = 0;
  updateEngineState(job.engineId, {
    status: 'running',
    progress: 100,
    device: session.device ?? session.mode,
    statusText: formatActiveRecognizeStatus(job),
    error: undefined,
  });
  syncHeartbeat();
  startRecognizeTimeout(job, session);

  try {
    if (job.pixels) {
      // On WebGPU, keep a copy so an automatic CPU retry still has intact pixel data.
      // On WASM, transfer ownership directly with zero copy.
      const src = job.pixels.data;
      const canZeroCopy =
        session.mode === 'wasm' &&
        src.byteOffset === 0 &&
        src.byteLength === src.buffer.byteLength;
      const payloadData = canZeroCopy ? src : src.slice();
      const { width, height, inkRatio } = job.pixels;
      if (canZeroCopy) {
        job.pixels = undefined;
      }
      session.worker.postMessage(
        {
          type: 'recognize',
          sessionId: session.id,
          requestId: job.requestId,
          engineId: job.engineId,
          language: job.language,
          ...(job.maxNewTokens !== undefined ? { maxNewTokens: job.maxNewTokens } : {}),
          pixels: {
            width,
            height,
            data: payloadData,
            ...(inkRatio !== undefined ? { inkRatio } : {}),
          },
        },
        [payloadData.buffer],
      );
    } else {
      session.worker.postMessage({
        type: 'recognize',
        sessionId: session.id,
        requestId: job.requestId,
        engineId: job.engineId,
        language: job.language,
        ...(job.maxNewTokens !== undefined ? { maxNewTokens: job.maxNewTokens } : {}),
        imageDataUrl: job.imageDataUrl,
      });
    }
  } catch (err) {
    activeRecognize = null;
    syncHeartbeat();
    const error = err instanceof Error ? err : new Error('Errore invio richiesta al worker locale.');
    settleRecognizeReject(job, error);
    restoreReadyStatusAfterJob(job.engineId, error.message);
    pumpRecognizeQueue();
  }
}

function pumpRecognizeQueue() {
  if (activeRecognize || activeLoad || activeUnload || fallbackInProgress) return;
  while (recognizeQueue.length > 0) {
    const next = recognizeQueue.shift()!;
    if (next.cancelled || next.settled) continue;
    const session = workerSession;
    if (!session || session.loadedEngineId !== next.engineId || !session.device) {
      const errorMsg = `${RECOGNITION_ENGINE_MAP[next.engineId].label} non è ancora pronto.`;
      if (!session || session.loadedEngineId !== next.engineId) {
        resetReadyStateToCached(next.engineId, errorMsg);
      }
      settleRecognizeReject(next, new Error(errorMsg));
      continue;
    }
    activeRecognize = next;
    sendRecognizeToWorker(next, session);
    return;
  }
  syncHeartbeat();
}

function triggerCpuFallback(
  engineId: LocalEngineId,
  reason: string,
  originLoad: LoadJob | null,
  originRecognize: RecognizeJob | null,
) {
  const engineMeta = RECOGNITION_ENGINE_MAP[engineId];
  sessionPreferCpu[engineId] = true;
  fallbackInProgress = true;

  if (originRecognize) {
    clearJobTimeout(originRecognize);
  }
  syncHeartbeat();

  // Kill the old WebGPU worker cleanly before creating the pure-CPU WASM worker
  const dead = workerSession;
  workerSession = null;
  if (dead) {
    try {
      dead.worker.terminate();
    } catch {
      // Ignore terminate errors
    }
  }

  const statusText =
    reason === 'gpu_nan'
      ? 'GPU instabile · avvio CPU…'
      : reason === 'device_lost'
        ? 'GPU persa · avvio CPU…'
        : reason === 'gpu_timeout'
          ? 'GPU lenta/bloccata · avvio CPU…'
          : 'GPU non disponibile · avvio CPU…';
  const note =
    reason === 'gpu_nan'
      ? 'La GPU ha restituito valori errati (NaN): passaggio automatico a CPU stabile.'
      : reason === 'device_lost'
        ? 'La GPU del browser si è interrotta: passaggio automatico a CPU stabile.'
        : reason === 'gpu_timeout'
          ? 'WebGPU non rispondeva in tempo: passaggio automatico a CPU stabile.'
          : 'WebGPU non utilizzabile su questo dispositivo: attivo in modalità CPU stabile.';

  updateEngineState(engineId, {
    status: 'loading',
    progress: 99,
    device: undefined,
    statusText,
    error: undefined,
  });

  const cpuSession = createWorkerSession('wasm');
  const loadReqId = requestSeq++;
  activeLoad = {
    requestId: loadReqId,
    engineId,
    workerMode: 'wasm',
    timeoutId: null,
    resolve: () => {
      fallbackInProgress = false;
      if (originRecognize && !originRecognize.cancelled && !originRecognize.settled) {
        updateEngineState(engineId, {
          status: 'running',
          progress: 100,
          device: 'wasm',
          statusText: formatActiveRecognizeStatus(originRecognize),
          error: undefined,
          warning: note,
        });
        activeRecognize = originRecognize;
        sendRecognizeToWorker(originRecognize, cpuSession);
        return;
      }
      if (originLoad) {
        updateEngineState(engineId, {
          status: 'ready',
          progress: 100,
          device: 'wasm',
          statusText: formatReadyStatusText('wasm'),
          error: undefined,
          warning: note,
        });
        originLoad.resolve('wasm');
      } else {
        updateEngineState(engineId, {
          status: 'ready',
          progress: 100,
          device: 'wasm',
          statusText: formatReadyStatusText('wasm'),
          error: undefined,
          warning: note,
        });
      }
      pumpRecognizeQueue();
    },
    reject: (err) => {
      fallbackInProgress = false;
      if (originRecognize) {
        activeRecognize = null;
        settleRecognizeReject(originRecognize, err);
      }
      if (originLoad) {
        originLoad.reject(err);
      }
      const remaining: RecognizeJob[] = [];
      while (recognizeQueue.length > 0) {
        const q = recognizeQueue.shift()!;
        if (q.engineId === engineId) {
          settleRecognizeReject(q, err);
        } else {
          remaining.push(q);
        }
      }
      recognizeQueue.push(...remaining);
      syncHeartbeat();
    },
  };

  armLoadWatchdog(activeLoad, 99);
  try {
    cpuSession.worker.postMessage({
      type: 'load',
      sessionId: cpuSession.id,
      requestId: loadReqId,
      engineId,
      workerMode: 'wasm',
      preferCpu: true,
    });
  } catch (err) {
    const loadJob = activeLoad;
    activeLoad = null;
    clearLoadTimeout(loadJob);
    fallbackInProgress = false;
    const error =
      err instanceof Error
        ? err
        : new Error(`Impossibile avviare ${engineMeta.label} in modalità CPU.`);
    updateEngineState(engineId, {
      status: 'error',
      progress: 0,
      device: undefined,
      statusText: 'Errore avvio CPU',
      error: error.message,
    });
    loadJob?.reject(error);
  }
}

// ---------------------------------------------------------------------------
// Worker creation & message handling
// ---------------------------------------------------------------------------

function createWorkerSession(mode: 'webgpu' | 'wasm'): WorkerSession {
  const id = sessionSeq++;
  const worker = new Worker(new URL('./localOcr.worker.ts', import.meta.url), {
    type: 'module',
  });
  const session: WorkerSession = {
    id,
    mode,
    worker,
    loadedEngineId: null,
    device: null,
  };
  workerSession = session;

  worker.addEventListener('message', (event: MessageEvent<Record<string, unknown>>) => {
    const data = event.data;
    if (!data || typeof data.type !== 'string') return;
    // Ignore stale messages from any terminated/replaced worker session
    if (workerSession?.id !== session.id) return;
    if (typeof data.sessionId === 'number' && data.sessionId !== session.id) return;

    const reqId = typeof data.requestId === 'number' ? data.requestId : -1;
    const engineId = isValidLocalEngineId(data.engineId) ? data.engineId : undefined;

    if (data.type === 'progress' && engineId) {
      if (activeLoad && activeLoad.requestId === reqId) {
        const progress = typeof data.progress === 'number' ? data.progress : 0;
        armLoadWatchdog(activeLoad, progress);
        updateEngineState(engineId, {
          status: 'loading',
          progress,
          statusText: typeof data.statusText === 'string' ? data.statusText : 'Caricamento…',
          error: undefined,
        });
      }
      return;
    }

    if (data.type === 'evicted' && engineId) {
      if (session.loadedEngineId === engineId) {
        session.loadedEngineId = null;
        session.device = null;
      }
      const isCached = Boolean(data.isCached);
      updateEngineState(
        engineId,
        isCached
          ? {
              status: 'cached',
              progress: 0,
              device: undefined,
              statusText: 'Disattivato · RAM libera',
              error: undefined,
            }
          : makeDefaultStateForEngine(engineId),
      );
      return;
    }

    if (data.type === 'recognize_progress' && engineId) {
      const job = activeRecognize;
      if (!job || job.requestId !== reqId || job.cancelled || fallbackInProgress) return;
      const rawPhase = data.phase;
      job.phase =
        rawPhase === 'image' ||
        rawPhase === 'processor' ||
        rawPhase === 'generate' ||
        rawPhase === 'decode'
          ? rawPhase
          : 'generate';
      job.tokens =
        typeof data.tokens === 'number' && data.tokens >= 0 ? Math.floor(data.tokens) : 0;
      if (states[engineId].status === 'running') {
        updateEngineState(engineId, { statusText: formatActiveRecognizeStatus(job) });
      }
      syncHeartbeat();
      return;
    }

    if (data.type === 'loaded' && engineId) {
      const device = data.device === 'webgpu' ? 'webgpu' : 'wasm';
      session.loadedEngineId = engineId;
      session.device = device;
      sessionPreferCpu[engineId] = device === 'wasm';
      const isCached = typeof data.isCached === 'boolean' ? data.isCached : undefined;
      updateEngineState(engineId, {
        status: 'ready',
        progress: 100,
        statusText: formatReadyStatusText(device),
        device,
        ...(isCached !== undefined ? { isCached } : {}),
        error: undefined,
        warning: undefined,
      });
      if (activeLoad && activeLoad.requestId === reqId) {
        const job = activeLoad;
        activeLoad = null;
        clearLoadTimeout(job);
        job.resolve(device);
      }
      return;
    }

    if (data.type === 'fallback_cpu' && engineId) {
      const reason = typeof data.reason === 'string' ? data.reason : 'load_failed';
      if (session.mode === 'wasm') {
        const msg = `Impossibile avviare ${RECOGNITION_ENGINE_MAP[engineId].label} in modalità CPU stabile su questo browser.`;
        updateEngineState(engineId, {
          status: 'error',
          progress: 0,
          device: undefined,
          statusText: 'Errore avvio CPU',
          error: msg,
        });
        if (activeLoad && activeLoad.requestId === reqId) {
          const job = activeLoad;
          activeLoad = null;
          clearLoadTimeout(job);
          job.reject(new Error(msg));
        }
        if (activeRecognize && activeRecognize.requestId === reqId) {
          const job = activeRecognize;
          activeRecognize = null;
          settleRecognizeReject(job, new Error(msg));
        }
        syncHeartbeat();
        pumpRecognizeQueue();
        return;
      }
      const originLoad = activeLoad && activeLoad.requestId === reqId ? activeLoad : null;
      clearLoadTimeout(originLoad);
      const originRecognize =
        activeRecognize && activeRecognize.requestId === reqId ? activeRecognize : null;
      if (originLoad) activeLoad = null;
      if (originRecognize) activeRecognize = null;
      if (!originLoad && !originRecognize) {
        // Unrelated/stale fallback message: avoid clobbering a newer active job
        return;
      }
      triggerCpuFallback(engineId, reason, originLoad, originRecognize);
      return;
    }

    if (data.type === 'recognized' && engineId) {
      const text = typeof data.text === 'string' ? data.text : '';
      const elapsedMs = typeof data.elapsedMs === 'number' ? data.elapsedMs : 0;
      const confidence =
        typeof data.confidence === 'number' && Number.isFinite(data.confidence)
          ? data.confidence
          : undefined;
      if (activeRecognize && activeRecognize.requestId === reqId) {
        const job = activeRecognize;
        activeRecognize = null;
        syncHeartbeat();
        if (!job.cancelled) {
          settleRecognizeResolve(job, {
            text,
            elapsedMs,
            ...(confidence !== undefined ? { confidence } : {}),
          });
        }
        restoreReadyStatusAfterJob(engineId);
        pumpRecognizeQueue();
      }
      return;
    }

    if (data.type === 'unloaded' && engineId) {
      if (session.loadedEngineId === engineId) {
        session.loadedEngineId = null;
        session.device = null;
      }
      const clearedCache = data.clearedCache !== false;
      const isCached = typeof data.isCached === 'boolean' ? data.isCached : !clearedCache;
      updateEngineState(
        engineId,
        clearedCache || !isCached
          ? makeDefaultStateForEngine(engineId)
          : {
              status: 'cached',
              progress: 0,
              statusText: 'Disattivato · RAM libera',
              device: undefined,
              error: undefined,
            },
      );
      if (activeUnload && activeUnload.requestId === reqId) {
        const job = activeUnload;
        activeUnload = null;
        job.resolve();
      }
      return;
    }

    if (data.type === 'error' && engineId) {
      const errorMsg = typeof data.error === 'string' ? data.error : 'Errore motore locale.';
      if (activeLoad && activeLoad.requestId === reqId) {
        const job = activeLoad;
        activeLoad = null;
        clearLoadTimeout(job);
        const isStalled = errorMsg.includes('si è bloccato');
        if (isStalled) {
          terminateSession(errorMsg);
        }
        updateEngineState(engineId, {
          status: 'error',
          progress: 0,
          device: undefined,
          statusText: isStalled ? 'Avvio bloccato · riavviato' : 'Errore caricamento',
          error: errorMsg,
        });
        job.reject(new Error(errorMsg));
        return;
      }
      if (activeRecognize && activeRecognize.requestId === reqId) {
        const job = activeRecognize;
        activeRecognize = null;
        syncHeartbeat();
        settleRecognizeReject(job, new Error(errorMsg));
        if (isEngineNotReadyError(errorMsg)) {
          session.loadedEngineId = null;
          session.device = null;
          resetReadyStateToCached(engineId, errorMsg);
        } else {
          restoreReadyStatusAfterJob(engineId, errorMsg);
        }
        pumpRecognizeQueue();
      }
    }
  });

  worker.addEventListener('error', (err) => {
    if (workerSession?.id !== session.id) return;
    const msg = err.message || 'Errore imprevisto nel worker locale.';
    const affected = session.loadedEngineId ?? activeLoad?.engineId ?? activeRecognize?.engineId;
    terminateSession(msg);
    if (affected) {
      updateEngineState(affected, {
        status: 'error',
        progress: 0,
        device: undefined,
        statusText: 'Errore worker',
        error: msg,
      });
    }
  });

  return session;
}

// ---------------------------------------------------------------------------
// Initial probes
// ---------------------------------------------------------------------------

let webGpuProbed = false;
async function probeWebGpuAdapterOnce() {
  if (webGpuProbed || typeof navigator === 'undefined') return;
  webGpuProbed = true;
  if (!isWebGpuSupported()) return;
  const hasAdapter = await hasUsableWebGpuAdapter();
  if (!hasAdapter) {
    for (const id of LOCAL_ENGINE_IDS) {
      if (
        RECOGNITION_ENGINE_MAP[id].requiresWebGpu &&
        (states[id].status === 'idle' || states[id].status === 'cached')
      ) {
        updateEngineState(id, {
          status: 'unsupported',
          progress: 0,
          statusText: 'Richiede WebGPU',
          error: 'Adattatore WebGPU non disponibile su questo dispositivo.',
        });
      }
    }
  }
}

let cacheProbed = false;
async function probeCachedEnginesOnce() {
  if (cacheProbed || typeof caches === 'undefined') return;
  cacheProbed = true;
  try {
    const urls = await collectValidCachedModelUrls(undefined, true);
    if (urls.length === 0) return;
    for (const id of LOCAL_ENGINE_IDS) {
      if (states[id].status !== 'idle') continue;
      if (findCachedDtypeForEngine(urls, id) !== null) {
        updateEngineState(id, {
          status: 'cached',
          progress: 0,
          statusText: 'Disattivato · RAM libera',
          device: undefined,
          error: undefined,
        });
      }
    }
  } catch {
    // Allow retry if Cache API threw a transient error
    cacheProbed = false;
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function getLocalEngineStates(): LocalEngineStates {
  return cloneStates(states);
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
  return (
    (st === 'ready' || st === 'running') &&
    workerSession !== null &&
    workerSession.loadedEngineId === engineId
  );
}

export function getLocalEngineDevice(engineId: LocalEngineId): 'webgpu' | 'wasm' | undefined {
  if (workerSession && workerSession.loadedEngineId === engineId && workerSession.device) {
    return workerSession.device;
  }
  return states[engineId].device;
}

export async function loadLocalEngine(
  engineId: LocalEngineId,
  options?: { preferCpu?: boolean },
): Promise<void> {
  if (states[engineId].status === 'unsupported') {
    throw new Error(states[engineId].error || 'Motore non supportato su questo dispositivo.');
  }
  const rawStoredPref = readStorageItem(`${ENGINE_PREFER_CPU_STORAGE_PREFIX}${engineId}`);
  const shouldAutoProbeLinux =
    engineId !== 'ppocr' &&
    options?.preferCpu === undefined &&
    sessionPreferCpu[engineId] === undefined &&
    isWebGpuSupported() &&
    shouldProbeWebGpuOnPlatform(rawStoredPref) &&
    readSessionWebGpuProbe() === null;

  const preferCpu =
    !isWebGpuSupported() ||
    (engineId === 'ppocr' && (options?.preferCpu ?? sessionPreferCpu[engineId] ?? true)) ||
    (shouldAutoProbeLinux
      ? false
      : (options?.preferCpu ?? sessionPreferCpu[engineId] ?? readEnginePreferCpu(engineId)));
  if (options?.preferCpu !== undefined) {
    sessionPreferCpu[engineId] = options.preferCpu;
    writeEnginePreferCpu(engineId, options.preferCpu);
  }
  if (isLocalEngineReady(engineId) && options?.preferCpu === undefined) {
    return;
  }
  if (inFlightLoadPromise?.engineId === engineId) {
    if (options?.preferCpu === undefined || inFlightLoadPromise.preferCpu === preferCpu) {
      return inFlightLoadPromise.promise;
    }
    loadGenerations[engineId] = (loadGenerations[engineId] ?? 0) + 1;
    terminateSession('Cambio modalità GPU/CPU durante il caricamento.');
    inFlightLoadPromise = null;
  }

  // Cancel any in-flight load of another model cleanly and clear its 'loading' UI state
  if (activeLoad && activeLoad.engineId !== engineId) {
    const displacedEngine = activeLoad.engineId;
    terminateSession('Caricamento sostituito da un altro modello.');
    inFlightLoadPromise = null;
    resetReadyStateToCached(displacedEngine, undefined, 'Disattivato · RAM libera');
  }

  // Always start a fresh worker when switching from one loaded engine to another
  // so WASM heaps never fragment/wedge inside disposeLoadedModel() + from_pretrained().
  if (
    workerSession &&
    workerSession.loadedEngineId &&
    workerSession.loadedEngineId !== engineId
  ) {
    const prevEngine = workerSession.loadedEngineId;
    terminateSession('Cambio modello locale.');
    resetReadyStateToCached(prevEngine, undefined, 'Disattivato · RAM libera');
  }

  const startGen = (loadGenerations[engineId] ?? 0) + 1;
  loadGenerations[engineId] = startGen;

  const promise = (async () => {
    const adapterAvailable = preferCpu ? false : await hasUsableWebGpuAdapter();
    if (loadGenerations[engineId] !== startGen) {
      const abortErr = new Error('Caricamento sostituito da una richiesta più recente.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const targetMode: 'webgpu' | 'wasm' = preferCpu || !adapterAvailable ? 'wasm' : 'webgpu';

    // Already ready on the requested backend
    if (
      workerSession &&
      workerSession.mode === targetMode &&
      workerSession.loadedEngineId === engineId &&
      workerSession.device === targetMode
    ) {
      return;
    }

    // Replace worker cleanly if switching backend mode (WASM binary cannot change inside a live worker)
    if (workerSession && workerSession.mode !== targetMode) {
      const prevEngine = workerSession.loadedEngineId;
      terminateSession('Cambio modalità GPU/CPU.');
      if (prevEngine && prevEngine !== engineId) {
        resetReadyStateToCached(prevEngine, undefined, 'Disattivato · RAM libera');
      }
    }

    const session = workerSession ?? createWorkerSession(targetMode);
    const requestId = requestSeq++;

    updateEngineState(engineId, {
      status: 'loading',
      progress: 0,
      statusText: targetMode === 'wasm' ? 'Avvio CPU stabile…' : 'Avvio download…',
      error: undefined,
      warning: undefined,
    });

    await new Promise<void>((resolve, reject) => {
      activeLoad = {
        requestId,
        engineId,
        workerMode: targetMode,
        timeoutId: null,
        resolve: () => resolve(),
        reject,
      };
      armLoadWatchdog(activeLoad, 0);
      try {
        session.worker.postMessage({
          type: 'load',
          sessionId: session.id,
          requestId,
          engineId,
          workerMode: targetMode,
          preferCpu: targetMode === 'wasm',
        });
      } catch (err) {
        const failedLoad = activeLoad;
        activeLoad = null;
        clearLoadTimeout(failedLoad);
        const message =
          err instanceof Error ? err.message : 'Errore di comunicazione con il worker locale.';
        updateEngineState(engineId, {
          status: 'error',
          progress: 0,
          statusText: 'Errore avvio',
          error: message,
        });
        reject(err instanceof Error ? err : new Error(message));
      }
    });
  })().finally(() => {
    if (inFlightLoadPromise?.promise === promise) {
      inFlightLoadPromise = null;
    }
  });

  inFlightLoadPromise = { engineId, preferCpu, promise };
  return promise;
}

export async function switchLocalEngineDevice(
  engineId: LocalEngineId,
  device: 'webgpu' | 'wasm',
): Promise<void> {
  const preferCpu = device === 'wasm';
  sessionPreferCpu[engineId] = preferCpu;
  writeEnginePreferCpu(engineId, preferCpu);
  const current = states[engineId].status;
  if (current === 'running' || current === 'loading') return;
  if (current === 'ready' && states[engineId].device === device) return;
  if (current === 'ready') {
    await deactivateLocalEngine(engineId);
  }
  await loadLocalEngine(engineId, { preferCpu });
}

export async function deactivateLocalEngine(engineId: LocalEngineId): Promise<void> {
  loadGenerations[engineId] = (loadGenerations[engineId] ?? 0) + 1;
  const current = states[engineId].status;
  if (current !== 'ready' && current !== 'running' && workerSession?.loadedEngineId !== engineId) {
    return;
  }
  // Terminating the worker guarantees full WASM/WebGPU memory release back to the OS
  terminateSession('Motore locale disattivato.');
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
}

export async function unloadLocalEngine(engineId: LocalEngineId): Promise<void> {
  const unloadGen = (loadGenerations[engineId] ?? 0) + 1;
  loadGenerations[engineId] = unloadGen;
  const session = workerSession;
  if (session && (session.loadedEngineId === engineId || states[engineId].status === 'loading')) {
    terminateSession('Caricamento annullato.');
  }
  await clearModelCacheOnMainThread(engineId);
  if (loadGenerations[engineId] !== unloadGen) return;
  updateEngineState(engineId, makeDefaultStateForEngine(engineId));
}

export async function restartLocalEngine(engineId: LocalEngineId): Promise<void> {
  loadGenerations[engineId] = (loadGenerations[engineId] ?? 0) + 1;
  const prevEngine = workerSession?.loadedEngineId;
  terminateSession('Motore locale riavviato.');
  const affected = new Set<LocalEngineId>([engineId]);
  if (prevEngine) affected.add(prevEngine);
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

// ---------------------------------------------------------------------------
// Stroke rendering (direct RGBA pixels + PNG data URL compatibility wrapper)
// ---------------------------------------------------------------------------

export function computeOcrCanvasLayout(
  rawSpanX: number,
  rawSpanY: number,
  maxWidth = 1024,
  maxHeight = 384,
  engineId?: LocalEngineId,
  device?: 'webgpu' | 'wasm',
): OcrCanvasLayout {
  const { outW, outH, scale, offsetX, offsetY, strokeWidth } = computeVisionCanvasLayout(
    rawSpanX,
    rawSpanY,
    engineId,
    maxWidth,
    maxHeight,
    device ?? (engineId ? getLocalEngineDevice(engineId) : undefined),
  );
  return { outW, outH, scale, offsetX, offsetY, strokeWidth };
}

let sharedOcrCanvas: HTMLCanvasElement | null = null;
let sharedOcrCtx: CanvasRenderingContext2D | null = null;

function getSharedOcrCanvas(
  outW: number,
  outH: number,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  if (!sharedOcrCanvas || !sharedOcrCtx) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    sharedOcrCanvas = canvas;
    sharedOcrCtx = ctx;
  }
  if (sharedOcrCanvas.width !== outW) sharedOcrCanvas.width = outW;
  if (sharedOcrCanvas.height !== outH) sharedOcrCanvas.height = outH;
  return { canvas: sharedOcrCanvas, ctx: sharedOcrCtx };
}

function renderStrokesToCanvas(
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
  maxWidth = 1024,
  maxHeight = 384,
  engineId?: LocalEngineId,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; outW: number; outH: number } | null {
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
  if (usable.length === 1 && totalPoints < 3 && rawSpanX < 10 && rawSpanY < 10) {
    return null;
  }

  const { outW, outH, scale, offsetX, offsetY, strokeWidth } = computeOcrCanvasLayout(
    rawSpanX,
    rawSpanY,
    maxWidth,
    maxHeight,
    engineId,
  );

  const surface = getSharedOcrCanvas(outW, outH);
  if (!surface) return null;
  const { canvas, ctx } = surface;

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

  return { canvas, ctx, outW, outH };
}

/**
 * Renders handwritten strokes directly into raw RGBA pixels aligned to the selected
 * model's true vision grid so the OCR worker encodes patches purely in JS.
 */
export function renderStrokesForOcrPixels(
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
  engineId?: LocalEngineId,
  maxWidth = 1024,
  maxHeight = 384,
): OcrPixelImage | null {
  const rendered = renderStrokesToCanvas(strokes, maxWidth, maxHeight, engineId);
  if (!rendered) return null;
  const imgData = rendered.ctx.getImageData(0, 0, rendered.outW, rendered.outH);
  const result: OcrPixelImage = {
    width: rendered.outW,
    height: rendered.outH,
    data: imgData.data,
  };
  const check = validatePixelImage(result);
  if (!check.valid) return null;
  result.inkRatio = check.inkRatio;
  return result;
}

export function renderStrokesForOcr(
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
  maxWidth = 1024,
  maxHeight = 384,
  engineId?: LocalEngineId,
): string | null {
  const rendered = renderStrokesToCanvas(strokes, maxWidth, maxHeight, engineId);
  if (!rendered) return null;
  return rendered.canvas.toDataURL('image/png');
}

// ---------------------------------------------------------------------------
// Recognition entry point (accepts direct RGBA pixels or data URL string)
// ---------------------------------------------------------------------------

export async function recognizeWithLocalEngine(
  engineId: LocalEngineId,
  imageInput: string | OcrPixelImage,
  language: 'it' | 'en',
  signal?: AbortSignal,
  maxExpectedChars?: number,
  options?: { clusterId?: number; maxNewTokens?: number },
): Promise<{
  text: string;
  rawText: string;
  elapsedMs: number;
  isMathModel: boolean;
  confidence?: number;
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

  const isMathModel = Boolean(RECOGNITION_ENGINE_MAP[engineId].isMathOnly);
  const requestId = requestSeq++;

  const res = await new Promise<{ text: string; elapsedMs: number; confidence?: number }>((resolve, reject) => {
    const job: RecognizeJob = {
      requestId,
      engineId,
      ...(typeof imageInput === 'string'
        ? { imageDataUrl: imageInput }
        : { pixels: imageInput }),
      language,
      signal,
      settled: false,
      cancelled: false,
      startedAt: Date.now(),
      phase: 'image',
      tokens: 0,
      isMathOnly: isMathModel,
      ...(options?.clusterId !== undefined ? { clusterId: options.clusterId } : {}),
      ...(options?.maxNewTokens !== undefined ? { maxNewTokens: options.maxNewTokens } : {}),
      timeoutId: null,
      resolve,
      reject,
    };

    const onAbort = () => {
      if (job.settled || job.cancelled) return;
      job.cancelled = true;
      const abortErr = new Error('Richiesta annullata.');
      abortErr.name = 'AbortError';

      // Case 1: still waiting in queue -> remove immediately without touching the worker
      const qIdx = recognizeQueue.indexOf(job);
      if (qIdx !== -1) {
        recognizeQueue.splice(qIdx, 1);
        settleRecognizeReject(job, abortErr);
        if (activeRecognize) {
          updateEngineState(activeRecognize.engineId, {
            statusText: formatActiveRecognizeStatus(activeRecognize),
          });
        }
        return;
      }

      // Case 2: currently executing inside the worker -> send interrupt signal
      // and arm a short grace timer so a wedged session.run() can never block future strokes forever.
      if (activeRecognize === job) {
        clearJobTimeout(job);
        syncHeartbeat();
        if (workerSession && !fallbackInProgress) {
          try {
            workerSession.worker.postMessage({
              type: 'cancel',
              sessionId: workerSession.id,
              requestId: job.requestId,
            });
          } catch {
            // Ignore postMessage failure
          }
        }
        settleRecognizeReject(job, abortErr);
        if (fallbackInProgress || !workerSession) {
          activeRecognize = null;
        } else {
          updateEngineState(job.engineId, {
            statusText: 'Annullamento...',
          });
          armCancelGraceTimeout(job, workerSession);
        }
      }
    };

    job.onAbort = onAbort;
    signal?.addEventListener('abort', onAbort, { once: true });

    // Coalesce stale pending snapshots for the same clusterId so rapid strokes don't pile up
    if (job.clusterId !== undefined) {
      for (let i = recognizeQueue.length - 1; i >= 0; i--) {
        const queued = recognizeQueue[i];
        if (queued.engineId === job.engineId && queued.clusterId === job.clusterId) {
          recognizeQueue.splice(i, 1);
          queued.cancelled = true;
          const supersededErr = new Error('Snapshot sostituito da un tratto più recente.');
          supersededErr.name = 'AbortError';
          settleRecognizeReject(queued, supersededErr);
        }
      }
    }

    recognizeQueue.push(job);
    if (activeRecognize) {
      updateEngineState(activeRecognize.engineId, {
        statusText: formatActiveRecognizeStatus(activeRecognize),
      });
    }
    pumpRecognizeQueue();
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
    ...(res.confidence !== undefined ? { confidence: res.confidence } : {}),
    ...(truncatedByLength ? { truncatedByLength: true } : {}),
  };
}

/**
 * Recognizes handwritten strokes with automatic horizontal overlap splitting
 * when a wide line would otherwise lose vertical resolution (accents, i/j dots, descenders).
 */
export async function recognizeStrokesWithOverlapSplit(
  engineId: LocalEngineId,
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
  language: 'it' | 'en',
  signal?: AbortSignal,
  maxExpectedChars?: number,
  options?: { clusterId?: number; maxNewTokens?: number },
): Promise<{
  text: string;
  rawText: string;
  elapsedMs: number;
  isMathModel: boolean;
  confidence?: number;
  truncatedByLength?: boolean;
  chunkCount: number;
} | null> {
  let totalElapsedMs = 0;
  let isMathModel = Boolean(RECOGNITION_ENGINE_MAP[engineId].isMathOnly);

  for (let attempt = 0; attempt < 2; attempt++) {
    const initialDevice = getLocalEngineDevice(engineId);
    const chunks = planHorizontalOcrChunks(strokes, engineId, initialDevice);
    if (chunks.length <= 1) {
      const pixelImage = renderStrokesForOcrPixels(strokes, engineId);
      if (!pixelImage) return null;
      const res = await recognizeWithLocalEngine(
        engineId,
        pixelImage,
        language,
        signal,
        maxExpectedChars,
        options,
      );
      totalElapsedMs += res.elapsedMs;
      return { ...res, elapsedMs: totalElapsedMs, chunkCount: 1 };
    }

    const chunkTexts: string[] = [];
    const rawTexts: string[] = [];
    let truncatedByLength = false;
    let confSum = 0;
    let confCount = 0;
    let backendChanged = false;

    for (let i = 0; i < chunks.length; i++) {
      if (signal?.aborted) {
        const abortErr = new Error('Richiesta annullata.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      const pixelImage = renderStrokesForOcrPixels(chunks[i], engineId);
      if (!pixelImage) continue;
      const chunkMaxChars =
        typeof maxExpectedChars === 'number'
          ? Math.max(48, Math.ceil((maxExpectedChars * 1.15) / chunks.length))
          : undefined;
      const chunkMaxTokens =
        typeof options?.maxNewTokens === 'number'
          ? Math.max(32, Math.ceil((options.maxNewTokens * 1.15) / chunks.length))
          : undefined;
      const chunkRes = await recognizeWithLocalEngine(
        engineId,
        pixelImage,
        language,
        signal,
        chunkMaxChars,
        chunkMaxTokens !== undefined
          ? { ...options, maxNewTokens: chunkMaxTokens }
          : options,
      );
      totalElapsedMs += chunkRes.elapsedMs;
      isMathModel = chunkRes.isMathModel;
      if (chunkRes.truncatedByLength) truncatedByLength = true;
      if (chunkRes.confidence !== undefined) {
        confSum += chunkRes.confidence;
        confCount += 1;
      }
      if (chunkRes.text) chunkTexts.push(chunkRes.text);
      if (chunkRes.rawText) rawTexts.push(chunkRes.rawText);

      // If WebGPU fell back to CPU WASM mid-line, restart the full line cleanly on CPU
      const nowDevice = getLocalEngineDevice(engineId);
      if (attempt === 0 && initialDevice && nowDevice && nowDevice !== initialDevice) {
        backendChanged = true;
        break;
      }
    }

    if (backendChanged) {
      continue;
    }

    const stitched = stitchOverlappingOcrChunks(chunkTexts);
    return {
      text: stitched,
      rawText: rawTexts.join(' | '),
      elapsedMs: totalElapsedMs,
      isMathModel,
      ...(confCount > 0 ? { confidence: confSum / confCount } : {}),
      ...(truncatedByLength ? { truncatedByLength: true } : {}),
      chunkCount: chunks.length,
    };
  }

  return null;
}
