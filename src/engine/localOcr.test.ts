import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanLocalModelOutput,
  describeEmptyOcrResult,
  isNaNLogitCorruption,
  isSuspiciousOcrOutput,
  latexToReadableMath,
} from './latexFormat';
import {
  RECOGNITION_ENGINES,
  applyGeneratedOnlyLoopGuard,
  buildOrtWasmPaths,
  buildPpOcrVocab,
  computeStrokeClusterSignature,
  createTokenStreamCounter,
  decodeBase64DataUrl,
  decodeCtcGreedy,
  detectDegenerateTokenLoop,
  estimateDynamicMaxNewTokens,
  findCachedDtypeForEngine,
  formatOrtDiagnosticSnippet,
  formatRecognizeStatusText,
  getEngineDtype,
  getEngineEosTokenIds,
  getEngineRecognizeTimeoutMs,
  getLfmPrompt,
  hasAnyCachedWeightForDtype,
  isCacheResponseLikelyValid,
  isEngineNotReadyError,
  isExperimentalWebGpuPlatform,
  isHeavyRecognitionEngine,
  isLocalRecognitionEngine,
  isModelDtypeCachedComplete,
  isValidLocalEngineId,
  mergeEosTokenIds,
  normalizeImageProcessorConfig,
  parseRecognitionEngineId,
  parseRecognitionTriggerMode,
  resolveDefaultPreferCpu,
  resolveEffectiveSettleDelayMs,
  resolveFallbackNotice,
  shouldApplyInternalUnload,
  shouldTerminateUnresponsiveWorker,
  urlMatchesModelId,
} from './recognitionEngines';
import {
  detectMathExpression,
  findPreviousLineContext,
  hasErraticMixedCase,
  hasSuspiciousNonItalianDiacritic,
  isLikelyNonTextStroke,
  normalizeMathExpression,
  rankInkCandidates,
  rdpSimplifyPoints,
} from './digitalInk';
import {
  LOCAL_RECOGNITION_TIMEOUT_MS,
  computeOcrCanvasLayout,
} from './localOcrClient';
import {
  LFM_VISION_SPEC,
  PPOCR_VISION_SPEC,
  QWEN35_VISION_SPEC,
  TEXTELLER_VISION_SPEC,
  computeVisionCanvasLayout,
  encodePpOcrVisionInputs,
  encodeVisionInputs,
  expandImagePlaceholderTokens,
  hasNonFiniteValues,
  planHorizontalOcrChunks,
  resizeRgbaToRgb,
  validatePixelImage,
  type OcrPixelImage,
} from './visionEncode';
import { sanitizeWebHint } from './webHandwriting';
import { decodeWordFromCandidates, isKnownLexiconWord } from './lexicon';
import { applyPersonalLexiconCorrection } from './personalLexicon';
import { sanitizeStrokeArray } from './librarySchema';
import { searchNotebooks } from './search';
import { HistoryStack } from './history';
import { splitStrokeByCapsule } from './eraser';
import { VelocityPressureEstimator } from './prediction';
import { buildXoppXml, encodeXoppGzip, importXoppGzip } from './xopp';
import { gzipSync } from 'node:zlib';
import type { CanvasStroke, Notebook, SmartNote, StrokePoint } from './types';

function pt(x: number, y: number, t_s = 0): StrokePoint {
  return { x, y, pressure: 0.5, t_s };
}

test('latexToReadableMath formats fractions, powers, roots, and Greek operators cleanly', () => {
  assert.equal(latexToReadableMath('\\frac{3x}{2} + x^{2} = 5'), '3x/2 + x² = 5');
  assert.equal(latexToReadableMath('$\\sqrt{x + 1} \\leq 4$'), '√(x + 1) ≤ 4');
  assert.equal(latexToReadableMath('\\alpha + \\beta \\neq \\pi'), 'α + β ≠ π');
  assert.equal(latexToReadableMath('x_{1} \\pm \\frac{a + b}{c - d}'), 'x₁ ± (a + b)/(c - d)');
  assert.equal(latexToReadableMath('\\frac{2}{3} \\times 6 = 4'), '2/3 × 6 = 4');
  assert.equal(latexToReadableMath('a \\cdot b'), 'a · b');
});

test('cleanLocalModelOutput strips wrappers and converts LaTeX from math models', () => {
  assert.equal(cleanLocalModelOutput('  "Ciao mondo"  ', false), 'Ciao mondo');
  assert.equal(cleanLocalModelOutput("'a' 'b'", false), "'a' 'b'");
  assert.equal(cleanLocalModelOutput('"a" "b"', false), '"a" "b"');
  assert.equal(cleanLocalModelOutput('"', false), '');
  assert.equal(cleanLocalModelOutput('Trascrizione: perché è bello', false), 'perché è bello');
  assert.equal(latexToReadableMath('\\[\\[x^{2}+1\\]'), 'x² + 1');
  assert.equal(cleanLocalModelOutput('\\[\\[x^{2}+1\\]', true), 'x² + 1');
  assert.equal(cleanLocalModelOutput('$$3x^{2} + 5x = 8x$$', true), '3x² + 5x = 8x');
  assert.equal(cleanLocalModelOutput('```latex\n\\frac{1}{2}\n```', true), '1/2');
  assert.equal(cleanLocalModelOutput('<think>\n\n</think>\n\nCiao perché è così', false), 'Ciao perché è così');
  assert.equal(cleanLocalModelOutput('Ciao mondo<think>ragionamento interrotto', false), 'Ciao mondo');
  assert.equal(cleanLocalModelOutput('<|im_start|>3x+2<|im_end|></s>', false), '3x+2');
});

test('cleanLocalModelOutput rejects VLM figure captions, repetition loops, and noise', () => {
  const hallucination =
    '<figure> Type: Other The image shows a hand gesture, likely a hand gesture or a stylized hand. It appears to be a simple 3D';
  assert.equal(isSuspiciousOcrOutput(hallucination), true);
  assert.equal(cleanLocalModelOutput(hallucination, false), '');
  assert.equal(cleanLocalModelOutput('<figure><figure><figure>', false), '');
  assert.equal(cleanLocalModelOutput('||||||||||||||||||||', false), '');
  assert.equal(cleanLocalModelOutput('""""""""""""""', false), '');
  assert.equal(cleanLocalModelOutput('word word word word word', false), '');
  assert.equal(cleanLocalModelOutput('the image shows a drawing of a cat', false), '');
  assert.equal(cleanLocalModelOutput('No readable text detected', false), '');
  assert.equal(cleanLocalModelOutput('--- ... ///', false), '');
  assert.equal(cleanLocalModelOutput('Questa è una frase troppo lunga per un solo tratto', false, 24), '');
  // Legitimate short handwritten words/phrases and math remain untouched
  assert.equal(cleanLocalModelOutput('CIAO', false, 48), 'CIAO');
  assert.equal(cleanLocalModelOutput('ciao ciao', false, 48), 'ciao ciao');
  assert.equal(cleanLocalModelOutput('all-in', false, 48), 'all-in');
  assert.equal(cleanLocalModelOutput('mamma', false, 48), 'mamma');
  assert.equal(cleanLocalModelOutput('10000000', false, 48), '10000000');
  assert.equal(cleanLocalModelOutput('100000000000', false, 48), '100000000000');
  assert.equal(cleanLocalModelOutput('\\frac{a}{b} = c', true, 48), 'a/b = c');
  assert.equal(describeEmptyOcrResult(''), 'output vuoto dal modello');
  assert.equal(describeEmptyOcrResult('<|im_end|>'), 'output vuoto dal modello');
  assert.equal(describeEmptyOcrResult('<figure> Type: Other'), 'letto come figura');
  assert.equal(describeEmptyOcrResult('|||||||'), 'scartato "|||||||"');
  assert.equal(isNaNLogitCorruption('T%D!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!'), true);
  assert.equal(isNaNLogitCorruption('!!!!!!!!'), true);
  assert.equal(isNaNLogitCorruption('Ciao!!!'), false);
  assert.equal(isNaNLogitCorruption('n! = 120'), false);
  assert.equal(
    describeEmptyOcrResult('T%D!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!'),
    'errore numerico GPU (NaN)',
  );
});

test('recognitionEngines exposes valid free engine metadata and safe fallbacks', () => {
  assert.equal(RECOGNITION_ENGINES.length, 6);
  assert.equal(
    RECOGNITION_ENGINES.find((e) => e.id === 'ppocr')?.modelId,
    'monkt/paddleocr-onnx',
  );
  assert.equal(
    RECOGNITION_ENGINES.find((e) => e.id === 'lfm')?.modelId,
    'onnx-community/LFM2.5-VL-450M-ONNX',
  );
  assert.equal(
    RECOGNITION_ENGINES.find((e) => e.id === 'qwen35')?.modelId,
    'onnx-community/Qwen3.5-2B-ONNX',
  );
  assert.equal(
    RECOGNITION_ENGINES.find((e) => e.id === 'lighton4b')?.modelId,
    'tpendragon/LightOnOCR-3-4B-ONNX',
  );
  assert.equal(
    RECOGNITION_ENGINES.find((e) => e.id === 'texteller')?.modelId,
    'onnx-community/TexTeller3-ONNX',
  );
  assert.equal(parseRecognitionEngineId('ppocr'), 'ppocr');
  assert.equal(parseRecognitionEngineId('lfm'), 'lfm');
  assert.equal(parseRecognitionEngineId('qwen35'), 'qwen35');
  assert.equal(parseRecognitionEngineId('lighton4b'), 'lighton4b');
  assert.equal(parseRecognitionEngineId('texteller'), 'texteller');
  // Legacy / older ID migration
  assert.equal(parseRecognitionEngineId('qwen'), 'lfm');
  assert.equal(parseRecognitionEngineId('lfm3'), 'qwen35');
  assert.equal(parseRecognitionEngineId('lighton'), 'lighton4b');
  assert.equal(parseRecognitionEngineId('lighton3'), 'lighton4b');
  assert.equal(parseRecognitionEngineId('trocr'), 'lighton4b');
  assert.equal(parseRecognitionEngineId('glm'), 'texteller');
  assert.equal(parseRecognitionEngineId('texify'), 'auto');
  assert.equal(parseRecognitionEngineId('invalid'), 'auto');
  assert.equal(isLocalRecognitionEngine('auto'), true);
  assert.equal(isLocalRecognitionEngine('ppocr'), true);
  assert.equal(isLocalRecognitionEngine('lfm'), true);
  assert.equal(isLocalRecognitionEngine('qwen35'), true);
  assert.equal(isLocalRecognitionEngine('lighton4b'), true);
  assert.equal(isLocalRecognitionEngine('texteller'), true);
  assert.equal(getEngineDtype('ppocr', true), 'q4');
  assert.equal(getEngineDtype('ppocr', false), 'q4');
  assert.equal(getEngineDtype('lfm', true), 'q4f16');
  assert.equal(getEngineDtype('lfm', false), 'q4');
  assert.equal(getEngineDtype('qwen35', true), 'q4f16');
  assert.equal(getEngineDtype('qwen35', false), 'q4');
  assert.equal(getEngineDtype('lighton4b', true), 'q4');
  assert.equal(getEngineDtype('lighton4b', false), 'q4');
  assert.equal(getEngineDtype('texteller', true), 'q4f16');
  assert.equal(getEngineDtype('texteller', false), 'q4');
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'ppocr')?.expectedWeightFiles, 1);
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'ppocr')?.requiresWebGpu, false);
  assert.equal(isHeavyRecognitionEngine('ppocr'), false);
  assert.equal(estimateDynamicMaxNewTokens('ppocr', 12, 3), 0);
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'lfm')?.expectedWeightFiles, 6);
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'lfm')?.requiresWebGpu, false);
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'qwen35')?.expectedWeightFiles, 6);
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'qwen35')?.requiresWebGpu, false);
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'lighton4b')?.expectedWeightFiles, 7);
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'lighton4b')?.requiresWebGpu, false);
  assert.equal(getEngineRecognizeTimeoutMs('ppocr'), 15_000);
  assert.equal(getEngineRecognizeTimeoutMs('qwen35'), 90_000);
  assert.equal(getEngineRecognizeTimeoutMs('lighton4b'), 120_000);
  assert.equal(getEngineRecognizeTimeoutMs('lfm'), 45_000);
  assert.equal(getEngineRecognizeTimeoutMs('texteller'), 45_000);
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'texteller')?.expectedWeightFiles, 2);
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'texteller')?.isMathOnly, true);
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'texteller')?.requiresWebGpu, false);
  assert.match(getLfmPrompt('it'), /trascrivi/i);
  assert.match(getLfmPrompt('en'), /transcribe/i);

  assert.equal(
    resolveFallbackNotice('auto', { status: 'idle', progress: 0, statusText: '' }),
    null,
  );
  assert.match(
    resolveFallbackNotice('texteller', { status: 'idle', progress: 0, statusText: '' }) ?? '',
    /uso Browser locale/,
  );
  assert.match(
    resolveFallbackNotice('lighton4b', { status: 'loading', progress: 42.3, statusText: '' }) ?? '',
    /LightOnOCR-3 4B.*42%/,
  );
  assert.match(
    resolveFallbackNotice('qwen35', { status: 'loading', progress: 18, statusText: '' }) ?? '',
    /Qwen3\.5-2B.*18%/,
  );
  assert.equal(
    resolveFallbackNotice('lfm', { status: 'ready', progress: 100, statusText: '' }),
    null,
  );
  assert.match(
    resolveFallbackNotice('texteller', { status: 'cached', progress: 0, statusText: '' }) ?? '',
    /disattivato.*uso Browser locale/i,
  );
});

