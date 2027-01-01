import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync, strToU8 } from 'fflate';
import { HistoryStack } from './history';
import { computeOrtNumThreads } from './recognitionEngines';
import { createSaveScheduler } from './saveScheduler';
import {
  applyRotationToStrokes,
  applyScaleToStrokes,
  applyTranslationToStrokes,
  createCommitBatcher,
  type StrokeTransformSnapshot,
} from './transform';
import type { CanvasStroke, StrokePoint } from './types';
import { buildXoppXml, decodeXoppGzip, importXoppGzip } from './xopp';

const parseXml = (xml: string) => importXoppGzip(new TextEncoder().encode(xml));

test('parseXoppXml ignores prototype-key color names', () => {
  const xml = `
    <xournal fileversion="4">
      <page width="600" height="800">
        <layer>
          <stroke tool="pen" color="constructor" width="2.4">10 20 30 40</stroke>
          <stroke tool="pen" color="toString" width="2.4">50 60 70 80</stroke>
          <stroke tool="pen" color="__proto__" width="2.4">90 100 110 120</stroke>
        </layer>
      </page>
    </xournal>
  `;
  const doc = parseXml(xml);
  assert.equal(doc.strokes.length, 3);
  for (const s of doc.strokes) {
    assert.equal(s.color, '#18181b');
  }
});

test('parseXoppXml detects dark background using perceived luminance', () => {
  const greenBg = parseXml(
    '<xournal><page width="600" height="800"><background type="solid" color="#00ff00" style="plain"/><layer/></page></xournal>',
  );
  assert.equal(greenBg.background, 'paper');

  const blueBg = parseXml(
    '<xournal><page width="600" height="800"><background type="solid" color="#1e90ff" style="lined"/><layer/></page></xournal>',
  );
  assert.equal(blueBg.background, 'lined');

  const darkHexBg = parseXml(
    '<xournal><page width="600" height="800"><background type="solid" color="#0f1115" style="plain"/><layer/></page></xournal>',
  );
  assert.equal(darkHexBg.background, 'dark');

  const darkShortBg = parseXml(
    '<xournal><page width="600" height="800"><background type="solid" color="#111" style="plain"/><layer/></page></xournal>',
  );
  assert.equal(darkShortBg.background, 'dark');

  const darkNamedBg = parseXml(
    '<xournal><page width="600" height="800"><background type="solid" color="black" style="plain"/><layer/></page></xournal>',
  );
  assert.equal(darkNamedBg.background, 'dark');
});

test('parseXoppXml handles case-insensitive closing tags with whitespace', () => {
  const xml = `
    <xournal>
      <page width="600" height="800">
        <layer>
          <stroke tool="pen" color="blue" width="2.0 3.0">10 20 30 40</STROKE >
          <text font="Sans" size="18" x="100" y="120" color="red">Ciao</Text >
        </layer>
      </page>
    </xournal>
  `;
  const doc = parseXml(xml);
  assert.equal(doc.pages.length, 1);
  assert.equal(doc.pages[0].strokes.length, 1);
  assert.equal(doc.pages[0].strokes[0].color, '#2563eb');
  assert.equal(doc.pages[0].smartNotes.length, 1);
  assert.equal(doc.pages[0].smartNotes[0].text, 'Ciao');
});

test('parseXoppXml streams large coordinate bodies cleanly', () => {
  const pointCount = 2000;
  const coords: string[] = [];
  const widths: string[] = [];
  for (let i = 0; i < pointCount; i++) {
    coords.push(`${i * 0.5} ${(i % 50) * 1.2}`);
    widths.push(i % 2 === 0 ? '2.0' : '4.0');
  }
  const xml = `<xournal><page width="1200" height="800"><layer><stroke tool="pen" color="#111827" width="${widths.join(' ')}">${coords.join(' ')}</stroke></layer></page></xournal>`;
  const doc = parseXml(xml);
  assert.equal(doc.strokes.length, 1);
  assert.equal(doc.strokes[0].rawPoints.length, pointCount);
  assert.equal(doc.strokes[0].baseWidth, 4.0);
  assert.equal(doc.strokes[0].rawPoints[0].pressure, 0.5);
  assert.equal(doc.strokes[0].rawPoints[1].pressure, 1.0);
});

