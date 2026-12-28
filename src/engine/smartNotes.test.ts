import test from 'node:test';
import assert from 'node:assert/strict';
import {
  alignNoteToSameLineNeighbor,
  appendNoteEraseMarks,
  buildSmartNoteFromCluster,
  computeMedianNoteFontSize,
  createDemoSmartNotes,
  dedupeSmartNoteIds,
  estimateSmartNoteBounds,
  estimateStrokeTiltRad,
  findMergeableRecentCluster,
  findMergeableRecentStrokeCluster,
  getRotatedSmartNoteWorldBounds,
  getSmartNoteCenter,
  getSmartNoteRotateHandle,
  hitTestSmartNote,
  reconcileNearbyMathNotes,
  resolveNoteFontCss,
  rotateSmartNoteAroundCenter,
} from './smartNotes';
import { computeAlignmentGuides } from './alignmentGuides';
import {
  getCachedBounds,
  isGeometricShapeStroke,
  isUniformPressureStroke,
} from './boundsCache';
import { buildArrowPoints } from './shapes';
import { applyPressureCurve } from './prediction';
import {
  buildGoogleInkPayload,
  detectMathExpression,
  detectNearbyMathContext,
  findPreviousLineContext,
  isLikelyNonTextStroke,
  normalizeMathExpression,
  pickBestInkCandidate,
  rankInkCandidates,
} from './digitalInk';
import { isKnownLexiconWord } from './lexicon';
import { sanitizeWebHint } from './webHandwriting';
import { HistoryStack } from './history';
import { splitPointsByCircle, splitStrokeByCapsule } from './eraser';
import {
  appendLassoPoint,
  pointInPolygon,
  polygonContainsStroke,
} from './lasso';
import {
  isInPersonalLexicon,
  learnPersonalPhrase,
  normalizePersonalWord,
} from './personalLexicon';
import {
  buildXoppXml,
  encodeNotebookXoppGzip,
  encodeXoppGzip,
  importXoppGzip,
} from './xopp';
import { searchNotebooks } from './search';
import {
  cloneSmartNoteWithOffset,
  cloneStrokesWithOffset,
  getResizeHandles,
  getRotateHandle,
  hitTestResizeHandle,
  hitTestRotateHandle,
  normalizeAngleDeg,
  rotatePointsAroundCenter,
  scalePointsFromAnchor,
  snapAngleRad,
} from './transform';
import type { CanvasStroke, Notebook, StrokePoint } from './types';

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
  assert.ok(resolveNoteFontCss('caveat', 28, true).includes('STIX Two Text'));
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
  assert.equal(detectMathExpression('3x+5x'), true);
  assert.equal(detectMathExpression('=8x'), true);
  assert.equal(detectMathExpression('8x=8x'), true);
  assert.equal(detectMathExpression('16x'), true);
  assert.equal(detectMathExpression('ciao'), false);
  assert.equal(detectMathExpression('all-in'), false);

  const mkBox = (y0: number, y1: number) => [{ id: 1, points: [pt(0, y0, 0), pt(80, y1, 1)] }];
  const eq1 = buildSmartNoteFromCluster(101, 1, '3x+5x', mkBox(100, 148), '#fff', undefined, true)!;
  const mathAnchor = computeMedianNoteFontSize([eq1]);
  assert.equal(mathAnchor, eq1.fontSize);
  const eq2 = buildSmartNoteFromCluster(102, 2, '=8x', mkBox(100, 134), '#fff', undefined, true, mathAnchor)!;
  const eq3 = buildSmartNoteFromCluster(103, 3, '8x=8x', mkBox(200, 260), '#fff', undefined, true, mathAnchor)!;
  const eq4 = buildSmartNoteFromCluster(104, 4, '16x', mkBox(300, 342), '#fff', undefined, true, mathAnchor)!;
  for (const n of [eq2, eq3, eq4]) {
    assert.ok(
      Math.abs(n.fontSize - eq1.fontSize) <= 2,
      `Expected uniform math font size for "${n.text}" (${n.fontSize}px) vs "${eq1.text}" (${eq1.fontSize}px)`,
    );
  }

  const divider = [{ points: [pt(0, 50), pt(220, 52)] }];
  assert.equal(isLikelyNonTextStroke(divider), true);
  assert.deepEqual(pickBestInkCandidate(['_'], divider), {
    text: '',
    isDiagram: true,
    isMath: false,
  });
});

