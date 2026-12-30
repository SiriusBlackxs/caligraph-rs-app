/// <reference lib="webworker" />
import {
  AutoProcessor,
  GlmOcrForConditionalGeneration,
  InterruptableStoppingCriteria,
  LightOnOcrForConditionalGeneration,
  LogitsProcessor,
  Qwen3_5ForConditionalGeneration,
  RawImage,
  env,
  type Tensor,
} from '@huggingface/transformers';
import { isNaNLogitCorruption } from './latexFormat';
import {
  RECOGNITION_ENGINE_MAP,
  applyGeneratedOnlyLoopGuard,
  buildOrtWasmPaths,
  collectValidCachedModelUrls,
  createTokenStreamCounter,
  findCachedDtypeForEngine,
  formatOrtDiagnosticSnippet,
  formatRecognizePhaseLabel,
  getEngineDtype,
  getQwenPrompt,
  isValidLocalEngineId,
  mergeEosTokenIds,
  normalizeImageProcessorConfig,
  urlMatchesModelId,
  type LocalEngineId,
  type LoopGuardOptions,
  type RecognizePhase,
  type TokenLoopInfo,
} from './recognitionEngines';

interface LoadMessage {
  type: 'load';
  requestId: number;
  engineId: LocalEngineId;
  preferCpu?: boolean;
}

interface RecognizeMessage {
  type: 'recognize';
  requestId: number;
  engineId: LocalEngineId;
  imageDataUrl: string;
  language: 'it' | 'en';
}

interface UnloadMessage {
  type: 'unload';
  requestId: number;
  engineId: LocalEngineId;
  clearCache?: boolean;
}

interface CancelMessage {
  type: 'cancel';
  requestId: number;
}

interface PingMessage {
  type: 'ping';
  pingId: number;
}

type WorkerInbound = LoadMessage | RecognizeMessage | UnloadMessage | CancelMessage | PingMessage;

interface ProgressPayload {
  status?: string;
  file?: string;
  loaded?: number;
  total?: number;
  progress?: number;
}

interface LoadedVlmEntry {
  engineId: LocalEngineId;
  modelId: string;
  dtype: 'fp16' | 'q4' | 'q4f16';
  device: 'webgpu' | 'wasm';
  processor: Awaited<ReturnType<typeof AutoProcessor.from_pretrained>>;
  model: {
    generate: (args: Record<string, unknown>) => Promise<unknown>;
    dispose?: () => Promise<unknown>;
    generation_config?: { eos_token_id?: unknown };
    config?: { eos_token_id?: unknown; text_config?: { eos_token_id?: unknown } };
  };
}

class GeneratedOnlyLoopGuardProcessor extends LogitsProcessor {
  private readonly options: LoopGuardOptions;
  private readonly onNan: () => void;
  private nanReported = false;

  constructor(options: LoopGuardOptions, onNan: () => void) {
    super();
    this.options = options;
    this.onNan = onNan;
  }

  _call(inputIds: bigint[][], logits: Tensor): Tensor {
    const indexed = logits as unknown as { [idx: number]: { data?: Float32Array } };
    for (let i = 0; i < inputIds.length; i++) {
      const slice = indexed[i];
      const data = slice?.data;
      if (!data) continue;
      const res = applyGeneratedOnlyLoopGuard(inputIds[i], data, this.options);
      if (res.nanDetected && !this.nanReported) {
        this.nanReported = true;
        this.onNan();
      }
    }
    return logits;
  }
}

// Always load remote ONNX weights from Hugging Face Hub
env.allowLocalModels = false;
// Avoid SharedArrayBuffer threading errors and nested worker proxy hangs inside iframes
if (env.backends?.onnx?.wasm) {
  env.backends.onnx.wasm.proxy = false;
  const canThread = typeof self !== 'undefined' && Boolean(self.crossOriginIsolated);
  if (canThread) {
    const hw = typeof self.navigator?.hardwareConcurrency === 'number' ? self.navigator.hardwareConcurrency : 4;
    env.backends.onnx.wasm.numThreads = Math.max(2, Math.min(4, hw));
  } else {
    env.backends.onnx.wasm.numThreads = 1;
  }
}
// Keep Transformers.js's standard 'high-performance' hint so dual-GPU laptops
// prefer the discrete GPU over an integrated GPU with smaller VRAM / unstable DP4A shaders.
const webgpuBackend = (env.backends?.onnx as { webgpu?: { powerPreference?: 'low-power' | 'high-performance' } } | undefined)?.webgpu;
if (webgpuBackend) {
  webgpuBackend.powerPreference = 'high-performance';
}

