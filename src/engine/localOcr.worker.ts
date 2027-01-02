/// <reference lib="webworker" />
import {
  AutoProcessor,
  AutoTokenizer,
  InterruptableStoppingCriteria,
  Lfm2VlForConditionalGeneration,
  LogitsProcessor,
  Qwen3_5ForConditionalGeneration,
  RawImage,
  Tensor,
  VisionEncoderDecoderModel,
  env,
} from '@huggingface/transformers';
import {
  InferenceSession,
  Tensor as OrtTensor,
  env as ortEnv,
} from 'onnxruntime-web';
import {
  encodeVisionInputs,
  expandImagePlaceholderTokens,
  type OcrPixelImage,
} from './visionEncode';
import { isNaNLogitCorruption } from './latexFormat';
import {
  PPOCR_LATIN_FILES,
  RECOGNITION_ENGINE_MAP,
  applyGeneratedOnlyLoopGuard,
  buildOrtWasmPaths,
  buildPpOcrVocab,
  collectValidCachedModelUrls,
  computeOrtNumThreads,
  createTokenStreamCounter,
  decodeBase64DataUrl,
  decodeCtcGreedy,
  findCachedDtypeForEngine,
  formatOrtDiagnosticSnippet,
  formatRecognizePhaseLabel,
  getEngineDtype,
  getLfmPrompt,
  isValidLocalEngineId,
  mergeEosTokenIds,
  normalizeImageProcessorConfig,
  urlMatchesModelId,
  type LocalEngineId,
  type LoopGuardOptions,
  type RecognizePhase,
  type TokenLoopInfo,
} from './recognitionEngines';

interface PixelPayload {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  inkRatio?: number;
}

interface LoadMessage {
  type: 'load';
  sessionId: number;
  requestId: number;
  engineId: LocalEngineId;
  workerMode: 'webgpu' | 'wasm';
  preferCpu?: boolean;
}

interface RecognizeMessage {
  type: 'recognize';
  sessionId: number;
  requestId: number;
  engineId: LocalEngineId;
  language: 'it' | 'en';
  maxNewTokens?: number;
  pixels?: PixelPayload;
  imageDataUrl?: string;
}

interface UnloadMessage {
  type: 'unload';
  sessionId: number;
  requestId: number;
  engineId: LocalEngineId;
  clearCache?: boolean;
}

interface CancelMessage {
  type: 'cancel';
  sessionId: number;
  requestId: number;
}

interface PingMessage {
  type: 'ping';
  sessionId: number;
  pingId: number;
}

type WorkerInbound =
  | LoadMessage
  | RecognizeMessage
  | UnloadMessage
  | CancelMessage
  | PingMessage;

interface ProgressPayload {
  status?: string;
  file?: string;
  loaded?: number;
  total?: number;
}

