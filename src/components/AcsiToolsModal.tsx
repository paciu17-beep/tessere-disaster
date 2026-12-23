import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Chrome,
  ClipboardCopy,
  Code2,
  Download,
  FileJson,
  Loader2,
  RefreshCw,
  Terminal,
  Upload,
  X,
} from 'lucide-react';
import type { ImportedRowPreview } from '../types';
import {
  buildAcsiExtractorScript,
  buildFillAcsiConsoleScript,
  buildReadAcsiConsoleScript,
  generateAcsiChromeExtensionZip,
  parseAcsiJsonToRows,
  type AcsiSyncMemberData,
} from '../utils/acsiBridge';
import {
  MAX_ACSI_DISCIPLINES_COUNT,
  MAX_ACSI_FIELD_LENGTH,
  MAX_DATE_STR_LENGTH,
  normalizePhoneNumber,
} from '../utils/validation';

type AcsiModalTab = 'sync' | 'extractor' | 'import';

interface AcsiToolsModalProps {
  initialTab?: AcsiModalTab;
  currentMember?: AcsiSyncMemberData;
  onApplyToForm?: (data: AcsiSyncMemberData) => void;
  onParsedImportRows?: (rows: ImportedRowPreview[]) => void;
  onNotify: (message: string) => void;
  onClose: () => void;
}

interface InlineFeedbackState {
  tab: AcsiModalTab;
  type: 'ok' | 'warn';
  title: string;
  steps?: string[];
}

interface ScriptPreviewState {
  tab: 'sync' | 'extractor';
  key: string;
  label: string;
  code: string;
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.className = 'hidden';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 40_000);
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback to hidden textarea + execCommand('copy')
    }
  }
  try {
    const activeEl = document.activeElement as HTMLElement | null;
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.className = 'fixed -left-[9999px] top-0 opacity-0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const copied = document.execCommand('copy');
    ta.remove();
    if (activeEl && typeof activeEl.focus === 'function') {
      activeEl.focus();
    }
    return copied;
  } catch {
    return false;
  }
}

