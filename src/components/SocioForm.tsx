import React, { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  addDoc,
  collection,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { CheckCircle2, FileText, Loader2, LogIn, Pencil, X } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { AssociationSettings, Socio, SocioFormState } from '../types';
import {
  CF_LENGTH,
  MAX_EMAIL_LENGTH,
  MAX_NAME_LENGTH,
  MAX_PHONE_LENGTH,
  normalizeSocioForm,
  validateCodiceFiscale,
  validateSocioForm,
  type ValidationErrors,
} from '../utils/validation';

interface SocioFormProps {
  user: User | null;
  isAdmin: boolean;
  signingIn?: boolean;
  associationSettings: AssociationSettings;
  editingSocio: Socio | null;
  onCancelEdit: () => void;
  onSaved: (message: string, savedSocio?: Socio) => void;
  onNotify: (message: string) => void;
  onSignIn: () => Promise<void>;
}

const EMPTY_FORM: SocioFormState = {
  cognome: '',
  nome: '',
  cf: '',
  email: '',
  telefono: '',
  consenso24: '',
  consenso25: '',
  autorizzazioneImmagine: '',
  accettoStatuto: false,
  accettoPrivacy: false,
  data_registrazione: '',
};

export function SocioForm({
  user,
  isAdmin,
  signingIn = false,
  associationSettings,
  editingSocio,
  onCancelEdit,
  onSaved,
  onNotify,
  onSignIn,
}: SocioFormProps) {
  const [form, setForm] = useState<SocioFormState>(EMPTY_FORM);
  const [errors, setErrors] = useState<ValidationErrors>({});
  const [cfTouched, setCfTouched] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [editingFee, setEditingFee] = useState(false);
  const [draftYear, setDraftYear] = useState(
    String(associationSettings.annoTesseramento)
  );
  const [draftCost, setDraftCost] = useState(
    associationSettings.costoTessera.toFixed(2)
  );
  const [feeError, setFeeError] = useState<string | null>(null);
  const [savingFee, setSavingFee] = useState(false);

  useEffect(() => {
    if (!editingFee) {
      setDraftYear(String(associationSettings.annoTesseramento));
      setDraftCost(associationSettings.costoTessera.toFixed(2));
    }
  }, [associationSettings, editingFee]);

  const cfCleaned = form.cf.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const liveCfError =
    cfCleaned.length === CF_LENGTH || (cfTouched && cfCleaned.length > 0)
      ? validateCodiceFiscale(cfCleaned)
      : null;
  const isCfValid = cfCleaned.length === CF_LENGTH && !validateCodiceFiscale(cfCleaned);

  useEffect(() => {
    if (editingSocio) {
      setForm({
        cognome: editingSocio.cognome || '',
        nome: editingSocio.nome || '',
        cf: editingSocio.cf || '',
        email: editingSocio.email || '',
        telefono: editingSocio.telefono || '',
        consenso24: editingSocio.consenso24 || '',
        consenso25: editingSocio.consenso25 || '',
        autorizzazioneImmagine: editingSocio.autorizzazioneImmagine || '',
        accettoStatuto: Boolean(editingSocio.accettoStatuto),
        accettoPrivacy: Boolean(editingSocio.accettoPrivacy),
        data_registrazione: editingSocio.data_registrazione || '',
      });
      setErrors({});
      setCfTouched(false);
      setSubmitError(null);
    } else {
      setForm(EMPTY_FORM);
      setErrors({});
      setCfTouched(false);
      setSubmitError(null);
    }
  }, [editingSocio]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setSubmitError(null);

    if (!user) {
      setSubmitError(
        'Devi effettuare l’accesso con Google prima di inviare la scheda di tesseramento.'
      );
      return;
    }

    if (!user.emailVerified) {
      setSubmitError('Il tuo indirizzo email Google non risulta verificato.');
      return;
    }

    const validationErrors = validateSocioForm(form);
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      setSubmitError('Controlla i campi evidenziati prima di proseguire.');
      return;
    }

    setErrors({});
    setIsSubmitting(true);

    const normalized = normalizeSocioForm(form);
    const todayFormatted = new Date().toLocaleDateString('it-IT');

    try {
      if (editingSocio) {
        const docRef = doc(db, 'soci', editingSocio.id);
        const updatePayload = {
          cognome: normalized.cognome,
          nome: normalized.nome,
          cf: normalized.cf,
          email: normalized.email,
          telefono: normalized.telefono,
          consenso24: normalized.consenso24 as 'Presto il consenso' | 'Non presto',
          consenso25: normalized.consenso25 as 'Presto il consenso' | 'Non presto',
          autorizzazioneImmagine: normalized.autorizzazioneImmagine as
            | 'Autorizzo'
            | 'Non autorizzo',
          data_registrazione:
            normalized.data_registrazione ||
            editingSocio.data_registrazione ||
            todayFormatted,
          updatedAt: serverTimestamp(),
        };

        try {
          await updateDoc(docRef, updatePayload);
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `soci/${editingSocio.id}`);
        }

        const updatedSocio: Socio = {
          ...editingSocio,
          ...updatePayload,
          updatedAt: editingSocio.updatedAt,
        };
        setForm(EMPTY_FORM);
        setCfTouched(false);
        onSaved(
          `Scheda di ${normalized.cognome} ${normalized.nome} aggiornata correttamente.`,
          updatedSocio
        );
      } else {
        const createPayload = {
          cognome: normalized.cognome,
          nome: normalized.nome,
          cf: normalized.cf,
          email: normalized.email,
          telefono: normalized.telefono,
          consenso24: normalized.consenso24 as 'Presto il consenso' | 'Non presto',
          consenso25: normalized.consenso25 as 'Presto il consenso' | 'Non presto',
          autorizzazioneImmagine: normalized.autorizzazioneImmagine as
            | 'Autorizzo'
            | 'Non autorizzo',
          accettoStatuto: true,
          accettoPrivacy: true,
          data_registrazione: todayFormatted,
          submittedByUid: user.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        let createdId = '';
        try {
          const ref = await addDoc(collection(db, 'soci'), createPayload);
          createdId = ref.id;
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, 'soci');
        }

        const newSocio: Socio = {
          id: createdId,
          cognome: createPayload.cognome,
          nome: createPayload.nome,
          cf: createPayload.cf,
          email: createPayload.email,
          telefono: createPayload.telefono,
          consenso24: createPayload.consenso24,
          consenso25: createPayload.consenso25,
          autorizzazioneImmagine: createPayload.autorizzazioneImmagine,
          accettoStatuto: true,
          accettoPrivacy: true,
          data_registrazione: createPayload.data_registrazione,
          submittedByUid: user.uid,
        };

        setForm(EMPTY_FORM);
        setCfTouched(false);
        onSaved(
          `Tesseramento di ${normalized.cognome} ${normalized.nome} registrato.`,
          newSocio
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Errore durante il salvataggio su Firestore.';
      setSubmitError(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[380px_1fr] xl:grid-cols-[410px_1fr] gap-6 xl:gap-8 items-start">
      {/* Left column: Unified single-elevation association summary & legal disclosures */}
      <aside className="bg-[#171a21] border border-[#272b36] rounded-xl p-5 sm:p-6 divide-y divide-[#272b36]">
        <div className="pb-5 space-y-4">
          <div className="space-y-1">
            <p className="text-xs font-medium text-amber-400 tracking-wide">
              Domanda di Tesseramento ACSI
            </p>
            <h1 className="text-2xl font-semibold text-zinc-100 text-balance">
              APS DIS_ASTER
            </h1>
            <p className="text-sm text-zinc-400">
              Via IV Novembre, 26013 Crema (CR)
            </p>
          </div>

          <div className="pt-4 border-t border-[#272b36] space-y-2.5 text-sm">
            <div className="flex items-center justify-between gap-4">
              <span className="text-zinc-400">Tipologia tessera</span>
              <span className="text-zinc-100 font-medium tabular-nums">365 giorni</span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-zinc-400">
                Costo tessera anno{' '}
                <span className="tabular-nums font-medium text-zinc-300">
                  {associationSettings.annoTesseramento}
                </span>
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <span className="font-mono text-amber-400 font-semibold tabular-nums">
                  {associationSettings.costoTessera.toFixed(2).replace('.', ',')} €
                </span>
                {isAdmin && !editingFee && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraftYear(String(associationSettings.annoTesseramento));
                      setDraftCost(associationSettings.costoTessera.toFixed(2));
                      setFeeError(null);
                      setEditingFee(true);
                    }}
                    title="Modifica anno e costo tessera"
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-zinc-200 bg-zinc-800 hover:bg-zinc-700 border border-[#2d3240] rounded-md transition-colors cursor-pointer"
                  >
                    <Pencil className="w-3 h-3 text-amber-400" />
                    Modifica
                  </button>
                )}
              </div>
            </div>

            {isAdmin && editingFee && (
              <div className="pt-3 mt-1 border-t border-[#272b36] space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="annoTesseramento"
                      className="block text-xs text-zinc-400 mb-1"
                    >
                      Anno
                    </label>
                    <input
                      id="annoTesseramento"
                      type="number"
                      min={2020}
                      max={2100}
                      value={draftYear}
                      onChange={(e) => setDraftYear(e.target.value)}
                      className="w-full px-2.5 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="costoTessera"
                      className="block text-xs text-zinc-400 mb-1"
                    >
                      Costo (€)
                    </label>
                    <input
                      id="costoTessera"
                      type="text"
                      inputMode="decimal"
                      value={draftCost}
                      onChange={(e) => setDraftCost(e.target.value)}
                      placeholder="15,00"
                      className="w-full px-2.5 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                </div>

                {feeError && (
                  <p className="text-xs text-red-400">{feeError}</p>
                )}

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={savingFee}
                    onClick={() => {
                      setEditingFee(false);
                      setFeeError(null);
                    }}
                    className="px-3 py-1.5 text-xs font-medium text-zinc-300 bg-zinc-800 hover:bg-zinc-700 rounded-md transition-colors cursor-pointer"
                  >
                    Annulla
                  </button>
                  <button
                    type="button"
                    disabled={savingFee}
                    onClick={async () => {
                      const year = Number(draftYear.trim());
                      const cost = Number(draftCost.trim().replace(',', '.'));
                      if (!Number.isInteger(year) || year < 2020 || year > 2100) {
                        setFeeError('Inserisci un anno valido (2020-2100).');
                        return;
                      }
                      if (Number.isNaN(cost) || cost < 0 || cost > 10000) {
                        setFeeError('Inserisci una cifra valida tra 0 e 10.000 €.');
                        return;
                      }
                      const roundedCost = Math.round(cost * 100) / 100;
                      setFeeError(null);
                      setSavingFee(true);
                      try {
                        await setDoc(doc(db, 'settings', 'association'), {
                          annoTesseramento: year,
                          costoTessera: roundedCost,
                          updatedAt: serverTimestamp(),
                        });
                        setEditingFee(false);
                        onNotify(
                          `Quota tessera ${year} aggiornata a ${roundedCost.toFixed(2).replace('.', ',')} €.`
                        );
                      } catch (err) {
                        try {
                          handleFirestoreError(
                            err,
                            OperationType.WRITE,
                            'settings/association'
                          );
                        } catch (wrapped) {
                          setFeeError(
                            wrapped instanceof Error
                              ? wrapped.message
                              : 'Errore salvataggio quota.'
                          );
                        }
                      } finally {
                        setSavingFee(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-zinc-950 bg-amber-500 hover:bg-amber-400 rounded-md transition-colors cursor-pointer"
                  >
                    {savingFee && <Loader2 className="w-3 h-3 animate-spin" />}
                    Salva
                  </button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-4">
              <span className="text-zinc-400">Codice Fiscale Ente</span>
              <span className="font-mono text-zinc-100 tabular-nums">91046610191</span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-zinc-400">WhatsApp</span>
              <span className="font-mono text-zinc-100 tabular-nums">339 852 2749</span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-zinc-400 shrink-0">E-mail</span>
              <span className="text-zinc-100 truncate">disastercircolo@gmail.com</span>
            </div>
          </div>
        </div>

        <div className="pt-5 space-y-3">
          <div className="flex items-center gap-2 text-zinc-100 font-medium text-sm">
            <FileText className="w-4 h-4 text-amber-400 shrink-0" />
            <span>Dichiarazione ACSI &amp; GDPR</span>
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Il richiedente aderisce ad ACSI – Associazione di Cultura, Sport e Tempo
            Libero APS, Ente di promozione sportiva riconosciuto dal CONI e dal CIP
            nonché Rete Associativa di Terzo Settore, per il tramite del sodalizio
            affiliato DIS_ASTER (CF 91046610191).
          </p>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Con l&apos;invio dichiara di conoscere e rispettare lo Statuto ACSI, le
            polizze assicurative consultabili su{' '}
            <span className="text-zinc-200 font-medium">www.acsi.it</span> e di aver
            letto e compreso l&apos;informativa privacy ex artt. 13 e 14 Reg. UE
            2016/679 (GDPR).
          </p>
        </div>
      </aside>

      {/* Right column: Controlled Registration Form */}
      <section className="bg-[#171a21] border border-[#272b36] rounded-xl p-5 sm:p-7 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#272b36]">
          <div className="space-y-0.5">
            <h2 className="text-lg font-semibold text-zinc-100">
              {editingSocio ? 'Modifica Tesserato' : 'Dati del Socio'}
            </h2>
            <p className="text-xs text-zinc-400">
              {editingSocio
                ? `${editingSocio.cognome} ${editingSocio.nome} · ${editingSocio.cf}`
                : 'Compila tutti i campi obbligatori (*) per generare il modulo ACSI.'}
            </p>
          </div>
          {editingSocio && (
            <button
              type="button"
              onClick={onCancelEdit}
              className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-zinc-200 hover:text-white px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <X className="w-3.5 h-3.5" />
              Annulla modifica
            </button>
          )}
        </div>

        {!user && (
          <div className="pb-5 border-b border-[#272b36] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <p className="text-sm text-zinc-300">
              Accedi con Google per inviare la richiesta di tesseramento e scaricare il
              modulo PDF.
            </p>
            <button
              type="button"
              disabled={signingIn}
              onClick={() => void onSignIn()}
              className="inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-zinc-950 font-semibold text-sm rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap shrink-0"
            >
              <LogIn className="w-4 h-4" />
              {signingIn ? 'Accesso in corso...' : 'Accedi con Google'}
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="cognome"
                className="block text-xs font-medium text-zinc-300 mb-1.5"
              >
                Cognome *
              </label>
              <input
                id="cognome"
                type="text"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                maxLength={MAX_NAME_LENGTH}
                value={form.cognome}
                onChange={(e) =>
                  setForm((f) => ({ ...f, cognome: e.target.value }))
                }
                onBlur={() =>
                  setForm((f) => ({ ...f, cognome: f.cognome.trim().toUpperCase() }))
                }
                placeholder="ROSSI"
                className="w-full px-3.5 py-2.5 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm uppercase text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
                required
              />
              {errors.cognome && (
                <p className="mt-1 text-xs text-red-400">{errors.cognome}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="nome"
                className="block text-xs font-medium text-zinc-300 mb-1.5"
              >
                Nome *
              </label>
              <input
                id="nome"
                type="text"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                maxLength={MAX_NAME_LENGTH}
                value={form.nome}
                onChange={(e) =>
                  setForm((f) => ({ ...f, nome: e.target.value }))
                }
                onBlur={() =>
                  setForm((f) => ({ ...f, nome: f.nome.trim().toUpperCase() }))
                }
                placeholder="MARIO"
                className="w-full px-3.5 py-2.5 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm uppercase text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
                required
              />
              {errors.nome && (
                <p className="mt-1 text-xs text-red-400">{errors.nome}</p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor="cf"
                  className="block text-xs font-medium text-zinc-300"
                >
                  Codice Fiscale *
                </label>
                <span
                  className={`text-xs font-mono tabular-nums ${
                    isCfValid ? 'text-emerald-400' : 'text-zinc-500'
                  }`}
                >
                  {cfCleaned.length}/{CF_LENGTH}
                </span>
              </div>
              <input
                id="cf"
                type="text"
                inputMode="text"
                autoCapitalize="characters"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                maxLength={24}
                value={form.cf}
                onBlur={() => {
                  setCfTouched(true);
                  setForm((f) => ({
                    ...f,
                    cf: f.cf.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''),
                  }));
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  setForm((f) => ({ ...f, cf: val }));
                  setErrors((prev) =>
                    prev.cf ? { ...prev, cf: undefined } : prev
                  );
                }}
                placeholder="RSSMRA85M01D142I"
                className={`w-full px-3.5 py-2.5 bg-[#0e1015] border rounded-lg text-sm font-mono uppercase text-zinc-100 placeholder:text-zinc-500 focus:outline-none transition-colors ${
                  errors.cf || liveCfError
                    ? 'border-red-500/70 focus:border-red-400'
                    : isCfValid
                    ? 'border-emerald-500/60 focus:border-emerald-400'
                    : 'border-[#2d3240] focus:border-amber-500'
                }`}
                required
              />
              {(errors.cf || liveCfError) && (
                <p className="mt-1 text-xs text-red-400">
                  {errors.cf || liveCfError}
                </p>
              )}
              {!errors.cf && !liveCfError && isCfValid && (
                <p className="mt-1 text-xs text-emerald-400 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  Codice Fiscale valido
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="telefono"
                className="block text-xs font-medium text-zinc-300 mb-1.5"
              >
                Cellulare (+39) *
              </label>
              <input
                id="telefono"
                type="tel"
                maxLength={MAX_PHONE_LENGTH}
                value={form.telefono}
                onChange={(e) => setForm((f) => ({ ...f, telefono: e.target.value }))}
                placeholder="+39 339 123 4567"
                className="w-full px-3.5 py-2.5 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
                required
              />
              {errors.telefono && (
                <p className="mt-1 text-xs text-red-400">{errors.telefono}</p>
              )}
            </div>
          </div>

          <div>
            <label
              htmlFor="email"
              className="block text-xs font-medium text-zinc-300 mb-1.5"
            >
              Indirizzo e-mail (opzionale)
            </label>
            <input
              id="email"
              type="email"
              maxLength={MAX_EMAIL_LENGTH}
              value={form.email}
              onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
              placeholder="nome@esempio.it"
              className="w-full px-3.5 py-2.5 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
            />
            {errors.email && (
              <p className="mt-1 text-xs text-red-400">{errors.email}</p>
            )}
          </div>

          {/* Explicit non-preselected GDPR consent controls separated by hairlines */}
          <div className="pt-5 border-t border-[#272b36] space-y-5">
            <fieldset className="space-y-2">
              <legend className="text-xs font-medium text-zinc-300">
                Consenso trattamento dati — finalità punto 2.4 *
              </legend>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-sm">
                <label className="inline-flex items-center gap-2.5 min-h-[40px] cursor-pointer text-zinc-200">
                  <input
                    type="radio"
                    name="consenso24"
                    value="Presto il consenso"
                    checked={form.consenso24 === 'Presto il consenso'}
                    onChange={() =>
                      setForm((f) => ({ ...f, consenso24: 'Presto il consenso' }))
                    }
                    className="accent-amber-500 w-4 h-4 shrink-0"
                  />
                  Presto il consenso (Sì)
                </label>
                <label className="inline-flex items-center gap-2.5 min-h-[40px] cursor-pointer text-zinc-200">
                  <input
                    type="radio"
                    name="consenso24"
                    value="Non presto"
                    checked={form.consenso24 === 'Non presto'}
                    onChange={() =>
                      setForm((f) => ({ ...f, consenso24: 'Non presto' }))
                    }
                    className="accent-amber-500 w-4 h-4 shrink-0"
                  />
                  Non presto (No)
                </label>
              </div>
              {errors.consenso24 && (
                <p className="text-xs text-red-400">{errors.consenso24}</p>
              )}
            </fieldset>

            <fieldset className="pt-4 border-t border-[#272b36] space-y-2">
              <legend className="text-xs font-medium text-zinc-300">
                Consenso trattamento dati — finalità punto 2.5 *
              </legend>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-sm">
                <label className="inline-flex items-center gap-2.5 min-h-[40px] cursor-pointer text-zinc-200">
                  <input
                    type="radio"
                    name="consenso25"
                    value="Presto il consenso"
                    checked={form.consenso25 === 'Presto il consenso'}
                    onChange={() =>
                      setForm((f) => ({ ...f, consenso25: 'Presto il consenso' }))
                    }
                    className="accent-amber-500 w-4 h-4 shrink-0"
                  />
                  Presto il consenso (Sì)
                </label>
                <label className="inline-flex items-center gap-2.5 min-h-[40px] cursor-pointer text-zinc-200">
                  <input
                    type="radio"
                    name="consenso25"
                    value="Non presto"
                    checked={form.consenso25 === 'Non presto'}
                    onChange={() =>
                      setForm((f) => ({ ...f, consenso25: 'Non presto' }))
                    }
                    className="accent-amber-500 w-4 h-4 shrink-0"
                  />
                  Non presto (No)
                </label>
              </div>
              {errors.consenso25 && (
                <p className="text-xs text-red-400">{errors.consenso25}</p>
              )}
            </fieldset>

            <fieldset className="pt-4 border-t border-[#272b36] space-y-2">
              <legend className="text-xs font-medium text-zinc-300">
                Autorizzazione uso immagine *
              </legend>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-sm">
                <label className="inline-flex items-center gap-2.5 min-h-[40px] cursor-pointer text-zinc-200">
                  <input
                    type="radio"
                    name="autorizzazioneImmagine"
                    value="Autorizzo"
                    checked={form.autorizzazioneImmagine === 'Autorizzo'}
                    onChange={() =>
                      setForm((f) => ({ ...f, autorizzazioneImmagine: 'Autorizzo' }))
                    }
                    className="accent-amber-500 w-4 h-4 shrink-0"
                  />
                  Autorizzo (Sì)
                </label>
                <label className="inline-flex items-center gap-2.5 min-h-[40px] cursor-pointer text-zinc-200">
                  <input
                    type="radio"
                    name="autorizzazioneImmagine"
                    value="Non autorizzo"
                    checked={form.autorizzazioneImmagine === 'Non autorizzo'}
                    onChange={() =>
                      setForm((f) => ({ ...f, autorizzazioneImmagine: 'Non autorizzo' }))
                    }
                    className="accent-amber-500 w-4 h-4 shrink-0"
                  />
                  Non autorizzo (No)
                </label>
              </div>
              {errors.autorizzazioneImmagine && (
                <p className="text-xs text-red-400">
                  {errors.autorizzazioneImmagine}
                </p>
              )}
            </fieldset>
          </div>

          <div className="pt-5 border-t border-[#272b36] space-y-3">
            <div>
              <label className="inline-flex items-start gap-3 py-1 cursor-pointer text-sm text-zinc-200">
                <input
                  type="checkbox"
                  checked={form.accettoStatuto}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, accettoStatuto: e.target.checked }))
                  }
                  disabled={Boolean(editingSocio)}
                  className="mt-0.5 accent-amber-500 w-4 h-4 shrink-0"
                />
                <span>Accetto lo Statuto dell&apos;APS DIS_ASTER *</span>
              </label>
              {errors.accettoStatuto && (
                <p className="mt-1 text-xs text-red-400">{errors.accettoStatuto}</p>
              )}
            </div>

            <div>
              <label className="inline-flex items-start gap-3 py-1 cursor-pointer text-sm text-zinc-200">
                <input
                  type="checkbox"
                  checked={form.accettoPrivacy}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, accettoPrivacy: e.target.checked }))
                  }
                  disabled={Boolean(editingSocio)}
                  className="mt-0.5 accent-amber-500 w-4 h-4 shrink-0"
                />
                <span>Accetto l&apos;Informativa sulla Privacy GDPR *</span>
              </label>
              {errors.accettoPrivacy && (
                <p className="mt-1 text-xs text-red-400">{errors.accettoPrivacy}</p>
              )}
            </div>
          </div>

          {submitError && (
            <div
              role="alert"
              className="bg-red-500/10 border border-red-500/30 text-red-300 text-sm rounded-lg px-4 py-3"
            >
              {submitError}
            </div>
          )}

          <div className="pt-2">
            <button
              type="submit"
              disabled={isSubmitting || !user}
              className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-3 bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-700 disabled:text-zinc-400 text-zinc-950 font-semibold text-sm rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Salvataggio in corso...
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  {editingSocio
                    ? 'Salva modifiche tesserato'
                    : 'Salva e registra tesserato'}
                </>
              )}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
