import React, { useEffect, useState } from 'react';
import { KeyRound, Loader2, LogIn, Mail, X } from 'lucide-react';
import { SHARED_ACCESS_EMAIL } from '../firebase';

interface AuthAccessModalProps {
  open: boolean;
  initialShowAlternative?: boolean;
  signingIn: boolean;
  error: string | null;
  alternativeDisabledByConsole: boolean;
  onClose: () => void;
  onSignInGoogle: (loginHint?: string) => Promise<void>;
  onSignInAlternative: () => Promise<void>;
  onClearError: () => void;
}

export function AuthAccessModal({
  open,
  initialShowAlternative = false,
  signingIn,
  error,
  alternativeDisabledByConsole,
  onClose,
  onSignInGoogle,
  onSignInAlternative,
  onClearError,
}: AuthAccessModalProps) {
  const [showAlternative, setShowAlternative] = useState(initialShowAlternative);
  const [altEmailInput, setAltEmailInput] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setShowAlternative(initialShowAlternative);
      setAltEmailInput('');
      setLocalError(null);
    }
  }, [open, initialShowAlternative]);

  if (!open) return null;

  const displayedError = localError || error;

  const handleAlternativeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (signingIn) return;
    setLocalError(null);
    onClearError();

    const cleaned = altEmailInput.trim().toLowerCase();
    if (!cleaned) {
      setLocalError(
        `Inserisci l'e-mail alternativa ${SHARED_ACCESS_EMAIL} per continuare.`
      );
      return;
    }
    if (cleaned !== SHARED_ACCESS_EMAIL) {
      setLocalError(
        `Per l'accesso senza account Google personale è consentita solo l'e-mail ${SHARED_ACCESS_EMAIL}.`
      );
      return;
    }

    await onSignInAlternative();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-access-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget && !signingIn) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-md bg-[#171a21] border border-[#272b36] rounded-xl shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#272b36] flex items-center justify-between gap-3">
          <h2
            id="auth-access-modal-title"
            className="text-base font-semibold text-zinc-100"
          >
            Accedi al modulo soci
          </h2>
          <button
            type="button"
            disabled={signingIn}
            onClick={onClose}
            aria-label="Chiudi finestra di accesso"
            className="text-zinc-400 hover:text-white p-1 rounded-md cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {displayedError && (
            <div
              role="alert"
              className="bg-red-500/10 border border-red-500/30 text-red-300 text-xs sm:text-sm rounded-lg px-3.5 py-2.5 space-y-2"
            >
              <p>{displayedError}</p>
              {alternativeDisabledByConsole && (
                <button
                  type="button"
                  disabled={signingIn}
                  onClick={() => void onSignInGoogle(SHARED_ACCESS_EMAIL)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-md transition-colors cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Accedi tramite Google ({SHARED_ACCESS_EMAIL})
                </button>
              )}
            </div>
          )}

          <div className="space-y-2.5">
            <p className="text-xs text-zinc-400 leading-relaxed">
              Se hai un account Google, accedi direttamente per inviare il modulo e
              collegare la tua tessera:
            </p>
            <button
              type="button"
              disabled={signingIn}
              onClick={() => {
                setLocalError(null);
                onClearError();
                void onSignInGoogle();
              }}
              className="w-full inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2.5 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-zinc-950 font-semibold text-sm rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              {signingIn ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <LogIn className="w-4 h-4" />
              )}
              <span>{signingIn ? 'Accesso in corso...' : 'Accedi con Google'}</span>
            </button>
          </div>

          <div className="relative flex items-center">
            <div className="flex-grow border-t border-[#272b36]" />
            <span className="px-3 text-[11px] uppercase tracking-wider text-zinc-500">
              oppure
            </span>
            <div className="flex-grow border-t border-[#272b36]" />
          </div>

          {!showAlternative ? (
            <div className="space-y-2">
              <button
                type="button"
                disabled={signingIn}
                onClick={() => {
                  setLocalError(null);
                  onClearError();
                  setShowAlternative(true);
                }}
                className="w-full inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 bg-[#0e1015] hover:bg-zinc-800/80 border border-[#2d3240] text-zinc-200 text-xs sm:text-sm font-medium rounded-lg transition-colors cursor-pointer"
              >
                <Mail className="w-4 h-4 text-amber-400 shrink-0" />
                <span>Non accedi con email Google? Usa e-mail alternativa</span>
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void handleAlternativeSubmit(e)} className="space-y-3">
              <div className="bg-[#0e1015] border border-[#272b36] rounded-lg p-3.5 space-y-3">
                <div className="flex items-start gap-2 text-xs text-zinc-300 leading-relaxed">
                  <KeyRound className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    Inserisci l&apos;e-mail alternativa{' '}
                    <strong className="text-zinc-100">{SHARED_ACCESS_EMAIL}</strong>{' '}
                    solo per accedere all&apos;invio. Non verrà inserita nel modulo di
                    iscrizione.
                  </span>
                </div>

                <div>
                  <label
                    htmlFor="alternative-access-email"
                    className="block text-xs font-medium text-zinc-300 mb-1.5"
                  >
                    E-mail alternativa (solo accesso)
                  </label>
                  <input
                    id="alternative-access-email"
                    type="email"
                    inputMode="email"
                    autoCapitalize="none"
                    autoComplete="off"
                    value={altEmailInput}
                    onChange={(e) => {
                      setAltEmailInput(e.target.value);
                      if (localError) setLocalError(null);
                    }}
                    placeholder={SHARED_ACCESS_EMAIL}
                    className="w-full px-3 py-2 bg-[#171a21] border border-[#2d3240] rounded-lg text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
                  />
                  {altEmailInput.trim().toLowerCase() !== SHARED_ACCESS_EMAIL && (
                    <button
                      type="button"
                      onClick={() => {
                        setAltEmailInput(SHARED_ACCESS_EMAIL);
                        setLocalError(null);
                        onClearError();
                      }}
                      className="mt-1.5 text-xs font-medium text-amber-400 hover:text-amber-300 underline underline-offset-4 cursor-pointer"
                    >
                      Usa {SHARED_ACCESS_EMAIL}
                    </button>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={signingIn}
                  className="w-full inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 bg-zinc-800 hover:bg-zinc-700 border border-[#3a4152] text-zinc-100 font-semibold text-xs sm:text-sm rounded-lg transition-colors cursor-pointer disabled:opacity-60"
                >
                  {signingIn ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Mail className="w-4 h-4 text-amber-400" />
                  )}
                  <span>
                    {signingIn
                      ? 'Accesso in corso...'
                      : 'Accedi con e-mail alternativa'}
                  </span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
