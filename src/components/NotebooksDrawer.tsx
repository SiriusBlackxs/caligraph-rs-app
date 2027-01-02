import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Download,
  FilePlus2,
  FileUp,
  FolderPlus,
  Pencil,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { MAX_TITLE_CHARS } from '../engine/limits';
import { searchNotebooks } from '../engine/search';
import type {
  BeautifyStrength,
  CanvasBackground,
  Notebook,
  NoteFontStyle,
} from '../engine/types';
import { PageThumbnail } from './PageThumbnail';
import { PWAInstallButton } from './PWAInstallButton';

interface NotebooksDrawerProps {
  open: boolean;
  onClose: () => void;
  notebooks: Notebook[];
  activeNotebookId: string;
  activePageId: string;
  background?: CanvasBackground;
  noteStyle?: NoteFontStyle;
  strength?: BeautifyStrength;
  showOriginalInk?: boolean;
  onSelectNotebook: (notebookId: string) => void;
  onCreateNotebook: () => void;
  onRenameNotebook: (notebookId: string, nextTitle: string) => void;
  onDeleteNotebook: (notebookId: string) => void;
  onSelectPage: (pageId: string) => void;
  onAddPage: () => void;
  onRenamePage?: (pageId: string, nextTitle: string) => void;
  onDeletePage: (pageId: string) => void;
  onSelectSearchResult?: (notebookId: string, pageId: string) => void;
  onImportPdf?: (file: File) => void;
  onExportBackup?: () => void;
  onImportBackup?: (file: File) => void;
}

