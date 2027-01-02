import React, { useEffect, useRef, useState } from 'react';
import { MonitorDown, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!showIOSGuide) {
      if (prevFocusRef.current?.isConnected && typeof prevFocusRef.current.focus === 'function') {
        prevFocusRef.current.focus();
      }
      prevFocusRef.current = null;
      return;
    }
    prevFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const raf = window.requestAnimationFrame(() => {
      modalRef.current?.querySelector<HTMLElement>('button')?.focus();
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setShowIOSGuide(false);
        return;
      }
      if (e.key === 'Tab' && modalRef.current) {
        const focusable = Array.from(
          modalRef.current.querySelectorAll<HTMLElement>('button:not([disabled])'),
        ).filter((el) => el.offsetParent !== null);
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || !modalRef.current.contains(active) || active === first) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || !modalRef.current.contains(active) || active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKeyDown, true);
    };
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
              ref={modalRef}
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
