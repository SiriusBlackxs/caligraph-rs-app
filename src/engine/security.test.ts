import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'fflate';
import { sanitizeExportFilename } from './filename';
import { searchNotebooks } from './search';
import {
  MAX_XOPP_INPUT_BYTES,
  decodeXoppGzip,
  encodeNotebookXoppGzip,
  importXoppGzip,
} from './xopp';
import type { Notebook } from './types';

test('sanitizeExportFilename normalizes unsafe names, trims dashes, and caps length', () => {
  assert.equal(sanitizeExportFilename('  ../../Appunti Università!  '), 'appunti-università');
  assert.equal(sanitizeExportFilename('***///---'), 'caligraph-appunti');
  assert.equal(sanitizeExportFilename('A'.repeat(100)).length, 48);
  assert.equal(sanitizeExportFilename('', 'fallback-name'), 'fallback-name');
});

test('searchNotebooks matches Italian accents insensitively', () => {
  const notebooks: Notebook[] = [
    {
      id: 'nb-1',
      title: 'Università',
      background: 'paper',
      noteStyle: 'caveat',
      strength: 'weak',
      showOriginalInk: false,
      mode: 'freehand',
      updatedAt: 1,
      pages: [
        {
          id: 'pg-1',
          title: 'Lezione 1',
          strokes: [],
          smartNotes: [
            {
              id: 1,
              clusterId: 1,
              text: 'Perché la velocità nella città cambia?',
              x: 0,
              y: 0,
              fontSize: 28,
              maxWidth: 400,
              angleRad: 0,
              color: '#111827',
              sourceStrokeIds: [],
            },
          ],
        },
      ],
    },
  ];

  const titleHits = searchNotebooks(notebooks, 'universita');
  assert.equal(titleHits.length, 1);
  assert.equal(titleHits[0].matchType, 'title');

  const noteHits = searchNotebooks(notebooks, 'perche');
  assert.equal(noteHits.length, 1);
  assert.equal(noteHits[0].matchType, 'note');

  const cityHits = searchNotebooks(notebooks, 'CITTA');
  assert.equal(cityHits.length, 1);
  assert.equal(cityHits[0].pageNumber, 1);
});

test('decodeXoppGzip rejects oversized raw input and gzip bombs', () => {
  const oversized = new Uint8Array(MAX_XOPP_INPUT_BYTES + 1);
  assert.throws(() => decodeXoppGzip(oversized), /troppo grande/i);

  // Create a highly compressible payload > 20 MB that shrinks to a few KB when gzipped
  const bombPlain = new Uint8Array(21 * 1024 * 1024);
  const bombGz = gzipSync(bombPlain, { level: 9 });
  assert.ok(bombGz.length < 200_000, `expected compact gzip bomb, got ${bombGz.length} bytes`);
  assert.throws(() => decodeXoppGzip(bombGz), /decompresso troppo grande/i);
});

test('importXoppGzip round-trips valid exported notebooks', () => {
  const bytes = encodeNotebookXoppGzip(
    [
      {
        strokes: [
          {
            id: 1,
            mode: 'freehand',
            tool: 'pen',
            color: '#1d4ed8',
            baseWidth: 2.5,
            rawPoints: [
              { x: 10, y: 20, pressure: 0.5, t_s: 0 },
              { x: 80, y: 60, pressure: 0.8, t_s: 0.05 },
            ],
            displayPoints: [
              { x: 10, y: 20, pressure: 0.5, t_s: 0 },
              { x: 80, y: 60, pressure: 0.8, t_s: 0.05 },
            ],
            isBeautified: false,
            deleted: false,
            usedSyntheticPressure: false,
          },
        ],
        smartNotes: [
          {
            id: 1,
            clusterId: 1,
            text: 'Nota di prova',
            x: 100,
            y: 120,
            fontSize: 32,
            maxWidth: 300,
            angleRad: 0,
            color: '#111827',
            sourceStrokeIds: [],
          },
        ],
      },
    ],
    'lined',
    'Test',
  );

  const imported = importXoppGzip(bytes);
  assert.equal(imported.background, 'lined');
  assert.equal(imported.pageCount, 1);
  assert.equal(imported.strokes.length, 1);
  assert.equal(imported.pages[0].smartNotes[0].text, 'Nota di prova');
});

