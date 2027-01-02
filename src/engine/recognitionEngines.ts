export type RecognitionEngineId = 'auto' | 'ppocr' | 'lfm' | 'qwen35' | 'lighton4b' | 'texteller';
export type LocalEngineId = Exclude<RecognitionEngineId, 'auto'>;

export const LOCAL_ENGINE_IDS = [
  'ppocr',
  'lfm',
  'qwen35',
  'lighton4b',
  'texteller',
] as const satisfies readonly LocalEngineId[];

export type LocalEngineStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'running'
  | 'cached'
  | 'error'
  | 'unsupported';

export interface RecognitionEngineMeta {
  id: RecognitionEngineId;
  label: string;
  meta: string;
  description: string;
  caveat?: string;
  isLocal: boolean;
  requiresWebGpu?: boolean;
  modelId?: string;
  sizeLabel?: string;
  isMathOnly?: boolean;
  maxNewTokens?: number;
  expectedWeightFiles?: number;
  recognizeTimeoutMs?: number;
}

export interface LocalEngineState {
  status: LocalEngineStatus;
  progress: number;
  statusText: string;
  device?: 'webgpu' | 'wasm';
  isCached?: boolean;
  warning?: string;
  error?: string;
}

export const RECOGNITION_ENGINE_STORAGE_KEY = 'caligraph.recognitionEngine.v1';
export const LIGHTON_PREFER_CPU_STORAGE_KEY = 'caligraph.lightonPreferCpu.v1';
export const LIGHTON_MANUAL_CPU_STORAGE_KEY = 'caligraph.lightonForceCpuManual.v1';
export const ENGINE_PREFER_CPU_STORAGE_PREFIX = 'caligraph.forceCpuManual.v2.';

export const PPOCR_LATIN_FILES = {
  modelUrl: 'https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/latin/rec.onnx',
  dictUrl: 'https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/latin/dict.txt',
  expectedBytes: 7_862_832,
  inputName: 'x',
  outputName: 'fetch_name_0',
} as const;

export const RECOGNITION_ENGINES: readonly RecognitionEngineMeta[] = [
  {
    id: 'auto',
    label: 'Browser',
    meta: 'Immediato · Locale',
    description: 'Nessuna API esterna e nessuna quota. Usa il riconoscimento nativo del browser quando disponibile; per italiano e formule scarica un modello qui sotto.',
    isLocal: true,
  },
  {
    id: 'ppocr',
    label: 'PP-OCRv5',
    meta: '~7,5 MB · Ultra-rapido IT',
    description: 'PP-OCRv5 Latin mobile (CRNN/CTC ONNX): 40× più leggero dei VLM, singola passata (~50–100 ms su CPU) con supporto nativo agli accenti italiani.',
    caveat: 'Eccellente su stampatello e scrittura pulita/lineare. Per corsivo difficile o formule LaTeX usa LFM2.5-VL, Qwen3.5-2B o TexTeller 3.',
    isLocal: true,
    requiresWebGpu: false,
    modelId: 'monkt/paddleocr-onnx',
    sizeLabel: '~7,5 MB',
    maxNewTokens: 0,
    expectedWeightFiles: 1,
    recognizeTimeoutMs: 15_000,
  },
  {
    id: 'lfm',
    label: 'LFM2.5-VL',
    meta: '~301 MB · IT + Mate',
    description: 'Liquid AI LFM2.5-VL 450M ufficiale ONNX: leggero, veloce e verificato su italiano con accenti, inglese e formule.',
    caveat: 'Su Linux parte in CPU stabile (con opzione "Prova GPU"); altrove usa WebGPU (Q4F16) con fallback automatico a CPU (Q4).',
    isLocal: true,
    requiresWebGpu: false,
    modelId: 'onnx-community/LFM2.5-VL-450M-ONNX',
    sizeLabel: '~301 MB',
    maxNewTokens: 96,
    expectedWeightFiles: 6,
  },
  {
    id: 'qwen35',
    label: 'Qwen3.5-2B',
    meta: '~1,51 GB · Qualità IT',
    description: 'Qwen3.5-2B multimodale (ONNX ufficiale): forte comprensione contestuale su corsivo italiano, accenti e formule sotto i 2 GB.',
    caveat: 'Circa 1,51 GB su WebGPU (Q4F16) o ~1,67 GB su CPU (Q4). Richiede ~3–4 GB di RAM libera.',
    isLocal: true,
    requiresWebGpu: false,
    modelId: 'onnx-community/Qwen3.5-2B-ONNX',
    sizeLabel: '~1,51 GB',
    maxNewTokens: 96,
    expectedWeightFiles: 6,
    recognizeTimeoutMs: 90_000,
  },
  {
    id: 'lighton4b',
    label: 'LightOnOCR-3 4B',
    meta: '~3,17 GB · Max qualità',
    description: 'LightOnOCR-3 4B (architettura Qwen3.5, Apache 2.0): massima precisione locale su corsivo, lingue europee e formule LaTeX.',
    caveat: 'Solo quantizzazione Q4 in 7 file (~3,17 GB). Consigliato su PC con WebGPU e 12–16 GB di RAM libera.',
    isLocal: true,
    requiresWebGpu: false,
    modelId: 'tpendragon/LightOnOCR-3-4B-ONNX',
    sizeLabel: '~3,17 GB',
    maxNewTokens: 96,
    expectedWeightFiles: 7,
    recognizeTimeoutMs: 120_000,
  },
  {
    id: 'texteller',
    label: 'TexTeller 3',
    meta: '~193 MB · LaTeX',
    description: 'TexTeller 3 ONNX dedicato alle formule: riconosce frazioni, potenze, radici e simboli LaTeX in pochi secondi.',
    caveat: 'Leggerissimo (modalità formule). Funziona sia su WebGPU (Q4F16) che su CPU (Q4) e converte il LaTeX in simboli leggibili.',
    isLocal: true,
    requiresWebGpu: false,
    modelId: 'onnx-community/TexTeller3-ONNX',
    sizeLabel: '~193 MB',
    isMathOnly: true,
    maxNewTokens: 128,
    expectedWeightFiles: 2,
  },
] as const;

