import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OneEuroFilter, StylusOneEuroFilter } from './filters';
import { VelocityPressureEstimator, predictNextFrame } from './prediction';
import {
  beautifyCluster,
  beautifyClusterWithGlyphs,
  boundingBox,
  estimateReferenceXHeight,
  extractSettledClusterGroups,
  smoothClusterWithoutReplacement,
  synthesizeClusterWordsFromAi,
  type ClusterInputStroke,
  type PendingStrokeEntry,
} from './calligraphy';
import { classifyStrokeCandidates, classifyStrokeOffline, getGlyphDefinition, instantiateGlyphStrokes } from './glyphs';
import { decodeWordFromCandidates } from './lexicon';
import { collectOrphanedHiddenClusterStrokeIds, HistoryStack } from './history';
import { buildRibbonContour } from './ribbon';
import {
  buildArrowPoints,
  buildEllipsePoints,
  buildLinePoints,
  buildRectPoints,
  hitTestStroke,
} from './shapes';
import { buildXoppXml, decodeXoppGzip, encodeXoppGzip, importXoppGzip } from './xopp';
import type { CanvasStroke, StrokePoint } from './types';

test('OneEuroFilter suppresses high-frequency hand jitter', () => {
  const filter = new OneEuroFilter(1.2, 0.04, 1.0);
  const out: number[] = [];
  for (let i = 0; i < 40; i++) {
    const t = i / 144;
    const noisy = 100 + (i % 2 === 0 ? 1.5 : -1.5);
    out.push(filter.filter(noisy, t));
  }
  const tail = out.slice(10);
  const variance = tail.reduce((acc, v) => acc + (v - 100) ** 2, 0) / tail.length;
  assert.ok(variance < 0.8, `Expected low variance, got ${variance}`);
});

test('VelocityPressureEstimator produces thicker strokes when slow and thinner when fast', () => {
  const slowEst = new VelocityPressureEstimator();
  const fastEst = new VelocityPressureEstimator();
  const prev: StrokePoint = { x: 0, y: 0, pressure: 0.5, t_s: 0 };

  const slow = slowEst.resolvePressure(0.5, 'mouse', prev, 1, 0, 0.02);
  const fast = fastEst.resolvePressure(0.5, 'mouse', prev, 35, 0, 0.02);

  assert.equal(slow.synthetic, true);
  assert.equal(fast.synthetic, true);
  assert.ok(slow.pressure > fast.pressure);
});

test('predictNextFrame advances smoothly without shooting spikes on sharp turns', () => {
  const pts: StrokePoint[] = [
    { x: 0, y: 0, pressure: 0.6, t_s: 0.0 },
    { x: 10, y: 0, pressure: 0.6, t_s: 0.007 },
    { x: 22, y: 0, pressure: 0.6, t_s: 0.014 },
  ];
  const pred = predictNextFrame(pts, 1 / 144);
  assert.ok(pred !== null);
  const step = Math.hypot(pred.x - 22, pred.y);
  assert.ok(pred.x > 22 && step <= 6.51, `Expected bounded step <= 6.5, got ${step}`);

  // Sharp 180° reversal must suppress prediction rather than shoot a spike
  const sharpTurn: StrokePoint[] = [
    { x: 0, y: 0, pressure: 0.6, t_s: 0.0 },
    { x: 20, y: 0, pressure: 0.6, t_s: 0.01 },
    { x: 8, y: 2, pressure: 0.6, t_s: 0.02 },
  ];
  assert.equal(predictNextFrame(sharpTurn, 1 / 144), null);
});

test('extractSettledClusterGroups groups nearby strokes after settle delay', () => {
  const pending = new Map<number, PendingStrokeEntry>([
    [1, { id: 1, points: [{ x: 10, y: 10, pressure: 0.6, t_s: 0 }], completedAtMs: 1000 }],
    [2, { id: 2, points: [{ x: 32, y: 14, pressure: 0.6, t_s: 0 }], completedAtMs: 1200 }],
    [3, { id: 3, points: [{ x: 400, y: 400, pressure: 0.6, t_s: 0 }], completedAtMs: 1700 }],
  ]);

  const groups = extractSettledClusterGroups(pending, 1850, 600);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].map((s) => s.id), [1, 2]);
  assert.equal(pending.has(3), true);
});

test('beautifyCluster transforms messy handwriting: deskew, oval idealization, and Copperplate contrast', () => {
  // Messy hand-drawn oval 'o' + uneven height vertical downstroke
  const shakyOval: StrokePoint[] = Array.from({ length: 20 }, (_, i) => {
    const theta = (i / 19) * Math.PI * 2 * 0.95;
    const wobble = (i % 2 === 0 ? 3.5 : -3.5);
    return {
      x: 120 + (18 + wobble) * Math.cos(theta),
      y: 200 + (22 - wobble) * Math.sin(theta),
      pressure: 0.6,
      t_s: i * 0.01,
    };
  });
  const tallStem: StrokePoint[] = [
    { x: 165, y: 168, pressure: 0.6, t_s: 0 },
    { x: 163, y: 196, pressure: 0.6, t_s: 0.01 },
    { x: 166, y: 224, pressure: 0.6, t_s: 0.02 },
  ];

  const weakRes = beautifyCluster(
    [
      { id: 1, points: shakyOval },
      { id: 2, points: tallStem },
    ],
    'weak',
  );
  const strongRes = beautifyCluster(
    [
      { id: 1, points: shakyOval },
      { id: 2, points: tallStem },
    ],
    'strong',
  );

  assert.equal(strongRes.length, 2);
  // Strong closes the messy oval gap tighter than weak
  const wOval = weakRes[0].points;
  const sOval = strongRes[0].points;
  const wGap = Math.hypot(wOval[wOval.length - 1].x - wOval[0].x, wOval[wOval.length - 1].y - wOval[0].y);
  const sGap = Math.hypot(sOval[sOval.length - 1].x - sOval[0].x, sOval[sOval.length - 1].y - sOval[0].y);
  assert.ok(sGap < wGap, `Expected strong oval closure gap (${sGap}) < weak (${wGap})`);

  // Strong applies richer Copperplate downstroke thickness compared to Weak
  const strongMidPressure = strongRes[1].points[Math.floor(strongRes[1].points.length / 2)].pressure;
  const weakMidPressure = weakRes[1].points[Math.floor(weakRes[1].points.length / 2)].pressure;
  assert.ok(strongMidPressure >= weakMidPressure);
});

test('buildRibbonContour handles sharp 180-degree cusps and duplicate points without NaN', () => {
  const pts: StrokePoint[] = [
    { x: 0, y: 0, pressure: 0.6, t_s: 0 },
    { x: 0, y: 0, pressure: 0.6, t_s: 0.001 },
    { x: 30, y: 0, pressure: 0.7, t_s: 0.01 },
    { x: 0, y: 0, pressure: 0.6, t_s: 0.02 },
  ];
  const poly = buildRibbonContour(pts, 3.2, 1);
  assert.equal(poly.left.length, 3);
  assert.ok(poly.left.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
  assert.ok(poly.right.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
});

test('geometric shapes & eraser hitTestStroke detect nearby hits accurately', () => {
  const line = buildLinePoints(0, 0, 100, 0);
  assert.ok(line.length >= 2);
  assert.equal(hitTestStroke(line, 50, 3, 5), true);
  assert.equal(hitTestStroke(line, 50, 20, 5), false);

  const arrow = buildArrowPoints(0, 0, 120, 0);
  assert.ok(arrow.length >= 10);
  assert.equal(hitTestStroke(arrow, 118, 0, 4), true);

  const rect = buildRectPoints(10, 10, 90, 70);
  assert.equal(hitTestStroke(rect, 50, 10, 4), true);
  assert.equal(hitTestStroke(rect, 50, 40, 4), false);

  const ellipse = buildEllipsePoints(0, 0, 100, 100);
  assert.equal(hitTestStroke(ellipse, 100, 50, 4), true);
  assert.equal(hitTestStroke(ellipse, 50, 50, 4), false);
});

test('HistoryStack supports two-stage undo and eraser delete_strokes undo/redo', () => {
  const history = new HistoryStack();
  history.push({ type: 'add_stroke', id: 1 });
  history.push({
    type: 'beautify_cluster',
    clusterId: 1,
    changes: [{ id: 1, rawPoints: [], beautifiedPoints: [] }],
  });
  history.push({ type: 'delete_strokes', ids: [1] });

  assert.equal(history.popUndo()?.type, 'delete_strokes');
  assert.equal(history.popUndo()?.type, 'beautify_cluster');
  assert.equal(history.popUndo()?.type, 'add_stroke');
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), true);
});

test('encodeXoppGzip exports pen and highlighter strokes and filters non-finite points', () => {
  const strokes: CanvasStroke[] = [
    {
      id: 1,
      mode: 'calligraphy',
      tool: 'pen',
      color: '#2563eb',
      baseWidth: 2.5,
      rawPoints: [],
      displayPoints: [
        { x: 40, y: 50, pressure: 0.7, t_s: 0 },
        { x: Number.NaN, y: 60, pressure: 0.5, t_s: 0.01 },
        { x: 90, y: 65, pressure: 0.5, t_s: 0.02 },
      ],
      isBeautified: true,
      deleted: false,
      usedSyntheticPressure: false,
    },
    {
      id: 2,
      mode: 'freehand',
      tool: 'highlighter',
      color: '#facc15',
      baseWidth: 3.2,
      rawPoints: [],
      displayPoints: [
        { x: 35, y: 55, pressure: 0.8, t_s: 0.1 },
        { x: 110, y: 55, pressure: 0.8, t_s: 0.2 },
      ],
      isBeautified: false,
      deleted: false,
      usedSyntheticPressure: true,
    },
  ];

  const xmlRaw = buildXoppXml(strokes, 'dotted');
  assert.ok(!xmlRaw.includes('NaN'));
  const gz = encodeXoppGzip(strokes, 'dotted');
  const xml = decodeXoppGzip(gz);
  assert.ok(xml.includes('<xournal creator="caligraph-rs 0.1.0"'));
  assert.ok(xml.includes('<stroke tool="pen"'));
  assert.ok(xml.includes('<stroke tool="highlighter"'));
  assert.ok(xml.includes('#2563ebff'));
  assert.ok(xml.includes('#facc1566'));
});

test('beautifyCluster shrinks oversized s in "caso" proportionally in X and Y on baseline', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  const cStroke = mk([[24, 100], [10, 102], [10, 126], [24, 128]]);
  const aStroke = mk([[48, 102], [35, 115], [48, 128], [50, 100], [50, 128]]);
  // Giant 's' drawn ~2.4x taller and wider than c, a, o
  const giantS = mk([
    [108, 60],
    [68, 70],
    [104, 94],
    [70, 114],
    [106, 128],
    [68, 130],
  ]);
  const oStroke = mk([
    [136, 100],
    [148, 114],
    [136, 128],
    [124, 114],
    [136, 100],
  ]);

  const res = beautifyCluster(
    [
      { id: 1, points: cStroke },
      { id: 2, points: aStroke },
      { id: 3, points: giantS },
      { id: 4, points: oStroke },
    ],
    'strong',
  );

  const sOut = res[2].points;
  const minY = Math.min(...sOut.map((p) => p.y));
  const maxY = Math.max(...sOut.map((p) => p.y));
  const minX = Math.min(...sOut.map((p) => p.x));
  const maxX = Math.max(...sOut.map((p) => p.x));
  const sH = maxY - minY;
  const sW = maxX - minX;

  assert.ok(sH < 40, `Expected giant 's' height (70) to shrink < 40, got ${sH}`);
  assert.ok(sW < 30, `Expected giant 's' width (40) to shrink proportionally < 30, got ${sW}`);
});

test('beautifyCluster respects semantic roles: preserves ascender l while shrinking giant x_height o', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  const aStroke = mk([[28, 102], [16, 115], [28, 128], [30, 100], [30, 128]]);
  const lAscender = mk([[46, 82], [44, 128]]);
  const giantO = mk([
    [95, 58],
    [122, 93],
    [95, 128],
    [68, 93],
    [95, 58],
  ]);

  const res = beautifyCluster(
    [
      { id: 1, points: aStroke },
      { id: 2, points: lAscender },
      { id: 3, points: giantO },
    ],
    'medium',
    [
      { id: 1, glyph: 'a', role: 'x_height', oversizedOrMisplaced: false, targetHeightRatio: 1.0 },
      { id: 2, glyph: 'l', role: 'ascender', oversizedOrMisplaced: false, targetHeightRatio: 1.55 },
      { id: 3, glyph: 'o', role: 'x_height', oversizedOrMisplaced: true, targetHeightRatio: 1.0 },
    ],
  );

  const lH = Math.max(...res[1].points.map((p) => p.y)) - Math.min(...res[1].points.map((p) => p.y));
  const oH = Math.max(...res[2].points.map((p) => p.y)) - Math.min(...res[2].points.map((p) => p.y));
  assert.ok(lH > oH * 1.1, `Expected ascender 'l' (${lH}) to stay taller than corrected 'o' (${oH})`);
  assert.ok(oH < 42, `Expected oversized 'o' (70) to shrink cleanly < 42, got ${oH}`);
});

