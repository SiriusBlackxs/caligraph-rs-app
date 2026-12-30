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
  createTokenStreamCounter,
  detectDegenerateTokenLoop,
  findCachedDtypeForEngine,
  formatOrtDiagnosticSnippet,
  formatRecognizeStatusText,
  getEngineDtype,
  getEngineEosTokenIds,
  getQwenPrompt,
  hasAnyCachedWeightForDtype,
  isCacheResponseLikelyValid,
  isLocalRecognitionEngine,
  isModelDtypeCachedComplete,
  isValidLocalEngineId,
  mergeEosTokenIds,
  normalizeImageProcessorConfig,
  parseRecognitionEngineId,
  resolveFallbackNotice,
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
  assert.equal(cleanLocalModelOutput('$$3x^{2} + 5x = 8x$$', true), '3x² + 5x = 8x');
  assert.equal(cleanLocalModelOutput('```latex\n\\frac{1}{2}\n```', true), '1/2');
  assert.equal(cleanLocalModelOutput('<think>\n\n</think>\n\nCiao perché è così', false), 'Ciao perché è così');
  assert.equal(cleanLocalModelOutput('Ciao mondo<think>ragionamento interrotto', false), 'Ciao mondo');
  assert.equal(cleanLocalModelOutput('<|im_start|>3x+2<|im_end|></s>', false), '3x+2');
});