test('rdpSimplifyPoints preserves sharp corner while collapsing collinear points', () => {
  const LShape: StrokePoint[] = [
    ...Array.from({ length: 12 }, (_, i) => pt(i * 10, 0, i * 0.01)),
    pt(120, 0, 0.12),
    ...Array.from({ length: 12 }, (_, i) => pt(120, (i + 1) * 10, 0.13 + i * 0.01)),
  ];
  const simplified = rdpSimplifyPoints(LShape, 1.5, 10);
  assert.equal(simplified.length, 3);
  assert.equal(simplified[0].x, 0);
  assert.equal(simplified[1].x, 120);
  assert.equal(simplified[1].y, 0);
  assert.equal(simplified[2].y, 120);
});

test('findPreviousLineContext skips math formulas and garbled OCR words to avoid poisoning', () => {
  const notes = [
    { clusterId: 1, text: 'Oggi', x: 50, y: 100, fontSize: 30 },
    { clusterId: 2, text: '2x+5x=7x', x: 140, y: 100, fontSize: 30, isMath: true },
    { clusterId: 3, text: 'TizoTA', x: 260, y: 100, fontSize: 30 },
    { clusterId: 4, text: 'impariamo', x: 360, y: 100, fontSize: 30 },
  ];
  const ctx = findPreviousLineContext(notes, 99, [480, 72, 600, 110]);
  assert.equal(ctx, 'Oggi impariamo');
});

test('model ID matching and cache completeness reject prefix collisions, partial downloads, and mixed dtypes', () => {
  assert.equal(isValidLocalEngineId('lfm'), true);
  assert.equal(isValidLocalEngineId('qwen35'), true);
  assert.equal(isValidLocalEngineId('lighton4b'), true);
  assert.equal(isValidLocalEngineId('texteller'), true);
  assert.equal(isValidLocalEngineId('lfm3'), false);
  assert.equal(isValidLocalEngineId('lighton3'), false);
  assert.equal(isValidLocalEngineId('trocr'), false);
  assert.equal(isValidLocalEngineId('qwen'), false);
  assert.equal(isValidLocalEngineId('lighton'), false);
  assert.equal(isValidLocalEngineId('glm'), false);
  assert.equal(isValidLocalEngineId('auto'), false);
  assert.equal(isValidLocalEngineId('toString'), false);

  assert.equal(
    urlMatchesModelId(
      'https://huggingface.co/onnx-community/Qwen3.5-0.8B-ONNX-OPT/resolve/main/onnx/vision_encoder_q4f16.onnx',
      'onnx-community/Qwen3.5-0.8B-ONNX-OPT',
    ),
    true,
  );
  // Must not collide with sibling repo sharing a prefix
  assert.equal(
    urlMatchesModelId(
      'https://huggingface.co/onnx-community/Qwen3.5-0.8B-ONNX-OPT/resolve/main/onnx/vision_encoder_q4f16.onnx',
      'onnx-community/Qwen3.5-0.8B-ONNX',
    ),
    false,
  );
  // Handles percent-encoded path separators safely
  assert.equal(
    urlMatchesModelId(
      'https://huggingface.co/onnx-community%2FLFM2.5-VL-450M-ONNX/resolve/main/onnx/vision_encoder_q4.onnx',
      'onnx-community/LFM2.5-VL-450M-ONNX',
    ),
    true,
  );

  const lfmBase = 'https://huggingface.co/onnx-community/LFM2.5-VL-450M-ONNX/resolve/main/onnx/';
  const lfmFull = [
    `${lfmBase}vision_encoder_q4.onnx`,
    `${lfmBase}vision_encoder_q4.onnx_data`,
    `${lfmBase}embed_tokens_q4.onnx`,
    `${lfmBase}embed_tokens_q4.onnx_data`,
    `${lfmBase}decoder_model_merged_q4.onnx`,
    `${lfmBase}decoder_model_merged_q4.onnx_data`,
  ];
  assert.equal(findCachedDtypeForEngine(lfmFull, 'lfm'), 'q4');
  // Partial download (missing huge decoder data chunk) must NOT be identified as cached
  assert.equal(findCachedDtypeForEngine(lfmFull.slice(0, 5), 'lfm'), null);
  assert.equal(isModelDtypeCachedComplete([lfmFull[0]], 'lfm', 'q4'), false);

  // TexTeller3-ONNX uses 2-file encoder-decoder layout without .onnx_data shards
  const texBase = 'https://huggingface.co/onnx-community/TexTeller3-ONNX/resolve/main/onnx/';
  const texQ4f16 = [
    `${texBase}encoder_model_q4f16.onnx`,
    `${texBase}decoder_model_merged_q4f16.onnx`,
  ];
  assert.equal(findCachedDtypeForEngine(texQ4f16, 'texteller'), 'q4f16');
  assert.equal(findCachedDtypeForEngine(texQ4f16.slice(0, 1), 'texteller'), null);
  const texQ4 = texQ4f16.map((u) => u.replace('_q4f16.', '_q4.'));
  assert.equal(findCachedDtypeForEngine(texQ4, 'texteller'), 'q4');
  assert.equal(findCachedDtypeForEngine(texQ4, 'texteller', 'q4f16'), null);
  // Mixed dtypes must NOT pass completeness
  assert.equal(findCachedDtypeForEngine([texQ4f16[0], texQ4[1]], 'texteller'), null);

  // LightOnOCR-3-4B-ONNX uses 7-file VLM layout with q4 quantization only
  const loBase = 'https://huggingface.co/tpendragon/LightOnOCR-3-4B-ONNX/resolve/main/onnx/';
  const loQ4 = [
    `${loBase}vision_encoder_q4.onnx`,
    `${loBase}vision_encoder_q4.onnx_data`,
    `${loBase}embed_tokens_q4.onnx`,
    `${loBase}embed_tokens_q4.onnx_data`,
    `${loBase}decoder_model_merged_q4.onnx`,
    `${loBase}decoder_model_merged_q4.onnx_data`,
    `${loBase}decoder_model_merged_q4.onnx_data_1`,
  ];
  assert.equal(findCachedDtypeForEngine(loQ4, 'lighton4b'), 'q4');
  assert.equal(findCachedDtypeForEngine(loQ4.slice(0, 6), 'lighton4b'), null);
  assert.equal(findCachedDtypeForEngine(loQ4, 'lighton4b', 'q4f16'), null);

  // Partial cache detection matches only the specified dtype
  assert.equal(hasAnyCachedWeightForDtype([lfmFull[0]], 'lfm', 'q4'), true);
  assert.equal(hasAnyCachedWeightForDtype([lfmFull[0]], 'lfm', 'fp16'), false);
  assert.equal(hasAnyCachedWeightForDtype([texQ4f16[0]], 'texteller', 'q4f16'), true);
  assert.equal(hasAnyCachedWeightForDtype([texQ4f16[0]], 'texteller', 'q4'), false);
  assert.equal(hasAnyCachedWeightForDtype([loQ4[0]], 'lighton4b', 'q4'), true);
  assert.equal(hasAnyCachedWeightForDtype([loQ4[0]], 'lighton4b', 'q4f16'), false);
});

test('computeOcrCanvasLayout aligns to 32px patches and keeps strokes crisp without merging close letters', () => {
  const lfmMinPixels =
    LFM_VISION_SPEC.minImageTokens * LFM_VISION_SPEC.factor * LFM_VISION_SPEC.factor;
  // Large zoomed-out "CIAO" drawn at ~34% zoom (550x240 world units)
  const zoomedOut = computeOcrCanvasLayout(550, 240);
  assert.equal(zoomedOut.outW % 32, 0);
  assert.equal(zoomedOut.outH % 32, 0);
  assert.ok(zoomedOut.outH <= 256, `Expected compact OCR height, got ${zoomedOut.outH}`);
  assert.ok(zoomedOut.outW * zoomedOut.outH >= lfmMinPixels);
  assert.ok(zoomedOut.strokeWidth >= 3.2 && zoomedOut.strokeWidth <= 4.2, `Expected crisp non-merging ink, got ${zoomedOut.strokeWidth}`);

  // Normal 100%-zoom word
  const normal = computeOcrCanvasLayout(160, 48);
  assert.equal(normal.outW % 32, 0);
  assert.equal(normal.outH % 32, 0);
  assert.ok(normal.outW * normal.outH >= lfmMinPixels);
  assert.ok(normal.strokeWidth >= 3.2 && normal.strokeWidth <= 4.2);

  // Wide cursive line stays capped within maxWidth with readable fine stroke thickness
  const wide = computeOcrCanvasLayout(1400, 70);
  assert.equal(wide.outW % 32, 0);
  assert.equal(wide.outH % 32, 0);
  assert.ok(wide.outW <= 1024);
  assert.ok(wide.strokeWidth >= 2.2 && wide.strokeWidth <= 3.2);
});

test('audit fixes: LaTeX boundaries, think-block stripping, brand names, dates/units, web hint noise', () => {
  // <think> block containing suspicious words must NOT poison the actual answer
  assert.equal(
    cleanLocalModelOutput('<think>no text found? wait no</think>Ciao mondo', false),
    'Ciao mondo',
  );
  // \textbf must not be corrupted by \text wrapper matching
  assert.equal(latexToReadableMath('\\textbf{x} + \\frac{1}{2}'), 'textbfx + 1/2');
  // Unbraced \frac must not stop replacement of later braced \frac
  assert.equal(latexToReadableMath('\\frac a b + \\frac{3}{4}'), 'frac a b + 3/4');
  // Expanded math triggers & unary minus inside exponent
  assert.equal(cleanLocalModelOutput('\\( \\Delta x + \\theta \\)', false), 'Δ x + θ');
  assert.equal(latexToReadableMath('2^(-3)'), '2^(-3)');
  // Legitimate handwritten phrase containing embedded English words survives
  assert.equal(cleanLocalModelOutput('Appunto: the image shows notes', false), 'Appunto: the image shows notes');

  // Valid brand/camel names accepted; genuinely erratic OCR garbage still rejected
  assert.equal(hasErraticMixedCase('iPhone'), false);
  assert.equal(hasErraticMixedCase('LaTeX'), false);
  assert.equal(hasErraticMixedCase('JavaScript'), false);
  assert.equal(hasErraticMixedCase('McLaren'), false);
  assert.equal(hasErraticMixedCase('TizoTA'), true);
  assert.equal(hasErraticMixedCase('tRotA'), true);
  assert.equal(hasErraticMixedCase('POMee'), true);

  // Dates, units, abbreviations, hyphenated words, text parens are not misclassified as math
  assert.equal(detectMathExpression('12/05'), false);
  assert.equal(detectMathExpression('km/h'), false);
  assert.equal(detectMathExpression('e/o'), false);
  assert.equal(detectMathExpression('c/o'), false);
  assert.equal(detectMathExpression('e-mail'), false);
  assert.equal(detectMathExpression('1-2'), false);
  assert.equal(detectMathExpression('word(s)'), false);
  assert.equal(detectMathExpression('note(1)'), false);
  assert.equal(detectMathExpression('sin(x)'), true);

  // sanitizeWebHint filters pure line/punctuation noise
  assert.equal(sanitizeWebHint('---'), null);
  assert.equal(sanitizeWebHint('...'), null);
  assert.equal(sanitizeWebHint('Ciao'), 'Ciao');
});

