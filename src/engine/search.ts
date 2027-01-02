import type { Notebook } from './types';

export interface NotebookSearchHit {
  notebookId: string;
  notebookTitle: string;
  pageId: string;
  pageNumber: number;
  matchType: 'note' | 'title';
  snippet: string;
}

function normalizeWithOffsets(raw: string): { normalized: string; origIndices: number[] } {
  let normalized = '';
  const origIndices: number[] = [];
  let rawIdx = 0;
  for (const ch of raw) {
    const stripped = ch
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    for (let i = 0; i < stripped.length; i++) {
      normalized += stripped[i];
      origIndices.push(rawIdx);
    }
    rawIdx += ch.length;
  }
  return { normalized, origIndices };
}

function normalizeForSearch(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

const normalizedTextCache = new WeakMap<
  object,
  { raw: string; normalized: string; origIndices: number[] }
>();

function getNormalizedEntry(
  obj: object,
  raw: string,
): { normalized: string; origIndices: number[] } {
  const cached = normalizedTextCache.get(obj);
  if (cached && cached.raw === raw) {
    return { normalized: cached.normalized, origIndices: cached.origIndices };
  }
  const entry = normalizeWithOffsets(raw);
  normalizedTextCache.set(obj, { raw, ...entry });
  return entry;
}

function clampSnippetStart(text: string, index: number): number {
  let pos = Math.max(0, Math.min(text.length, index));
  if (pos > 0 && pos < text.length) {
    const code = text.charCodeAt(pos);
    const prev = text.charCodeAt(pos - 1);
    if (code >= 0xdc00 && code <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff) {
      pos -= 1;
    }
  }
  return pos;
}

function clampSnippetEnd(text: string, index: number): number {
  let pos = Math.max(0, Math.min(text.length, index));
  if (pos > 0 && pos < text.length) {
    const code = text.charCodeAt(pos);
    const prev = text.charCodeAt(pos - 1);
    if (code >= 0xdc00 && code <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff) {
      pos += 1;
    }
  }
  return pos;
}

/**
 * Searches all notebooks and pages case- and accent-insensitively across
 * notebook titles, page titles, and SmartNote text content.
 * Ranks exact and prefix title matches ahead of substring title matches and note hits.
 */
export function searchNotebooks(
  notebooks: readonly Notebook[],
  rawQuery: string,
  maxResults = 30,
): NotebookSearchHit[] {
  const q = normalizeForSearch(rawQuery.trim());
  if (!q || maxResults <= 0) return [];

  const exactTitleHits: NotebookSearchHit[] = [];
  const prefixTitleHits: NotebookSearchHit[] = [];
  const otherTitleHits: NotebookSearchHit[] = [];
  const noteHits: NotebookSearchHit[] = [];

  const pushTitleHit = (normalizedTitle: string, hit: NotebookSearchHit) => {
    if (normalizedTitle === q) {
      exactTitleHits.push(hit);
    } else if (normalizedTitle.startsWith(q)) {
      prefixTitleHits.push(hit);
    } else {
      otherTitleHits.push(hit);
    }
  };

  for (const nb of notebooks) {
    const nbNorm = getNormalizedEntry(nb, nb.title).normalized;
    if (nbNorm.includes(q) && nb.pages.length > 0) {
      pushTitleHit(nbNorm, {
        notebookId: nb.id,
        notebookTitle: nb.title,
        pageId: nb.pages[0].id,
        pageNumber: 1,
        matchType: 'title',
        snippet: nb.title,
      });
    }

    for (let pi = 0; pi < nb.pages.length; pi++) {
      const pg = nb.pages[pi];

      const pgNorm = getNormalizedEntry(pg, pg.title).normalized;
      if (pgNorm.includes(q)) {
        pushTitleHit(pgNorm, {
          notebookId: nb.id,
          notebookTitle: nb.title,
          pageId: pg.id,
          pageNumber: pi + 1,
          matchType: 'title',
          snippet: pg.title,
        });
      }

      for (const note of pg.smartNotes) {
        if (noteHits.length >= maxResults) continue;
        const { normalized, origIndices } = getNormalizedEntry(note, note.text);
        const idx = normalized.indexOf(q);
        if (idx === -1) continue;
        const origStart = origIndices[idx] ?? 0;
        const matchEndNorm = idx + q.length;
        const origEnd =
          matchEndNorm < origIndices.length ? origIndices[matchEndNorm] : note.text.length;
        const start = clampSnippetStart(note.text, origStart - 22);
        const end = clampSnippetEnd(note.text, origEnd + 34);
        const prefix = start > 0 ? '…' : '';
        const suffix = end < note.text.length ? '…' : '';
        noteHits.push({
          notebookId: nb.id,
          notebookTitle: nb.title,
          pageId: pg.id,
          pageNumber: pi + 1,
          matchType: 'note',
          snippet: `${prefix}${note.text.slice(start, end)}${suffix}`,
        });
      }
    }
  }

  return [...exactTitleHits, ...prefixTitleHits, ...otherTitleHits, ...noteHits].slice(
    0,
    maxResults,
  );
}
