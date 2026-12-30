export type RecognitionEngineId = 'auto' | 'lighton' | 'glm' | 'qwen';
export type LocalEngineId = Exclude<RecognitionEngineId, 'auto'>;

export const LOCAL_ENGINE_IDS = ['lighton', 'glm', 'qwen'] as const satisfies readonly LocalEngineId[];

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

export const RECOGNITION_ENGINES: readonly RecognitionEngineMeta[] = [
  {
    id: 'auto',
    label: 'Browser',
    meta: 'Immediato · Locale',
    description: 'Nessuna API esterna e nessuna quota. Usa il riconoscimento nativo del browser quando disponibile; per italiano e formule scarica un modello qui sotto.',
    isLocal: true,
  },
  {
    id: 'lighton',
    label: 'LightOn 3',
    meta: '~720 MB · OCR',
    description: 'LightOnOCR-3 1B (nov 2026) in Q4: OCR leggero e veloce (Pixtral + Qwen3).',
    caveat: 'Usa WebGPU se stabile; se la GPU sbaglia o si resetta passa automaticamente alla modalità CPU (stabile) senza riscaricare nulla.',
    isLocal: true,
    requiresWebGpu: false,
    modelId: 'tpendragon/LightOnOCR-3-1B-ONNX',
    sizeLabel: '~720 MB',
    maxNewTokens: 80,
    expectedWeightFiles: 6,
  },
  {
    id: 'glm',
    label: 'GLM-OCR',
    meta: '~2,1 GB · LaTeX',
    description: 'GLM-OCR 0.9B (mar 2026) in FP16 su WebGPU: top per formule LaTeX complesse, frazioni e integrali.',
    caveat: 'Richiede WebGPU (modalità formule). Converte il LaTeX riconosciuto in simboli leggibili.',
    isLocal: true,
    requiresWebGpu: true,
    modelId: 'onnx-community/GLM-OCR-ONNX',
    sizeLabel: '~2,1 GB',
    isMathOnly: true,
    maxNewTokens: 192,
    expectedWeightFiles: 6,
  },
  {
    id: 'qwen',
    label: 'Qwen3.5 4B',
    meta: '~2,9 GB · IT + Mate',
    description: 'Qwen3.5 4B visivo (ott 2026) in locale su WebGPU. Stato dell\'arte su italiano con accenti, corsivo e formule.',
    caveat: 'Richiede WebGPU (Q4F16, fallback Q4 senza FP16) e PC o tablet moderno.',
    isLocal: true,
    requiresWebGpu: true,
    modelId: 'onnx-community/Qwen3.5-4B-ONNX-OPT',
    sizeLabel: '~2,9 GB',
    maxNewTokens: 128,
    expectedWeightFiles: 7,
  },
] as const;

export const RECOGNITION_ENGINE_MAP: Readonly<Record<RecognitionEngineId, RecognitionEngineMeta>> = {
  auto: RECOGNITION_ENGINES[0],
  lighton: RECOGNITION_ENGINES[1],
  glm: RECOGNITION_ENGINES[2],
  qwen: RECOGNITION_ENGINES[3],
};

export const VALID_RECOGNITION_ENGINE_IDS = new Set<RecognitionEngineId>([
  'auto',
  'lighton',
  'glm',
  'qwen',
]);

export function parseRecognitionEngineId(raw: unknown): RecognitionEngineId {
  if (typeof raw === 'string' && VALID_RECOGNITION_ENGINE_IDS.has(raw as RecognitionEngineId)) {
    return raw as RecognitionEngineId;
  }
  return 'auto';
}

const LOCAL_ENGINE_ID_SET = new Set<string>(LOCAL_ENGINE_IDS);

export function isValidLocalEngineId(val: unknown): val is LocalEngineId {
  return typeof val === 'string' && LOCAL_ENGINE_ID_SET.has(val);
}

export function isLocalRecognitionEngine(id: RecognitionEngineId): boolean {
  return RECOGNITION_ENGINE_MAP[id].isLocal;
}