test('rankInkCandidates uses IT/EN lexicon, rejects stray diacritics and OCR noise, and finds same-line pre_context', () => {
  assert.equal(isKnownLexiconWord('casa'), true);
  assert.equal(isKnownLexiconWord("l'acqua"), true);
  assert.equal(isKnownLexiconWord('qzxjk'), false);

  const sampleWord = [{ points: [pt(0, 0), pt(60, 45)] }];

  // Real Italian word beats rare typo ranked slightly higher by upstream
  const lexRanked = rankInkCandidates(['casx', 'casa', 'cosa'], sampleWord, isKnownLexiconWord);
  assert.ok(lexRanked);
  assert.equal(lexRanked.text, 'casa');
  assert.ok(lexRanked.alternatives.includes('cosa'));

  // Non-Italian circumflex/acute diacritics penalized vs clean candidate
  const diacRanked = rankInkCandidates(['TRÔTA', 'TROTA', 'TizoTA'], sampleWord, isKnownLexiconWord);
  assert.ok(diacRanked);
  assert.equal(diacRanked.text, 'TROTA');
  assert.ok(!diacRanked.alternatives.includes('TizoTA'));

  // Mid-word digit/pipe noise loses to clean Italian word
  const noiseRanked = rankInkCandidates(['c0me', 'come'], sampleWord, isKnownLexiconWord);
  assert.ok(noiseRanked);
  assert.equal(noiseRanked.text, 'come');

  // Math formulas are never penalized as unknown words
  const mathRanked = rankInkCandidates(['2+2=4', '2+2=A'], sampleWord, isKnownLexiconWord);
  assert.ok(mathRanked);
  assert.equal(mathRanked.text, '2+2=4');
  assert.equal(mathRanked.isMath, true);

  // pre_context picks only notes immediately to the left on the same horizontal line
  const notes = [
    { clusterId: 1, text: 'buona', x: -300, y: 100, fontSize: 32 },
    { clusterId: 2, text: 'giornata', x: -160, y: 102, fontSize: 32 },
    { clusterId: 3, text: 'sopra', x: -150, y: -120, fontSize: 32 },
    { clusterId: 4, text: 'destra', x: 240, y: 100, fontSize: 32 },
  ];
  assert.equal(findPreviousLineContext(notes, 5, [20, 68, 120, 108]), 'buona giornata');

  const payload = buildGoogleInkPayload(sampleWord, 'it', 'buona giornata');
  assert.ok(payload);
  assert.equal(payload.pre_context, 'buona giornata ');

  // Multi-line context picks the immediately preceding equation line while ignoring far headers
  const eqNotes = [
    { clusterId: 10, text: '3x+5x', x: -200, y: 100, fontSize: 36, isMath: true },
    { clusterId: 11, text: '=8x', x: -40, y: 100, fontSize: 36, isMath: true },
    { clusterId: 12, text: 'Titolo lontano', x: -200, y: -220, fontSize: 36, isMath: false },
  ];
  assert.equal(findPreviousLineContext(eqNotes, 13, [-200, 170, -60, 210]), '3x+5x =8x');
  assert.equal(detectNearbyMathContext(eqNotes, 13, [-200, 170, -60, 210]), true);
  assert.equal(detectNearbyMathContext(notes, 5, [20, 68, 120, 108]), false);

  // When surrounding lines are math, ambiguous strokes like "8x" beat non-math "Bx"
  const mathBoosted = rankInkCandidates(['Bx', '8x'], sampleWord, isKnownLexiconWord, true);
  assert.equal(mathBoosted?.text, '8x');
  assert.equal(mathBoosted?.isMath, true);
});

test('xopp round-trip preserves Xournal++ highlighter width, custom opacity, legacy width, and XL pen width', () => {
  const pts = [pt(20, 40, 0.8), pt(160, 40, 1.0)];
  const gz = encodeXoppGzip(
    [
      {
        id: 1,
        mode: 'freehand',
        tool: 'highlighter',
        color: '#fde047',
        baseWidth: 22,
        opacity: 0.25,
        rawPoints: pts,
        displayPoints: pts,
        isBeautified: false,
        deleted: false,
        usedSyntheticPressure: false,
      },
      {
        id: 2,
        mode: 'freehand',
        tool: 'highlighter',
        color: '#4ade80',
        baseWidth: 4, // legacy highlighter width < 8
        rawPoints: pts,
        displayPoints: pts,
        isBeautified: false,
        deleted: false,
        usedSyntheticPressure: false,
      },
      {
        id: 3,
        mode: 'freehand',
        tool: 'pen',
        color: '#18181b',
        baseWidth: 6.4,
        rawPoints: [
          { x: 20, y: 40, pressure: 0.7, t_s: 0 },
          { x: 160, y: 40, pressure: 1.0, t_s: 0.016 },
        ],
        displayPoints: [
          { x: 20, y: 40, pressure: 0.7, t_s: 0 },
          { x: 160, y: 40, pressure: 1.0, t_s: 0.016 },
        ],
        isBeautified: false,
        deleted: false,
        usedSyntheticPressure: false,
      },
    ],
    'paper',
  );

  const imported = importXoppGzip(gz, 50);
  assert.equal(imported.strokes.length, 3);
  const [hlNew, hlLegacy, penXl] = imported.strokes;
  assert.equal(hlNew.tool, 'highlighter');
  assert.equal(hlNew.baseWidth, 22);
  assert.equal(hlNew.opacity, 0.25);

  assert.equal(hlLegacy.tool, 'highlighter');
  assert.equal(hlLegacy.baseWidth, 18); // 4 * 4.5
  assert.equal(hlLegacy.opacity, 0.4);

  assert.equal(penXl.tool, 'pen');
  assert.equal(penXl.baseWidth, 6.4);
});