export const RECOGNITION_ENGINE_MAP: Readonly<Record<RecognitionEngineId, RecognitionEngineMeta>> = {
  auto: RECOGNITION_ENGINES[0],
  ppocr: RECOGNITION_ENGINES[1],
  lfm: RECOGNITION_ENGINES[2],
  qwen35: RECOGNITION_ENGINES[3],
  lighton4b: RECOGNITION_ENGINES[4],
  texteller: RECOGNITION_ENGINES[5],
};

export const VALID_RECOGNITION_ENGINE_IDS = new Set<RecognitionEngineId>([
  'auto',
  'ppocr',
  'lfm',
  'qwen35',
  'lighton4b',
  'texteller',
]);

export function parseRecognitionEngineId(raw: unknown): RecognitionEngineId {
  if (typeof raw !== 'string') return 'auto';
  if (VALID_RECOGNITION_ENGINE_IDS.has(raw as RecognitionEngineId)) {
    return raw as RecognitionEngineId;
  }
  // Migrate removed legacy/older engine IDs to current replacements
  if (raw === 'qwen') return 'lfm';
  if (raw === 'lfm3') return 'qwen35';
  if (raw === 'lighton' || raw === 'lighton3' || raw === 'trocr') return 'lighton4b';
  if (raw === 'glm') return 'texteller';
  return 'auto';
}

const LOCAL_ENGINE_ID_SET = new Set<string>(LOCAL_ENGINE_IDS);

export function isValidLocalEngineId(val: unknown): val is LocalEngineId {
  return typeof val === 'string' && LOCAL_ENGINE_ID_SET.has(val);
}

export function isLocalRecognitionEngine(id: RecognitionEngineId): boolean {
  return RECOGNITION_ENGINE_MAP[id].isLocal;
}

export type RecognitionTriggerMode = 'auto' | 'long_pause' | 'manual';

export const RECOGNITION_TRIGGER_STORAGE_KEY = 'caligraph.recognitionTriggerMode.v1';

export function parseRecognitionTriggerMode(raw: unknown): RecognitionTriggerMode {
  if (raw === 'long_pause' || raw === 'manual' || raw === 'auto') {
    return raw;
  }
  return 'auto';
}

export function isHeavyRecognitionEngine(id: RecognitionEngineId): boolean {
  return id === 'qwen35' || id === 'lighton4b';
}

export function resolveEffectiveSettleDelayMs(
  baseDelayMs: number,
  triggerMode: RecognitionTriggerMode,
  engineId: RecognitionEngineId,
): number {
  const safeBase = Number.isFinite(baseDelayMs) ? Math.max(500, baseDelayMs) : 1000;
  if (triggerMode === 'long_pause') {
    return Math.max(safeBase, isHeavyRecognitionEngine(engineId) ? 2600 : 2000);
  }
  return safeBase;
}

const VLM_ONNX_COMPONENTS = [
  'vision_encoder',
  'embed_tokens',
  'decoder_model_merged',
] as const;

const ENCODER_DECODER_ONNX_COMPONENTS = [
  'encoder_model',
  'decoder_model_merged',
] as const;

export function urlMatchesModelId(url: string, modelId: string): boolean {
  if (!modelId) return false;
  try {
    const rawPathname = new URL(url).pathname;
    let decoded = rawPathname;
    try {
      decoded = decodeURIComponent(rawPathname);
    } catch {
      decoded = rawPathname;
    }
    return decoded.includes(`/${modelId}/`) || decoded.endsWith(`/${modelId}`);
  } catch {
    return false;
  }
}

export function isPpOcrEngine(engineId: LocalEngineId): boolean {
  return engineId === 'ppocr';
}

export function getAllowedEngineDtypes(
  engineId: LocalEngineId,
): readonly ('fp16' | 'q4' | 'q4f16')[] {
  if (engineId === 'lighton4b' || engineId === 'ppocr') return ['q4'];
  return ['q4f16', 'q4'];
}

function isWeightUrlForDtype(
  pathname: string,
  component: string,
  dtype: 'fp16' | 'q4' | 'q4f16',
): boolean {
  const lower = pathname.toLowerCase();
  const base = `${component}_${dtype}.onnx`;
  return lower.endsWith(`/${base}`) || lower.includes(`/${base}_data`);
}

function isEncoderDecoderEngine(engineId: LocalEngineId): boolean {
  return engineId === 'texteller';
}

function matchesPpOcrCacheUrls(urls: readonly string[], modelId: string): boolean {
  let hasModel = false;
  let hasDict = false;
  for (const url of urls) {
    if (!urlMatchesModelId(url, modelId)) continue;
    let decodedPath: string;
    try {
      const raw = new URL(url).pathname;
      try {
        decodedPath = decodeURIComponent(raw);
      } catch {
        decodedPath = raw;
      }
    } catch {
      continue;
    }
    const lower = decodedPath.toLowerCase();
    if (lower.endsWith('/languages/latin/rec.onnx') || lower.endsWith('/rec.onnx')) {
      hasModel = true;
    }
    if (lower.endsWith('/languages/latin/dict.txt') || lower.endsWith('/dict.txt')) {
      hasDict = true;
    }
  }
  return hasModel && hasDict;
}