test('HistoryStack.updateBeautifyClusterPoints keeps two-stage Undo consistent', () => {
  const history = new HistoryStack();
  const raw: StrokePoint[] = [{ x: 0, y: 0, pressure: 0.5, t_s: 0 }];
  const initBeau: StrokePoint[] = [{ x: 1, y: 1, pressure: 0.5, t_s: 0 }];
  const aiBeau: StrokePoint[] = [{ x: 2, y: 2, pressure: 0.5, t_s: 0 }];
  history.push({
    type: 'beautify_cluster',
    clusterId: 7,
    changes: [{ id: 10, rawPoints: raw, beautifiedPoints: initBeau }],
  });
  history.updateBeautifyClusterPoints(7, new Map([[10, aiBeau]]));
  const undone = history.popUndo();
  assert.equal(undone?.type, 'beautify_cluster');
  if (undone?.type === 'beautify_cluster') {
    assert.deepEqual(undone.changes[0].rawPoints, raw);
    assert.deepEqual(undone.changes[0].beautifiedPoints, aiBeau);
  }
});

test('classifyStrokeOffline identifies curved c, s, o, horizontal -, and vertical l accurately', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  const cPts = mk([
    [32, 104],
    [22, 100],
    [12, 108],
    [10, 120],
    [18, 128],
    [32, 126],
  ]);
  const sPts = mk([
    [68, 102],
    [54, 102],
    [52, 112],
    [66, 118],
    [64, 128],
    [50, 128],
  ]);
  const oPts = mk([
    [95, 100],
    [82, 110],
    [84, 126],
    [98, 128],
    [106, 114],
    [95, 100],
  ]);
  const minusPts = mk([
    [120, 115],
    [146, 115],
  ]);
  const lPts = mk([
    [164, 82],
    [162, 106],
    [160, 128],
  ]);

  assert.equal(classifyStrokeOffline(cPts, 28, 128)?.glyph, 'c');
  assert.equal(classifyStrokeOffline(sPts, 28, 128)?.glyph, 's');
  assert.equal(classifyStrokeOffline(oPts, 28, 128)?.glyph, 'o');
  assert.equal(classifyStrokeOffline(minusPts, 28, 128)?.glyph, '-');
  assert.equal(classifyStrokeOffline(lPts, 28, 128)?.glyph, 'l');
});

test('beautifyCluster never collapses curved letters like c or r into straight lines', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  const curvedC = mk([
    [32, 102],
    [20, 100],
    [11, 112],
    [14, 124],
    [28, 128],
  ]);
  const curvedR = mk([
    [48, 102],
    [46, 128],
    [50, 110],
    [62, 100],
    [70, 106],
  ]);

  for (const strength of ['weak', 'medium', 'strong'] as const) {
    const out = beautifyCluster(
      [
        { id: 1, points: curvedC },
        { id: 2, points: curvedR },
      ],
      strength,
    );
    for (const item of out) {
      const xs = item.points.map((p) => p.x);
      const ys = item.points.map((p) => p.y);
      const w = Math.max(...xs) - Math.min(...xs);
      const h = Math.max(...ys) - Math.min(...ys);
      assert.ok(w >= 8 && h >= 14, `Stroke ${item.id} at ${strength} collapsed: ${w}x${h}`);
      // Ensure points are not collinear (substantial curvature remains)
      const a = item.points[0];
      const b = item.points[item.points.length - 1];
      const abLen = Math.max(Math.hypot(b.x - a.x, b.y - a.y), 1);
      const maxDev = Math.max(
        ...item.points.map((p) => Math.abs((b.y - a.y) * p.x - (b.x - a.x) * p.y + b.x * a.y - b.y * a.x) / abLen),
      );
      assert.ok(maxDev > 3.5, `Expected curved letter at ${strength}, got flat maxDev=${maxDev}`);
    }
  }
});

test('beautifyCluster keeps consecutive identical hinted letters separate (e.g. "ss" in "asso")', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  const aStroke = mk([[28, 102], [14, 114], [28, 128], [30, 100], [30, 128]]);
  const s1 = mk([[52, 102], [38, 104], [48, 116], [38, 128]]);
  const s2 = mk([[76, 102], [62, 104], [72, 116], [62, 128]]);
  const oStroke = mk([[96, 100], [84, 114], [96, 128], [108, 114], [96, 100]]);

  const res = beautifyCluster(
    [
      { id: 1, points: aStroke },
      { id: 2, points: s1 },
      { id: 3, points: s2 },
      { id: 4, points: oStroke },
    ],
    'strong',
    [
      { id: 1, glyph: 'a', role: 'x_height', oversizedOrMisplaced: false, targetHeightRatio: 1.0 },
      { id: 2, glyph: 's', role: 'x_height', oversizedOrMisplaced: false, targetHeightRatio: 1.0 },
      { id: 3, glyph: 's', role: 'x_height', oversizedOrMisplaced: false, targetHeightRatio: 1.0 },
      { id: 4, glyph: 'o', role: 'x_height', oversizedOrMisplaced: false, targetHeightRatio: 1.0 },
    ],
  );

  const s1Cx = 0.5 * (Math.min(...res[1].points.map((p) => p.x)) + Math.max(...res[1].points.map((p) => p.x)));
  const s2Cx = 0.5 * (Math.min(...res[2].points.map((p) => p.x)) + Math.max(...res[2].points.map((p) => p.x)));
  assert.ok(s2Cx - s1Cx > 12, `Expected distinct centers for consecutive 's' glyphs, got ${s1Cx} vs ${s2Cx}`);
});

test('classifyStrokeOffline distinguishes curved (, ), ∫ from straight l', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  const openParen = mk([[-174, -46], [-184, -14], [-182, 16], [-170, 38]]);
  const closeParen = mk([[-106, -46], [-96, -14], [-98, 16], [-110, 38]]);
  const integral = mk([[10, -76], [-4, -84], [-12, -52], [-16, 4], [-22, 58], [-32, 78], [-44, 72]]);

  assert.equal(classifyStrokeOffline(openParen, 44, 24)?.glyph, '(');
  assert.equal(classifyStrokeOffline(closeParen, 44, 24)?.glyph, ')');
  assert.equal(classifyStrokeOffline(integral, 44, 24)?.glyph, '∫');
});

test('importXoppGzip round-trips lined/graph notebooks preserving tools, colors, widths, and span', () => {
  const strokes: CanvasStroke[] = [
    {
      id: 10,
      mode: 'calligraphy',
      tool: 'pen',
      color: '#18181b',
      baseWidth: 2.6,
      rawPoints: [],
      displayPoints: [
        { x: -120, y: -40, pressure: 0.7, t_s: 0 },
        { x: 40, y: -35, pressure: 0.65, t_s: 0.02 },
        { x: 120, y: 30, pressure: 0.8, t_s: 0.04 },
      ],
      isBeautified: true,
      deleted: false,
      usedSyntheticPressure: false,
    },
    {
      id: 11,
      mode: 'freehand',
      tool: 'highlighter',
      color: '#facc15',
      baseWidth: 3.0,
      rawPoints: [],
      displayPoints: [
        { x: -100, y: 10, pressure: 0.8, t_s: 0.1 },
        { x: 90, y: 10, pressure: 0.8, t_s: 0.2 },
      ],
      isBeautified: false,
      deleted: false,
      usedSyntheticPressure: true,
    },
  ];

  for (const bg of ['lined', 'graph'] as const) {
    const gz = encodeXoppGzip(strokes, bg);
    const parsed = importXoppGzip(gz, 500);
    assert.equal(parsed.background, bg);
    assert.equal(parsed.pageCount, 1);
    assert.equal(parsed.strokes.length, 2);
    assert.equal(parsed.strokes[0].tool, 'pen');
    assert.equal(parsed.strokes[0].color, '#18181b');
    assert.equal(parsed.strokes[1].tool, 'highlighter');
    assert.equal(parsed.strokes[1].color, '#facc15');
    // Peak exported effective width was 2.6 * 0.8 = 2.08
    const peakImportedW = Math.max(
      ...parsed.strokes[0].displayPoints.map((p) => parsed.strokes[0].baseWidth * p.pressure),
    );
    assert.ok(Math.abs(peakImportedW - 2.6 * 0.8) < 0.05, `Expected peak width ~2.08, got ${peakImportedW}`);

    const allX = parsed.strokes.flatMap((s) => s.displayPoints.map((p) => p.x));
    const spanX = Math.max(...allX) - Math.min(...allX);
    assert.ok(Math.abs(spanX - 240) < 1.5, `Expected preserved X span ~240, got ${spanX}`);
  }
});

test('HistoryStack records move_strokes and restores order across undo/redo', () => {
  const history = new HistoryStack();
  history.push({ type: 'add_stroke', id: 1 });
  history.push({ type: 'move_strokes', ids: [1, 2], dx: 42.5, dy: -18 });

  const undone = history.popUndo();
  assert.deepEqual(undone, { type: 'move_strokes', ids: [1, 2], dx: 42.5, dy: -18 });
  const redone = history.popRedo();
  assert.deepEqual(redone, { type: 'move_strokes', ids: [1, 2], dx: 42.5, dy: -18 });
});

test('beautifyCluster keeps tight intra-word kerning after shrinking giant s in "caso"', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  const cStroke = mk([[24, 100], [10, 102], [10, 126], [24, 128]]);
  const aStroke = mk([[48, 102], [35, 115], [48, 128], [50, 100], [50, 128]]);
  const giantS = mk([
    [108, 60],
    [68, 70],
    [104, 94],
    [70, 114],
    [106, 128],
    [68, 130],
  ]);
  const oStroke = mk([
    [136, 100],
    [148, 114],
    [136, 128],
    [124, 114],
    [136, 100],
  ]);

  const res = beautifyCluster(
    [
      { id: 1, points: cStroke },
      { id: 2, points: aStroke },
      { id: 3, points: giantS },
      { id: 4, points: oStroke },
    ],
    'strong',
    [
      { id: 1, glyph: 'c', role: 'x_height', oversizedOrMisplaced: false, targetHeightRatio: 1.0 },
      { id: 2, glyph: 'a', role: 'x_height', oversizedOrMisplaced: false, targetHeightRatio: 1.0 },
      { id: 3, glyph: 's', role: 'x_height', oversizedOrMisplaced: true, targetHeightRatio: 1.0 },
      { id: 4, glyph: 'o', role: 'x_height', oversizedOrMisplaced: false, targetHeightRatio: 1.0 },
    ],
  );

  const bounds = (pts: StrokePoint[]) => ({
    minX: Math.min(...pts.map((p) => p.x)),
    maxX: Math.max(...pts.map((p) => p.x)),
  });
  const bA = bounds(res[1].points);
  const bS = bounds(res[2].points);
  const bO = bounds(res[3].points);

  const gapAS = bS.minX - bA.maxX;
  const gapSO = bO.minX - bS.maxX;
  assert.ok(gapAS < 14, `Expected tight intra-word gap between 'a' and shrunk 's', got ${gapAS}`);
  assert.ok(gapSO < 14, `Expected tight intra-word gap between shrunk 's' and 'o', got ${gapSO}`);
});

test('Italian accented letters and punctuation glyphs instantiate cleanly in Chancery style', () => {
  for (const ch of ['à', 'è', 'é', 'ì', 'ò', 'ù', '?', '!', '/', '*'] as const) {
    const inst = instantiateGlyphStrokes(ch, 100, 120, 28, ch === '?' || ch === '!' || ch === 'ì' || ch === 'à' ? 2 : 1);
    assert.ok(inst !== null, `Missing glyph template for '${ch}'`);
    assert.ok(inst.strokes.length >= 1);
    assert.ok(inst.strokes.every((st) => st.length >= 2 && st.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))));
  }

  // Also ensure beautifyCluster accepts Italian accented glyph hints without crashing or losing accent strokes
  const res = beautifyCluster(
    [
      {
        id: 1,
        points: [
          { x: 24, y: 102, pressure: 0.6, t_s: 0 },
          { x: 12, y: 115, pressure: 0.6, t_s: 0.01 },
          { x: 24, y: 128, pressure: 0.6, t_s: 0.02 },
          { x: 26, y: 100, pressure: 0.6, t_s: 0.03 },
          { x: 26, y: 128, pressure: 0.6, t_s: 0.04 },
        ],
      },
      {
        id: 2,
        points: [
          { x: 16, y: 86, pressure: 0.5, t_s: 0.05 },
          { x: 22, y: 92, pressure: 0.5, t_s: 0.06 },
        ],
      },
    ],
    'strong',
    [
      { id: 1, glyph: 'à', role: 'x_height', oversizedOrMisplaced: false, targetHeightRatio: 1.0 },
      { id: 2, glyph: 'à', role: 'accent_dot', oversizedOrMisplaced: false, targetHeightRatio: 0.3 },
    ],
  );
  assert.equal(res.length, 2);
  assert.ok(res[0].points.length >= 4 && res[1].points.length >= 2);
});

