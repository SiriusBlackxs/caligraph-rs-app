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