/**
 * Checks whether all ONNX graph (+ external weight chunks when used) for a
 * specific dtype are present in Cache API URLs (rejects partial downloads and
 * mixed-dtype leftovers).
 */
export function isModelDtypeCachedComplete(
  urls: readonly string[],
  engineId: LocalEngineId,
  dtype: 'fp16' | 'q4' | 'q4f16',
): boolean {
  const meta = RECOGNITION_ENGINE_MAP[engineId];
  const modelId = meta.modelId;
  if (!modelId) return false;
  if (engineId === 'ppocr') {
    return dtype === 'q4' && matchesPpOcrCacheUrls(urls, modelId);
  }
  const isEncDec = isEncoderDecoderEngine(engineId);
  const components = isEncDec ? ENCODER_DECODER_ONNX_COMPONENTS : VLM_ONNX_COMPONENTS;
  const expectedFiles = meta.expectedWeightFiles ?? (isEncDec ? 2 : 6);
  const matched = new Set<string>();

  for (const url of urls) {
    if (!urlMatchesModelId(url, modelId)) continue;
    let decodedPath: string;
    try {
      const raw = new URL(url).pathname;
      try {
        decodedPath = decodeURIComponent(raw);
      } catch {
        decodedPath = raw;
      }
    } catch {
      continue;
    }
    const lower = decodedPath.toLowerCase();
    for (const component of components) {
      if (isWeightUrlForDtype(lower, component, dtype)) {
        matched.add(lower);
        break;
      }
    }
  }

  const minFiles = isEncDec ? components.length : expectedFiles;
  if (matched.size < minFiles) return false;
  for (const component of components) {
    const graphSuffix = `/${component}_${dtype}.onnx`;
    const dataToken = `/${component}_${dtype}.onnx_data`;
    let hasGraph = false;
    let hasData = false;
    for (const p of matched) {
      if (p.endsWith(graphSuffix)) hasGraph = true;
      if (p.includes(dataToken)) hasData = true;
    }
    if (!hasGraph || (!isEncDec && !hasData)) return false;
  }
  return true;
}

export function findCachedDtypeForEngine(
  urls: readonly string[],
  engineId: LocalEngineId,
  preferredDtype?: 'fp16' | 'q4' | 'q4f16',
): 'fp16' | 'q4' | 'q4f16' | null {
  const candidates = preferredDtype
    ? [preferredDtype]
    : getAllowedEngineDtypes(engineId);
  for (const dtype of candidates) {
    if (isModelDtypeCachedComplete(urls, engineId, dtype)) {
      return dtype;
    }
  }
  return null;
}