// Each worker can only initialize ONE ONNX Runtime WASM binary per lifetime:
// - 'wasm' MUST use ort-wasm-simd-threaded.wasm (contains CPU GatherBlockQuantized for Q4 embeddings)
// - 'webgpu' uses ort-wasm-simd-threaded.asyncify.wasm (contains WebGPU EP, strips CPU GatherBlockQuantized)
let configuredWasmMode: 'webgpu' | 'wasm' | null = null;
function configureWasmRuntime(mode: 'webgpu' | 'wasm') {
  if (configuredWasmMode !== null && configuredWasmMode !== mode) {
    throw new Error('WASM_MODE_MISMATCH');
  }
  configuredWasmMode = mode;
  const onnxEnv = env.backends?.onnx as {
    versions?: { web?: string };
    wasm?: { wasmPaths?: { mjs: string; wasm: string } };
  } | undefined;
  const ortVer = onnxEnv?.versions?.web;
  if (!ortVer || !onnxEnv?.wasm) return;
  const origin =
    typeof self !== 'undefined' && self.location?.origin ? self.location.origin : '';
  onnxEnv.wasm.wasmPaths = buildOrtWasmPaths(mode, ortVer, origin);
}

function isWebGpuDeviceLostError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const lower = raw.toLowerCase();
  return (
    lower.includes('device] is lost') ||
    lower.includes('device is lost') ||
    lower.includes('device lost') ||
    lower.includes('mapasyncstatus') ||
    lower.includes('mapasync') ||
    lower.includes('buffer_manager') ||
    lower.includes('context lost') ||
    lower.includes('invalid buffer') ||
    (lower.includes('ortrun') && (lower.includes('wgpu') || lower.includes('webgpu') || lower.includes('lost')))
  );
}

function isWebGpuRuntimeError(err: unknown): boolean {
  if (isWebGpuDeviceLostError(err)) return true;
  const lower = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase();
  // Never mask network, HTTP, CSP, storage quota, or stall timeout errors as GPU fallback
  if (
    lower.includes('404') ||
    lower.includes('403') ||
    lower.includes('401') ||
    lower.includes('429') ||
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('content security policy') ||
    lower.includes('csp') ||
    lower.includes('quota') ||
    lower.includes('storage') ||
    lower.includes('si è bloccato')
  ) {
    return false;
  }
  return (
    lower.includes('webgpu') ||
    lower.includes('wgpu') ||
    lower.includes('gpu') ||
    lower.includes('shader') ||
    lower.includes('adapter') ||
    lower.includes('dawn') ||
    lower.includes('d3d12') ||
    lower.includes('vulkan') ||
    lower.includes('fp16') ||
    lower.includes('f16') ||
    lower.includes('ortrun') ||
    lower.includes('onnxruntime') ||
    lower.includes('could not find an implementation')
  );
}

function disposeTensorSafe(val: unknown): void {
  try {
    if (
      val &&
      typeof val === 'object' &&
      'dispose' in val &&
      typeof (val as { dispose?: unknown }).dispose === 'function'
    ) {
      (val as { dispose: () => unknown }).dispose();
    }
  } catch {
    // Best-effort cleanup after inference or device loss
  }
}

let cacheSupported = false;
let envConfigured = false;
async function configureEnvironment() {
  if (envConfigured) return;
  envConfigured = true;
  // Probe Cache API safely: sandboxed/cross-origin iframes and private tabs can throw SecurityError
  try {
    if (typeof caches !== 'undefined') {
      const probe = await caches.open('caligraph-cache-probe');
      await caches.delete('caligraph-cache-probe');
      cacheSupported = Boolean(probe);
    } else {
      cacheSupported = false;
    }
  } catch {
    cacheSupported = false;
  }
  env.useBrowserCache = cacheSupported;
}

async function isModelCached(
  engineId: LocalEngineId,
  preferredDtype?: 'fp16' | 'q4' | 'q4f16',
): Promise<boolean> {
  if (!cacheSupported) return false;
  const modelId = RECOGNITION_ENGINE_MAP[engineId].modelId;
  if (!modelId) return false;
  try {
    const urls = await collectValidCachedModelUrls(modelId, true);
    return findCachedDtypeForEngine(urls, engineId, preferredDtype) !== null;
  } catch {
    // Ignore cache probe failures
  }
  return false;
}

async function applyCachePolicyForEngine(
  engineId: LocalEngineId,
  dtype: 'fp16' | 'q4' | 'q4f16',
) {
  if (!cacheSupported) {
    env.useBrowserCache = false;
    return;
  }
  // Always keep Browser Cache enabled when supported: Transformers.js already
  // catches QuotaExceededError per file, whereas turning it off blocks reading
  // already-cached weights and forces a full re-download on every reload.
  env.useBrowserCache = true;
  // Best-effort persistent storage request so Chrome/Edge won't silently evict
  // multi-hundred-MB ONNX weights under temporary disk pressure.
  try {
    if (
      typeof self.navigator.storage?.persist === 'function' &&
      !(await self.navigator.storage.persisted?.())
    ) {
      await self.navigator.storage.persist().catch(() => false);
    }
  } catch {
    // Ignore unsupported storage persistence APIs
  }
  void engineId;
  void dtype;
}

const loadedModels = new Map<LocalEngineId, LoadedVlmEntry>();

function post(msg: Record<string, unknown>) {
  self.postMessage(msg);
}