test('audit fixes: personal lexicon + elisions, librarySchema shape/semanticHint, NFD search snippet offsets', () => {
  const personal = new Set(['caligraph', 'albero']);
  assert.equal(isKnownLexiconWord("gl'xzqwk", personal), false);
  assert.equal(isKnownLexiconWord("gl'albero", personal), true);
  assert.equal(isKnownLexiconWord("gl'amici"), true);
  assert.equal(isKnownLexiconWord('caligraph', personal), true);

  const decoded = decodeWordFromCandidates(
    [
      [{ glyph: 'c', role: 'x_height', score: 0.08 }],
      [{ glyph: 'a', role: 'x_height', score: 0.08 }],
      [{ glyph: 'l', role: 'ascender', score: 0.08 }],
      [{ glyph: 'i', role: 'x_height', score: 0.08 }],
      [
        { glyph: 'q', role: 'descender', score: 0.09 },
        { glyph: 'g', role: 'descender', score: 0.11 },
      ],
      [{ glyph: 'r', role: 'x_height', score: 0.08 }],
      [{ glyph: 'a', role: 'x_height', score: 0.08 }],
      [{ glyph: 'p', role: 'descender', score: 0.08 }],
      [{ glyph: 'h', role: 'ascender', score: 0.08 }],
    ],
    ['c', 'a', 'l', 'i', 'q', 'r', 'a', 'p', 'h'],
    personal,
  );
  assert.equal(decoded.join(''), 'caligraph');

  // librarySchema preserves isShape, shapeKind, and valid semanticHint
  const sanitized = sanitizeStrokeArray([
    {
      id: 1,
      mode: 'freehand',
      tool: 'pen',
      color: '#ffffff',
      baseWidth: 2,
      rawPoints: [pt(0, 0), pt(10, 10)],
      displayPoints: [pt(0, 0), pt(10, 10)],
      isShape: true,
      shapeKind: 'arrow',
      semanticHint: { id: 1, role: 'operator', glyph: '+', targetHeightRatio: 1.0 },
    },
  ]);
  assert.ok(sanitized && sanitized.length === 1);
  assert.equal(sanitized[0].isShape, true);
  assert.equal(sanitized[0].shapeKind, 'arrow');
  assert.deepEqual(sanitized[0].semanticHint, {
    id: 1,
    role: 'operator',
    glyph: '+',
    targetHeightRatio: 1.0,
  });

  // NFD search snippet keeps correct UTF-16 slice even with decomposed accents & emoji prefix
  const nb: Notebook = {
    id: 'nb1',
    title: 'Appunti',
    updatedAt: 1,
    background: 'dark',
    mode: 'calligraphy',
    strength: 'strong',
    noteStyle: 'caveat',
    showOriginalInk: false,
    pages: [
      {
        id: 'p1',
        title: 'Uno',
        strokes: [],
        smartNotes: [
          {
            id: 1,
            clusterId: 1,
            text: `🚀 ${'e\u0301'.repeat(18)} citta\u0300 bellissima davvero`,
            x: 0,
            y: 0,
            fontSize: 24,
            maxWidth: 300,
            angleRad: 0,
            color: '#fff',
            sourceStrokeIds: [],
          },
        ],
      },
    ],
  };
  const hits = searchNotebooks([nb], 'città');
  assert.equal(hits.length, 1);
  assert.ok(hits[0].snippet.includes('citta\u0300 bellissima'));
});

test('audit round 2: OCR layout non-negative offsets, cursive non-divider, math/LaTeX edge cases, personalLexicon fuzzy correction', () => {
  // Ultra-wide & ultra-tall clusters never clip with negative offsets
  for (const [w, h] of [
    [4000, 80],
    [120, 1200],
    [6000, 200],
    [900, 900],
  ]) {
    const layout = computeOcrCanvasLayout(w, h, 1008, 392);
    assert.ok(layout.offsetX >= 0, `offsetX negative for ${w}x${h}: ${layout.offsetX}`);
    assert.ok(layout.offsetY >= 0, `offsetY negative for ${w}x${h}: ${layout.offsetY}`);
    assert.ok(layout.outW <= 1008);
    assert.ok(layout.outH <= 392);
    assert.ok(layout.offsetX + w * layout.scale <= layout.outW + 0.01);
    assert.ok(layout.offsetY + h * layout.scale <= layout.outH + 0.01);
  }

  // Straight horizontal line is divider; wavy single-stroke cursive word is kept
  const flatLine = [{ points: [pt(0, 50), pt(120, 51), pt(240, 50)] }];
  assert.equal(isLikelyNonTextStroke(flatLine), true);
  const cursiveWord = [
    {
      points: Array.from({ length: 30 }, (_, i) =>
        pt(i * 8, 50 + Math.sin(i * 1.1) * 14, i * 0.01),
      ),
    },
  ];
  assert.equal(isLikelyNonTextStroke(cursiveWord), false);

  // × and ÷ are not treated as letters in mixed-case check
  assert.equal(hasErraticMixedCase('a×b'), false);
  assert.equal(hasErraticMixedCase('x÷y'), false);

  // Prose slashes and units rejected as math; real math stays math
  assert.equal(detectMathExpression('uomo/donna'), false);
  assert.equal(detectMathExpression('si/no'), false);
  assert.equal(detectMathExpression('on/off'), false);
  assert.equal(detectMathExpression('2m'), false);
  assert.equal(detectMathExpression('5s'), false);
  assert.equal(detectMathExpression('10g'), false);
  assert.equal(detectMathExpression('4K'), false);
  assert.equal(detectMathExpression('5G'), false);
  assert.equal(detectMathExpression('12V'), false);
  assert.equal(detectMathExpression('100W'), false);
  assert.equal(detectMathExpression('5x'), true);
  assert.equal(detectMathExpression('2x^2'), true);

  // Mixed-case distinct variables across '=' preserved
  assert.equal(normalizeMathExpression('cos(x) = X'), 'cos(x) = X');
  assert.equal(normalizeMathExpression('2x+5X'), '2x+5x');

  // Punctuated known words still receive lexicon boost
  const ranked = rankInkCandidates(
    ['xzqwk,', 'ciao,'],
    [{ points: [pt(0, 0), pt(40, 20)] }],
    (w) => isKnownLexiconWord(w),
  );
  assert.equal(ranked?.text, 'ciao,');

  // LaTeX nested fractions, nth roots, nested braces, subscripts i/n, hyphenated words, scientific notation, file_1
  assert.equal(latexToReadableMath('well-known'), 'well-known');
  assert.equal(latexToReadableMath('1e-5'), '1e-5');
  assert.equal(latexToReadableMath('\\frac{\\frac{1}{2}}{3}'), '(1/2)/3');
  assert.equal(latexToReadableMath('\\sqrt[3]{x}'), '∛x');
  assert.equal(latexToReadableMath('\\sqrt[5]{y+1}'), '⁵√(y + 1)');
  assert.equal(latexToReadableMath('a_{i} + b_{n}'), 'aᵢ + bₙ');
  assert.equal(cleanLocalModelOutput('file_1', false), 'file_1');
  assert.equal(cleanLocalModelOutput('non c’è testo', false), '');
  assert.equal(cleanLocalModelOutput('<s>Ciao<|im_end|>', false), 'Ciao');

  // Italian core words, extended elisions, NFD normalization, personal lexicon fuzzy correction
  assert.equal(isKnownLexiconWord('è'), true);
  assert.equal(isKnownLexiconWord('può'), true);
  assert.equal(isKnownLexiconWord('cioè'), true);
  assert.equal(isKnownLexiconWord('perché'), true);
  assert.equal(isKnownLexiconWord('perchè'), false);
  assert.equal(isKnownLexiconWord("qual'cosa"), true);
  assert.equal(isKnownLexiconWord("tutt'altro"), true);
  assert.equal(isKnownLexiconWord('citta\u0300'), true);
  const personal = new Set(['caligrafo']);
  assert.equal(applyPersonalLexiconCorrection('Caligrafe oggi', personal), 'Caligrafo oggi');
  assert.equal(applyPersonalLexiconCorrection('f(x) = Caligrafe', personal), 'f(x) = Caligrafe');
});

test('audit round 2: XOPP export options, angleRad and <image> round-trip, and HistoryStack multi-entry update', async () => {
  const srcStroke: CanvasStroke = {
    id: 10,
    clusterId: 7,
    mode: 'calligraphy',
    tool: 'pen',
    color: '#111111',
    baseWidth: 2,
    rawPoints: [pt(10, 10), pt(50, 20)],
    displayPoints: [pt(10, 10), pt(50, 20)],
    isBeautified: true,
    deleted: false,
    usedSyntheticPressure: false,
  };
  const autoStroke: CanvasStroke = {
    ...srcStroke,
    id: 11,
    autoSpawned: true,
    isBeautified: true,
  };
  const note: SmartNote = {
    id: 1,
    clusterId: 7,
    text: 'Salve',
    x: 20,
    y: 30,
    fontSize: 32,
    maxWidth: 160,
    angleRad: 0.12,
    color: '#111111',
    sourceStrokeIds: [10],
  };

  // In weak / showOriginalInk mode, keep ink strokes and suppress replaced SmartNote
  const weakXml = buildXoppXml([srcStroke, autoStroke], 'paper', [note], undefined, {
    strength: 'weak',
    showOriginalInk: false,
  });
  assert.ok(weakXml.includes('<stroke '));
  assert.ok(!weakXml.includes('>Salve</text>'));

  // In strong mode without showOriginalInk, hide source + autoSpawned strokes and export SmartNote with angle
  const strongXml = buildXoppXml([srcStroke, autoStroke], 'paper', [note], undefined, {
    strength: 'strong',
    showOriginalInk: false,
  });
  assert.ok(!strongXml.includes('<stroke '));
  assert.ok(strongXml.includes('angle="0.1200"'));
  assert.ok(strongXml.includes('>Salve</text>'));

  // Round-trip angleRad + PNG <image> background
  const tinyPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const gz = encodeXoppGzip([srcStroke], 'paper', [note], `data:image/png;base64,${tinyPngB64}`, {
    strength: 'strong',
    showOriginalInk: false,
  });
  const imported = importXoppGzip(gz);
  assert.equal(imported.pages.length, 1);
  assert.equal(imported.pages[0].smartNotes[0]?.angleRad, 0.12);
  assert.ok(imported.pages[0].backgroundImage?.startsWith('data:image/png;base64,'));

  // HistoryStack updates ALL matching beautify_cluster entries
  const stack = new HistoryStack();
  stack.push({
    type: 'beautify_cluster',
    clusterId: 5,
    changes: [{ id: 1, rawPoints: [pt(0, 0)], beautifiedPoints: [pt(1, 1)] }],
  });
  stack.push({
    type: 'beautify_cluster',
    clusterId: 5,
    changes: [{ id: 2, rawPoints: [pt(5, 5)], beautifiedPoints: [pt(6, 6)] }],
  });
  const updated = new Map<number, StrokePoint[]>([
    [1, [pt(10, 10)]],
    [2, [pt(20, 20)]],
  ]);
  stack.updateBeautifyClusterPoints(5, updated);
  const a2 = stack.popUndo();
  const a1 = stack.popUndo();
  assert.equal(a2?.type, 'beautify_cluster');
  assert.equal(a1?.type, 'beautify_cluster');
  if (a2?.type === 'beautify_cluster' && a1?.type === 'beautify_cluster') {
    assert.deepEqual(a2.changes[0].beautifiedPoints, [pt(20, 20)]);
    assert.deepEqual(a1.changes[0].beautifiedPoints, [pt(10, 10)]);
  }
});

