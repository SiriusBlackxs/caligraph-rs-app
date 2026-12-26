/// <reference lib="webworker" />
import {
  AutoProcessor,
  GlmOcrForConditionalGeneration,
  LightOnOcrForConditionalGeneration,
  Qwen3_5ForConditionalGeneration,
  RawImage,
  env,
} from '@huggingface/transformers';
import {
  LOCAL_ENGINE_IDS,
  RECOGNITION_ENGINE_MAP,
  getEngineDtype,
  getQwenPrompt,
  type LocalEngineId,
} from './recognitionEngines';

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

interface LoadMessage {
  type: 'load';
  requestId: number;
  engineId: LocalEngineId;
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

type WorkerInbound = LoadMessage | RecognizeMessage | UnloadMessage | CancelMessage;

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
  device: 'webgpu';
  processor: Awaited<ReturnType<typeof AutoProcessor.from_pretrained>>;
  model: {
    generate: (args: Record<string, unknown>) => Promise<unknown>;
    dispose?: () => Promise<unknown>;
  };
}

// Always load remote ONNX weights from Hugging Face Hub
env.allowLocalModels = false;
// Avoid SharedArrayBuffer threading errors and nested worker proxy hangs inside iframes
if (env.backends?.onnx?.wasm) {
  env.backends.onnx.wasm.proxy = false;
  const canThread = typeof self !== 'undefined' && Boolean(self.crossOriginIsolated);
  if (!canThread) {
    env.backends.onnx.wasm.numThreads = 1;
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

async function applyCachePolicyForEngine(engineId: LocalEngineId) {
  if (!cacheSupported) {
    env.useBrowserCache = false;
    return;
  }
  const requiredBytesByEngine: Readonly<Record<LocalEngineId, number>> = {
    lighton: 900_000_000,
    glm: 2_500_000_000,
    qwen: 3_500_000_000,
  };
  const requiredBytes = requiredBytesByEngine[engineId];
  try {
    const est = await self.navigator.storage?.estimate?.();
    if (est && typeof est.quota === 'number' && typeof est.usage === 'number') {
      const free = est.quota - est.usage;
      // Skip writing huge ONNX files to Cache API when free quota is below needed size
      env.useBrowserCache = free > requiredBytes;
      return;
    }
  } catch {
    // Fall back to default cache attempt
  }
  env.useBrowserCache = true;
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

function formatFriendlyError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const lower = raw.toLowerCase();
  if (lower.includes('shader-f16') || lower.includes('f16')) {
    return 'Questa GPU non supporta shader-f16 (richiesto da GLM-OCR). Usa LightOn 3 o Qwen3.5 4B.';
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
  return raw || 'Errore durante il caricamento del modello locale.';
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

async function ensureLoaded(engineId: LocalEngineId, requestId: number): Promise<LoadedVlmEntry> {
  const existing = loadedModels.get(engineId);
  if (existing) return existing;

  // Keep only one heavy VLM resident in VRAM/RAM at a time
  for (const [otherId, otherEntry] of loadedModels.entries()) {
    if (otherId === engineId) continue;
    try {
      if (typeof otherEntry.model.dispose === 'function') {
        await otherEntry.model.dispose();
      }
    } catch {
      // Non-fatal disposal error
    }
    loadedModels.delete(otherId);
    post({
      type: 'unloaded',
      requestId: -1,
      engineId: otherId,
      clearedCache: false,
    });
  }

  await configureEnvironment();
  await applyCachePolicyForEngine(engineId);

  const meta = RECOGNITION_ENGINE_MAP[engineId];
  const modelId = meta.modelId;
  if (!modelId) {
    throw new Error(`Modello non configurato per ${meta.label}.`);
  }

  const gpu = await detectWebGpuInWorker();
  if (!gpu.available) {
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
  const tracker = makeProgressAggregator(engineId, requestId, meta.expectedWeightFiles ?? 6);

  const runWithStallGuard = async <T>(work: Promise<T>): Promise<T> => {
    let rejectStall: ((err: Error) => void) | null = null;
    const stallPromise = new Promise<never>((_, reject) => {
      rejectStall = reject;
    });
    tracker.onInitStall(() => {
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
    const loaderOpts = {
      device: 'webgpu' as const,
      dtype,
      progress_callback: tracker.callback as never,
    };
    const model =
      engineId === 'qwen'
        ? await Qwen3_5ForConditionalGeneration.from_pretrained(modelId, loaderOpts)
        : engineId === 'lighton'
          ? await LightOnOcrForConditionalGeneration.from_pretrained(modelId, loaderOpts)
          : await GlmOcrForConditionalGeneration.from_pretrained(modelId, loaderOpts);
    return {
      processor,
      model: model as unknown as LoadedVlmEntry['model'],
    };
  })();

  const { processor, model } = await runWithStallGuard(loadVlm);
  const entry: LoadedVlmEntry = {
    engineId,
    modelId,
    device: 'webgpu',
    processor,
    model,
  };
  loadedModels.set(engineId, entry);
  return entry;
}

const cancelledRequestIds = new Set<number>();
let taskQueue: Promise<void> = Promise.resolve();

function enqueueTask(work: () => Promise<void>) {
  taskQueue = taskQueue.then(work, work);
}

self.addEventListener('message', (event: MessageEvent<WorkerInbound>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'cancel') {
    if (typeof msg.requestId === 'number') {
      if (cancelledRequestIds.size >= 200) {
        const oldest = cancelledRequestIds.values().next().value;
        if (oldest !== undefined) cancelledRequestIds.delete(oldest);
      }
      cancelledRequestIds.add(msg.requestId);
    }
    return;
  }

  if (!isValidLocalEngineId(msg.engineId)) return;

  if (msg.type === 'unload') {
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
      post({
        type: 'unloaded',
        requestId: msg.requestId,
        engineId: msg.engineId,
        clearedCache: shouldClearCache,
      });
    });
    return;
  }

  if (msg.type === 'load') {
    enqueueTask(async () => {
      try {
        const entry = await ensureLoaded(msg.engineId, msg.requestId);
        post({
          type: 'loaded',
          requestId: msg.requestId,
          engineId: msg.engineId,
          device: entry.device,
        });
      } catch (err) {
        post({
          type: 'error',
          requestId: msg.requestId,
          engineId: msg.engineId,
          error: formatFriendlyError(err),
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
      try {
        const t0 = Date.now();
        const entry = loadedModels.get(msg.engineId);
        if (!entry) {
          throw new Error(`${RECOGNITION_ENGINE_MAP[msg.engineId].label} non è ancora pronto.`);
        }
        const maxNewTokens = RECOGNITION_ENGINE_MAP[msg.engineId].maxNewTokens ?? 128;
        const image = await RawImage.fromURL(msg.imageDataUrl);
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
        const inputs =
          entry.engineId === 'lighton'
            ? await entry.processor(image, prompt)
            : await entry.processor(prompt, image);
        const generated = await entry.model.generate({
          ...inputs,
          max_new_tokens: maxNewTokens,
          do_sample: false,
        });
        if (cancelledRequestIds.delete(msg.requestId)) {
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
        const inputLen = (inputs as { input_ids?: { dims?: number[] } }).input_ids?.dims?.[1] ?? 0;
        const sliceable = generated as { slice?: (a: null, b: [number, null]) => unknown };
        const trimmed =
          typeof sliceable?.slice === 'function' && inputLen > 0
            ? sliceable.slice(null, [inputLen, null])
            : generated;
        const decoded = entry.processor.batch_decode(trimmed as never, {
          skip_special_tokens: true,
        });
        const text = Array.isArray(decoded) ? String(decoded[0] ?? '') : '';

        post({
          type: 'recognized',
          requestId: msg.requestId,
          engineId: msg.engineId,
          text,
          elapsedMs: Date.now() - t0,
        });
      } catch (err) {
        post({
          type: 'error',
          requestId: msg.requestId,
          engineId: msg.engineId,
          error: formatFriendlyError(err),
        });
      } finally {
        cancelledRequestIds.delete(msg.requestId);
      }
    });
  }
});
