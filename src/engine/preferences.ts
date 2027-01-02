import {
  RECOGNITION_ENGINE_STORAGE_KEY,
  RECOGNITION_TRIGGER_STORAGE_KEY,
  parseRecognitionEngineId,
  parseRecognitionTriggerMode,
  type RecognitionEngineId,
  type RecognitionTriggerMode,
} from './recognitionEngines';
import { ERASER_SIZE_OPTIONS } from './eraser';
import type {
  ArrowStyle,
  EraserMode,
  PressureCurveMode,
  RecognitionLang,
  StrokeLineStyle,
} from './types';

export type PointerProfilePreference = 'auto' | 'mouse' | 'tablet';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const PREFERENCE_KEYS = {
  eraserMode: 'caligraph.eraserMode',
  eraserRadius: 'caligraph.eraserRadius',
  highlighterWidth: 'caligraph.highlighterWidth',
  highlighterOpacity: 'caligraph.highlighterOpacity',
  penLineStyle: 'caligraph.penLineStyle',
  arrowStyle: 'caligraph.arrowStyle',
  snapGuides: 'caligraph.snapGuides',
  recentColors: 'caligraph.recentColors',
  pointerProfile: 'caligraph.pointerProfile',
  pressureCurve: 'caligraph.pressureCurve',
  recognitionLang: 'caligraph.recognitionLang',
  recognitionEngine: RECOGNITION_ENGINE_STORAGE_KEY,
  recognitionTriggerMode: RECOGNITION_TRIGGER_STORAGE_KEY,
  personalLexicon: 'caligraph.personalLexicon.v1',
} as const;

export interface UserPreferences {
  eraserMode: EraserMode;
  eraserRadius: number;
  highlighterWidth: number;
  highlighterOpacity: number;
  penLineStyle: StrokeLineStyle;
  arrowStyle: ArrowStyle;
  snapGuides: boolean;
  recentColors: string[];
  pointerProfile: PointerProfilePreference;
  pressureCurve: PressureCurveMode;
  recognitionLang: RecognitionLang;
  recognitionEngine: RecognitionEngineId;
  recognitionTriggerMode: RecognitionTriggerMode;
}

const VALID_ERASER_RADII = new Set(ERASER_SIZE_OPTIONS.map((o) => o.radius));
const VALID_HIGHLIGHTER_WIDTHS = new Set([14, 22, 30, 40]);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const MAX_RECENT_COLORS = 6;

function resolveDefaultStorage(): StorageLike | undefined {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // Accessing localStorage can throw in restricted iframes / private contexts
  }
  return undefined;
}

export function readStorageItem(key: string, storage?: StorageLike): string | null {
  try {
    const target = storage ?? resolveDefaultStorage();
    return target ? target.getItem(key) : null;
  } catch {
    return null;
  }
}