test('monito fixes: timeout, LaTeX depth/times, lexicon fuzzy, diacritic ö, eraser steps, XOPP layers, pen pressure', () => {
  assert.equal(LOCAL_RECOGNITION_TIMEOUT_MS, 45_000);

  // \times vs \cdot and nesting depth > 4
  assert.equal(latexToReadableMath('2 \\times 3 \\cdot 4'), '2 × 3 · 4');
  const deepFrac = '\\frac{1}{\\frac{1}{\\frac{1}{\\frac{1}{\\frac{1}{x}}}}}';
  assert.ok(!latexToReadableMath(deepFrac).includes('\\frac'), 'Deep nested \\frac should be converted');
  const deepSqrt = '\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{x}}}}}';
  assert.ok(!latexToReadableMath(deepSqrt).includes('\\sqrt'), 'Deep nested \\sqrt should be converted');

  // Personal lexicon: 4-char fuzzy match and unique first-letter substitution on 6+ char words
  const personal = new Set(['zoma', 'kardex']);
  assert.equal(applyPersonalLexiconCorrection('zomo', personal), 'zoma');
  assert.equal(applyPersonalLexiconCorrection('mardex', personal), 'kardex');

  // Diacritics: ö allowed, č still penalized
  assert.equal(hasSuspiciousNonItalianDiacritic('ö'), false);
  assert.equal(hasSuspiciousNonItalianDiacritic('č'), true);

  // Eraser capsule sampling handles fast long drags (>24 steps) without missing intersections
  const line = [pt(300, 0), pt(300, 200)];
  const split = splitStrokeByCapsule(line, 0, 100, 600, 100, 6);
  assert.equal(split.hit, true);
  assert.equal(split.segments.length, 2);

  // XOPP multi-layer page emits warning
  const multiLayerXml = `<?xml version="1.0" standalone="no"?>
<xournal creator="test" fileversion="4">
  <page width="595" height="842">
    <background type="solid" color="#ffffffff" style="plain"/>
    <layer><stroke tool="pen" color="#000000ff" width="2">10 10 20 20</stroke></layer>
    <layer><stroke tool="pen" color="#ff0000ff" width="2">30 30 40 40</stroke></layer>
  </page>
</xournal>`;
  const multiLayerGz = gzipSync(Buffer.from(multiLayerXml, 'utf8'));
  const importedMulti = importXoppGzip(new Uint8Array(multiLayerGz));
  assert.equal(importedMulti.pages.length, 1);
  assert.equal(importedMulti.pages[0].strokes.length, 2);
  assert.ok(importedMulti.warnings && importedMulti.warnings.length > 0);

  // Native pen pressure near 0.5 is NOT treated as synthetic
  const est = new VelocityPressureEstimator();
  const res = est.resolvePressure(0.5, 'pen', undefined, 10, 10, 0);
  assert.deepEqual(res, { pressure: 0.5, synthetic: false });
});

test('isCacheResponseLikelyValid rejects HTTP errors, HTML error pages, and truncated ONNX shards', () => {
  const dataUrl = 'https://huggingface.co/onnx-community/LFM2.5-VL-450M-ONNX/resolve/main/onnx/decoder_model_merged_q4.onnx_data';
  const graphUrl = 'https://huggingface.co/onnx-community/LFM2.5-VL-450M-ONNX/resolve/main/onnx/decoder_model_merged_q4.onnx';

  // Valid binary weight responses
  assert.equal(isCacheResponseLikelyValid(dataUrl, 200, 'application/octet-stream', '4096'), true);
  assert.equal(isCacheResponseLikelyValid(graphUrl, 200, 'application/octet-stream', '512'), true);
  assert.equal(isCacheResponseLikelyValid(dataUrl, 200, null, null), true);

  // Invalid status codes
  assert.equal(isCacheResponseLikelyValid(dataUrl, 404, 'application/octet-stream', '4096'), false);
  assert.equal(isCacheResponseLikelyValid(dataUrl, 500, 'application/octet-stream', '4096'), false);
  assert.equal(isCacheResponseLikelyValid(dataUrl, 302, null, null), false);

  // Captive portal / proxy HTML cached under a weight URL
  assert.equal(isCacheResponseLikelyValid(dataUrl, 200, 'text/html; charset=utf-8', '8192'), false);
  assert.equal(isCacheResponseLikelyValid(graphUrl, 200, 'text/html', '2048'), false);

  // Truncated/empty shards
  assert.equal(isCacheResponseLikelyValid(dataUrl, 200, 'application/octet-stream', '0'), false);
  assert.equal(isCacheResponseLikelyValid(dataUrl, 200, 'application/octet-stream', '256'), false);
  assert.equal(isCacheResponseLikelyValid(graphUrl, 200, 'application/octet-stream', '32'), false);
});

test('versioned ORT paths, per-model EOS token IDs, and scrubbed ORT diagnostic snippets', () => {
  // Version-stamped /ort/ URLs prevent pairing new .mjs loader with stale cached .wasm
  const gpuPaths = buildOrtWasmPaths('webgpu', '1.31.1', 'https://app.example.com/');
  assert.equal(
    gpuPaths.mjs,
    'https://app.example.com/ort/ort-wasm-simd-threaded.asyncify.mjs?v=1.31.1',
  );
  assert.equal(
    gpuPaths.wasm,
    'https://app.example.com/ort/ort-wasm-simd-threaded.asyncify.wasm?v=1.31.1',
  );
  const cpuPaths = buildOrtWasmPaths('wasm', '1.31.1', 'https://app.example.com');
  assert.equal(cpuPaths.mjs, 'https://app.example.com/ort/ort-wasm-simd-threaded.mjs?v=1.31.1');
  assert.equal(cpuPaths.wasm, 'https://app.example.com/ort/ort-wasm-simd-threaded.wasm?v=1.31.1');
  const gpuJspiPaths = buildOrtWasmPaths('webgpu', '1.31.1', 'https://app.example.com/', true);
  assert.equal(
    gpuJspiPaths.mjs,
    'https://app.example.com/ort/ort-wasm-simd-threaded.jspi.mjs?v=1.31.1',
  );
  assert.equal(
    gpuJspiPaths.wasm,
    'https://app.example.com/ort/ort-wasm-simd-threaded.jspi.wasm?v=1.31.1',
  );
  const cdnPaths = buildOrtWasmPaths('webgpu', '1.31.1', 'null');
  assert.equal(
    cdnPaths.wasm,
    'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.asyncify.wasm',
  );

  // Explicit EOS token IDs match generation_config.json for all local engines
  assert.deepEqual(getEngineEosTokenIds('lfm'), [7]);
  assert.deepEqual(getEngineEosTokenIds('qwen35'), [248046, 248044]);
  assert.deepEqual(getEngineEosTokenIds('lighton4b'), [248046, 248044]);
  assert.deepEqual(getEngineEosTokenIds('texteller'), [2]);

  // Scrubs internal paths & URLs while keeping actionable kernel/reason text
  const rawOrt =
    "Can't execute OrtRun: Failed to find kernel for GatherBlockQuantized at /mnt/vss/_work/onnxruntime/op.cc:42 from https://example.com/model";
  const scrubbed = formatOrtDiagnosticSnippet(rawOrt);
  assert.ok(scrubbed.includes('GatherBlockQuantized'));
  assert.ok(!scrubbed.includes('/mnt/'));
  assert.ok(!scrubbed.includes('https://'));
  assert.ok(formatOrtDiagnosticSnippet('x'.repeat(200), 60).length <= 60);
  assert.equal(formatOrtDiagnosticSnippet('   '), '');
});

test('live recognize status formatting, token stream counter, and watchdog decision logic', () => {
  // Phase + elapsed seconds formatting
  assert.equal(formatRecognizeStatusText('image', 0, 0, false), 'Elaborazione immagine…');
  assert.equal(formatRecognizeStatusText('processor', 0, 2, false), 'Preparazione input… 2s');
  assert.equal(formatRecognizeStatusText('generate', 0, 7, false), 'Codifica visione… 7s');
  assert.equal(formatRecognizeStatusText('generate', 0, 5, true), 'Codifica formula… 5s');
  assert.equal(formatRecognizeStatusText('generate', 6, 11, false), 'Generazione… 6 token 11s');
  assert.equal(formatRecognizeStatusText('generate', 4, 8, true), 'Formula… 4 token 8s');
  assert.equal(formatRecognizeStatusText('decode', 9, 12, false), 'Decodifica testo… 12s');

  // Streamer skips initial prompt put(all_input_ids) and counts only generated tokens
  const seen: number[] = [];
  const streamer = createTokenStreamCounter((n) => seen.push(n));
  streamer.put([[1n, 2n, 3n, 4n]]);
  assert.equal(streamer.getCount(), 0);
  assert.deepEqual(seen, []);
  streamer.put([[100n]]);
  streamer.put([[101n]]);
  streamer.put([[102n]]);
  streamer.end();
  assert.equal(streamer.getCount(), 3);
  assert.deepEqual(seen, [1, 2, 3]);

  // Watchdog only terminates a worker that fails ping with no remaining active waiters
  assert.equal(shouldTerminateUnresponsiveWorker(true, false), false);
  assert.equal(shouldTerminateUnresponsiveWorker(true, true), false);
  assert.equal(shouldTerminateUnresponsiveWorker(false, true), false);
  assert.equal(shouldTerminateUnresponsiveWorker(false, false), true);
});

test('detectDegenerateTokenLoop catches NaN collapses and short repeating cycles without false positives', () => {
  // Normal sequences & short repeated chars never trigger
  assert.equal(detectDegenerateTokenLoop([1n, 2n, 3n, 4n, 5n]), null);
  assert.equal(detectDegenerateTokenLoop(Array(8).fill(7n)), null);
  assert.equal(detectDegenerateTokenLoop([1n, 2n, 1n, 2n, 1n, 2n]), null);

  // Single token repeated >= 12 times (e.g. NaN argmax -> token 0 or "!!!!!!!!!!!!")
  assert.deepEqual(detectDegenerateTokenLoop(Array(12).fill(0n)), {
    patternLength: 1,
    tokenCount: 12,
  });

  // 3-token cycle repeated 4 times consecutively
  const cycle = [10n, 20n, 30n];
  assert.deepEqual(detectDegenerateTokenLoop([...cycle, ...cycle, ...cycle, ...cycle]), {
    patternLength: 3,
    tokenCount: 12,
  });

  // Streamer callback fires once when loop starts
  const loops: Array<{ patternLength: number; tokenCount: number }> = [];
  const streamer = createTokenStreamCounter(
    () => {},
    (info) => loops.push(info),
  );
  streamer.put([[1n, 2n, 3n]]); // prompt skipped
  for (let i = 0; i < 15; i++) {
    streamer.put([[42n]]);
  }
  assert.equal(loops.length, 1);
  assert.deepEqual(loops[0], { patternLength: 1, tokenCount: 12 });
});

test('mergeEosTokenIds unions explicit and metadata stop tokens safely', () => {
  assert.deepEqual(
    mergeEosTokenIds('lfm', [7, 8], 9n, -1, null, 'bad', 10),
    [7, 8, 9, 10],
  );
  assert.deepEqual(mergeEosTokenIds('texteller', undefined, 3), [2, 3]);
  assert.deepEqual(mergeEosTokenIds('lighton4b', [248046, 0]), [248046, 248044, 0]);
});