interface LoadedModel {
  engineId: LocalEngineId;
  modelId: string;
  dtype: 'fp16' | 'q4' | 'q4f16';
  device: 'webgpu' | 'wasm';
  processor?: Awaited<ReturnType<typeof AutoProcessor.from_pretrained>>;
  tokenizer?: Awaited<ReturnType<typeof AutoTokenizer.from_pretrained>>;
  model?: {
    generate: (args: Record<string, unknown>) => Promise<unknown>;
    dispose?: () => Promise<unknown>;
    generation_config?: { eos_token_id?: unknown };
    config?: { eos_token_id?: unknown; text_config?: { eos_token_id?: unknown } };
  };
  ppocrSession?: InferenceSession;
  ppocrVocab?: string[];
  ppocrInputName?: string;
  ppocrOutputName?: string;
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
      const data = indexed[i]?.data;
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
// Avoid nested worker proxies and SharedArrayBuffer errors inside iframes
if (env.backends?.onnx?.wasm) {
  env.backends.onnx.wasm.proxy = false;
  env.backends.onnx.wasm.simd = true;
  const canThread = typeof self !== 'undefined' && Boolean(self.crossOriginIsolated);
  env.backends.onnx.wasm.numThreads = computeOrtNumThreads(
    canThread,
    typeof self !== 'undefined' ? self.navigator?.hardwareConcurrency : undefined,
  );
}
// Do not force powerPreference: 'high-performance' — on Linux dual-GPU laptops it
// can trigger Dawn/Vulkan driver hangs that freeze the browser tab.

let activeSessionId = 0;
let configuredWasmMode: 'webgpu' | 'wasm' | null = null;
let cacheSupported = false;
let envConfigured = false;
let loadedModel: LoadedModel | null = null;

const cancelledIds = new Set<number>();
let activeRecognizeRequestId: number | null = null;
let activeStoppingCriteria: InterruptableStoppingCriteria | null = null;
let taskQueue: Promise<void> = Promise.resolve();
const promptTemplateCache = new WeakMap<object, Map<string, string>>();
interface CachedPromptTokenTensors {
  inputIds: BigInt64Array;
  inputIdsDims: number[];
  attentionMask?: BigInt64Array;
  attentionMaskDims?: number[];
}
const promptTokenCache = new WeakMap<object, Map<string, CachedPromptTokenTensors>>();

function getCachedTextInputs(
  processor: object,
  procTokenizer: (text: string[]) => Record<string, unknown>,
  cacheKey: string,
  buildExpandedPrompt: () => string,
): Record<string, Tensor> {
  let byKey = promptTokenCache.get(processor);
  if (!byKey) {
    byKey = new Map<string, CachedPromptTokenTensors>();
    promptTokenCache.set(processor, byKey);
  }
  let cached = byKey.get(cacheKey);
  if (!cached) {
    const raw = procTokenizer([buildExpandedPrompt()]);
    const ids = raw.input_ids as { data?: BigInt64Array; dims?: number[] } | undefined;
    const mask = raw.attention_mask as { data?: BigInt64Array; dims?: number[] } | undefined;
    if (!ids?.data || !ids.dims) {
      throw new Error('Impossibile tokenizzare il prompt del modello.');
    }
    cached = {
      inputIds: BigInt64Array.from(ids.data),
      inputIdsDims: [...ids.dims],
      ...(mask?.data && mask.dims
        ? { attentionMask: BigInt64Array.from(mask.data), attentionMaskDims: [...mask.dims] }
        : {}),
    };
    for (const val of Object.values(raw)) disposeTensorSafe(val);
    byKey.set(cacheKey, cached);
  }
  const out: Record<string, Tensor> = {
    input_ids: new Tensor('int64', cached.inputIds.slice(), cached.inputIdsDims),
  };
  if (cached.attentionMask && cached.attentionMaskDims) {
    out.attention_mask = new Tensor('int64', cached.attentionMask.slice(), cached.attentionMaskDims);
  }
  return out;
}

function getCachedRawPrompt(
  processor: object,
  cacheKey: string,
  build: () => unknown,
  errorMsg: string,
): string {
  let byKey = promptTemplateCache.get(processor);
  if (!byKey) {
    byKey = new Map<string, string>();
    promptTemplateCache.set(processor, byKey);
  }
  const existing = byKey.get(cacheKey);
  if (existing !== undefined) return existing;
  const built = build();
  if (typeof built !== 'string') {
    throw new Error(errorMsg);
  }
  byKey.set(cacheKey, built);
  return built;
}

function post(msg: Record<string, unknown>, sessionId = activeSessionId) {
  self.postMessage({ ...msg, sessionId });
}

function enqueue(work: () => Promise<void>) {
  taskQueue = taskQueue.then(work, work);
}

function supportsWasmJspi(): boolean {
  return (
    typeof WebAssembly !== 'undefined' &&
    typeof (WebAssembly as unknown as { Suspending?: unknown }).Suspending === 'function'
  );
}

function configureWasmRuntime(mode: 'webgpu' | 'wasm') {
  if (configuredWasmMode !== null && configuredWasmMode !== mode) {
    throw new Error('FALLBACK_CPU');
  }
  configuredWasmMode = mode;
  const onnxEnv = env.backends?.onnx as
    | {
        versions?: { web?: string };
        wasm?: { wasmPaths?: { mjs: string; wasm: string }; numThreads?: number };
      }
    | undefined;
  if (!onnxEnv?.wasm) return;
  const canThread = typeof self !== 'undefined' && Boolean(self.crossOriginIsolated);
  const numThreads =
    mode === 'webgpu'
      ? 1
      : computeOrtNumThreads(
          canThread,
          typeof self !== 'undefined' ? self.navigator?.hardwareConcurrency : undefined,
        );
  // WebGPU runs model compute on GPU shaders; keeping WASM at 1 thread avoids spawning
  // idle pthread pools and contention during GPU session initialization.
  onnxEnv.wasm.numThreads = numThreads;
  ortEnv.wasm.proxy = false;
  ortEnv.wasm.simd = true;
  ortEnv.wasm.numThreads = numThreads;

  const ortVer = onnxEnv.versions?.web ?? ortEnv.versions?.web;
  if (!ortVer) return;
  const origin =
    typeof self !== 'undefined' && self.location?.origin ? self.location.origin : '';
  const useJspi = mode === 'webgpu' && supportsWasmJspi();
  const wasmPaths = buildOrtWasmPaths(mode, ortVer, origin, useJspi);
  onnxEnv.wasm.wasmPaths = wasmPaths;
  ortEnv.wasm.wasmPaths = wasmPaths;
}

async function configureEnvironment() {
  if (envConfigured) return;
  envConfigured = true;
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
  (env as { useWasmCache?: boolean }).useWasmCache = cacheSupported;
  if (cacheSupported) {
    try {
      if (
        typeof self.navigator.storage?.persist === 'function' &&
        !(await self.navigator.storage.persisted?.())
      ) {
        await self.navigator.storage.persist().catch(() => false);
      }
    } catch {
      // Ignore storage persistence errors
    }
  }
}

async function detectWebGpuInWorker(): Promise<{ available: boolean; hasFp16: boolean }> {
  try {
    const nav = self.navigator as WorkerNavigator & {
      gpu?: {
        requestAdapter: () => Promise<{
          features?: { has?: (f: string) => boolean };
          isFallbackAdapter?: boolean;
          info?: { isFallbackAdapter?: boolean };
        } | null>;
      };
    };
    if (!nav.gpu || typeof nav.gpu.requestAdapter !== 'function') {
      return { available: false, hasFp16: false };
    }
    const adapter = (await nav.gpu.requestAdapter()) as
      | {
          features?: { has?: (f: string) => boolean };
          isFallbackAdapter?: boolean;
          info?: { isFallbackAdapter?: boolean };
        }
      | null
      | undefined;
    if (!adapter || adapter.isFallbackAdapter || adapter.info?.isFallbackAdapter) {
      return { available: false, hasFp16: false };
    }
    return {
      available: true,
      hasFp16: Boolean(adapter.features?.has?.('shader-f16')),
    };
  } catch {
    return { available: false, hasFp16: false };
  }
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
    return false;
  }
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
    // Best-effort cleanup
  }
}

async function disposeLoadedModel() {
  const current = loadedModel;
  if (!current) return;
  loadedModel = null;
  try {
    if (current.ppocrSession) {
      await current.ppocrSession.release();
    } else if (current.model && typeof current.model.dispose === 'function') {
      await current.model.dispose();
    }
  } catch {
    // Non-fatal disposal error
  }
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
    // Best-effort cleanup
  }
}

