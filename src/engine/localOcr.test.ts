import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanLocalModelOutput, latexToReadableMath } from './latexFormat';
import {
  RECOGNITION_ENGINES,
  getEngineDtype,
  getQwenPrompt,
  isLocalRecognitionEngine,
  parseRecognitionEngineId,
  resolveFallbackNotice,
} from './recognitionEngines';
import { findPreviousLineContext, rdpSimplifyPoints } from './digitalInk';
import type { StrokePoint } from './types';

function pt(x: number, y: number, t_s = 0): StrokePoint {
  return { x, y, pressure: 0.5, t_s };
}

test('latexToReadableMath formats fractions, powers, roots, and Greek operators cleanly', () => {
  assert.equal(latexToReadableMath('\\frac{3x}{2} + x^{2} = 5'), '3x/2 + x² = 5');
  assert.equal(latexToReadableMath('$\\sqrt{x + 1} \\leq 4$'), '√(x + 1) ≤ 4');
  assert.equal(latexToReadableMath('\\alpha + \\beta \\neq \\pi'), 'α + β ≠ π');
  assert.equal(latexToReadableMath('x_{1} \\pm \\frac{a + b}{c - d}'), 'x₁ ± (a + b)/(c - d)');
  assert.equal(latexToReadableMath('\\frac{2}{3} \\times 6 = 4'), '2/3 · 6 = 4');
});

test('cleanLocalModelOutput strips wrappers and converts LaTeX from math models', () => {
  assert.equal(cleanLocalModelOutput('  "Ciao mondo"  ', false), 'Ciao mondo');
  assert.equal(cleanLocalModelOutput('Trascrizione: perché è bello', false), 'perché è bello');
  assert.equal(cleanLocalModelOutput('$$3x^{2} + 5x = 8x$$', true), '3x² + 5x = 8x');
  assert.equal(cleanLocalModelOutput('```latex\n\\frac{1}{2}\n```', true), '1/2');
  assert.equal(cleanLocalModelOutput('<think>\n\n</think>\n\nCiao perché è così', false), 'Ciao perché è così');
  assert.equal(cleanLocalModelOutput('Ciao mondo<think>ragionamento interrotto', false), 'Ciao mondo');
  assert.equal(cleanLocalModelOutput('<|im_start|>3x+2<|im_end|></s>', false), '3x+2');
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