test('applyGeneratedOnlyLoopGuard skips prompt/EOS, breaks loops, and detects NaN logits immediately', () => {
  const eos = new Set([9, 10]);

  // NaN at index 0 triggers immediate nanDetected (GreedySampler would silently pick token 0)
  const nanLogits = new Float32Array([Number.NaN, 1.0, 2.0, 3.0]);
  assert.equal(
    applyGeneratedOnlyLoopGuard([1n, 2n], nanLogits, { promptLength: 2, eosTokenIds: eos }).nanDetected,
    true,
  );

  // All -Infinity logits also trigger nanDetected
  const infLogits = new Float32Array([-Infinity, -Infinity, -Infinity]);
  assert.equal(
    applyGeneratedOnlyLoopGuard([1n], infLogits, { promptLength: 1, eosTokenIds: eos }).nanDetected,
    true,
  );

  // Prompt tokens & EOS tokens are NEVER penalized
  const cleanLogits = new Float32Array([1, 4, 2, -2, 5, 1, 1, 1, 1, 3, 2]);
  const res1 = applyGeneratedOnlyLoopGuard(
    [1n, 1n, 1n, 9n, 9n, 9n, 4n, 4n, 3n, 3n, 3n],
    cleanLogits,
    { promptLength: 6, eosTokenIds: eos, repeatPenalty: 1.1, minCountForPenalty: 2, noRepeatNgramSize: 4 },
  );
  assert.equal(res1.nanDetected, false);
  assert.equal(cleanLogits[1], 4); // prompt-only token untouched
  assert.equal(cleanLogits[9], 3); // EOS untouched
  assert.ok(cleanLogits[4] < 5); // repeated positive generated token attenuated
  assert.ok(cleanLogits[3] < -2); // repeated negative generated token pushed lower

  // Repeated generated 4-gram blocks next repeated token (unless it is EOS)
  const ngramLogits = new Float32Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  applyGeneratedOnlyLoopGuard(
    [100n, 1n, 2n, 3n, 4n, 1n, 2n, 3n],
    ngramLogits,
    { promptLength: 1, eosTokenIds: eos, repeatPenalty: 1.0, noRepeatNgramSize: 4 },
  );
  assert.ok(ngramLogits[4] < 0 && Number.isFinite(ngramLogits[4]));
  assert.equal(ngramLogits[4], -2);

  const eosNgramLogits = new Float32Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  applyGeneratedOnlyLoopGuard(
    [100n, 1n, 2n, 3n, 9n, 1n, 2n, 3n],
    eosNgramLogits,
    { promptLength: 1, eosTokenIds: eos, repeatPenalty: 1.0, noRepeatNgramSize: 4 },
  );
  assert.equal(eosNgramLogits[9], 9); // EOS never banned by no-repeat n-gram
});

test('detectDegenerateTokenLoop catches longer 9-20 token repeating phrase/LaTeX cycles', () => {
  const longCycle = [101n, 102n, 103n, 104n, 105n, 106n, 107n, 108n, 109n, 110n];
  assert.equal(detectDegenerateTokenLoop([...longCycle, ...longCycle]), null);
  assert.deepEqual(detectDegenerateTokenLoop([...longCycle, ...longCycle, ...longCycle]), {
    patternLength: 10,
    tokenCount: 30,
  });
});

test('normalizeImageProcessorConfig restores missing do_normalize without overriding explicit flags', () => {
  const lfmProcessor = {
    do_normalize: undefined as boolean | undefined,
    do_rescale: true,
    do_convert_rgb: true,
    resample: 2,
    image_mean: [0.5, 0.5, 0.5],
    image_std: [0.5, 0.5, 0.5],
    config: { do_rescale: true },
  };
  assert.deepEqual(normalizeImageProcessorConfig(lfmProcessor, 'lfm'), {
    patchedNormalize: true,
    patchedResample: false,
  });
  assert.equal(lfmProcessor.do_normalize, true);
  assert.equal(lfmProcessor.resample, 2);

  // Never overrides explicit do_normalize: false or explicit config.resample: 2
  const explicitProcessor = {
    do_normalize: false,
    resample: 2,
    image_mean: [0.5, 0.5, 0.5],
    image_std: [0.5, 0.5, 0.5],
    config: { do_normalize: false, resample: 2 },
  };
  assert.deepEqual(normalizeImageProcessorConfig(explicitProcessor, 'texteller'), {
    patchedNormalize: false,
    patchedResample: false,
  });
  assert.equal(explicitProcessor.do_normalize, false);
  assert.equal(explicitProcessor.resample, 2);

  // Safely handles null/undefined or missing mean/std
  assert.deepEqual(normalizeImageProcessorConfig(null, 'lighton4b'), {
    patchedNormalize: false,
    patchedResample: false,
  });
  // Grayscale (1-channel) TexTeller 3 processor must NOT get do_convert_rgb forced to true
  const grayProcessor: {
    do_normalize?: boolean;
    do_convert_rgb?: boolean;
    image_mean: number[];
    image_std: number[];
    config: Record<string, unknown>;
  } = {
    do_normalize: undefined,
    do_convert_rgb: undefined,
    image_mean: [0.5],
    image_std: [0.5],
    config: {},
  };
  assert.deepEqual(normalizeImageProcessorConfig(grayProcessor, 'texteller'), {
    patchedNormalize: true,
    patchedResample: false,
  });
  assert.equal(grayProcessor.do_convert_rgb, undefined);
  const noStats = { do_normalize: undefined as boolean | undefined, config: {} };
  assert.deepEqual(normalizeImageProcessorConfig(noStats, 'lighton4b'), {
    patchedNormalize: false,
    patchedResample: false,
  });
  assert.equal(noStats.do_normalize, undefined);

  // Transformers.js ImageProcessor extends Callable (typeof === 'function')
  const callableProcessor = Object.assign(() => {}, {
    do_normalize: undefined as boolean | undefined,
    resample: 2,
    image_mean: [0.5, 0.5, 0.5],
    image_std: [0.5, 0.5, 0.5],
    config: {},
  });
  assert.deepEqual(normalizeImageProcessorConfig(callableProcessor, 'lighton4b'), {
    patchedNormalize: true,
    patchedResample: false,
  });
  assert.equal(callableProcessor.do_normalize, true);
});

test('local OCR protocol helpers: direct base64 decode, internal unload guard, and not-ready detection', () => {
  // Valid PNG base64 data URL decodes directly without fetch()
  const tinyPngB64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const decoded = decodeBase64DataUrl(`data:image/png;base64,${tinyPngB64}`);
  assert.ok(decoded !== null);
  assert.equal(decoded.mimeType, 'image/png');
  assert.deepEqual(Array.from(decoded.bytes.slice(0, 4)), [0x89, 0x50, 0x4e, 0x47]);

  // Rejects non-image, non-base64, empty, and malformed payloads
  assert.equal(decodeBase64DataUrl('https://example.com/a.png'), null);
  assert.equal(decodeBase64DataUrl('data:text/plain;base64,SGVsbG8='), null);
  assert.equal(decodeBase64DataUrl('data:image/png,raw'), null);
  assert.equal(decodeBase64DataUrl('data:image/png;base64,'), null);
  assert.equal(decodeBase64DataUrl('data:image/png;base64,!!!invalid!!!'), null);

  // Internal eviction applies when emitted by the active worker slot, ignores stale old worker
  assert.equal(shouldApplyInternalUnload('webgpu', 'webgpu'), true);
  assert.equal(shouldApplyInternalUnload('wasm', 'wasm'), true);
  assert.equal(shouldApplyInternalUnload(undefined, 'webgpu'), true);
  assert.equal(shouldApplyInternalUnload('wasm', 'webgpu'), false);
  assert.equal(shouldApplyInternalUnload('webgpu', 'wasm'), false);

  // Detects Italian not-ready errors from worker/client regardless of engine label or casing
  assert.equal(isEngineNotReadyError('Qwen3.5 0.8B non è ancora pronto.'), true);
  assert.equal(isEngineNotReadyError('LFM2.5-VL NON È ANCORA PRONTO.'), true);
  assert.equal(isEngineNotReadyError('Timeout riconoscimento locale (TexTeller 3).'), false);
});

function makeSyntheticInkImage(width: number, height: number): OcrPixelImage {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const x0 = Math.floor(width * 0.25);
  const x1 = Math.floor(width * 0.75);
  const y0 = Math.floor(height * 0.4);
  const y1 = Math.floor(height * 0.6);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      data[i] = 17;
      data[i + 1] = 17;
      data[i + 2] = 17;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

test('visionEncode validates pixel buffers, builds exact LFM/LightOnOCR-3/TexTeller tensors, and strips orphan </think>', () => {
  // Blank white canvas rejected cleanly before wasting model inference
  const blank: OcrPixelImage = {
    width: 64,
    height: 64,
    data: new Uint8ClampedArray(64 * 64 * 4).fill(255),
  };
  assert.equal(validatePixelImage(blank).valid, false);
  assert.throws(() => encodeVisionInputs('lfm', blank));
  assert.throws(() => encodeVisionInputs('qwen35', blank));
  assert.throws(() => encodeVisionInputs('lighton4b', blank));

  // Malformed buffer rejected
  assert.equal(
    validatePixelImage({ width: 32, height: 32, data: new Uint8ClampedArray(10) }).valid,
    false,
  );

  // Valid synthetic ink image
  const img = makeSyntheticInkImage(320, 224);
  assert.equal(validatePixelImage(img).valid, true);

  // Pure-JS alpha compositing onto white paper
  const translucent: OcrPixelImage = {
    width: 2,
    height: 1,
    data: new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 255]),
  };
  const rgb = resizeRgbaToRgb(translucent, 2, 1);
  assert.deepEqual(Array.from(rgb), [255, 255, 255, 0, 0, 0]);

  // LFM2.5-VL dynamic active patches, mask, and spatial_shapes
  const lfm = encodeVisionInputs('lfm', img);
  assert.equal(lfm.kind, 'lfm');
  const ph = Number(lfm.spatialShapes[0]);
  const pw = Number(lfm.spatialShapes[1]);
  const activePatches = Math.min(LFM_VISION_SPEC.maxNumPatches, ph * pw);
  assert.ok(activePatches < LFM_VISION_SPEC.maxNumPatches);
  assert.deepEqual(lfm.pixelDims, [1, activePatches, 768]);
  assert.deepEqual(lfm.pixelAttentionMaskDims, [1, activePatches]);
  assert.deepEqual(lfm.spatialShapesDims, [1, 2]);
  assert.equal(hasNonFiniteValues(lfm.pixelValues), false);
  assert.equal(lfm.pixelAttentionMask[0], 1n);
  assert.equal(lfm.pixelAttentionMask[activePatches - 1], 1n);
  assert.equal(lfm.numImageTokens, (ph / 2) * (pw / 2));
  assert.equal(
    expandImagePlaceholderTokens('lfm', 'user <image> text', 4),
    `user ${LFM_VISION_SPEC.imageStartToken}${LFM_VISION_SPEC.imageToken.repeat(4)}${LFM_VISION_SPEC.imageEndToken} text`,
  );

  // Qwen3.5-2B & LightOnOCR-3 4B temporal patches, image_grid_thw, and <|image_pad|> expansion
  const qLayout = computeVisionCanvasLayout(300, 100, 'qwen35');
  assert.equal(qLayout.outW % QWEN35_VISION_SPEC.factor, 0);
  assert.equal(qLayout.outH % QWEN35_VISION_SPEC.factor, 0);
  const q = encodeVisionInputs('qwen35', img);
  assert.equal(q.kind, 'qwen35');
  assert.equal(q.width % 32, 0);
  assert.equal(q.height % 32, 0);
  const qGh = Number(q.imageGridThw[1]);
  const qGw = Number(q.imageGridThw[2]);
  assert.equal(q.imageGridThw[0], 1n);
  assert.equal(qGh, q.height / 16);
  assert.equal(qGw, q.width / 16);
  assert.deepEqual(q.pixelDims, [qGh * qGw, 1536]);
  assert.deepEqual(q.imageGridThwDims, [1, 3]);
  assert.equal(q.numImageTokens, (qGh * qGw) / 4);
  assert.equal(hasNonFiniteValues(q.pixelValues), false);
  assert.equal(
    expandImagePlaceholderTokens('qwen35', 'user<|vision_start|><|image_pad|><|vision_end|>', 3),
    'user<|vision_start|><|image_pad|><|image_pad|><|image_pad|><|vision_end|>',
  );

  // TexTeller 3 single-channel 448x448 letterbox & normalization
  const ttLayout = computeVisionCanvasLayout(600, 120, 'texteller');
  assert.equal(ttLayout.outW, TEXTELLER_VISION_SPEC.size);
  assert.equal(ttLayout.outH, TEXTELLER_VISION_SPEC.size);
  assert.ok(ttLayout.offsetY > ttLayout.offsetX); // wide formula centered vertically
  const tt = encodeVisionInputs('texteller', img);
  assert.equal(tt.kind, 'texteller');
  assert.deepEqual(tt.pixelDims, [1, 1, 448, 448]);
  assert.equal(hasNonFiniteValues(tt.pixelValues), false);
  const expectedWhite = (1.0 - TEXTELLER_VISION_SPEC.mean) / TEXTELLER_VISION_SPEC.std;
  assert.ok(Math.abs(tt.pixelValues[0] - expectedWhite) < 1e-4);

  // Orphan </think> tag emitted by Qwen3.5 with enable_thinking=false is stripped cleanly
  assert.equal(cleanLocalModelOutput('HI\n</think>\n\nHI', false), 'HI');
  assert.equal(cleanLocalModelOutput('Ciao</think>', false), 'Ciao');
  assert.equal(describeEmptyOcrResult('</think>'), 'output vuoto dal modello');
});