test('cleanLocalModelOutput rejects LightOnOCR-3 figure captions, repetition loops, and noise', () => {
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
  assert.equal(RECOGNITION_ENGINES.length, 4);
  assert.equal(
    RECOGNITION_ENGINES.find((e) => e.id === 'lighton')?.modelId,
    'tpendragon/LightOnOCR-3-1B-ONNX',
  );
  assert.equal(
    RECOGNITION_ENGINES.find((e) => e.id === 'glm')?.modelId,
    'onnx-community/GLM-OCR-ONNX',
  );
  assert.equal(
    RECOGNITION_ENGINES.find((e) => e.id === 'qwen')?.modelId,
    'onnx-community/Qwen3.5-4B-ONNX-OPT',
  );
  assert.equal(parseRecognitionEngineId('lighton'), 'lighton');
  assert.equal(parseRecognitionEngineId('glm'), 'glm');
  assert.equal(parseRecognitionEngineId('qwen'), 'qwen');
  assert.equal(parseRecognitionEngineId('trocr'), 'auto');
  assert.equal(parseRecognitionEngineId('texify'), 'auto');
  assert.equal(parseRecognitionEngineId('invalid'), 'auto');
  assert.equal(isLocalRecognitionEngine('auto'), true);
  assert.equal(isLocalRecognitionEngine('lighton'), true);
  assert.equal(isLocalRecognitionEngine('glm'), true);
  assert.equal(isLocalRecognitionEngine('qwen'), true);
  assert.equal(getEngineDtype('qwen', true), 'q4f16');
  assert.equal(getEngineDtype('qwen', false), 'q4');
  assert.equal(getEngineDtype('lighton', true), 'q4');
  assert.equal(getEngineDtype('glm', true), 'fp16');
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'lighton')?.expectedWeightFiles, 6);
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'lighton')?.requiresWebGpu, false);
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'glm')?.expectedWeightFiles, 6);
  assert.equal(RECOGNITION_ENGINES.find((e) => e.id === 'qwen')?.expectedWeightFiles, 7);
  assert.match(getQwenPrompt('it'), /italiani/i);
  assert.match(getQwenPrompt('en'), /handwritten/i);

  assert.equal(
    resolveFallbackNotice('auto', { status: 'idle', progress: 0, statusText: '' }),
    null,
  );
  assert.match(
    resolveFallbackNotice('glm', { status: 'idle', progress: 0, statusText: '' }) ?? '',
    /uso Browser locale/,
  );
  assert.match(
    resolveFallbackNotice('qwen', { status: 'loading', progress: 42.3, statusText: '' }) ?? '',
    /42%/,
  );
  assert.equal(
    resolveFallbackNotice('lighton', { status: 'ready', progress: 100, statusText: '' }),
    null,
  );
  assert.match(
    resolveFallbackNotice('glm', { status: 'cached', progress: 0, statusText: '' }) ?? '',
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
  assert.equal(isValidLocalEngineId('lighton'), true);
  assert.equal(isValidLocalEngineId('glm'), true);
  assert.equal(isValidLocalEngineId('qwen'), true);
  assert.equal(isValidLocalEngineId('auto'), false);
  assert.equal(isValidLocalEngineId('toString'), false);

  assert.equal(
    urlMatchesModelId(
      'https://huggingface.co/onnx-community/Qwen3.5-4B-ONNX-OPT/resolve/main/onnx/vision_encoder_q4f16.onnx',
      'onnx-community/Qwen3.5-4B-ONNX-OPT',
    ),
    true,
  );
  // Must not collide with sibling repo sharing a prefix
  assert.equal(
    urlMatchesModelId(
      'https://huggingface.co/onnx-community/Qwen3.5-4B-ONNX-OPT/resolve/main/onnx/vision_encoder_q4f16.onnx',
      'onnx-community/Qwen3.5-4B-ONNX',
    ),
    false,
  );
  // Handles percent-encoded path separators safely
  assert.equal(
    urlMatchesModelId(
      'https://huggingface.co/tpendragon%2FLightOnOCR-3-1B-ONNX/resolve/main/onnx/vision_encoder_q4.onnx',
      'tpendragon/LightOnOCR-3-1B-ONNX',
    ),
    true,
  );

  const lightonBase = 'https://huggingface.co/tpendragon/LightOnOCR-3-1B-ONNX/resolve/main/onnx/';
  const lightonFull = [
    `${lightonBase}vision_encoder_q4.onnx`,
    `${lightonBase}vision_encoder_q4.onnx_data`,
    `${lightonBase}embed_tokens_q4.onnx`,
    `${lightonBase}embed_tokens_q4.onnx_data`,
    `${lightonBase}decoder_model_merged_q4.onnx`,
    `${lightonBase}decoder_model_merged_q4.onnx_data`,
  ];
  assert.equal(findCachedDtypeForEngine(lightonFull, 'lighton'), 'q4');
  // Partial download (missing huge decoder data chunk) must NOT be identified as cached
  assert.equal(findCachedDtypeForEngine(lightonFull.slice(0, 5), 'lighton'), null);
  assert.equal(isModelDtypeCachedComplete([lightonFull[0]], 'lighton', 'q4'), false);

  const glmBase = 'https://huggingface.co/onnx-community/GLM-OCR-ONNX/resolve/main/onnx/';
  const glmFp16 = [
    `${glmBase}vision_encoder_fp16.onnx`,
    `${glmBase}vision_encoder_fp16.onnx_data`,
    `${glmBase}embed_tokens_fp16.onnx`,
    `${glmBase}embed_tokens_fp16.onnx_data`,
    `${glmBase}decoder_model_merged_fp16.onnx`,
    `${glmBase}decoder_model_merged_fp16.onnx_data`,
  ];
  assert.equal(findCachedDtypeForEngine(glmFp16, 'glm'), 'fp16');
  const glmQ4 = glmFp16.map((u) => u.replace('_fp16.', '_q4.'));
  assert.equal(findCachedDtypeForEngine(glmQ4, 'glm'), null);

  const qwenBase = 'https://huggingface.co/onnx-community/Qwen3.5-4B-ONNX-OPT/resolve/main/onnx/';
  const qwenQ4f16 = [
    `${qwenBase}vision_encoder_q4f16.onnx`,
    `${qwenBase}vision_encoder_q4f16.onnx_data`,
    `${qwenBase}embed_tokens_q4f16.onnx`,
    `${qwenBase}embed_tokens_q4f16.onnx_data`,
    `${qwenBase}decoder_model_merged_q4f16.onnx`,
    `${qwenBase}decoder_model_merged_q4f16.onnx_data`,
    `${qwenBase}decoder_model_merged_q4f16.onnx_data_1`,
  ];
  assert.equal(findCachedDtypeForEngine(qwenQ4f16, 'qwen'), 'q4f16');
  assert.equal(findCachedDtypeForEngine(qwenQ4f16, 'qwen', 'q4'), null);
  const qwenQ4 = qwenQ4f16.map((u) => u.replace('_q4f16.', '_q4.'));
  assert.equal(findCachedDtypeForEngine(qwenQ4, 'qwen'), 'q4');
  assert.equal(findCachedDtypeForEngine(qwenQ4, 'qwen', 'q4f16'), null);
  // Mixed q4 + q4f16 leftovers must NOT pass completeness
  const qwenMixed = [...qwenQ4f16.slice(0, 4), ...qwenQ4.slice(4)];
  assert.equal(findCachedDtypeForEngine(qwenMixed, 'qwen'), null);

  // Partial cache detection matches only the specified dtype
  assert.equal(hasAnyCachedWeightForDtype([lightonFull[0]], 'lighton', 'q4'), true);
  assert.equal(hasAnyCachedWeightForDtype([lightonFull[0]], 'lighton', 'fp16'), false);
  assert.equal(hasAnyCachedWeightForDtype([qwenQ4f16[0]], 'qwen', 'q4f16'), true);
  assert.equal(hasAnyCachedWeightForDtype([qwenQ4f16[0]], 'qwen', 'q4'), false);
});