test('lasso polygon hit-testing handles concave shapes and filters outside strokes', () => {
  // U-shaped concave polygon
  const uShape = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 70, y: 100 },
    { x: 70, y: 30 },
    { x: 30, y: 30 },
    { x: 30, y: 100 },
    { x: 0, y: 100 },
  ];
  assert.equal(pointInPolygon(15, 60, uShape), true);
  assert.equal(pointInPolygon(50, 70, uShape), false); // inside concave gap!
  assert.equal(pointInPolygon(50, 15, uShape), true);

  const insideStroke = [pt(10, 10), pt(50, 15), pt(90, 10)];
  const outsideStroke = [pt(45, 60), pt(55, 80)];
  assert.equal(polygonContainsStroke(insideStroke, uShape), true);
  assert.equal(polygonContainsStroke(outsideStroke, uShape), false);

  const deduped = appendLassoPoint([{ x: 0, y: 0 }], 1, 1, 4);
  assert.equal(deduped.length, 1);
  const appended = appendLassoPoint(deduped, 10, 0, 4);
  assert.equal(appended.length, 2);
});

test('personalLexicon learns manual Italian/EN corrections and skips numbers/punctuation', () => {
  assert.equal(normalizePersonalWord('  Caligraph! '), 'caligraph');
  assert.equal(normalizePersonalWord('123'), null);
  assert.equal(normalizePersonalWord('a'), null);

  let lex = new Set<string>();
  lex = learnPersonalPhrase(lex, 'Caligraph, eBPF & Wayland');
  assert.equal(isInPersonalLexicon(lex, 'caligraph'), true);
  assert.equal(isInPersonalLexicon(lex, 'eBPF'), true);
  assert.equal(isInPersonalLexicon(lex, 'wayland'), true);
  assert.equal(isInPersonalLexicon(lex, 'unknown'), false);
  // Learning the same words again returns the same reference (no spurious writes)
  assert.equal(learnPersonalPhrase(lex, 'caligraph wayland'), lex);
});

test('multi-page .xopp round-trip preserves pages, dashed/dotted line styles, and standalone text notes', () => {
  const pts = [
    { x: 10, y: 20, pressure: 0.8, t_s: 0 },
    { x: 140, y: 20, pressure: 0.8, t_s: 0.02 },
  ];
  const gz = encodeNotebookXoppGzip(
    [
      {
        strokes: [
          {
            id: 1,
            mode: 'freehand',
            tool: 'pen',
            color: '#f59e0b',
            baseWidth: 3.2,
            lineStyle: 'dashed',
            rawPoints: pts,
            displayPoints: pts,
            isBeautified: false,
            deleted: false,
            usedSyntheticPressure: false,
          },
        ],
        smartNotes: [
          {
            id: 10,
            clusterId: 10,
            text: 'Pagina Uno',
            x: 40,
            y: 80,
            fontSize: 32,
            maxWidth: 220,
            angleRad: 0,
            color: '#18181b',
            sourceStrokeIds: [],
          },
        ],
      },
      {
        strokes: [
          {
            id: 2,
            mode: 'freehand',
            tool: 'pen',
            color: '#38bdf8',
            baseWidth: 2.4,
            lineStyle: 'dotted',
            rawPoints: pts,
            displayPoints: pts,
            isBeautified: false,
            deleted: false,
            usedSyntheticPressure: false,
          },
        ],
        smartNotes: [],
      },
    ],
    'lined',
    'Corso Rust',
  );

  const imported = importXoppGzip(gz, 200);
  assert.equal(imported.background, 'lined');
  assert.equal(imported.pageCount, 2);
  assert.equal(imported.pages.length, 2);
  assert.equal(imported.pages[0].strokes[0].lineStyle, 'dashed');
  assert.equal(imported.pages[0].smartNotes[0].text, 'Pagina Uno');
  assert.equal(imported.pages[1].strokes[0].lineStyle, 'dotted');
});

test('HistoryStack round-trips edit_smart_note and style_strokes actions', () => {
  const stack = new HistoryStack();
  stack.push({
    type: 'edit_smart_note',
    id: 5,
    prevText: 'ciao',
    nextText: 'x^2+1',
    prevIsMath: false,
    nextIsMath: true,
  });
  stack.push({
    type: 'style_strokes',
    changes: [
      { id: 1, prevColor: '#18181b', nextColor: '#f59e0b', prevWidth: 2.3, nextWidth: 2.3 },
    ],
    noteColorChange: { id: 5, prevColor: '#18181b', nextColor: '#f59e0b' },
  });

  const undoneStyle = stack.popUndo();
  assert.equal(undoneStyle?.type, 'style_strokes');
  const undoneEdit = stack.popUndo();
  assert.equal(undoneEdit?.type, 'edit_smart_note');
  if (undoneEdit?.type === 'edit_smart_note') {
    assert.equal(undoneEdit.prevText, 'ciao');
    assert.equal(undoneEdit.nextIsMath, true);
  }
  assert.equal(stack.popRedo()?.type, 'edit_smart_note');
  assert.equal(stack.popRedo()?.type, 'style_strokes');
});

