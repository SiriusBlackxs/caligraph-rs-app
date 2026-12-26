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
