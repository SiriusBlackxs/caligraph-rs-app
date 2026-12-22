const PERSONAL_LEXICON_KEY = 'caligraph.personalLexicon.v1';
const MAX_PERSONAL_WORDS = 500;

export function normalizePersonalWord(raw: string): string | null {
  const cleaned = raw.trim().replace(/^[.,;:!?()"'«»]+|[.,;:!?()"'«»]+$/g, '');
  if (cleaned.length < 2 || cleaned.length > 40) return null;
  if (!/\p{L}/u.test(cleaned)) return null;
  if (/\d/.test(cleaned)) return null;
  return cleaned.toLowerCase();
}

export function loadPersonalLexicon(storage?: Pick<Storage, 'getItem'>): Set<string> {
  const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!target) return new Set();
  try {
    const raw = target.getItem(PERSONAL_LEXICON_KEY);
    if (!raw) return new Set();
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
  const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!target) return;
  try {
    const arr = Array.from(words).slice(-MAX_PERSONAL_WORDS);
    target.setItem(PERSONAL_LEXICON_KEY, JSON.stringify(arr));
  } catch {
    // Ignore storage quota / privacy errors cleanly
  }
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
  const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
  if (!target) return;
  try {
    target.removeItem(PERSONAL_LEXICON_KEY);
  } catch {
    // Ignore storage failures cleanly
  }
}