export const NotebooksDrawer: React.FC<NotebooksDrawerProps> = ({
  open,
  onClose,
  notebooks,
  activeNotebookId,
  activePageId,
  background,
  noteStyle,
  strength,
  showOriginalInk,
  onSelectNotebook,
  onCreateNotebook,
  onRenameNotebook,
  onDeleteNotebook,
  onSelectPage,
  onAddPage,
  onRenamePage,
  onDeletePage,
  onSelectSearchResult,
  onImportPdf,
  onExportBackup,
  onImportBackup,
}) => {
  const [editingNbId, setEditingNbId] = useState<string | null>(null);
  const [editingPageId, setEditingPageId] = useState<string | null>(null);
  const [confirmDeleteNbId, setConfirmDeleteNbId] = useState<string | null>(null);
  const [confirmDeletePageId, setConfirmDeletePageId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState<string>('');
  const [draftPageTitle, setDraftPageTitle] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedQuery, setDebouncedQuery] = useState<string>('');
  const [pendingBackupFile, setPendingBackupFile] = useState<File | null>(null);
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);
  const backupModalRef = useRef<HTMLDivElement | null>(null);
  const backupCancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const beforeBackupFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setDebouncedQuery('');
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(searchQuery), 120);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const searchResults = useMemo(
    () => (open && debouncedQuery.trim() ? searchNotebooks(notebooks, debouncedQuery) : []),
    [debouncedQuery, notebooks, open],
  );

  useEffect(() => {
    if (!confirmDeleteNbId) return;
    const timer = window.setTimeout(() => setConfirmDeleteNbId(null), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteNbId]);

  useEffect(() => {
    if (!confirmDeletePageId) return;
    const timer = window.setTimeout(() => setConfirmDeletePageId(null), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmDeletePageId]);

  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
      const raf = window.requestAnimationFrame(() => {
        const isTouchLike =
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(pointer: coarse)').matches;
        if (isTouchLike) {
          drawerRef.current?.querySelector<HTMLElement>('button[aria-label="Chiudi quaderni"]')?.focus();
        } else {
          searchInputRef.current?.focus();
        }
      });
      return () => window.cancelAnimationFrame(raf);
    }
    if (previousFocusRef.current?.isConnected && typeof previousFocusRef.current.focus === 'function') {
      previousFocusRef.current.focus();
    }
    previousFocusRef.current = null;
  }, [open]);

  useEffect(() => {
    if (pendingBackupFile) {
      beforeBackupFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const raf = window.requestAnimationFrame(() => {
        backupCancelBtnRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(raf);
    }
    if (beforeBackupFocusRef.current?.isConnected && typeof beforeBackupFocusRef.current.focus === 'function') {
      beforeBackupFocusRef.current.focus();
    }
    beforeBackupFocusRef.current = null;
  }, [pendingBackupFile]);

  useEffect(() => {
    if (!open) {
      setEditingNbId(null);
      setEditingPageId(null);
      setConfirmDeleteNbId(null);
      setConfirmDeletePageId(null);
      setPendingBackupFile(null);
      setSearchQuery('');
      setDebouncedQuery('');
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        const activeContainer = pendingBackupFile ? backupModalRef.current : drawerRef.current;
        if (!activeContainer) return;
        const focusable = Array.from(
          activeContainer.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]):not([type="file"]), [href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || !activeContainer.contains(active) || active === first) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (!active || !activeContainer.contains(active) || active === last) {
            e.preventDefault();
            first.focus();
          }
        }
        return;
      }
      if (e.key !== 'Escape') return;
      if (pendingBackupFile) {
        setPendingBackupFile(null);
        return;
      }
      if (confirmDeleteNbId) {
        setConfirmDeleteNbId(null);
        return;
      }
      if (confirmDeletePageId) {
        setConfirmDeletePageId(null);
        return;
      }
      if (editingNbId !== null) {
        e.preventDefault();
        setEditingNbId(null);
        return;
      }
      if (editingPageId !== null) {
        e.preventDefault();
        setEditingPageId(null);
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmDeleteNbId, confirmDeletePageId, editingNbId, editingPageId, onClose, open, pendingBackupFile]);

  const activeNotebook = notebooks.find((n) => n.id === activeNotebookId) ?? notebooks[0];
  const activeStrokeCounts = useMemo(() => {
    const map = new Map<string, number>();
    if (!activeNotebook) return map;
    for (const pg of activeNotebook.pages) {
      let count = 0;
      for (const s of pg.strokes) {
        if (!s.deleted) count++;
      }
      map.set(pg.id, count);
    }
    return map;
  }, [activeNotebook]);
  if (!open) return null;

  const hasQuery = searchQuery.trim().length > 0;

  return (
    <div className="fixed inset-0 z-50 flex">
      <div
        className="fixed inset-0 bg-black/50 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="notebooks-drawer-title"
        inert={Boolean(pendingBackupFile) || undefined}
        className="relative z-10 w-80 max-w-[90vw] h-full bg-neutral-900/95 backdrop-blur-md border-r border-white/10 shadow-2xl flex flex-col text-xs"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
          <div className="flex items-center gap-2 text-sm font-semibold text-neutral-100">
            <BookOpen className="w-4 h-4 text-amber-400" />
            <span id="notebooks-drawer-title">Quaderni</span>
          </div>
          <button
            type="button"
            aria-label="Chiudi quaderni"
            onClick={onClose}
            className="p-2 rounded-xl text-neutral-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-3 pt-3 pb-2 border-b border-white/10">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-2.5 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cerca note o quaderni…"
              aria-label="Cerca note o quaderni"
              className="w-full pl-8 pr-8 py-1.5 rounded-lg bg-neutral-950 border border-neutral-800 focus:border-amber-500/60 text-neutral-100 placeholder:text-neutral-500 outline-none text-xs transition-colors"
            />
            {hasQuery && (
              <button
                type="button"
                aria-label="Cancella ricerca"
                onClick={() => {
                  setSearchQuery('');
                  setDebouncedQuery('');
                }}
                className="p-1 text-neutral-500 hover:text-neutral-200 absolute right-1.5 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-5">
          {hasQuery ? (
            <section className="flex flex-col gap-1.5">
              <span className="px-1 text-xs font-medium text-neutral-300">
                Risultati ({searchResults.length})
              </span>
              {searchQuery.trim() !== debouncedQuery.trim() ? (
                <div className="px-2 py-6 text-center text-neutral-500 text-xs">
                  Ricerca in corso…
                </div>
              ) : searchResults.length === 0 ? (
                <div className="px-2 py-6 text-center text-neutral-500 text-xs">
                  Nessuna corrispondenza per “{debouncedQuery.trim()}”
                </div>
              ) : (
                searchResults.map((hit, idx) => (
                  <button
                    key={`${hit.notebookId}:${hit.pageId}:${hit.matchType}:${hit.snippet}:${idx}`}
                    type="button"
                    onClick={() => {
                      if (onSelectSearchResult) {
                        onSelectSearchResult(hit.notebookId, hit.pageId);
                      } else {
                        onSelectNotebook(hit.notebookId);
                        onSelectPage(hit.pageId);
                      }
                      setSearchQuery('');
                    }}
                    className="w-full text-left px-2.5 py-2 rounded-lg border border-neutral-800 bg-neutral-950/70 hover:bg-neutral-800/70 hover:border-amber-500/40 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-amber-300/90">
                      <span className="truncate font-medium">{hit.notebookTitle}</span>
                      <span className="shrink-0 text-neutral-400 tabular-nums">
                        Pag. {hit.pageNumber}
                      </span>
                    </div>
                    <div className="mt-0.5 text-neutral-200 truncate">{hit.snippet}</div>
                  </button>
                ))
              )}
            </section>
          ) : (
          <>
          {/* Notebooks List */}
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-medium text-neutral-300">
                I tuoi quaderni ({notebooks.length})
              </span>
              <button
                type="button"
                onClick={onCreateNotebook}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 font-medium cursor-pointer"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                Nuovo
              </button>
            </div>

            <div className="flex flex-col gap-1.5">
              {notebooks.map((nb) => {
                const isActive = nb.id === activeNotebookId;
                const isEditing = editingNbId === nb.id;
                const isConfirmDelete = confirmDeleteNbId === nb.id;
                return (
                  <div
                    key={nb.id}
                    className={`group flex items-center gap-1.5 px-2.5 py-2 min-h-[44px] rounded-lg border transition-colors ${
                      isActive
                        ? 'bg-neutral-800/90 border-amber-500/50 text-white'
                        : 'bg-neutral-950/60 border-neutral-800/80 text-neutral-300 hover:bg-neutral-800/40'
                    }`}
                  >
                    {isEditing ? (
                      <form
                        className="flex-1 flex items-center gap-1 min-w-0"
                        onBlur={(e) => {
                          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                            setEditingNbId(null);
                          }
                        }}
                        onSubmit={(e) => {
                          e.preventDefault();
                          const trimmed = draftTitle.trim();
                          if (trimmed) onRenameNotebook(nb.id, trimmed);
                          setEditingNbId(null);
                        }}
                      >
                        <input
                          autoFocus
                          type="text"
                          maxLength={MAX_TITLE_CHARS}
                          aria-label={`Nuovo nome per ${nb.title}`}
                          value={draftTitle}
                          onChange={(e) => setDraftTitle(e.target.value)}
                          className="flex-1 min-w-0 px-1.5 py-1 rounded bg-neutral-950 border border-amber-500 text-neutral-100 outline-none"
                        />
                        <button
                          type="submit"
                          aria-label="Salva nome"
                          className="p-2 rounded-lg text-amber-400 hover:text-amber-300 hover:bg-white/10 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label="Annulla rinomina"
                          onClick={() => setEditingNbId(null)}
                          className="p-2 rounded-lg text-neutral-400 hover:text-white hover:bg-white/10 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => onSelectNotebook(nb.id)}
                          className="flex-1 min-w-0 text-left cursor-pointer"
                        >
                          <div className="font-medium truncate">{nb.title}</div>
                          <div className="text-[11px] text-neutral-500 tabular-nums">
                            {nb.pages.length} {nb.pages.length === 1 ? 'pagina' : 'pagine'}
                          </div>
                        </button>
                        <button
                          type="button"
                          aria-label={`Rinomina ${nb.title}`}
                          title="Rinomina"
                          onClick={() => {
                            setConfirmDeleteNbId(null);
                            setConfirmDeletePageId(null);
                            setDraftTitle(nb.title);
                            setEditingNbId(nb.id);
                          }}
                          className="p-2 rounded-lg text-neutral-400 hover:text-white hover:bg-neutral-700/60 opacity-80 hover:opacity-100 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        {notebooks.length > 1 && (
                          <button
                            type="button"
                            aria-label={
                              isConfirmDelete
                                ? `Conferma eliminazione ${nb.title}`
                                : `Elimina ${nb.title}`
                            }
                            title={isConfirmDelete ? 'Tocca ancora per eliminare' : 'Elimina quaderno'}
                            onClick={() => {
                              if (isConfirmDelete) {
                                setConfirmDeleteNbId(null);
                                onDeleteNotebook(nb.id);
                              } else {
                                setConfirmDeletePageId(null);
                                setConfirmDeleteNbId(nb.id);
                              }
                            }}
                            className={`rounded-lg cursor-pointer transition-colors ${
                              isConfirmDelete
                                ? 'px-2 py-1.5 text-[11px] font-semibold bg-rose-500/20 text-rose-200 border border-rose-500/50'
                                : 'p-2 text-neutral-400 hover:text-rose-300 hover:bg-rose-500/15 opacity-80 hover:opacity-100'
                            }`}
                          >
                            {isConfirmDelete ? 'Sicuro?' : <Trash2 className="w-3.5 h-3.5" />}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          <div className="h-px bg-white/10" />

          {/* Pages of Active Notebook */}
          {activeNotebook && (
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 px-1">
                <span className="text-xs font-medium text-neutral-300 truncate">
                  Pagine · {activeNotebook.title}
                </span>
                <button
                  type="button"
                  onClick={onAddPage}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-neutral-800 text-neutral-200 hover:bg-neutral-700 font-medium shrink-0 cursor-pointer"
                >
                  <FilePlus2 className="w-3.5 h-3.5" />
                  Aggiungi
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {activeNotebook.pages.map((pg, idx) => {
                  const isActivePage = pg.id === activePageId;
                  const activeStrokeCount = activeStrokeCounts.get(pg.id) ?? 0;
                  const visibleNoteCount = pg.smartNotes.filter(
                    (n) => n.sourceStrokeIds.length === 0 || (strength ?? activeNotebook.strength) === 'strong',
                  ).length;
                  const itemsCount = activeStrokeCount + visibleNoteCount;
                  return (
                    <div
                      key={pg.id}
                      className={`group flex flex-col p-1.5 rounded-xl border transition-colors ${
                        isActivePage
                          ? 'bg-amber-500/10 border-amber-500/60 text-amber-200'
                          : 'bg-neutral-950/70 border-neutral-800 text-neutral-300 hover:bg-neutral-800/50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectPage(pg.id)}
                        className="text-left cursor-pointer"
                      >
                        <PageThumbnail
                          page={pg}
                          background={background ?? activeNotebook.background}
                          noteStyle={noteStyle ?? activeNotebook.noteStyle}
                          strength={strength ?? activeNotebook.strength}
                          showOriginalInk={showOriginalInk ?? activeNotebook.showOriginalInk}
                        />
                      </button>
                      <div className="mt-1.5 px-1 flex items-center justify-between gap-1">
                        {editingPageId === pg.id && onRenamePage ? (
                          <form
                            className="flex-1 flex items-center gap-1 min-w-0"
                            onBlur={(e) => {
                              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                                const trimmed = draftPageTitle.trim();
                                if (trimmed) onRenamePage(pg.id, trimmed);
                                setEditingPageId(null);
                              }
                            }}
                            onSubmit={(e) => {
                              e.preventDefault();
                              const trimmed = draftPageTitle.trim();
                              if (trimmed) onRenamePage(pg.id, trimmed);
                              setEditingPageId(null);
                            }}
                          >
                            <input
                              autoFocus
                              type="text"
                              maxLength={MAX_TITLE_CHARS}
                              aria-label={`Nuovo nome per ${pg.title || `Pagina ${idx + 1}`}`}
                              value={draftPageTitle}
                              onChange={(e) => setDraftPageTitle(e.target.value)}
                              className="flex-1 min-w-0 px-1 py-0.5 rounded bg-neutral-950 border border-amber-500 text-neutral-100 text-[11px] outline-none"
                            />
                            <button
                              type="submit"
                              aria-label="Salva nome pagina"
                              className="p-1 rounded text-amber-400 hover:bg-white/10 cursor-pointer shrink-0"
                            >
                              <Check className="w-3 h-3" />
                            </button>
                          </form>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => onSelectPage(pg.id)}
                              className="min-w-0 flex-1 text-left cursor-pointer"
                            >
                              <div className="font-semibold tabular-nums leading-tight truncate">
                                {pg.title || `Pagina ${idx + 1}`}
                              </div>
                              <div className="text-[10px] text-neutral-400 tabular-nums truncate">
                                {itemsCount === 0
                                  ? 'Vuota'
                                  : `${activeStrokeCount} tratti${pg.smartNotes.length > 0 ? ` · ${pg.smartNotes.length} note` : ''}`}
                              </div>
                            </button>
                            {onRenamePage && (
                              <button
                                type="button"
                                aria-label={`Rinomina ${pg.title || `Pagina ${idx + 1}`}`}
                                title="Rinomina pagina"
                                onClick={() => {
                                  setConfirmDeleteNbId(null);
                                  setConfirmDeletePageId(null);
                                  setDraftPageTitle(pg.title || `Pagina ${idx + 1}`);
                                  setEditingPageId(pg.id);
                                }}
                                className="shrink-0 p-1.5 rounded-lg text-neutral-500 hover:text-white hover:bg-neutral-700/60 cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                            )}
                            {activeNotebook.pages.length > 1 && (() => {
                              const isConfirmPageDelete = confirmDeletePageId === pg.id;
                              return (
                                <button
                                  type="button"
                                  aria-label={
                                    isConfirmPageDelete
                                      ? `Conferma eliminazione pagina ${idx + 1}`
                                      : `Elimina pagina ${idx + 1}`
                                  }
                                  title={
                                    isConfirmPageDelete
                                      ? 'Tocca ancora per eliminare'
                                      : 'Elimina pagina'
                                  }
                                  onClick={() => {
                                    if (isConfirmPageDelete) {
                                      setConfirmDeletePageId(null);
                                      onDeletePage(pg.id);
                                    } else {
                                      setConfirmDeleteNbId(null);
                                      setConfirmDeletePageId(pg.id);
                                    }
                                  }}
                                  className={`shrink-0 rounded-lg transition-colors cursor-pointer ${
                                    isConfirmPageDelete
                                      ? 'px-2 py-1.5 text-[11px] font-semibold bg-rose-500/20 text-rose-200 border border-rose-500/50'
                                      : 'p-1.5 text-neutral-500 hover:text-rose-300 hover:bg-rose-500/15'
                                  }`}
                                >
                                  {isConfirmPageDelete ? 'Sicuro?' : <Trash2 className="w-3 h-3" />}
                                </button>
                              );
                            })()}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
          </>
          )}
        </div>

        {(onImportPdf || onExportBackup || onImportBackup) && (
          <div className="p-3 border-t border-white/10 bg-neutral-950/50 flex flex-col gap-2">
            {onImportPdf && (
              <>
                <input
                  ref={pdfInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) onImportPdf(file);
                  }}
                />
                <button
                  type="button"
                  onClick={() => pdfInputRef.current?.click()}
                  className="w-full flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 font-medium transition-colors cursor-pointer"
                >
                  <FileUp className="w-3.5 h-3.5" />
                  Importa PDF annotabile
                </button>
              </>
            )}
            {(onExportBackup || onImportBackup) && (
              <div className="flex items-center gap-2">
                {onExportBackup && (
                  <button
                    type="button"
                    onClick={onExportBackup}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl border border-white/10 bg-neutral-950/60 text-neutral-200 hover:bg-white/10 font-medium transition-colors cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5 text-amber-400" />
                    Backup
                  </button>
                )}
                {onImportBackup && (
                  <>
                    <input
                      ref={backupInputRef}
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) setPendingBackupFile(file);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => backupInputRef.current?.click()}
                      className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl border border-white/10 bg-neutral-950/60 text-neutral-200 hover:bg-white/10 font-medium transition-colors cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5 text-amber-400" />
                      Ripristina
                    </button>
                  </>
                )}
              </div>
            )}
            <PWAInstallButton />
          </div>
        )}
      </aside>

      {pendingBackupFile && onImportBackup && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
          onClick={() => setPendingBackupFile(null)}
        >
          <div
            ref={backupModalRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="backup-confirm-title"
            className="w-full max-w-sm rounded-2xl border border-white/10 bg-neutral-900 p-5 shadow-2xl text-neutral-100"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="backup-confirm-title" className="text-sm font-semibold">Ripristinare questo backup?</h3>
            <p className="mt-2 text-xs text-neutral-300 leading-relaxed">
              Il file <strong className="text-amber-300 break-all">{pendingBackupFile.name}</strong>{' '}
              sostituirà tutti i quaderni attualmente salvati in questo browser.
            </p>
            <div className="mt-4 flex items-center gap-2">
              <button
                ref={backupCancelBtnRef}
                type="button"
                onClick={() => setPendingBackupFile(null)}
                className="flex-1 rounded-xl border border-white/10 bg-neutral-950/60 py-2 text-xs font-medium text-neutral-200 hover:bg-white/10 transition-colors cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="button"
                onClick={() => {
                  const file = pendingBackupFile;
                  setPendingBackupFile(null);
                  onImportBackup(file);
                }}
                className="flex-1 rounded-xl bg-amber-500 py-2 text-xs font-semibold text-neutral-950 hover:bg-amber-400 transition-colors cursor-pointer"
              >
                Sostituisci quaderni
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