test('decodeXoppGzip handles empty input and rejects truncated gzip', () => {
  assert.equal(decodeXoppGzip(new Uint8Array(0)), '');
  const emptyDoc = importXoppGzip(new Uint8Array(0));
  assert.equal(emptyDoc.pages.length, 1);
  assert.equal(emptyDoc.strokes.length, 0);

  // Valid gzip header (0x1f 0x8b) with truncated short body
  const corrupt = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x00]);
  assert.throws(() => decodeXoppGzip(corrupt));

  // Real gzip stream truncated before CRC/ISIZE trailer
  const validGzip = gzipSync(strToU8('<xournal><page width="600" height="800"/></xournal>'));
  assert.throws(() => decodeXoppGzip(validGzip.subarray(0, validGzip.length - 6)));

  // Real gzip stream with corrupted CRC byte
  const badCrc = validGzip.slice();
  badCrc[badCrc.length - 6] ^= 0xff;
  assert.throws(() => decodeXoppGzip(badCrc));
});

test('buildXoppXml validates PNG background data URLs without regex backtracking', () => {
  const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
  const xmlValid = buildXoppXml([], 'paper', [], validPng);
  assert.match(xmlValid, /<image left="0" top="0"[^>]*>iVBORw0KGgoAAAANSUhEUg==<\/image>/);

  const invalidPng = 'data:image/png;base64,iVBORw0KGgo!<script>';
  const xmlInvalid = buildXoppXml([], 'paper', [], invalidPng);
  assert.doesNotMatch(xmlInvalid, /<image /);
});

test('createSaveScheduler.dispose clears pending snapshot and dirty state', () => {
  let saved = 0;
  const callbacks: Array<() => void> = [];
  let clearedId = 0;
  const scheduler = createSaveScheduler<string>(
    () => {
      saved += 1;
    },
    350,
    (fn) => {
      callbacks.push(fn);
      return 42;
    },
    (id) => {
      clearedId = id;
    },
  );

  scheduler.schedule('draft');
  assert.equal(scheduler.hasPending(), true);

  scheduler.dispose();
  assert.equal(clearedId, 42);
  assert.equal(scheduler.hasPending(), false);
  assert.equal(scheduler.flush(), false);
  assert.equal(saved, 0);

  // Even if timer callback fires late, nothing is saved
  for (const cb of callbacks) cb();
  assert.equal(saved, 0);
});

test('computeOrtNumThreads enforces safe fallback without COOP/COEP or on 1-core CPUs', () => {
  assert.equal(computeOrtNumThreads(false, 8), 1);
  assert.equal(computeOrtNumThreads(false, 1), 1);
  assert.equal(computeOrtNumThreads(true, 1), 1);
  assert.equal(computeOrtNumThreads(true, 2), 2);
  assert.equal(computeOrtNumThreads(true, 4), 4);
  assert.equal(computeOrtNumThreads(true, 16), 8);
  assert.equal(computeOrtNumThreads(true, undefined), 4);
  assert.equal(computeOrtNumThreads(true, Number.NaN), 4);
});

