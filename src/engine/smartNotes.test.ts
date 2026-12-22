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
  findPreviousLineContext,
  isLikelyNonTextStroke,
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