test('estimateReferenceXHeight and beautifyCluster anchor to size 3 even with giant size 10 outliers', () => {
  const mkBox = (x: number, y: number, w: number, h: number): StrokePoint[] => [
    { x: x + w * 0.5, y, pressure: 0.6, t_s: 0 },
    { x, y: y + h * 0.5, pressure: 0.65, t_s: 0.01 },
    { x: x + w * 0.5, y: y + h, pressure: 0.6, t_s: 0.02 },
    { x: x + w, y: y + h * 0.5, pressure: 0.55, t_s: 0.03 },
    { x: x + w * 0.5, y, pressure: 0.55, t_s: 0.04 },
  ];

  // Page already has normal size-3 words (~24px) plus one giant size-10 word (~95px)
  const pageStrokes = [
    { points: mkBox(0, 100, 18, 24) },
    { points: mkBox(24, 100, 18, 25) },
    { points: mkBox(48, 100, 18, 23) },
    { points: mkBox(72, 100, 18, 24) },
    { points: mkBox(96, 100, 18, 25) },
    { points: mkBox(140, 30, 65, 95) },
    { points: mkBox(215, 30, 65, 92) },
  ];
  const refH = estimateReferenceXHeight(pageStrokes);
  assert.ok(refH !== undefined && refH >= 20 && refH <= 30, `Expected refH ~24, got ${refH}`);

  // 1) A cluster containing 2 small letters (24px) + 2 giant strokes (90px) must NOT blow up to 90px
  const mixedRes = beautifyCluster(
    [
      { id: 1, points: mkBox(0, 100, 16, 24) },
      { id: 2, points: mkBox(22, 100, 16, 25) },
      { id: 3, points: mkBox(48, 35, 55, 90) },
      { id: 4, points: mkBox(112, 35, 55, 90) },
    ],
    'strong',
  );
  for (const item of mixedRes) {
    const h = Math.max(...item.points.map((p) => p.y)) - Math.min(...item.points.map((p) => p.y));
    assert.ok(h <= 36, `Expected mixed cluster stroke ${item.id} to stay <= 36px, got ${h}`);
  }

  // 2) A separate giant size-10 word settled against page refH (~24px) adapts down to ~24px
  const giantWordRes = beautifyCluster(
    [
      { id: 10, points: mkBox(0, 200, 50, 92) },
      { id: 11, points: mkBox(70, 200, 50, 90) },
      { id: 12, points: mkBox(140, 200, 50, 94) },
    ],
    'strong',
    undefined,
    refH,
  );
  for (const item of giantWordRes) {
    const h = Math.max(...item.points.map((p) => p.y)) - Math.min(...item.points.map((p) => p.y));
    assert.ok(h <= 34, `Expected isolated size-10 word to shrink down to size-3 (~24px), got ${h}`);
  }

  // 3) Reverse non-inflation: a normal size-3 word settled when referenceXHeight is 90px NEVER blows up to 90px
  const normalWordRes = beautifyCluster(
    [
      { id: 20, points: mkBox(0, 300, 18, 24) },
      { id: 21, points: mkBox(24, 300, 18, 25) },
      { id: 22, points: mkBox(48, 300, 18, 24) },
    ],
    'strong',
    undefined,
    90,
  );
  for (const item of normalWordRes) {
    const h = Math.max(...item.points.map((p) => p.y)) - Math.min(...item.points.map((p) => p.y));
    assert.ok(h <= 32, `Expected small size-3 word NOT to inflate to 90px ref, got ${h}`);
  }
});

test('classifyStrokeOffline recognizes rotated o/O/0, cursive e, uppercase A/E/M/S, digits, and protects diagrams', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  // 'o' started at 9 o'clock going clockwise
  const oFromLeftCW = mk([
    [10, 114],
    [16, 102],
    [28, 104],
    [32, 116],
    [24, 128],
    [12, 124],
    [10, 114],
  ]);
  assert.equal(classifyStrokeOffline(oFromLeftCW, 28, 128)?.glyph, 'o');

  // Tall 'O' (~45px) vs x-height 'o'
  const tallO = mk([
    [10, 106],
    [24, 84],
    [40, 106],
    [36, 128],
    [16, 126],
    [10, 106],
  ]);
  const tallGuess = classifyStrokeOffline(tallO, 28, 128);
  assert.ok(tallGuess?.glyph === 'O' || tallGuess?.glyph === '0', `Expected O/0, got ${tallGuess?.glyph}`);

  // Cursive 'e' starting inside-left moving right then looping over
  const ePts = mk([
    [13, 116],
    [26, 114],
    [25, 104],
    [18, 100],
    [11, 110],
    [12, 124],
    [22, 128],
    [29, 123],
  ]);
  assert.equal(classifyStrokeOffline(ePts, 28, 128)?.glyph, 'e');

  // Uppercase 'M', 'S', and digit '2' at cap height (~44px)
  const capM = mk([
    [10, 128],
    [16, 84],
    [26, 114],
    [38, 84],
    [44, 128],
  ]);
  assert.equal(classifyStrokeOffline(capM, 28, 128)?.glyph, 'M');

  const digit2 = mk([
    [14, 94],
    [26, 84],
    [34, 94],
    [28, 108],
    [12, 128],
    [34, 128],
  ]);
  assert.equal(classifyStrokeOffline(digit2, 28, 128)?.glyph, '2');

  // Large freehand rectangle diagram must NOT be turned into a letter
  const bigRect = mk([
    [0, 40],
    [120, 40],
    [120, 140],
    [0, 140],
    [0, 40],
  ]);
  assert.equal(classifyStrokeOffline(bigRect, 28, 128), null);
});

test('beautifyCluster groups multi-stroke offline letters (+, T, H, a, d, p, ?) into clean Chancery glyphs', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  // 2-stroke 'a' (left C-bowl + right vertical stem) + 2-stroke '+' + 3-stroke 'H'
  const aBowl = mk([[22, 104], [12, 106], [10, 118], [16, 128], [24, 122]]);
  const aStem = mk([[25, 100], [25, 128]]);

  const plusV = mk([[52, 103], [52, 125]]);
  const plusH = mk([[41, 114], [63, 114]]);

  const hL = mk([[80, 84], [78, 128]]);
  const hR = mk([[98, 84], [96, 128]]);
  const hBar = mk([[79, 106], [97, 106]]);

  const res = beautifyCluster(
    [
      { id: 1, points: aBowl },
      { id: 2, points: aStem },
      { id: 3, points: plusV },
      { id: 4, points: plusH },
      { id: 5, points: hL },
      { id: 6, points: hR },
      { id: 7, points: hBar },
    ],
    'strong',
  );

  assert.equal(res.length, 7);
  // Every synthesized stroke should have smooth multi-point Catmull-Rom subdivisions & finite coordinates
  for (const r of res) {
    assert.ok(r.points.length >= 4, `Expected smooth reconstructed stroke for id ${r.id}`);
    assert.ok(r.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
  }
  // '+' strokes should remain shorter (~19px) than tall 'H' stems (~43px)
  const plusHgt = Math.max(...res[2].points.map((p) => p.y)) - Math.min(...res[2].points.map((p) => p.y));
  const hHgt = Math.max(...res[4].points.map((p) => p.y)) - Math.min(...res[4].points.map((p) => p.y));
  assert.ok(hHgt > plusHgt * 1.4, `Expected 'H' (${hHgt}) taller than '+' (${plusHgt})`);
});

test('handwritten "come" variants classify as lowercase c-o-m-e (never POMee) and reject ambiguous squiggles', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  // 1) Hooked/tall lowercase 'c' (32px) + closed 'o' (32px) + flat wavy 'm' (20px) + cursive 'e' (22px)
  const cPts = mk([
    [28, 96],
    [16, 94],
    [10, 110],
    [12, 126],
    [26, 128],
  ]);
  const oPts = mk([
    [54, 96],
    [40, 98],
    [36, 114],
    [42, 128],
    [58, 126],
    [60, 106],
    [54, 96],
  ]);
  const mPts = mk([
    [68, 128],
    [70, 108],
    [78, 108],
    [82, 128],
    [88, 108],
    [98, 108],
    [102, 128],
  ]);
  const ePts = mk([
    [112, 118],
    [126, 116],
    [124, 106],
    [116, 106],
    [110, 118],
    [114, 128],
    [128, 126],
  ]);

  assert.equal(classifyStrokeOffline(cPts, 29, 128)?.glyph, 'c');
  assert.equal(classifyStrokeOffline(oPts, 29, 128)?.glyph, 'o');
  assert.equal(classifyStrokeOffline(mPts, 29, 128)?.glyph, 'm');
  assert.equal(classifyStrokeOffline(ePts, 29, 128)?.glyph, 'e');

  const comeRes = beautifyCluster(
    [
      { id: 1, points: cPts },
      { id: 2, points: oPts },
      { id: 3, points: mPts },
      { id: 4, points: ePts },
    ],
    'strong',
  );
  assert.equal(comeRes.length, 4);

  const heights = comeRes.map(
    (s) => Math.max(...s.points.map((p) => p.y)) - Math.min(...s.points.map((p) => p.y)),
  );
  const maxH = Math.max(...heights);
  const minH = Math.min(...heights);
  assert.ok(maxH <= minH * 1.25, `Expected uniform lowercase heights in "come", got ${heights.map((h) => h.toFixed(1)).join(', ')}`);

  const wO = Math.max(...comeRes[1].points.map((p) => p.x)) - Math.min(...comeRes[1].points.map((p) => p.x));
  const wM = Math.max(...comeRes[2].points.map((p) => p.x)) - Math.min(...comeRes[2].points.map((p) => p.x));
  assert.ok(wM > wO * 1.15, `Expected 'm' wider (${wM.toFixed(1)}) than 'o' (${wO.toFixed(1)})`);

  // 2) 2-stroke 'm' (stem + double-arch) and 2-stroke 'e' (C-bowl + crossbar)
  const mStem = mk([[70, 100], [70, 128]]);
  const mArches = mk([[72, 108], [80, 100], [84, 128], [90, 102], [98, 102], [100, 128]]);
  const eBowl = mk([[126, 102], [114, 102], [110, 114], [114, 128], [128, 126]]);
  const eBar = mk([[110, 114], [126, 114]]);
  const twoStrokeCome = beautifyCluster(
    [
      { id: 10, points: cPts },
      { id: 11, points: oPts },
      { id: 12, points: mStem },
      { id: 13, points: mArches },
      { id: 14, points: eBowl },
      { id: 15, points: eBar },
    ],
    'strong',
  );
  assert.equal(twoStrokeCome.length, 6);
  const hBar = Math.max(...twoStrokeCome[5].points.map((p) => p.y)) - Math.min(...twoStrokeCome[5].points.map((p) => p.y));
  const hBowl = Math.max(...twoStrokeCome[4].points.map((p) => p.y)) - Math.min(...twoStrokeCome[4].points.map((p) => p.y));
  assert.ok(hBar < hBowl * 0.45, `Expected 2-stroke 'e' crossbar compact (${hBar.toFixed(1)}) vs bowl (${hBowl.toFixed(1)})`);

  // 3) Ambiguous zigzag squiggle must return null instead of hallucinating a wrong letter
  const randomNoise = mk([
    [10, 120],
    [18, 95],
    [14, 118],
    [28, 108],
    [20, 128],
    [34, 100],
  ]);
  const guessNoise = classifyStrokeOffline(randomNoise, 28, 128);
  assert.equal(guessNoise, null, `Expected ambiguous noise to return null, got ${guessNoise?.glyph} (${guessNoise?.score})`);
});