test('decodeXoppGzip accepts valid RFC 1952 gzip with FEXTRA, FNAME, FCOMMENT, and MTIME headers', () => {
  const xml =
    '<?xml version="1.0" standalone="no"?><xournal fileversion="4"><page width="600" height="800"><layer><stroke tool="pen" color="black" width="2.4">10 20 30 40 50 60</stroke></layer></page></xournal>';
  const baseGz = gzipSync(strToU8(xml), { mtime: 1700000000, filename: 'appunti-lezione.xopp' });
  // Inject FEXTRA (flag bit 2 = 0x04) + FCOMMENT (flag bit 4 = 0x10) after the 10-byte base header
  const flg = baseGz[3] | 0x04 | 0x10;
  const header = baseGz.slice(0, 10);
  header[3] = flg;
  // Find where FNAME ends in baseGz (baseGz already had FNAME flag 0x08 set by fflate)
  let bodyOffset = 10;
  if ((baseGz[3] & 0x08) !== 0) {
    while (bodyOffset < baseGz.length && baseGz[bodyOffset] !== 0) bodyOffset++;
    bodyOffset++; // null terminator
  }
  const fnameBytes = baseGz.slice(10, bodyOffset);
  const fextraPayload = new Uint8Array([0x04, 0x00, 0x58, 0x4f, 0x50, 0x50]); // len=4, "XOPP"
  const fcommentBytes = strToU8('Xournal++ test\0');
  const rest = baseGz.slice(bodyOffset);

  const extendedGz = new Uint8Array(
    header.length + fextraPayload.length + fnameBytes.length + fcommentBytes.length + rest.length,
  );
  let p = 0;
  extendedGz.set(header, p);
  p += header.length;
  extendedGz.set(fextraPayload, p);
  p += fextraPayload.length;
  extendedGz.set(fnameBytes, p);
  p += fnameBytes.length;
  extendedGz.set(fcommentBytes, p);
  p += fcommentBytes.length;
  extendedGz.set(rest, p);

  assert.equal(decodeXoppGzip(extendedGz), xml);
  const doc = importXoppGzip(extendedGz);
  assert.equal(doc.pages.length, 1);
  assert.equal(doc.strokes.length, 1);
  assert.equal(doc.strokes[0].rawPoints.length, 3);
});

test('multi-stroke batch transforms preserve untouched strokes and createCommitBatcher coalesces updates', () => {
  const makeStroke = (id: number, x0: number, y0: number): CanvasStroke => ({
    id,
    mode: 'freehand',
    tool: 'pen',
    color: '#18181b',
    baseWidth: 2.4,
    rawPoints: [
      { x: x0, y: y0, pressure: 0.5, t_s: 0 },
      { x: x0 + 20, y: y0 + 10, pressure: 0.5, t_s: 0.01 },
    ],
    displayPoints: [
      { x: x0, y: y0, pressure: 0.5, t_s: 0 },
      { x: x0 + 20, y: y0 + 10, pressure: 0.5, t_s: 0.01 },
    ],
    isBeautified: false,
    deleted: false,
    usedSyntheticPressure: false,
  });

  const s1 = makeStroke(1, 0, 0);
  const s2 = makeStroke(2, 100, 100);
  const s3 = makeStroke(3, 300, 300);
  const list = [s1, s2, s3];
  const snaps = new Map<number, StrokeTransformSnapshot>([
    [1, { prevRaw: s1.rawPoints, prevDisplay: s1.displayPoints }],
    [2, { prevRaw: s2.rawPoints, prevDisplay: s2.displayPoints }],
  ]);

  const moved = applyTranslationToStrokes(list, snaps, 15, -5);
  assert.equal(moved[0].displayPoints[0].x, 15);
  assert.equal(moved[0].displayPoints[0].y, -5);
  assert.equal(moved[1].displayPoints[1].x, 135);
  assert.equal(moved[2], s3); // untouched reference preserved

  const scaled = applyScaleToStrokes(list, snaps, 0, 0, 2, 0.5);
  assert.equal(scaled[0].displayPoints[1].x, 40);
  assert.equal(scaled[0].displayPoints[1].y, 5);
  assert.equal(scaled[2], s3);

  const rotated = applyRotationToStrokes(list, snaps, 0, 0, Math.PI / 2);
  assert.ok(Math.abs(rotated[0].displayPoints[1].x - -10) < 1e-9);
  assert.ok(Math.abs(rotated[0].displayPoints[1].y - 20) < 1e-9);
  assert.equal(rotated[2], s3);

  const commits: number[] = [];
  const frames: Array<() => void> = [];
  let nextFrameId = 1;
  const cancelled: number[] = [];
  const batcher = createCommitBatcher<number>(
    (val) => commits.push(val),
    (cb) => {
      frames.push(cb);
      return nextFrameId++;
    },
    (id) => cancelled.push(id),
  );

  // Queue 5 rapid pointermove updates -> only 1 frame scheduled, 0 commits yet
  batcher.queue(1);
  batcher.queue(2);
  batcher.queue(3);
  batcher.queue(4);
  batcher.queue(5);
  assert.equal(frames.length, 1);
  assert.equal(commits.length, 0);
  assert.equal(batcher.hasPending(), true);

  // Flush on pointerup commits latest value immediately and cancels scheduled frame
  assert.equal(batcher.flush(), true);
  assert.deepEqual(commits, [5]);
  assert.deepEqual(cancelled, [1]);
  assert.equal(batcher.hasPending(), false);
  assert.equal(batcher.flush(), false);

  // Queuing again and running frame callback commits once
  batcher.queue(10);
  batcher.queue(20);
  frames[1]();
  assert.deepEqual(commits, [5, 20]);
});

