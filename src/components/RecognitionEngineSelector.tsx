import React from 'react';
import {
  Download,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  Zap,
  Check,
  AlertCircle,
  ScanText,
  Cpu,
  Crown,
  FunctionSquare,
  Gauge,
} from 'lucide-react';
import {
  RECOGNITION_ENGINES,
  RECOGNITION_ENGINE_MAP,
  isHeavyRecognitionEngine,
  isWebGpuSupported,
  type LocalEngineState,
  type RecognitionEngineId,
  type RecognitionTriggerMode,
} from '../engine/recognitionEngines';
import type { LocalEngineStates } from '../engine/localOcrClient';

interface RecognitionEngineSelectorProps {
  selectedEngine: RecognitionEngineId;
  onSelectEngine: (engineId: RecognitionEngineId) => void;
  localStates: LocalEngineStates;
  onLoadEngine: (engineId: Exclude<RecognitionEngineId, 'auto'>) => void;
  onDeactivateEngine: (engineId: Exclude<RecognitionEngineId, 'auto'>) => void;
  onUnloadEngine: (engineId: Exclude<RecognitionEngineId, 'auto'>) => void;
  onRestartEngine?: (engineId: Exclude<RecognitionEngineId, 'auto'>) => void;
  onSwitchEngineDevice?: (engineId: Exclude<RecognitionEngineId, 'auto'>, device: 'webgpu' | 'wasm') => void;
  contextAiEnabled: boolean;
  onToggleContextAi: () => void;
  recognitionTriggerMode?: RecognitionTriggerMode;
  onRecognitionTriggerModeChange?: (mode: RecognitionTriggerMode) => void;
}

const ENGINE_ICONS: Readonly<Record<RecognitionEngineId, React.ComponentType<{ className?: string }>>> = {
  auto: Zap,
  ppocr: Gauge,
  lfm: ScanText,
  qwen35: Cpu,
  lighton4b: Crown,
  texteller: FunctionSquare,
};

