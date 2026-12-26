import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, FileCode2 } from 'lucide-react';
import { buildRustCrateZip, RUST_SOURCE_FILES } from '../engine/rustFiles';

export const RustSourcesView: React.FC = () => {
  const [selectedPath, setSelectedPath] = useState<string>(RUST_SOURCE_FILES[0].path);
  const [copied, setCopied] = useState<boolean>(false);
  const [copyError, setCopyError] = useState<boolean>(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const activeFile =
    RUST_SOURCE_FILES.find((f) => f.path === selectedPath) ?? RUST_SOURCE_FILES[0];

  const handleCopy = () => {
    if (!navigator.clipboard?.writeText) {
      setCopyError(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopyError(false), 2500);
      return;
    }
    navigator.clipboard
      .writeText(activeFile.content)
      .then(() => {
        setCopyError(false);
        setCopied(true);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {
        setCopied(false);
        setCopyError(true);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => setCopyError(false), 2500);
      });
  };

  const handleDownloadZip = () => {
    const zipBytes = buildRustCrateZip();
    const blob = new Blob([new Uint8Array(zipBytes)], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'caligraph-rs-src.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <div className="flex flex-wrap items-end justify-between gap-4 pb-6 border-b border-neutral-800">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-semibold text-neutral-100">
            Sorgenti Nativo Rust (Linux Wayland / X11)
          </h1>
          <p className="mt-1.5 text-sm text-neutral-400 max-w-2xl">
            Crate Pure Rust completo basato su <span className="font-mono text-neutral-200">eframe</span>,{' '}
            <span className="font-mono text-neutral-200">wgpu</span> e{' '}
            <span className="font-mono text-neutral-200">kurbo</span>. Compilabile localmente su Linux con{' '}
            <span className="font-mono text-neutral-200">cargo run --release</span>.
          </p>
        </div>

        <button
          type="button"
          onClick={handleDownloadZip}
          className="flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-amber-500 text-neutral-950 hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-4 h-4" />
          Scarica Crate .zip
        </button>
      </div>

      <div className="mt-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <nav
          aria-label="File del crate Rust"
          className="lg:col-span-4 min-w-0 border border-neutral-800 rounded-xl bg-neutral-900/40 divide-y divide-neutral-800"
        >
          {RUST_SOURCE_FILES.map((file) => {
            const active = file.path === activeFile.path;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => setSelectedPath(file.path)}
                className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                  active
                    ? 'bg-neutral-800/80 text-white'
                    : 'text-neutral-300 hover:bg-neutral-800/40'
                }`}
              >
                <div className="flex items-center gap-2 text-xs font-mono font-medium">
                  <FileCode2 className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="truncate">{file.path}</span>
                </div>
                <p className="mt-1 text-xs text-neutral-400 line-clamp-1">{file.role}</p>
              </button>
            );
          })}
        </nav>

        <div className="lg:col-span-8 min-w-0 border border-neutral-800 rounded-xl bg-neutral-900/60 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-neutral-800">
            <div className="min-w-0 break-words">
              <span className="text-xs font-mono text-amber-400">{activeFile.path}</span>
              <span className="mx-2 text-neutral-600 hidden sm:inline">·</span>
              <span className="block sm:inline text-xs text-neutral-400">{activeFile.role}</span>
            </div>
            <button
              type="button"
              onClick={handleCopy}
              className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-neutral-700 bg-neutral-800 text-neutral-200 hover:text-white whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-amber-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copiato' : copyError ? 'Copia non riuscita' : 'Copia'}
            </button>
          </div>
          <pre className="p-4 text-xs font-mono text-neutral-200 overflow-x-auto max-h-[620px] leading-relaxed">
            {activeFile.content}
          </pre>
        </div>
      </div>
    </div>
  );
};