test('transform helpers never mutate frozen stroke objects or points stored in HistoryStack', () => {
  const freezePoints = (pts: StrokePoint[]): StrokePoint[] => {
    for (const p of pts) Object.freeze(p);
    return Object.freeze(pts) as unknown as StrokePoint[];
  };

  const makeFrozenStroke = (id: number, x0: number, y0: number): CanvasStroke =>
    Object.freeze({
      id,
      mode: 'freehand' as const,
      tool: 'pen' as const,
      color: '#18181b',
      baseWidth: 2.4,
      rawPoints: freezePoints([
        { x: x0, y: y0, pressure: 0.5, t_s: 0 },
        { x: x0 + 30, y: y0 + 15, pressure: 0.7, t_s: 0.02 },
      ]),
      displayPoints: freezePoints([
        { x: x0, y: y0, pressure: 0.5, t_s: 0 },
        { x: x0 + 30, y: y0 + 15, pressure: 0.7, t_s: 0.02 },
      ]),
      isBeautified: false,
      deleted: false,
      usedSyntheticPressure: false,
    });

  const s1 = makeFrozenStroke(1, 10, 20);
  const s2 = makeFrozenStroke(2, 200, 100);
  const origRawSnapshot = structuredClone(s1.rawPoints);
  const origDisplaySnapshot = structuredClone(s1.displayPoints);

  const snaps = new Map<number, StrokeTransformSnapshot>([
    [1, { prevRaw: s1.rawPoints, prevDisplay: s1.displayPoints }],
  ]);

  const history = new HistoryStack();
  const baseList = Object.freeze([s1, s2]);

  // Apply drag, resize, and rotate in sequence (would throw TypeError in strict mode if mutated)
  const translated = applyTranslationToStrokes(baseList, snaps, 25, -10);
  const scaled = applyScaleToStrokes(translated, snaps, 10, 20, 1.5, 2);
  const rotated = applyRotationToStrokes(scaled, snaps, 10, 20, Math.PI / 3);

  history.push({
    type: 'transform_strokes',
    changes: [
      {
        id: 1,
        prevRaw: s1.rawPoints,
        prevDisplay: s1.displayPoints,
        nextRaw: rotated[0].rawPoints,
        nextDisplay: rotated[0].displayPoints,
      },
    ],
  });

  // Subsequent transforms starting from the same snapshots still produce clean new references
  const rotatedAgain = applyRotationToStrokes(rotated, snaps, 10, 20, -Math.PI / 6);
  assert.notEqual(rotatedAgain[0], s1);
  assert.notEqual(rotatedAgain[0], rotated[0]);
  assert.notEqual(rotatedAgain[0].rawPoints, s1.rawPoints);
  assert.notEqual(rotatedAgain[0].displayPoints, s1.displayPoints);
  assert.notEqual(rotatedAgain[0].rawPoints[0], s1.rawPoints[0]);
  assert.equal(rotatedAgain[1], s2);

  // History entry retains exact original coordinates unchanged
  const undone = history.popUndo();
  assert.ok(undone && undone.type === 'transform_strokes');
  assert.deepEqual(undone.changes[0].prevRaw, origRawSnapshot);
  assert.deepEqual(undone.changes[0].prevDisplay, origDisplaySnapshot);
  assert.equal(undone.changes[0].prevRaw, s1.rawPoints);
  assert.equal(undone.changes[0].prevDisplay, s1.displayPoints);
});