const REQUIRED_ONNX_COMPONENTS = [
  'vision_encoder',
  'embed_tokens',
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

export function getAllowedEngineDtypes(
  engineId: LocalEngineId,
): readonly ('fp16' | 'q4' | 'q4f16')[] {
  if (engineId === 'lighton') return ['q4'];
  if (engineId === 'glm') return ['fp16'];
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

/**
 * Checks whether all ONNX graph + external weight chunks for a specific dtype
 * are actually present in Cache API URLs (rejects tiny partial downloads and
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
  const expectedFiles = meta.expectedWeightFiles ?? 6;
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
    for (const component of REQUIRED_ONNX_COMPONENTS) {
      if (isWeightUrlForDtype(lower, component, dtype)) {
        matched.add(lower);
        break;
      }
    }
  }

  if (matched.size < Math.min(expectedFiles, REQUIRED_ONNX_COMPONENTS.length * 2)) return false;
  for (const component of REQUIRED_ONNX_COMPONENTS) {
    const graphSuffix = `/${component}_${dtype}.onnx`;
    const dataToken = `/${component}_${dtype}.onnx_data`;
    let hasGraph = false;
    let hasData = false;
    for (const p of matched) {
      if (p.endsWith(graphSuffix)) hasGraph = true;
      if (p.includes(dataToken)) hasData = true;
    }
    if (!hasGraph || !hasData) return false;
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
    for (const component of REQUIRED_ONNX_COMPONENTS) {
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

export function getEngineDtype(
  engineId: LocalEngineId,
  hasWebGpu: boolean,
): 'fp16' | 'q4' | 'q4f16' {
  if (engineId === 'lighton') {
    return 'q4';
  }
  if (engineId === 'glm') {
    return 'fp16';
  }
  return hasWebGpu ? 'q4f16' : 'q4';
}

export function getQwenPrompt(language: 'it' | 'en'): string {
  if (language === 'en') {
    return 'Transcribe only the exact handwritten text or math formula in this image. Keep accents, capitalization, and math symbols accurate. Output plain text only, with no explanations or quotes.';
  }
  return 'Trascrivi solo il testo o la formula scritta a mano in questa immagine. Rispetta accenti italiani, maiuscole e simboli matematici. Rispondi solo con il testo nudo, senza spiegazioni né virgolette.';
}

/**
 * Returns the explicit EOS token IDs from each model's generation_config.json
 * so greedy decoding stops cleanly even if generation_config metadata is missing.
 */
export function getEngineEosTokenIds(engineId: LocalEngineId): readonly number[] {
  if (engineId === 'lighton') return [151645, 151643];
  if (engineId === 'glm') return [59246, 59253];
  return [248046, 248044];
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
 * from preprocessor_config.json that are explicitly enabled in processor_config.json.
 * In particular, onnx-community/GLM-OCR-ONNX and onnx-community/Qwen3.5-4B-ONNX-OPT
 * omit `do_normalize: true` and `resample: 3` (bicubic) from preprocessor_config.json,
 * causing @huggingface/transformers to feed unnormalized [0, 1] pixels into the vision
 * encoder (which degrades recognition and induces runaway generation loops).
 */
export function normalizeImageProcessorConfig(
  imageProcessor: ImageProcessorLike | null | undefined,
  engineId: LocalEngineId,
): { patchedNormalize: boolean; patchedResample: boolean } {
  let patchedNormalize = false;
  let patchedResample = false;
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

  if (imageProcessor.do_convert_rgb == null) {
    imageProcessor.do_convert_rgb = true;
    if (imageProcessor.config && typeof imageProcessor.config === 'object') {
      imageProcessor.config.do_convert_rgb = true;
    }
  }

  // LightOnOCR-3, GLM-OCR, and Qwen3.5 all specify resample: 3 (bicubic) in processor_config.json
  const configResampleMissing =
    !imageProcessor.config || imageProcessor.config.resample == null;
  if (
    (engineId === 'lighton' || engineId === 'glm' || engineId === 'qwen') &&
    (imageProcessor.resample == null || (configResampleMissing && imageProcessor.resample === 2))
  ) {
    imageProcessor.resample = 3;
    if (imageProcessor.config && typeof imageProcessor.config === 'object') {
      imageProcessor.config.resample = 3;
    }
    patchedResample = true;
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
  const generated = sequenceIds.slice(start).map((id) => Number(id));
  const eos = options.eosTokenIds;
  const basePenalty = options.repeatPenalty ?? 1.08;
  const minCount = Math.max(1, options.minCountForPenalty ?? 2);

  if (basePenalty > 1.0) {
    const counts = new Map<number, number>();
    for (const tok of generated) {
      if (!Number.isInteger(tok) || tok < 0 || tok >= len || eos.has(tok)) continue;
      counts.set(tok, (counts.get(tok) ?? 0) + 1);
    }
    for (const [tok, count] of counts.entries()) {
      if (count < minCount) continue;
      const logit = logitsData[tok];
      if (!Number.isFinite(logit)) continue;
      // Progressive penalty: gentle on 2nd occurrence, stronger on 3rd+ to break greedy loops cleanly
      const effectivePenalty = Math.min(2.0, basePenalty + (count - minCount) * 0.06);
      logitsData[tok] = logit < 0 ? logit * effectivePenalty : logit / effectivePenalty;
    }
  }

  const ngramSize = options.noRepeatNgramSize ?? 4;
  if (ngramSize >= 3 && generated.length >= ngramSize) {
    const prefixLen = ngramSize - 1;
    const tailStart = generated.length - prefixLen;
    // Search all earlier n-grams inside the generated window (excluding EOS targets)
    for (let i = 0; i <= generated.length - ngramSize; i++) {
      let match = true;
      for (let j = 0; j < prefixLen; j++) {
        if (generated[i + j] !== generated[tailStart + j]) {
          match = false;
          break;
        }
      }
      if (!match) continue;
      const banned = generated[i + prefixLen];
      if (Number.isInteger(banned) && banned >= 0 && banned < len && !eos.has(banned)) {
        logitsData[banned] = -Infinity;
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
): { mjs: string; wasm: string } {
  const safeOrigin = origin && origin !== 'null' ? origin.replace(/\/+$/, '') : '';
  const suffix = mode === 'wasm' ? '' : '.asyncify';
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

