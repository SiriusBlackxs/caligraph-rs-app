import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSmartNoteFromCluster,
  createDemoSmartNotes,
  estimateSmartNoteBounds,
  estimateStrokeTiltRad,
  hitTestSmartNote,
  resolveNoteFontCss,
} from './smartNotes';
import type { StrokePoint } from './types';

const pt = (x: number, y: number, i = 0): StrokePoint => ({
  x,
  y,
  pressure: 0.5,
  t_s: i * 0.02,
});

test('resolveNoteFontCss selects Caveat, Kalam, Cormorant italic, and math font cleanly', () => {
  assert.ok(resolveNoteFontCss('caveat', 30).includes('Caveat'));
  assert.ok(resolveNoteFontCss('kalam', 30).includes('Kalam'));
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
