import type { Notebook } from './types';

export interface NotebookSearchHit {
  notebookId: string;
  notebookTitle: string;
  pageId: string;
  pageNumber: number;
  matchType: 'note' | 'title';
  snippet: string;
}

/**
 * Searches all notebooks and pages for a case-insensitive substring across
 * notebook titles, page titles, and SmartNote text content.
 */
export function searchNotebooks(
  notebooks: readonly Notebook[],
  rawQuery: string,
  maxResults = 30,
): NotebookSearchHit[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];

  const hits: NotebookSearchHit[] = [];

  for (const nb of notebooks) {
    if (hits.length >= maxResults) break;

    if (nb.title.toLowerCase().includes(q) && nb.pages.length > 0) {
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

      if (pg.title.toLowerCase().includes(q)) {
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
        const lower = note.text.toLowerCase();
        const idx = lower.indexOf(q);
        if (idx === -1) continue;
        const start = Math.max(0, idx - 22);
        const end = Math.min(note.text.length, idx + q.length + 34);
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