test('experimental Linux desktop WebGPU defaults safely to CPU while preserving explicit user choice', () => {
  const linuxChromeUa =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
  const winChromeUa =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
  const macChromeUa =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
  const androidUa =
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36';
  const crosUa =
    'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';

  assert.equal(isExperimentalWebGpuPlatform(linuxChromeUa, 'Linux'), true);
  assert.equal(isExperimentalWebGpuPlatform(winChromeUa, 'Windows'), false);
  assert.equal(isExperimentalWebGpuPlatform(macChromeUa, 'macOS'), false);
  assert.equal(isExperimentalWebGpuPlatform(androidUa, 'Android'), false);
  assert.equal(isExperimentalWebGpuPlatform(crosUa, 'Chrome OS'), false);
  assert.equal(isExperimentalWebGpuPlatform('', ''), false);

  // Unset defaults to CPU only on desktop Linux
  assert.equal(resolveDefaultPreferCpu(null, linuxChromeUa, 'Linux'), true);
  assert.equal(resolveDefaultPreferCpu(undefined, winChromeUa, 'Windows'), false);
  assert.equal(resolveDefaultPreferCpu(null, macChromeUa, 'macOS'), false);

  // Explicit user toggles always win on every platform
  assert.equal(resolveDefaultPreferCpu('0', linuxChromeUa, 'Linux'), false);
  assert.equal(resolveDefaultPreferCpu('1', winChromeUa, 'Windows'), true);
  assert.equal(resolveDefaultPreferCpu('1', linuxChromeUa, 'Linux'), true);
});

test('qwen35 and lighton4b validate 7-shard caches, EOS tokens, vision patches, and placeholder expansion', () => {
  assert.deepEqual(getEngineEosTokenIds('qwen35'), [248046, 248044]);
  assert.deepEqual(getEngineEosTokenIds('lighton4b'), [248046, 248044]);

  const base = 'https://huggingface.co/tpendragon/LightOnOCR-3-4B-ONNX/resolve/main/onnx/';
  const sixFiles = [
    `${base}vision_encoder_q4.onnx`,
    `${base}vision_encoder_q4.onnx_data`,
    `${base}embed_tokens_q4.onnx`,
    `${base}embed_tokens_q4.onnx_data`,
    `${base}decoder_model_merged_q4.onnx`,
    `${base}decoder_model_merged_q4.onnx_data`,
  ];
  assert.equal(isModelDtypeCachedComplete(sixFiles, 'lighton4b', 'q4'), false);
  const sevenFiles = [...sixFiles, `${base}decoder_model_merged_q4.onnx_data_1`];
  assert.equal(isModelDtypeCachedComplete(sevenFiles, 'lighton4b', 'q4'), true);

  const w = 128;
  const h = 64;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let x = 20; x < 100; x++) {
    const idx = (32 * w + x) * 4;
    rgba[idx] = 0;
    rgba[idx + 1] = 0;
    rgba[idx + 2] = 0;
  }
  const img = { width: w, height: h, data: rgba };

  for (const engineId of ['qwen35', 'lighton4b'] as const) {
    const layout = computeVisionCanvasLayout(300, 90, engineId);
    assert.equal(layout.patchGrid, 32);
    assert.equal(layout.outW % 32, 0);
    assert.equal(layout.outH % 32, 0);

    const enc = encodeVisionInputs(engineId, img);
    assert.equal(enc.kind, engineId);
    if (enc.kind === 'qwen35' || enc.kind === 'lighton4b') {
      assert.equal(enc.pixelDims[1], 1536);
      assert.deepEqual(enc.imageGridThwDims, [1, 3]);
      assert.equal(hasNonFiniteValues(enc.pixelValues), false);
      assert.ok(enc.numImageTokens >= 64);

      const prompt = '<|vision_start|><|image_pad|><|vision_end|>';
      const expanded = expandImagePlaceholderTokens(engineId, prompt, enc.numImageTokens);
      assert.equal(
        expanded,
        `<|vision_start|>${'<|image_pad|>'.repeat(enc.numImageTokens)}<|vision_end|>`,
      );
      assert.throws(() => expandImagePlaceholderTokens(engineId, 'no token', 4));
    }
  }
});

test('vision encoder caps image tokens on WASM, honors prevalidated inkRatio, and handles opaque/alpha bilinear resize', () => {
  // Wide stroke image triggers >64 image tokens on WebGPU but stays capped at 64 on CPU WASM
  const w = 640;
  const h = 160;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let x = 20; x < 620; x++) {
    for (let y = 76; y < 84; y++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 17;
      rgba[idx + 1] = 17;
      rgba[idx + 2] = 17;
    }
  }
  const img = { width: w, height: h, data: rgba };

  const qGpu = encodeVisionInputs('qwen35', img, { device: 'webgpu' });
  const qCpu = encodeVisionInputs('qwen35', img, { device: 'wasm' });
  assert.equal(qGpu.kind, 'qwen35');
  assert.equal(qCpu.kind, 'qwen35');
  if (qGpu.kind === 'qwen35' && qCpu.kind === 'qwen35') {
    assert.ok(qGpu.numImageTokens > 64);
    assert.ok(qCpu.numImageTokens <= 128);
  }

  // Standard aspect ratio remains strictly capped at 64 image tokens on CPU WASM
  const normW = 320;
  const normH = 160;
  const normRgba = new Uint8ClampedArray(normW * normH * 4).fill(255);
  for (let x = 20; x < 300; x++) {
    for (let y = 76; y < 84; y++) {
      const idx = (y * normW + x) * 4;
      normRgba[idx] = 17;
      normRgba[idx + 1] = 17;
      normRgba[idx + 2] = 17;
    }
  }
  const qCpuNorm = encodeVisionInputs('qwen35', { width: normW, height: normH, data: normRgba }, { device: 'wasm' });
  assert.equal(qCpuNorm.kind, 'qwen35');
  if (qCpuNorm.kind === 'qwen35') {
    assert.ok(qCpuNorm.numImageTokens > 0 && qCpuNorm.numImageTokens <= 64);
  }

  const qCpuLayout = computeVisionCanvasLayout(600, 120, 'qwen35', 1024, 384, 'wasm');
  assert.ok(qCpuLayout.outW * qCpuLayout.outH <= 128 * 32 * 32);
  assert.ok(qCpuLayout.offsetX >= 0 && qCpuLayout.offsetY >= 0);
  const lCpuLayout = computeVisionCanvasLayout(600, 120, 'lfm', 1024, 384, 'wasm');
  assert.ok(lCpuLayout.outW * lCpuLayout.outH <= 96 * 32 * 32);
  assert.ok(lCpuLayout.offsetX >= 0 && lCpuLayout.offsetY >= 0);
  assert.ok(lCpuLayout.offsetX * 2 + 600 * lCpuLayout.scale <= lCpuLayout.outW + 0.5);

  const lGpu = encodeVisionInputs('lfm', img, { device: 'webgpu' });
  const lCpu = encodeVisionInputs('lfm', img, { device: 'wasm' });
  assert.equal(lGpu.kind, 'lfm');
  assert.equal(lCpu.kind, 'lfm');
  if (lGpu.kind === 'lfm' && lCpu.kind === 'lfm') {
    assert.ok(lGpu.numImageTokens >= lCpu.numImageTokens);
    assert.ok(lCpu.numImageTokens <= 96);
  }

  // Prevalidated inkRatio skips full-buffer validation (even on a white buffer when caller already validated)
  const whiteTiny = { width: 32, height: 32, data: new Uint8ClampedArray(32 * 32 * 4).fill(255) };
  assert.throws(() => encodeVisionInputs('lfm', whiteTiny));
  const bypassed = encodeVisionInputs('lfm', whiteTiny, { prevalidatedInkRatio: 0.05 });
  assert.equal(bypassed.inkRatio, 0.05);

  // Bilinear resize handles opaque fast path and semi-transparent alpha compositing accurately
  const opaqueSrc = {
    width: 4,
    height: 2,
    data: new Uint8ClampedArray([
      0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255,
      0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255,
    ]),
  };
  const opaqueOut = resizeRgbaToRgb(opaqueSrc, 2, 1);
  assert.equal(opaqueOut.length, 6);
  assert.ok(opaqueOut[0] >= 100 && opaqueOut[0] <= 155);

  const alphaSrc = {
    width: 2,
    height: 2,
    data: new Uint8ClampedArray([
      0, 0, 0, 128, 0, 0, 0, 128,
      0, 0, 0, 128, 0, 0, 0, 128,
    ]),
  };
  const alphaOut = resizeRgbaToRgb(alphaSrc, 1, 1);
  assert.ok(Math.abs(alphaOut[0] - 127) <= 1);
  assert.ok(Math.abs(alphaOut[1] - 127) <= 1);
  assert.ok(Math.abs(alphaOut[2] - 127) <= 1);

  // Loop guard exits cleanly on first generated token without altering valid logits
  const logits = new Float32Array([1.0, 2.0, 3.0, 4.0]);
  const res = applyGeneratedOnlyLoopGuard([10n, 1n], logits, {
    promptLength: 1,
    eosTokenIds: new Set([0]),
    minCountForPenalty: 2,
    noRepeatNgramSize: 4,
  });
  assert.equal(res.nanDetected, false);
  assert.deepEqual(Array.from(logits), [1.0, 2.0, 3.0, 4.0]);
});