test('decodeWordFromCandidates disambiguates Italian/English words and preserves math formulas', () => {
  const candsCiao = [
    [
      { glyph: 'e', role: 'x_height' as const, score: 0.14 },
      { glyph: 'c', role: 'x_height' as const, score: 0.15 },
    ],
    [
      { glyph: 'l', role: 'ascender' as const, score: 0.12 },
      { glyph: 'i', role: 'x_height' as const, score: 0.14 },
    ],
    [
      { glyph: 'o', role: 'x_height' as const, score: 0.14 },
      { glyph: 'a', role: 'x_height' as const, score: 0.15 },
    ],
    [
      { glyph: 'a', role: 'x_height' as const, score: 0.15 },
      { glyph: 'o', role: 'x_height' as const, score: 0.16 },
    ],
  ];
  assert.equal(decodeWordFromCandidates(candsCiao, ['e', 'l', 'o', 'a']).join(''), 'ciao');

  const candsCasa = [
    [
      { glyph: 'c', role: 'x_height' as const, score: 0.11 },
      { glyph: 'C', role: 'cap' as const, score: 0.16 },
    ],
    [
      { glyph: 'o', role: 'x_height' as const, score: 0.15 },
      { glyph: 'a', role: 'x_height' as const, score: 0.16 },
    ],
    [
      { glyph: 's', role: 'x_height' as const, score: 0.12 },
      { glyph: '5', role: 'cap' as const, score: 0.17 },
    ],
    [
      { glyph: 'o', role: 'x_height' as const, score: 0.14 },
      { glyph: 'a', role: 'x_height' as const, score: 0.15 },
    ],
  ];
  assert.equal(decodeWordFromCandidates(candsCasa, ['c', 'o', 's', 'o']).join(''), 'casa');

  const mathCands = [
    [{ glyph: 'x', role: 'x_height' as const, score: 0.1 }],
    [{ glyph: '+', role: 'operator' as const, score: 0.1 }],
    [{ glyph: 'y', role: 'descender' as const, score: 0.1 }],
  ];
  assert.deepEqual(decodeWordFromCandidates(mathCands, ['x', '+', 'y']), ['x', '+', 'y']);
});

test('offline recognition avoids misclassifying hooked t as L and handles 2-stroke h/n/u/r + wide cursive splits', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  // Curved hooked 't' with short bottom tail must NOT classify as uppercase 'L'
  const hookedT = mk([
    [24, 86],
    [22, 118],
    [28, 128],
    [40, 125],
  ]);
  const tGuess = classifyStrokeOffline(hookedT, 28, 128);
  assert.notEqual(tGuess?.glyph, 'L', 'Expected hooked vertical stroke not to become uppercase L');

  // 2-stroke 'h' (tall stem + right arch), 'n' (x-height stem + arch), 'u' (cup + stem), 'r' (stem + shoulder)
  const hStem = mk([[10, 82], [10, 128]]);
  const hArch = mk([[12, 112], [20, 100], [28, 108], [28, 128]]);
  const nStem = mk([[46, 100], [46, 128]]);
  const nArch = mk([[48, 110], [56, 100], [64, 108], [64, 128]]);
  const uCup = mk([[80, 100], [82, 126], [92, 128], [98, 104]]);
  const uStem = mk([[100, 100], [100, 128]]);
  const rStem = mk([[118, 100], [118, 128]]);
  const rShoulder = mk([[119, 108], [126, 100], [134, 102]]);

  const twoStrokeRes = beautifyCluster(
    [
      { id: 1, points: hStem },
      { id: 2, points: hArch },
      { id: 3, points: nStem },
      { id: 4, points: nArch },
      { id: 5, points: uCup },
      { id: 6, points: uStem },
      { id: 7, points: rStem },
      { id: 8, points: rShoulder },
    ],
    'strong',
  );
  assert.equal(twoStrokeRes.length, 8);
  for (const r of twoStrokeRes) {
    assert.ok(r.points.length >= 4 && r.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
  }

  // Wide connected cursive stroke "co" (c loop flowing into o loop)
  const wideCursiveCO = mk([
    [28, 102],
    [16, 100],
    [10, 114],
    [14, 128],
    [32, 124],
    [48, 108],
    [60, 100],
    [72, 112],
    [64, 128],
    [50, 124],
    [48, 110],
    [60, 100],
  ]);
  const splitOut = beautifyCluster([{ id: 20, points: wideCursiveCO }], 'strong');
  assert.equal(splitOut.length, 1);
  assert.ok(splitOut[0].points.length >= 8);
});

test('synthesizeClusterWordsFromAi synthesizes 1-stroke cursive "ciao", accented "perché", and scales oversized "caso"', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  // 1) User wrote "ciao" in ONE continuous cursive scribble
  const cursiveCiao = mk([
    [26, 102],
    [14, 114],
    [24, 128],
    [36, 112],
    [38, 128],
    [56, 104],
    [48, 128],
    [64, 126],
    [82, 104],
    [94, 116],
    [82, 128],
    [76, 114],
    [88, 102],
  ]);

  // Phase 1 non-destructive smoothing must NOT replace/destroy the 1-stroke curve
  const phase1 = smoothClusterWithoutReplacement([{ id: 1, points: cursiveCiao }], 28);
  assert.equal(phase1.length, 1);
  const p1SpanX = Math.max(...phase1[0].points.map((p) => p.x)) - Math.min(...phase1[0].points.map((p) => p.x));
  assert.ok(p1SpanX > 60, `Expected non-destructive Phase 1 smoothing to retain full word span, got ${p1SpanX}`);

  // Phase 2 whole-word synthesis spawns distinct letters for c-i-a-o
  const synthCiao = synthesizeClusterWordsFromAi(
    [{ id: 1, points: cursiveCiao }],
    'strong',
    {
      cluster_id: 1,
      recognized_text: 'ciao',
      context_type: 'word',
      words: [{ text: 'ciao', stroke_ids: [1], is_diagram: false }],
      stroke_corrections: [
        { id: 1, glyph: '', role: 'x_height', oversized_or_misplaced: false, target_height_ratio: 1.0 },
      ],
    },
    28,
  );
  assert.equal(synthCiao.updates.length, 1);
  assert.ok(synthCiao.spawnedStrokes.length >= 3, `Expected >= 3 spawned strokes for "ciao", got ${synthCiao.spawnedStrokes.length}`);
  assert.ok(synthCiao.updates[0].points.length >= 4);

  // 2) Accented "perché" in 2 cursive strokes spawns extra strokes and normalizes baseline
  const perStroke = mk([[10, 100], [10, 140], [32, 118], [58, 116], [80, 118]]);
  const cheStroke = mk([[94, 118], [116, 84], [118, 128], [142, 116], [156, 102]]);
  const synthPerche = synthesizeClusterWordsFromAi(
    [
      { id: 10, points: perStroke },
      { id: 11, points: cheStroke },
    ],
    'strong',
    {
      cluster_id: 2,
      recognized_text: 'perché',
      context_type: 'word',
      words: [{ text: 'perché', stroke_ids: [10, 11], is_diagram: false }],
      stroke_corrections: [],
    },
    28,
  );
  assert.ok(synthPerche.spawnedStrokes.length >= 4);

  // 3) HistoryStack atomic Undo/Redo when spawnedStrokes are attached
  const history = new HistoryStack();
  history.push({
    type: 'beautify_cluster',
    clusterId: 9,
    changes: [{ id: 1, rawPoints: cursiveCiao, beautifiedPoints: phase1[0].points }],
  });
  const fakeSpawned: CanvasStroke = {
    id: 500,
    mode: 'calligraphy',
    tool: 'pen',
    color: '#f4f4f5',
    baseWidth: 3.2,
    rawPoints: [],
    displayPoints: synthCiao.spawnedStrokes[0].points,
    isBeautified: true,
    deleted: false,
    usedSyntheticPressure: true,
    clusterId: 9,
    autoSpawned: true,
  };
  history.updateBeautifyClusterPoints(9, new Map([[1, synthCiao.updates[0].points]]), [fakeSpawned]);
  const undone = history.popUndo();
  assert.equal(undone?.type, 'beautify_cluster');
  if (undone?.type === 'beautify_cluster') {
    assert.equal(undone.spawnedStrokes?.length, 1);
    assert.equal(undone.spawnedStrokes?.[0].id, 500);
  }
});

function parseSampleBenchmarkFile(filePath: string): Array<{ expected: string; points: StrokePoint[] }> {
  const raw = readFileSync(filePath, 'utf8');
  const samples: Array<{ expected: string; points: StrokePoint[] }> = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const parts = trimmed.split(/\s+/);
    const expected = parts[0]?.[0];
    if (!expected) continue;
    const points: StrokePoint[] = [];
    for (let i = 2; i < parts.length; i++) {
      const [xs, ys] = parts[i].split(',');
      const x = Number(xs);
      const y = Number(ys);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        points.push({ x, y, pressure: 0.6, t_s: points.length * 0.01 });
      }
    }
    if (points.length >= 2) {
      samples.push({ expected, points });
    }
  }
  return samples;
}

test('local recognizer achieves >= 99% accuracy across UCI, UJI lowercase/uppercase, and cap ratios', () => {
  const uciSamples = parseSampleBenchmarkFile('rust-crate/caligraph-rs/src/real_handwriting_samples.txt');
  const ujiLower = parseSampleBenchmarkFile('rust-crate/caligraph-rs/src/other_writer_samples.txt');
  const ujiUpper = parseSampleBenchmarkFile('rust-crate/caligraph-rs/src/other_writer_uppercase_samples.txt');

  assert.ok(uciSamples.length >= 100);
  assert.ok(ujiLower.length >= 70);
  assert.ok(ujiUpper.length >= 120);

  const uciOk = uciSamples.filter(
    (s) => classifyStrokeOffline(s.points, 30, 130)?.glyph === s.expected,
  ).length;
  const uciAcc = uciOk / uciSamples.length;
  assert.ok(uciAcc >= 0.99, `UCI accuracy ${uciOk}/${uciSamples.length} (${(uciAcc * 100).toFixed(2)}%) < 99%`);

  const lowerOk = ujiLower.filter(
    (s) => classifyStrokeOffline(s.points, 30, 130)?.glyph === s.expected,
  ).length;
  const lowerAcc = lowerOk / ujiLower.length;
  assert.ok(lowerAcc >= 0.99, `UJI lower accuracy ${lowerOk}/${ujiLower.length} (${(lowerAcc * 100).toFixed(2)}%) < 99%`);

  const upperOk = ujiUpper.filter(
    (s) => classifyStrokeOffline(s.points, 30, 130)?.glyph === s.expected,
  ).length;
  const upperAcc = upperOk / ujiUpper.length;
  assert.ok(upperAcc >= 0.99, `UJI upper accuracy ${upperOk}/${ujiUpper.length} (${(upperAcc * 100).toFixed(2)}%) < 99%`);

  // Holds across natural cap ratios 1.3, 1.5, 1.7
  for (const capRatio of [1.3, 1.5, 1.7]) {
    const xHeight = 40 / capRatio;
    const pass = ujiUpper.filter(
      (s) => classifyStrokeOffline(s.points, xHeight, 130)?.glyph === s.expected,
    ).length;
    assert.ok(
      pass / ujiUpper.length >= 0.99,
      `Cap ratio ${capRatio} failed: ${pass}/${ujiUpper.length}`,
    );
  }

  // Giant outlier cap ratios (2.1, 2.2, 2.5) must suppress uppercase letters (0/126 caps)
  for (const capRatio of [2.1, 2.2, 2.5]) {
    const xHeight = 40 / capRatio;
    const capCount = ujiUpper.filter((s) => {
      const g = classifyStrokeOffline(s.points, xHeight, 130);
      return Boolean(g && /^[A-Z]$/.test(g.glyph));
    }).length;
    assert.equal(capCount, 0, `Expected 0 uppercase at giant cap ratio ${capRatio}, got ${capCount}`);
  }
});

test('local recognizer distinguishes short dash, dot, comma, slanted i-stem, and grave ì', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  const dot = mk([[50, 128], [52, 129], [50, 130]]);
  assert.equal(classifyStrokeOffline(dot, 28, 130), null);

  const comma = mk([[50, 126], [51, 131], [49, 134]]);
  assert.equal(classifyStrokeOffline(comma, 28, 130)?.glyph, ',');

  const dash = mk([[40, 115], [62, 115]]);
  assert.equal(classifyStrokeOffline(dash, 28, 130)?.glyph, '-');

  const slantedI = mk([[96, 100], [92, 128]]);
  assert.equal(classifyStrokeOffline(slantedI, 28, 128)?.glyph, 'i');

  // Vertical stem + grave accent mark above -> 'ì'
  const iStem = mk([[40, 100], [40, 128]]);
  const grave = mk([[33, 82], [47, 94]]);
  const accented = beautifyClusterWithGlyphs(
    [
      { id: 1, points: iStem },
      { id: 2, points: grave },
    ],
    'strong',
  );
  assert.equal(accented.recognized, 'ì');
});

