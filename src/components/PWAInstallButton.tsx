import React, { useEffect, useState } from 'react';
import { MonitorDown, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  useEffect(() => {
    if (!showIOSGuide) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowIOSGuide(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showIOSGuide]);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl border border-white/10 bg-neutral-950/60 text-neutral-200 hover:bg-white/10 font-medium transition-colors cursor-pointer"
      >
        <MonitorDown className="w-3.5 h-3.5 text-amber-400" />
        Installa app
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl border border-white/10 bg-neutral-950/60 text-neutral-200 hover:bg-white/10 font-medium transition-colors cursor-pointer"
        >
          <Share className="w-3.5 h-3.5 text-amber-400" />
          Installa su iPhone / iPad
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
            onClick={() => setShowIOSGuide(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Come installare caligraph-rs su iOS"
              className="w-full max-w-xs rounded-2xl border border-white/10 bg-neutral-900 p-5 shadow-2xl text-neutral-100"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">Installa su iPhone / iPad</h3>
                <button
                  type="button"
                  aria-label="Chiudi guida"
                  onClick={() => setShowIOSGuide(false)}
                  className="p-1 rounded-lg text-neutral-400 hover:text-white hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <ol className="mt-3 space-y-2 text-xs text-neutral-300 leading-relaxed list-decimal list-inside">
                <li>
                  Tocca <strong className="text-white">Condividi</strong> nella barra di Safari.
                </li>
                <li>
                  Scorri e seleziona <strong className="text-white">Aggiungi alla schermata Home</strong>.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 w-full rounded-xl bg-amber-500/20 border border-amber-500/40 py-2 text-xs font-medium text-amber-200 hover:bg-amber-500/30 transition-colors cursor-pointer"
              >
                Ho capito
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