function isWebGpuDeviceLostError(err: unknown): boolean {
  const lower = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase();
  return (
    lower.includes('device] is lost') ||
    lower.includes('device is lost') ||
    lower.includes('device lost') ||
    lower.includes('mapasyncstatus') ||
    lower.includes('mapasync') ||
    lower.includes('buffer_manager') ||
    lower.includes('context lost') ||
    lower.includes('invalid buffer') ||
    (lower.includes('ortrun') &&
      (lower.includes('wgpu') || lower.includes('webgpu') || lower.includes('lost')))
  );
}

function isWebGpuRuntimeError(err: unknown): boolean {
  if (isWebGpuDeviceLostError(err)) return true;
  const lower = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase();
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

function formatFriendlyError(
  err: unknown,
  engineId?: LocalEngineId,
  device?: 'webgpu' | 'wasm',
  phaseLabel?: string,
): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const lower = raw.toLowerCase();
  const suffix = phaseLabel ? ` (${phaseLabel})` : '';
  if (isWebGpuDeviceLostError(err)) {
    return 'La GPU del browser si è interrotta (memoria video esaurita o driver in pausa). Ricarica il modello dalla cache.';
  }
  if (lower.includes('shader-f16') || lower.includes('f16')) {
    return `Precisione FP16 non supportata su questa GPU per ${engineId ? RECOGNITION_ENGINE_MAP[engineId].label : 'questo modello'}. Passa a CPU stabile.`;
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
  if (lower.includes('securityerror') || lower.includes('caches')) {
    return 'Archiviazione browser bloccata in questa finestra.';
  }
  if (lower.includes('ortrun') || lower.includes('onnxruntime') || lower.includes('/mnt/')) {
    const backendLabel = device === 'wasm' ? 'CPU' : device === 'webgpu' ? 'WebGPU' : 'locale';
    const detail = formatOrtDiagnosticSnippet(raw);
    return detail
      ? `Errore del motore ${backendLabel}${suffix}: ${detail}`
      : `Errore del motore ${backendLabel}${suffix}. Prova a ricaricare il modello dalla cache.`;
  }
  const base = raw || 'Errore durante l’operazione del modello locale.';
  return phaseLabel && !base.includes(phaseLabel) ? `${base}${suffix}` : base;
}

function isWeightFile(fileName?: string): boolean {
  if (!fileName) return false;
  const lower = fileName.toLowerCase();
  return lower.endsWith('.onnx') || lower.includes('.onnx_data');
}

function createProgressTracker(
  sessionId: number,
  engineId: LocalEngineId,
  requestId: number,
  expectedWeightFiles: number,
) {
  const files = new Map<string, { loaded: number; total: number }>();
  const done = new Set<string>();
  let lastEmit = 0;
  let initTimer: ReturnType<typeof setInterval> | null = null;
  let initStartedAt = 0;
  let stallHandler: (() => void) | null = null;
  let stalled = false;

  const stop = () => {
    if (initTimer !== null) {
      clearInterval(initTimer);
      initTimer = null;
    }
  };

  const startInitHeartbeat = () => {
    if (initTimer !== null) return;
    initStartedAt = Date.now();
    post(
      {
        type: 'progress',
        requestId,
        engineId,
        progress: 99,
        statusText: 'Avvio motore…',
      },
      sessionId,
    );
    initTimer = setInterval(() => {
      const sec = Math.max(1, Math.round((Date.now() - initStartedAt) / 1000));
      post(
        {
          type: 'progress',
          requestId,
          engineId,
          progress: 99,
          statusText: `Avvio motore… ${sec}s`,
        },
        sessionId,
      );
      const stallLimitSec = configuredWasmMode === 'webgpu' ? 40 : 75;
      if (sec >= stallLimitSec && !stalled && stallHandler) {
        stalled = true;
        stop();
        stallHandler();
      }
    }, 1000);
  };

  const callback = (info: ProgressPayload) => {
    if (!info) return;
    if (info.file && isWeightFile(info.file)) {
      if (info.status === 'done') {
        done.add(info.file);
        const existing = files.get(info.file);
        if (existing) {
          files.set(info.file, { loaded: existing.total, total: existing.total });
        }
      } else {
        const total = typeof info.total === 'number' && info.total > 0 ? info.total : 0;
        const loaded = typeof info.loaded === 'number' && info.loaded >= 0 ? info.loaded : 0;
        if (total > 0) {
          files.set(info.file, { loaded, total });
        }
      }
    }

    const now = Date.now();
    if (info.status === 'progress' && now - lastEmit < 140) return;
    lastEmit = now;

    let sumLoaded = 0;
    let sumTotal = 0;
    for (const f of files.values()) {
      sumLoaded += Math.min(f.loaded, f.total);
      sumTotal += f.total;
    }

    const hasWeights = sumTotal > 0;
    const seenAll = files.size >= expectedWeightFiles;
    const allDone =
      seenAll && hasWeights && (done.size >= expectedWeightFiles || sumLoaded >= sumTotal);

    if (allDone) {
      startInitHeartbeat();
      return;
    }

    stop();
    const loadedMb = Math.round(sumLoaded / 1_000_000);
    const totalMb = Math.round(sumTotal / 1_000_000);
    const rawPct = hasWeights ? Math.round((sumLoaded / sumTotal) * 100) : 0;
    const percent = !hasWeights
      ? 0
      : seenAll
        ? Math.min(98, rawPct)
        : Math.min(Math.round((files.size / expectedWeightFiles) * 90), rawPct);

    post(
      {
        type: 'progress',
        requestId,
        engineId,
        progress: percent,
        statusText: !hasWeights
          ? 'Preparazione download…'
          : seenAll
            ? `Download… ${loadedMb}/${totalMb} MB`
            : `Download… ${loadedMb} MB`,
      },
      sessionId,
    );
  };

  return {
    callback,
    stop,
    onStall: (handler: () => void) => {
      stallHandler = handler;
    },
  };
}

async function extractPixelImage(msg: RecognizeMessage): Promise<OcrPixelImage> {
  if (
    msg.pixels &&
    msg.pixels.width > 0 &&
    msg.pixels.height > 0 &&
    msg.pixels.data instanceof Uint8ClampedArray &&
    msg.pixels.data.length === msg.pixels.width * msg.pixels.height * 4
  ) {
    return msg.pixels;
  }
  if (typeof msg.imageDataUrl === 'string' && msg.imageDataUrl.startsWith('data:image/')) {
    const decoded = decodeBase64DataUrl(msg.imageDataUrl);
    const raw = decoded
      ? await RawImage.fromBlob(
          new Blob([decoded.bytes as BlobPart], { type: decoded.mimeType }),
        )
      : await RawImage.fromURL(msg.imageDataUrl);
    const rgba = raw.rgba();
    const copy = new Uint8ClampedArray(rgba.data.length);
    copy.set(rgba.data);
    return {
      width: rgba.width,
      height: rgba.height,
      data: copy,
    };
  }
  throw new Error('Immagine non valida per il riconoscimento locale.');
}

async function handleLoad(msg: LoadMessage) {
  const { sessionId, requestId, engineId, workerMode } = msg;
  const preferCpu = Boolean(msg.preferCpu) || workerMode === 'wasm';
  const meta = RECOGNITION_ENGINE_MAP[engineId];
  const modelId = meta.modelId;
  if (!modelId) {
    throw new Error(`Modello non configurato per ${meta.label}.`);
  }

  // Already loaded on the right backend (also verify dtype if not PP-OCRv5)
  const expectedDevice = preferCpu ? 'wasm' : workerMode;
  if (
    loadedModel &&
    loadedModel.engineId === engineId &&
    loadedModel.device === expectedDevice &&
    (engineId === 'ppocr' || expectedDevice === 'webgpu' || loadedModel.dtype === getEngineDtype(engineId, false))
  ) {
    const isCached = await isModelCached(engineId, loadedModel.dtype);
    post({ type: 'loaded', requestId, engineId, device: loadedModel.device, isCached }, sessionId);
    return;
  }

  // Evict previous model cleanly before allocating a new one
  if (loadedModel) {
    const prev = loadedModel;
    await disposeLoadedModel();
    if (prev.engineId !== engineId) {
      const prevCached = await isModelCached(prev.engineId, prev.dtype);
      post(
        {
          type: 'evicted',
          engineId: prev.engineId,
          isCached: prevCached,
        },
        sessionId,
      );
    }
  }

  await configureEnvironment();

  const gpu = preferCpu
    ? { available: false, hasFp16: false }
    : await detectWebGpuInWorker();

  // Never initialize the CPU WASM binary inside a WebGPU worker session
  if (!preferCpu && workerMode === 'webgpu' && !gpu.available) {
    throw new Error('FALLBACK_CPU');
  }

  const targetDevice: 'webgpu' | 'wasm' = preferCpu || !gpu.available ? 'wasm' : 'webgpu';
  const dtype = getEngineDtype(engineId, targetDevice === 'webgpu' && gpu.hasFp16);

  configureWasmRuntime(targetDevice);

  if (engineId === 'ppocr') {
    const ppTargetDevice: 'wasm' = 'wasm';
    configureWasmRuntime(ppTargetDevice);
    const cache =
      cacheSupported && typeof caches !== 'undefined'
        ? await caches.open('transformers-cache').catch(() => null)
        : null;

    const loadCachedBytes = async (
      url: string,
      contentType: string,
      expectedBytes: number,
      emitProgress: boolean,
    ): Promise<Uint8Array> => {
      if (cache) {
        try {
          const hit = await cache.match(url);
          if (hit && hit.ok) {
            const ct = (hit.headers.get('content-type') ?? '').toLowerCase();
            if (!ct.startsWith('text/html')) {
              const cachedBuf = new Uint8Array(await hit.arrayBuffer());
              if (cachedBuf.byteLength >= (emitProgress ? 1024 : 16)) {
                return cachedBuf;
              }
            }
          }
        } catch {
          // Proceed to network fetch
        }
      }

      if (emitProgress) {
        post(
          {
            type: 'progress',
            requestId,
            engineId,
            progress: 5,
            statusText: 'Preparazione download…',
          },
          sessionId,
        );
      }

      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`Download fallito (HTTP ${res.status}).`);
      }
      const totalHeader = Number.parseInt(res.headers.get('content-length') ?? '', 10);
      const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : expectedBytes;

      let bytes: Uint8Array;
      if (emitProgress && res.body) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let loaded = 0;
        let lastEmit = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            chunks.push(value);
            loaded += value.byteLength;
            const now = Date.now();
            if (now - lastEmit >= 100) {
              lastEmit = now;
              const pct = Math.min(96, Math.round((loaded / Math.max(1, total)) * 100));
              const loadedMb = (loaded / 1_000_000).toFixed(1).replace('.', ',');
              const totalMb = (total / 1_000_000).toFixed(1).replace('.', ',');
              post(
                {
                  type: 'progress',
                  requestId,
                  engineId,
                  progress: pct,
                  statusText: `Download… ${loadedMb}/${totalMb} MB`,
                },
                sessionId,
              );
            }
          }
        }
        bytes = new Uint8Array(loaded);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
      } else {
        bytes = new Uint8Array(await res.arrayBuffer());
      }

      if (bytes.byteLength < (emitProgress ? 1024 : 16)) {
        throw new Error('File del modello incompleto.');
      }

      if (cache) {
        try {
          await cache.put(
            url,
            new Response(bytes.slice().buffer as ArrayBuffer, {
              status: 200,
              headers: {
                'content-type': contentType,
                'content-length': String(bytes.byteLength),
              },
            }),
          );
        } catch {
          // Best-effort cache write (e.g. private browsing quota)
        }
      }

      return bytes;
    };

    const [modelBytes, dictBytes] = await Promise.all([
      loadCachedBytes(
        PPOCR_LATIN_FILES.modelUrl,
        'application/octet-stream',
        PPOCR_LATIN_FILES.expectedBytes,
        true,
      ),
      loadCachedBytes(PPOCR_LATIN_FILES.dictUrl, 'text/plain; charset=utf-8', 1634, false),
    ]);

    post(
      {
        type: 'progress',
        requestId,
        engineId,
        progress: 98,
        statusText: 'Avvio motore…',
      },
      sessionId,
    );

    const dictText = new TextDecoder('utf-8').decode(dictBytes);
    const vocab = buildPpOcrVocab(dictText);
    const session = await InferenceSession.create(modelBytes, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });

    const inputName = session.inputNames[0] ?? PPOCR_LATIN_FILES.inputName;
    const outputName = session.outputNames[0] ?? PPOCR_LATIN_FILES.outputName;

    loadedModel = {
      engineId,
      modelId,
      dtype: 'q4',
      device: ppTargetDevice,
      ppocrSession: session,
      ppocrVocab: vocab,
      ppocrInputName: inputName,
      ppocrOutputName: outputName,
    };

    const isCached = await isModelCached(engineId, 'q4');
    post({ type: 'loaded', requestId, engineId, device: ppTargetDevice, isCached }, sessionId);
    return;
  }

  const tracker = createProgressTracker(
    sessionId,
    engineId,
    requestId,
    meta.expectedWeightFiles ?? 6,
  );
  let timedOut = false;

  const loadWork = (async () => {
    const isEncDec = engineId === 'texteller';
    const [processor, tokenizer] = await Promise.all([
      AutoProcessor.from_pretrained(modelId, {
        progress_callback: tracker.callback as never,
      }),
      isEncDec
        ? AutoTokenizer.from_pretrained(modelId, {
            progress_callback: tracker.callback as never,
          })
        : Promise.resolve(undefined),
    ]);
    normalizeImageProcessorConfig(
      (processor as { image_processor?: Record<string, unknown> }).image_processor,
      engineId,
    );
    const opts: Record<string, unknown> = {
      device: targetDevice,
      dtype,
      progress_callback: tracker.callback as never,
      session_options: {
        graphOptimizationLevel: 'all',
        enableCpuMemArena: true,
        enableMemPattern: true,
        executionMode: 'sequential',
      },
    };
    if (engineId === 'lighton4b') {
      opts.use_external_data_format = {
        decoder_model_merged: 2,
        embed_tokens: 1,
        vision_encoder: 1,
      };
    }
    const model =
      engineId === 'lfm'
        ? await Lfm2VlForConditionalGeneration.from_pretrained(modelId, opts)
        : engineId === 'qwen35' || engineId === 'lighton4b'
          ? await Qwen3_5ForConditionalGeneration.from_pretrained(modelId, opts)
          : await VisionEncoderDecoderModel.from_pretrained(modelId, opts);
    if (timedOut) {
      try {
        if (typeof (model as { dispose?: () => Promise<unknown> }).dispose === 'function') {
          await (model as { dispose: () => Promise<unknown> }).dispose();
        }
      } catch {
        // Best-effort cleanup
      }
      throw new Error(`L'avvio di ${meta.label} è stato interrotto dopo il timeout.`);
    }
    return {
      processor,
      tokenizer,
      model: model as unknown as LoadedModel['model'],
    };
  })();
  loadWork.catch(() => {});

  const { processor, tokenizer, model } = await new Promise<{
    processor: LoadedModel['processor'];
    tokenizer: LoadedModel['tokenizer'];
    model: LoadedModel['model'];
  }>((resolve, reject) => {
    tracker.onStall(() => {
      timedOut = true;
      reject(
        new Error(
          `L'avvio di ${meta.label} si è bloccato dopo il download. Riprova o usa la modalità CPU stabile.`,
        ),
      );
    });
    loadWork.then(resolve, reject).finally(() => tracker.stop());
  });

  loadedModel = {
    engineId,
    modelId,
    dtype,
    device: targetDevice,
    processor,
    ...(tokenizer ? { tokenizer } : {}),
    model,
  };
  const isCached = await isModelCached(engineId, dtype);
  post({ type: 'loaded', requestId, engineId, device: targetDevice, isCached }, sessionId);
}