async function detectWebGpuInWorker(): Promise<{ available: boolean; hasFp16: boolean }> {
  try {
    const nav = self.navigator as WorkerNavigator & {
      gpu?: {
        requestAdapter: () => Promise<{ features?: { has?: (f: string) => boolean } } | null>;
      };
    };
    if (!nav.gpu || typeof nav.gpu.requestAdapter !== 'function') {
      return { available: false, hasFp16: false };
    }
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) return { available: false, hasFp16: false };
    const hasFp16 = Boolean(adapter.features?.has?.('shader-f16'));
    return { available: true, hasFp16 };
  } catch {
    return { available: false, hasFp16: false };
  }
}

function isWeightFile(fileName?: string): boolean {
  if (!fileName) return false;
  const lower = fileName.toLowerCase();
  return lower.endsWith('.onnx') || lower.includes('.onnx_data');
}

interface ProgressTracker {
  callback: (info: ProgressPayload) => void;
  stop: () => void;
  onInitStall: (handler: () => void) => void;
}

function makeProgressAggregator(
  engineId: LocalEngineId,
  requestId: number,
  expectedWeightFiles: number,
): ProgressTracker {
  const weightFiles = new Map<string, { loaded: number; total: number }>();
  const doneWeightFiles = new Set<string>();
  let lastEmit = 0;
  let initTimer: ReturnType<typeof setInterval> | null = null;
  let initStartedAt = 0;
  let initStallHandler: (() => void) | null = null;
  let stallTriggered = false;

  const stop = () => {
    if (initTimer !== null) {
      clearInterval(initTimer);
      initTimer = null;
    }
  };

  const startInitHeartbeat = () => {
    if (initTimer !== null) return;
    initStartedAt = Date.now();
    post({
      type: 'progress',
      requestId,
      engineId,
      progress: 99,
      statusText: 'Avvio motore…',
    });
    initTimer = setInterval(() => {
      const elapsedSec = Math.max(1, Math.round((Date.now() - initStartedAt) / 1000));
      post({
        type: 'progress',
        requestId,
        engineId,
        progress: 99,
        statusText: `Avvio motore… ${elapsedSec}s`,
      });
      if (elapsedSec >= 120 && !stallTriggered && initStallHandler) {
        stallTriggered = true;
        stop();
        initStallHandler();
      }
    }, 1000);
  };

  const callback = (info: ProgressPayload) => {
    if (!info) return;
    if (info.file && isWeightFile(info.file)) {
      if (info.status === 'done') {
        doneWeightFiles.add(info.file);
        const existing = weightFiles.get(info.file);
        if (existing) {
          weightFiles.set(info.file, { loaded: existing.total, total: existing.total });
        }
      } else {
        const total = typeof info.total === 'number' && info.total > 0 ? info.total : 0;
        const loaded = typeof info.loaded === 'number' && info.loaded >= 0 ? info.loaded : 0;
        if (total > 0) {
          weightFiles.set(info.file, { loaded, total });
        }
      }
    }

    const now = Date.now();
    if (info.status === 'progress' && now - lastEmit < 140) return;
    lastEmit = now;

    let sumLoaded = 0;
    let sumTotal = 0;
    for (const f of weightFiles.values()) {
      sumLoaded += Math.min(f.loaded, f.total);
      sumTotal += f.total;
    }

    const hasWeights = sumTotal > 0;
    const seenAllExpected = weightFiles.size >= expectedWeightFiles;
    const allWeightsDone =
      seenAllExpected &&
      hasWeights &&
      (doneWeightFiles.size >= expectedWeightFiles || sumLoaded >= sumTotal);

    if (allWeightsDone) {
      startInitHeartbeat();
      return;
    }

    stop();

    const loadedMb = Math.round(sumLoaded / 1_000_000);
    const totalMb = Math.round(sumTotal / 1_000_000);
    const rawPct = hasWeights ? Math.round((sumLoaded / sumTotal) * 100) : 0;
    // Never jump prematurely to 99% while another weight file (e.g. decoder) hasn't started reporting yet
    const percent = !hasWeights
      ? 0
      : seenAllExpected
        ? Math.min(98, rawPct)
        : Math.min(Math.round((weightFiles.size / expectedWeightFiles) * 90), rawPct);

    const statusText = !hasWeights
      ? 'Preparazione download…'
      : seenAllExpected
        ? `Download… ${loadedMb}/${totalMb} MB`
        : `Download… ${loadedMb} MB`;

    post({
      type: 'progress',
      requestId,
      engineId,
      progress: percent,
      statusText,
    });
  };

  return {
    callback,
    stop,
    onInitStall: (handler) => {
      initStallHandler = handler;
    },
  };
}