test('precision eraser splits sparse lines accurately and handles enclosure, dots, and misses', () => {
  const line = [
    { x: 0, y: 0, pressure: 0.2, t_s: 0 },
    { x: 100, y: 0, pressure: 0.8, t_s: 1 },
  ];

  // Misses completely
  const miss = splitPointsByCircle(line, 50, 50, 10);
  assert.equal(miss.hit, false);
  assert.equal(miss.segments.length, 1);

  // Cuts exact gap [40, 60] out of a 2-point line
  const mid = splitPointsByCircle(line, 50, 0, 10);
  assert.equal(mid.hit, true);
  assert.equal(mid.segments.length, 2);
  assert.ok(Math.abs(mid.segments[0][1].x - 40) < 0.01);
  assert.ok(Math.abs(mid.segments[1][0].x - 60) < 0.01);
  // Pressure and timestamp interpolated smoothly along chord
  assert.ok(Math.abs(mid.segments[0][1].pressure - 0.44) < 0.01);
  assert.ok(Math.abs(mid.segments[1][0].t_s - 0.6) < 0.01);

  // Full enclosure removes entire stroke
  const full = splitPointsByCircle(line, 50, 0, 80);
  assert.equal(full.hit, true);
  assert.equal(full.segments.length, 0);

  // Single-point dot inside vs outside
  const dotHit = splitPointsByCircle([pt(10, 10)], 12, 12, 5);
  assert.equal(dotHit.hit, true);
  assert.equal(dotHit.segments.length, 0);
  const dotMiss = splitPointsByCircle([pt(10, 10)], 40, 40, 5);
  assert.equal(dotMiss.hit, false);
  assert.equal(dotMiss.segments.length, 1);
});

test('precision eraser swept capsule leaves zero gaps on fast cross-strokes', () => {
  const horiz = [
    { x: 0, y: 0, pressure: 0.5, t_s: 0 },
    { x: 200, y: 0, pressure: 0.5, t_s: 0.5 },
  ];
  // Fast vertical swipe crossing y=0 at x=100
  const swipe = splitStrokeByCapsule(horiz, 100, -80, 100, 80, 12);
  assert.equal(swipe.hit, true);
  assert.equal(swipe.segments.length, 2);
  assert.ok(Math.abs(swipe.segments[0][1].x - 88) < 0.5);
  assert.ok(Math.abs(swipe.segments[1][0].x - 112) < 0.5);
});

test('HistoryStack round-trips erase_segments actions', () => {
  const stack = new HistoryStack();
  stack.push({ type: 'erase_segments', removedIds: [1], addedIds: [10, 11] });
  const undone = stack.popUndo();
  assert.equal(undone?.type, 'erase_segments');
  if (undone?.type === 'erase_segments') {
    assert.deepEqual(undone.removedIds, [1]);
    assert.deepEqual(undone.addedIds, [10, 11]);
  }
  const redone = stack.popRedo();
  assert.equal(redone?.type, 'erase_segments');
});

test('appendNoteEraseMarks maps world eraser swipes into local rotated SmartNote coordinates and deduplicates', () => {
  const note = {
    id: 42,
    clusterId: 42,
    text: 'Idea chiave',
    x: 100,
    y: 200,
    fontSize: 36,
    maxWidth: 260,
    angleRad: 0.05,
    color: '#fbbf24',
    sourceStrokeIds: [1, 2],
  };

  // Far away misses completely
  assert.equal(appendNoteEraseMarks(note, 500, 500, 520, 520, 16, 'caveat'), null);

  // Swipe across middle of the transformed word
  const marks = appendNoteEraseMarks(note, 160, 195, 220, 205, 16, 'caveat');
  assert.ok(marks && marks.length >= 2);
  assert.ok(marks[0].x > 50 && marks[0].x < 70);
  assert.ok(marks[0].r === 16);

  // Exact same tiny spot is deduplicated (returns null)
  const maskedNote = { ...note, eraseMarks: marks };
  assert.equal(appendNoteEraseMarks(maskedNote, 160, 195, 160, 195, 16, 'caveat'), null);

  // HistoryStack preserves noteMaskChanges
  const stack = new HistoryStack();
  stack.push({
    type: 'erase_segments',
    removedIds: [],
    addedIds: [],
    noteMaskChanges: [{ id: 42, prevMarks: undefined, nextMarks: marks }],
  });
  const undone = stack.popUndo();
  assert.equal(undone?.type, 'erase_segments');
  if (undone?.type === 'erase_segments') {
    assert.equal(undone.noteMaskChanges?.[0]?.id, 42);
    assert.equal(undone.noteMaskChanges?.[0]?.prevMarks, undefined);
    assert.equal(undone.noteMaskChanges?.[0]?.nextMarks?.length, marks.length);
  }
});