export function hasAnyCachedWeightForDtype(
  urls: readonly string[],
  engineId: LocalEngineId,
  dtype: 'fp16' | 'q4' | 'q4f16',
): boolean {
  const modelId = RECOGNITION_ENGINE_MAP[engineId].modelId;
  if (!modelId) return false;
  if (engineId === 'ppocr') {
    if (dtype !== 'q4') return false;
    return urls.some((u) => {
      if (!urlMatchesModelId(u, modelId)) return false;
      try {
        const lower = decodeURIComponent(new URL(u).pathname).toLowerCase();
        return lower.endsWith('/languages/latin/rec.onnx') || lower.endsWith('/rec.onnx');
      } catch {
        return false;
      }
    });
  }
  const components = isEncoderDecoderEngine(engineId)
    ? ENCODER_DECODER_ONNX_COMPONENTS
    : VLM_ONNX_COMPONENTS;
  for (const url of urls) {
    if (!urlMatchesModelId(url, modelId)) continue;
    let decodedPath: string;
    try {
      const raw = new URL(url).pathname;
      try {
        decodedPath = decodeURIComponent(raw);
      } catch {
        decodedPath = raw;
      }
    } catch {
      continue;
    }
    const lower = decodedPath.toLowerCase();
    for (const component of components) {
      if (isWeightUrlForDtype(lower, component, dtype)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Validates that a Cache API response for a model asset is not an HTTP error,
 * captive-portal/proxy HTML page, or truncated ONNX graph/weight shard.
 */
export function isCacheResponseLikelyValid(
  url: string,
  status: number,
  contentType: string | null,
  contentLengthHeader: string | null,
): boolean {
  if (status >= 400 || (status !== 0 && (status < 200 || status >= 300))) {
    return false;
  }
  const lowerUrl = url.toLowerCase();
  const isOnnxData = lowerUrl.includes('.onnx_data');
  const isOnnxGraph = lowerUrl.endsWith('.onnx') || lowerUrl.includes('.onnx?');
  const isWeight = isOnnxData || isOnnxGraph;

  const ct = (contentType ?? '').toLowerCase().trim();
  if (isWeight && ct.startsWith('text/html')) {
    return false;
  }

  if (contentLengthHeader !== null && contentLengthHeader.trim() !== '') {
    const parsedLen = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(parsedLen) && parsedLen >= 0) {
      if (isOnnxData && parsedLen < 1024) return false;
      if (isOnnxGraph && parsedLen < 128) return false;
      if (parsedLen === 0) return false;
    }
  }

  return true;
}

/**
 * Scans Transformers.js Cache API buckets, validating every matching entry
 * (status, MIME type, Content-Length header) and optionally purging clearly
 * corrupted/truncated weight responses so re-downloads succeed cleanly.
 */
export async function collectValidCachedModelUrls(
  modelIdFilter?: string,
  purgeCorrupt = true,
): Promise<string[]> {
  if (typeof caches === 'undefined') return [];
  const validUrls: string[] = [];
  const keys = await caches.keys();
  for (const key of keys) {
    if (!key.includes('transformers')) continue;
    const cache = await caches.open(key);
    const reqs = await cache.keys();
    for (const req of reqs) {
      if (modelIdFilter && !urlMatchesModelId(req.url, modelIdFilter)) continue;
      let res: Response | undefined;
      try {
        res = await cache.match(req);
      } catch {
        continue;
      }
      if (!res) continue;
      const valid = isCacheResponseLikelyValid(
        req.url,
        res.status,
        res.headers?.get?.('content-type') ?? null,
        res.headers?.get?.('content-length') ?? null,
      );
      if (valid) {
        validUrls.push(req.url);
      } else if (purgeCorrupt) {
        try {
          await cache.delete(req);
        } catch {
          // Best-effort cleanup of corrupt cache entry
        }
      }
    }
  }
  return validUrls;
}

export function createInitialLocalEngineState(): LocalEngineState {
  return {
    status: 'idle',
    progress: 0,
    statusText: '',
  };
}

export function isWebGpuSupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  return 'gpu' in navigator && Boolean((navigator as Navigator & { gpu?: unknown }).gpu);
}

/**
 * Returns true on desktop Linux Chrome/Chromium where WebGPU is still marked
 * experimental and Dawn/Vulkan driver hangs can freeze the entire browser tab.
 * Mobile Android and ChromeOS are excluded.
 */
export function isExperimentalWebGpuPlatform(userAgent?: string, platform?: string): boolean {
  const ua = (
    userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  ).toLowerCase();
  const plat = (
    platform ??
    (typeof navigator !== 'undefined'
      ? ((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
          ?.platform ?? navigator.platform ?? '')
      : '')
  ).toLowerCase();
  if (!ua && !plat) return false;
  if (ua.includes('android') || ua.includes('cros') || plat.includes('android') || plat.includes('chrome os')) {
    return false;
  }
  return plat.includes('linux') || ua.includes('linux') || ua.includes('x11');
}

/**
 * Resolves whether a local engine should prefer stable CPU WASM execution:
 * - '1' in localStorage: user explicitly forced CPU
 * - '0' in localStorage: user explicitly opted into WebGPU ("Prova GPU")
 * - unset: uses live WebGPU probe result ('gpu' | 'cpu') when available;
 *   otherwise safely defaults to CPU on desktop Linux (experimental WebGPU).
 */
export function resolveDefaultPreferCpu(
  rawStoredValue: string | null | undefined,
  userAgent?: string,
  platform?: string,
  probeResult?: 'gpu' | 'cpu' | null,
): boolean {
  if (rawStoredValue === '1') return true;
  if (rawStoredValue === '0') return false;
  if (probeResult === 'gpu') return false;
  if (probeResult === 'cpu') return true;
  return isExperimentalWebGpuPlatform(userAgent, platform);
}

/**
 * Returns true when an explicit live WebGPU compute micro-probe should run
 * before picking the default backend (no explicit user override stored).
 */
export function shouldProbeWebGpuOnPlatform(
  rawStoredValue: string | null | undefined,
  userAgent?: string,
  platform?: string,
): boolean {
  if (rawStoredValue === '1' || rawStoredValue === '0') return false;
  return isExperimentalWebGpuPlatform(userAgent, platform);
}

export function getEngineDtype(
  engineId: LocalEngineId,
  hasWebGpu: boolean,
): 'fp16' | 'q4' | 'q4f16' {
  if (engineId === 'lighton4b' || engineId === 'ppocr') return 'q4';
  return hasWebGpu ? 'q4f16' : 'q4';
}

export function getEngineRecognizeTimeoutMs(engineId: LocalEngineId, defaultMs = 45_000): number {
  return RECOGNITION_ENGINE_MAP[engineId].recognizeTimeoutMs ?? defaultMs;
}

/**
 * Builds the exact CTC vocabulary table for PaddleOCR PP-OCRv5 Latin mobile:
 * index 0 is CTC blank, 1..N are non-empty dictionary lines, and N+1 is space (' ').
 */
export function buildPpOcrVocab(dictText: string): string[] {
  const lines = dictText
    .replace(/\r/g, '')
    .split('\n')
    .filter((line) => line.length > 0);
  return ['<blank>', ...lines, ' '];
}

export interface CtcDecodeResult {
  text: string;
  confidence: number;
}

/**
 * Pure greedy CTC decoder for PP-OCRv5 probability outputs ([1, seqLen, numClasses]).
 * Collapses consecutive duplicate classes and ignores CTC blank index 0.
 */
export function decodeCtcGreedy(
  probs: Float32Array,
  seqLen: number,
  numClasses: number,
  vocab: readonly string[],
): CtcDecodeResult {
  if (seqLen <= 0 || numClasses <= 0 || probs.length < seqLen * numClasses) {
    return { text: '', confidence: 0 };
  }
  let text = '';
  let prev = 0;
  let probSum = 0;
  let emitted = 0;
  for (let t = 0; t < seqLen; t++) {
    const base = t * numClasses;
    let bestIdx = 0;
    let bestProb = probs[base];
    for (let c = 1; c < numClasses; c++) {
      const p = probs[base + c];
      if (p > bestProb) {
        bestProb = p;
        bestIdx = c;
      }
    }
    if (bestIdx !== 0 && bestIdx !== prev) {
      const ch = vocab[bestIdx];
      if (ch !== undefined) {
        text += ch;
        if (Number.isFinite(bestProb)) {
          probSum += bestProb;
          emitted++;
        }
      }
    }
    prev = bestIdx;
  }
  const trimmed = text.trim();
  return {
    text: trimmed,
    confidence: emitted > 0 ? probSum / emitted : 0,
  };
}

export function getLfmPrompt(language: 'it' | 'en'): string {
  if (language === 'en') {
    return 'Transcribe only the exact text in this image. Output plain text only, with no explanations or quotes.';
  }
  return 'Trascrivi solo il testo presente in questa immagine. Rispondi solo con il testo nudo, senza spiegazioni né virgolette.';
}

/**
 * Returns the explicit EOS token IDs from each model's generation_config.json
 * so greedy decoding stops cleanly even if generation_config metadata is missing.
 */
export function getEngineEosTokenIds(engineId: LocalEngineId): readonly number[] {
  if (engineId === 'texteller') return [2];
  if (engineId === 'qwen35' || engineId === 'lighton4b') return [248046, 248044];
  return [7];
}

export interface ImageProcessorLike {
  do_normalize?: boolean | null;
  do_rescale?: boolean | null;
  do_convert_rgb?: boolean | null;
  resample?: number | null;
  image_mean?: number[] | number | null;
  image_std?: number[] | number | null;
  config?: {
    do_normalize?: boolean | null;
    do_rescale?: boolean | null;
    do_convert_rgb?: boolean | null;
    resample?: number | null;
  };
}

/**
 * Patches missing image_processor flags when a Hugging Face repo omits keys
 * from preprocessor_config.json that are implied by its normalization stats.
 */
export function normalizeImageProcessorConfig(
  imageProcessor: ImageProcessorLike | null | undefined,
  engineId: LocalEngineId,
): { patchedNormalize: boolean; patchedResample: boolean } {
  let patchedNormalize = false;
  const patchedResample = false;
  if (!imageProcessor || (typeof imageProcessor !== 'object' && typeof imageProcessor !== 'function')) {
    return { patchedNormalize, patchedResample };
  }

  const hasMeanAndStd = imageProcessor.image_mean != null && imageProcessor.image_std != null;
  if (imageProcessor.do_normalize == null && hasMeanAndStd) {
    imageProcessor.do_normalize = true;
    if (imageProcessor.config && typeof imageProcessor.config === 'object') {
      imageProcessor.config.do_normalize = true;
    }
    patchedNormalize = true;
  }

  if (imageProcessor.do_rescale == null) {
    imageProcessor.do_rescale = true;
    if (imageProcessor.config && typeof imageProcessor.config === 'object') {
      imageProcessor.config.do_rescale = true;
    }
  }

  const isSingleChannel =
    engineId === 'texteller' ||
    (Array.isArray(imageProcessor.image_mean) && imageProcessor.image_mean.length === 1);
  if (imageProcessor.do_convert_rgb == null && !isSingleChannel) {
    imageProcessor.do_convert_rgb = true;
    if (imageProcessor.config && typeof imageProcessor.config === 'object') {
      imageProcessor.config.do_convert_rgb = true;
    }
  }

  return { patchedNormalize, patchedResample };
}

function pushFiniteTokenIds(target: Set<number>, raw: unknown): void {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) {
    target.add(raw);
    return;
  }
  if (typeof raw === 'bigint' && raw >= 0n) {
    target.add(Number(raw));
    return;
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      pushFiniteTokenIds(target, item);
    }
  }
}

/**
 * Unions explicit per-model EOS token IDs with any EOS IDs exposed by the
 * loaded model's generation_config, config, or tokenizer so overriding
 * `eos_token_id` in generate() never drops a valid stop token.
 */
export function mergeEosTokenIds(
  engineId: LocalEngineId,
  ...extraSources: unknown[]
): number[] {
  const merged = new Set<number>(getEngineEosTokenIds(engineId));
  for (const src of extraSources) {
    pushFiniteTokenIds(merged, src);
  }
  return Array.from(merged);
}

export interface LoopGuardOptions {
  promptLength: number;
  eosTokenIds: ReadonlySet<number>;
  /**
   * Mild penalty applied only to *generated* non-EOS tokens that appear
   * repeatedly (never penalizes prompt tokens or EOS).
   */
  repeatPenalty?: number;
  /**
   * Window of most recent generated tokens inspected for repetition.
   */
  windowSize?: number;
  /**
   * Blocks exact repetition of an n-gram inside the *generated* output
   * (never bans EOS tokens). Set to 0 to disable.
   */
  noRepeatNgramSize?: number;
  /**
   * Minimum number of occurrences inside the generated window before applying
   * the repetition penalty (default 2: first repeat gets a nudge; double
   * letters / normal words remain natural).
   */
  minCountForPenalty?: number;
}

export interface LoopGuardResult {
  nanDetected: boolean;
}

/**
 * Applies repetition penalty and optional no-repeat n-gram blocking strictly
 * to *already generated* non-EOS tokens, and detects NaN logit corruption
 * before GreedySampler silently collapses to token 0 ("!").
 */
export function applyGeneratedOnlyLoopGuard(
  sequenceIds: ReadonlyArray<bigint | number>,
  logitsData: Float32Array,
  options: LoopGuardOptions,
): LoopGuardResult {
  const len = logitsData.length;
  if (len === 0) return { nanDetected: false };

  // In JS GreedySampler uses `arr[i] > max` starting at max = arr[0].
  // If arr[0] is NaN, every comparison is false and argmax silently locks onto token 0 ("!").
  if (Number.isNaN(logitsData[0])) {
    return { nanDetected: true };
  }
  let hasFinite = false;
  for (let i = 0; i < len; i++) {
    const v = logitsData[i];
    if (Number.isFinite(v)) {
      hasFinite = true;
      break;
    }
  }
  if (!hasFinite) {
    return { nanDetected: true };
  }

  const promptLen = Math.max(0, options.promptLength);
  if (sequenceIds.length <= promptLen) {
    return { nanDetected: false };
  }

  const windowSize = options.windowSize ?? 48;
  const start = Math.max(promptLen, sequenceIds.length - windowSize);
  const genLen = sequenceIds.length - start;
  const eos = options.eosTokenIds;
  const basePenalty = options.repeatPenalty ?? 1.05;
  const minCount = Math.max(1, options.minCountForPenalty ?? 3);
  const ngramSize = options.noRepeatNgramSize ?? 5;

  if (genLen < minCount && (ngramSize < 3 || genLen < ngramSize)) {
    return { nanDetected: false };
  }

  const generated = new Int32Array(genLen);
  for (let i = 0; i < genLen; i++) {
    const raw = sequenceIds[start + i];
    const num = typeof raw === 'bigint' ? Number(raw) : raw;
    generated[i] = Number.isInteger(num) ? num : -1;
  }

  if (basePenalty > 1.0 && genLen >= minCount) {
    const counts = new Map<number, number>();
    for (let i = 0; i < genLen; i++) {
      const tok = generated[i];
      if (tok < 0 || tok >= len || eos.has(tok)) continue;
      counts.set(tok, (counts.get(tok) ?? 0) + 1);
    }
    for (const [tok, count] of counts.entries()) {
      if (count < minCount) continue;
      const logit = logitsData[tok];
      if (!Number.isFinite(logit)) continue;
      // Progressive penalty: gentle on repeated digits/LaTeX tokens, stronger on runaway loops
      const effectivePenalty = Math.min(1.6, basePenalty + (count - minCount) * 0.05);
      logitsData[tok] = logit < 0 ? logit * effectivePenalty : logit / effectivePenalty;
    }
  }

  if (ngramSize >= 3 && genLen >= ngramSize) {
    const prefixLen = ngramSize - 1;
    const tailStart = genLen - prefixLen;
    // Search all earlier n-grams inside the generated window (excluding EOS targets)
    for (let i = 0; i <= genLen - ngramSize; i++) {
      let match = true;
      for (let j = 0; j < prefixLen; j++) {
        if (generated[i + j] !== generated[tailStart + j]) {
          match = false;
          break;
        }
      }
      if (!match) continue;
      const banned = generated[i + prefixLen];
      if (banned >= 0 && banned < len && !eos.has(banned)) {
        const cur = logitsData[banned];
        if (Number.isFinite(cur)) {
          // Finite soft ban avoids deadlocking legitimate repeated math/numeric patterns
          logitsData[banned] = cur < 0 ? cur * 2.5 - 4.0 : cur - 6.0;
        }
      }
    }
  }

  return { nanDetected: false };
}

/**
 * Builds version-stamped URLs for the local /ort/ binaries (or CDN fallback) so
 * upgrading onnxruntime-web never pairs a new .mjs loader with a stale cached .wasm.
 */
export function buildOrtWasmPaths(
  mode: 'webgpu' | 'wasm',
  ortVer: string,
  origin: string,
  useJspi = false,
): { mjs: string; wasm: string } {
  const safeOrigin = origin && origin !== 'null' ? origin.replace(/\/+$/, '') : '';
  const suffix = mode === 'wasm' ? '' : useJspi ? '.jspi' : '.asyncify';
  const versionTag = encodeURIComponent(ortVer);
  if (safeOrigin) {
    const prefix = `${safeOrigin}/ort/`;
    return {
      mjs: `${prefix}ort-wasm-simd-threaded${suffix}.mjs?v=${versionTag}`,
      wasm: `${prefix}ort-wasm-simd-threaded${suffix}.wasm?v=${versionTag}`,
    };
  }
  const cdnPrefix = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ortVer}/dist/`;
  return {
    mjs: `${cdnPrefix}ort-wasm-simd-threaded${suffix}.mjs`,
    wasm: `${cdnPrefix}ort-wasm-simd-threaded${suffix}.wasm`,
  };
}

/**
 * Extracts a concise, path-scrubbed diagnostic snippet from raw ONNX Runtime
 * errors so desktop users see the actual failing kernel/reason instead of a blind generic message.
 */
export function formatOrtDiagnosticSnippet(raw: string, maxLen = 140): string {
  const scrubbed = raw
    .replace(/\/mnt\/[^\s"')]+/g, '[ort]')
    .replace(/https?:\/\/[^\s"')]+/g, '[url]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!scrubbed) return '';
  return scrubbed.length > maxLen ? `${scrubbed.slice(0, maxLen - 1)}…` : scrubbed;
}

export function resolveFallbackNotice(
  selectedEngine: RecognitionEngineId,
  localState: LocalEngineState,
): string | null {
  if (selectedEngine === 'auto') return null;
  const meta = RECOGNITION_ENGINE_MAP[selectedEngine];
  if (localState.status === 'ready' || localState.status === 'running') return null;
  if (localState.status === 'loading') {
    return `${meta.label} in preparazione (${Math.round(localState.progress)}%)`;
  }
  if (localState.status === 'cached') {
    return `${meta.label} disattivato · uso Browser locale`;
  }
  return `${meta.label} non ancora scaricato · uso Browser locale`;
}

export type RecognizePhase = 'image' | 'processor' | 'generate' | 'decode';

export function formatRecognizePhaseLabel(
  phase: RecognizePhase,
  tokens = 0,
  isMathOnly = false,
): string {
  if (phase === 'image') return 'Elaborazione immagine…';
  if (phase === 'processor') return 'Preparazione input…';
  if (phase === 'decode') return 'Decodifica testo…';
  if (tokens > 0) {
    return isMathOnly ? `Formula… ${tokens} token` : `Generazione… ${tokens} token`;
  }
  return isMathOnly ? 'Codifica formula…' : 'Codifica visione…';
}

export function formatRecognizeStatusText(
  phase: RecognizePhase,
  tokens: number,
  elapsedSec: number,
  isMathOnly = false,
): string {
  const base = formatRecognizePhaseLabel(phase, tokens, isMathOnly);
  const safeSec = Math.max(0, Math.floor(elapsedSec));
  return safeSec >= 1 ? `${base} ${safeSec}s` : base;
}

export interface TokenLoopInfo {
  patternLength: number;
  tokenCount: number;
}

/**
 * Detects runaway autoregressive repetition directly from generated token IDs
 * so model.generate() can interrupt immediately instead of burning 40s to timeout.
 * Uses conservative thresholds so real numbers/words (e.g. "1000000", "....") pass untouched.
 */
export function detectDegenerateTokenLoop(
  tokenIds: readonly bigint[],
): TokenLoopInfo | null {
  const len = tokenIds.length;
  // 1) Identical single token repeated >= 12 times in a row (e.g. NaN argmax -> token 0, "!!!!!!!!!!!!")
  const singleThreshold = 12;
  if (len >= singleThreshold) {
    const last = tokenIds[len - 1];
    let same = true;
    for (let i = len - singleThreshold; i < len; i++) {
      if (tokenIds[i] !== last) {
        same = false;
        break;
      }
    }
    if (same) {
      return { patternLength: 1, tokenCount: len };
    }
  }
  // 2) Short cycle of 2..8 tokens repeated >= 4 consecutive times (e.g. "ciao ciao ciao ciao")
  const maxShortPeriod = Math.min(8, Math.floor(len / 4));
  for (let period = 2; period <= maxShortPeriod; period++) {
    const first = tokenIds[len - 1];
    let hasVariation = false;
    for (let i = 1; i < period; i++) {
      if (tokenIds[len - 1 - i] !== first) {
        hasVariation = true;
        break;
      }
    }
    if (!hasVariation) continue;
    const span = period * 4;
    let matches = true;
    for (let i = 0; i < span; i++) {
      if (tokenIds[len - 1 - i] !== tokenIds[len - 1 - (i % period)]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return { patternLength: period, tokenCount: len };
    }
  }
  // 3) Longer phrase / LaTeX cycle of 9..20 tokens repeated >= 3 consecutive times
  const maxLongPeriod = Math.min(20, Math.floor(len / 3));
  for (let period = 9; period <= maxLongPeriod; period++) {
    const first = tokenIds[len - 1];
    let hasVariation = false;
    for (let i = 1; i < period; i++) {
      if (tokenIds[len - 1 - i] !== first) {
        hasVariation = true;
        break;
      }
    }
    if (!hasVariation) continue;
    const span = period * 3;
    let matches = true;
    for (let i = 0; i < span; i++) {
      if (tokenIds[len - 1 - i] !== tokenIds[len - 1 - (i % period)]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return { patternLength: period, tokenCount: len };
    }
  }
  return null;
}

/**
 * Minimal duck-typed streamer adapter for Transformers.js model.generate({ streamer }).
 * Skips the initial prompt put(all_input_ids) call, counts generated tokens only,
 * and optionally reports degenerate token-ID repetition loops in real time.
 */
export function createTokenStreamCounter(
  onToken: (tokenCount: number) => void,
  onLoopDetected?: (info: TokenLoopInfo) => void,
): {
  put: (value: unknown) => void;
  end: () => void;
  getCount: () => number;
} {
  let seenPrompt = false;
  let count = 0;
  let loopReported = false;
  const recentTokens: bigint[] = [];
  const maxHistory = 96;
  return {
    put(value: unknown) {
      if (!seenPrompt) {
        seenPrompt = true;
        return;
      }
      const seq = Array.isArray(value) && Array.isArray(value[0]) ? value[0] : null;
      const stepCount = seq && seq.length > 0 ? seq.length : 1;
      count += stepCount;
      if (seq && onLoopDetected && !loopReported) {
        for (const rawId of seq) {
          if (typeof rawId === 'bigint') {
            recentTokens.push(rawId);
          } else if (typeof rawId === 'number' && Number.isFinite(rawId)) {
            recentTokens.push(BigInt(Math.trunc(rawId)));
          }
        }
        if (recentTokens.length > maxHistory) {
          recentTokens.splice(0, recentTokens.length - maxHistory);
        }
        const loop = detectDegenerateTokenLoop(recentTokens);
        if (loop) {
          loopReported = true;
          onLoopDetected({ patternLength: loop.patternLength, tokenCount: count });
        }
      }
      onToken(count);
    },
    end() {
      // No-op: final text is decoded once from generated token IDs
    },
    getCount() {
      return count;
    },
  };
}

export function shouldTerminateUnresponsiveWorker(
  pingAcked: boolean,
  hasPendingWaitersOnWorker: boolean,
): boolean {
  if (pingAcked) return false;
  // Terminate a worker that cannot answer a ping even after timeout, because its JS/WASM
  // event loop is wedged inside session.run() and will block every subsequent queued request.
  return !hasPendingWaitersOnWorker;
}

/**
 * Decodes a base64 image data URL directly into bytes so the OCR worker can build
 * a Blob via RawImage.fromBlob without going through fetch() / AssetLoadingContext.
 */
export function decodeBase64DataUrl(
  dataUrl: string,
): { mimeType: string; bytes: Uint8Array } | null {
  if (typeof dataUrl !== 'string') return null;
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  if (mimeType === 'image/svg+xml' || mimeType.includes('svg')) return null;
  const base64 = match[2].replace(/\s+/g, '');
  if (!base64 || typeof atob !== 'function') return null;
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return { mimeType, bytes };
  } catch {
    return null;
  }
}

/**
 * Guards internal eviction (`requestId < 0`) messages so a stale unload from an
 * old worker (e.g. during restart_for_cpu) never clobbers the engine's new slot.
 */
export function shouldApplyInternalUnload(
  currentWorkerMode: 'webgpu' | 'wasm' | undefined,
  messageWorkerMode: 'webgpu' | 'wasm',
): boolean {
  return currentWorkerMode === undefined || currentWorkerMode === messageWorkerMode;
}

/**
 * Detects worker errors indicating the model is no longer resident in memory,
 * so the client exits the stale `'ready'` state instead of looping forever.
 */
export function isEngineNotReadyError(errorMsg: string): boolean {
  return errorMsg.toLowerCase().includes('non è ancora pronto');
}

/**
 * Computes a safe ONNX Runtime Web WASM thread count.
 * Falls back to 1 when crossOriginIsolated (COOP/COEP) is unavailable or on single-core CPUs.
 */
export function computeOrtNumThreads(
  crossOriginIsolated: boolean,
  hardwareConcurrency?: number,
): number {
  if (!crossOriginIsolated) return 1;
  const hw =
    typeof hardwareConcurrency === 'number' && Number.isFinite(hardwareConcurrency) && hardwareConcurrency >= 1
      ? Math.floor(hardwareConcurrency)
      : 4;
  return Math.max(1, Math.min(8, hw));
}

/**
 * Estimates a safe, conservative token generation ceiling proportional to stroke
 * count and image aspect ratio so short words cannot stall greedy decoding.
 */
export function estimateDynamicMaxNewTokens(
  engineId: LocalEngineId,
  strokeCount: number,
  aspectRatio = 1,
): number {
  if (engineId === 'ppocr') return 0;
  const metaMax = RECOGNITION_ENGINE_MAP[engineId].maxNewTokens ?? 96;
  const safeStrokes = Math.max(1, Math.min(64, Math.round(strokeCount)));
  const safeAspect = Number.isFinite(aspectRatio) ? Math.max(0.5, Math.min(16, aspectRatio)) : 1;
  if (RECOGNITION_ENGINE_MAP[engineId].isMathOnly) {
    const est = 32 + safeStrokes * 10 + Math.round(Math.max(0, safeAspect - 1.5) * 8);
    return Math.max(40, Math.min(metaMax, est));
  }
  const est = 16 + safeStrokes * 6 + Math.round(Math.max(0, safeAspect - 1.5) * 8);
  return Math.max(20, Math.min(metaMax, est));
}

/**
 * Builds a deterministic compact signature for a stroke cluster + OCR engine/lang
 * to power an in-memory LRU cache across undo/redo and duplicate dispatches.
 */
export function computeStrokeClusterSignature(
  engineId: LocalEngineId,
  language: 'it' | 'en',
  strokes: ReadonlyArray<{ points: ReadonlyArray<{ x: number; y: number }> }>,
): string {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let totalPts = 0;
  for (const s of strokes) {
    for (const p of s.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
      totalPts++;
    }
  }
  if (!Number.isFinite(minX) || totalPts === 0) return '';
  const w = Math.max(1, maxX - minX);
  const h = Math.max(1, maxY - minY);
  let hash = 0x811c9dc5;
  const mix = (n: number) => {
    hash ^= n & 0xff;
    hash = Math.imul(hash, 0x01000193);
    hash ^= (n >>> 8) & 0xff;
    hash = Math.imul(hash, 0x01000193);
  };
  mix(strokes.length);
  mix(totalPts);
  mix(Math.round((w / h) * 100));
  for (const s of strokes) {
    mix(0xffff);
    const pts = s.points;
    const step = Math.max(1, Math.floor(pts.length / 24));
    for (let i = 0; i < pts.length; i += step) {
      const p = pts[i];
      mix(Math.round(((p.x - minX) / w) * 255));
      mix(Math.round(((p.y - minY) / h) * 255));
    }
    const last = pts[pts.length - 1];
    mix(Math.round(((last.x - minX) / w) * 255));
    mix(Math.round(((last.y - minY) / h) * 255));
  }
  return `${engineId}:${language}:${strokes.length}:${totalPts}:${(hash >>> 0).toString(36)}`;
}