test('recognition trigger modes parse safely and stretch settle delay for long_pause on heavy engines', () => {
  assert.equal(parseRecognitionTriggerMode('auto'), 'auto');
  assert.equal(parseRecognitionTriggerMode('long_pause'), 'long_pause');
  assert.equal(parseRecognitionTriggerMode('manual'), 'manual');
  assert.equal(parseRecognitionTriggerMode('invalid'), 'auto');
  assert.equal(parseRecognitionTriggerMode(null), 'auto');

  assert.equal(isHeavyRecognitionEngine('qwen35'), true);
  assert.equal(isHeavyRecognitionEngine('lighton4b'), true);
  assert.equal(isHeavyRecognitionEngine('lfm'), false);
  assert.equal(isHeavyRecognitionEngine('texteller'), false);
  assert.equal(isHeavyRecognitionEngine('auto'), false);

  assert.equal(resolveEffectiveSettleDelayMs(900, 'auto', 'qwen35'), 900);
  assert.equal(resolveEffectiveSettleDelayMs(200, 'auto', 'lfm'), 500);
  assert.equal(resolveEffectiveSettleDelayMs(Number.NaN, 'auto', 'lfm'), 1000);
  assert.equal(resolveEffectiveSettleDelayMs(900, 'long_pause', 'lfm'), 2000);
  assert.equal(resolveEffectiveSettleDelayMs(900, 'long_pause', 'qwen35'), 2600);
  assert.equal(resolveEffectiveSettleDelayMs(900, 'long_pause', 'lighton4b'), 2600);
  assert.equal(resolveEffectiveSettleDelayMs(3200, 'long_pause', 'qwen35'), 3200);
  assert.equal(resolveEffectiveSettleDelayMs(900, 'manual', 'lighton4b'), 900);
});

test('latexToReadableMath preserves binomials, accents, and standard math functions', () => {
  assert.equal(latexToReadableMath('\\binom{n}{k}'), 'C(n, k)');
  assert.equal(latexToReadableMath('\\sin(x) + \\cos(x)'), 'sin(x) + cos(x)');
  assert.equal(latexToReadableMath('\\lim_{x} \\ln(x)'), 'lim_x ln(x)');
  assert.equal(latexToReadableMath('\\vec{v}'), 'v\u20D7');
  assert.equal(latexToReadableMath('\\bar{x}'), 'x\u0304');
  assert.equal(latexToReadableMath('\\hat{y}'), 'y\u0302');
});

test('estimateDynamicMaxNewTokens scales with stroke count and aspect ratio while respecting engine caps', () => {
  const shortLfm = estimateDynamicMaxNewTokens('lfm', 1, 1.0);
  const longLfm = estimateDynamicMaxNewTokens('lfm', 30, 8.0);
  assert.ok(shortLfm >= 20 && shortLfm < 40, `Expected tight budget for 1 stroke, got ${shortLfm}`);
  assert.equal(longLfm, 96);

  const shortMath = estimateDynamicMaxNewTokens('texteller', 1, 1.0);
  const longMath = estimateDynamicMaxNewTokens('texteller', 20, 4.0);
  assert.ok(shortMath >= 40 && shortMath < 64, `Expected compact math budget, got ${shortMath}`);
  assert.equal(longMath, 128);
});

test('computeStrokeClusterSignature is deterministic and sensitive to geometry, count, engine, and language', () => {
  const wordA = [
    { points: [{ x: 10, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 50 }] },
    { points: [{ x: 60, y: 20 }, { x: 60, y: 50 }] },
  ];
  const wordAShifted = [
    { points: [{ x: 110, y: 220 }, { x: 140, y: 220 }, { x: 140, y: 250 }] },
    { points: [{ x: 160, y: 220 }, { x: 160, y: 250 }] },
  ];
  const wordB = [
    { points: [{ x: 10, y: 20 }, { x: 120, y: 50 }] },
  ];
  assert.equal(
    computeStrokeClusterSignature('lfm', 'it', wordA),
    computeStrokeClusterSignature('lfm', 'it', wordAShifted),
  );
  assert.notEqual(
    computeStrokeClusterSignature('lfm', 'it', wordA),
    computeStrokeClusterSignature('lfm', 'en', wordA),
  );
  assert.notEqual(
    computeStrokeClusterSignature('lfm', 'it', wordA),
    computeStrokeClusterSignature('qwen35', 'it', wordA),
  );
  assert.notEqual(
    computeStrokeClusterSignature('lfm', 'it', wordA),
    computeStrokeClusterSignature('lfm', 'it', wordB),
  );
});

test('hasErraticMixedCase accepts common scientific units and chemical formulas', () => {
  for (const unit of ['kHz', 'MHz', 'GHz', 'dBm', 'mAh', 'kWh', 'NaCl', 'pH', 'mRNA', 'kPa', 'GiB']) {
    assert.equal(hasErraticMixedCase(unit), false, `Should allow scientific token ${unit}`);
  }
  assert.equal(hasErraticMixedCase('cIaO'), true);
});

test('HistoryStack caps undo entries at MAX_HISTORY_ACTIONS', async () => {
  const { HistoryStack, MAX_HISTORY_ACTIONS } = await import('./history');
  const h = new HistoryStack();
  for (let i = 0; i < MAX_HISTORY_ACTIONS + 25; i++) {
    h.push({ type: 'delete_strokes', ids: [i] });
  }
  assert.equal(h.counts().undo, MAX_HISTORY_ACTIONS);
  const newest = h.popUndo();
  assert.deepEqual(newest, { type: 'delete_strokes', ids: [MAX_HISTORY_ACTIONS + 24] });
});

test('shouldProbeWebGpuOnPlatform and resolveDefaultPreferCpu honor live probe while keeping explicit overrides', async () => {
  const { shouldProbeWebGpuOnPlatform } = await import('./recognitionEngines');
  const linuxUa = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36';
  assert.equal(shouldProbeWebGpuOnPlatform(null, linuxUa, 'Linux x86_64'), true);
  assert.equal(shouldProbeWebGpuOnPlatform('1', linuxUa, 'Linux x86_64'), false);
  assert.equal(shouldProbeWebGpuOnPlatform('0', linuxUa, 'Linux x86_64'), false);
  assert.equal(resolveDefaultPreferCpu(null, linuxUa, 'Linux x86_64', 'gpu'), false);
  assert.equal(resolveDefaultPreferCpu(null, linuxUa, 'Linux x86_64', 'cpu'), true);
  assert.equal(resolveDefaultPreferCpu('1', linuxUa, 'Linux x86_64', 'gpu'), true);
  assert.equal(resolveDefaultPreferCpu('0', linuxUa, 'Linux x86_64', 'cpu'), false);
});

test('planHorizontalOcrChunks splits wide WASM rows with overlap while keeping short words and TexTeller intact', async () => {
  const { planHorizontalOcrChunks, stitchOverlappingOcrChunks } = await import('./visionEncode');
  const wideLine = Array.from({ length: 12 }, (_, idx) => ({
    points: [
      { x: idx * 110, y: 10 },
      { x: idx * 110 + 70, y: 60 },
    ],
  }));
  const wasmChunks = planHorizontalOcrChunks(wideLine, 'lfm', 'wasm');
  assert.ok(wasmChunks.length >= 2, `Expected split on wide WASM row, got ${wasmChunks.length}`);
  // Formulas must never split horizontally
  assert.equal(planHorizontalOcrChunks(wideLine, 'texteller', 'wasm').length, 1);
  // Short word stays in a single pass
  const shortWord = wideLine.slice(0, 2);
  assert.equal(planHorizontalOcrChunks(shortWord, 'lfm', 'wasm').length, 1);

  assert.equal(
    stitchOverlappingOcrChunks(['Perché è una prova', 'una prova molto chiara', 'molto chiara oggi']),
    'Perché è una prova molto chiara oggi',
  );
  assert.equal(
    stitchOverlappingOcrChunks(['Ciao mondo', 'Caffè caldo']),
    'Ciao mondo Caffè caldo',
  );
});

test('groupClustersIntoOcrRows merges same-line non-math clusters left-to-right and isolates math/other lines', async () => {
  const { groupClustersIntoOcrRows } = await import('./geometry');
  const rows = groupClustersIntoOcrRows([
    { clusterId: 2, bounds: [220, 100, 310, 142] as [number, number, number, number] },
    { clusterId: 1, bounds: [40, 102, 160, 144] as [number, number, number, number] },
    { clusterId: 3, bounds: [42, 240, 180, 285] as [number, number, number, number] },
    { clusterId: 4, bounds: [360, 98, 460, 150] as [number, number, number, number], isMath: true },
  ]);
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows[0].map((r) => r.clusterId),
    [1, 2],
  );
  assert.deepEqual(
    rows[1].map((r) => r.clusterId),
    [3],
  );
  assert.deepEqual(
    rows[2].map((r) => r.clusterId),
    [4],
  );
});

test('computeBandLogitPenalty keeps lowercase guard below 1.18 and smooths oversized capitals above 1.96', async () => {
  const { computeBandLogitPenalty } = await import('./localRecognizer');
  assert.equal(computeBandLogitPenalty(1, 1.5, 0, 1.5), 0);
  assert.equal(computeBandLogitPenalty(1, 1.17, 0, 1.17), 3.5);
  assert.ok(computeBandLogitPenalty(1, 2.2, 0, 2.2) > 0);
  assert.ok(computeBandLogitPenalty(1, 4.0, 0, 4.0) <= 1.6);
  assert.ok(computeBandLogitPenalty(2, 2.5, 0, 2.5) <= 1.8);
  assert.equal(computeBandLogitPenalty(0, 5.0, 5.0, 5.0), 0);
});

test('parseColorToRgb handles hex3, hex6, rgb, rgba, and fallback cleanly', async () => {
  const { parseColorToRgb } = await import('./exportMedia');
  assert.deepEqual(parseColorToRgb('#fff'), [255, 255, 255]);
  assert.deepEqual(parseColorToRgb('#1a2b3c'), [0x1a, 0x2b, 0x3c]);
  assert.deepEqual(parseColorToRgb('rgb(12, 34, 56)'), [12, 34, 56]);
  assert.deepEqual(parseColorToRgb('rgba(200, 100, 50, 0.4)'), [200, 100, 50]);
  assert.deepEqual(parseColorToRgb('invalid-color', [9, 8, 7]), [9, 8, 7]);
});

test('SelectiveSaveCache tracks per-page smartNotes alongside strokes and backgrounds', async () => {
  const { createSelectiveSaveCache, seedSelectiveSaveCache, invalidateSelectiveSaveCache } =
    await import('./storageDb');
  const cache = createSelectiveSaveCache();
  const notes = [
    {
      id: 1,
      clusterId: 10,
      text: 'Ciao',
      x: 0,
      y: 0,
      fontSize: 32,
      maxWidth: 200,
      angleRad: 0,
      color: '#111827',
      sourceStrokeIds: [],
      isMath: false,
    },
  ];
  seedSelectiveSaveCache(cache, [
    {
      id: 'nb1',
      title: 'Test',
      updatedAt: 1,
      background: 'paper',
      mode: 'calligraphy',
      strength: 'strong',
      noteStyle: 'caveat',
      showOriginalInk: false,
      pages: [
        { id: 'p1', title: 'P1', strokes: [], smartNotes: notes },
      ],
    },
  ]);
  assert.equal(cache.pageIds.has('p1'), true);
  assert.equal(cache.notesByPageId.get('p1'), notes);
  invalidateSelectiveSaveCache(cache);
  assert.equal(cache.notesByPageId.size, 0);
});

test('PP-OCRv5 vocab builder and CTC greedy decoder handle blanks, repeats, spaces, and Italian accents', () => {
  const vocab = buildPpOcrVocab('c\na\nf\nè\n');
  assert.deepEqual(vocab, ['<blank>', 'c', 'a', 'f', 'è', ' ']);

  const C = vocab.length; // 6
  // Emit sequence: c, c, <blank>, a, f, <blank>, f, è, ' ', a -> "caffè a"
  const steps = [
    { idx: 1, p: 0.9 }, // c
    { idx: 1, p: 0.8 }, // c (collapsed)
    { idx: 0, p: 0.99 }, // blank
    { idx: 2, p: 0.95 }, // a
    { idx: 3, p: 0.9 }, // f
    { idx: 0, p: 0.99 }, // blank separates double f
    { idx: 3, p: 0.85 }, // f
    { idx: 4, p: 0.92 }, // è
    { idx: 5, p: 0.88 }, // ' '
    { idx: 2, p: 0.9 }, // a
  ];
  const probs = new Float32Array(steps.length * C);
  steps.forEach((st, t) => {
    probs[t * C + st.idx] = st.p;
  });
  const decoded = decodeCtcGreedy(probs, steps.length, C, vocab);
  assert.equal(decoded.text, 'caffè a');
  assert.ok(decoded.confidence > 0.88 && decoded.confidence < 0.93);

  // Empty / truncated bounds must fail safely
  assert.deepEqual(decodeCtcGreedy(new Float32Array(0), 5, C, vocab), {
    text: '',
    confidence: 0,
  });
});