test('computeOcrCanvasLayout aligns to 28px patches and keeps strokes crisp without merging close letters', () => {
  // Large zoomed-out "CIAO" drawn at ~34% zoom (550x240 world units)
  const zoomedOut = computeOcrCanvasLayout(550, 240);
  assert.equal(zoomedOut.outW % 28, 0);
  assert.equal(zoomedOut.outH % 28, 0);
  assert.ok(zoomedOut.outH <= 252, `Expected compact OCR height, got ${zoomedOut.outH}`);
  assert.ok(zoomedOut.strokeWidth >= 3.2 && zoomedOut.strokeWidth <= 4.0, `Expected crisp non-merging ink, got ${zoomedOut.strokeWidth}`);

  // Normal 100%-zoom word
  const normal = computeOcrCanvasLayout(160, 48);
  assert.equal(normal.outW % 28, 0);
  assert.equal(normal.outH % 28, 0);
  assert.ok(normal.strokeWidth >= 3.2 && normal.strokeWidth <= 4.0);

  // Wide cursive line stays capped within maxWidth with readable fine stroke thickness
  const wide = computeOcrCanvasLayout(1400, 70);
  assert.equal(wide.outW % 28, 0);
  assert.equal(wide.outH % 28, 0);
  assert.ok(wide.outW <= 1008);
  assert.ok(wide.strokeWidth >= 2.2 && wide.strokeWidth <= 3.0);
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
  assert.equal(isKnownLexiconWord('perchè'), true);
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
  const dataUrl = 'https://huggingface.co/tpendragon/LightOnOCR-3-1B-ONNX/resolve/main/onnx/decoder_model_merged_q4.onnx_data';
  const graphUrl = 'https://huggingface.co/tpendragon/LightOnOCR-3-1B-ONNX/resolve/main/onnx/decoder_model_merged_q4.onnx';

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
  const cdnPaths = buildOrtWasmPaths('webgpu', '1.31.1', 'null');
  assert.equal(
    cdnPaths.wasm,
    'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.asyncify.wasm',
  );

  // Explicit EOS token IDs match generation_config.json for all 3 VLMs
  assert.deepEqual(getEngineEosTokenIds('lighton'), [151645, 151643]);
  assert.deepEqual(getEngineEosTokenIds('glm'), [59246, 59253]);
  assert.deepEqual(getEngineEosTokenIds('qwen'), [248046, 248044]);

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
    mergeEosTokenIds('lighton', [151645, 151644], 151643n, -1, null, 'bad', 151646),
    [151645, 151643, 151644, 151646],
  );
  assert.deepEqual(mergeEosTokenIds('glm', undefined, 59254), [59246, 59253, 59254]);
  assert.deepEqual(mergeEosTokenIds('qwen', [248046, 248044, 248045]), [248046, 248044, 248045]);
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
  assert.equal(ngramLogits[4], -Infinity);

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

test('normalizeImageProcessorConfig restores missing do_normalize and bicubic resample', () => {
  // Mirrors GLM-OCR-ONNX preprocessor_config.json (missing do_normalize & resample)
  const glmProcessor = {
    do_normalize: undefined as boolean | undefined,
    do_rescale: true,
    do_convert_rgb: true,
    resample: 2,
    image_mean: [0.48145466, 0.4578275, 0.40821073],
    image_std: [0.26862954, 0.26130258, 0.27577711],
    config: { do_rescale: true },
  };
  assert.deepEqual(normalizeImageProcessorConfig(glmProcessor, 'glm'), {
    patchedNormalize: true,
    patchedResample: true,
  });
  assert.equal(glmProcessor.do_normalize, true);
  assert.equal(glmProcessor.resample, 3);
  assert.equal((glmProcessor.config as Record<string, unknown>).do_normalize, true);
  assert.equal((glmProcessor.config as Record<string, unknown>).resample, 3);

  // Mirrors Qwen3.5-4B-ONNX-OPT preprocessor_config.json
  const qwenProcessor = {
    do_normalize: undefined as boolean | undefined,
    resample: 2,
    image_mean: [0.5, 0.5, 0.5],
    image_std: [0.5, 0.5, 0.5],
    config: {},
  };
  assert.deepEqual(normalizeImageProcessorConfig(qwenProcessor, 'qwen'), {
    patchedNormalize: true,
    patchedResample: true,
  });
  assert.equal(qwenProcessor.do_normalize, true);
  assert.equal(qwenProcessor.resample, 3);

  // Never overrides explicit do_normalize: false or explicit config.resample: 2
  const explicitProcessor = {
    do_normalize: false,
    resample: 2,
    image_mean: [0.5, 0.5, 0.5],
    image_std: [0.5, 0.5, 0.5],
    config: { do_normalize: false, resample: 2 },
  };
  assert.deepEqual(normalizeImageProcessorConfig(explicitProcessor, 'lighton'), {
    patchedNormalize: false,
    patchedResample: false,
  });
  assert.equal(explicitProcessor.do_normalize, false);
  assert.equal(explicitProcessor.resample, 2);

  // Safely handles null/undefined or missing mean/std
  assert.deepEqual(normalizeImageProcessorConfig(null, 'glm'), {
    patchedNormalize: false,
    patchedResample: false,
  });
  const noStats = { do_normalize: undefined as boolean | undefined, config: {} };
  assert.deepEqual(normalizeImageProcessorConfig(noStats, 'glm'), {
    patchedNormalize: false,
    patchedResample: true,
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
  assert.deepEqual(normalizeImageProcessorConfig(callableProcessor, 'qwen'), {
    patchedNormalize: true,
    patchedResample: true,
  });
  assert.equal(callableProcessor.do_normalize, true);
  assert.equal(callableProcessor.resample, 3);
});