test('importXoppGzip handles malformed unclosed tags fast, rejects DTD/ENTITY, avoids stack overflow on huge width, and filters unsafe entities', () => {
  const encoder = new TextEncoder();

  // Reject DTD / ENTITY declarations
  const dtdXml = '<?xml version="1.0"?><!DOCTYPE xournal [<!ENTITY xxe "boom">]><xournal><page><layer></layer></page></xournal>';
  assert.throws(() => importXoppGzip(encoder.encode(dtdXml)), /DTD\/ENTITY/i);

  // Many unclosed tags must parse linearly without stalling
  const unclosedXml = '<xournal><page><layer>' + '<stroke tool="pen" width="2">'.repeat(2000) + '</layer></page></xournal>';
  const t0 = performance.now();
  const unclosedDoc = importXoppGzip(encoder.encode(unclosedXml));
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 1500, `linear parser took too long on malformed tags: ${elapsedMs}ms`);
  assert.equal(unclosedDoc.strokes.length, 0);

  // Huge width attribute list must not throw RangeError (stack overflow from Math.max(...spread))
  const hugeWidths = new Array(25_000).fill('2.5').join(' ');
  const wideXml = `<xournal><page><layer><stroke tool="pen" color="#111827" width="${hugeWidths}">0 0 10 10 20 20</stroke></layer></page></xournal>`;
  const wideDoc = importXoppGzip(encoder.encode(wideXml));
  assert.equal(wideDoc.strokes.length, 1);
  assert.equal(wideDoc.strokes[0].displayPoints.length, 3);

  // Safe numeric entities decoded; NUL / control entities kept escaped
  const entXml =
    '<xournal><page><layer><text x="10" y="20" size="16" color="#111827">Caff&#232; &#x2014; &#0;&#x07;</text></layer></page></xournal>';
  const entDoc = importXoppGzip(encoder.encode(entXml));
  const parsedText = entDoc.pages[0].smartNotes[0].text;
  assert.ok(parsedText.includes('Caffè — '));
  assert.ok(!parsedText.includes('\u0000'));
  assert.ok(!parsedText.includes('\u0007'));
});

