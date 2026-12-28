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

/**
 * Searches all notebooks and pages case- and accent-insensitively across
 * notebook titles, page titles, and SmartNote text content.
 */
export function searchNotebooks(
  notebooks: readonly Notebook[],
  rawQuery: string,
  maxResults = 30,
): NotebookSearchHit[] {
  const q = normalizeForSearch(rawQuery.trim());
  if (!q) return [];

  const hits: NotebookSearchHit[] = [];

  for (const nb of notebooks) {
    if (hits.length >= maxResults) break;

    if (getNormalizedEntry(nb, nb.title).normalized.includes(q) && nb.pages.length > 0) {
      hits.push({
        notebookId: nb.id,
        notebookTitle: nb.title,
        pageId: nb.pages[0].id,
        pageNumber: 1,
        matchType: 'title',
        snippet: nb.title,
      });
    }

    for (let pi = 0; pi < nb.pages.length; pi++) {
      if (hits.length >= maxResults) break;
      const pg = nb.pages[pi];

      if (getNormalizedEntry(pg, pg.title).normalized.includes(q)) {
        hits.push({
          notebookId: nb.id,
          notebookTitle: nb.title,
          pageId: pg.id,
          pageNumber: pi + 1,
          matchType: 'title',
          snippet: pg.title,
        });
      }

      for (const note of pg.smartNotes) {
        if (hits.length >= maxResults) break;
        const { normalized, origIndices } = getNormalizedEntry(note, note.text);
        const idx = normalized.indexOf(q);
        if (idx === -1) continue;
        const origStart = origIndices[idx] ?? 0;
        const matchEndNorm = idx + q.length;
        const origEnd =
          matchEndNorm < origIndices.length ? origIndices[matchEndNorm] : note.text.length;
        const start = Math.max(0, origStart - 22);
        const end = Math.min(note.text.length, origEnd + 34);
        const prefix = start > 0 ? '…' : '';
        const suffix = end < note.text.length ? '…' : '';
        hits.push({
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

  return hits;
}