test('PP-OCRv5 vision encoder produces height=48 aligned CHW tensors with white right-padding and caches cleanly', () => {
  assert.equal(PPOCR_VISION_SPEC.height, 48);
  const w = 120;
  const h = 96;
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  // Draw dark horizontal stroke across center
  for (let x = 20; x < 100; x++) {
    for (let y = 44; y < 52; y++) {
      const idx = (y * w + x) * 4;
      data[idx] = 17;
      data[idx + 1] = 17;
      data[idx + 2] = 17;
      data[idx + 3] = 255;
    }
  }
  const encoded = encodePpOcrVisionInputs({ width: w, height: h, data }, 0.05);
  assert.equal(encoded.kind, 'ppocr');
  assert.equal(encoded.pixelDims[0], 1);
  assert.equal(encoded.pixelDims[1], 3);
  assert.equal(encoded.pixelDims[2], 48);
  assert.equal(encoded.pixelDims[3] % 8, 0);
  assert.equal(encoded.pixelDims[3], 64); // 120/96*48 = 60 -> aligned to 64
  assert.equal(encoded.pixelValues.length, 3 * 48 * 64);
  // Last column (index 63) must be pure white right-padding (+1.0)
  assert.equal(encoded.pixelValues[63], 1.0);
  // Check normalized range [-1, 1]
  for (let i = 0; i < encoded.pixelValues.length; i++) {
    const v = encoded.pixelValues[i];
    assert.ok(Number.isFinite(v) && v >= -1.0001 && v <= 1.0001);
  }

  // 2x oversampled canvas layout
  const layout = computeVisionCanvasLayout(240, 60, 'ppocr');
  assert.equal(layout.outH, 96);
  assert.equal(layout.patchGrid, 8);
  assert.ok(layout.outW >= PPOCR_VISION_SPEC.minWidth * 2);

  // Dynamic-width PP-OCRv5 must never split wide lines into chunks
  const wideLine = [
    { points: [{ x: 0, y: 0 }, { x: 400, y: 40 }] },
    { points: [{ x: 420, y: 0 }, { x: 900, y: 40 }] },
  ];
  assert.equal(planHorizontalOcrChunks(wideLine, 'ppocr', 'wasm').length, 1);

  // Cache completeness requires BOTH rec.onnx and dict.txt
  const ppModel = 'https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/latin/rec.onnx';
  const ppDict = 'https://huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/latin/dict.txt';
  assert.equal(isModelDtypeCachedComplete([ppModel], 'ppocr', 'q4'), false);
  assert.equal(isModelDtypeCachedComplete([ppDict], 'ppocr', 'q4'), false);
  assert.equal(isModelDtypeCachedComplete([ppModel, ppDict], 'ppocr', 'q4'), true);
  assert.equal(findCachedDtypeForEngine([ppModel, ppDict], 'ppocr'), 'q4');
  assert.equal(hasAnyCachedWeightForDtype([ppModel], 'ppocr', 'q4'), true);
  assert.equal(hasAnyCachedWeightForDtype([ppModel], 'ppocr', 'q4f16'), false);
});

test('createSaveScheduler enforces maxDelayMs, tracks uncommitted async writes, and restores failed snapshots', async () => {
  const { createSaveScheduler } = await import('./saveScheduler');
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const setTimer = (fn: () => void, ms: number) => {
    const id = nextId++;
    timers.set(id, { fn, ms });
    return id;
  };
  const clearTimer = (id: number) => {
    timers.delete(id);
  };

  let failNext = true;
  let fakeNow = 0;
  const saved: string[] = [];
  const scheduler = createSaveScheduler<string>(
    async (snap) => {
      saved.push(snap);
      if (failNext) {
        failNext = false;
        return false;
      }
      return true;
    },
    100,
    setTimer,
    clearTimer,
    300,
    () => fakeNow,
  );

  // Continuous edits within maxDelayMs keep a single active timer
  scheduler.schedule('v1');
  assert.equal(timers.size, 1);
  fakeNow = 150;
  scheduler.schedule('v2');
  assert.equal(timers.size, 1);
  assert.equal(scheduler.hasPending(), true);
  assert.equal(scheduler.hasUncommitted(), true);

  // Reaching maxDelayMs flushes automatically even without pausing
  fakeNow = 310;
  scheduler.schedule('v3');
  assert.equal(scheduler.isSaving(), true);
  assert.equal(scheduler.hasUncommitted(), true);
  await Promise.resolve();
  await Promise.resolve();
  // Failed async save restores v3 as pending
  assert.equal(scheduler.isSaving(), false);
  assert.equal(scheduler.hasPending(), true);

  // Retry flush succeeds and clears uncommitted state
  assert.equal(scheduler.flush(), true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(scheduler.hasPending(), false);
  assert.equal(scheduler.hasUncommitted(), false);
  assert.deepEqual(saved, ['v3', 'v3']);
  scheduler.dispose();
});

test('visionEncode validates dimensions even with prevalidatedInkRatio and clamps factor-aligned area to maxPixels', async () => {
  const { computeFactorAlignedSize } = await import('./visionEncode');
  // Non-finite inputs must fall back safely
  const [nw, nh] = computeFactorAlignedSize(Number.NaN, Number.POSITIVE_INFINITY, 32, 65_536, 65_536);
  assert.ok(Number.isFinite(nw) && Number.isFinite(nh) && nw % 32 === 0 && nh % 32 === 0);
  assert.ok(nw * nh <= 65_536);

  // Extreme wide aspect when minPixels === maxPixels (WASM) must never overshoot maxPixels
  const [ww, wh] = computeFactorAlignedSize(900, 70, 32, 65_536, 65_536);
  assert.ok(ww * wh <= 65_536);

  // Structural dimension check must still reject invalid buffers even when prevalidatedInkRatio is set
  assert.throws(() =>
    encodeVisionInputs(
      'lfm',
      { width: 5000, height: 100, data: new Uint8ClampedArray(5000 * 100 * 4), inkRatio: 0.1 },
      { prevalidatedInkRatio: 0.1 },
    ),
  );
  assert.throws(() =>
    encodeVisionInputs(
      'lfm',
      { width: 100, height: 100, data: new Uint8ClampedArray(16), inkRatio: 0.1 },
      { prevalidatedInkRatio: 0.1 },
    ),
  );
});

test('searchNotebooks ranks title matches ahead of note matches and preserves UTF-16 surrogate pairs', () => {
  const nbNotes: Notebook = {
    id: 'nb-notes',
    title: 'Appunti vari',
    updatedAt: 1,
    background: 'dark',
    mode: 'calligraphy',
    strength: 'strong',
    noteStyle: 'caveat',
    showOriginalInk: false,
    pages: [
      {
        id: 'p-notes',
        title: 'Foglio 1',
        strokes: [],
        smartNotes: [
          {
            id: 1,
            clusterId: 1,
            text: `${'a'.repeat(21)}😀 fisica ${'b'.repeat(33)}😀`,
            x: 0,
            y: 0,
            fontSize: 32,
            maxWidth: 400,
            angleRad: 0,
            color: '#fff',
            sourceStrokeIds: [],
          },
          {
            id: 2,
            clusterId: 2,
            text: 'Seconda nota con fisica',
            x: 0,
            y: 60,
            fontSize: 32,
            maxWidth: 400,
            angleRad: 0,
            color: '#fff',
            sourceStrokeIds: [],
          },
        ],
      },
    ],
  };
  const nbTitle: Notebook = {
    id: 'nb-title',
    title: 'Fisica',
    updatedAt: 2,
    background: 'dark',
    mode: 'calligraphy',
    strength: 'strong',
    noteStyle: 'caveat',
    showOriginalInk: false,
    pages: [{ id: 'p-title', title: 'Indice', strokes: [], smartNotes: [] }],
  };

  const hits = searchNotebooks([nbNotes, nbTitle], 'fisica', 2);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].matchType, 'title');
  assert.equal(hits[0].notebookId, 'nb-title');
  assert.equal(hits[1].matchType, 'note');
  // Ensure snippet never contains an unpaired UTF-16 surrogate
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(hits[1].snippet), false);
});

test('sanitizeStrokeArray clamps bounds/pressure/time and deduplicates stroke IDs while sanitizeSmartNotes normalizes angleRad', async () => {
  const { sanitizeSmartNotes } = await import('./librarySchema');
  const rawPt = { x: 9_999_999, y: -9_999_999, pressure: 4.2, t_s: -5 };
  const base = {
    id: 7,
    mode: 'freehand' as const,
    tool: 'pen' as const,
    color: '#ffffff',
    baseWidth: 3,
    rawPoints: [rawPt],
    displayPoints: [rawPt],
  };
  const sanitized = sanitizeStrokeArray([base, { ...base }]);
  assert.ok(sanitized && sanitized.length === 2);
  assert.equal(sanitized[0].rawPoints[0].x, 1_000_000);
  assert.equal(sanitized[0].rawPoints[0].y, -1_000_000);
  assert.equal(sanitized[0].rawPoints[0].pressure, 1);
  assert.equal(sanitized[0].rawPoints[0].t_s, 0);
  assert.notEqual(sanitized[0].id, sanitized[1].id);

  const notes = sanitizeSmartNotes([
    {
      id: 1,
      clusterId: 1,
      text: 'Ciao',
      x: 0,
      y: 0,
      fontSize: 28,
      maxWidth: 200,
      angleRad: Math.PI * 4.5,
      color: '#ffffff',
      sourceStrokeIds: [],
    },
  ]);
  assert.ok(Math.abs(notes[0].angleRad - Math.PI * 0.5) < 1e-9);
});

test('micro-engine invariants: palm clock delta, OneEuroFilter NaN guard, flat pressure fallback, lasso NaN safety, adaptive ellipse', async () => {
  const { shouldRejectPalmTouch } = await import('./touchGeometry');
  assert.equal(shouldRejectPalmTouch(500, 1000, false, 0), false);
  assert.equal(shouldRejectPalmTouch(1100, 1000, false, 0), true);

  const { OneEuroFilter } = await import('./filters');
  const filter = new OneEuroFilter();
  const first = filter.filter(100, 1.0);
  assert.equal(first, 100);
  assert.equal(Number.isFinite(filter.filter(Number.NaN, 1.01)), true);
  assert.equal(Number.isFinite(filter.filter(102, Number.POSITIVE_INFINITY)), true);

  const { VelocityPressureEstimator } = await import('./prediction');
  const est = new VelocityPressureEstimator();
  let lastRes = { pressure: 0.5, synthetic: false };
  for (let i = 0; i < 6; i++) {
    lastRes = est.resolvePressure(
      0.5,
      'pen',
      i > 0 ? { x: (i - 1) * 20, y: 0, pressure: 0.5, t_s: (i - 1) * 0.01 } : undefined,
      i * 20,
      0,
      i * 0.01,
    );
  }
  assert.equal(lastRes.synthetic, true);

  const { polygonContainsStroke } = await import('./lasso');
  const polyWithNan = [
    { x: 0, y: 0 },
    { x: Number.NaN, y: 10 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];
  const insideStroke = Array.from({ length: 40 }, (_, i) => ({
    x: 10 + i * 2,
    y: 50,
    pressure: 0.5,
    t_s: i * 0.01,
  }));
  assert.equal(polygonContainsStroke(insideStroke, polyWithNan), true);

  const { buildEllipsePoints } = await import('./shapes');
  const small = buildEllipsePoints(0, 0, 20, 20);
  const large = buildEllipsePoints(0, 0, 600, 400);
  assert.ok(small.length >= 25 && small.length < large.length);
  assert.ok(large.length <= 97);
});