test('parseSavedLibraryPayload enforces limits, deduplicates page IDs across notebooks, strips extra fields, and rejects SVG backgrounds', async () => {
  const { parseSavedLibraryPayload } = await import('./librarySchema');
  const { MAX_NOTEBOOKS, MAX_TITLE_CHARS, isSafeBgDataUrl } = await import('./limits');

  assert.equal(isSafeBgDataUrl('data:image/svg+xml;base64,PHN2Zz4='), false);
  assert.equal(isSafeBgDataUrl('data:image/png;base64,AAAA BBBB'), false);
  assert.equal(isSafeBgDataUrl('data:image/png;base64,iVBORw0KGgo='), true);

  const makeStroke = (extra?: Record<string, unknown>) => ({
    id: 1,
    mode: 'freehand',
    tool: 'pen',
    color: '#111827',
    baseWidth: 2,
    rawPoints: [{ x: 0, y: 0, pressure: 0.5, t_s: 0 }],
    displayPoints: [{ x: 0, y: 0, pressure: 0.5, t_s: 0 }],
    isBeautified: false,
    deleted: false,
    usedSyntheticPressure: false,
    ...(extra ?? {}),
  });

  const payload = {
    activeNotebookId: 'nb-1',
    activePageId: 'pg-dup',
    notebooks: [
      {
        id: 'nb-1',
        title: `T\u0000\u0007${'A'.repeat(200)}`,
        updatedAt: Number.NaN,
        background: 'paper',
        mode: 'freehand',
        strength: 'weak',
        noteStyle: 'caveat',
        showOriginalInk: false,
        pages: [
          {
            id: 'pg-dup',
            title: 'Pag 1',
            strokes: [makeStroke({ __proto_pollution: 'evil', extraField: 123 })],
            smartNotes: [],
            backgroundImage: 'data:image/svg+xml;base64,PHN2Zz4=',
          },
        ],
      },
      {
        id: 'nb-2',
        title: 'Secondo',
        updatedAt: 1000,
        pages: [
          {
            id: 'pg-dup',
            title: 'Pag 2',
            strokes: [makeStroke()],
            smartNotes: [],
            backgroundImage: 'data:image/png;base64,iVBOR\nAAAA',
          },
        ],
      },
      ...Array.from({ length: MAX_NOTEBOOKS + 15 }, (_, i) => ({
        id: `nb-extra-${i}`,
        title: `Extra ${i}`,
        updatedAt: 1000,
        pages: [{ id: `pg-extra-${i}`, title: 'P', strokes: [], smartNotes: [] }],
      })),
    ],
  };

  const restored = parseSavedLibraryPayload(payload);
  assert.ok(restored);
  assert.equal(restored.notebooks.length, MAX_NOTEBOOKS);
  assert.ok(restored.notebooks[0].title.length <= MAX_TITLE_CHARS);
  assert.ok(!restored.notebooks[0].title.includes('\u0000'));
  assert.ok(Number.isFinite(restored.notebooks[0].updatedAt));
  assert.notEqual(
    restored.notebooks[0].pages[0].id,
    restored.notebooks[1].pages[0].id,
    'duplicate pg.id across notebooks must be deduplicated',
  );
  assert.equal(restored.notebooks[0].pages[0].backgroundImage, undefined);
  assert.equal(restored.notebooks[1].pages[0].backgroundImage, undefined);
  const strokeRecord = restored.notebooks[0].pages[0].strokes[0] as unknown as Record<string, unknown>;
  assert.equal('extraField' in strokeRecord, false);
  assert.equal('__proto_pollution' in strokeRecord, false);
});

test('parseSavedLibraryPayload skips malformed individual points/strokes and clamps SmartNote fontSize >= 16', async () => {
  const { parseSavedLibraryPayload } = await import('./librarySchema');

  const payload = {
    activeNotebookId: 'nb-res',
    activePageId: 'pg-res',
    notebooks: [
      {
        id: 'nb-res',
        title: 'Resilience',
        updatedAt: 1000,
        pages: [
          {
            id: 'pg-res',
            title: 'Pag 1',
            strokes: [
              { id: 'bad-stroke', rawPoints: 'nope' },
              {
                id: 7,
                mode: 'freehand',
                tool: 'pen',
                color: '#111827',
                baseWidth: 2,
                rawPoints: [
                  { x: 0, y: 0, pressure: 0.5, t_s: 0 },
                  { x: Number.NaN, y: 1, pressure: 0.5, t_s: 0.01 },
                  { x: 10, y: 10, pressure: 0.5, t_s: 0.02 },
                ],
                displayPoints: [
                  { x: 0, y: 0, pressure: 0.5, t_s: 0 },
                  { x: 10, y: 10, pressure: 0.5, t_s: 0.02 },
                ],
                isBeautified: false,
                deleted: false,
                usedSyntheticPressure: false,
              },
            ],
            smartNotes: [
              {
                id: 1,
                clusterId: 1,
                text: 'Piccola',
                x: 0,
                y: 0,
                fontSize: 8,
                maxWidth: 200,
                angleRad: 0,
                color: '#111827',
                sourceStrokeIds: [],
              },
            ],
          },
        ],
      },
    ],
  };

  const restored = parseSavedLibraryPayload(payload);
  assert.ok(restored);
  assert.equal(restored.notebooks[0].pages[0].strokes.length, 1);
  assert.equal(restored.notebooks[0].pages[0].strokes[0].id, 7);
  assert.equal(restored.notebooks[0].pages[0].strokes[0].rawPoints.length, 2);
  assert.equal(restored.notebooks[0].pages[0].smartNotes[0].fontSize, 16);
});


