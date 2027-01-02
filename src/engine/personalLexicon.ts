import {
  PREFERENCE_KEYS,
  readStorageItem,
  removeStorageItem,
  writeStorageItem,
  type StorageLike,
} from './preferences';

const PERSONAL_LEXICON_KEY = PREFERENCE_KEYS.personalLexicon;
const MAX_PERSONAL_WORDS = 500;

export function normalizePersonalWord(raw: string): string | null {
  const cleaned = raw
    .normalize('NFC')
    .trim()
    .replace(/^[.,;:!?()"'«»]+|[.,;:!?()"'«»]+$/g, '');
  if (cleaned.length < 2 || cleaned.length > 40) return null;
  if (!/\p{L}/u.test(cleaned)) return null;
  if (/\d/.test(cleaned)) return null;
  return cleaned.toLowerCase();
}

export function loadPersonalLexicon(storage?: Pick<Storage, 'getItem'>): Set<string> {
  const adapter: StorageLike | undefined = storage
    ? {
        getItem: (key) => storage.getItem(key),
        setItem: () => {},
        removeItem: () => {},
      }
    : undefined;
  const raw = readStorageItem(PERSONAL_LEXICON_KEY, adapter);
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    const out = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const norm = normalizePersonalWord(item);
      if (norm) out.add(norm);
      if (out.size >= MAX_PERSONAL_WORDS) break;
    }
    return out;
  } catch {
    return new Set();
  }
}

export function savePersonalLexicon(
  words: ReadonlySet<string>,
  storage?: Pick<Storage, 'setItem'>,
): void {
  const adapter: StorageLike | undefined = storage
    ? {
        getItem: () => null,
        setItem: (key, value) => storage.setItem(key, value),
        removeItem: () => {},
      }
    : undefined;
  const arr = Array.from(words).slice(-MAX_PERSONAL_WORDS);
  writeStorageItem(PERSONAL_LEXICON_KEY, JSON.stringify(arr), adapter);
}

/**
 * Learns individual words from a manually corrected phrase into the personal lexicon.
 * Returns a new Set if any new word was learned, or the original reference otherwise.
 */
export function learnPersonalPhrase(current: Set<string>, phrase: string): Set<string> {
  const tokens = phrase.split(/\s+/);
  let changed = false;
  const next = new Set(current);
  for (const tok of tokens) {
    const norm = normalizePersonalWord(tok);
    if (!norm || next.has(norm)) continue;
    next.add(norm);
    changed = true;
  }
  if (!changed) return current;
  while (next.size > MAX_PERSONAL_WORDS) {
    const first = next.values().next().value;
    if (first === undefined) break;
    next.delete(first);
  }
  return next;
}

export function isInPersonalLexicon(words: ReadonlySet<string>, candidate: string): boolean {
  const norm = normalizePersonalWord(candidate);
  return norm !== null && words.has(norm);
}

export function clearPersonalLexiconStorage(storage?: Pick<Storage, 'removeItem'>): void {
  const adapter: StorageLike | undefined = storage
    ? {
        getItem: () => null,
        setItem: () => {},
        removeItem: (key) => storage.removeItem(key),
      }
    : undefined;
  removeStorageItem(PERSONAL_LEXICON_KEY, adapter);
}

function isEditDistanceOne(a: string, b: string): boolean {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1 || a === b) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    edits++;
    if (edits > 1) return false;
    if (la > lb) i++;
    else if (lb > la) j++;
    else {
      i++;
      j++;
    }
  }
  if (i < la || j < lb) edits++;
  return edits === 1;
}

function matchTokenCase(original: string, replacement: string): string {
  if (original === original.toUpperCase() && original !== original.toLowerCase()) {
    return replacement.toUpperCase();
  }
  if (
    original.length > 0 &&
    original[0] === original[0].toUpperCase() &&
    original.slice(1) === original.slice(1).toLowerCase()
  ) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

/**
 * Applies conservative edit-distance-1 post-correction from the user's personal
 * lexicon to non-math VLM outputs so manually corrected names/terms stick.
 */
export function applyPersonalLexiconCorrection(
  text: string,
  words: ReadonlySet<string>,
  isAlreadyKnown?: (word: string) => boolean,
): string {
  if (!text || words.size === 0) return text;
  if (/[=√∫∑\\]/.test(text)) return text;
  return text.replace(/\p{L}{1,}(?:['’]\p{L}{2,})?/gu, (token, offset: number) => {
    const nextChar = text[offset + token.length];
    if (nextChar === "'" || nextChar === '’') return token;
    const isApostropheForm = token.includes("'") || token.includes('’');
    if (!isApostropheForm && token.length < 4) return token;
    const lower = token.normalize('NFC').toLowerCase();
    const apostropheNorm = lower.replace(/’/g, "'");
    if (words.has(lower) || words.has(apostropheNorm) || isAlreadyKnown?.(lower)) return token;
    const allowFirstLetterSub = lower.length >= 6;
    let uniqueMatch: string | null = null;
    for (const candidate of words) {
      if (candidate.length < 4 || Math.abs(candidate.length - lower.length) > 1) continue;
      if (!allowFirstLetterSub && candidate[0] !== lower[0]) continue;
      if (isEditDistanceOne(apostropheNorm, candidate.replace(/’/g, "'"))) {
        if (uniqueMatch !== null && uniqueMatch !== candidate) {
          return token;
        }
        uniqueMatch = candidate;
      }
    }
    return uniqueMatch ? matchTokenCase(token, uniqueMatch) : token;
  });
}
