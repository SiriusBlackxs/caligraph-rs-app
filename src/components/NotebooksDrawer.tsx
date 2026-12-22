import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Check, Download, FilePlus2, FolderPlus, Pencil, Trash2, Upload, X } from 'lucide-react';
import type { Notebook } from '../engine/types';

interface NotebooksDrawerProps {
  open: boolean;
  onClose: () => void;
  notebooks: Notebook[];
  activeNotebookId: string;
  activePageId: string;
  onSelectNotebook: (notebookId: string) => void;
  onCreateNotebook: () => void;
  onRenameNotebook: (notebookId: string, nextTitle: string) => void;
  onDeleteNotebook: (notebookId: string) => void;
  onSelectPage: (pageId: string) => void;
  onAddPage: () => void;
  onDeletePage: (pageId: string) => void;
  onExportBackup?: () => void;
  onImportBackup?: (file: File) => void;
}

export const NotebooksDrawer: React.FC<NotebooksDrawerProps> = ({
  open,
  onClose,
  notebooks,
  activeNotebookId,
  activePageId,
  onSelectNotebook,
  onCreateNotebook,
  onRenameNotebook,
  onDeleteNotebook,
  onSelectPage,
  onAddPage,
  onDeletePage,
  onExportBackup,
  onImportBackup,
}) => {
  const [editingNbId, setEditingNbId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState<string>('');
  const backupInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setEditingNbId(null);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && editingNbId === null) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editingNbId, onClose, open]);

  if (!open) return null;

  const activeNotebook = notebooks.find((n) => n.id === activeNotebookId) ?? notebooks[0];

  return (
    <div className="fixed inset-0 z-50 flex">
      <div
        className="fixed inset-0 bg-black/50 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Quaderni e pagine"
        className="relative z-10 w-80 max-w-[90vw] h-full bg-neutral-900 border-r border-neutral-800 shadow-2xl flex flex-col text-xs"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-neutral-800">
          <div className="flex items-center gap-2 text-sm font-semibold text-neutral-100">
            <BookOpen className="w-4 h-4 text-amber-400" />
            <span>Quaderni</span>
          </div>
          <button
            type="button"
            aria-label="Chiudi quaderni"
            onClick={onClose}
            className="p-1 rounded-md text-neutral-400 hover:text-white hover:bg-neutral-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-5">
          {/* Notebooks List */}
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-400">
                I tuoi quaderni ({notebooks.length})
              </span>
              <button
                type="button"
                onClick={onCreateNotebook}
                className="flex items-center gap-1 px-2 py-1 rounded-md bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 font-medium cursor-pointer"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                Nuovo
              </button>
            </div>

            <div className="flex flex-col gap-1">
              {notebooks.map((nb) => {
                const isActive = nb.id === activeNotebookId;
                const isEditing = editingNbId === nb.id;
                return (
                  <div
                    key={nb.id}
                    className={`group flex items-center gap-1.5 px-2.5 py-2 rounded-lg border transition-colors ${
                      isActive
                        ? 'bg-neutral-800/90 border-amber-500/50 text-white'
                        : 'bg-neutral-950/60 border-neutral-800/80 text-neutral-300 hover:bg-neutral-800/40'
                    }`}
                  >
                    {isEditing ? (
                      <form
                        className="flex-1 flex items-center gap-1 min-w-0"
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
                          value={draftTitle}
                          onChange={(e) => setDraftTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') setEditingNbId(null);
                          }}
                          className="flex-1 min-w-0 px-1.5 py-0.5 rounded bg-neutral-950 border border-amber-500 text-neutral-100 outline-none"
                        />
                        <button
                          type="submit"
                          aria-label="Salva nome"
                          className="p-1 text-amber-400 hover:text-amber-300 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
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
                            setDraftTitle(nb.title);
                            setEditingNbId(nb.id);
                          }}
                          className="p-1 rounded text-neutral-400 hover:text-white hover:bg-neutral-700/60 opacity-80 hover:opacity-100 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        {notebooks.length > 1 && (
                          <button
                            type="button"
                            aria-label={`Elimina ${nb.title}`}
                            title="Elimina quaderno"
                            onClick={() => onDeleteNotebook(nb.id)}
                            className="p-1 rounded text-neutral-400 hover:text-rose-300 hover:bg-rose-500/15 opacity-80 hover:opacity-100 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          <div className="h-px bg-neutral-800" />

          {/* Pages of Active Notebook */}
          {activeNotebook && (
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between px-1">
                <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-400 truncate">
                  Pagine · {activeNotebook.title}
                </span>
                <button
                  type="button"
                  onClick={onAddPage}
                  className="flex items-center gap-1 px-2 py-1 rounded-md bg-neutral-800 text-neutral-200 hover:bg-neutral-700 font-medium shrink-0 cursor-pointer"
                >
                  <FilePlus2 className="w-3.5 h-3.5" />
                  Aggiungi
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {activeNotebook.pages.map((pg, idx) => {
                  const isActivePage = pg.id === activePageId;
                  const activeStrokeCount = pg.strokes.filter((s) => !s.deleted).length;
                  const itemsCount = activeStrokeCount + pg.smartNotes.length;
                  return (
                    <div
                      key={pg.id}
                      className={`flex flex-col justify-between p-2.5 rounded-lg border transition-colors ${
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
                        <div className="font-semibold tabular-nums">Pagina {idx + 1}</div>
                        <div className="mt-0.5 text-[11px] text-neutral-400 tabular-nums">
                          {itemsCount === 0
                            ? 'Vuota'
                            : `${activeStrokeCount} tratti${pg.smartNotes.length > 0 ? ` · ${pg.smartNotes.length} note` : ''}`}
                        </div>
                      </button>
                      {activeNotebook.pages.length > 1 && (
                        <div className="mt-2 flex justify-end">
                          <button
                            type="button"
                            aria-label={`Elimina pagina ${idx + 1}`}
                            title="Elimina pagina"
                            onClick={() => onDeletePage(pg.id)}
                            className="p-1 rounded text-neutral-500 hover:text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        {(onExportBackup || onImportBackup) && (
          <div className="p-3 border-t border-neutral-800 bg-neutral-950/60 flex items-center gap-2">
            {onExportBackup && (
              <button
                type="button"
                onClick={onExportBackup}
                className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg border border-neutral-700 bg-neutral-900 text-neutral-200 hover:bg-neutral-800 font-medium transition-colors cursor-pointer"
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
                    if (file) onImportBackup(file);
                  }}
                />
                <button
                  type="button"
                  onClick={() => backupInputRef.current?.click()}
                  className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg border border-neutral-700 bg-neutral-900 text-neutral-200 hover:bg-neutral-800 font-medium transition-colors cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-amber-400" />
                  Ripristina
                </button>
              </>
            )}
          </div>
        )}
      </aside>
    </div>
  );
};
