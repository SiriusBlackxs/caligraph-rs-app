import type { CanvasStroke, Notebook, NotebookPage } from './types';

const DB_NAME = 'caligraph_rs_db';
const DB_VERSION = 1;
const STORE_NAME = 'library';
const LEGACY_LIBRARY_KEY = 'state_v2';
const META_KEY_V3 = 'meta_v3';
const PAGE_STROKES_PREFIX = 'page_strokes:';
const PAGE_BG_PREFIX = 'page_bg:';

export interface PersistedLibraryShape {
  activeNotebookId: string;
  activePageId: string;
  contextAiEnabled: boolean;
  settleDelayMs: number;
  notebooks: Notebook[];
}

interface PersistedMetaPageV3 {
  id: string;
  title: string;
  smartNotes: NotebookPage['smartNotes'];
  hasBackgroundImage?: boolean;
}

interface PersistedMetaNotebookV3 {
  id: string;
  title: string;
  updatedAt: number;
  background: Notebook['background'];
  mode: Notebook['mode'];
  strength: Notebook['strength'];
  noteStyle: Notebook['noteStyle'];
  showOriginalInk: boolean;
  pages: PersistedMetaPageV3[];
}

interface PersistedMetaV3 {
  version: 3;
  activeNotebookId: string;
  activePageId: string;
  contextAiEnabled: boolean;
  settleDelayMs: number;
  notebooks: PersistedMetaNotebookV3[];
}

/**
 * Tracks last persisted array/string references per page so drawing a stroke on
 * one page only rewrites that page's strokes entry without re-serializing other
 * pages or heavy annotatable PDF background images.
 */
export interface SelectiveSaveCache {
  pageIds: Set<string>;
  strokesByPageId: Map<string, readonly CanvasStroke[]>;
  bgByPageId: Map<string, string | undefined>;
}

export function createSelectiveSaveCache(): SelectiveSaveCache {
  return {
    pageIds: new Set<string>(),
    strokesByPageId: new Map(),
    bgByPageId: new Map(),
  };
}

export function seedSelectiveSaveCache(
  cache: SelectiveSaveCache,
  notebooks: readonly Notebook[],
): void {
  cache.pageIds.clear();
  cache.strokesByPageId.clear();
  cache.bgByPageId.clear();
  for (const nb of notebooks) {
    for (const pg of nb.pages) {
      cache.pageIds.add(pg.id);
      cache.strokesByPageId.set(pg.id, pg.strokes);
      cache.bgByPageId.set(pg.id, pg.backgroundImage);
    }
  }
}

export function invalidateSelectiveSaveCache(cache: SelectiveSaveCache): void {
  cache.pageIds.clear();
  cache.strokesByPageId.clear();
  cache.bgByPageId.clear();
}

function openLibraryDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbGet<T>(store: IDBObjectStore, key: IDBValidKey): Promise<T | undefined> {
  return new Promise((resolve) => {
    try {
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

function buildMetaV3(payload: PersistedLibraryShape): PersistedMetaV3 {
  return {
    version: 3,
    activeNotebookId: payload.activeNotebookId,
    activePageId: payload.activePageId,
    contextAiEnabled: payload.contextAiEnabled,
    settleDelayMs: payload.settleDelayMs,
    notebooks: payload.notebooks.map((nb) => ({
      id: nb.id,
      title: nb.title,
      updatedAt: nb.updatedAt,
      background: nb.background,
      mode: nb.mode,
      strength: nb.strength,
      noteStyle: nb.noteStyle,
      showOriginalInk: nb.showOriginalInk,
      pages: nb.pages.map((pg) => ({
        id: pg.id,
        title: pg.title,
        smartNotes: pg.smartNotes,
        ...(pg.backgroundImage ? { hasBackgroundImage: true } : {}),
      })),
    })),
  };
}

export async function loadLibraryFromIdb<T = unknown>(): Promise<T | null> {
  const db = await openLibraryDb();
  if (!db) return null;
  try {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const meta = await idbGet<PersistedMetaV3>(store, META_KEY_V3);

    if (meta && meta.version === 3 && Array.isArray(meta.notebooks)) {
      const hydratedNotebooks: Notebook[] = [];
      for (const nb of meta.notebooks) {
        if (!nb || !Array.isArray(nb.pages)) continue;
        const pages: NotebookPage[] = [];
        for (const pg of nb.pages) {
          if (!pg || typeof pg.id !== 'string') continue;
          const storedStrokes = await idbGet<CanvasStroke[]>(store, PAGE_STROKES_PREFIX + pg.id);
          const storedBg = pg.hasBackgroundImage
            ? await idbGet<string>(store, PAGE_BG_PREFIX + pg.id)
            : undefined;
          pages.push({
            id: pg.id,
            title: pg.title,
            smartNotes: Array.isArray(pg.smartNotes) ? pg.smartNotes : [],
            strokes: Array.isArray(storedStrokes) ? storedStrokes : [],
            ...(typeof storedBg === 'string' && storedBg.length > 0
              ? { backgroundImage: storedBg }
              : {}),
          });
        }
        hydratedNotebooks.push({
          id: nb.id,
          title: nb.title,
          updatedAt: nb.updatedAt,
          background: nb.background,
          mode: nb.mode,
          strength: nb.strength,
          noteStyle: nb.noteStyle,
          showOriginalInk: nb.showOriginalInk,
          pages,
        });
      }
      db.close();
      return {
        activeNotebookId: meta.activeNotebookId,
        activePageId: meta.activePageId,
        contextAiEnabled: meta.contextAiEnabled,
        settleDelayMs: meta.settleDelayMs,
        notebooks: hydratedNotebooks,
      } as T;
    }

    // Seamless fallback for existing v2 single-key IndexedDB libraries
    const legacy = await idbGet<T>(store, LEGACY_LIBRARY_KEY);
    db.close();
    return legacy ?? null;
  } catch {
    db.close();
    return null;
  }
}

export async function saveLibrarySelectiveToIdb(
  payload: PersistedLibraryShape,
  cache: SelectiveSaveCache,
): Promise<boolean> {
  const db = await openLibraryDb();
  if (!db) return false;

  const meta = buildMetaV3(payload);
  const nextPageIds = new Set<string>();
  const strokeWrites: Array<{ id: string; raw: readonly CanvasStroke[]; clean: CanvasStroke[] }> = [];
  const bgWrites: Array<{ id: string; bg: string | undefined }> = [];

  for (const nb of payload.notebooks) {
    for (const pg of nb.pages) {
      nextPageIds.add(pg.id);
      if (cache.strokesByPageId.get(pg.id) !== pg.strokes) {
        strokeWrites.push({
          id: pg.id,
          raw: pg.strokes,
          clean: pg.strokes.some((s) => s.deleted)
            ? pg.strokes.filter((s) => !s.deleted)
            : pg.strokes,
        });
      }
      if (cache.bgByPageId.get(pg.id) !== pg.backgroundImage || !cache.pageIds.has(pg.id)) {
        if (pg.backgroundImage || cache.bgByPageId.get(pg.id) !== undefined) {
          bgWrites.push({ id: pg.id, bg: pg.backgroundImage });
        }
      }
    }
  }

  const deletedPageIds: string[] = [];
  for (const prevId of cache.pageIds) {
    if (!nextPageIds.has(prevId)) {
      deletedPageIds.push(prevId);
    }
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(meta, META_KEY_V3);
      for (const w of strokeWrites) {
        store.put(w.clean, PAGE_STROKES_PREFIX + w.id);
      }
      for (const w of bgWrites) {
        if (w.bg) {
          store.put(w.bg, PAGE_BG_PREFIX + w.id);
        } else {
          store.delete(PAGE_BG_PREFIX + w.id);
        }
      }
      for (const deadId of deletedPageIds) {
        store.delete(PAGE_STROKES_PREFIX + deadId);
        store.delete(PAGE_BG_PREFIX + deadId);
      }

      tx.oncomplete = () => {
        cache.pageIds = nextPageIds;
        for (const w of strokeWrites) {
          cache.strokesByPageId.set(w.id, w.raw);
        }
        for (const w of bgWrites) {
          cache.bgByPageId.set(w.id, w.bg);
        }
        for (const deadId of deletedPageIds) {
          cache.strokesByPageId.delete(deadId);
          cache.bgByPageId.delete(deadId);
        }
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function saveLibraryToIdb(payload: unknown): Promise<boolean> {
  const db = await openLibraryDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(payload, LEGACY_LIBRARY_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}
