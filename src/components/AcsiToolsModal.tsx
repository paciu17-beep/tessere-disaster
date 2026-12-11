import React, { useRef, useState } from 'react';
import {
  Check,
  Chrome,
  ClipboardCopy,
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

type AcsiModalTab = 'sync' | 'extractor' | 'import';

interface AcsiToolsModalProps {
  initialTab?: AcsiModalTab;
  currentMember?: AcsiSyncMemberData;
  onApplyToForm?: (data: AcsiSyncMemberData) => void;
  onParsedImportRows?: (rows: ImportedRowPreview[]) => void;
  onNotify: (message: string) => void;
  onClose: () => void;
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 40_000);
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

  // Console read-from-ACSI paste box
  const [pastedFormJson, setPastedFormJson] = useState('');
  const [formSyncError, setFormSyncError] = useState<string | null>(null);

  // F12 Extractor settings
  const [clubId, setClubId] = useState('129056');
  const [apiBaseUrl, setApiBaseUrl] = useState('https://acsionline.org/api');
  const [enrolledState, setEnrolledState] = useState('In Bozza');
  const [totalPages, setTotalPages] = useState('82');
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

  const copyWithFeedback = async (key: string, text: string, okMsg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onNotify(okMsg);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      onNotify('Copia automatica bloccata: seleziona e copia manualmente.');
    }
  };

  const handleDownloadExtension = async () => {
    if (downloadingExt) return;
    setDownloadingExt(true);
    try {
      const zipBlob = await generateAcsiChromeExtensionZip();
      triggerBlobDownload(zipBlob, 'Estensione_ACSI_DISASTER.zip');
      onNotify('Estensione Chrome scaricata (.zip). Estraila e caricala in chrome://extensions.');
    } catch {
      onNotify('Impossibile generare lo ZIP dell’estensione Chrome.');
    } finally {
      setDownloadingExt(false);
    }
  };

  const handlePushNowToExtension = () => {
    window.postMessage(
      {
        source: 'DISASTER_TESSERE_APP',
        type: 'APP_TO_ACSI',
        data: memberPayload,
      },
      window.location.origin
    );
    onNotify('Dati inviati all’estensione Chrome (se aperta su ACSI Online).');
  };

  const handleLoadFromPastedForm = () => {
    setFormSyncError(null);
    if (!onApplyToForm) return;
    try {
      const parsed = JSON.parse(pastedFormJson.trim()) as Record<string, unknown>;
      const data: AcsiSyncMemberData = {
        cognome: String(parsed.cognome || parsed.surname || '').trim().toUpperCase(),
        nome: String(parsed.nome || parsed.name || '').trim().toUpperCase(),
        cf: String(parsed.cf || parsed.taxcode || '').trim().toUpperCase(),
        email: String(parsed.email || '').trim().toLowerCase(),
        telefono: String(parsed.telefono || parsed.phone || parsed.cellulare || '').trim(),
      };
      if (!data.cognome && !data.nome && !data.cf) {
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

  const hasMemberData = Boolean(
    memberPayload.cognome ||
      memberPayload.nome ||
      memberPayload.cf ||
      memberPayload.email ||
      memberPayload.telefono
  );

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
                    <h3 className="font-semibold text-zinc-100 flex items-center gap-2">
                      <Chrome className="w-4 h-4 text-amber-400" />
                      Estensione Chrome Bidirezionale (Desktop / ChromeOS Flex)
                    </h3>
                    <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                      Quando tieni aperti ACSI Online e questo modulo in due schede di Chrome, i campi (Cognome, Nome, Codice Fiscale, Email, Cellulare) si compilano automaticamente a vicenda mentre scrivi.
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
                    Scarica Estensione Chrome (.zip)
                  </button>
                </div>

                <ol className="text-xs text-zinc-300 space-y-1 list-decimal list-inside pt-2 border-t border-[#272b36]">
                  <li>Estrai lo ZIP scaricato sul computer (su ChromeOS Flex copiane la cartella in Download).</li>
                  <li>
                    Apri <span className="font-mono text-amber-300">chrome://extensions</span> e attiva{' '}
                    <strong>Modalità sviluppatore</strong> in alto a destra.
                  </li>
                  <li>
                    Clicca <strong>Carica estensione non pacchettizzata</strong> e seleziona la cartella estratta.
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
                      className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 border border-[#2d3240] text-zinc-100 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5 text-amber-400" />
                      Invia all&apos;estensione
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#272b36]">
                  <button
                    type="button"
                    disabled={!hasMemberData}
                    onClick={() =>
                      void copyWithFeedback(
                        'fill',
                        buildFillAcsiConsoleScript(memberPayload),
                        'Script "Compila ACSI" copiato! Incollalo in Console su Inserimento Tesserato.'
                      )
                    }
                    className="inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 border border-[#2d3240] text-zinc-100 text-xs font-medium rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed"
                  >
                    {copiedKey === 'fill' ? (
                      <Check className="w-4 h-4 text-emerald-400" />
                    ) : (
                      <ClipboardCopy className="w-4 h-4 text-amber-400" />
                    )}
                    Copia script &quot;Compila ACSI&quot;
                  </button>

                  {onApplyToForm && (
                    <button
                      type="button"
                      onClick={() =>
                        void copyWithFeedback(
                          'read',
                          buildReadAcsiConsoleScript(),
                          'Script "Leggi da ACSI" copiato! Eseguilo su ACSI e incolla qui sotto il risultato.'
                        )
                      }
                      className="inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 border border-[#2d3240] text-zinc-100 text-xs font-medium rounded-lg transition-colors cursor-pointer"
                    >
                      {copiedKey === 'read' ? (
                        <Check className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <ClipboardCopy className="w-4 h-4 text-amber-400" />
                      )}
                      Copia script &quot;Leggi da ACSI&quot;
                    </button>
                  )}
                </div>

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
                    Pagine totali (metti 1 per prova veloce, 82 per tutte)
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
                      void copyWithFeedback(
                        'extractor',
                        extractorScript,
                        'Script Estrattore F12 copiato! Incollalo nella Console su acsionline.org.'
                      )
                    }
                    className="inline-flex items-center justify-center gap-2 min-h-[38px] px-4 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                  >
                    {copiedKey === 'extractor' ? (
                      <Check className="w-4 h-4" />
                    ) : (
                      <ClipboardCopy className="w-4 h-4" />
                    )}
                    Copia Script Estrattore F12
                  </button>
                </div>

                <ol className="text-xs text-zinc-400 space-y-1 list-decimal list-inside">
                  <li>
                    Apri <span className="font-mono text-zinc-200">acsionline.org</span> ed entra in{' '}
                    <strong>Tesseramenti in Bozza</strong>.
                  </li>
                  <li>
                    Premi <span className="font-mono text-amber-300">Ctrl + Maiusc + I</span> (o F12) → scheda{' '}
                    <strong>Console</strong>.
                  </li>
                  <li>
                    Se Chrome blocca l&apos;incolla, scrivi{' '}
                    <span className="font-mono text-amber-300">consenti incolla</span> + Invio, poi incolla lo script e premi Invio.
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