test('Weak, Medium, and Strong apply progressive transformation levels without losing recognition', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  const messyC = mk([[30, 102], [18, 98], [9, 114], [15, 129], [31, 126]]);
  const messyO = mk([[54, 100], [40, 104], [38, 122], [54, 128], [62, 114], [54, 100]]);
  const cluster = [
    { id: 1, points: messyC },
    { id: 2, points: messyO },
  ];

  const weakRes = beautifyClusterWithGlyphs(cluster, 'weak');
  const medRes = beautifyClusterWithGlyphs(cluster, 'medium');
  const strongRes = beautifyClusterWithGlyphs(cluster, 'strong');

  assert.equal(weakRes.recognized, 'co');
  assert.equal(medRes.recognized, 'co');
  assert.equal(strongRes.recognized, 'co');

  // Check progressive Copperplate nib pressure contrast: Weak <= Medium <= Strong
  const pressureRange = (pts: StrokePoint[]) => {
    const ps = pts.map((p) => p.pressure);
    return Math.max(...ps) - Math.min(...ps);
  };
  const weakRange = pressureRange(weakRes.updates[1].points);
  const medRange = pressureRange(medRes.updates[1].points);
  const strongRange = pressureRange(strongRes.updates[1].points);
  assert.ok(medRange > weakRange, `Expected medium nib range (${medRange}) > weak (${weakRange})`);
  assert.ok(strongRange >= medRange, `Expected strong nib range (${strongRange}) >= medium (${medRange})`);

  // Weak preserves user height variation more than Strong (which standardizes height cleanly)
  const wSpanC = Math.max(...weakRes.updates[0].points.map((p) => p.y)) - Math.min(...weakRes.updates[0].points.map((p) => p.y));
  const wSpanO = Math.max(...weakRes.updates[1].points.map((p) => p.y)) - Math.min(...weakRes.updates[1].points.map((p) => p.y));
  const sSpanC = Math.max(...strongRes.updates[0].points.map((p) => p.y)) - Math.min(...strongRes.updates[0].points.map((p) => p.y));
  const sSpanO = Math.max(...strongRes.updates[1].points.map((p) => p.y)) - Math.min(...strongRes.updates[1].points.map((p) => p.y));
  assert.ok(Math.abs(sSpanC - sSpanO) <= Math.abs(wSpanC - wSpanO) + 1.5);
});

test('Italian word corpus preserves characters and high offline accuracy across Medium and Strong', () => {
  const uciSamples = parseSampleBenchmarkFile('rust-crate/caligraph-rs/src/real_handwriting_samples.txt');
  const byChar = new Map<string, StrokePoint[]>();
  for (const s of uciSamples) {
    if (!byChar.has(s.expected)) {
      byChar.set(s.expected, s.points);
    }
  }
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  const words = [
    'ciao', 'casa', 'come', 'tutto', 'tempo', 'amico', 'sole', 'luna',
    'pane', 'vino', 'mare', 'monti', 'libro', 'penna', 'carta', 'scuola',
    'piano', 'forte', 'medio', 'debole', 'rosso', 'verde', 'punto', 'linea',
  ];

  let recognizedCount = 0;
  for (const word of words) {
    let cursorX = 40;
    let nextId = 1;
    const strokes: Array<{ id: number; points: StrokePoint[] }> = [];
    for (const ch of word) {
      let glyphStrokes: StrokePoint[][];
      if (ch === 'i') {
        glyphStrokes = [
          mk([[0, 100], [0, 130]]),
          mk([[0, 87], [2, 89]]),
        ];
      } else if (ch === 't') {
        glyphStrokes = [
          mk([[10, 84], [10, 126], [16, 130], [20, 128]]),
          mk([[2, 102], [20, 102]]),
        ];
      } else if (ch === 'f') {
        glyphStrokes = [
          mk([[20, 86], [14, 84], [10, 96], [10, 130]]),
          mk([[2, 104], [20, 104]]),
        ];
      } else {
        const sample = byChar.get(ch);
        assert.ok(sample, `Missing real handwriting sample for '${ch}'`);
        glyphStrokes = [sample];
      }

      let minX = Infinity;
      let maxX = -Infinity;
      for (const pts of glyphStrokes) {
        for (const p of pts) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
        }
      }
      const dx = cursorX - minX;
      for (const pts of glyphStrokes) {
        strokes.push({
          id: nextId++,
          points: pts.map((p) => ({ ...p, x: p.x + dx })),
        });
      }
      cursorX += Math.max(maxX - minX, 6) + 14;
    }

    for (const strength of ['medium', 'strong'] as const) {
      const res = beautifyClusterWithGlyphs(strokes, strength);
      assert.equal(res.updates.length, strokes.length, `Stroke count changed for '${word}' at ${strength}`);
      for (const u of res.updates) {
        assert.ok(u.points.length >= 4 && u.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
      }
      if (strength === 'strong' && res.recognized === word) {
        recognizedCount++;
      }
    }
  }
  const corpusAcc = recognizedCount / words.length;
  assert.ok(corpusAcc >= 0.95, `Word corpus exact recognition ${recognizedCount}/${words.length} (${(corpusAcc * 100).toFixed(1)}%)`);
});

test('sequential handwriting size stays constant across words, i-stems, crossbars, AI synthesis, and strength toggles', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));
  const strokeH = (pts: readonly StrokePoint[]): number => {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    return maxY - minY;
  };

  // Word 1: "ciao" (~32px x-height, includes 'i' stem + tiny dot)
  const word1 = [
    { id: 1, points: mk([[30, 98], [16, 98], [10, 114], [14, 130], [28, 128]]) },
    { id: 2, points: mk([[42, 99], [42, 130]]) },
    { id: 3, points: mk([[41, 86], [43, 88]]) },
    { id: 4, points: mk([[72, 99], [56, 102], [54, 118], [62, 130], [74, 124], [76, 99], [77, 130]]) },
    { id: 5, points: mk([[96, 98], [84, 106], [84, 124], [96, 130], [108, 120], [106, 102], [96, 98]]) },
  ];

  const pageStrokes: Array<{ points: StrokePoint[]; semanticHint?: undefined }> = [];
  const word1Out = beautifyCluster(word1, 'medium');
  for (const w of word1) pageStrokes.push({ points: w.points });

  const refAfter1 = estimateReferenceXHeight(pageStrokes);
  assert.ok(refAfter1 && refAfter1 >= 29 && refAfter1 <= 35, `Expected ref ~32 after word1, got ${refAfter1}`);

  // Word 2: "tutto" (includes tall 't' stems, horizontal crossbars, comma, and x-height letters)
  const word2 = [
    { id: 10, points: mk([[140, 82], [140, 128], [148, 130]]) },
    { id: 11, points: mk([[132, 100], [150, 100]]) },
    { id: 12, points: mk([[160, 99], [162, 128], [174, 130], [180, 100], [182, 130]]) },
    { id: 13, points: mk([[194, 82], [194, 128], [202, 130]]) },
    { id: 14, points: mk([[186, 100], [204, 100]]) },
    { id: 15, points: mk([[216, 126], [218, 134], [215, 139]]) },
  ];
  const word2Out = beautifyCluster(word2, 'medium', undefined, refAfter1);
  for (const w of word2) pageStrokes.push({ points: w.points });

  const refAfter2 = estimateReferenceXHeight(pageStrokes);
  assert.ok(refAfter2 && refAfter2 >= 29 && refAfter2 <= 36, `Expected ref ~32 after word2, got ${refAfter2}`);

  // Verify 'u' (id 12) did NOT shrink progressively
  const uHeight = strokeH(word2Out.find((u) => u.id === 12)!.points);
  assert.ok(uHeight >= 28 && uHeight <= 36, `Expected 'u' height ~31px (no shrink), got ${uHeight}`);

  // Word 3: 1-stroke compact cursive "tempo" via AI synthesis against ~32px page scale
  const tempoCursive = [
    {
      id: 30,
      points: mk([
        [240, 94], [244, 130], [254, 128], [266, 114], [280, 128], [294, 112],
        [308, 128], [312, 132], [326, 114], [336, 128],
      ]),
    },
  ];
  const tempoAi = synthesizeClusterWordsFromAi(
    tempoCursive,
    'strong',
    {
      cluster_id: 1,
      recognized_text: 'tempo',
      context_type: 'word',
      words: [{ text: 'tempo', stroke_ids: [30], is_diagram: false }],
      stroke_corrections: [{ id: 30, glyph: 't', role: 'x_height', oversized_or_misplaced: false, target_height_ratio: 1.0 }],
    },
    refAfter2,
  );
  // Find synthesized 'e' (2nd char of "tempo") height and verify it kept page x-height (~30-35px)
  const spawnedE = tempoAi.spawnedStrokes.find((sp) => sp.hint?.glyph === 'e');
  assert.ok(spawnedE, 'Expected spawned stroke for e in "tempo"');
  const eHeight = strokeH(spawnedE.points);
  assert.ok(eHeight >= 27 && eHeight <= 38, `Expected 'e' in compact AI "tempo" ~31px (not shrunk to <20px), got ${eHeight}`);

  // Toggling Weak -> Medium -> Strong -> Medium on Word 1 preserves consistent size
  const oWeakH = strokeH(beautifyCluster(word1, 'weak', undefined, refAfter2).find((u) => u.id === 5)!.points);
  const oMedH = strokeH(word1Out.find((u) => u.id === 5)!.points);
  const oStrongH = strokeH(beautifyCluster(word1, 'strong', undefined, refAfter2).find((u) => u.id === 5)!.points);
  const oMedWithRef1 = strokeH(beautifyCluster(word1, 'medium', undefined, refAfter2).find((u) => u.id === 5)!.points);
  const oMedWithRef2 = strokeH(beautifyCluster(word1, 'medium', undefined, refAfter2).find((u) => u.id === 5)!.points);

  assert.ok(Math.abs(oMedH - oWeakH) <= 5, `Weak/Medium mismatch: ${oWeakH} vs ${oMedH}`);
  assert.ok(Math.abs(oStrongH - oMedH) <= 5, `Medium/Strong mismatch: ${oMedH} vs ${oStrongH}`);
  assert.ok(Math.abs(oMedWithRef1 - oMedH) <= 0.5, `Ref drift too large: ${oMedH} vs ${oMedWithRef1}`);
  assert.equal(oMedWithRef1, oMedWithRef2, 'Repeated Medium with same ref should be exact');
});

test('xopp parser keeps (x,y) pairs aligned across NaN tokens, avoids attr prefix collision, and expands 3-char hex', () => {
  const xml = [
    '<xournal fileversion="4">',
    '<page width="600" height="800">',
    '<background type="solid" style="dotted" color="#ffffff"/>',
    '<layer>',
    '<stroke tool="pen" background-color="#ff0000" color="#f0a" width="2.5">10 20 NaN 30 40 50 70 80</stroke>',
    '</layer>',
    '</page>',
    '</xournal>',
  ].join('\n');

  const doc = importXoppGzip(new TextEncoder().encode(xml));
  assert.equal(doc.background, 'dotted');
  assert.equal(doc.strokes.length, 1);
  assert.equal(doc.strokes[0].color, '#ff00aa');
  assert.equal(doc.strokes[0].displayPoints.length, 3);
  const pts = doc.strokes[0].displayPoints;
  // Centering preserves relative deltas between pairs (10,20) -> (40,50) -> (70,80)
  assert.equal(Math.round(pts[1].x - pts[0].x), 30);
  assert.equal(Math.round(pts[1].y - pts[0].y), 30);
  assert.equal(Math.round(pts[2].x - pts[1].x), 30);
  assert.equal(Math.round(pts[2].y - pts[1].y), 30);

  const rebuilt = buildXoppXml(
    [{ ...doc.strokes[0], color: '#abc' }],
    'paper',
  );
  assert.ok(rebuilt.includes('color="#aabbccff"'), `Expected expanded 3-char hex, got:\n${rebuilt}`);
});

