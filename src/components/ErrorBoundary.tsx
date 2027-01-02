import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  inline?: boolean;
  onBack?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  isChunkError: boolean;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '', isChunkError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const msg = error?.message || 'Errore imprevisto durante il rendering.';
    const isChunkError =
      /dynamically imported module|loading chunk|chunkloaderror|loading css chunk|importing a module script failed/i.test(
        msg,
      );
    return {
      hasError: true,
      errorMessage: msg,
      isChunkError,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('caligraph-rs runtime error:', error, info.componentStack);
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, errorMessage: '', isChunkError: false });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { inline, onBack } = this.props;
    const containerClass = inline
      ? 'flex-1 w-full bg-neutral-950 text-neutral-100 flex items-center justify-center p-6'
      : 'min-h-dvh w-full bg-neutral-950 text-neutral-100 flex items-center justify-center p-6';

    return (
      <div className={containerClass}>
        <div
          role="alert"
          className="w-full max-w-md rounded-2xl border border-white/10 bg-neutral-900/90 p-6 shadow-2xl"
        >
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400 border border-amber-500/30">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-semibold text-neutral-100">
                {this.state.isChunkError
                  ? 'Nuova versione disponibile'
                  : 'Qualcosa è andato storto'}
              </h1>
              <p className="text-xs text-neutral-400">caligraph-rs</p>
            </div>
          </div>

          <p className="mt-4 text-sm text-neutral-300 leading-relaxed">
            {this.state.isChunkError
              ? "Impossibile caricare questa sezione (probabilmente l'app è stata aggiornata). Ricarica la pagina per proseguire."
              : "Si è verificato un errore imprevisto in questa vista. I tuoi quaderni e le pagine restano salvati in locale nel browser."}
          </p>

          <div className="mt-5 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={this.handleReload}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-semibold text-neutral-950 hover:bg-amber-400 transition-colors cursor-pointer"
            >
              <RotateCcw className="h-4 w-4" />
              Ricarica l&apos;app
            </button>
            {inline && onBack ? (
              <button
                type="button"
                onClick={() => {
                  this.handleRetry();
                  onBack();
                }}
                className="rounded-xl border border-white/10 bg-neutral-950/60 px-4 py-2.5 text-sm font-medium text-neutral-200 hover:bg-white/10 transition-colors cursor-pointer"
              >
                Torna al foglio
              </button>
            ) : (
              <button
                type="button"
                onClick={this.handleRetry}
                className="rounded-xl border border-white/10 bg-neutral-950/60 px-4 py-2.5 text-sm font-medium text-neutral-200 hover:bg-white/10 transition-colors cursor-pointer"
              >
                Riprova
              </button>
            )}
          </div>

          {this.state.errorMessage && (
            <details className="mt-4 rounded-xl border border-white/10 bg-neutral-950/60 p-3 text-xs text-neutral-400">
              <summary className="cursor-pointer font-medium text-neutral-300">
                Dettagli tecnici
              </summary>
              <p className="mt-2 font-mono text-[11px] break-words text-neutral-400">
                {this.state.errorMessage}
              </p>
            </details>
          )}
        </div>
      </div>
    );
  }
}