function formatFriendlyError(
  err: unknown,
  engineId?: LocalEngineId,
  device?: 'webgpu' | 'wasm',
  phaseLabel?: string,
): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const lower = raw.toLowerCase();
  const phaseSuffix = phaseLabel ? ` (${phaseLabel})` : '';
  if (isWebGpuDeviceLostError(err)) {
    return 'La GPU del browser si è interrotta (memoria video esaurita o driver in pausa). Ricarica il modello dalla cache o usa un modello più leggero.';
  }
  if (lower.includes('shader-f16') || lower.includes('f16')) {
    if (engineId === 'glm') {
      return 'Questa GPU non supporta shader-f16 (richiesto da GLM-OCR). Usa LightOn 3 o Qwen3.5 4B.';
    }
    return `Questa GPU non supporta la precisione FP16 richiesta da ${engineId ? RECOGNITION_ENGINE_MAP[engineId].label : 'questo modello'}. Prova LightOn 3 o Browser locale.`;
  }
  if (lower.includes('404') || lower.includes('not found')) {
    return 'File del modello non trovato sul server remoto.';
  }
  if (lower.includes('429') || lower.includes('rate limit')) {
    return 'Troppi tentativi verso Hugging Face: riprova tra qualche minuto.';
  }
  if (lower.includes('401') || lower.includes('403') || lower.includes('forbidden')) {
    return 'Accesso rifiutato dal server del modello (HTTP 403).';
  }
  if (lower.includes('content security policy') || lower.includes('csp')) {
    return 'Download bloccato dalla policy di sicurezza del browser.';
  }
  if (lower.includes('failed to fetch') || lower.includes('network')) {
    return 'Rete bloccata o assente: impossibile scaricare il modello.';
  }
  if (lower.includes('quota') || lower.includes('storage')) {
    return 'Spazio di archiviazione del browser insufficiente.';
  }
  if (lower.includes('memory') || lower.includes('oom') || lower.includes('allocation')) {
    return 'Memoria RAM/VRAM insufficiente per questo modello su questo dispositivo.';
  }
  if (lower.includes('non è ancora pronto') || lower.includes('non configurato')) {
    return raw;
  }
  if (lower.includes('webgpu') && (lower.includes('unavailable') || lower.includes('not supported') || lower.includes('non supporta') || lower.includes('no adapter'))) {
    return 'WebGPU non disponibile su questo browser o dispositivo.';
  }
  if (lower.includes('securityerror') || lower.includes('caches')) {
    return 'Archiviazione browser bloccata in questa finestra.';
  }
  if (lower.includes('ortrun') || lower.includes('onnxruntime') || lower.includes('/mnt/')) {
    const backendLabel = device === 'wasm' ? 'CPU' : device === 'webgpu' ? 'WebGPU' : 'locale';
    const detail = formatOrtDiagnosticSnippet(raw);
    return detail
      ? `Errore del motore ${backendLabel}${phaseSuffix}: ${detail}`
      : `Errore del motore ${backendLabel}${phaseSuffix}. Prova a ricaricare il modello dalla cache.`;
  }
  const base = raw || 'Errore durante il caricamento del modello locale.';
  return phaseLabel && !base.includes(phaseLabel) ? `${base}${phaseSuffix}` : base;
}

