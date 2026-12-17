import React, { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        title="Installa l'app sul dispositivo"
        className="inline-flex items-center justify-center gap-1.5 min-h-[38px] sm:min-h-[40px] px-2.5 sm:px-3 py-1.5 sm:py-2 bg-[#171a21] hover:bg-zinc-800 border border-[#2d3240] text-zinc-200 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
      >
        <Download className="w-3.5 h-3.5 text-amber-400 shrink-0" />
        <span className="sm:hidden">Installa</span>
        <span className="hidden sm:inline">Installa app</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          title="Aggiungi alla schermata Home su iPhone / iPad"
          className="inline-flex items-center justify-center gap-1.5 min-h-[38px] sm:min-h-[40px] px-2.5 sm:px-3 py-1.5 sm:py-2 bg-[#171a21] hover:bg-zinc-800 border border-[#2d3240] text-zinc-200 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span className="sm:hidden">Installa</span>
          <span className="hidden sm:inline">Installa app</span>
        </button>

        {showIOSGuide && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          >
            <div className="w-full max-w-sm rounded-xl bg-[#171a21] border border-[#272b36] p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <h3
                  id="ios-install-title"
                  className="text-base font-semibold text-zinc-100"
                >
                  Installa su iPhone / iPad
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Chiudi istruzioni"
                  className="text-zinc-400 hover:text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <ol className="space-y-2 text-sm text-zinc-300 list-decimal list-inside">
                <li>
                  Tocca il pulsante{' '}
                  <span className="inline-flex items-center gap-1 font-semibold text-amber-300">
                    <Share className="w-3.5 h-3.5" /> Condividi
                  </span>{' '}
                  nella barra di Safari.
                </li>
                <li>
                  Scorri verso il basso e seleziona{' '}
                  <strong className="text-zinc-100">
                    Aggiungi alla schermata Home
                  </strong>
                  .
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-sm font-semibold transition-colors cursor-pointer"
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
