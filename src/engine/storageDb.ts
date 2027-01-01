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

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openLibraryDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        db.onclose = () => {
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

function idbGetDetailed<T>(
  store: IDBObjectStore,
  key: IDBValidKey,
): Promise<{ ok: boolean; value: T | undefined }> {
  return new Promise((resolve) => {
    try {
      const req = store.get(key);
      req.onsuccess = () => resolve({ ok: true, value: req.result as T | undefined });
      req.onerror = () => resolve({ ok: false, value: undefined });
    } catch {
      resolve({ ok: false, value: undefined });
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

export interface IdbLoadResult<T> {
  status: 'ok' | 'empty' | 'error';
  data: T | null;
  missingPageIds?: string[];
}

export async function loadLibraryFromIdbDetailed<T = unknown>(): Promise<IdbLoadResult<T>> {
  if (typeof indexedDB === 'undefined') {
    return { status: 'empty', data: null };
  }
  const db = await openLibraryDb();
  if (!db) return { status: 'error', data: null };
  try {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const metaRes = await idbGetDetailed<PersistedMetaV3>(store, META_KEY_V3);
    if (!metaRes.ok) {
      return { status: 'error', data: null };
    }
    const meta = metaRes.value;

    if (meta && meta.version === 3 && Array.isArray(meta.notebooks)) {
      let anyReadFailed = false;
      const missingPageIds: string[] = [];
      const hydratedNotebooks: Notebook[] = await Promise.all(
        meta.notebooks
          .filter((nb): nb is PersistedMetaNotebookV3 => Boolean(nb) && Array.isArray(nb.pages))
          .map(async (nb) => {
            const pages: NotebookPage[] = await Promise.all(
              nb.pages
                .filter((pg): pg is PersistedMetaPageV3 => Boolean(pg) && typeof pg.id === 'string')
                .map(async (pg) => {
                  const [strokesRes, bgRes] = await Promise.all([
                    idbGetDetailed<CanvasStroke[]>(store, PAGE_STROKES_PREFIX + pg.id),
                    pg.hasBackgroundImage
                      ? idbGetDetailed<string>(store, PAGE_BG_PREFIX + pg.id)
                      : Promise.resolve({ ok: true, value: undefined }),
                  ]);
                  if (!strokesRes.ok || !bgRes.ok) {
                    anyReadFailed = true;
                  }
                  if (strokesRes.ok && strokesRes.value === undefined) {
                    console.warn(`[storageDb] Chiave tratti mancante per la pagina "${pg.id}".`);
                    missingPageIds.push(pg.id);
                  }
                  if (pg.hasBackgroundImage && bgRes.ok && bgRes.value === undefined) {
                    console.warn(`[storageDb] Immagine di sfondo mancante per la pagina "${pg.id}".`);
                  }
                  const storedStrokes = strokesRes.value;
                  const storedBg = bgRes.value;
                  return {
                    id: pg.id,
                    title: pg.title,
                    smartNotes: Array.isArray(pg.smartNotes) ? pg.smartNotes : [],
                    strokes: Array.isArray(storedStrokes) ? storedStrokes : [],
                    ...(typeof storedBg === 'string' && storedBg.length > 0
                      ? { backgroundImage: storedBg }
                      : {}),
                  };
                }),
            );
            return {
              id: nb.id,
              title: nb.title,
              updatedAt: nb.updatedAt,
              background: nb.background,
              mode: nb.mode,
              strength: nb.strength,
              noteStyle: nb.noteStyle,
              showOriginalInk: nb.showOriginalInk,
              pages,
            };
          }),
      );
      if (anyReadFailed) {
        return { status: 'error', data: null };
      }
      return {
        status: 'ok',
        data: {
          activeNotebookId: meta.activeNotebookId,
          activePageId: meta.activePageId,
          contextAiEnabled: meta.contextAiEnabled,
          settleDelayMs: meta.settleDelayMs,
          notebooks: hydratedNotebooks,
        } as T,
        ...(missingPageIds.length > 0 ? { missingPageIds } : {}),
      };
    }

    // Seamless fallback for existing v2 single-key IndexedDB libraries
    const legacyRes = await idbGetDetailed<T>(store, LEGACY_LIBRARY_KEY);
    if (!legacyRes.ok) {
      return { status: 'error', data: null };
    }
    if (legacyRes.value) {
      return { status: 'ok', data: legacyRes.value };
    }
    return { status: 'empty', data: null };
  } catch {
    dbPromise = null;
    return { status: 'error', data: null };
  }
}

export async function loadLibraryFromIdb<T = unknown>(): Promise<T | null> {
  const res = await loadLibraryFromIdbDetailed<T>();
  return res.data;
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
        bgWrites.push({ id: pg.id, bg: pg.backgroundImage });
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
      // Remove legacy v2 monolithic entry once V3 metadata is written so quota isn't doubled
      store.delete(LEGACY_LIBRARY_KEY);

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
        resolve(true);
      };
      tx.onerror = () => {
        if (tx.error?.name === 'QuotaExceededError') {
          console.warn('[storageDb] Quota IndexedDB esaurita durante il salvataggio.');
        }
        resolve(false);
      };
      tx.onabort = () => {
        if (tx.error?.name === 'QuotaExceededError') {
          console.warn('[storageDb] Salvataggio IndexedDB interrotto per quota esaurita.');
        }
        resolve(false);
      };
    } catch {
      dbPromise = null;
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
        resolve(true);
      };
      tx.onerror = () => {
        resolve(false);
      };
      tx.onabort = () => {
        resolve(false);
      };
    } catch {
      dbPromise = null;
      resolve(false);
    }
  });
}
