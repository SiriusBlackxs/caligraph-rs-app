import assert from 'node:assert/strict';
import test from 'node:test';
import { HistoryStack } from './history.ts';
import { latexToReadableMath, cleanLocalModelOutput } from './latexFormat.ts';
import { decodeWordFromCandidates, isKnownLexiconWord } from './lexicon.ts';
import { sanitizeStrokeArray } from './librarySchema.ts';
import { MAX_STROKES_PER_PAGE } from './limits.ts';
import { applyPersonalLexiconCorrection } from './personalLexicon.ts';
import { drawRibbonOnCanvas } from './ribbon.ts';
import { createSaveScheduler } from './saveScheduler.ts';
import { buildXoppXml, importXoppGzip } from './xopp.ts';

function createFakeTimers() {
  let nextId = 1;
  const scheduled = new Map<number, { fn: () => void; ms: number }>();
  return {
    scheduled,
    setTimer(fn: () => void, ms: number) {
      const id = nextId++;
      scheduled.set(id, { fn, ms });
      return id;
    },
    clearTimer(id: number) {
      scheduled.delete(id);
    },
    runNext() {
      const first = scheduled.entries().next();
      if (first.done) return false;
      const [id, entry] = first.value;
      scheduled.delete(id);
      entry.fn();
      return true;
    },
  };
}

test('saveScheduler schedules exponential backoff retries and reports exhaustion', async () => {
  const timers = createFakeTimers();
  let calls = 0;
  let exhausted = 0;
  const scheduler = createSaveScheduler<string>(
    async () => {
      calls++;
      return false;
    },
    100,
    timers.setTimer,
    timers.clearTimer,
    500,
    () => 0,
    {
      maxRetries: 3,
      onRetryExhausted: () => {
        exhausted++;
      },
    },
  );

  scheduler.schedule('snap-1');
  assert.equal(timers.scheduled.size, 1);

  const delays: number[] = [];
  for (let i = 0; i < 4; i++) {
    const first = [...timers.scheduled.values()][0];
    if (!first) break;
    delays.push(first.ms);
    timers.runNext();
    await new Promise((r) => setImmediate(r));
  }

  assert.equal(calls, 4);
  assert.equal(exhausted, 1);
  assert.ok(delays.length >= 3);
  assert.ok(delays[2] > delays[1], `expected backoff growth, got ${JSON.stringify(delays)}`);
  assert.equal(scheduler.hasPending(), true);
});

test('saveScheduler tracks overlapping async saves with integer inFlightCount', async () => {
  const timers = createFakeTimers();
  const resolvers: Array<(ok: boolean) => void> = [];
  const scheduler = createSaveScheduler<string>(
    () =>
      new Promise<boolean>((resolve) => {
        resolvers.push(resolve);
      }),
    100,
    timers.setTimer,
    timers.clearTimer,
  );

  scheduler.schedule('v1');
  assert.equal(scheduler.flush(), true);
  assert.equal(scheduler.isSaving(), true);
  assert.equal(scheduler.hasUncommitted(), true);

  scheduler.schedule('v2');
  assert.equal(scheduler.flush(), true);
  assert.equal(resolvers.length, 2);

  // First save settles while second is still running -> must stay saving & uncommitted
  resolvers[0](true);
  await new Promise((r) => setImmediate(r));
  assert.equal(scheduler.isSaving(), true);
  assert.equal(scheduler.hasUncommitted(), true);

  resolvers[1](true);
  await new Promise((r) => setImmediate(r));
  assert.equal(scheduler.isSaving(), false);
  assert.equal(scheduler.hasUncommitted(), false);
});

test('history.updateBeautifyClusterPoints patches entries in redoStack as well as undoStack', () => {
  const history = new HistoryStack();
  const oldPts = [{ x: 0, y: 0, pressure: 0.5, t_s: 0 }];
  const newPts = [{ x: 10, y: 20, pressure: 0.8, t_s: 0 }];

  history.push({
    type: 'beautify_cluster',
    clusterId: 7,
    changes: [{ id: 1, rawPoints: oldPts, beautifiedPoints: oldPts }],
  });
  const undone = history.popUndo();
  assert.ok(undone);

  history.updateBeautifyClusterPoints(7, new Map([[1, newPts]]));
  const redone = history.popRedo();
  assert.ok(redone && redone.type === 'beautify_cluster');
  assert.deepEqual(redone.changes[0].beautifiedPoints, newPts);
});

test('buildXoppXml centers valid PNG image using IHDR dims and importXoppGzip allows 0.95 highlighter opacity', () => {
  // Minimal 100x50 PNG header (24 bytes with PNG signature + IHDR chunk)
  const pngHeader = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x64, // width = 100
    0x00, 0x00, 0x00, 0x32, // height = 50
    0x08, 0x02, 0x00, 0x00, 0x00,
  ]);
  const b64 = Buffer.from(pngHeader).toString('base64');
  const xml = buildXoppXml([], 'paper', [], `data:image/png;base64,${b64}`);
  assert.match(xml, /<image left="0(?:\.00)?" top="0(?:\.00)?" right="150(?:\.00)?" bottom="75(?:\.00)?">/);

  const hlXml = `
    <xournal fileversion="4">
      <page width="600" height="800">
        <layer>
          <stroke tool="highlighter" color="#fde047e6" width="18">10 20 80 20</stroke>
        </layer>
      </page>
    </xournal>
  `;
  const doc = importXoppGzip(new TextEncoder().encode(hlXml));
  assert.equal(doc.strokes.length, 1);
  assert.equal(doc.strokes[0].tool, 'highlighter');
  assert.ok((doc.strokes[0].opacity ?? 0) > 0.85 && (doc.strokes[0].opacity ?? 0) <= 0.95);
});

