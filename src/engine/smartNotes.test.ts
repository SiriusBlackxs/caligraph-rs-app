import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSmartNoteFromCluster,
  computeMedianNoteFontSize,
  createDemoSmartNotes,
  estimateSmartNoteBounds,
  estimateStrokeTiltRad,
  hitTestSmartNote,
  resolveNoteFontCss,
} from './smartNotes';
import { applyPressureCurve } from './prediction';
import {
  buildGoogleInkPayload,
  detectMathExpression,
  isLikelyNonTextStroke,
  pickBestInkCandidate,
} from './digitalInk';
import { sanitizeWebHint } from './webHandwriting';
import { HistoryStack } from './history';
import { buildXoppXml } from './xopp';
import type { StrokePoint } from './types';

const pt = (x: number, y: number, i = 0): StrokePoint => ({
  x,
  y,
  pressure: 0.5,
  t_s: i * 0.02,
});

test('resolveNoteFontCss selects Caveat, Patrick Hand (Stampatello), Cormorant italic, and math font cleanly', () => {
  assert.ok(resolveNoteFontCss('caveat', 30).includes('Caveat'));
  const printCss = resolveNoteFontCss('kalam', 30);
  assert.ok(printCss.includes('Patrick Hand'));
  assert.ok(printCss.includes('sans-serif'));
  assert.ok(!printCss.includes('cursive'));
  assert.ok(resolveNoteFontCss('cormorant', 30).includes('italic'));
  assert.ok(resolveNoteFontCss('cormorant', 30).includes('Cormorant Garamond'));
  assert.ok(resolveNoteFontCss('caveat', 28, true).includes('Cormorant Garamond'));
});

test('buildSmartNoteFromCluster anchors spatially, levels tilt gently, and keeps uniform page sizing', () => {
  const strokes = [
    { id: 1, points: [pt(100, 180, 0), pt(100, 212, 1)] },
    { id: 2, points: [pt(140, 184, 2), pt(140, 216, 3)] },
    { id: 3, points: [pt(190, 188, 4), pt(190, 224, 5)] },
  ];
  const note = buildSmartNoteFromCluster(1, 10, 'Perché  funziona', strokes, '#f4f4f5', 30);
  assert.ok(note);
  assert.equal(note.text, 'Perché funziona');
  assert.deepEqual(note.sourceStrokeIds, [1, 2, 3]);
  assert.equal(note.x, 100);
  assert.ok(note.fontSize >= 38 && note.fontSize <= 54, `Expected consistent font size, got ${note.fontSize}`);
  assert.ok(Math.abs(note.angleRad) <= (3.5 * Math.PI) / 180 + 1e-6);

  // Even a very slanted stroke line stays gently leveled within ±3.5°
  const steep = [
    { id: 1, points: [pt(0, 0), pt(20, 40)] },
    { id: 2, points: [pt(100, 80), pt(120, 120)] },
  ];
  const angle = estimateStrokeTiltRad(steep);
  assert.ok(Math.abs(angle) <= (3.5 * Math.PI) / 180 + 1e-6);

  // Hit-testing accurately matches visual note bounds
  const b = estimateSmartNoteBounds(note, 'caveat');
  assert.equal(hitTestSmartNote(note, (b.minX + b.maxX) * 0.5, note.y, 'caveat'), true);
  assert.equal(hitTestSmartNote(note, b.maxX + 80, note.y, 'caveat'), false);
});

test('createDemoSmartNotes adapts ink contrast between dark chalkboard and paper notebook', () => {
  const darkNotes = createDemoSmartNotes('dark');
  const paperNotes = createDemoSmartNotes('paper');
  assert.equal(darkNotes.length, 2);
  assert.equal(paperNotes.length, 2);
  assert.notEqual(darkNotes[1].color, paperNotes[1].color);
  assert.ok(darkNotes.every((n) => n.text.length > 0 && n.sourceStrokeIds.length === 0));
});

test('buildSmartNoteFromCluster keeps sizes readable and uniform across tiny, tall, and x-height words', () => {
  const mkBox = (y0: number, y1: number) => [{ id: 1, points: [pt(0, y0, 0), pt(80, y1, 1)] }];

  // Tiny word never shrinks below readable floor (30px)
  const tiny = buildSmartNoteFromCluster(1, 10, 'no', mkBox(100, 118), '#fff');
  assert.ok(tiny && tiny.fontSize >= 30 && tiny.fontSize <= 48, `Expected readable tiny note, got ${tiny?.fontSize}`);

  // Huge word never explodes past 48px
  const huge = buildSmartNoteFromCluster(2, 11, 'giallo', mkBox(100, 240), '#fff');
  assert.ok(huge && huge.fontSize >= 30 && huge.fontSize <= 48, `Expected bounded huge note, got ${huge?.fontSize}`);

  // Unanchored x-height-only "casa" vs tall "TRATTO" stay much closer after zone normalization
  const firstWord = buildSmartNoteFromCluster(3, 12, 'casa', mkBox(100, 134), '#fff')!;
  const anchor = computeMedianNoteFontSize([firstWord, ...createDemoSmartNotes('dark')]);
  assert.equal(anchor, firstWord.fontSize);

  const tallAnchored = buildSmartNoteFromCluster(4, 13, 'TRATTO', mkBox(200, 274), '#fff', undefined, false, anchor)!;
  const descAnchored = buildSmartNoteFromCluster(5, 14, 'giallo', mkBox(300, 410), '#fff', undefined, false, anchor)!;
  const tinyAnchored = buildSmartNoteFromCluster(6, 15, 'no', mkBox(420, 438), '#fff', undefined, false, anchor)!;

  for (const n of [tallAnchored, descAnchored, tinyAnchored]) {
    assert.ok(
      Math.abs(n.fontSize - firstWord.fontSize) <= 3,
      `Expected "${n.text}" (${n.fontSize}px) close to "${firstWord.text}" (${firstWord.fontSize}px)`,
    );
  }
});