async function clearModelCache(modelId: string) {
  try {
    if (typeof caches === 'undefined') return;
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

async function disposeLoadedEntry(engineId: LocalEngineId) {
  const existing = loadedModels.get(engineId);
  if (!existing) return;
  loadedModels.delete(engineId);
  try {
    if (typeof existing.model.dispose === 'function') {
      await existing.model.dispose();
    }
  } catch {
    // Non-fatal disposal error
  }
}

async function ensureLoaded(
  engineId: LocalEngineId,
  requestId: number,
  preferCpu = false,
): Promise<LoadedVlmEntry> {
  const existing = loadedModels.get(engineId);
  const desiredLightOnDevice: 'webgpu' | 'wasm' | null =
    engineId === 'lighton' ? (preferCpu ? 'wasm' : 'webgpu') : null;
  if (existing && (!desiredLightOnDevice || existing.device === desiredLightOnDevice || (preferCpu && existing.device === 'wasm'))) {
    return existing;
  }
  if (existing) {
    await disposeLoadedEntry(engineId);
  }

  // Keep only one heavy VLM resident in VRAM/RAM at a time
  for (const [otherId, otherEntry] of loadedModels.entries()) {
    if (otherId === engineId) continue;
    await disposeLoadedEntry(otherId);
    const otherCached = await isModelCached(otherId, otherEntry.dtype);
    post({
      type: 'unloaded',
      requestId: -1,
      engineId: otherId,
      clearedCache: false,
      isCached: otherCached,
    });
  }

  await configureEnvironment();

  const meta = RECOGNITION_ENGINE_MAP[engineId];
  const modelId = meta.modelId;
  if (!modelId) {
    throw new Error(`Modello non configurato per ${meta.label}.`);
  }

  const gpu = await detectWebGpuInWorker();
  const canUseCpuFallback = engineId === 'lighton';
  if (!gpu.available && !canUseCpuFallback) {
    throw new Error(
      `Questo browser o dispositivo non supporta WebGPU, necessario per ${meta.label}.`,
    );
  }
  if (engineId === 'glm' && !gpu.hasFp16) {
    throw new Error(
      'Questa GPU non supporta shader-f16 (richiesto da GLM-OCR). Usa LightOn 3 o Qwen3.5 4B.',
    );
  }

  const rawDtype = getEngineDtype(engineId, true);
  const dtype = engineId === 'qwen' && !gpu.hasFp16 ? 'q4' : rawDtype;
  await applyCachePolicyForEngine(engineId, dtype);

  const targetDevice: 'webgpu' | 'wasm' =
    canUseCpuFallback && (preferCpu || !gpu.available) ? 'wasm' : 'webgpu';

  // If this worker was already locked to the WebGPU (asyncify) binary, ask the main thread to spawn a fresh CPU worker
  if (configuredWasmMode !== null && configuredWasmMode !== targetDevice) {
    throw new Error('WASM_MODE_MISMATCH');
  }
  configureWasmRuntime(targetDevice);

  const loadWithDevice = async (device: 'webgpu' | 'wasm'): Promise<LoadedVlmEntry> => {
    const tracker = makeProgressAggregator(engineId, requestId, meta.expectedWeightFiles ?? 6);
    let timedOut = false;
    const runWithStallGuard = async <T>(work: Promise<T>): Promise<T> => {
      let rejectStall: ((err: Error) => void) | null = null;
      const stallPromise = new Promise<never>((_, reject) => {
        rejectStall = reject;
      });
      tracker.onInitStall(() => {
        timedOut = true;
        rejectStall?.(
          new Error(
            `L'avvio di ${meta.label} si è bloccato dopo il download (memoria o browser non sufficiente). Prova a ricaricare o usa Browser locale.`,
          ),
        );
      });
      try {
        return await Promise.race([work, stallPromise]);
      } finally {
        tracker.stop();
      }
    };

    const loadVlm = (async () => {
      const processor = await AutoProcessor.from_pretrained(modelId, {
        progress_callback: tracker.callback as never,
      });
      // Fix missing do_normalize / bicubic resample in preprocessor_config.json for cached & fresh loads
      normalizeImageProcessorConfig(
        (processor as { image_processor?: Record<string, unknown> }).image_processor,
        engineId,
      );
      const loaderOpts = {
        device,
        dtype,
        progress_callback: tracker.callback as never,
      };
      const model =
        engineId === 'qwen'
          ? await Qwen3_5ForConditionalGeneration.from_pretrained(modelId, loaderOpts)
          : engineId === 'lighton'
            ? await LightOnOcrForConditionalGeneration.from_pretrained(modelId, loaderOpts)
            : await GlmOcrForConditionalGeneration.from_pretrained(modelId, loaderOpts);
      if (timedOut) {
        try {
          if (typeof (model as { dispose?: () => Promise<unknown> }).dispose === 'function') {
            await (model as { dispose: () => Promise<unknown> }).dispose();
          }
        } catch {
          // Best-effort cleanup of late-resolving model after timeout
        }
      }
      return {
        processor,
        model: model as unknown as LoadedVlmEntry['model'],
      };
    })();
    // Prevent unhandled rejection if loadVlm fails after stall timeout already won Promise.race
    loadVlm.catch(() => {});

    const { processor, model } = await runWithStallGuard(loadVlm);
    return {
      engineId,
      modelId,
      dtype,
      device,
      processor,
      model,
    };
  };

  let entry: LoadedVlmEntry;
  try {
    entry = await loadWithDevice(targetDevice);
  } catch (err) {
    if (canUseCpuFallback && targetDevice === 'webgpu' && isWebGpuRuntimeError(err)) {
      // Cannot swap asyncify.wasm -> ort-wasm-simd-threaded.wasm in the same worker; signal clean restart
      throw new Error('RESTART_FOR_CPU');
    }
    throw err;
  }
  loadedModels.set(engineId, entry);
  return entry;
}

const cancelledRequestIds = new Set<number>();
let activeRecognizeRequestId: number | null = null;
let activeRecognizeEngineId: LocalEngineId | null = null;
let activeStoppingCriteria: InterruptableStoppingCriteria | null = null;
let taskQueue: Promise<void> = Promise.resolve();

function enqueueTask(work: () => Promise<void>) {
  taskQueue = taskQueue.then(work, work);
}

self.addEventListener('message', (event: MessageEvent<WorkerInbound>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'ping') {
    post({ type: 'pong', pingId: msg.pingId });
    return;
  }

  if (msg.type === 'cancel') {
    if (typeof msg.requestId === 'number') {
      if (cancelledRequestIds.size >= 200) {
        const oldest = cancelledRequestIds.values().next().value;
        if (oldest !== undefined) cancelledRequestIds.delete(oldest);
      }
      cancelledRequestIds.add(msg.requestId);
      if (activeRecognizeRequestId === msg.requestId && activeStoppingCriteria) {
        activeStoppingCriteria.interrupt();
      }
    }
    return;
  }

  if (!isValidLocalEngineId(msg.engineId)) return;

  if (msg.type === 'unload') {
    if (activeStoppingCriteria && activeRecognizeEngineId === msg.engineId) {
      activeStoppingCriteria.interrupt();
    }
    enqueueTask(async () => {
      const entry = loadedModels.get(msg.engineId);
      if (entry) {
        try {
          if (typeof entry.model.dispose === 'function') {
            await entry.model.dispose();
          }
        } catch {
          // Dispose errors are non-fatal
        }
        loadedModels.delete(msg.engineId);
      }
      const shouldClearCache = msg.clearCache !== false;
      const modelId = RECOGNITION_ENGINE_MAP[msg.engineId].modelId;
      if (shouldClearCache && modelId) {
        await clearModelCache(modelId);
      }
      const isCached = shouldClearCache
        ? false
        : await isModelCached(msg.engineId, entry?.dtype);
      post({
        type: 'unloaded',
        requestId: msg.requestId,
        engineId: msg.engineId,
        clearedCache: shouldClearCache,
        isCached,
      });
    });
    return;
  }

  if (msg.type === 'load') {
    enqueueTask(async () => {
      try {
        const entry = await ensureLoaded(msg.engineId, msg.requestId, Boolean(msg.preferCpu));
        const isCached = await isModelCached(msg.engineId, entry.dtype);
        post({
          type: 'loaded',
          requestId: msg.requestId,
          engineId: msg.engineId,
          device: entry.device,
          isCached,
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : '';
        if (
          msg.engineId === 'lighton' &&
          !msg.preferCpu &&
          configuredWasmMode !== 'wasm' &&
          (errMsg === 'RESTART_FOR_CPU' || errMsg === 'WASM_MODE_MISMATCH')
        ) {
          post({
            type: 'restart_for_cpu',
            requestId: msg.requestId,
            engineId: 'lighton',
            reason: 'load_failed',
          });
          return;
        }
        if (isWebGpuDeviceLostError(err)) {
          const prev = loadedModels.get(msg.engineId);
          loadedModels.delete(msg.engineId);
          const isCached = await isModelCached(msg.engineId, prev?.dtype);
          post({
            type: 'device_lost',
            requestId: msg.requestId,
            engineId: msg.engineId,
            isCached,
            error: formatFriendlyError(err, msg.engineId),
          });
          return;
        }
        post({
          type: 'error',
          requestId: msg.requestId,
          engineId: msg.engineId,
          error: formatFriendlyError(err, msg.engineId),
        });
      }
    });
    return;
  }

  if (msg.type === 'recognize') {
    enqueueTask(async () => {
      if (cancelledRequestIds.delete(msg.requestId)) {
        post({
          type: 'recognized',
          requestId: msg.requestId,
          engineId: msg.engineId,
          text: '',
          elapsedMs: 0,
          cancelled: true,
        });
        return;
      }

      let currentPhase: RecognizePhase = 'image';
      let generatedTokens = 0;

      const emitRecognizeProgress = (
        engineId: LocalEngineId,
        phase: RecognizePhase,
        tokens: number,
        isMathOnly: boolean,
      ) => {
        post({
          type: 'recognize_progress',
          requestId: msg.requestId,
          engineId,
          phase,
          tokens,
          statusText: formatRecognizePhaseLabel(phase, tokens, isMathOnly),
        });
      };

      const runInference = async (
        entry: LoadedVlmEntry,
      ): Promise<{
        text: string;
        cancelled: boolean;
        loopInfo?: TokenLoopInfo;
        nanDetected?: boolean;
      }> => {
        const isMathOnly = Boolean(RECOGNITION_ENGINE_MAP[entry.engineId].isMathOnly);
        let inputs: Record<string, unknown> | null = null;
        let generated: unknown = null;
        let trimmed: unknown = null;
        let loopInfo: TokenLoopInfo | undefined;
        let nanDetected = false;
        try {
          const maxNewTokens = RECOGNITION_ENGINE_MAP[entry.engineId].maxNewTokens ?? 96;
          currentPhase = 'image';
          generatedTokens = 0;
          emitRecognizeProgress(entry.engineId, 'image', 0, isMathOnly);
          const image = await RawImage.fromURL(msg.imageDataUrl);
          if (cancelledRequestIds.delete(msg.requestId)) {
            return { text: '', cancelled: true };
          }
          currentPhase = 'processor';
          emitRecognizeProgress(entry.engineId, 'processor', 0, isMathOnly);
          const messages =
            entry.engineId === 'lighton'
              ? [{ role: 'user', content: [{ type: 'image' }] }]
              : entry.engineId === 'glm'
                ? [
                    {
                      role: 'user',
                      content: [{ type: 'image' }, { type: 'text', text: 'Formula Recognition:' }],
                    },
                  ]
                : [
                    {
                      role: 'user',
                      content: [
                        { type: 'image' },
                        { type: 'text', text: getQwenPrompt(msg.language) },
                      ],
                    },
                  ];
          const templateOptions =
            entry.engineId === 'qwen'
              ? {
                  tokenize: false as const,
                  add_generation_prompt: true as const,
                  enable_thinking: false,
                }
              : {
                  tokenize: false as const,
                  add_generation_prompt: true as const,
                };
          const prompt = entry.processor.apply_chat_template(
            messages,
            templateOptions as { tokenize: false; add_generation_prompt: true },
          );
          // LightOnOCR-3 (PixtralProcessor) expects (image, prompt); Qwen3.5 and GLM-OCR expect (prompt, image)
          inputs = (
            entry.engineId === 'lighton'
              ? await entry.processor(image, prompt)
              : await entry.processor(prompt, image)
          ) as Record<string, unknown>;
          if (cancelledRequestIds.delete(msg.requestId)) {
            return { text: '', cancelled: true };
          }
          currentPhase = 'generate';
          emitRecognizeProgress(entry.engineId, 'generate', 0, isMathOnly);
          const stoppingCriteria = new InterruptableStoppingCriteria();
          activeRecognizeRequestId = msg.requestId;
          activeRecognizeEngineId = entry.engineId;
          activeStoppingCriteria = stoppingCriteria;
          const promptLength =
            (inputs as { input_ids?: { dims?: number[] } }).input_ids?.dims?.[1] ?? 0;
          const eosIds = mergeEosTokenIds(
            entry.engineId,
            entry.model.generation_config?.eos_token_id,
            entry.model.config?.eos_token_id,
            entry.model.config?.text_config?.eos_token_id,
            (entry.processor as { tokenizer?: { eos_token_id?: unknown } })?.tokenizer?.eos_token_id,
          );
          const loopGuard = new GeneratedOnlyLoopGuardProcessor(
            {
              promptLength,
              eosTokenIds: new Set(eosIds),
              repeatPenalty: 1.08,
              minCountForPenalty: 2,
              // Math expressions can legitimately repeat short operator patterns, so use a wider n-gram window
              noRepeatNgramSize: isMathOnly ? 5 : 4,
              windowSize: 64,
            },
            () => {
              nanDetected = true;
              stoppingCriteria.interrupt();
            },
          );
          let lastTokenEmit = 0;
          const streamer = createTokenStreamCounter(
            (tokenCount) => {
              generatedTokens = tokenCount;
              const now = Date.now();
              if (tokenCount === 1 || now - lastTokenEmit >= 180) {
                lastTokenEmit = now;
                emitRecognizeProgress(entry.engineId, 'generate', tokenCount, isMathOnly);
              }
            },
            (detected) => {
              loopInfo = detected;
              stoppingCriteria.interrupt();
            },
          );
          const generateArgs: Record<string, unknown> = {
            ...inputs,
            max_new_tokens: maxNewTokens,
            do_sample: false,
            logits_processor: [loopGuard],
            stopping_criteria: [stoppingCriteria],
            streamer,
            // Union of verified EOS IDs and model/tokenizer metadata so valid stop tokens are never dropped
            eos_token_id: eosIds,
          };
          generated = await entry.model.generate(generateArgs);
          if (cancelledRequestIds.delete(msg.requestId)) {
            return { text: '', cancelled: true };
          }
          if (nanDetected) {
            return { text: '', cancelled: false, nanDetected: true };
          }
          currentPhase = 'decode';
          emitRecognizeProgress(entry.engineId, 'decode', generatedTokens, isMathOnly);
          const inputLen = promptLength;
          const genLen = (generated as { dims?: number[] } | null)?.dims?.[1];
          if (typeof genLen === 'number' && inputLen > 0 && genLen <= inputLen) {
            return { text: '', cancelled: false };
          }
          const sliceable = generated as { slice?: (a: null, b: [number, null]) => unknown };
          trimmed =
            typeof sliceable?.slice === 'function' && inputLen > 0
              ? sliceable.slice(null, [inputLen, null])
              : generated;
          const decoded = entry.processor.batch_decode(trimmed as never, {
            skip_special_tokens: true,
          });
          return {
            text: Array.isArray(decoded) ? String(decoded[0] ?? '') : '',
            cancelled: false,
            ...(loopInfo ? { loopInfo } : {}),
          };
        } finally {
          if (trimmed && trimmed !== generated) {
            disposeTensorSafe(trimmed);
          }
          disposeTensorSafe(generated);
          if (inputs) {
            for (const val of Object.values(inputs)) {
              disposeTensorSafe(val);
            }
          }
          if (activeRecognizeRequestId === msg.requestId) {
            activeRecognizeRequestId = null;
            activeRecognizeEngineId = null;
            activeStoppingCriteria = null;
          }
        }
      };

      const t0 = Date.now();
      try {
        const entry = loadedModels.get(msg.engineId);
        if (!entry) {
          throw new Error(`${RECOGNITION_ENGINE_MAP[msg.engineId].label} non è ancora pronto.`);
        }
        if (typeof msg.imageDataUrl !== 'string' || !msg.imageDataUrl.startsWith('data:image/')) {
          throw new Error('Immagine non valida per il riconoscimento locale.');
        }

        const result = await runInference(entry);
        if (result.cancelled) {
          post({
            type: 'recognized',
            requestId: msg.requestId,
            engineId: msg.engineId,
            text: '',
            elapsedMs: Date.now() - t0,
            cancelled: true,
          });
          return;
        }

        // Handle early NaN logit collapse caught on the very first decode step
        if (result.nanDetected) {
          if (entry.engineId === 'lighton' && entry.device === 'webgpu') {
            await disposeLoadedEntry('lighton');
            post({
              type: 'restart_for_cpu',
              requestId: msg.requestId,
              engineId: 'lighton',
              reason: 'gpu_nan',
            });
            return;
          }
          post({
            type: 'error',
            requestId: msg.requestId,
            engineId: msg.engineId,
            error: `Valori numerici non validi (NaN) su ${entry.device === 'webgpu' ? 'WebGPU' : 'CPU'}: riprova o usa un altro modello.`,
          });
          return;
        }

        // Handle runaway repetition loops interrupted early by the streamer
        if (result.loopInfo) {
          const compact = result.text.replace(/\s+/g, ' ').trim();
          const hasTrailingNonWhitespaceLoop = /\S/.test(result.text.slice(-16));
          if (
            entry.engineId === 'lighton' &&
            entry.device === 'webgpu' &&
            (result.loopInfo.patternLength === 1 || isNaNLogitCorruption(result.text))
          ) {
            await disposeLoadedEntry('lighton');
            post({
              type: 'restart_for_cpu',
              requestId: msg.requestId,
              engineId: 'lighton',
              reason: 'gpu_nan',
            });
            return;
          }
          if (!hasTrailingNonWhitespaceLoop && compact.length > 0 && !isNaNLogitCorruption(compact)) {
            post({
              type: 'recognized',
              requestId: msg.requestId,
              engineId: msg.engineId,
              text: result.text.trim(),
              elapsedMs: Date.now() - t0,
            });
            return;
          }
          const preview = compact.length > 48 ? `${compact.slice(0, 47)}…` : compact;
          post({
            type: 'error',
            requestId: msg.requestId,
            engineId: msg.engineId,
            error: preview
              ? `Loop di generazione interrotto dopo ${result.loopInfo.tokenCount} token ("${preview}").`
              : `Loop di generazione interrotto dopo ${result.loopInfo.tokenCount} token.`,
          });
          return;
        }

        // Detect WebGPU NaN-logit collapse (e.g. "T%D!!!!!!!!!!!!!!!!…") and restart in a pure-CPU worker
        if (
          entry.engineId === 'lighton' &&
          entry.device === 'webgpu' &&
          isNaNLogitCorruption(result.text)
        ) {
          await disposeLoadedEntry('lighton');
          post({
            type: 'restart_for_cpu',
            requestId: msg.requestId,
            engineId: 'lighton',
            reason: 'gpu_nan',
          });
          return;
        }

        post({
          type: 'recognized',
          requestId: msg.requestId,
          engineId: msg.engineId,
          text: result.text,
          elapsedMs: Date.now() - t0,
        });
      } catch (err) {
        const entry = loadedModels.get(msg.engineId);
        const phaseLabel =
          currentPhase === 'image'
            ? 'fase immagine'
            : currentPhase === 'processor'
              ? 'fase input'
              : currentPhase === 'decode'
                ? 'fase decodifica'
                : `generazione token ${generatedTokens}`;
        if (isWebGpuDeviceLostError(err)) {
          if (msg.engineId === 'lighton' && entry?.device === 'webgpu') {
            await disposeLoadedEntry('lighton');
            post({
              type: 'restart_for_cpu',
              requestId: msg.requestId,
              engineId: 'lighton',
              reason: 'device_lost',
            });
            return;
          }
          const prev = loadedModels.get(msg.engineId);
          loadedModels.delete(msg.engineId);
          const isCached = await isModelCached(msg.engineId, prev?.dtype);
          post({
            type: 'device_lost',
            requestId: msg.requestId,
            engineId: msg.engineId,
            isCached,
            error: formatFriendlyError(err, msg.engineId, entry?.device, phaseLabel),
          });
          return;
        }
        if (msg.engineId === 'lighton' && entry?.device === 'webgpu' && isWebGpuRuntimeError(err)) {
          await disposeLoadedEntry('lighton');
          post({
            type: 'restart_for_cpu',
            requestId: msg.requestId,
            engineId: 'lighton',
            reason: 'load_failed',
          });
          return;
        }
        // transformers.js generate() has no try/finally around its decode loop, so a mid-generation
        // ORT/WebGPU failure can leak gpu-buffer KV-cache tensors until the tab crashes. Release the
        // worker cleanly while keeping weights cached so the next reload starts fresh.
        const failedPhase = currentPhase as RecognizePhase;
        if (failedPhase === 'generate' && entry?.device === 'webgpu' && isWebGpuRuntimeError(err)) {
          const dtype = entry.dtype;
          loadedModels.delete(msg.engineId);
          const isCached = await isModelCached(msg.engineId, dtype);
          post({
            type: 'device_lost',
            requestId: msg.requestId,
            engineId: msg.engineId,
            isCached,
            error: formatFriendlyError(err, msg.engineId, entry.device, phaseLabel),
          });
          return;
        }
        post({
          type: 'error',
          requestId: msg.requestId,
          engineId: msg.engineId,
          error: formatFriendlyError(err, msg.engineId, entry?.device, phaseLabel),
        });
      } finally {
        cancelledRequestIds.delete(msg.requestId);
      }
    });
  }
});