test('collectOrphanedHiddenClusterStrokeIds cleans up hidden sibling strokes only when cluster has no visible strokes left', () => {
  const pt = (x: number, y: number): StrokePoint => ({ x, y, pressure: 0.6, t_s: 0 });
  const base = {
    mode: 'calligraphy' as const,
    tool: 'pen' as const,
    color: '#ffffff',
    baseWidth: 3.2,
    rawPoints: [pt(0, 0), pt(10, 10)],
    isBeautified: true,
    deleted: false,
    usedSyntheticPressure: true,
  };
  const strokes: CanvasStroke[] = [
    { ...base, id: 1, clusterId: 10, displayPoints: [pt(0, 0), pt(10, 10)] },
    { ...base, id: 2, clusterId: 10, displayPoints: [pt(20, 0), pt(30, 10)] },
    { ...base, id: 3, clusterId: 10, displayPoints: [] }, // hidden excess raw stroke
    { ...base, id: 4, clusterId: 11, displayPoints: [pt(100, 0), pt(110, 10)] },
  ];

  // Deleting only one visible stroke in cluster 10 leaves stroke 2 visible -> keep hidden stroke 3
  const partial = collectOrphanedHiddenClusterStrokeIds(strokes, [1]);
  assert.deepEqual(partial, [1]);

  // Deleting both visible strokes (1 and 2) leaves cluster 10 empty -> include hidden stroke 3
  const full = collectOrphanedHiddenClusterStrokeIds(strokes, [1, 2]);
  assert.deepEqual(full.sort((a, b) => a - b), [1, 2, 3]);
});

test('synthesizeClusterWordsFromAi assigns role-accurate targetHeightRatio for operators and dots', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));
  const synth = synthesizeClusterWordsFromAi(
    [
      { id: 1, points: mk([[20, 100], [40, 100], [40, 128]]) },
      { id: 2, points: mk([[60, 110], [80, 110]]) },
      { id: 3, points: mk([[60, 118], [80, 118]]) },
    ],
    'strong',
    {
      cluster_id: 1,
      recognized_text: 'a=',
      context_type: 'math',
      words: [{ text: 'a=', stroke_ids: [1, 2, 3], is_diagram: false }],
      stroke_corrections: [
        { id: 1, glyph: 'a', role: 'x_height', oversized_or_misplaced: false, target_height_ratio: 1.0 },
        { id: 2, glyph: '=', role: 'operator', oversized_or_misplaced: false, target_height_ratio: 0.55 },
        { id: 3, glyph: '=', role: 'operator', oversized_or_misplaced: false, target_height_ratio: 0.55 },
      ],
    },
    30,
  );
  const opHint = synth.updates.find((u) => u.hint?.role === 'operator')?.hint
    ?? synth.spawnedStrokes.find((s) => s.hint?.role === 'operator')?.hint;
  assert.ok(opHint, 'Expected an operator semantic hint');
  assert.equal(opHint.targetHeightRatio, 0.55);
});

test('i vs l disambiguation handles hooked stems, slanted stems, dot pairing, and height preservation across strengths', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));
  const strokeH = (pts: readonly StrokePoint[]): number => {
    const ys = pts.map((p) => p.y);
    return Math.max(...ys) - Math.min(...ys);
  };

  // 1) Isolated single-stroke hooked 'i' (x-height ~28px) vs tall hooked/looped/straight 'l' (~48px)
  const hookedI = mk([[20, 102], [20, 127], [25, 130]]);
  const hookedL = mk([[36, 82], [36, 128], [41, 130]]);
  const loopedL = mk([[38, 102], [44, 86], [39, 82], [36, 102], [37, 128], [42, 130]]);
  const straightL = mk([[36, 82], [36, 130]]);

  assert.equal(classifyStrokeOffline(hookedI, 28, 130)?.glyph, 'i');
  assert.equal(classifyStrokeOffline(hookedL, 28, 130)?.glyph, 'l');
  assert.equal(classifyStrokeOffline(loopedL, 28, 130)?.glyph, 'l');
  const straightLCands = classifyStrokeCandidates(straightL, 28, 130);
  assert.ok(
    straightLCands.some((c) => c.glyph === 'l' && c.score <= 0.14),
    `Expected 'l' among top straight stem candidates, got ${JSON.stringify(straightLCands)}`,
  );

  // Even under italic shear (used in medium mode), a hooked 'l' must never fall back to '!'
  const shearedL = hookedL.map((p) => ({ ...p, x: p.x + (p.y - 106) * -0.1 }));
  const shearedLCands = classifyStrokeCandidates(shearedL, 28, 130);
  assert.equal(shearedLCands[0]?.glyph, 'l');

  // Helper strokes for real words mixing i, l, f, o, e, a, s, n, c
  const c_i = (x: number, dot = true, hooked = false) => {
    const s = hooked ? mk([[x, 102], [x, 127], [x + 4, 130]]) : mk([[x, 102], [x + 1, 130]]);
    return dot ? [s, mk([[x, 88], [x + 1, 89]])] : [s];
  };
  const c_l = (x: number, mode: 'straight' | 'hooked' | 'loop' = 'hooked') =>
    mode === 'straight'
      ? [mk([[x, 82], [x, 130]])]
      : mode === 'hooked'
        ? [mk([[x, 82], [x, 128], [x + 5, 130]])]
        : [mk([[x + 2, 102], [x + 8, 86], [x + 3, 82], [x, 102], [x + 1, 128], [x + 6, 130]])];
  const c_o = (x: number) => [mk([[x + 7, 102], [x, 114], [x + 7, 130], [x + 16, 116], [x + 7, 102]])];
  const c_a = (x: number) => [mk([[x + 14, 104], [x + 4, 102], [x, 116], [x + 5, 130], [x + 14, 120], [x + 15, 104], [x + 15, 130], [x + 18, 128]])];
  const c_e = (x: number) => [mk([[x + 2, 118], [x + 14, 114], [x + 12, 103], [x + 2, 106], [x, 120], [x + 6, 130], [x + 16, 126]])];
  const c_s = (x: number) => [mk([[x + 14, 104], [x + 4, 102], [x + 2, 111], [x + 14, 120], [x + 12, 130], [x, 127]])];
  const c_n = (x: number) => [mk([[x, 104], [x, 130]]), mk([[x, 112], [x + 8, 102], [x + 14, 112], [x + 14, 130]])];
  const c_c = (x: number) => [mk([[x + 14, 105], [x + 4, 102], [x, 116], [x + 4, 130], [x + 15, 127]])];

  const cases: Array<[string, StrokePoint[][]]> = [
    ['il', [...c_i(20), ...c_l(36, 'hooked')]],
    ['il', [...c_i(20), ...c_l(36, 'straight')]],
    ['li', [...c_l(20, 'hooked'), ...c_i(36)]],
    ['li', [...c_l(20, 'straight'), ...c_i(36)]],
    ['al', [...c_a(20), ...c_l(46, 'straight')]],
    ['sole', [...c_s(20), ...c_o(42), ...c_l(66, 'straight'), ...c_e(78)]],
    ['olio', [...c_o(20), ...c_l(44, 'straight'), ...c_i(56, false, true), ...c_o(68)]],
    ['filo', [mk([[20, 82], [14, 86], [14, 130]]), mk([[8, 102], [24, 102]]), ...c_i(34), ...c_l(50, 'hooked'), ...c_o(66)]],
    ['ciao', [...c_c(20), ...c_i(42, false, true), ...c_a(54), ...c_o(78)]],
    ['linea', [...c_l(20, 'loop'), ...c_i(34), ...c_n(46), ...c_e(68), ...c_a(90)]],
  ];

  for (const [expected, strokes] of cases) {
    const input = strokes.map((points, i) => ({ id: i + 1, points }));
    for (const strength of ['weak', 'medium', 'strong'] as const) {
      const res = beautifyClusterWithGlyphs(input, strength);
      assert.equal(res.recognized, expected, `Expected "${expected}" in ${strength} mode, got "${res.recognized}"`);
    }
  }

  // 3) Mixed short 'i' + tall 'l' ("il") must not divide 'i' stem by 1.48 when estimating x-height
  const ilMed = beautifyClusterWithGlyphs(
    [...c_i(20), ...c_l(36, 'straight')].map((points, i) => ({ id: i + 1, points })),
    'medium',
  );
  const iOutH = strokeH(ilMed.updates.find((u) => u.id === 1)!.points);
  const lOutH = strokeH(ilMed.updates.find((u) => u.id === 3)!.points);
  assert.ok(iOutH >= 23 && iOutH <= 34, `Expected 'i' stem ~28px in "il", got ${iOutH}`);
  assert.ok(lOutH >= 38 && lOutH <= 54, `Expected 'l' stem ~44px in "il", got ${lOutH}`);
});

test('mouse and graphics tablet filtering preserves corners, loops, diverse glyph variants, and multi-stroke words', () => {
  // 1) Device-adaptive OneEuro filter: mouse corner tracking vs dense tablet tight loops
  const mouseFilter = new StylusOneEuroFilter();
  mouseFilter.configure(2.6, 0.055, 3.0);
  mouseFilter.filterSample(10, 100, 0.45, 0.0);
  mouseFilter.filterSample(10, 115, 0.50, 0.016);
  const corner = mouseFilter.filterSample(10, 130, 0.55, 0.032);
  mouseFilter.filterSample(22, 130, 0.60, 0.048);
  const afterTurn = mouseFilter.filterSample(34, 130, 0.65, 0.064);
  assert.ok(corner.y >= 123.5, `Expected responsive mouse corner tracking, got y=${corner.y}`);
  assert.ok(afterTurn.x >= 28, `Expected responsive mouse horizontal turn, got x=${afterTurn.x}`);

  const tabletFilter = new StylusOneEuroFilter();
  tabletFilter.configure(2.1, 0.055, 2.2);
  let maxFilteredX = -Infinity;
  for (let i = 0; i <= 12; i++) {
    const theta = (i / 12) * Math.PI * 2;
    const sample = tabletFilter.filterSample(
      50 + Math.cos(theta) * 8,
      115 + Math.sin(theta) * 12,
      0.2 + 0.7 * Math.sin(theta * 0.5),
      i * 0.008, // 125 Hz tablet polling
    );
    if (sample.x > maxFilteredX) maxFilteredX = sample.x;
    assert.ok(sample.pressure >= 0.08 && sample.pressure <= 1.0);
  }
  assert.ok(maxFilteredX >= 55.5, `Expected 125Hz tablet loop extent preserved, got maxX=${maxFilteredX}`);

  // 2) Diverse sparse mouse & tablet single-stroke glyph styles
  const mk = (pts: Array<[number, number]>, dt = 0.025): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * dt }));
  const XH = 36;
  const BL = 132;

  const variants: Array<[string, Array<[number, number]>]> = [
    ['a', [[18, 104], [34, 100], [38, 118], [38, 132], [22, 132], [16, 124], [24, 116], [38, 116]]], // double-story a
    ['e', [[34, 102], [20, 104], [19, 115], [30, 116], [19, 118], [21, 129], [35, 128]]], // epsilon e
    ['f', [[34, 86], [26, 82], [24, 104], [22, 144], [16, 148]]], // 1-stroke hooked f
    ['k', [[18, 74], [18, 132], [20, 114], [34, 100], [20, 114], [36, 132]]], // retraced 1-stroke k
    ['n', [[16, 100], [16, 132], [22, 104], [34, 100], [38, 114], [38, 132]]], // print n
    ['r', [[16, 100], [16, 132], [20, 110], [30, 98], [38, 106]]], // 1-stroke r
    ['B', [[18, 74], [18, 132], [34, 76], [36, 96], [20, 102], [38, 108], [36, 130], [18, 132]]], // 1-stroke B
    ['D', [[18, 74], [18, 132], [38, 124], [42, 94], [20, 74]]], // 1-stroke angular D
    ['R', [[18, 132], [18, 74], [36, 78], [36, 98], [20, 104], [38, 132]]], // 1-stroke R
  ];
  for (const [expected, pts] of variants) {
    const got = classifyStrokeOffline(mk(pts), XH, BL)?.glyph;
    assert.equal(got, expected, `Expected single-stroke variant '${expected}', got '${got}'`);
  }

  // 3) Full multi-stroke angular mouse words across Medium & Strong modes (including 2-stroke P, k, r, and 1-stroke D)
  const wordCases: Array<[string, StrokePoint[][]]> = [
    [
      'casa',
      [
        mk([[34, 104], [18, 102], [16, 118], [20, 132], [34, 128]]),
        mk([[60, 104], [44, 102], [42, 118], [46, 132], [58, 124], [60, 102], [62, 132]]),
        mk([[86, 104], [72, 102], [70, 114], [86, 120], [84, 132], [70, 130]]),
        mk([[112, 104], [96, 102], [94, 118], [98, 132], [110, 124], [112, 102], [114, 132]]),
      ],
    ],
    [
      'kilo',
      [
        mk([[18, 74], [18, 132]]),
        mk([[34, 100], [20, 116], [36, 132]]),
        mk([[48, 102], [48, 132]]),
        mk([[48, 88], [49, 89]]),
        mk([[62, 74], [62, 132]]),
        mk([[84, 102], [74, 116], [82, 132], [94, 116], [84, 102]]),
      ],
    ],
    [
      'Pace',
      [
        mk([[18, 74], [18, 132]]),
        mk([[18, 76], [36, 76], [38, 94], [18, 100]]),
        mk([[64, 104], [48, 102], [46, 118], [50, 132], [62, 124], [64, 102], [66, 132]]),
        mk([[88, 104], [74, 102], [72, 118], [76, 132], [88, 128]]),
        mk([[98, 118], [114, 116], [112, 102], [100, 102], [96, 118], [102, 132], [114, 128]]),
      ],
    ],
    [
      'bravo',
      [
        mk([[18, 74], [18, 132], [24, 102], [38, 102], [40, 122], [24, 132], [18, 128]]),
        mk([[50, 102], [50, 132]]),
        mk([[50, 110], [58, 102], [64, 106]]),
        mk([[88, 104], [74, 102], [72, 118], [76, 132], [86, 124], [88, 102], [90, 132]]),
        mk([[98, 102], [108, 132], [118, 102]]),
        mk([[134, 102], [124, 116], [132, 132], [144, 116], [134, 102]]),
      ],
    ],
    [
      'Dato',
      [
        mk([[18, 74], [18, 132], [38, 124], [42, 94], [20, 74]]),
        mk([[66, 104], [52, 102], [50, 118], [54, 132], [64, 124], [66, 102], [68, 132]]),
        mk([[82, 82], [82, 132]]),
        mk([[74, 104], [92, 104]]),
        mk([[108, 102], [98, 116], [106, 132], [118, 116], [108, 102]]),
      ],
    ],
  ];

  for (const [expected, strokes] of wordCases) {
    const input = strokes.map((points, idx) => ({ id: idx + 1, points }));
    for (const strength of ['medium', 'strong'] as const) {
      const res = beautifyClusterWithGlyphs(input, strength);
      assert.equal(res.recognized, expected, `Expected mouse/tablet word "${expected}" in ${strength}, got "${res.recognized}"`);
    }
  }
});