test('applyPressureCurve orders soft > normal > firm and clamps bounds cleanly', () => {
  const soft = applyPressureCurve(0.4, 'soft');
  const normal = applyPressureCurve(0.4, 'normal');
  const firm = applyPressureCurve(0.4, 'firm');
  assert.ok(soft > normal && normal > firm, `Expected soft > normal > firm, got ${soft}, ${normal}, ${firm}`);
  assert.equal(normal, 0.4);
  assert.ok(applyPressureCurve(0, 'soft') >= 0.14);
  assert.ok(applyPressureCurve(0, 'firm') >= 0.08);
  assert.equal(applyPressureCurve(1.4, 'soft'), 1);
  assert.equal(applyPressureCurve(1.4, 'firm'), 1);
});

test('HistoryStack round-trips add_smart_note and delete_smart_note actions', () => {
  const history = new HistoryStack();
  const note = createDemoSmartNotes('dark')[0];
  history.push({ type: 'add_smart_note', note });
  assert.equal(history.canUndo(), true);
  assert.equal(history.canRedo(), false);
  const undone = history.popUndo();
  assert.deepEqual(undone, { type: 'add_smart_note', note });
  assert.equal(history.canRedo(), true);
  const redone = history.popRedo();
  assert.deepEqual(redone, { type: 'add_smart_note', note });
});

test('buildXoppXml exports standalone Smart Notes as escaped XML <text> nodes', () => {
  const xml = buildXoppXml([], 'paper', [
    {
      id: 42,
      clusterId: 0,
      text: 'A & B <C>',
      x: 120,
      y: 200,
      fontSize: 32,
      maxWidth: 240,
      angleRad: 0,
      color: '#18181b',
      sourceStrokeIds: [],
    },
  ]);
  assert.ok(xml.includes('<text font="Sans" size="20.8" x="120.00" y="200.00" color="#18181bff">A &amp; B &lt;C&gt;</text>'));
});

test('sanitizeWebHint rejects erratic mixed-case and subscript glitches while keeping valid words', () => {
  assert.equal(sanitizeWebHint('TizoTA'), null);
  assert.equal(sanitizeWebHint('tRotA'), null);
  assert.equal(sanitizeWebHint('POMee'), null);
  assert.equal(sanitizeWebHint('TrOtA'), null);
  assert.equal(sanitizeWebHint('Ti₂₀TA'), null);
  assert.equal(sanitizeWebHint('   '), null);
  assert.equal(sanitizeWebHint('TROTA'), 'TROTA');
  assert.equal(sanitizeWebHint('casa'), 'casa');
  assert.equal(sanitizeWebHint('perché'), 'perché');
  assert.equal(sanitizeWebHint('Buongiorno amici'), 'Buongiorno amici');
  assert.equal(sanitizeWebHint('f(x)=a+b'), 'f(x)=a+b');
});

test('digitalInk normalizes strokes, filters erratic casing, detects math, and skips divider lines', () => {
  const payload = buildGoogleInkPayload([
    { points: [pt(-200, -50, 10), pt(-200, 40, 14)] },
    { points: [pt(-220, -20, 12), pt(-180, -20, 18)] },
  ]);
  assert.ok(payload);
  assert.equal(payload.language, 'it');
  assert.equal(payload.strokes.length, 2);
  // Timestamps must be strictly non-decreasing across strokes
  assert.ok(payload.strokes[0].ts[0] <= payload.strokes[0].ts[1]);
  assert.ok(payload.strokes[1].ts[0] >= payload.strokes[0].ts[1]);
  // Coordinates are shifted positive with padding
  assert.ok(payload.strokes[1].xs[0] >= 16);

  const sampleWord = [{ points: [pt(0, 0), pt(40, 60)] }];
  assert.deepEqual(pickBestInkCandidate(['TizoTA', 'TROTA', 'trota'], sampleWord), {
    text: 'TROTA',
    isDiagram: false,
    isMath: false,
  });
  assert.deepEqual(pickBestInkCandidate(['f(x)=a+b'], sampleWord), {
    text: 'f(x)=a+b',
    isDiagram: false,
    isMath: true,
  });
  assert.equal(detectMathExpression('2+2=4'), true);
  assert.equal(detectMathExpression('ciao'), false);

  const divider = [{ points: [pt(0, 50), pt(220, 52)] }];
  assert.equal(isLikelyNonTextStroke(divider), true);
  assert.deepEqual(pickBestInkCandidate(['_'], divider), {
    text: '',
    isDiagram: true,
    isMath: false,
  });
});

