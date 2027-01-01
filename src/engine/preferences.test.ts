import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PREFERENCE_KEYS,
  clampHighlighterOpacity,
  normalizeRecentColors,
  readPreference,
  readStorageItem,
  removeStorageItem,
  writePreference,
  writeStorageItem,
  type StorageLike,
} from './preferences';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function createThrowingStorage(): StorageLike {
  return {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('quota');
    },
    removeItem: () => {
      throw new Error('blocked');
    },
  };
}

test('preferences module round-trips typed values using exact legacy storage keys', () => {
  const storage = createMemoryStorage();

  assert.equal(writePreference('eraserMode', 'precision', storage), true);
  assert.equal(storage.getItem(PREFERENCE_KEYS.eraserMode), 'precision');
  assert.equal(readPreference('eraserMode', storage), 'precision');

  assert.equal(writePreference('eraserRadius', 26, storage), true);
  assert.equal(readPreference('eraserRadius', storage), 26);

  assert.equal(writePreference('highlighterWidth', 30, storage), true);
  assert.equal(readPreference('highlighterWidth', storage), 30);

  assert.equal(writePreference('highlighterOpacity', 0.99, storage), true);
  assert.equal(readPreference('highlighterOpacity', storage), 0.65);

  assert.equal(writePreference('penLineStyle', 'dashed', storage), true);
  assert.equal(readPreference('penLineStyle', storage), 'dashed');

  assert.equal(writePreference('arrowStyle', 'curved', storage), true);
  assert.equal(readPreference('arrowStyle', storage), 'curved');

  assert.equal(writePreference('snapGuides', false, storage), true);
  assert.equal(storage.getItem(PREFERENCE_KEYS.snapGuides), 'false');
  assert.equal(readPreference('snapGuides', storage), false);

  assert.equal(
    writePreference(
      'recentColors',
      ['#112233', 'bad', '#445566', '#778899', '#aabbcc', '#ddeeff', '#000000', '#ffffff'],
      storage,
    ),
    true,
  );
  assert.deepEqual(readPreference('recentColors', storage), [
    '#112233',
    '#445566',
    '#778899',
    '#aabbcc',
    '#ddeeff',
    '#000000',
  ]);

  assert.equal(writePreference('pointerProfile', 'tablet', storage), true);
  assert.equal(readPreference('pointerProfile', storage), 'tablet');

  assert.equal(writePreference('pressureCurve', 'soft', storage), true);
  assert.equal(readPreference('pressureCurve', storage), 'soft');

  assert.equal(writePreference('recognitionLang', 'en', storage), true);
  assert.equal(readPreference('recognitionLang', storage), 'en');

  assert.equal(writePreference('recognitionEngine', 'qwen35', storage), true);
  assert.equal(readPreference('recognitionEngine', storage), 'qwen35');

  assert.equal(writePreference('recognitionTriggerMode', 'manual', storage), true);
  assert.equal(readPreference('recognitionTriggerMode', storage), 'manual');
});

test('preferences module validates corrupted data, falls back to defaults, and survives throwing storage', () => {
  const corrupt = createMemoryStorage({
    [PREFERENCE_KEYS.eraserMode]: 'magic',
    [PREFERENCE_KEYS.eraserRadius]: '999',
    [PREFERENCE_KEYS.highlighterWidth]: '12',
    [PREFERENCE_KEYS.highlighterOpacity]: '   ',
    [PREFERENCE_KEYS.penLineStyle]: 'wavy',
    [PREFERENCE_KEYS.arrowStyle]: 'zigzag',
    [PREFERENCE_KEYS.snapGuides]: '0',
    [PREFERENCE_KEYS.recentColors]: '{invalid json',
    [PREFERENCE_KEYS.pointerProfile]: 'touch',
    [PREFERENCE_KEYS.pressureCurve]: 'ultra',
    [PREFERENCE_KEYS.recognitionLang]: 'fr',
    [PREFERENCE_KEYS.recognitionEngine]: 'removed-model',
    [PREFERENCE_KEYS.recognitionTriggerMode]: 'instant',
  });

  assert.equal(readPreference('eraserMode', corrupt), 'stroke');
  assert.equal(readPreference('eraserRadius', corrupt), 16);
  assert.equal(readPreference('highlighterWidth', corrupt), 22);
  assert.equal(readPreference('highlighterOpacity', corrupt), 0.4);
  assert.equal(readPreference('penLineStyle', corrupt), 'solid');
  assert.equal(readPreference('arrowStyle', corrupt), 'note');
  assert.equal(readPreference('snapGuides', corrupt), false);
  assert.deepEqual(readPreference('recentColors', corrupt), []);
  assert.equal(readPreference('pointerProfile', corrupt), 'auto');
  assert.equal(readPreference('pressureCurve', corrupt), 'normal');
  assert.equal(readPreference('recognitionLang', corrupt), 'it');
  assert.equal(readPreference('recognitionEngine', corrupt), 'auto');
  assert.equal(readPreference('recognitionTriggerMode', corrupt), 'auto');

  assert.equal(clampHighlighterOpacity(Number.NaN), 0.4);
  assert.equal(clampHighlighterOpacity(0.01), 0.18);
  assert.deepEqual(normalizeRecentColors('not-an-array'), []);

  const throwing = createThrowingStorage();
  assert.equal(readStorageItem('x', throwing), null);
  assert.equal(writeStorageItem('x', '1', throwing), false);
  assert.equal(removeStorageItem('x', throwing), false);
  assert.equal(readPreference('snapGuides', throwing), true);
  assert.equal(writePreference('eraserMode', 'stroke', throwing), false);
});
