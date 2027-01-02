import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Sparkles, Trash2 } from 'lucide-react';
import type { AiClusterPayload } from '../engine/types';

interface AiBridgeViewProps {
  payloads: AiClusterPayload[];
  onClearPayloads: () => void;
}

export const AiBridgeView: React.FC<AiBridgeViewProps> = ({
  payloads,
  onClearPayloads,
}) => {
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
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

  const safeIdx = payloads.length > 0 ? Math.min(selectedIdx, payloads.length - 1) : 0;
  const selected = payloads[safeIdx] ?? null;
  const formattedJson = useMemo(
    () => (selected ? JSON.stringify(selected, null, 2) : ''),
    [selected],
  );

  const handleCopy = () => {
    if (!selected) return;
    if (!navigator.clipboard?.writeText) {
      setCopyError(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopyError(false), 2500);
      return;
    }
    navigator.clipboard
      .writeText(formattedJson)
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

  return (
    <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <div className="flex flex-wrap items-end justify-between gap-4 pb-6 border-b border-neutral-800">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-semibold text-neutral-100">
            Interfaccia Bridge AI (Socket JSON + Contesto Semantico)
          </h1>
          <p className="mt-1.5 text-sm text-neutral-400 max-w-2xl">
            L&apos;app web funziona al 100% in locale senza API esterne. Ogni cluster stabilizzato
            sul foglio viene serializzato nel formato non bloccante{' '}
            <span className="font-mono text-neutral-200">caligraph-ai-v1</span> per il debug del
            riconoscimento locale e per il demone Unix Domain Socket opzionale del crate nativo
            Rust su Linux (l&apos;unico che supporta un bridge Gemini esterno su richiesta).
          </p>
        </div>

        {payloads.length > 0 && (
          <button
            type="button"
            onClick={onClearPayloads}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-neutral-800 bg-neutral-900 text-neutral-300 hover:text-white hover:bg-neutral-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Svuota coda
          </button>
        )}
      </div>

      {payloads.length === 0 ? (
        <div className="mt-8 p-10 border border-neutral-800 rounded-xl bg-neutral-900/40 text-center">
          <p className="text-sm text-neutral-300 font-medium">
            Nessun cluster inviato in questa sessione
          </p>
          <p className="mt-1 text-xs text-neutral-500">
            Disegna uno o più tratti in modalità Calligrafia nel Foglio e attendi la
            stabilizzazione del cluster per ispezionare il pacchetto JSON e il contesto riconosciuto.
          </p>
        </div>
      ) : (
        <div className="mt-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-4 min-w-0 border border-neutral-800 rounded-xl bg-neutral-900/40 divide-y divide-neutral-800">
            {payloads.map((p, idx) => (
              <button
                key={`${p.cluster_id}-${p.timestamp_ms}-${idx}`}
                type="button"
                onClick={() => setSelectedIdx(idx)}
                className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                  idx === safeIdx
                    ? 'bg-neutral-800/80 text-white'
                    : 'text-neutral-300 hover:bg-neutral-800/40'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-medium">
                  <span className="font-mono tabular-nums">Cluster #{p.cluster_id}</span>
                  <span className="text-neutral-400 tabular-nums">
                    {p.strokes.length} tratti
                  </span>
                </div>
                {p.ai_result?.recognized_text && (
                  <div className="mt-1 text-xs font-medium text-amber-400 truncate">
                    &ldquo;{p.ai_result.recognized_text}&rdquo; · {p.ai_result.context_type}
                  </div>
                )}
                <div className="mt-1 text-xs text-neutral-500 font-mono tabular-nums">
                  [{p.bounds.min_x}, {p.bounds.min_y}] → [{p.bounds.max_x}, {p.bounds.max_y}]
                </div>
              </button>
            ))}
          </div>

          <div className="lg:col-span-8 min-w-0 border border-neutral-800 rounded-xl bg-neutral-900/60 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-neutral-800">
              <span className="text-xs font-mono text-neutral-300 min-w-0 break-words">
                Payload JSON · Cluster #{selected?.cluster_id} · Forza: {selected?.strength ?? 'strong'}
              </span>
              <button
                type="button"
                onClick={handleCopy}
                className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-neutral-700 bg-neutral-800 text-neutral-200 hover:text-white transition-colors cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-amber-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copiato' : copyError ? 'Copia non riuscita' : 'Copia JSON'}
              </button>
            </div>

            {selected?.ai_result && (
              <div className="px-4 py-3 border-b border-neutral-800 bg-neutral-950/60 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 text-amber-300 font-medium">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>
                      Contesto riconosciuto: &ldquo;{selected.ai_result.recognized_text}&rdquo;
                    </span>
                    <span className="text-neutral-400 font-mono">
                      ({selected.ai_result.context_type})
                    </span>
                  </div>
                  {selected.ai_result.notes && (
                    <span className="text-neutral-400">{selected.ai_result.notes}</span>
                  )}
                </div>

                {selected.ai_result.stroke_corrections.length > 0 && (
                  <div className="flex flex-wrap gap-2 text-xs font-mono">
                    {selected.ai_result.stroke_corrections.map((c) => (
                      <span
                        key={c.id}
                        className={`px-2 py-0.5 rounded border ${
                          c.oversized_or_misplaced
                            ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                            : 'border-neutral-800 bg-neutral-900 text-neutral-300'
                        }`}
                      >
                        #{c.id} &lsquo;{c.glyph}&rsquo; → {c.role}
                        {c.oversized_or_misplaced ? ' (corretto)' : ''}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {selected?.ai_error && (
              <div className="px-4 py-2.5 border-b border-neutral-800 bg-rose-950/30 text-xs text-rose-300">
                Analisi AI non eseguita: {selected.ai_error}
              </div>
            )}

            <pre className="p-4 text-xs font-mono text-neutral-200 overflow-x-auto max-h-[520px] leading-relaxed tabular-nums">
              {formattedJson}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