test('searchNotebooks matches notebook titles, page titles, and SmartNote text case-insensitively with snippets', () => {
  const demoNotes = createDemoSmartNotes('dark');
  const notebooks: Notebook[] = [
    {
      id: 'nb1',
      title: 'Fisica Avanzata',
      updatedAt: 1000,
      background: 'dark',
      mode: 'calligraphy',
      strength: 'weak',
      noteStyle: 'caveat',
      showOriginalInk: false,
      pages: [
        { id: 'p1', title: 'Lezione Termodinamica', strokes: [], smartNotes: demoNotes },
        {
          id: 'p2',
          title: 'Appunti rapidi',
          strokes: [],
          smartNotes: [
            {
              id: 77,
              clusterId: 77,
              text: 'La chiave di lettura principale è il bilancio energetico del sistema',
              x: 0,
              y: 0,
              fontSize: 32,
              maxWidth: 400,
              angleRad: 0,
              color: '#fff',
              sourceStrokeIds: [],
            },
          ],
        },
      ],
    },
  ];

  assert.deepEqual(searchNotebooks(notebooks, '   '), []);

  const titleHits = searchNotebooks(notebooks, 'termodinamica');
  assert.equal(titleHits.length, 1);
  assert.equal(titleHits[0].matchType, 'title');
  assert.equal(titleHits[0].pageNumber, 1);

  const noteHits = searchNotebooks(notebooks, 'CHIAVE');
  assert.ok(noteHits.length >= 1);
  assert.ok(noteHits.some((h) => h.pageId === 'p2' && h.pageNumber === 2 && h.matchType === 'note'));
  assert.ok(noteHits.some((h) => h.snippet.includes('chiave')));

  const nbTitleHits = searchNotebooks(notebooks, 'fisica');
  assert.equal(nbTitleHits.length, 1);
  assert.equal(nbTitleHits[0].notebookId, 'nb1');
  assert.equal(nbTitleHits[0].matchType, 'title');
});

test('transform helpers compute 4 corner handles, hit-test accurately, scale from opposite anchor, and clone with offset', () => {
  const bounds = { minX: 100, minY: 200, maxX: 300, maxY: 300 };
  const handles = getResizeHandles(bounds, 10);
  assert.equal(handles.length, 4);

  const se = handles.find((h) => h.corner === 'se')!;
  assert.equal(se.x, 310);
  assert.equal(se.y, 310);
  assert.equal(se.anchorX, 90);
  assert.equal(se.anchorY, 190);

  assert.equal(hitTestResizeHandle(bounds, 312, 308, 10, 14)?.corner, 'se');
  assert.equal(hitTestResizeHandle(bounds, 200, 250, 10, 14), null);

  const scaled = scalePointsFromAnchor([pt(100, 200), pt(200, 250)], 100, 200, 2, 1.5);
  assert.deepEqual(scaled[0], pt(100, 200));
  assert.equal(scaled[1].x, 300);
  assert.equal(scaled[1].y, 275);

  const srcStroke: CanvasStroke = {
    id: 10,
    mode: 'freehand',
    tool: 'pen',
    color: '#18181b',
    baseWidth: 2.5,
    rawPoints: [pt(10, 20, 0), pt(50, 60, 1)],
    displayPoints: [pt(10, 20, 0), pt(50, 60, 1)],
    isBeautified: false,
    deleted: false,
    usedSyntheticPressure: false,
    clusterId: 99,
    autoSpawned: true,
  };
  let nextId = 500;
  const clonedStrokes = cloneStrokesWithOffset([srcStroke], 24, 24, () => nextId++);
  assert.equal(clonedStrokes[0].id, 500);
  assert.equal(clonedStrokes[0].displayPoints[0].x, 34);
  assert.equal(clonedStrokes[0].displayPoints[0].y, 44);
  assert.equal(clonedStrokes[0].clusterId, undefined);
  assert.equal(clonedStrokes[0].autoSpawned, undefined);
  // Source stroke remains untouched
  assert.equal(srcStroke.displayPoints[0].x, 10);

  const srcNote = createDemoSmartNotes('paper')[0];
  const clonedNote = cloneSmartNoteWithOffset(
    { ...srcNote, eraseMarks: [{ x: 12, y: 8, r: 10 }] },
    24,
    24,
    10500,
  );
  assert.equal(clonedNote.id, 10500);
  assert.equal(clonedNote.x, srcNote.x + 24);
  assert.equal(clonedNote.y, srcNote.y + 24);
  assert.deepEqual(clonedNote.sourceStrokeIds, []);
  assert.equal(clonedNote.eraseMarks?.[0]?.x, 12);
});

test('HistoryStack round-trips transform_strokes and paste_items actions', () => {
  const stack = new HistoryStack();
  const prevPts = [pt(0, 0), pt(10, 10)];
  const nextPts = [pt(0, 0), pt(20, 20)];
  stack.push({
    type: 'transform_strokes',
    changes: [
      { id: 1, prevRaw: prevPts, prevDisplay: prevPts, nextRaw: nextPts, nextDisplay: nextPts },
    ],
  });
  const demoNote = createDemoSmartNotes('dark')[0];
  stack.push({
    type: 'paste_items',
    strokeIds: [200, 201],
    noteIds: [demoNote.id],
    notes: [demoNote],
  });

  const undonePaste = stack.popUndo();
  assert.equal(undonePaste?.type, 'paste_items');
  if (undonePaste?.type === 'paste_items') {
    assert.deepEqual(undonePaste.strokeIds, [200, 201]);
    assert.equal(undonePaste.notes?.[0]?.id, demoNote.id);
  }
  const undoneTransform = stack.popUndo();
  assert.equal(undoneTransform?.type, 'transform_strokes');
  assert.equal(stack.popRedo()?.type, 'transform_strokes');
  assert.equal(stack.popRedo()?.type, 'paste_items');
});