export function writeStorageItem(key: string, value: string, storage?: StorageLike): boolean {
  try {
    const target = storage ?? resolveDefaultStorage();
    if (!target) return false;
    target.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStorageItem(key: string, storage?: StorageLike): boolean {
  try {
    const target = storage ?? resolveDefaultStorage();
    if (!target) return false;
    target.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function clampHighlighterOpacity(value: number): number {
  if (!Number.isFinite(value)) return 0.4;
  return Math.max(0.18, Math.min(0.65, value));
}

export function normalizeRecentColors(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c): c is string => typeof c === 'string' && HEX_COLOR_RE.test(c))
    .slice(0, MAX_RECENT_COLORS);
}

interface PreferenceCodec<T> {
  key: string;
  defaultValue: T;
  parse(raw: string | null): T;
  serialize(value: T): string;
}

const PREFERENCE_CODECS: { [K in keyof UserPreferences]: PreferenceCodec<UserPreferences[K]> } = {
  eraserMode: {
    key: PREFERENCE_KEYS.eraserMode,
    defaultValue: 'stroke',
    parse: (raw) => (raw === 'stroke' || raw === 'precision' ? raw : 'stroke'),
    serialize: (v) => v,
  },
  eraserRadius: {
    key: PREFERENCE_KEYS.eraserRadius,
    defaultValue: 16,
    parse: (raw) => {
      const n = Number(raw);
      return VALID_ERASER_RADII.has(n) ? n : 16;
    },
    serialize: (v) => String(v),
  },
  highlighterWidth: {
    key: PREFERENCE_KEYS.highlighterWidth,
    defaultValue: 22,
    parse: (raw) => {
      const n = Number(raw);
      return VALID_HIGHLIGHTER_WIDTHS.has(n) ? n : 22;
    },
    serialize: (v) => String(v),
  },
  highlighterOpacity: {
    key: PREFERENCE_KEYS.highlighterOpacity,
    defaultValue: 0.4,
    parse: (raw) => {
      if (raw === null || raw.trim() === '') return 0.4;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 0.18 && n <= 0.65 ? n : 0.4;
    },
    serialize: (v) => String(clampHighlighterOpacity(v)),
  },
  penLineStyle: {
    key: PREFERENCE_KEYS.penLineStyle,
    defaultValue: 'solid',
    parse: (raw) => (raw === 'solid' || raw === 'dashed' || raw === 'dotted' ? raw : 'solid'),
    serialize: (v) => v,
  },
  arrowStyle: {
    key: PREFERENCE_KEYS.arrowStyle,
    defaultValue: 'note',
    parse: (raw) =>
      raw === 'note' || raw === 'curved' || raw === 'straight' || raw === 'double' ? raw : 'note',
    serialize: (v) => v,
  },
  snapGuides: {
    key: PREFERENCE_KEYS.snapGuides,
    defaultValue: true,
    parse: (raw) => !(raw === 'false' || raw === '0'),
    serialize: (v) => (v ? 'true' : 'false'),
  },
  recentColors: {
    key: PREFERENCE_KEYS.recentColors,
    defaultValue: [],
    parse: (raw) => {
      if (!raw) return [];
      try {
        return normalizeRecentColors(JSON.parse(raw));
      } catch {
        return [];
      }
    },
    serialize: (v) => JSON.stringify(normalizeRecentColors(v)),
  },
  pointerProfile: {
    key: PREFERENCE_KEYS.pointerProfile,
    defaultValue: 'auto',
    parse: (raw) => (raw === 'mouse' || raw === 'tablet' || raw === 'auto' ? raw : 'auto'),
    serialize: (v) => v,
  },
  pressureCurve: {
    key: PREFERENCE_KEYS.pressureCurve,
    defaultValue: 'normal',
    parse: (raw) => (raw === 'soft' || raw === 'normal' || raw === 'firm' ? raw : 'normal'),
    serialize: (v) => v,
  },
  recognitionLang: {
    key: PREFERENCE_KEYS.recognitionLang,
    defaultValue: 'it',
    parse: (raw) => (raw === 'it' || raw === 'en' ? raw : 'it'),
    serialize: (v) => v,
  },
  recognitionEngine: {
    key: PREFERENCE_KEYS.recognitionEngine,
    defaultValue: 'auto',
    parse: (raw) => parseRecognitionEngineId(raw),
    serialize: (v) => v,
  },
  recognitionTriggerMode: {
    key: PREFERENCE_KEYS.recognitionTriggerMode,
    defaultValue: 'auto',
    parse: (raw) => parseRecognitionTriggerMode(raw),
    serialize: (v) => v,
  },
};

export function readPreference<K extends keyof UserPreferences>(
  name: K,
  storage?: StorageLike,
): UserPreferences[K] {
  const codec = PREFERENCE_CODECS[name];
  const raw = readStorageItem(codec.key, storage);
  return raw === null ? codec.defaultValue : codec.parse(raw);
}

export function writePreference<K extends keyof UserPreferences>(
  name: K,
  value: UserPreferences[K],
  storage?: StorageLike,
): boolean {
  const codec = PREFERENCE_CODECS[name];
  return writeStorageItem(codec.key, codec.serialize(value), storage);
}

/**
 * Subscribes to cross-tab `storage` updates for known user preference keys.
 * Returns an unsubscribe callback.
 */
export function subscribePreferenceChanges(
  onChange: <K extends keyof UserPreferences>(name: K, value: UserPreferences[K]) => void,
): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  const keyToName = new Map<string, keyof UserPreferences>();
  for (const name of Object.keys(PREFERENCE_CODECS) as Array<keyof UserPreferences>) {
    keyToName.set(PREFERENCE_CODECS[name].key, name);
  }
  const handler = (event: StorageEvent) => {
    if (!event.key) return;
    const name = keyToName.get(event.key);
    if (!name) return;
    const codec = PREFERENCE_CODECS[name];
    const parsed = event.newValue === null ? codec.defaultValue : codec.parse(event.newValue);
    onChange(name, parsed as UserPreferences[typeof name]);
  };
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}