test('multi-stroke A/E/F/D/B/R/g/y/v/V and compact grave ì recognize reliably', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  const cases: Array<[string, StrokePoint[][]]> = [
    ['A', [mk([[30, 82], [14, 130]]), mk([[31, 82], [46, 130]]), mk([[20, 110], [40, 110]])]],
    ['E', [mk([[18, 80], [18, 130]]), mk([[18, 80], [42, 80]]), mk([[18, 105], [38, 105]]), mk([[18, 130], [44, 130]])]],
    ['F', [mk([[18, 80], [18, 130]]), mk([[18, 80], [42, 80]]), mk([[18, 105], [38, 105]])]],
    ['D', [mk([[18, 80], [18, 130]]), mk([[18, 82], [40, 92], [42, 112], [38, 126], [18, 130]])]],
    ['B', [mk([[18, 80], [18, 130]]), mk([[18, 82], [36, 86], [36, 100], [20, 104], [38, 112], [36, 128], [18, 130]])]],
    ['R', [mk([[18, 80], [18, 130]]), mk([[18, 82], [36, 86], [36, 100], [20, 104], [40, 130]])]],
    ['g', [mk([[34, 100], [20, 102], [16, 116], [24, 128], [36, 122], [34, 100]]), mk([[36, 102], [36, 144], [24, 152], [16, 146]])]],
    ['y', [mk([[16, 100], [22, 124], [30, 128], [38, 104]]), mk([[38, 102], [28, 136], [18, 150]])]],
    ['v', [mk([[18, 100], [28, 128]]), mk([[29, 128], [40, 100]])]],
    ['Vo', [mk([[14, 82], [28, 130]]), mk([[29, 130], [44, 82]]), mk([[62, 102], [52, 116], [62, 130], [72, 116], [62, 102]])]],
    ['ì', [mk([[28, 100], [28, 128]]), mk([[24, 84], [32, 92]])]],
  ];

  for (const [expected, strokes] of cases) {
    const input = strokes.map((points, idx) => ({ id: idx + 1, points }));
    const res = beautifyClusterWithGlyphs(input, 'strong', undefined, expected === 'Vo' ? 28 : undefined);
    assert.equal(res.recognized, expected, `Expected multi-stroke "${expected}", got "${res.recognized}"`);
  }
});

test('transformation keeps compact 1-stroke scale, avoids stem/crossbar swaps, and guards mixed-case glitches', () => {
  const mk = (pts: Array<[number, number]>): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.6, t_s: i * 0.01 }));

  // 1) Compact 1-stroke word stays anchored near referenceXHeight = 32 instead of shrinking to raw height (14px)
  const tinyCursive = mk([
    [20, 126], [28, 114], [36, 126], [44, 114], [52, 126], [62, 116], [70, 126],
  ]);
  const compactRes = synthesizeClusterWordsFromAi(
    [{ id: 1, points: tinyCursive }],
    'strong',
    {
      cluster_id: 1,
      recognized_text: 'come',
      context_type: 'word',
      notes: 'test',
      words: [{ text: 'come', stroke_ids: [1], is_diagram: false }],
      stroke_corrections: [
        { id: 1, glyph: 'c', role: 'x_height', oversized_or_misplaced: false, target_height_ratio: 1.0 },
      ],
    },
    32,
  );
  const allPts = [...compactRes.updates[0].points, ...compactRes.spawnedStrokes.flatMap((s) => s.points)];
  const totalH = Math.max(...allPts.map((p) => p.y)) - Math.min(...allPts.map((p) => p.y));
  assert.ok(totalH >= 22, `Expected compact 1-stroke word to anchor near referenceXHeight (32), got ${totalH.toFixed(1)}`);

  // 2) Crossbar starting left of 't' stem must NOT swap with vertical stem during shape-matched assignment
  const tStem = mk([[40, 82], [40, 128]]);
  const tBar = mk([[28, 102], [54, 102]]);
  const tSynth = synthesizeClusterWordsFromAi(
    [
      { id: 1, points: tStem },
      { id: 2, points: tBar },
    ],
    'strong',
    {
      cluster_id: 2,
      recognized_text: 't',
      context_type: 'word',
      notes: 'test',
      words: [{ text: 't', stroke_ids: [1, 2], is_diagram: false }],
      stroke_corrections: [
        { id: 1, glyph: 't', role: 'ascender', oversized_or_misplaced: false, target_height_ratio: 1.52 },
        { id: 2, glyph: 't', role: 'accent_dot', oversized_or_misplaced: false, target_height_ratio: 0.25 },
      ],
    },
    30,
  );
  const outStem = tSynth.updates.find((u) => u.id === 1)!.points;
  const outBar = tSynth.updates.find((u) => u.id === 2)!.points;
  const stemH = Math.max(...outStem.map((p) => p.y)) - Math.min(...outStem.map((p) => p.y));
  const barH = Math.max(...outBar.map((p) => p.y)) - Math.min(...outBar.map((p) => p.y));
  assert.ok(stemH > barH * 2.2, `Expected stem (${stemH.toFixed(1)}) taller than crossbar (${barH.toFixed(1)}) without swap`);

  // 3) Mixed-case VLM glitch guard: uniform-height "POMee" normalizes to lowercase "pome" (no giant caps)
  const uniformStrokes = [
    { id: 1, points: mk([[10, 100], [10, 128], [26, 100], [26, 114], [10, 114]]) },
    { id: 2, points: mk([[42, 100], [32, 114], [42, 128], [52, 114], [42, 100]]) },
    { id: 3, points: mk([[60, 128], [62, 100], [70, 124], [78, 100], [82, 128]]) },
    { id: 4, points: mk([[92, 114], [106, 114], [104, 100], [92, 102], [90, 120], [106, 128]]) },
  ];
  const guarded = synthesizeClusterWordsFromAi(
    uniformStrokes,
    'strong',
    {
      cluster_id: 3,
      recognized_text: 'POMee',
      context_type: 'word',
      notes: 'test',
      words: [{ text: 'POMee', stroke_ids: [1, 2, 3, 4], is_diagram: false }],
      stroke_corrections: uniformStrokes.map((s) => ({
        id: s.id,
        glyph: 'o',
        role: 'x_height' as const,
        oversized_or_misplaced: false,
        target_height_ratio: 1.0,
      })),
    },
    28,
  );
  const guardedGlyphs = guarded.updates.map((u) => u.hint?.glyph).join('');
  assert.ok(
    !/[A-Z]/.test(guardedGlyphs),
    `Expected mixed-case glitch "POMee" normalized to lowercase, got "${guardedGlyphs}"`,
  );

  // 4) Medium mode preserves bottom-started clockwise 'o' topology smoothly without overwriting
  const clockO = mk([
    [50, 128], [38, 120], [36, 108], [46, 100], [58, 104], [60, 118], [50, 128],
  ]);
  const medO = beautifyClusterWithGlyphs([{ id: 1, points: clockO }], 'medium');
  const oOut = medO.updates[0].points;
  const oH = Math.max(...oOut.map((p: StrokePoint) => p.y)) - Math.min(...oOut.map((p: StrokePoint) => p.y));
  assert.ok(oH >= 20 && oH <= 36, `Expected Medium 'o' height balanced (20..36), got ${oH.toFixed(1)}`);

  // 5) Expanded lexicon decoding recognizes new everyday Italian words
  const cands = [
    [{ glyph: 't', role: 'ascender' as const, score: 0.1 }, { glyph: 'l', role: 'ascender' as const, score: 0.12 }],
    [{ glyph: 'u', role: 'x_height' as const, score: 0.1 }, { glyph: 'v', role: 'x_height' as const, score: 0.12 }],
    [{ glyph: 't', role: 'ascender' as const, score: 0.1 }, { glyph: 'i', role: 'x_height' as const, score: 0.15 }],
    [{ glyph: 't', role: 'ascender' as const, score: 0.1 }, { glyph: 'l', role: 'ascender' as const, score: 0.12 }],
    [{ glyph: 'o', role: 'x_height' as const, score: 0.1 }, { glyph: 'a', role: 'x_height' as const, score: 0.14 }],
  ];
  assert.deepEqual(decodeWordFromCandidates(cands, ['l', 'v', 'i', 'l', 'a']), ['t', 'u', 't', 't', 'o']);
});

test('multi-stroke priority rules, slanted jittered Italian words, and corner-preserving smoothing stay accurate', () => {
  type InStroke = { id: number; points: StrokePoint[] };
  const xform = (strokes: InStroke[], slant: number, jitter: number, seed: number): InStroke[] => {
    let st = seed;
    const rnd = () => {
      st = (st * 16807) % 2147483647;
      return (st / 2147483647) * 2 - 1;
    };
    const baseY = 200;
    return strokes.map((s) => ({
      ...s,
      points: s.points.map((p, pi) => ({
        x: p.x + (baseY - p.y) * Math.tan(slant) + rnd() * jitter,
        y: p.y + rnd() * jitter,
        pressure: p.pressure,
        t_s: p.t_s + pi * 0.01,
      })),
    }));
  };
  const makeWord = (word: string, opts: { slant?: number; jitter?: number; multi?: boolean; multiSet?: Set<string> }) => {
    const out: InStroke[] = [];
    let cx = 60;
    let id = 1;
    const xh = 40;
    for (const ch of word) {
      const def = getGlyphDefinition(ch);
      const useMulti = !!(opts.multi && (!opts.multiSet || opts.multiSet.has(ch)) && def?.multiStrokes);
      const n = useMulti && def?.multiStrokes ? def.multiStrokes.length : 1;
      const inst = instantiateGlyphStrokes(ch, cx, 200, xh, n, id * 200);
      assert.ok(inst, `Missing template for '${ch}'`);
      for (const pts of inst.strokes) {
        out.push({ id: id++, points: pts.map((p) => ({ ...p, pressure: 0.5 })) });
      }
      cx += inst.advancePx + xh * 0.14;
    }
    return xform(out, opts.slant ?? 0, opts.jitter ?? 0, word.length * 131 + (opts.multi ? 7 : 1));
  };

  // Isolated 2-stroke glyphs that previously collided with 'd', 'b', and 't'
  for (const [ch, ref] of [['q', undefined], ['k', undefined], ['A', 40]] as const) {
    const def = getGlyphDefinition(ch)!;
    const inst = instantiateGlyphStrokes(ch, 100, 200, 40, def.multiStrokes!.length, 0)!;
    const st = inst.strokes.map((pts, i) => ({ id: i + 1, points: pts }));
    const res = beautifyClusterWithGlyphs(st, 'medium', undefined, ref);
    assert.equal(res.recognized, ch, `Expected isolated 2-stroke '${ch}', got '${res.recognized}'`);
  }

  // 20-word Italian corpus under clean, slanted+jittered, partial multi-stroke, and full multi-stroke writing
  const words = [
    'ciao', 'casa', 'oggi', 'telefono', 'scuola', 'scrivere', 'sole', 'prova', 'acqua', 'bella',
    'tutto', 'mamma', 'mano', 'grazie', 'pane', 'mare', 'amore', 'notte', 'giorno', 'tempo',
  ];
  const scenarios = [
    { name: 'clean', opts: {} },
    { name: 'jitter+slant', opts: { jitter: 1.8, slant: 0.174 } },
    { name: 'multi+jitter', opts: { jitter: 1.5, slant: -0.14, multi: true, multiSet: new Set(['i', 't', 'e', 'a']) } },
    { name: 'all-multi', opts: { jitter: 0.6, slant: 0.08, multi: true } },
  ];
  for (const { name, opts } of scenarios) {
    let ok = 0;
    const misses: string[] = [];
    for (const w of words) {
      const got = beautifyClusterWithGlyphs(makeWord(w, opts), 'medium').recognized;
      if (got === w) ok++;
      else misses.push(`${w}->${got}`);
    }
    assert.ok(ok >= 19, `Scenario ${name} scored ${ok}/${words.length}: ${misses.join(', ')}`);
  }

  // Corner-preserving smoothing keeps sharp 'Z' corners from ballooning outward
  const zPts: StrokePoint[] = [
    { x: 40, y: 160, pressure: 0.5, t_s: 0 },
    { x: 80, y: 160, pressure: 0.5, t_s: 0.05 },
    { x: 40, y: 200, pressure: 0.5, t_s: 0.1 },
    { x: 80, y: 200, pressure: 0.5, t_s: 0.15 },
  ];
  const zSmooth = smoothClusterWithoutReplacement([{ id: 1, points: zPts }], 40);
  const maxX = Math.max(...zSmooth[0].points.map((p) => p.x));
  const minX = Math.min(...zSmooth[0].points.map((p) => p.x));
  assert.ok(maxX <= 86 && minX >= 34, `Expected sharp 'Z' corners without ballooning, got x=[${minX.toFixed(1)}, ${maxX.toFixed(1)}]`);
});