test('alignNoteToSameLineNeighbor, findMergeableRecentCluster, and reconcileNearbyMathNotes keep lines and equations cohesive', () => {
  const leftNote = {
    id: 1,
    clusterId: 10,
    text: '3x+5x',
    x: 0,
    y: 120,
    fontSize: 36,
    maxWidth: 160,
    angleRad: 0.02,
    color: '#fff',
    sourceStrokeIds: [1],
    isMath: false,
  };
  const rightRaw = {
    id: 2,
    clusterId: 11,
    text: '=8x',
    x: 90,
    y: 132,
    fontSize: 40,
    maxWidth: 120,
    angleRad: -0.01,
    color: '#fff',
    sourceStrokeIds: [2],
    isMath: true,
  };

  // Same-line neighbor alignment snaps baseline, tilt angle, and ensures non-overlapping gap
  const aligned = alignNoteToSameLineNeighbor(rightRaw, [leftNote], 'caveat');
  assert.equal(aligned.y, leftNote.y);
  assert.equal(aligned.angleRad, leftNote.angleRad);
  const leftBounds = estimateSmartNoteBounds(leftNote, 'caveat');
  assert.ok(aligned.x >= leftBounds.maxX + 8);

  // Recent cluster merging catches quick follow-up strokes and ignores stale clusters
  const times = new Map<number, number>([[10, 5000]]);
  assert.equal(
    findMergeableRecentCluster(
      [leftNote],
      [leftBounds.maxX + 18, 102, leftBounds.maxX + 70, 142],
      6200,
      times,
      'caveat',
    ),
    10,
  );
  assert.equal(
    findMergeableRecentCluster(
      [leftNote],
      [leftBounds.maxX + 18, 102, leftBounds.maxX + 70, 142],
      9500,
      times,
      'caveat',
    ),
    null,
  );

  // In-flight raw stroke cluster merge catches "C" + "IAO" even before SmartNote exists
  const inflightStrokes = [
    { clusterId: 42, points: [pt(100, 100, 0), pt(180, 340, 0.2)] },
  ];
  const inflightTimes = new Map<number, number>([[42, 10000]]);
  assert.equal(
    findMergeableRecentStrokeCluster(inflightStrokes, [235, 110, 520, 330], 11600, inflightTimes, 3500),
    42,
  );
  // Stale or far-away clusters must not merge
  assert.equal(
    findMergeableRecentStrokeCluster(inflightStrokes, [235, 110, 520, 330], 15000, inflightTimes, 3500),
    null,
  );
  assert.equal(
    findMergeableRecentStrokeCluster(inflightStrokes, [700, 110, 950, 330], 11600, inflightTimes, 3500),
    null,
  );

  // Nearby math reconciliation promotes neighboring "3x+5x" and aligns its fontSize
  const reconciled = reconcileNearbyMathNotes([leftNote, aligned], aligned);
  assert.equal(reconciled[0].isMath, true);
  assert.equal(reconciled[0].fontSize, aligned.fontSize);

  // Algebraic variable casing normalization removes giant X glitches next to lining digits
  assert.equal(normalizeMathExpression('2x+5X'), '2x+5x');
  assert.equal(normalizeMathExpression('5X'), '5x');
  assert.equal(normalizeMathExpression('A=B'), 'A=B');
});

