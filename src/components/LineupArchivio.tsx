import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  collection,
  doc,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import * as XLSX from 'xlsx';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileDown,
  Loader2,
  Pencil,
  QrCode,
  Receipt,
  ScanBarcode,
  Search,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { AssociationSettings, ImportedRowPreview, Socio } from '../types';
import { esportaSociExcel } from '../utils/excelExport';
import { generaRicevutaPDF, generaSocioPDF } from '../utils/pdfGenerator';
import { parseExcelRows } from '../utils/validation';
import { CfBarcode } from './CfBarcode';

interface LineupArchivioProps {
  user: User;
  isAdmin: boolean;
  associationSettings: AssociationSettings;
  soci: Socio[];
  totalCount: number;
  hasMoreOnServer: boolean;
  loading: boolean;
  error: string | null;
  onEditSocio: (socio: Socio) => void;
  onGoToForm: () => void;
  onLoadMore: () => void;
  onLoadAll: () => void;
  onExportAll: () => Promise<Socio[]>;
  onLookupCf: (cf: string) => Promise<Socio[]>;
  onRefreshCount: () => Promise<void>;
  onNotify: (message: string) => void;
}

const FIRESTORE_BATCH_CHUNK = 400;
const ROWS_PER_PAGE = 25;

export function LineupArchivio({
  user,
  isAdmin,
  associationSettings,
  soci,
  totalCount,
  hasMoreOnServer,
  loading,
  error,
  onEditSocio,
  onGoToForm,
  onLoadMore,
  onLoadAll,
  onExportAll,
  onLookupCf,
  onRefreshCount,
  onNotify,
}: LineupArchivioProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [cfLookupResults, setCfLookupResults] = useState<Socio[]>([]);
  const [isExporting, setIsExporting] = useState(false);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const [importPreview, setImportPreview] = useState<ImportedRowPreview[] | null>(
    null
  );
  const [importError, setImportError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [codeModal, setCodeModal] = useState<{
    socio: Socio;
    mode: 'barcode' | 'qr';
  } | null>(null);

  const [ricevutaSocio, setRicevutaSocio] = useState<Socio | null>(null);
  const [ricevutaNumero, setRicevutaNumero] = useState('');
  const [ricevutaData, setRicevutaData] = useState('');
  const [ricevutaImporto, setRicevutaImporto] = useState('');
  const [ricevutaError, setRicevutaError] = useState<string | null>(null);
  const [savingRicevuta, setSavingRicevuta] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const openRicevutaModal = (s: Socio) => {
    const defaultNum = `${associationSettings.annoTesseramento}-${s.id
      .slice(-4)
      .toUpperCase()}`;
    const todayIt = new Date().toLocaleDateString('it-IT');
    setRicevutaSocio(s);
    setRicevutaNumero(s.numeroRicevuta || defaultNum);
    setRicevutaData(s.dataPagamento || todayIt);
    setRicevutaImporto(
      (typeof s.importoPagato === 'number'
        ? s.importoPagato
        : associationSettings.costoTessera
      ).toFixed(2)
    );
    setRicevutaError(null);
  };

  const handleSaveAndDownloadRicevuta = async () => {
    if (!isAdmin || !ricevutaSocio || savingRicevuta) return;
    const numero = ricevutaNumero.trim().slice(0, 40);
    const dataPag = ricevutaData.trim().slice(0, 20);
    const importo = Number(ricevutaImporto.trim().replace(',', '.'));

    if (!numero) {
      setRicevutaError('Inserisci il numero della ricevuta.');
      return;
    }
    if (!dataPag) {
      setRicevutaError('Inserisci la data di pagamento.');
      return;
    }
    if (Number.isNaN(importo) || importo < 0 || importo > 10000) {
      setRicevutaError('Inserisci un importo valido tra 0 e 10.000 €.');
      return;
    }

    const roundedImporto = Math.round(importo * 100) / 100;
    setRicevutaError(null);
    setSavingRicevuta(true);
    try {
      try {
        await updateDoc(doc(db, 'soci', ricevutaSocio.id), {
          quotaPagata: true,
          importoPagato: roundedImporto,
          dataPagamento: dataPag,
          numeroRicevuta: numero,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.UPDATE,
          `soci/${ricevutaSocio.id}`
        );
      }

      await generaRicevutaPDF(ricevutaSocio, {
        numeroRicevuta: numero,
        dataPagamento: dataPag,
        importo: roundedImporto,
        anno: associationSettings.annoTesseramento,
      });

      setCfLookupResults((prev) =>
        prev.map((item) =>
          item.id === ricevutaSocio.id
            ? {
                ...item,
                quotaPagata: true,
                importoPagato: roundedImporto,
                dataPagamento: dataPag,
                numeroRicevuta: numero,
              }
            : item
        )
      );
      const fullName = `${ricevutaSocio.cognome} ${ricevutaSocio.nome}`;
      setRicevutaSocio(null);
      onNotify(`Ricevuta ${numero} registrata e scaricata per ${fullName}.`);
    } catch (err) {
      setRicevutaError(
        err instanceof Error ? err.message : 'Errore salvataggio ricevuta.'
      );
    } finally {
      setSavingRicevuta(false);
    }
  };

  const handleCancelPagamento = async () => {
    if (!isAdmin || !ricevutaSocio || savingRicevuta) return;
    setRicevutaError(null);
    setSavingRicevuta(true);
    try {
      try {
        await updateDoc(doc(db, 'soci', ricevutaSocio.id), {
          quotaPagata: false,
          dataPagamento: '',
          numeroRicevuta: '',
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.UPDATE,
          `soci/${ricevutaSocio.id}`
        );
      }
      setCfLookupResults((prev) =>
        prev.map((item) =>
          item.id === ricevutaSocio.id
            ? {
                ...item,
                quotaPagata: false,
                dataPagamento: '',
                numeroRicevuta: '',
              }
            : item
        )
      );
      const fullName = `${ricevutaSocio.cognome} ${ricevutaSocio.nome}`;
      setRicevutaSocio(null);
      onNotify(`Incasso annullato per ${fullName}.`);
    } catch (err) {
      setRicevutaError(
        err instanceof Error ? err.message : 'Errore annullamento incasso.'
      );
    } finally {
      setSavingRicevuta(false);
    }
  };

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery]);

  useEffect(() => {
    if (!isAdmin || !hasMoreOnServer) {
      setCfLookupResults([]);
      return;
    }
    const clean = searchQuery.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.length !== 16) {
      setCfLookupResults([]);
      return;
    }
    if (soci.some((s) => s.cf.toUpperCase() === clean)) {
      setCfLookupResults([]);
      return;
    }
    let cancelled = false;
    void onLookupCf(clean).then((found) => {
      if (!cancelled) {
        setCfLookupResults(found);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isAdmin, hasMoreOnServer, searchQuery, soci, onLookupCf]);

  const combinedSoci = useMemo(() => {
    if (cfLookupResults.length === 0) return soci;
    const seen = new Set(soci.map((s) => s.id));
    const extras = cfLookupResults.filter((s) => !seen.has(s.id));
    return [...extras, ...soci];
  }, [soci, cfLookupResults]);

  const filteredSoci = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return soci;
    return combinedSoci.filter(
      (s) =>
        s.cognome.toLowerCase().includes(q) ||
        s.nome.toLowerCase().includes(q) ||
        s.cf.toLowerCase().includes(q) ||
        (s.email || '').toLowerCase().includes(q)
    );
  }, [soci, combinedSoci, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredSoci.length / ROWS_PER_PAGE));
  const safePage = Math.min(currentPage, totalPages);
  const pageStartIndex = (safePage - 1) * ROWS_PER_PAGE;
  const pagedSoci = useMemo(
    () => filteredSoci.slice(pageStartIndex, pageStartIndex + ROWS_PER_PAGE),
    [filteredSoci, pageStartIndex]
  );

  const allPageSelected =
    pagedSoci.length > 0 &&
    pagedSoci.every((s) => selectedIds.includes(s.id));

  const toggleSelectAll = () => {
    if (allPageSelected) {
      const pageSet = new Set(pagedSoci.map((s) => s.id));
      setSelectedIds((prev) => prev.filter((id) => !pageSet.has(id)));
    } else {
      const merged = new Set([
        ...selectedIds,
        ...pagedSoci.map((s) => s.id),
      ]);
      setSelectedIds(Array.from(merged));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleExportClick = async () => {
    if (isExporting || totalCount === 0) return;
    setIsExporting(true);
    try {
      const allRows = await onExportAll();
      esportaSociExcel(allRows);
    } finally {
      setIsExporting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!isAdmin || selectedIds.length === 0 || isDeleting) return;
    setIsDeleting(true);
    try {
      for (let i = 0; i < selectedIds.length; i += FIRESTORE_BATCH_CHUNK) {
        const chunk = selectedIds.slice(i, i + FIRESTORE_BATCH_CHUNK);
        const batch = writeBatch(db);
        for (const id of chunk) {
          batch.delete(doc(db, 'soci', id));
        }
        try {
          await batch.commit();
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, 'soci');
        }
      }
      const deletedCount = selectedIds.length;
      setSelectedIds([]);
      setConfirmDeleteOpen(false);
      void onRefreshCount();
      onNotify(`${deletedCount} soci eliminati dall'archivio.`);
    } finally {
      setIsDeleting(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset input so selecting the same file again still triggers onChange
    e.target.value = '';
    if (!file) return;

    setImportError(null);
    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(new Uint8Array(buffer), { type: 'array' });
      const firstSheet = workbook.SheetNames[0];
      if (!firstSheet) {
        setImportError('Il file Excel selezionato non contiene fogli validi.');
        return;
      }
      const rawData = XLSX.utils.sheet_to_json<Record<string, unknown>>(
        workbook.Sheets[firstSheet]
      );
      if (rawData.length === 0) {
        setImportError('Il foglio Excel è vuoto.');
        return;
      }
      const parsed = parseExcelRows(rawData);
      setImportPreview(parsed);
    } catch {
      setImportError('Impossibile leggere il file Excel selezionato.');
    }
  };

  const handleConfirmImport = async () => {
    if (!isAdmin || !importPreview || isImporting) return;
    const validRows = importPreview.filter((r) => r.valid);
    if (validRows.length === 0) return;

    setIsImporting(true);
    const todayFormatted = new Date().toLocaleDateString('it-IT');

    try {
      for (let i = 0; i < validRows.length; i += FIRESTORE_BATCH_CHUNK) {
        const chunk = validRows.slice(i, i + FIRESTORE_BATCH_CHUNK);
        const batch = writeBatch(db);
        for (const row of chunk) {
          const ref = doc(collection(db, 'soci'));
          batch.set(ref, {
            cognome: row.cognome,
            nome: row.nome,
            cf: row.cf,
            email: row.email,
            telefono: row.telefono,
            consenso24: row.consenso24,
            consenso25: row.consenso25,
            autorizzazioneImmagine: row.autorizzazioneImmagine,
            accettoStatuto: true,
            accettoPrivacy: true,
            data_registrazione: todayFormatted,
            submittedByUid: user.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        try {
          await batch.commit();
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, 'soci');
        }
      }
      setImportPreview(null);
      void onRefreshCount();
      onNotify(`Importati ${validRows.length} tesserati validi.`);
    } finally {
      setIsImporting(false);
    }
  };

  const validImportCount = importPreview
    ? importPreview.filter((r) => r.valid).length
    : 0;
  const invalidImportCount = importPreview
    ? importPreview.length - validImportCount
    : 0;

  return (
    <div className="space-y-6">
      {/* Header & Actions */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-zinc-100">
            {isAdmin ? 'Lineup Soci' : 'Le Mie Tessere'}
          </h1>
          <p className="text-sm text-zinc-400 tabular-nums mt-0.5">
            {totalCount} {totalCount === 1 ? 'tesserato registrato' : 'tesserati registrati'}
            {hasMoreOnServer ? ` · ${soci.length} caricati` : ''}
            {searchQuery.trim() ? ` · ${filteredSoci.length} risultati` : ''}
          </p>
        </div>

        {isAdmin && (
          <div className="grid grid-cols-2 sm:flex sm:items-center gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={() => void handleExportClick()}
              disabled={totalCount === 0 || isExporting}
              className="inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 sm:px-4 py-2 bg-[#171a21] hover:bg-zinc-800 disabled:opacity-50 border border-[#272b36] text-zinc-100 text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {isExporting ? (
                <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
              ) : (
                <Download className="w-4 h-4 text-amber-400" />
              )}
              Esporta Excel
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 sm:px-4 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Upload className="w-4 h-4" />
              Importa Excel
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls"
              onChange={handleFileChange}
              className="hidden"
            />
          </div>
        )}
      </div>

      {importError && (
        <div
          role="alert"
          className="bg-red-500/10 border border-red-500/30 text-red-300 text-sm rounded-lg px-4 py-3 flex items-center justify-between gap-4"
        >
          <span>{importError}</span>
          <button
            type="button"
            onClick={() => setImportError(null)}
            className="text-red-300 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="bg-red-500/10 border border-red-500/30 text-red-300 text-sm rounded-lg px-4 py-3"
        >
          {error}
        </div>
      )}

      {/* Search & Batch Bar */}
      <div className="bg-[#171a21] border border-[#272b36] rounded-xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cerca per cognome, nome, codice fiscale o email..."
              className="w-full pl-10 pr-4 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
            />
          </div>

          {isAdmin && selectedIds.length > 0 && (
            <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
              <span className="text-xs text-zinc-400 tabular-nums">
                {selectedIds.length} selezionati
              </span>
              <button
                type="button"
                onClick={() => setConfirmDeleteOpen(true)}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 bg-red-600 hover:bg-red-500 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Elimina selezionati
              </button>
            </div>
          )}
        </div>

        {isAdmin && hasMoreOnServer && searchQuery.trim().length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400 pt-1">
            <span className="tabular-nums">
              Ricerca sui {soci.length} soci più recenti (su {totalCount} in archivio). Per Codice Fiscale esatto la ricerca è già globale.
            </span>
            <button
              type="button"
              onClick={onLoadAll}
              className="text-amber-400 hover:text-amber-300 font-medium underline underline-offset-4 cursor-pointer whitespace-nowrap"
            >
              Carica tutti i {totalCount} soci
            </button>
          </div>
        )}
      </div>

      {/* Data Table */}
      <div className="bg-[#171a21] border border-[#272b36] rounded-xl overflow-hidden">
        {loading ? (
          <div className="divide-y divide-[#272b36]">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="px-5 py-4 flex items-center justify-between gap-4 animate-pulse"
              >
                <div className="space-y-2 flex-1">
                  <div className="h-4 w-48 bg-zinc-800 rounded" />
                  <div className="h-3 w-72 bg-zinc-800/70 rounded" />
                </div>
                <div className="h-8 w-32 bg-zinc-800 rounded" />
              </div>
            ))}
          </div>
        ) : filteredSoci.length === 0 ? (
          <div className="px-6 py-14 text-center space-y-3">
            <Users className="w-8 h-8 text-zinc-500 mx-auto" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-zinc-200">
                {searchQuery.trim()
                  ? 'Nessun tesserato corrisponde alla ricerca.'
                  : 'Nessun tesserato registrato al momento.'}
              </p>
              <p className="text-xs text-zinc-400">
                {searchQuery.trim()
                  ? 'Prova a modificare i criteri di ricerca.'
                  : 'Compila il modulo per registrare la prima tessera ACSI.'}
              </p>
            </div>
            {!searchQuery.trim() && (
              <button
                type="button"
                onClick={onGoToForm}
                className="inline-flex items-center px-4 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
              >
                Vai al modulo
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Mobile & Tablet (< lg): Stacked zero-scroll rows */}
            <div className="lg:hidden divide-y divide-[#272b36]">
              {isAdmin && (
                <div className="px-4 py-2.5 bg-[#13161c] flex items-center justify-between text-xs text-zinc-400">
                  <label className="inline-flex items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      aria-label="Seleziona soci nella pagina"
                      checked={allPageSelected}
                      onChange={toggleSelectAll}
                      className="accent-amber-500 w-4 h-4 cursor-pointer"
                    />
                    <span className="font-medium text-zinc-300">Seleziona pagina</span>
                  </label>
                  <span className="tabular-nums">
                    {pagedSoci.length} di {filteredSoci.length}
                  </span>
                </div>
              )}

              {pagedSoci.map((s) => (
                <div key={s.id} className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      {isAdmin && (
                        <input
                          type="checkbox"
                          aria-label={`Seleziona ${s.cognome} ${s.nome}`}
                          checked={selectedIds.includes(s.id)}
                          onChange={() => toggleSelectOne(s.id)}
                          className="mt-1 accent-amber-500 w-4 h-4 shrink-0 cursor-pointer"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="font-medium text-sm text-zinc-100 break-words">
                          <span>{s.cognome}</span>{' '}
                          <span className="font-normal text-zinc-300">{s.nome}</span>
                        </div>
                        <div className="mt-0.5 font-mono text-xs text-zinc-300 tabular-nums break-all">
                          {s.cf}
                        </div>
                      </div>
                    </div>

                    {isAdmin && (
                      <div className="text-right text-xs tabular-nums shrink-0">
                        {s.quotaPagata ? (
                          <span className="text-emerald-400 font-medium">
                            Pagata ·{' '}
                            {(typeof s.importoPagato === 'number'
                              ? s.importoPagato
                              : associationSettings.costoTessera
                            )
                              .toFixed(2)
                              .replace('.', ',')}{' '}
                            €
                          </span>
                        ) : (
                          <span className="text-amber-400 font-medium">
                            Da incassare
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
                    <span className="font-mono text-zinc-300 tabular-nums">
                      {s.telefono}
                    </span>
                    <span className="text-zinc-600" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono tabular-nums">
                      {s.data_registrazione}
                    </span>
                    {s.email && (
                      <>
                        <span className="text-zinc-600" aria-hidden="true">
                          ·
                        </span>
                        <span className="break-all">{s.email}</span>
                      </>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setCodeModal({ socio: s, mode: 'barcode' })}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer"
                    >
                      <ScanBarcode className="w-3.5 h-3.5 text-amber-400" />
                      Barcode
                    </button>
                    <button
                      type="button"
                      onClick={() => setCodeModal({ socio: s, mode: 'qr' })}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer"
                    >
                      <QrCode className="w-3.5 h-3.5 text-amber-400" />
                      QR Code
                    </button>
                    <button
                      type="button"
                      onClick={() => void generaSocioPDF(s, associationSettings)}
                      className={`inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                        isAdmin ? '' : 'col-span-2 sm:col-span-1'
                      }`}
                    >
                      <FileDown className="w-3.5 h-3.5" />
                      PDF
                    </button>
                    {isAdmin && (
                      <>
                        <button
                          type="button"
                          onClick={() => openRicevutaModal(s)}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-md transition-colors cursor-pointer"
                        >
                          <Receipt className="w-3.5 h-3.5" />
                          Ricevuta
                        </button>
                        <button
                          type="button"
                          onClick={() => onEditSocio(s)}
                          className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5 text-amber-400" />
                          Modifica
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop (>= lg): Zero-scroll compact table */}
            <div className="hidden lg:block">
              <table className="w-full table-fixed text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#272b36] text-xs font-medium text-zinc-400 bg-[#13161c]">
                    {isAdmin && (
                      <th className="py-3 pl-4 pr-1.5 w-9">
                        <input
                          type="checkbox"
                          aria-label="Seleziona soci nella pagina"
                          checked={allPageSelected}
                          onChange={toggleSelectAll}
                          className="accent-amber-500 w-4 h-4 cursor-pointer"
                        />
                      </th>
                    )}
                    <th className="py-3 px-2.5">Socio &amp; Codice Fiscale</th>
                    <th className="py-3 px-2.5 w-[175px]">Contatti</th>
                    {isAdmin && <th className="py-3 px-2.5 w-[115px]">Quota</th>}
                    <th
                      className={`py-3 pl-1.5 pr-3 text-right ${
                        isAdmin ? 'w-[395px] xl:w-[425px]' : 'w-[245px]'
                      }`}
                    >
                      Azioni
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#272b36] text-sm">
                  {pagedSoci.map((s) => (
                    <tr
                      key={s.id}
                      className="hover:bg-zinc-800/35 transition-colors"
                    >
                      {isAdmin && (
                        <td className="py-3 pl-4 pr-1.5 align-middle">
                          <input
                            type="checkbox"
                            aria-label={`Seleziona ${s.cognome} ${s.nome}`}
                            checked={selectedIds.includes(s.id)}
                            onChange={() => toggleSelectOne(s.id)}
                            className="accent-amber-500 w-4 h-4 cursor-pointer"
                          />
                        </td>
                      )}
                      <td className="py-3 px-2.5 align-middle min-w-0">
                        <div className="font-medium text-zinc-100 truncate">
                          <span>{s.cognome}</span>{' '}
                          <span className="font-normal text-zinc-300">{s.nome}</span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-xs text-zinc-400 font-mono tabular-nums">
                          <span className="text-zinc-300">{s.cf}</span>
                          <span className="text-zinc-600" aria-hidden="true">
                            ·
                          </span>
                          <span>{s.data_registrazione}</span>
                        </div>
                      </td>
                      <td className="py-3 px-2.5 align-middle min-w-0">
                        <div className="font-mono text-xs text-zinc-200 tabular-nums truncate">
                          {s.telefono}
                        </div>
                        <div
                          title={s.email || undefined}
                          className="mt-0.5 text-xs text-zinc-400 truncate"
                        >
                          {s.email || '—'}
                        </div>
                      </td>
                      {isAdmin && (
                        <td className="py-3 px-2.5 align-middle text-xs tabular-nums">
                          {s.quotaPagata ? (
                            <div>
                              <div className="text-emerald-400 font-medium truncate">
                                Pagata ·{' '}
                                {(typeof s.importoPagato === 'number'
                                  ? s.importoPagato
                                  : associationSettings.costoTessera
                                )
                                  .toFixed(2)
                                  .replace('.', ',')}{' '}
                                €
                              </div>
                              {s.numeroRicevuta && (
                                <div className="mt-0.5 font-mono text-[11px] text-zinc-400 truncate">
                                  Ric. {s.numeroRicevuta}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-amber-400 font-medium">
                              Da incassare
                            </span>
                          )}
                        </td>
                      )}
                      <td className="py-3 pl-1.5 pr-3 align-middle text-right">
                        <div className="inline-flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => setCodeModal({ socio: s, mode: 'barcode' })}
                            className="inline-flex items-center gap-1 px-2 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <ScanBarcode className="w-3.5 h-3.5 text-amber-400" />
                            Barcode
                          </button>
                          <button
                            type="button"
                            onClick={() => setCodeModal({ socio: s, mode: 'qr' })}
                            className="inline-flex items-center gap-1 px-2 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <QrCode className="w-3.5 h-3.5 text-amber-400" />
                            <span>
                              QR<span className="hidden xl:inline"> Code</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void generaSocioPDF(s, associationSettings)}
                            className="inline-flex items-center gap-1 px-2 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <FileDown className="w-3.5 h-3.5" />
                            PDF
                          </button>
                          {isAdmin && (
                            <>
                              <button
                                type="button"
                                onClick={() => openRicevutaModal(s)}
                                className="inline-flex items-center gap-1 px-2 py-1.5 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap"
                              >
                                <Receipt className="w-3.5 h-3.5" />
                                Ricevuta
                              </button>
                              <button
                                type="button"
                                onClick={() => onEditSocio(s)}
                                className="inline-flex items-center gap-1 px-2 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap"
                              >
                                <Pencil className="w-3.5 h-3.5 text-amber-400" />
                                Modifica
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination & Server Window Footer */}
            {(totalPages > 1 || hasMoreOnServer) && (
              <div className="border-t border-[#272b36] bg-[#13161c] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-zinc-400">
                <div className="tabular-nums">
                  Mostrati{' '}
                  <span className="text-zinc-200 font-medium">
                    {pageStartIndex + 1}–{pageStartIndex + pagedSoci.length}
                  </span>{' '}
                  di{' '}
                  <span className="text-zinc-200 font-medium">
                    {filteredSoci.length}
                  </span>
                  {hasMoreOnServer ? (
                    <span> ({totalCount} totali in archivio)</span>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {hasMoreOnServer && (
                    <>
                      <button
                        type="button"
                        onClick={onLoadMore}
                        className="px-3 py-1.5 min-h-[36px] bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-[#2d3240] rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap"
                      >
                        Carica altri 50
                      </button>
                      <button
                        type="button"
                        onClick={onLoadAll}
                        className="px-3 py-1.5 min-h-[36px] bg-[#171a21] hover:bg-zinc-800 text-amber-400 border border-[#2d3240] rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap"
                      >
                        Carica tutti
                      </button>
                    </>
                  )}

                  {totalPages > 1 && (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={safePage <= 1}
                        onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                        aria-label="Pagina precedente"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 border border-[#2d3240] rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                        Prec.
                      </button>
                      <span className="px-2 tabular-nums text-zinc-300 font-medium whitespace-nowrap">
                        {safePage} / {totalPages}
                      </span>
                      <button
                        type="button"
                        disabled={safePage >= totalPages}
                        onClick={() =>
                          setCurrentPage((p) => Math.min(totalPages, p + 1))
                        }
                        aria-label="Pagina successiva"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 border border-[#2d3240] rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed"
                      >
                        Succ.
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Inline Delete Confirmation Modal */}
      {confirmDeleteOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="max-w-md w-full bg-[#171a21] border border-[#272b36] rounded-xl p-6 space-y-4">
            <h2 className="text-lg font-semibold text-zinc-100">
              Conferma eliminazione
            </h2>
            <p className="text-sm text-zinc-300 leading-relaxed">
              Vuoi eliminare definitivamente{' '}
              <strong className="text-white tabular-nums">
                {selectedIds.length}
              </strong>{' '}
              {selectedIds.length === 1 ? 'socio' : 'soci'} dall&apos;archivio?
              L&apos;operazione non può essere annullata.
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setConfirmDeleteOpen(false)}
                className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-sm font-medium rounded-lg transition-colors cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => void handleConfirmDelete()}
                className="inline-flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-500 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
              >
                {isDeleting && <Loader2 className="w-4 h-4 animate-spin" />}
                Elimina definitivamente
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Excel Import Preview Modal */}
      {importPreview && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div className="max-w-3xl w-full bg-[#171a21] border border-[#272b36] rounded-xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-6 py-4 border-b border-[#272b36] flex items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-zinc-100">
                  Anteprima Importazione Excel
                </h2>
                <p className="text-xs text-zinc-400 tabular-nums mt-0.5">
                  {validImportCount} righe valide · {invalidImportCount} righe con
                  errori (verranno ignorate)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportPreview(null)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="overflow-y-auto flex-1 divide-y divide-[#272b36]">
              {importPreview.map((row) => (
                <div
                  key={row.rowIndex}
                  className="px-6 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
                >
                  <div>
                    <div className="font-medium text-zinc-100">
                      <span className="font-mono text-xs text-zinc-500 mr-2 tabular-nums">
                        Riga {row.rowIndex}
                      </span>
                      {row.cognome || '—'} {row.nome || '—'}
                    </div>
                    <div className="text-xs text-zinc-400 font-mono tabular-nums mt-0.5">
                      CF: {row.cf || '—'} · Tel: {row.telefono || '—'}
                      {row.email ? ` · ${row.email}` : ''}
                    </div>
                  </div>
                  {row.valid ? (
                    <span className="text-xs font-medium text-emerald-400 whitespace-nowrap">
                      Valido
                    </span>
                  ) : (
                    <span className="text-xs text-red-400">
                      {row.errors.join(', ')}
                    </span>
                  )}
                </div>
              ))}
            </div>

            <div className="px-6 py-4 border-t border-[#272b36] flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={isImporting}
                onClick={() => setImportPreview(null)}
                className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-sm font-medium rounded-lg transition-colors cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="button"
                disabled={isImporting || validImportCount === 0}
                onClick={() => void handleConfirmImport()}
                className="inline-flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-700 disabled:text-zinc-400 text-zinc-950 text-sm font-semibold rounded-lg transition-colors cursor-pointer"
              >
                {isImporting && <Loader2 className="w-4 h-4 animate-spin" />}
                Importa {validImportCount}{' '}
                {validImportCount === 1 ? 'socio' : 'soci'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Member Barcode or QR Code Modal */}
      {codeModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div className="max-w-md w-full bg-[#171a21] border border-[#272b36] rounded-xl p-6 space-y-5">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-zinc-100">
                  {codeModal.mode === 'qr'
                    ? 'QR Code Socio'
                    : 'Codice a Barre Socio'}
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Scansionabile in Reception per identificazione tramite Codice Fiscale
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCodeModal(null)}
                aria-label="Chiudi finestra codice"
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex justify-center">
              <CfBarcode
                cf={codeModal.socio.cf}
                memberName={`${codeModal.socio.cognome} ${codeModal.socio.nome}`}
                mode={codeModal.mode}
              />
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setCodeModal(null)}
                className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-sm font-medium rounded-lg transition-colors cursor-pointer"
              >
                Chiudi
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Admin Receipt (Ricevuta) Modal */}
      {isAdmin && ricevutaSocio && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div className="max-w-lg w-full bg-[#171a21] border border-[#272b36] rounded-xl p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-zinc-100">
                  Ricevuta Quota Associativa
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  {ricevutaSocio.cognome} {ricevutaSocio.nome} ·{' '}
                  <span className="font-mono">{ricevutaSocio.cf}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRicevutaSocio(null)}
                aria-label="Chiudi ricevuta"
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-[#0e1015] border border-[#272b36] rounded-lg p-4 space-y-2 text-xs text-zinc-300">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">Stato attuale</span>
                {ricevutaSocio.quotaPagata ? (
                  <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Quota incassata
                  </span>
                ) : (
                  <span className="text-amber-400 font-medium">Da incassare</span>
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">Causale</span>
                <span className="text-right text-zinc-200">
                  Tessera ACSI {associationSettings.annoTesseramento} (365 giorni)
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label
                  htmlFor="ricevutaNumero"
                  className="block text-xs font-medium text-zinc-300 mb-1"
                >
                  N. Ricevuta
                </label>
                <input
                  id="ricevutaNumero"
                  type="text"
                  maxLength={40}
                  value={ricevutaNumero}
                  onChange={(e) => setRicevutaNumero(e.target.value)}
                  className="w-full px-3 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm font-mono text-zinc-100 focus:outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label
                  htmlFor="ricevutaData"
                  className="block text-xs font-medium text-zinc-300 mb-1"
                >
                  Data pagamento
                </label>
                <input
                  id="ricevutaData"
                  type="text"
                  maxLength={20}
                  value={ricevutaData}
                  onChange={(e) => setRicevutaData(e.target.value)}
                  placeholder="30/11/2026"
                  className="w-full px-3 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label
                  htmlFor="ricevutaImporto"
                  className="block text-xs font-medium text-zinc-300 mb-1"
                >
                  Importo (€)
                </label>
                <input
                  id="ricevutaImporto"
                  type="text"
                  inputMode="decimal"
                  value={ricevutaImporto}
                  onChange={(e) => setRicevutaImporto(e.target.value)}
                  className="w-full px-3 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>

            {ricevutaError && (
              <p className="text-xs text-red-400">{ricevutaError}</p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#272b36]">
              <div>
                {ricevutaSocio.quotaPagata && (
                  <button
                    type="button"
                    disabled={savingRicevuta}
                    onClick={() => void handleCancelPagamento()}
                    className="px-3 py-2 text-xs font-medium text-red-300 hover:text-red-200 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 rounded-lg transition-colors cursor-pointer"
                  >
                    Annulla incasso
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={savingRicevuta}
                  onClick={() => setRicevutaSocio(null)}
                  className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-sm font-medium rounded-lg transition-colors cursor-pointer"
                >
                  Chiudi
                </button>
                <button
                  type="button"
                  disabled={savingRicevuta}
                  onClick={() => void handleSaveAndDownloadRicevuta()}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-sm font-semibold rounded-lg transition-colors cursor-pointer"
                >
                  {savingRicevuta ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <FileDown className="w-4 h-4" />
                  )}
                  {ricevutaSocio.quotaPagata
                    ? 'Aggiorna e Scarica PDF'
                    : 'Registra pagamento e Scarica PDF'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
