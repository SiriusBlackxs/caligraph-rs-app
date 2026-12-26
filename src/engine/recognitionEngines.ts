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
  error?: string;
}

export const RECOGNITION_ENGINE_STORAGE_KEY = 'caligraph.recognitionEngine.v1';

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
    description: 'LightOnOCR-3 1B (nov 2026) in Q4 su WebGPU: OCR leggero e veloce basato su Qwen3.5.',
    caveat: 'Richiede WebGPU. Eccellente su stampatello, appunti puliti e formule; più debole sul corsivo stretto.',
    isLocal: true,
    requiresWebGpu: true,
    modelId: 'tpendragon/LightOnOCR-3-1B-ONNX',
    sizeLabel: '~720 MB',
    maxNewTokens: 160,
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

export function isLocalRecognitionEngine(id: RecognitionEngineId): boolean {
  return RECOGNITION_ENGINE_MAP[id].isLocal;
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