test('buildArrowPoints supports note, curved, straight, double styles and curveFlip mirroring', () => {
  const straight = buildArrowPoints(0, 0, 140, 0, 0, 'straight');
  assert.ok(straight.length >= 10);
  // Straight shaft stays centered on y = 0 (only arrowhead flares out)
  assert.ok(Math.abs(straight[Math.floor(straight.length * 0.25)].y) < 0.01);

  const note = buildArrowPoints(0, 0, 140, 0, 0, 'note', false);
  const noteFlipped = buildArrowPoints(0, 0, 140, 0, 0, 'note', true);
  assert.ok(note.length > straight.length);
  const noteMid = note.find((p) => p.x > 60 && p.x < 80)!;
  const noteFlipMid = noteFlipped.find((p) => p.x > 60 && p.x < 80)!;
  assert.ok(noteMid.y > 6, `Expected curved note bend > 6, got ${noteMid.y}`);
  assert.ok(Math.abs(noteMid.y + noteFlipMid.y) < 0.5, 'Expected flipped curve to mirror bend');
  // Organic nib swell: midpoint pressure > start pressure
  assert.ok(noteMid.pressure > note[0].pressure);

  const curved = buildArrowPoints(0, 0, 140, 0, 0, 'curved', false);
  const curvedMid = curved.find((p) => p.x > 60 && p.x < 80)!;
  assert.ok(curvedMid.y > noteMid.y, 'Expected sweeping curved arrow to bend more than note arrow');

  const dbl = buildArrowPoints(0, 0, 140, 0, 0, 'double');
  assert.ok(dbl.length >= 16);
  // Starts near x0 with a bidirectional chevron flaring backward past x0
  assert.ok(dbl.some((p) => p.x > 0 && p.x < 25 && Math.abs(p.y) > 4));
  assert.ok(dbl.some((p) => p.x > 115 && p.x < 140 && Math.abs(p.y) > 4));
  assert.ok(dbl.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
});

test('rotation helpers compute handle, hit-test, rotate points, snap angles, and normalize degrees', () => {
  const bounds = { minX: 100, minY: 100, maxX: 200, maxY: 160 };
  const h = getRotateHandle(bounds, 10, 24);
  assert.equal(h.centerX, 150);
  assert.equal(h.centerY, 130);
  assert.equal(h.x, 150);
  assert.equal(h.y, 66);

  assert.ok(hitTestRotateHandle(bounds, 152, 68, 10, 24, 15));
  assert.equal(hitTestRotateHandle(bounds, 150, 130, 10, 24, 15), null);

  const src: StrokePoint[] = [
    { x: 10, y: 0, pressure: 0.72, t_s: 1.25 },
    { x: -10, y: 0, pressure: 0.35, t_s: 1.5 },
  ];
  const rotated90 = rotatePointsAroundCenter(src, 0, 0, Math.PI / 2);
  assert.ok(Math.abs(rotated90[0].x) < 1e-6 && Math.abs(rotated90[0].y - 10) < 1e-6);
  assert.ok(Math.abs(rotated90[1].x) < 1e-6 && Math.abs(rotated90[1].y + 10) < 1e-6);
  assert.equal(rotated90[0].pressure, 0.72);
  assert.equal(rotated90[0].t_s, 1.25);

  assert.ok(Math.abs(snapAngleRad((17 * Math.PI) / 180) - Math.PI / 12) < 1e-6);
  assert.equal(normalizeAngleDeg(Math.PI / 2), 90);
  assert.equal(normalizeAngleDeg((3 * Math.PI) / 2), -90);
  assert.equal(normalizeAngleDeg(Math.PI * 2), 0);
});

test('SmartNote rotation preserves center, updates rotate handle, hit-tests accurately when rotated, and round-trips history', () => {
  const note = createDemoSmartNotes('paper')[0];
  const centerBefore = getSmartNoteCenter(note, 'caveat');
  const rotatedCoords = rotateSmartNoteAroundCenter(note, 'caveat', Math.PI / 2, centerBefore);
  const rotatedNote = { ...note, ...rotatedCoords };
  const centerAfter = getSmartNoteCenter(rotatedNote, 'caveat');
  assert.ok(Math.abs(centerBefore.x - centerAfter.x) < 1e-5);
  assert.ok(Math.abs(centerBefore.y - centerAfter.y) < 1e-5);

  // Rotate handle sits along the rotated top-normal direction (right of center when rotated +90° clockwise)
  const nh = getSmartNoteRotateHandle(rotatedNote, 'caveat', 1);
  assert.ok(nh.x > centerAfter.x + 20);
  assert.ok(Math.abs(nh.y - centerAfter.y) < 1e-3);

  // Point below center along the vertical 90° rotated baseline hits; old horizontal far end misses
  assert.equal(hitTestSmartNote(rotatedNote, centerAfter.x, centerAfter.y + 60, 'caveat'), true);
  assert.equal(hitTestSmartNote(rotatedNote, centerAfter.x + 90, centerAfter.y, 'caveat'), false);

  const stack = new HistoryStack();
  stack.push({
    type: 'rotate_smart_note',
    id: note.id,
    prevAngleRad: note.angleRad,
    nextAngleRad: rotatedNote.angleRad,
    prevX: note.x,
    prevY: note.y,
    nextX: rotatedNote.x,
    nextY: rotatedNote.y,
  });
  const undone = stack.popUndo();
  assert.equal(undone?.type, 'rotate_smart_note');
  if (undone?.type === 'rotate_smart_note') {
    assert.equal(undone.prevAngleRad, note.angleRad);
    assert.equal(undone.nextAngleRad, rotatedNote.angleRad);
  }
  assert.equal(stack.popRedo()?.type, 'rotate_smart_note');
});

test('computeAlignmentGuides snaps to sheet center, aligns object edges, prefers center on near ties, and skips outside threshold', () => {
  // Moving box center is at x=4, y=-3 -> snaps straight to page center (0, 0)
  const nearCenter = computeAlignmentGuides(
    { minX: -46, minY: -23, maxX: 54, maxY: 17 },
    [],
    10,
  );
  assert.equal(nearCenter.centeredX, true);
  assert.equal(nearCenter.centeredY, true);
  assert.equal(nearCenter.snapDx, -4);
  assert.equal(nearCenter.snapDy, 3);
  assert.equal(nearCenter.guides.length, 2);
  assert.ok(nearCenter.guides.every((g) => g.kind === 'center'));

  // Far from center, near another object's left edge (x=200) and top edge (y=120)
  const alignObj = computeAlignmentGuides(
    { minX: 205, minY: 116, maxX: 305, maxY: 176 },
    [{ minX: 200, minY: 120, maxX: 340, maxY: 220 }],
    10,
  );
  assert.equal(alignObj.centeredX, false);
  assert.equal(alignObj.centeredY, false);
  assert.equal(alignObj.snapDx, -5);
  assert.equal(alignObj.snapDy, 4);
  assert.ok(alignObj.guides.every((g) => g.kind === 'align'));

  // Outside threshold -> no snap, no guides
  const miss = computeAlignmentGuides(
    { minX: 400, minY: 400, maxX: 480, maxY: 440 },
    [{ minX: 100, minY: 100, maxX: 160, maxY: 140 }],
    10,
  );
  assert.equal(miss.snapDx, 0);
  assert.equal(miss.snapDy, 0);
  assert.equal(miss.guides.length, 0);

  // Near tie between page center (delta=3.2) and another object (delta=3.0) prefers page center
  const tie = computeAlignmentGuides(
    { minX: -46.8, minY: 200, maxX: 53.2, maxY: 240 },
    [{ minX: -49.8, minY: 100, maxX: 10, maxY: 140 }],
    10,
  );
  assert.equal(tie.centeredX, true);
  assert.ok(tie.guides.some((g) => g.axis === 'x' && g.kind === 'center'));
});

test('getRotatedSmartNoteWorldBounds swaps width/height under 90° rotation and resize_smart_note round-trips history', () => {
  const note = createDemoSmartNotes('dark')[0];
  const unrotated = getRotatedSmartNoteWorldBounds(note, 'caveat');
  const w0 = unrotated.maxX - unrotated.minX;
  const h0 = unrotated.maxY - unrotated.minY;
  assert.ok(w0 > h0);

  const rotated90 = getRotatedSmartNoteWorldBounds({ ...note, angleRad: Math.PI / 2 }, 'caveat');
  const w90 = rotated90.maxX - rotated90.minX;
  const h90 = rotated90.maxY - rotated90.minY;
  assert.ok(Math.abs(w90 - h0) < 1e-3);
  assert.ok(Math.abs(h90 - w0) < 1e-3);

  const stack = new HistoryStack();
  stack.push({
    type: 'resize_smart_note',
    id: note.id,
    prevFontSize: note.fontSize,
    nextFontSize: 56,
    prevMaxWidth: note.maxWidth,
    nextMaxWidth: Math.round(note.maxWidth * (56 / note.fontSize)),
  });
  const undone = stack.popUndo();
  assert.equal(undone?.type, 'resize_smart_note');
  if (undone?.type === 'resize_smart_note') {
    assert.equal(undone.prevFontSize, note.fontSize);
    assert.equal(undone.nextFontSize, 56);
  }
  assert.equal(stack.popRedo()?.type, 'resize_smart_note');
});

test('dedupeSmartNoteIds preserves unique arrays and repairs colliding note IDs cleanly', () => {
  const unique = createDemoSmartNotes('dark');
  assert.equal(dedupeSmartNoteIds(unique), unique);

  const collided = [
    { ...unique[0], id: 10000, clusterId: 10000, text: 'Titolo Uno', sourceStrokeIds: [] },
    { ...unique[1], id: 10000, clusterId: 10000, text: 'Titolo Due', sourceStrokeIds: [] },
    { ...unique[0], id: 10005, clusterId: 10005, text: 'Titolo Tre', sourceStrokeIds: [] },
  ];
  const fixed = dedupeSmartNoteIds(collided);
  assert.equal(fixed.length, 3);
  assert.equal(new Set(fixed.map((n) => n.id)).size, 3);
  assert.equal(fixed[0].id, 10000);
  assert.equal(fixed[1].id, 10006);
  assert.equal(fixed[1].clusterId, 10006);
  assert.equal(fixed[1].text, 'Titolo Due');
  assert.equal(fixed[2].id, 10005);
});

test('boundsCache memoizes bounding boxes and detects geometric shapes accurately', () => {
  const pts: StrokePoint[] = [
    { x: 10, y: 20, pressure: 0.58, t_s: 0 },
    { x: 110, y: 20, pressure: 0.58, t_s: 0.1 },
    { x: 110, y: 70, pressure: 0.58, t_s: 0.2 },
  ];
  const b1 = getCachedBounds(pts);
  const b2 = getCachedBounds(pts);
  assert.deepEqual(b1, [10, 20, 110, 70]);
  assert.equal(b1, b2, 'Expected WeakMap to return the exact cached tuple');
  assert.equal(isUniformPressureStroke(pts), true);

  const handwritingPts: StrokePoint[] = [
    { x: 0, y: 0, pressure: 0.22, t_s: 0 },
    { x: 15, y: 12, pressure: 0.78, t_s: 0.05 },
    { x: 30, y: 2, pressure: 0.31, t_s: 0.1 },
  ];
  assert.equal(isUniformPressureStroke(handwritingPts), false);

  assert.equal(
    isGeometricShapeStroke({
      isShape: true,
      mode: 'freehand',
      tool: 'pen',
      rawPoints: handwritingPts,
      displayPoints: handwritingPts,
    }),
    true,
  );
  assert.equal(
    isGeometricShapeStroke({
      mode: 'freehand',
      tool: 'pen',
      rawPoints: pts,
      displayPoints: pts,
    }),
    true,
  );
  assert.equal(
    isGeometricShapeStroke({
      mode: 'freehand',
      tool: 'pen',
      rawPoints: handwritingPts,
      displayPoints: handwritingPts,
    }),
    false,
  );
  assert.equal(
    isGeometricShapeStroke({
      mode: 'calligraphy',
      tool: 'pen',
      rawPoints: pts,
      displayPoints: pts,
    }),
    false,
  );
  assert.equal(
    isGeometricShapeStroke({
      mode: 'freehand',
      tool: 'highlighter',
      rawPoints: pts,
      displayPoints: pts,
    }),
    false,
  );
});