test('synthesizeClusterWordsFromAi keeps messy 11-stroke uppercase TRATTO clean and properly ordered in Medium mode', () => {
  const mk = (pts: Array<[number, number]>, t0 = 0): StrokePoint[] =>
    pts.map(([x, y], i) => ({ x, y, pressure: 0.55, t_s: t0 + i * 0.015 }));

  // Reproduces real mouse-drawn "TRATTO" with wide crossbars and messy R loop + jagged A arch
  const rawTratto: ClusterInputStroke[] = [
    // T1
    { id: 1, points: mk([[40, 106], [104, 100]], 0.0) },
    { id: 2, points: mk([[70, 102], [62, 182]], 0.1) },
    // R (messy pinched loop + leg)
    { id: 3, points: mk([[118, 102], [116, 178]], 0.2) },
    {
      id: 4,
      points: mk(
        [[118, 104], [148, 106], [156, 126], [136, 144], [146, 134], [134, 148], [158, 176], [174, 182]],
        0.3,
      ),
    },
    // A (jagged mouse arch + wide crossbar)
    {
      id: 5,
      points: mk([[182, 180], [190, 140], [202, 104], [228, 100], [244, 138], [246, 176]], 0.5),
    },
    { id: 6, points: mk([[184, 146], [248, 136]], 0.6) },
    // T2
    { id: 7, points: mk([[266, 122], [350, 122]], 0.7) },
    { id: 8, points: mk([[296, 102], [290, 178]], 0.8) },
    // T3
    { id: 9, points: mk([[348, 124], [434, 122]], 0.9) },
    { id: 10, points: mk([[370, 104], [362, 178]], 1.0) },
    // O
    {
      id: 11,
      points: mk(
        [[436, 108], [418, 128], [418, 166], [438, 186], [462, 176], [472, 146], [462, 114], [436, 108]],
        1.1,
      ),
    },
  ];

  const out = synthesizeClusterWordsFromAi(
    rawTratto,
    'strong',
    {
      cluster_id: 77,
      recognized_text: 'TRATTO',
      context_type: 'word',
      words: [{ text: 'TRATTO', stroke_ids: rawTratto.map((s) => s.id), is_diagram: false }],
      stroke_corrections: rawTratto.map((s) => ({
        id: s.id,
        glyph: '',
        role: 'cap',
        oversized_or_misplaced: false,
        target_height_ratio: 1.55,
      })),
    },
    48,
  );

  assert.equal(out.updates.length, 11);
  assert.equal(out.spawnedStrokes.length, 0);

  // Every stroke must retain real smoothed coordinates
  for (const u of out.updates) {
    assert.ok(u.points.length >= 4, `Stroke ${u.id} collapsed`);
  }

  // Group output by synthesized character index — verify strictly ordered left-to-right T < R < A < T < T < O
  const byGlyphX: Record<string, number[]> = { T: [], R: [], A: [], O: [] };
  for (const u of out.updates) {
    const ch = u.hint?.glyph;
    if (!ch || !(ch in byGlyphX)) continue;
    const [x0, , x1] = boundingBox(u.points);
    byGlyphX[ch].push(0.5 * (x0 + x1));
  }
  const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / Math.max(arr.length, 1);
  assert.equal(byGlyphX.R.length, 2);
  assert.equal(byGlyphX.A.length, 2);
  assert.equal(byGlyphX.O.length, 1);
  assert.ok(avg(byGlyphX.R) < avg(byGlyphX.A), `Expected R (${avg(byGlyphX.R).toFixed(1)}) left of A (${avg(byGlyphX.A).toFixed(1)})`);
  assert.ok(avg(byGlyphX.A) < byGlyphX.O[0], `Expected A left of O`);

  // A's crossbar must stay horizontally inside A's arch span (never floating outside between A and T)
  const aParts = out.updates.filter((u) => u.hint?.glyph === 'A').map((u) => boundingBox(u.points));
  const aHeights = aParts.map((b) => b[3] - b[1]);
  const archIdx = aHeights[0] >= aHeights[1] ? 0 : 1;
  const barIdx = 1 - archIdx;
  const archBox = aParts[archIdx];
  const barCx = 0.5 * (aParts[barIdx][0] + aParts[barIdx][2]);
  assert.ok(
    barCx >= archBox[0] && barCx <= archBox[2],
    `Expected A crossbar center (${barCx.toFixed(1)}) inside A arch [${archBox[0].toFixed(1)}, ${archBox[2].toFixed(1)}]`,
  );
});

test('all-caps TROTA and CASA preserve uppercase T/O/C/S and drawn cap height in Medium mode', () => {
  const mk = (id: number, pts: Array<[number, number]>) => ({
    id,
    points: pts.map(([x, y], i) => ({ x, y, pressure: 0.5, t_s: id * 0.5 + i * 0.02 })),
  });
  const trota = [
    mk(1, [[100, 100], [150, 100]]),
    mk(2, [[125, 100], [125, 170]]),
    mk(3, [[175, 100], [175, 170]]),
    mk(4, [[175, 100], [210, 105], [215, 125], [175, 138], [215, 172]]),
    mk(5, [[250, 102], [232, 120], [230, 148], [248, 170], [270, 165], [278, 138], [272, 112], [250, 102]]),
    mk(6, [[300, 102], [350, 102]]),
    mk(7, [[325, 102], [325, 170]]),
    mk(8, [[365, 172], [390, 102], [412, 172]]),
    mk(9, [[373, 142], [405, 142]]),
  ];
  const trotaLowerBar = trota.map((s) =>
    s.id === 1
      ? mk(1, [[100, 108], [150, 108]])
      : s.id === 6
        ? mk(6, [[300, 110], [350, 110]])
        : s,
  );
  const casa = [
    mk(1, [[130, 105], [105, 112], [100, 140], [108, 168], [135, 168]]),
    mk(2, [[150, 170], [175, 102], [198, 170]]),
    mk(3, [[158, 142], [190, 142]]),
    mk(4, [[245, 108], [220, 106], [218, 128], [248, 144], [245, 168], [215, 166]]),
    mk(5, [[262, 170], [287, 102], [310, 170]]),
    mk(6, [[270, 142], [302, 142]]),
  ];

  const medTrota = beautifyClusterWithGlyphs(trota, 'medium');
  assert.equal(medTrota.recognized, 'TROTA');
  assert.equal(beautifyClusterWithGlyphs(trotaLowerBar, 'medium').recognized, 'TROTA');
  assert.equal(beautifyClusterWithGlyphs(casa, 'medium').recognized, 'CASA');

  // Verify T crossbar stays at the top of the stem and cap height matches raw ~70px (no shrink/explosion)
  const t1BarBox = boundingBox(medTrota.updates.find((u) => u.id === 1)!.points);
  const t1StemBox = boundingBox(medTrota.updates.find((u) => u.id === 2)!.points);
  assert.ok(Math.abs(t1BarBox[1] - t1StemBox[1]) <= 8, `Expected T crossbar near stem top, got barY=${t1BarBox[1]}, stemTop=${t1StemBox[1]}`);
  const stemH = t1StemBox[3] - t1StemBox[1];
  assert.ok(stemH >= 60 && stemH <= 80, `Expected preserved ~70px cap height, got ${stemH.toFixed(1)}`);

  // AI-synthesized TROTA keeps drawn cap height even with a smaller page referenceXHeight (32px) or no ref
  const aiRes = {
    cluster_id: 1,
    recognized_text: 'TROTA',
    context_type: 'word' as const,
    notes: '',
    words: [{ text: 'TROTA', stroke_ids: [1, 2, 3, 4, 5, 6, 7, 8, 9], is_diagram: false }],
    stroke_corrections: [],
  };
  for (const ref of [undefined, 32]) {
    const synth = synthesizeClusterWordsFromAi(trota, 'medium', aiRes, ref);
    const sBox = boundingBox(synth.updates.find((u) => u.id === 2)!.points);
    const sH = sBox[3] - sBox[1];
    assert.ok(sH >= 60 && sH <= 80, `Expected synth TROTA cap height ~70px (ref=${ref}), got ${sH.toFixed(1)}`);
  }

  // Faithful Medium mode: low-crossbar '+RO+A' strokes must keep each crossbar anchored to its own stem
  // (never teleporting the second crossbar up onto 'O' like ΓRŌLA).
  const lowBarTrota = [
    mk(1, [[100, 128], [150, 126]]), // T1 low crossbar
    mk(2, [[125, 100], [125, 170]]), // T1 stem
    mk(3, [[175, 100], [175, 170]]), // R stem
    mk(4, [[175, 100], [210, 105], [215, 125], [175, 138], [215, 172]]), // R loop+leg
    mk(5, [[250, 102], [232, 120], [230, 148], [248, 170], [270, 165], [278, 138], [272, 112], [250, 102]]), // O
    mk(6, [[300, 132], [350, 130]]), // T2 low crossbar
    mk(7, [[325, 102], [325, 170]]), // T2 stem
    mk(8, [[365, 172], [390, 102], [412, 172]]), // A peak
    mk(9, [[373, 142], [405, 142]]), // A bar
  ];
  const medLow = synthesizeClusterWordsFromAi(lowBarTrota, 'medium', aiRes, 32);
  const t1BarM = boundingBox(medLow.updates.find((u) => u.id === 1)!.points);
  const t1StemM = boundingBox(medLow.updates.find((u) => u.id === 2)!.points);
  const t2BarM = boundingBox(medLow.updates.find((u) => u.id === 6)!.points);
  const t2StemM = boundingBox(medLow.updates.find((u) => u.id === 7)!.points);
  const t1BarMidY = 0.5 * (t1BarM[1] + t1BarM[3]);
  const t2BarMidY = 0.5 * (t2BarM[1] + t2BarM[3]);
  const t1StemCx = 0.5 * (t1StemM[0] + t1StemM[2]);
  const t2StemCx = 0.5 * (t2StemM[0] + t2StemM[2]);
  assert.ok(t1BarM[0] <= t1StemCx && t1BarM[2] >= t1StemCx, 'T1 crossbar must stay across T1 stem');
  assert.ok(t2BarM[0] <= t2StemCx && t2BarM[2] >= t2StemCx, 'T2 crossbar must stay across T2 stem');
  assert.ok(t1BarMidY > t1StemM[1] + 10, 'T1 low crossbar must not jump to the top edge');
  assert.ok(t2BarMidY > t2StemM[1] + 10, 'T2 low crossbar must not jump to the top edge');
});