export const RecognitionEngineSelector: React.FC<RecognitionEngineSelectorProps> = ({
  selectedEngine,
  onSelectEngine,
  localStates,
  onLoadEngine,
  onDeactivateEngine,
  onUnloadEngine,
  onRestartEngine,
  onSwitchEngineDevice,
  contextAiEnabled,
  onToggleContextAi,
  recognitionTriggerMode = 'auto',
  onRecognitionTriggerModeChange,
}) => {
  const activeMeta = RECOGNITION_ENGINE_MAP[selectedEngine];
  const activeLocalId = selectedEngine === 'auto' ? null : selectedEngine;
  const activeLocalState: LocalEngineState | null = activeLocalId
    ? localStates[activeLocalId]
    : null;
  const isCrossOriginIsolated =
    typeof window !== 'undefined' && Boolean(window.crossOriginIsolated);
  const showSingleThreadNotice =
    activeLocalId !== null &&
    activeLocalId !== 'ppocr' &&
    !isCrossOriginIsolated &&
    activeLocalState?.device !== 'webgpu';
  const isHeavyEngine = isHeavyRecognitionEngine(selectedEngine);

  return (
    <div className="flex flex-col gap-2.5">
      {/* Header row with master toggle */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-neutral-300">Motore riconoscimento</span>
        <button
          type="button"
          onClick={onToggleContextAi}
          aria-pressed={contextAiEnabled}
          className={`px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            contextAiEnabled
              ? 'bg-amber-500/20 border-amber-500/45 text-amber-300'
              : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
          }`}
        >
          {contextAiEnabled ? 'Attivo' : 'Spento'}
        </button>
      </div>

      {/* 2x2 Engine Picker Grid */}
      <div
        role="radiogroup"
        aria-label="Scelta motore di riconoscimento"
        className={`grid grid-cols-2 gap-1.5 transition-opacity ${
          contextAiEnabled ? 'opacity-100' : 'opacity-50'
        }`}
      >
        {RECOGNITION_ENGINES.map((engine, idx) => {
          const Icon = ENGINE_ICONS[engine.id];
          const isSelected = selectedEngine === engine.id;
          const localState = engine.id === 'auto' ? null : localStates[engine.id];
          const isReady = localState?.status === 'ready' || localState?.status === 'running';
          const isCached = localState?.status === 'cached';
          const isLoading = localState?.status === 'loading';
          const isUnsupported = localState?.status === 'unsupported';

          return (
            <button
              key={engine.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => onSelectEngine(engine.id)}
              onKeyDown={(e) => {
                if (
                  e.key !== 'ArrowRight' &&
                  e.key !== 'ArrowLeft' &&
                  e.key !== 'ArrowDown' &&
                  e.key !== 'ArrowUp'
                ) {
                  return;
                }
                e.preventDefault();
                const count = RECOGNITION_ENGINES.length;
                const delta =
                  e.key === 'ArrowRight'
                    ? 1
                    : e.key === 'ArrowLeft'
                      ? -1
                      : e.key === 'ArrowDown'
                        ? 2
                        : -2;
                const nextIdx = (idx + delta + count) % count;
                onSelectEngine(RECOGNITION_ENGINES[nextIdx].id);
                e.currentTarget.parentElement
                  ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
                  [nextIdx]?.focus();
              }}
              className={`group flex flex-col items-start gap-1 px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer min-w-0 ${
                isSelected
                  ? 'bg-amber-500/12 border-amber-500/65 text-amber-100'
                  : 'bg-neutral-950 border-neutral-800 text-neutral-300 hover:border-neutral-700 hover:text-white'
              }`}
            >
              <div className="flex items-center justify-between w-full gap-1.5 min-w-0">
                <span className="flex items-center gap-1.5 min-w-0">
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isSelected ? 'text-amber-300' : 'text-neutral-400 group-hover:text-neutral-200'
                    }`}
                  />
                  <span className="text-[12px] font-semibold truncate">{engine.label}</span>
                </span>
                {isReady && (
                  <Check
                    className="w-3 h-3 text-emerald-400 shrink-0"
                    aria-label="Attivo in memoria"
                  />
                )}
                {isCached && (
                  <Pause
                    className="w-3 h-3 text-neutral-400 shrink-0"
                    aria-label="Disattivato in cache"
                  />
                )}
                {isLoading && (
                  <Loader2
                    className="w-3 h-3 text-amber-400 animate-spin shrink-0"
                    aria-label="Download in corso"
                  />
                )}
                {isUnsupported && !isReady && !isCached && !isLoading && (
                  <AlertCircle
                    className="w-3 h-3 text-neutral-500 shrink-0"
                    aria-label="WebGPU richiesto"
                  />
                )}
              </div>
              <span
                className={`text-[10px] leading-tight truncate w-full ${
                  isSelected ? 'text-amber-200/75' : 'text-neutral-500'
                }`}
              >
                {engine.meta}
              </span>
            </button>
          );
        })}
      </div>

      {/* Quiet contextual detail / download control for the active engine */}
      <div className="rounded-lg bg-neutral-950/80 border border-neutral-800/90 px-2.5 py-2 flex flex-col gap-2">
        <p className="text-[11px] leading-snug text-neutral-400">
          {activeMeta.description}
          {activeMeta.caveat && (
            <span className="block mt-1 text-neutral-500">{activeMeta.caveat}</span>
          )}
        </p>

        {activeLocalId && activeLocalState && (
          <>
            {activeLocalState.status === 'idle' && (
              <button
                type="button"
                onClick={() => onLoadEngine(activeLocalId)}
                aria-label={`Scarica e prepara ${activeMeta.label}`}
                className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md bg-amber-500/18 border border-amber-500/45 text-amber-200 hover:bg-amber-500/28 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                Scarica e prepara ({activeMeta.sizeLabel})
              </button>
            )}

            {activeLocalState.status === 'loading' && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-amber-200/90 truncate">
                    {activeLocalState.statusText || 'Download modello…'}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono tabular-nums text-amber-300">
                      {Math.round(activeLocalState.progress)}%
                    </span>
                    <button
                      type="button"
                      onClick={() => onUnloadEngine(activeLocalId)}
                      className="text-neutral-400 hover:text-rose-300 underline decoration-dotted cursor-pointer whitespace-nowrap"
                    >
                      Annulla
                    </button>
                  </div>
                </div>
                <div className="h-1.5 w-full rounded-full bg-neutral-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full bg-amber-400 transition-all duration-150 ${
                      activeLocalState.progress === 0
                        ? 'animate-pulse w-1/3'
                        : activeLocalState.progress >= 99
                          ? 'animate-pulse'
                          : ''
                    }`}
                    style={
                      activeLocalState.progress > 0
                        ? { width: `${Math.max(4, Math.min(100, activeLocalState.progress))}%` }
                        : undefined
                    }
                  />
                </div>
              </div>
            )}

            {activeLocalState.status === 'cached' && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="flex items-center gap-1.5 text-neutral-300 font-medium truncate">
                    <Pause className="w-3 h-3 text-neutral-400 shrink-0" />
                    Disattivato · RAM libera
                  </span>
                  <button
                    type="button"
                    onClick={() => onUnloadEngine(activeLocalId)}
                    aria-label={`Elimina cache ${activeMeta.label}`}
                    title="Elimina anche i file salvati"
                    className="flex items-center gap-1 text-neutral-400 hover:text-rose-300 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="w-3 h-3" />
                    Elimina
                  </button>
                </div>
                {activeLocalState.error && (
                  <p className="text-[10.5px] leading-snug text-amber-200/85 break-words">
                    {activeLocalState.error}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => onLoadEngine(activeLocalId)}
                  aria-label={`Attiva ${activeMeta.label} dalla cache`}
                  className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md bg-amber-500/18 border border-amber-500/45 text-amber-200 hover:bg-amber-500/28 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Play className="w-3 h-3 shrink-0" />
                  Attiva (già in cache)
                </button>
              </div>
            )}

            {(activeLocalState.status === 'ready' || activeLocalState.status === 'running') && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span
                    className={`flex items-center gap-1.5 font-medium truncate ${
                      activeLocalState.status === 'ready' && activeLocalState.error
                        ? 'text-amber-300'
                        : 'text-emerald-300/95'
                    }`}
                  >
                    {activeLocalState.status === 'running' ? (
                      <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                    ) : activeLocalState.error ? (
                      <AlertCircle className="w-3 h-3 shrink-0" />
                    ) : (
                      <Check className="w-3 h-3 shrink-0" />
                    )}
                    {activeLocalState.status === 'running'
                      ? activeLocalState.statusText || 'Lettura…'
                      : activeLocalState.error
                        ? 'Errore ultima lettura'
                        : activeLocalState.device === 'webgpu'
                          ? 'Pronto · WebGPU'
                          : activeLocalId === 'ppocr'
                            ? 'Pronto · CPU (ultra-rapido)'
                            : 'Pronto · CPU (stabile)'}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    {onRestartEngine && (activeLocalState.status === 'running' || Boolean(activeLocalState.error)) && (
                      <button
                        type="button"
                        onClick={() => onRestartEngine(activeLocalId)}
                        aria-label={`Riavvia ${activeMeta.label}`}
                        title="Termina il worker bloccato mantenendo i file in cache"
                        className="flex items-center gap-1 text-amber-300/90 hover:text-amber-200 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Riavvia
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={activeLocalState.status === 'running'}
                      onClick={() => onDeactivateEngine(activeLocalId)}
                      aria-label={`Disattiva ${activeMeta.label} e libera RAM`}
                      title="Scarica dalla RAM mantenendo i file in cache"
                      className="flex items-center gap-1 text-neutral-300 hover:text-amber-300 disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Pause className="w-3 h-3" />
                      Disattiva
                    </button>
                    <button
                      type="button"
                      disabled={activeLocalState.status === 'running'}
                      onClick={() => onUnloadEngine(activeLocalId)}
                      aria-label={`Elimina cache ${activeMeta.label}`}
                      title="Elimina anche i file salvati"
                      className="p-0.5 text-neutral-500 hover:text-rose-300 disabled:opacity-40 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
                {activeLocalState.status === 'ready' && activeLocalState.error && (
                  <p role="alert" className="text-[10.5px] leading-snug text-rose-300/90 break-words">
                    {activeLocalState.error}
                  </p>
                )}
                {activeLocalState.status === 'ready' && activeLocalState.warning && (
                  <p className="text-[10.5px] leading-snug text-amber-200/85 break-words">
                    {activeLocalState.warning}
                  </p>
                )}
                {activeLocalState.status === 'ready' && activeLocalState.isCached === false && (
                  <p className="text-[10.5px] leading-snug text-amber-200/85 break-words">
                    Attivo solo in RAM (cache browser non salvata o spazio insufficiente): ricaricando la pagina o dopo un reset GPU dovrai riscaricarlo.
                  </p>
                )}
              </div>
            )}

            {activeLocalState.status === 'error' && (
              <div className="flex flex-col gap-1.5 text-[11px]">
                <span role="alert" className="text-rose-300 leading-snug break-words">
                  {activeLocalState.error || 'Errore download'}
                </span>
                <button
                  type="button"
                  onClick={() => onLoadEngine(activeLocalId)}
                  className="self-end flex items-center gap-1 text-amber-300 hover:text-amber-200 font-medium cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw className="w-3 h-3" />
                  Riprova
                </button>
              </div>
            )}

            {onSwitchEngineDevice &&
              activeLocalId !== 'ppocr' &&
              (activeLocalState.status === 'ready' ||
                activeLocalState.status === 'cached' ||
                activeLocalState.status === 'error') && (
                <div className="flex items-center justify-between gap-2 pt-0.5 text-[10.5px] text-neutral-400">
                  <span>
                    Modalità:{' '}
                    <span className="text-neutral-200 font-medium">
                      {activeLocalState.device === 'wasm'
                        ? 'CPU stabile'
                        : activeLocalState.device === 'webgpu'
                          ? 'GPU WebGPU'
                          : 'Automatica'}
                    </span>
                  </span>
                  {activeLocalState.device === 'wasm' ? (
                    isWebGpuSupported() && (
                      <button
                        type="button"
                        onClick={() => onSwitchEngineDevice(activeLocalId, 'webgpu')}
                        className="text-amber-300/90 hover:text-amber-200 underline decoration-dotted cursor-pointer whitespace-nowrap"
                      >
                        Prova GPU
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      onClick={() => onSwitchEngineDevice(activeLocalId, 'wasm')}
                      className="text-amber-300/90 hover:text-amber-200 underline decoration-dotted cursor-pointer whitespace-nowrap"
                    >
                      Passa a CPU
                    </button>
                  )}
                </div>
              )}

            {activeLocalState.status === 'unsupported' && (
              <p className="text-[11px] text-amber-200/80 leading-snug">
                WebGPU non disponibile su questo browser. Finché non lo cambi, verrà usato il
                riconoscimento locale del browser.
              </p>
            )}
          </>
        )}

        {showSingleThreadNotice && (
          <p
            role="note"
            className="text-[10.5px] leading-snug text-amber-200/85 bg-amber-500/10 border border-amber-500/25 rounded-md px-2 py-1.5"
          >
            CPU limitata a 1 thread (isolamento cross-origin non attivo). Apri l’app in una scheda
            autonoma o usa WebGPU per accelerare il riconoscimento.
          </p>
        )}

        {contextAiEnabled && activeLocalId && onRecognitionTriggerModeChange && (
          <div className="flex flex-col gap-1.5 pt-1 border-t border-neutral-800/80">
            <div className="flex items-center justify-between gap-2 text-[10.5px]">
              <span className="text-neutral-400">Avvio OCR</span>
              {isHeavyEngine && recognitionTriggerMode === 'auto' && (
                <span className="text-amber-300/80">Consigliato: Pausa</span>
              )}
            </div>
            <div
              role="group"
              aria-label="Modalità di avvio del riconoscimento"
              className="grid grid-cols-3 gap-1"
            >
              {(
                [
                  { id: 'auto', label: 'Auto' },
                  { id: 'long_pause', label: 'Pausa' },
                  { id: 'manual', label: 'Manuale' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={recognitionTriggerMode === opt.id}
                  onClick={() => onRecognitionTriggerModeChange(opt.id)}
                  className={`px-2 py-1 rounded-md border text-[10.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    recognitionTriggerMode === opt.id
                      ? 'bg-amber-500/20 border-amber-500/50 text-amber-200'
                      : 'bg-neutral-950 border-neutral-800 text-neutral-400 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {recognitionTriggerMode === 'manual' && (
              <span className="text-[10px] leading-snug text-neutral-500">
                I tratti restano fluidi: premi «Riconosci» in basso quando vuoi avviare il modello.
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