async function handleRecognize(msg: RecognizeMessage) {
  const { sessionId, requestId, engineId, language } = msg;
  if (cancelledIds.delete(requestId)) {
    post({ type: 'recognized', requestId, engineId, text: '', elapsedMs: 0, cancelled: true }, sessionId);
    return;
  }

  const entry = loadedModel;
  if (!entry || entry.engineId !== engineId) {
    throw new Error(`${RECOGNITION_ENGINE_MAP[engineId].label} non è ancora pronto.`);
  }

  const meta = RECOGNITION_ENGINE_MAP[engineId];
  const isMathOnly = Boolean(meta.isMathOnly);
  const metaMaxTokens = meta.maxNewTokens ?? 96;
  const maxNewTokens =
    typeof msg.maxNewTokens === 'number' && Number.isFinite(msg.maxNewTokens)
      ? Math.max(8, Math.min(metaMaxTokens, Math.round(msg.maxNewTokens)))
      : metaMaxTokens;
  const isEncDec = engineId === 'texteller';
  const t0 = Date.now();

  let phase: RecognizePhase = 'image';
  let tokens = 0;
  let inputs: Record<string, unknown> | null = null;
  let generated: unknown = null;
  let trimmed: unknown = null;
  let loopInfo: TokenLoopInfo | undefined;
  let nanDetected = false;

  const emitPhase = (nextPhase: RecognizePhase, tokenCount: number) => {
    phase = nextPhase;
    tokens = tokenCount;
    post(
      {
        type: 'recognize_progress',
        requestId,
        engineId,
        phase: nextPhase,
        tokens: tokenCount,
        statusText: formatRecognizePhaseLabel(nextPhase, tokenCount, isMathOnly),
      },
      sessionId,
    );
  };

  try {
    // 1. Validate & encode raw RGBA pixels in pure JS (zero OffscreenCanvas / TensorOpRegistry ops)
    emitPhase('image', 0);
    const pixelImage = await extractPixelImage(msg);
    if (cancelledIds.delete(requestId)) {
      post({ type: 'recognized', requestId, engineId, text: '', elapsedMs: Date.now() - t0, cancelled: true }, sessionId);
      return;
    }

    // 2. Pack normalized vision patches & tokenize prompt directly
    emitPhase('processor', 0);
    const tEnc0 = Date.now();
    const encoded = encodeVisionInputs(engineId, pixelImage, {
      device: entry.device,
      prevalidatedInkRatio: msg.pixels?.inkRatio,
    });
    const encMs = Date.now() - tEnc0;
    if (encoded.kind === 'ppocr') {
      const ppSession = entry.ppocrSession;
      const ppVocab = entry.ppocrVocab;
      if (!ppSession || !ppVocab) {
        throw new Error('PP-OCRv5 non è ancora pronto.');
      }
      emitPhase('generate', 0);
      const inputName = entry.ppocrInputName ?? PPOCR_LATIN_FILES.inputName;
      const outputName = entry.ppocrOutputName ?? PPOCR_LATIN_FILES.outputName;
      const inputTensor = new OrtTensor('float32', encoded.pixelValues, encoded.pixelDims);
      const tInf0 = Date.now();
      let outputs: InferenceSession.OnnxValueMapType | null = null;
      try {
        outputs = await ppSession.run({ [inputName]: inputTensor });
        const outTensor = outputs[outputName];
        if (!outTensor) {
          throw new Error('Output PP-OCRv5 mancante.');
        }
        const dims = outTensor.dims;
        const seqLen = Number(dims[1] ?? 0);
        const numClasses = Number(dims[2] ?? 0);
        const probs = outTensor.data as Float32Array;
        emitPhase('decode', 0);
        const decoded = decodeCtcGreedy(probs, seqLen, numClasses, ppVocab);
        console.info(
          `[localOcr worker] ppocr ${encoded.width}x${encoded.height} in ${Date.now() - tInf0}ms (enc ${encMs}ms, conf ${decoded.confidence.toFixed(2)})`,
        );
        if (cancelledIds.delete(requestId)) {
          post({ type: 'recognized', requestId, engineId, text: '', elapsedMs: Date.now() - t0, cancelled: true }, sessionId);
          return;
        }
        const safeText = decoded.confidence < 0.25 ? '' : decoded.text;
        post(
          {
            type: 'recognized',
            requestId,
            engineId,
            text: safeText,
            confidence: decoded.confidence,
            elapsedMs: Date.now() - t0,
          },
          sessionId,
        );
        return;
      } finally {
        disposeTensorSafe(inputTensor);
        if (outputs) {
          for (const val of Object.values(outputs)) {
            disposeTensorSafe(val);
          }
        }
      }
    }

    if (encoded.kind === 'texteller') {
      inputs = {
        pixel_values: new Tensor('float32', encoded.pixelValues, encoded.pixelDims),
      };
    } else if (encoded.kind === 'qwen35' || encoded.kind === 'lighton4b') {
      const processor = entry.processor;
      if (!processor) throw new Error('Processor del modello non disponibile.');
      const isLighton4b = encoded.kind === 'lighton4b';
      const label = isLighton4b ? 'LightOnOCR-3 4B' : 'Qwen3.5-2B';
      const rawPrompt = getCachedRawPrompt(
        processor as object,
        isLighton4b ? 'lighton4b' : `qwen35:${language}`,
        () => {
          const applyTemplate = processor.apply_chat_template as unknown as (
            msgs: unknown,
            opts: Record<string, unknown>,
          ) => unknown;
          const content = isLighton4b
            ? [{ type: 'image' }]
            : [
                { type: 'image' },
                {
                  type: 'text',
                  text: getLfmPrompt(language),
                },
              ];
          return applyTemplate.call(
            processor,
            [{ role: 'user', content }],
            {
              tokenize: false,
              add_generation_prompt: true,
              enable_thinking: false,
            },
          );
        },
        `Impossibile costruire il prompt ${label}.`,
      );
      const procTokenizer = (
        processor as {
          tokenizer?: (text: string[]) => Record<string, unknown>;
        }
      ).tokenizer;
      if (typeof procTokenizer !== 'function') {
        throw new Error('Tokenizer del modello non disponibile.');
      }
      const textInputs = getCachedTextInputs(
        processor as object,
        procTokenizer,
        `${encoded.kind}:${isLighton4b ? 'fixed' : language}:${encoded.numImageTokens}`,
        () => expandImagePlaceholderTokens(encoded.kind, rawPrompt, encoded.numImageTokens),
      );
      inputs = {
        ...textInputs,
        pixel_values: new Tensor('float32', encoded.pixelValues, encoded.pixelDims),
        image_grid_thw: new Tensor('int64', encoded.imageGridThw, encoded.imageGridThwDims),
      };
    } else if (encoded.kind === 'lfm') {
      const processor = entry.processor;
      if (!processor) throw new Error('Processor del modello non disponibile.');
      const rawPrompt = getCachedRawPrompt(
        processor as object,
        `lfm:${language}`,
        () =>
          processor.apply_chat_template(
            [
              {
                role: 'user',
                content: [
                  { type: 'image' },
                  {
                    type: 'text',
                    text: getLfmPrompt(language),
                  },
                ],
              },
            ],
            {
              tokenize: false as const,
              add_generation_prompt: true as const,
            },
          ),
        'Impossibile costruire il prompt del modello.',
      );
      const procTokenizer = (
        processor as {
          tokenizer?: (text: string[]) => Record<string, unknown>;
        }
      ).tokenizer;
      if (typeof procTokenizer !== 'function') {
        throw new Error('Tokenizer del modello non disponibile.');
      }
      const textInputs = getCachedTextInputs(
        processor as object,
        procTokenizer,
        `lfm:${language}:${encoded.numImageTokens}`,
        () => expandImagePlaceholderTokens('lfm', rawPrompt, encoded.numImageTokens),
      );
      inputs = {
        ...textInputs,
        pixel_values: new Tensor('float32', encoded.pixelValues, encoded.pixelDims),
        pixel_attention_mask: new Tensor(
          'int64',
          encoded.pixelAttentionMask,
          encoded.pixelAttentionMaskDims,
        ),
        spatial_shapes: new Tensor('int64', encoded.spatialShapes, encoded.spatialShapesDims),
      };
    }
    console.info(
      `[localOcr worker] ${engineId} vision encoded ${encoded.width}x${encoded.height} in ${encMs}ms (ink ${(encoded.inkRatio * 100).toFixed(1)}%)`,
    );

    if (cancelledIds.delete(requestId)) {
      post({ type: 'recognized', requestId, engineId, text: '', elapsedMs: Date.now() - t0, cancelled: true }, sessionId);
      return;
    }

    // 3. Run greedy decoding with NaN + repetition guards
    emitPhase('generate', 0);
    const stoppingCriteria = new InterruptableStoppingCriteria();
    activeRecognizeRequestId = requestId;
    activeStoppingCriteria = stoppingCriteria;

    const promptLength = isEncDec
      ? 0
      : ((inputs as { input_ids?: { dims?: number[] } }).input_ids?.dims?.[1] ?? 0);
    const model = entry.model;
    if (!model) {
      throw new Error(`${RECOGNITION_ENGINE_MAP[engineId].label} non è ancora pronto.`);
    }
    const eosIds = mergeEosTokenIds(
      engineId,
      model.generation_config?.eos_token_id,
      model.config?.eos_token_id,
      model.config?.text_config?.eos_token_id,
      entry.tokenizer?.eos_token_id,
      (entry.processor as { tokenizer?: { eos_token_id?: unknown } })?.tokenizer?.eos_token_id,
    );

    const loopGuard = new GeneratedOnlyLoopGuardProcessor(
      {
        promptLength,
        eosTokenIds: new Set(eosIds),
        repeatPenalty: isMathOnly ? 1.02 : 1.05,
        minCountForPenalty: isMathOnly ? 5 : 3,
        noRepeatNgramSize: isMathOnly ? 10 : 5,
        windowSize: isMathOnly ? 96 : 64,
      },
      () => {
        nanDetected = true;
        stoppingCriteria.interrupt();
      },
    );

    let lastTokenEmit = 0;
    let firstTokenMs: number | null = null;
    const tGen0 = Date.now();
    const streamer = createTokenStreamCounter(
      (tokenCount) => {
        if (firstTokenMs === null && tokenCount >= 1) {
          firstTokenMs = Date.now() - tGen0;
        }
        tokens = tokenCount;
        const now = Date.now();
        if (tokenCount === 1 || now - lastTokenEmit >= 450) {
          lastTokenEmit = now;
          emitPhase('generate', tokenCount);
        }
      },
      (detected) => {
        loopInfo = detected;
        stoppingCriteria.interrupt();
      },
    );

    console.info(`[localOcr worker] ${engineId} generate start (${entry.device}, max=${maxNewTokens})`);
    generated = await model.generate({
      ...inputs,
      max_new_tokens: maxNewTokens,
      do_sample: false,
      logits_processor: [loopGuard],
      stopping_criteria: [stoppingCriteria],
      streamer,
      eos_token_id: eosIds,
    });
    console.info(
      `[localOcr worker] ${engineId} generate done in ${Date.now() - tGen0}ms (firstTok=${firstTokenMs ?? -1}ms, ${tokens} tok)`,
    );

    if (cancelledIds.delete(requestId)) {
      post({ type: 'recognized', requestId, engineId, text: '', elapsedMs: Date.now() - t0, cancelled: true }, sessionId);
      return;
    }

    if (nanDetected) {
      if (entry.device === 'webgpu') {
        await disposeLoadedModel();
        post({ type: 'fallback_cpu', requestId, engineId, reason: 'gpu_nan' }, sessionId);
        return;
      }
      throw new Error('Valori numerici non validi (NaN) su CPU: riprova o cambia modello.');
    }

    // 4. Decode generated tokens only
    emitPhase('decode', tokens);
    const genLen = (generated as { dims?: number[] } | null)?.dims?.[1];
    if (typeof genLen === 'number' && promptLength > 0 && genLen <= promptLength) {
      post({ type: 'recognized', requestId, engineId, text: '', elapsedMs: Date.now() - t0 }, sessionId);
      return;
    }
    const sliceable = generated as { slice?: (a: null, b: [number, null]) => unknown };
    trimmed =
      !isEncDec && typeof sliceable?.slice === 'function' && promptLength > 0
        ? sliceable.slice(null, [promptLength, null])
        : generated;
    const decoder = isEncDec && entry.tokenizer ? entry.tokenizer : entry.processor;
    if (!decoder) {
      throw new Error('Decoder del modello non disponibile.');
    }
    const decoded = decoder.batch_decode(trimmed as never, { skip_special_tokens: true });
    const text = Array.isArray(decoded) ? String(decoded[0] ?? '') : '';

    if (loopInfo) {
      const compact = text.replace(/\s+/g, ' ').trim();
      const tail = compact.slice(-64);
      // Detect an actual periodic repetition in the tail rather than rejecting any non-whitespace ending
      const hasTrailingLoop =
        /(.{1,24})\1{3,}$/.test(tail) ||
        /\b(\S{1,16})(?:\s+\1){3,}$/i.test(tail);
      if (
        entry.device === 'webgpu' &&
        (loopInfo.patternLength === 1 || isNaNLogitCorruption(text))
      ) {
        await disposeLoadedModel();
        post({ type: 'fallback_cpu', requestId, engineId, reason: 'gpu_nan' }, sessionId);
        return;
      }
      if (!hasTrailingLoop && compact.length > 0 && !isNaNLogitCorruption(compact)) {
        post({ type: 'recognized', requestId, engineId, text: text.trim(), elapsedMs: Date.now() - t0 }, sessionId);
        return;
      }
      const preview = compact.length > 48 ? `${compact.slice(0, 47)}…` : compact;
      throw new Error(
        preview
          ? `Loop di generazione interrotto dopo ${loopInfo.tokenCount} token ("${preview}").`
          : `Loop di generazione interrotto dopo ${loopInfo.tokenCount} token.`,
      );
    }

    if (entry.device === 'webgpu' && isNaNLogitCorruption(text)) {
      await disposeLoadedModel();
      post({ type: 'fallback_cpu', requestId, engineId, reason: 'gpu_nan' }, sessionId);
      return;
    }

    post({ type: 'recognized', requestId, engineId, text, elapsedMs: Date.now() - t0 }, sessionId);
  } catch (err) {
    const phaseLabel =
      phase === 'image'
        ? 'fase immagine'
        : phase === 'processor'
          ? 'fase input'
          : phase === 'decode'
            ? 'fase decodifica'
            : `generazione token ${tokens}`;
    if (entry.device === 'webgpu' && (isWebGpuDeviceLostError(err) || isWebGpuRuntimeError(err))) {
      await disposeLoadedModel();
      post(
        {
          type: 'fallback_cpu',
          requestId,
          engineId,
          reason: isWebGpuDeviceLostError(err) ? 'device_lost' : 'load_failed',
        },
        sessionId,
      );
      return;
    }
    console.warn('[localOcr worker] recognize error:', err);
    post(
      {
        type: 'error',
        requestId,
        engineId,
        error: formatFriendlyError(err, engineId, entry.device, phaseLabel),
      },
      sessionId,
    );
  } finally {
    if (trimmed && trimmed !== generated) disposeTensorSafe(trimmed);
    disposeTensorSafe(generated);
    if (inputs) {
      for (const val of Object.values(inputs)) disposeTensorSafe(val);
    }
    if (activeRecognizeRequestId === requestId) {
      activeRecognizeRequestId = null;
      activeStoppingCriteria = null;
    }
    cancelledIds.delete(requestId);
  }
}