export function AcsiToolsModal({
  initialTab = 'sync',
  currentMember,
  onApplyToForm,
  onParsedImportRows,
  onNotify,
  onClose,
}: AcsiToolsModalProps) {
  const [activeTab, setActiveTab] = useState<AcsiModalTab>(initialTab);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [downloadingExt, setDownloadingExt] = useState(false);
  const [inlineStatus, setInlineStatus] = useState<InlineFeedbackState | null>(null);
  const [scriptPreview, setScriptPreview] = useState<ScriptPreviewState | null>(null);
  const previewTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Console read-from-ACSI paste box
  const [pastedFormJson, setPastedFormJson] = useState('');
  const [formSyncError, setFormSyncError] = useState<string | null>(null);

  // F12 Extractor settings
  const [clubId, setClubId] = useState('129056');
  const [apiBaseUrl, setApiBaseUrl] = useState('https://www.acsionline.org/api');
  const [enrolledState, setEnrolledState] = useState('In Bozza');
  const [totalPages, setTotalPages] = useState('200');
  const [includeDetails, setIncludeDetails] = useState(true);

  // Bulk JSON import
  const [bulkJsonText, setBulkJsonText] = useState('');
  const [bulkJsonError, setBulkJsonError] = useState<string | null>(null);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);

  const memberPayload: AcsiSyncMemberData = currentMember ?? {
    cognome: '',
    nome: '',
    cf: '',
    email: '',
    telefono: '',
  };

  const selectPreviewTextarea = () => {
    setTimeout(() => {
      const el = previewTextareaRef.current;
      if (el) {
        el.focus();
        el.select();
        el.setSelectionRange(0, el.value.length);
      }
    }, 30);
  };

  const copyScriptWithFeedback = async (params: {
    tab: 'sync' | 'extractor';
    key: string;
    label: string;
    text: string;
    okTitle: string;
    steps: string[];
  }) => {
    const ok = await copyTextToClipboard(params.text);
    if (ok) {
      setCopiedKey(params.key);
      setInlineStatus({
        tab: params.tab,
        type: 'ok',
        title: params.okTitle,
        steps: params.steps,
      });
      onNotify(params.okTitle);
      setTimeout(() => setCopiedKey((prev) => (prev === params.key ? null : prev)), 2500);
    } else {
      setScriptPreview({
        tab: params.tab,
        key: params.key,
        label: params.label,
        code: params.text,
      });
      setInlineStatus({
        tab: params.tab,
        type: 'warn',
        title: 'Copia automatica bloccata dal browser: seleziona e premi Ctrl+C nel riquadro qui sotto.',
      });
      onNotify('Copia automatica bloccata: copia lo script dal riquadro manuale.');
      selectPreviewTextarea();
    }
  };

  const toggleManualScript = (
    tab: 'sync' | 'extractor',
    key: string,
    label: string,
    code: string
  ) => {
    setScriptPreview((prev) => {
      if (prev && prev.tab === tab && prev.key === key) {
        return null;
      }
      selectPreviewTextarea();
      return { tab, key, label, code };
    });
  };

  const handleDownloadExtension = async () => {
    if (downloadingExt) return;
    setDownloadingExt(true);
    try {
      const zipBlob = await generateAcsiChromeExtensionZip();
      triggerBlobDownload(zipBlob, 'Estensione_ACSI_DISASTER.zip');
      const msg = 'Estensione Chrome scaricata (.zip). Estraila e caricala in chrome://extensions.';
      setInlineStatus({
        tab: 'sync',
        type: 'ok',
        title: msg,
      });
      onNotify(msg);
    } catch {
      const msg = 'Impossibile generare lo ZIP dell’estensione Chrome.';
      setInlineStatus({
        tab: 'sync',
        type: 'warn',
        title: msg,
      });
      onNotify(msg);
    } finally {
      setDownloadingExt(false);
    }
  };

  const handlePushNowToExtension = () => {
    window.postMessage(
      {
        source: 'DISASTER_TESSERE_APP',
        type: 'APP_TO_ACSI',
        force: true,
        data: memberPayload,
      },
      window.location.origin
    );
    const msg =
      'Dati inviati all’estensione Chrome. Se hai ACSI Online aperto nella scheda accanto (con estensione attiva), i campi vengono compilati subito.';
    setInlineStatus({
      tab: 'sync',
      type: 'ok',
      title: msg,
    });
    onNotify('Dati inviati all’estensione Chrome (se aperta su ACSI Online).');
  };

  const handleLoadFromPastedForm = () => {
    setFormSyncError(null);
    if (!onApplyToForm) return;
    try {
      const parsed = JSON.parse(pastedFormJson.trim()) as Record<string, unknown>;
      const parseBoolField = (v: unknown): boolean | undefined => {
        if (typeof v === 'boolean') return v;
        if (typeof v === 'number') return v === 1;
        const s = String(v ?? '').trim().toLowerCase();
        if (!s) return undefined;
        if (['true', '1', 'si', 'sì', 'yes'].includes(s)) return true;
        if (['false', '0', 'no'].includes(s)) return false;
        return undefined;
      };
      const parseStringArray = (v: unknown): string[] => {
        if (Array.isArray(v)) {
          return v
            .map((item) => String(item || '').trim().slice(0, MAX_ACSI_FIELD_LENGTH))
            .filter(Boolean)
            .slice(0, MAX_ACSI_DISCIPLINES_COUNT);
        }
        const s = String(v ?? '').trim();
        if (!s) return [];
        return s
          .split(',')
          .map((item) => item.trim().slice(0, MAX_ACSI_FIELD_LENGTH))
          .filter(Boolean)
          .slice(0, MAX_ACSI_DISCIPLINES_COUNT);
      };
      const rawCertDate = String(parsed.dataCertificatoMedico || '').trim();
      const isoCertMatch = rawCertDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      const cleanCertDate = (
        isoCertMatch
          ? `${isoCertMatch[3]}/${isoCertMatch[2]}/${isoCertMatch[1]}`
          : rawCertDate
      ).slice(0, MAX_DATE_STR_LENGTH);
      const rawC24 = String(parsed.consenso24 || '').trim();
      const rawC25 = String(parsed.consenso25 || '').trim();
      const rawImg = String(parsed.autorizzazioneImmagine || '').trim();
      const senzaCf = parseBoolField(parsed.senzaCfItaliano);
      const disab = parseBoolField(parsed.personaConDisabilita);
      const discAcsi = parseStringArray(parsed.disciplineAcsi);
      const discConi = parseStringArray(parsed.disciplineConi);
      const data: AcsiSyncMemberData = {
        cognome: String(parsed.cognome || parsed.surname || '').trim().toUpperCase(),
        nome: String(parsed.nome || parsed.name || '').trim().toUpperCase(),
        cf: String(parsed.cf || parsed.taxcode || '').trim().toUpperCase(),
        email: String(parsed.email || '').trim().toLowerCase(),
        telefono: normalizePhoneNumber(String(parsed.telefono || parsed.phone || parsed.cellulare || '')),
        senzaCfItaliano: senzaCf,
        tipoTesseraAcsi: String(parsed.tipoTesseraAcsi || '').trim().slice(0, MAX_ACSI_FIELD_LENGTH),
        personaConDisabilita: disab,
        dataCertificatoMedico: cleanCertDate,
        qualificaAcsi: String(parsed.qualificaAcsi || '').trim().slice(0, MAX_ACSI_FIELD_LENGTH),
        disciplineAcsi: discAcsi,
        disciplineConi: discConi,
        assicurazioneAcsi: String(parsed.assicurazioneAcsi || '').trim().slice(0, MAX_ACSI_FIELD_LENGTH),
        consenso24:
          rawC24 === 'Presto il consenso' || rawC24 === 'Non presto' ? rawC24 : '',
        consenso25:
          rawC25 === 'Presto il consenso' || rawC25 === 'Non presto' ? rawC25 : '',
        autorizzazioneImmagine:
          rawImg === 'Autorizzo' || rawImg === 'Non autorizzo' ? rawImg : '',
      };
      if (
        !data.cognome &&
        !data.nome &&
        !data.cf &&
        !data.email &&
        !data.telefono &&
        data.senzaCfItaliano === undefined &&
        !data.tipoTesseraAcsi &&
        data.personaConDisabilita === undefined &&
        !data.dataCertificatoMedico &&
        !data.qualificaAcsi &&
        discAcsi.length === 0 &&
        discConi.length === 0 &&
        !data.assicurazioneAcsi &&
        !data.consenso24 &&
        !data.consenso25 &&
        !data.autorizzazioneImmagine
      ) {
        setFormSyncError('Nessun dato valido trovato nel JSON incollato.');
        return;
      }
      onApplyToForm(data);
      onNotify('Dati caricati nel modulo da ACSI Online.');
      onClose();
    } catch {
      setFormSyncError('JSON non valido. Copia l’output generato dallo script in Console.');
    }
  };

  const handleBulkJsonTextImport = (rawText: string) => {
    setBulkJsonError(null);
    if (!onParsedImportRows) return;
    try {
      const rows = parseAcsiJsonToRows(rawText);
      if (rows.length === 0) {
        setBulkJsonError('Nessun tesserato trovato nel JSON fornito.');
        return;
      }
      onParsedImportRows(rows);
      onClose();
    } catch {
      setBulkJsonError('JSON non valido. Verifica di aver incollato tutta la risposta o il file .json.');
    }
  };

  const handleBulkJsonFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBulkJsonError(null);
    try {
      const text = await file.text();
      handleBulkJsonTextImport(text);
    } catch {
      setBulkJsonError('Impossibile leggere il file JSON selezionato.');
    }
  };

  const extractorScript = buildAcsiExtractorScript({
    clubId,
    apiBaseUrl,
    enrolledState,
    totalPages: Number(totalPages) || 1,
    includeDetails,
  });

  const fillScript = buildFillAcsiConsoleScript(memberPayload);
  const readScript = buildReadAcsiConsoleScript();

  const hasMemberData = Boolean(
    memberPayload.cognome ||
      memberPayload.nome ||
      memberPayload.cf ||
      memberPayload.email ||
      memberPayload.telefono ||
      memberPayload.senzaCfItaliano ||
      memberPayload.tipoTesseraAcsi ||
      memberPayload.personaConDisabilita ||
      memberPayload.dataCertificatoMedico ||
      memberPayload.qualificaAcsi ||
      (memberPayload.disciplineAcsi && memberPayload.disciplineAcsi.length > 0) ||
      (memberPayload.disciplineConi && memberPayload.disciplineConi.length > 0) ||
      memberPayload.assicurazioneAcsi ||
      memberPayload.consenso24 ||
      memberPayload.consenso25 ||
      memberPayload.autorizzazioneImmagine
  );

  const renderInlineStatus = (tab: AcsiModalTab) => {
    if (!inlineStatus || inlineStatus.tab !== tab) return null;
    const isOk = inlineStatus.type === 'ok';
    return (
      <div
        role="status"
        className={`rounded-lg border px-3.5 py-3 text-xs space-y-1.5 ${
          isOk
            ? 'bg-emerald-950/50 border-emerald-700/60 text-emerald-100'
            : 'bg-amber-950/50 border-amber-700/60 text-amber-100'
        }`}
      >
        <div className="flex items-start gap-2 font-semibold">
          {isOk ? (
            <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          )}
          <span>{inlineStatus.title}</span>
        </div>
        {inlineStatus.steps && inlineStatus.steps.length > 0 && (
          <ol className="list-decimal list-inside space-y-0.5 pl-6 text-emerald-200/90">
            {inlineStatus.steps.map((step, idx) => (
              <li key={idx}>{step}</li>
            ))}
          </ol>
        )}
      </div>
    );
  };

  const renderManualScriptBox = (tab: 'sync' | 'extractor') => {
    if (!scriptPreview || scriptPreview.tab !== tab) return null;
    return (
      <div className="bg-[#0e1015] border border-[#2d3240] rounded-lg p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-zinc-300">
            Codice manuale: <strong className="text-amber-300">{scriptPreview.label}</strong>
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={selectPreviewTextarea}
              className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 border border-[#2d3240] text-[11px] font-medium text-zinc-200 cursor-pointer"
            >
              Seleziona tutto
            </button>
            <button
              type="button"
              onClick={() => setScriptPreview(null)}
              className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              Nascondi
            </button>
          </div>
        </div>
        <textarea
          ref={previewTextareaRef}
          readOnly
          rows={4}
          value={scriptPreview.code}
          onFocus={(e) => e.currentTarget.select()}
          className="w-full px-3 py-2 bg-[#090b0f] border border-[#272b36] rounded text-[11px] font-mono text-zinc-200 focus:outline-none focus:border-amber-500"
        />
      </div>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="acsi-tools-title"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
    >
      <div className="max-w-3xl w-full bg-[#171a21] border border-[#272b36] rounded-xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-5 sm:px-6 py-4 border-b border-[#272b36] flex items-center justify-between gap-4">
          <div>
            <h2 id="acsi-tools-title" className="text-lg font-semibold text-zinc-100">
              Integrazione ACSI Online (acsionline.org)
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Sincronizza il modulo tra ACSI e DIS_ASTER, oppure estrai tutte le bozze con email e telefono via F12.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi strumenti ACSI"
            className="text-zinc-400 hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Sub-navigation tabs */}
        <div className="px-5 sm:px-6 border-b border-[#272b36] flex flex-wrap gap-4 bg-[#13161c] text-xs sm:text-sm font-medium">
          <button
            type="button"
            onClick={() => setActiveTab('sync')}
            className={`py-2.5 border-b-2 inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              activeTab === 'sync'
                ? 'border-amber-400 text-zinc-100'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Chrome className="w-4 h-4 text-amber-400" />
            Sync Modulo &amp; Estensione
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('extractor')}
            className={`py-2.5 border-b-2 inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              activeTab === 'extractor'
                ? 'border-amber-400 text-zinc-100'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Terminal className="w-4 h-4 text-amber-400" />
            Estrattore F12 (Bozze)
          </button>
          {onParsedImportRows && (
            <button
              type="button"
              onClick={() => setActiveTab('import')}
              className={`py-2.5 border-b-2 inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                activeTab === 'import'
                  ? 'border-amber-400 text-zinc-100'
                  : 'border-transparent text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <FileJson className="w-4 h-4 text-amber-400" />
              Importa JSON ACSI
            </button>
          )}
        </div>

        <div className="p-5 sm:p-6 overflow-y-auto flex-1 space-y-5 text-sm">
          {activeTab === 'sync' && (
            <>
              <div className="bg-[#13161c] border border-[#272b36] rounded-lg p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="font-semibold text-zinc-100 flex items-center gap-2 flex-wrap">
                      <Chrome className="w-4 h-4 text-amber-400" />
                      <span>Estensione Chrome Bidirezionale (Desktop / ChromeOS Flex)</span>
                      <span className="text-[11px] font-mono text-amber-300 font-medium">v1.5.0</span>
                    </h3>
                    <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                      Quando tieni aperti ACSI Online e questo modulo in due schede di Chrome, si sincronizzano automaticamente anagrafica (Cognome, Nome, Codice Fiscale, Email, Cellulare), i nuovi campi ACSI (Senza CF italiano, Tessera, Disabilità, Certificato medico, Qualifica, Discipline ACSI/CONI, Assicurazione) e le scelte privacy/immagine (2.4, 2.5 e immagine). La versione <strong>1.5.0</strong> migliora la ricerca e la selezione nei menu a tendina personalizzati di ACSI (Qualifica, Discipline ACSI, Assicurazione, Tessera, +39) con ricerca interna, attesa caricamento opzioni e invio forzato anche sugli stessi dati.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={downloadingExt}
                    onClick={() => void handleDownloadExtension()}
                    className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-zinc-950 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {downloadingExt ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Download className="w-4 h-4" />
                    )}
                    Scarica Estensione Chrome v1.5.0 (.zip)
                  </button>
                </div>

                <ol className="text-xs text-zinc-300 space-y-1 list-decimal list-inside pt-2 border-t border-[#272b36]">
                  <li>Estrai lo ZIP scaricato sul computer (se l&apos;avevi già installata, sovrascrivi i file nella stessa cartella).</li>
                  <li>
                    Apri <span className="font-mono text-amber-300">chrome://extensions</span> e attiva{' '}
                    <strong>Modalità sviluppatore</strong> in alto a destra.
                  </li>
                  <li>
                    Clicca <strong>Carica estensione non pacchettizzata</strong> (o l&apos;icona <strong>Ricarica</strong> se era già installata) e verifica la versione <strong>1.5.0</strong>.
                  </li>
                </ol>
              </div>

              {/* Console / instant push actions */}
              <div className="bg-[#13161c] border border-[#272b36] rounded-lg p-4 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h3 className="font-semibold text-zinc-100">
                      Compila o Leggi subito con ACSI Online
                    </h3>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      {hasMemberData
                        ? `Socio attivo: ${memberPayload.cognome} ${memberPayload.nome} (${memberPayload.cf || 'CF mancante'})`
                        : 'Compila prima un socio nel Modulo o selezionalo dal Lineup.'}
                    </p>
                  </div>
                  {hasMemberData && (
                    <button
                      type="button"
                      onClick={handlePushNowToExtension}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Invia all&apos;estensione
                    </button>
                  )}
                </div>

                <p className="text-xs text-zinc-400 leading-relaxed">
                  <strong>Con estensione installata:</strong> premi <span className="text-zinc-200">Invia all&apos;estensione</span>.{' '}
                  <strong>Senza estensione:</strong> usa i pulsanti qui sotto per copiare lo script da incollare nella Console di ACSI (<span className="font-mono text-zinc-300">Ctrl + Maiusc + I</span>).
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#272b36]">
                  <button
                    type="button"
                    disabled={!hasMemberData}
                    onClick={() =>
                      void copyScriptWithFeedback({
                        tab: 'sync',
                        key: 'fill',
                        label: 'Compila ACSI',
                        text: fillScript,
                        okTitle: 'Script "Compila ACSI" copiato negli appunti!',
                        steps: [
                          'Passa alla scheda di ACSI Online nella schermata di inserimento tesserato.',
                          'Premi Ctrl + Maiusc + I (su ChromeOS Flex) e apri la scheda Console.',
                          'Se Chrome blocca l’incolla, scrivi "consenti incolla" + Invio, poi premi Ctrl + V e Invio.',
                        ],
                      })
                    }
                    className="inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 border border-[#2d3240] text-zinc-100 text-xs font-medium rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed"
                  >
                    {copiedKey === 'fill' ? (
                      <Check className="w-4 h-4 text-emerald-400" />
                    ) : (
                      <ClipboardCopy className="w-4 h-4 text-amber-400" />
                    )}
                    {copiedKey === 'fill' ? 'Script "Compila ACSI" copiato!' : 'Copia script "Compila ACSI"'}
                  </button>

                  {onApplyToForm && (
                    <button
                      type="button"
                      onClick={() =>
                        void copyScriptWithFeedback({
                          tab: 'sync',
                          key: 'read',
                          label: 'Leggi da ACSI',
                          text: readScript,
                          okTitle: 'Script "Leggi da ACSI" copiato negli appunti!',
                          steps: [
                            'Passa alla scheda di ACSI Online con i campi del socio aperti.',
                            'Premi Ctrl + Maiusc + I → Console → incolla (Ctrl + V) + Invio.',
                            'Incolla il risultato JSON nel riquadro qui sotto e clicca "Carica nel Modulo".',
                          ],
                        })
                      }
                      className="inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 border border-[#2d3240] text-zinc-100 text-xs font-medium rounded-lg transition-colors cursor-pointer"
                    >
                      {copiedKey === 'read' ? (
                        <Check className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <ClipboardCopy className="w-4 h-4 text-amber-400" />
                      )}
                      {copiedKey === 'read' ? 'Script "Leggi da ACSI" copiato!' : 'Copia script "Leggi da ACSI"'}
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs">
                  {hasMemberData && (
                    <button
                      type="button"
                      onClick={() => toggleManualScript('sync', 'fill', 'Compila ACSI', fillScript)}
                      className="inline-flex items-center gap-1.5 text-zinc-400 hover:text-amber-300 cursor-pointer"
                    >
                      <Code2 className="w-3.5 h-3.5" />
                      {scriptPreview?.tab === 'sync' && scriptPreview.key === 'fill'
                        ? 'Nascondi codice "Compila ACSI"'
                        : 'Mostra codice "Compila ACSI" per copia manuale'}
                    </button>
                  )}
                  {onApplyToForm && (
                    <button
                      type="button"
                      onClick={() => toggleManualScript('sync', 'read', 'Leggi da ACSI', readScript)}
                      className="inline-flex items-center gap-1.5 text-zinc-400 hover:text-amber-300 cursor-pointer"
                    >
                      <Code2 className="w-3.5 h-3.5" />
                      {scriptPreview?.tab === 'sync' && scriptPreview.key === 'read'
                        ? 'Nascondi codice "Leggi da ACSI"'
                        : 'Mostra codice "Leggi da ACSI"'}
                    </button>
                  )}
                </div>

                {renderInlineStatus('sync')}
                {renderManualScriptBox('sync')}

                {onApplyToForm && (
                  <div className="space-y-2 pt-2 border-t border-[#272b36]">
                    <label className="block text-xs font-medium text-zinc-300">
                      Incolla qui i dati copiati da ACSI (senza estensione) per compilare il Modulo:
                    </label>
                    <textarea
                      rows={3}
                      value={pastedFormJson}
                      onChange={(e) => setPastedFormJson(e.target.value)}
                      placeholder='{"cognome":"ROSSI","nome":"MARIO","cf":"RSSMRA85M01D142I","email":"...","telefono":"..."}'
                      className="w-full px-3 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-xs font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
                    />
                    {formSyncError && (
                      <p className="text-xs text-red-400">{formSyncError}</p>
                    )}
                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={!pastedFormJson.trim()}
                        onClick={handleLoadFromPastedForm}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-700 disabled:text-zinc-400 text-zinc-950 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                      >
                        Carica nel Modulo
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {activeTab === 'extractor' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1">
                    ID Sodalizio ACSI
                  </label>
                  <input
                    type="text"
                    value={clubId}
                    onChange={(e) => setClubId(e.target.value)}
                    className="w-full px-3 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-xs font-mono text-zinc-100 focus:outline-none focus:border-amber-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1">
                    Pagine max (1 = 15 soci · 200 = tutte, si ferma in automatico)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={totalPages}
                    onChange={(e) => setTotalPages(e.target.value)}
                    className="w-full px-3 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-xs font-mono text-zinc-100 focus:outline-none focus:border-amber-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1">
                    Stato tesseramento (enrolledstate)
                  </label>
                  <input
                    type="text"
                    value={enrolledState}
                    onChange={(e) => setEnrolledState(e.target.value)}
                    className="w-full px-3 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1">
                    Base API (rilevata in automatico se aperta la lista)
                  </label>
                  <input
                    type="text"
                    value={apiBaseUrl}
                    onChange={(e) => setApiBaseUrl(e.target.value)}
                    className="w-full px-3 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-xs font-mono text-zinc-100 focus:outline-none focus:border-amber-500"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2.5 text-xs text-zinc-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeDetails}
                  onChange={(e) => setIncludeDetails(e.target.checked)}
                  className="w-4 h-4 accent-amber-500 rounded"
                />
                <span>
                  Scarica anche il dettaglio interno di ogni nominativo (<strong>email</strong> e{' '}
                  <strong>cellulare</strong> da <span className="font-mono">view</span>)
                </span>
              </label>

              <div className="bg-[#13161c] border border-[#272b36] rounded-lg p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-200">
                    Script Console Chrome (eseguito in locale sul tuo account ACSI)
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void copyScriptWithFeedback({
                        tab: 'extractor',
                        key: 'extractor',
                        label: 'Estrattore F12',
                        text: extractorScript,
                        okTitle: 'Script Estrattore F12 copiato negli appunti!',
                        steps: [
                          'Passa alla scheda di ACSI Online → Tesseramenti in Bozza.',
                          'Premi Ctrl + Maiusc + I → Console.',
                          'Se richiesto scrivi "consenti incolla" + Invio, poi Ctrl + V + Invio.',
                        ],
                      })
                    }
                    className="inline-flex items-center justify-center gap-2 min-h-[38px] px-4 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                  >
                    {copiedKey === 'extractor' ? (
                      <Check className="w-4 h-4" />
                    ) : (
                      <ClipboardCopy className="w-4 h-4" />
                    )}
                    {copiedKey === 'extractor' ? 'Script copiato!' : 'Copia Script Estrattore F12'}
                  </button>
                </div>

                <div className="flex items-center gap-3 text-xs">
                  <button
                    type="button"
                    onClick={() =>
                      toggleManualScript('extractor', 'extractor', 'Estrattore F12', extractorScript)
                    }
                    className="inline-flex items-center gap-1.5 text-zinc-400 hover:text-amber-300 cursor-pointer"
                  >
                    <Code2 className="w-3.5 h-3.5" />
                    {scriptPreview?.tab === 'extractor' && scriptPreview.key === 'extractor'
                      ? 'Nascondi codice script'
                      : 'Mostra codice script per copia manuale'}
                  </button>
                </div>

                {renderInlineStatus('extractor')}
                {renderManualScriptBox('extractor')}

                <ol className="text-xs text-zinc-400 space-y-1 list-decimal list-inside">
                  <li>
                    Apri <span className="font-mono text-zinc-200">www.acsionline.org</span> ed entra in{' '}
                    <strong>Tesseramenti in Bozza</strong> (aspetta che la lista appaia).
                  </li>
                  <li>
                    Premi <span className="font-mono text-amber-300">Ctrl + Maiusc + I</span> (o F12) → scheda{' '}
                    <strong>Console</strong>.
                  </li>
                  <li>
                    Incolla lo script e premi Invio (se Chrome blocca l&apos;incolla scrivi prima{' '}
                    <span className="font-mono text-amber-300">consenti incolla</span> + Invio). Se in Console compare l&apos;avviso di cliccare su{' '}
                    <strong>Tesseramenti in Bozza</strong> o cambiare pagina, fallo senza chiudere la Console: partirà da solo.
                  </li>
                  <li>
                    Al termine scaricherà <span className="font-mono text-zinc-200">acsi_tesserati_completi.json</span>: caricalo in{' '}
                    <strong>Importa Excel / JSON</strong> per portarli tutti nel Lineup.
                  </li>
                </ol>
              </div>
            </div>
          )}

          {activeTab === 'import' && onParsedImportRows && (
            <div className="space-y-4">
              <div className="bg-[#13161c] border border-[#272b36] rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="font-semibold text-zinc-100">
                    Carica file <span className="font-mono text-amber-300">acsi_tesserati_completi.json</span>
                  </h3>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Oppure seleziona un file JSON esportato da F12 → Rete → Copia risposta.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => jsonFileInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-lg transition-colors cursor-pointer shrink-0"
                >
                  <Upload className="w-4 h-4" />
                  Scegli file .json
                </button>
                <input
                  ref={jsonFileInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleBulkJsonFileChange}
                  className="hidden"
                />
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-300">
                  Oppure incolla qui il JSON copiato da DevTools (F12 → Rete → Copia risposta):
                </label>
                <textarea
                  rows={6}
                  value={bulkJsonText}
                  onChange={(e) => setBulkJsonText(e.target.value)}
                  placeholder='{"data": [{"id": 8060607, "taxcode": "TNZSVS...", "surname": "TANZARELLA", "name": "SILVESTRO"}]}'
                  className="w-full px-3 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-xs font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
                />
                {bulkJsonError && (
                  <p className="text-xs text-red-400">{bulkJsonError}</p>
                )}
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={!bulkJsonText.trim()}
                    onClick={() => handleBulkJsonTextImport(bulkJsonText)}
                    className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-700 disabled:text-zinc-400 text-zinc-950 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                  >
                    <FileJson className="w-4 h-4" />
                    Analizza JSON in anteprima
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