test('latexFormat guards \\div/\\pm lookahead, preserves multi-$ formulas, spaced prose slashes, and accented loops', () => {
  assert.equal(latexToReadableMath('\\diva'), 'diva');
  assert.equal(latexToReadableMath('\\pmd'), 'pmd');
  assert.equal(latexToReadableMath('a \\div b'), 'a ÷ b');
  assert.equal(latexToReadableMath('$a$ + $b$'), '$a$ + $b$');
  assert.equal(latexToReadableMath('e / o'), 'e / o');
  assert.equal(latexToReadableMath('km / h'), 'km / h');

  const rejectedLoop = cleanLocalModelOutput('città città città città città', false);
  assert.equal(rejectedLoop, '');
  assert.equal(cleanLocalModelOutput('città città', false), 'città città');
});

test('personalLexicon skips Italian elisions like dell’utente', () => {
  const lexicon = new Set(['delli', 'della']);
  assert.equal(applyPersonalLexiconCorrection("dell'utente", lexicon), "dell'utente");
  assert.equal(applyPersonalLexiconCorrection('dell’utente', lexicon), 'dell’utente');
});

test('lexicon fixes Italian accent typos and allows trailing punctuation', () => {
  assert.equal(isKnownLexiconWord('perché'), true);
  assert.equal(isKnownLexiconWord('poiché'), true);
  assert.equal(isKnownLexiconWord('perchè'), false);
  assert.equal(isKnownLexiconWord('poichè'), false);
  assert.equal(isKnownLexiconWord('instante'), false);

  const decoded = decodeWordFromCandidates(
    [
      [{ glyph: 'c', score: 0.05, role: 'x_height' }, { glyph: 'o', score: 0.25, role: 'x_height' }],
      [{ glyph: 'a', score: 0.05, role: 'x_height' }, { glyph: 'i', score: 0.25, role: 'x_height' }],
      [{ glyph: 's', score: 0.05, role: 'x_height' }],
      [{ glyph: 'a', score: 0.05, role: 'x_height' }],
      [{ glyph: '!', score: 0.02, role: 'operator' }],
    ],
    ['c', 'a', 's', 'a', '!'],
  );
  assert.equal(decoded.join(''), 'casa!');
});

test('drawRibbonOnCanvas keeps transparent pen strokes out of flat highlighter mode', () => {
  let lineWidthSeen = 0;
  let globalAlphaSeen = 0;
  const mockCtx = {
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    arc() {},
    closePath() {},
    fill() {},
    stroke(this: { lineWidth: number; globalAlpha: number }) {
      lineWidthSeen = this.lineWidth;
      globalAlphaSeen = this.globalAlpha;
    },
    setLineDash() {},
    fillStyle: '',
    strokeStyle: '',
    lineCap: 'butt',
    lineJoin: 'miter',
    lineWidth: 0,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
  };
  const ctx = mockCtx as unknown as CanvasRenderingContext2D;

  const pts = [
    { x: 0, y: 0, pressure: 0.2, t_s: 0 },
    { x: 40, y: 0, pressure: 0.9, t_s: 0.02 },
    { x: 80, y: 0, pressure: 0.2, t_s: 0.04 },
  ];
  drawRibbonOnCanvas(ctx, pts, 6, '#18181b', 1, 0, 0, 0, 0, 0.5, 400, 300);
  // Variable-pressure pen uses filled contour (stroke is not called for flat highlighter)
  assert.equal(lineWidthSeen, 0);
  assert.equal(globalAlphaSeen, 0);
});

test('sanitizeStrokeArray truncates oversized arrays instead of dropping the entire page', () => {
  const sample = Array.from({ length: MAX_STROKES_PER_PAGE + 5 }, (_, i) => ({
    id: i + 1,
    mode: 'freehand',
    tool: 'pen',
    color: '#18181b',
    baseWidth: 2,
    rawPoints: [
      { x: 0, y: 0, pressure: 0.5, t_s: 0 },
      { x: 10, y: 10, pressure: 0.5, t_s: 0.01 },
    ],
    displayPoints: [
      { x: 0, y: 0, pressure: 0.5, t_s: 0 },
      { x: 10, y: 10, pressure: 0.5, t_s: 0.01 },
    ],
    isBeautified: false,
    deleted: false,
  }));

  let truncated = false;
  const sanitized = sanitizeStrokeArray(sample, () => {
    truncated = true;
  });
  assert.ok(Array.isArray(sanitized));
  assert.equal(sanitized.length, MAX_STROKES_PER_PAGE);
  assert.equal(truncated, true);
});