self.addEventListener('message', (event: MessageEvent<WorkerInbound>) => {
  const msg = event.data;
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'ping') {
    post({ type: 'pong', pingId: msg.pingId }, msg.sessionId);
    return;
  }

  if (msg.type === 'cancel') {
    if (cancelledIds.size >= 200) {
      const oldest = cancelledIds.values().next().value;
      if (oldest !== undefined) cancelledIds.delete(oldest);
    }
    cancelledIds.add(msg.requestId);
    if (activeRecognizeRequestId === msg.requestId && activeStoppingCriteria) {
      activeStoppingCriteria.interrupt();
    }
    return;
  }

  if (typeof msg.sessionId === 'number' && msg.sessionId >= activeSessionId) {
    activeSessionId = msg.sessionId;
  }

  if (!isValidLocalEngineId(msg.engineId)) {
    if ('requestId' in msg && typeof msg.requestId === 'number') {
      post(
        {
          type: 'error',
          requestId: msg.requestId,
          engineId: msg.engineId,
          error: 'Motore di riconoscimento non valido.',
        },
        msg.sessionId,
      );
    }
    return;
  }

  if (msg.type === 'unload') {
    if (activeStoppingCriteria && loadedModel?.engineId === msg.engineId) {
      activeStoppingCriteria.interrupt();
    }
    enqueue(async () => {
      const prevDtype = loadedModel?.engineId === msg.engineId ? loadedModel.dtype : undefined;
      if (loadedModel?.engineId === msg.engineId) {
        await disposeLoadedModel();
      }
      const clearCache = msg.clearCache !== false;
      const modelId = RECOGNITION_ENGINE_MAP[msg.engineId].modelId;
      if (clearCache && modelId) {
        await clearModelCache(modelId);
      }
      const isCached = clearCache ? false : await isModelCached(msg.engineId, prevDtype);
      post(
        {
          type: 'unloaded',
          requestId: msg.requestId,
          engineId: msg.engineId,
          clearedCache: clearCache,
          isCached,
        },
        msg.sessionId,
      );
    });
    return;
  }

  if (msg.type === 'load') {
    enqueue(async () => {
      try {
        await handleLoad(msg);
      } catch (err) {
        const raw = err instanceof Error ? err.message : '';
        if (raw === 'FALLBACK_CPU' || (!msg.preferCpu && msg.workerMode === 'webgpu' && isWebGpuRuntimeError(err))) {
          await disposeLoadedModel();
          post(
            {
              type: 'fallback_cpu',
              requestId: msg.requestId,
              engineId: msg.engineId,
              reason: 'load_failed',
            },
            msg.sessionId,
          );
          return;
        }
        console.warn('[localOcr worker] load error:', err);
        post(
          {
            type: 'error',
            requestId: msg.requestId,
            engineId: msg.engineId,
            error: formatFriendlyError(err, msg.engineId, msg.workerMode),
          },
          msg.sessionId,
        );
      }
    });
    return;
  }

  if (msg.type === 'recognize') {
    enqueue(async () => {
      try {
        await handleRecognize(msg);
      } catch (err) {
        console.warn('[localOcr worker] recognize setup error:', err);
        post(
          {
            type: 'error',
            requestId: msg.requestId,
            engineId: msg.engineId,
            error: formatFriendlyError(err, msg.engineId, loadedModel?.device),
          },
          msg.sessionId,
        );
      }
    });
  }
});
