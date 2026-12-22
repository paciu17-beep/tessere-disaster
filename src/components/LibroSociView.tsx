import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  FileDown,
  Loader2,
  Pencil,
  Search,
  ShieldCheck,
  UserMinus,
  Users,
  X,
} from 'lucide-react';
import type { AssociationSettings, CategoriaSocio, Socio } from '../types';
import { getSocioBirthInfo } from '../utils/codiceFiscaleCodec';
import { esportaSociExcel } from '../utils/excelExport';
import { getMembershipExpiryInfo } from '../utils/membershipExpiry';
import { generaLibroSociPDF } from '../utils/pdfGenerator';
import {
  LIBRO_SORT_OPTIONS,
  sortSociList,
  type SocioSortMode,
} from '../utils/socioSorting';
import {
  buildProgressiviOrderPlan,
  isEligibleForLibroSoci,
  isInLibroSoci,
  reorderProgressiviByImmissione,
} from '../utils/progressiviSync';
import { normalizePhoneNumber } from '../utils/validation';
import { PageJumpInput } from './PageJumpInput';

interface LibroSociViewProps {
  soci: Socio[];
  totalCount: number;
  hasMoreOnServer: boolean;
  loading: boolean;
  error: string | null;
  associationSettings: AssociationSettings;
  onEditSocio: (socio: Socio) => void;
  onLoadAll: () => void;
  onExportAll: () => Promise<Socio[]>;
  onGoToLineup: () => void;
  onNotify: (message: string) => void;
}

type LibroScope = 'enrolled' | 'all' | 'active' | 'ceased';

const CATEGORIE_FILTER: Array<'all' | CategoriaSocio> = [
  'all',
  'Ordinario',
  'Fondatore',
  'Sostenitore',
  'Volontario',
];

const ROWS_PER_PAGE = 50;

function isSocioCessato(s: Socio): boolean {
  return Boolean(s.dataCessazione?.trim() || s.causaCessazione?.trim());
}

function sortChronoProgressivo(list: Socio[]): Socio[] {
  return [...list].sort((a, b) => {
    const pa = isInLibroSoci(a)
      ? (a.numeroProgressivo as number)
      : Number.MAX_SAFE_INTEGER;
    const pb = isInLibroSoci(b)
      ? (b.numeroProgressivo as number)
      : Number.MAX_SAFE_INTEGER;
    if (pa !== pb) return pa - pb;
    const ta = a.createdAt?.toMillis?.() ?? 0;
    const tb = b.createdAt?.toMillis?.() ?? 0;
    if (ta !== tb) return ta - tb;
    return a.cognome.localeCompare(b.cognome, 'it');
  });
}

export function LibroSociView({
  soci,
  totalCount,
  hasMoreOnServer,
  loading,
  error,
  associationSettings,
  onEditSocio,
  onLoadAll,
  onExportAll,
  onGoToLineup,
  onNotify,
}: LibroSociViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [scope, setScope] = useState<LibroScope>('enrolled');
  const [categoryFilter, setCategoryFilter] = useState<'all' | CategoriaSocio>(
    'all'
  );
  const [sortMode, setSortMode] = useState<SocioSortMode>('default');
  const [showRules, setShowRules] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const [reorderModalOpen, setReorderModalOpen] = useState(false);
  const [reorderDataset, setReorderDataset] = useState<Socio[] | null>(null);
  const [loadingReorderDataset, setLoadingReorderDataset] = useState(false);
  const [includeUnnumberedOnReorder, setIncludeUnnumberedOnReorder] = useState(false);
  const [isReorderingProgressivi, setIsReorderingProgressivi] = useState(false);

  const eligibleSoci = useMemo(
    () => soci.filter(isEligibleForLibroSoci),
    [soci]
  );

  const filterList = (source: Socio[]): Socio[] => {
    const q = searchQuery.trim().toLowerCase();
    const scoped = source.filter((s) => {
      if (!isEligibleForLibroSoci(s)) return false;
      if (scope === 'enrolled' && !isInLibroSoci(s)) return false;
      if (scope === 'active' && isSocioCessato(s)) return false;
      if (scope === 'ceased' && !isSocioCessato(s)) return false;
      if (
        categoryFilter !== 'all' &&
        (s.categoriaSocio || 'Ordinario') !== categoryFilter
      ) {
        return false;
      }
      if (!q) return true;
      const birth = getSocioBirthInfo(s);
      return (
        s.cognome.toLowerCase().includes(q) ||
        s.nome.toLowerCase().includes(q) ||
        s.cf.toLowerCase().includes(q) ||
        (s.email || '').toLowerCase().includes(q) ||
        (s.numeroTessera || '').toLowerCase().includes(q) ||
        (s.estremiDelibera || '').toLowerCase().includes(q) ||
        birth.luogoNascita.toLowerCase().includes(q) ||
        birth.dataNascita.toLowerCase().includes(q) ||
        (isInLibroSoci(s) && String(s.numeroProgressivo).includes(q))
      );
    });
    const baseSorted = sortChronoProgressivo(scoped);
    return sortMode === 'default'
      ? baseSorted
      : sortSociList(baseSorted, sortMode);
  };

  const enrolledCount = useMemo(
    () => eligibleSoci.filter((s) => isInLibroSoci(s)).length,
    [eligibleSoci]
  );

  const activeEnrolledCount = useMemo(
    () =>
      eligibleSoci.filter((s) => isInLibroSoci(s) && !isSocioCessato(s)).length,
    [eligibleSoci]
  );

  const regularQuotaCount = useMemo(
    () =>
      eligibleSoci.filter(
        (s) => !isSocioCessato(s) && Boolean(s.quotaPagata)
      ).length,
    [eligibleSoci]
  );

  const ceasedCount = useMemo(
    () => eligibleSoci.filter((s) => isSocioCessato(s)).length,
    [eligibleSoci]
  );

  const filteredSoci = useMemo(
    () => filterList(eligibleSoci),
    [eligibleSoci, scope, categoryFilter, searchQuery, sortMode]
  );

  const totalPages = Math.max(1, Math.ceil(filteredSoci.length / ROWS_PER_PAGE));
  const safePage = Math.min(currentPage, totalPages);
  const pageStart = (safePage - 1) * ROWS_PER_PAGE;
  const pagedSoci = useMemo(
    () => filteredSoci.slice(pageStart, pageStart + ROWS_PER_PAGE),
    [filteredSoci, pageStart]
  );

  const getFilterLabel = (): string => {
    const scopeNames: Record<LibroScope, string> = {
      enrolled: 'Iscritti Libro Soci (numerati)',
      all: 'Tutti con tessera ACSI emessa',
      active: 'Solo soci attivi',
      ceased: 'Solo cessati (storico)',
    };
    const parts = [scopeNames[scope]];
    if (categoryFilter !== 'all') {
      parts.push(`Categoria ${categoryFilter}`);
    }
    if (searchQuery.trim()) {
      parts.push(`Ricerca "${searchQuery.trim()}"`);
    }
    return parts.join(' · ');
  };

  const handleDownloadPdf = async () => {
    if (isGeneratingPdf || eligibleSoci.length === 0) return;
    setIsGeneratingPdf(true);
    try {
      const fullDataset = await onExportAll();
      const rowsForPdf = filterList(fullDataset);
      await generaLibroSociPDF(rowsForPdf, associationSettings, {
        filterLabel: getFilterLabel(),
        anno: associationSettings.annoTesseramento,
      });
      onNotify(
        `Libro Soci salvato in PDF (${rowsForPdf.length} ${
          rowsForPdf.length === 1 ? 'voce' : 'voci'
        }).`
      );
    } catch {
      onNotify('Impossibile generare il PDF del Libro Soci.');
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  const handleExportExcel = async () => {
    if (isExportingExcel || eligibleSoci.length === 0) return;
    setIsExportingExcel(true);
    try {
      const fullDataset = await onExportAll();
      const rowsForExcel = filterList(fullDataset);
      esportaSociExcel(rowsForExcel);
      onNotify(
        `Libro Soci esportato in Excel (${rowsForExcel.length} ${
          rowsForExcel.length === 1 ? 'voce' : 'voci'
        }).`
      );
    } finally {
      setIsExportingExcel(false);
    }
  };

  const openReorderProgressiviModal = async () => {
    if (isReorderingProgressivi) return;
    setIncludeUnnumberedOnReorder(enrolledCount === 0);
    setReorderDataset(soci);
    setReorderModalOpen(true);
    if (hasMoreOnServer) {
      setLoadingReorderDataset(true);
      try {
        const fullDataset = await onExportAll();
        setReorderDataset(fullDataset);
      } finally {
        setLoadingReorderDataset(false);
      }
    }
  };

  const reorderPlanPreview = useMemo(() => {
    const source = reorderDataset ?? soci;
    return buildProgressiviOrderPlan(source, includeUnnumberedOnReorder);
  }, [reorderDataset, soci, includeUnnumberedOnReorder]);

  const handleConfirmReorderProgressivi = async () => {
    if (isReorderingProgressivi) return;
    setIsReorderingProgressivi(true);
    try {
      const fullDataset = reorderDataset ?? (await onExportAll());
      const { total, updated, cleared } = await reorderProgressiviByImmissione(
        fullDataset,
        includeUnnumberedOnReorder
      );
      setReorderModalOpen(false);
      const clearedNote =
        cleared > 0
          ? ` Rimossi ${cleared} nominativi senza tessera ACSI emessa (lettera + numero).`
          : '';
      if (updated === 0) {
        onNotify(
          `I ${total} numeri progressivi risultano già ordinati per data di immissione.${clearedNote}`
        );
      } else {
        onNotify(
          `Riordinati ${updated} numeri progressivi su ${total} in base alla data di immissione.${clearedNote}`
        );
      }
    } catch (err) {
      onNotify(
        err instanceof Error
          ? err.message
          : 'Errore durante il riordino dei numeri progressivi.'
      );
    } finally {
      setIsReorderingProgressivi(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & PDF/Excel Export Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-zinc-100">
            Libro Soci Ufficiale APS
          </h1>
          <p className="text-sm text-zinc-400 mt-0.5">
            Registro cronologico degli associati con tessera ACSI emessa (formato lettera + numero, es. C3048449 o V12592938 · art. 15 D.Lgs. 117/2017)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
          <button
            type="button"
            onClick={() => setShowRules((v) => !v)}
            aria-expanded={showRules}
            className={`inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 border text-xs sm:text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              showRules
                ? 'bg-amber-500/15 border-amber-400/70 text-amber-300 font-semibold ring-1 ring-amber-400/30'
                : 'bg-[#171a21] hover:bg-zinc-800 border-[#272b36] text-zinc-100'
            }`}
          >
            <BookOpen className="w-4 h-4 text-amber-400" />
            Regole &amp; GDPR
            {showRules ? (
              <ChevronUp className="w-3.5 h-3.5 text-amber-300" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
            )}
          </button>

          {eligibleSoci.length > 0 && (
            <button
              type="button"
              disabled={isReorderingProgressivi}
              onClick={() => void openReorderProgressiviModal()}
              title="Ordina e ricalcola i numeri progressivi (#1, #2, ...) in base alla data di immissione"
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 bg-[#171a21] hover:bg-zinc-800 disabled:opacity-50 border border-[#272b36] text-zinc-100 text-xs sm:text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              {isReorderingProgressivi ? (
                <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
              ) : (
                <ArrowUpDown className="w-4 h-4 text-amber-400" />
              )}
              Ordina progressivi
            </button>
          )}

          <button
            type="button"
            disabled={eligibleSoci.length === 0 || isExportingExcel}
            onClick={() => void handleExportExcel()}
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 bg-[#171a21] hover:bg-zinc-800 disabled:opacity-50 border border-[#272b36] text-zinc-100 text-xs sm:text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            {isExportingExcel ? (
              <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
            ) : (
              <Download className="w-4 h-4 text-amber-400" />
            )}
            Esporta Excel
          </button>

          <button
            type="button"
            disabled={eligibleSoci.length === 0 || isGeneratingPdf}
            onClick={() => void handleDownloadPdf()}
            className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-700 disabled:text-zinc-400 text-zinc-950 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            {isGeneratingPdf ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <FileDown className="w-4 h-4" />
            )}
            Salva Libro Soci PDF
          </button>
        </div>
      </div>

      {/* Collapsible RUNTS & GDPR Notes */}
      {showRules && (
        <section
          aria-labelledby="registro-rules-title"
          className="bg-[#171a21] border border-amber-500/50 ring-1 ring-amber-500/20 rounded-xl p-5 space-y-3"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="registro-rules-title"
                    className="text-sm sm:text-base font-semibold text-zinc-100"
                  >
                    Tenuta del Libro Soci APS (RUNTS) &amp; Privacy GDPR
                  </h2>
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/40 text-amber-300">
                    Sezione aperta
                  </span>
                </div>
                <p className="text-xs text-zinc-400 mt-0.5">
                  I numeri progressivi restano permanenti in ordine cronologico. I soci cessati restano conservati nello storico senza cancellazioni né rinumerazioni. L&apos;accesso completo è riservato agli amministratori autorizzati (Reg. UE 2016/679).
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowRules(false)}
              aria-label="Chiudi note"
              className="text-zinc-400 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </section>
      )}

      {error && (
        <div
          role="alert"
          className="bg-red-500/10 border border-red-500/30 text-red-300 text-sm rounded-lg px-4 py-3"
        >
          {error}
        </div>
      )}

      {/* Summary KPI Bar */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-[#171a21] border border-[#272b36] rounded-xl px-4 py-3.5">
          <div className="text-xs text-zinc-400">Iscritti Libro Soci (#)</div>
          <div className="text-xl font-semibold text-amber-400 font-mono tabular-nums mt-1">
            {enrolledCount}
          </div>
        </div>
        <div className="bg-[#171a21] border border-[#272b36] rounded-xl px-4 py-3.5">
          <div className="text-xs text-zinc-400">Iscritti Attivi</div>
          <div className="text-xl font-semibold text-zinc-100 font-mono tabular-nums mt-1">
            {activeEnrolledCount}
          </div>
        </div>
        <div className="bg-[#171a21] border border-[#272b36] rounded-xl px-4 py-3.5">
          <div className="text-xs text-zinc-400">Quote Regolari</div>
          <div className="text-xl font-semibold text-emerald-400 font-mono tabular-nums mt-1">
            {regularQuotaCount}
          </div>
        </div>
        <div className="bg-[#171a21] border border-[#272b36] rounded-xl px-4 py-3.5">
          <div className="text-xs text-zinc-400">Cessati (Storico)</div>
          <div className="text-xl font-semibold text-rose-400 font-mono tabular-nums mt-1">
            {ceasedCount}
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-[#171a21] border border-[#272b36] rounded-xl p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="Cerca per progressivo, cognome, nome, CF, delibera o n. tessera..."
              className="w-full pl-10 pr-4 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <div
              role="tablist"
              aria-label="Filtra elenco Libro Soci"
              className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#0e1015] border border-[#2d3240] rounded-lg"
            >
              {(
                [
                  { id: 'enrolled', label: `Libro Soci (${enrolledCount})` },
                  { id: 'all', label: `Tutti (${eligibleSoci.length})` },
                  { id: 'active', label: 'Attivi' },
                  { id: 'ceased', label: `Cessati (${ceasedCount})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={scope === tab.id}
                  onClick={() => {
                    setScope(tab.id);
                    setCurrentPage(1);
                  }}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                    scope === tab.id
                      ? 'bg-amber-500 text-zinc-950 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <select
              aria-label="Filtra per categoria socio"
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value as 'all' | CategoriaSocio);
                setCurrentPage(1);
              }}
              className="px-3 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
            >
              {CATEGORIE_FILTER.map((cat) => (
                <option key={cat} value={cat}>
                  {cat === 'all' ? 'Tutte le categorie' : cat}
                </option>
              ))}
            </select>

            <div className="inline-flex items-center gap-1.5">
              <label
                htmlFor="libro-sort-select"
                className="text-xs text-zinc-400 whitespace-nowrap"
              >
                Ordina:
              </label>
              <select
                id="libro-sort-select"
                aria-label="Ordina Libro Soci"
                value={sortMode}
                onChange={(e) => {
                  setSortMode(e.target.value as SocioSortMode);
                  setCurrentPage(1);
                }}
                className={`px-2.5 py-2 bg-[#0e1015] border rounded-lg text-xs focus:outline-none focus:border-amber-500 cursor-pointer ${
                  sortMode !== 'default'
                    ? 'border-amber-500/70 text-amber-200 font-medium'
                    : 'border-[#2d3240] text-zinc-200'
                }`}
              >
                {LIBRO_SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {hasMoreOnServer && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400 pt-1 border-t border-[#272b36]">
            <span className="tabular-nums">
              Visualizzati i {soci.length} soci più recenti su {totalCount} totali. L&apos;esportazione PDF include comunque automaticamente tutti i {totalCount} soci.
            </span>
            <button
              type="button"
              onClick={onLoadAll}
              className="text-amber-400 hover:text-amber-300 font-medium underline underline-offset-4 cursor-pointer whitespace-nowrap"
            >
              Carica tutti i {totalCount} soci a schermo
            </button>
          </div>
        )}
      </div>

      {/* Register Table */}
      <div className="bg-[#171a21] border border-[#272b36] rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 flex items-center justify-center gap-2 text-sm text-zinc-400">
            <Loader2 className="w-5 h-5 animate-spin text-amber-400" />
            <span>Caricamento Libro Soci...</span>
          </div>
        ) : filteredSoci.length === 0 ? (
          <div className="px-6 py-14 text-center space-y-3">
            <Users className="w-8 h-8 text-zinc-500 mx-auto" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-zinc-200">
                {scope === 'enrolled' && eligibleSoci.length > 0 && !searchQuery.trim()
                  ? 'Nessun socio ancora numerato nel Libro Soci.'
                  : eligibleSoci.length === 0 && !searchQuery.trim()
                  ? 'Nessun nominativo con tessera ACSI emessa (es. C3048449 o V12592938).'
                  : 'Nessun nominativo corrisponde ai filtri selezionati.'}
              </p>
              <p className="text-xs text-zinc-400">
                {scope === 'enrolled' && eligibleSoci.length > 0 && !searchQuery.trim()
                  ? 'Usa "Ordina progressivi" oppure seleziona "Tutti" per visualizzare i soci con tessera ACSI emessa.'
                  : eligibleSoci.length === 0 && !searchQuery.trim()
                  ? 'Nel Libro Soci vengono inseriti esclusivamente i nominativi con tessera ACSI nel formato lettera + numero (es. C3048449 o V12592938). Le bozze e le richieste senza tessera restano nel Lineup.'
                  : 'Prova a modificare la ricerca o il filtro attivo.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {scope === 'enrolled' && eligibleSoci.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setScope('all')}
                    className="px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-xs font-medium rounded-lg cursor-pointer"
                  >
                    Mostra tutti ({eligibleSoci.length})
                  </button>
                  <button
                    type="button"
                    onClick={onGoToLineup}
                    className="px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-lg cursor-pointer"
                  >
                    Vai al Lineup
                  </button>
                </>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Mobile & Tablet cards */}
            <div className="lg:hidden divide-y divide-[#272b36]">
              {pagedSoci.map((s) => {
                const cessato = isSocioCessato(s);
                const birth = getSocioBirthInfo(s);
                const expiry = getMembershipExpiryInfo(s);
                return (
                  <div
                    key={s.id}
                    className={`p-4 space-y-2.5 ${
                      cessato ? 'bg-zinc-900/45' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-zinc-100">
                          <span className="font-mono text-xs text-amber-400 tabular-nums">
                            {isInLibroSoci(s) ? `#${s.numeroProgressivo}` : 'N/D'}
                          </span>
                          <span>
                            {s.cognome} {s.nome}
                          </span>
                          <span className="text-[11px] font-medium px-1.5 py-0.5 bg-[#0e1015] border border-[#2d3240] text-zinc-300 rounded">
                            {s.categoriaSocio || 'Ordinario'}
                          </span>
                        </div>
                        <div className="text-xs font-mono text-zinc-300 mt-0.5">
                          {s.cf}
                          {s.numeroTessera ? ` · Tessera ${s.numeroTessera}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onEditSocio(s)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium rounded-md cursor-pointer shrink-0"
                      >
                        <Pencil className="w-3 h-3 text-amber-400" />
                        Modifica
                      </button>
                    </div>

                    {(birth.luogoNascita || birth.dataNascita) && (
                      <div className="text-xs text-zinc-400">
                        Nascita:{' '}
                        <span className="text-zinc-300">
                          {[birth.luogoNascita, birth.dataNascita]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </div>
                    )}

                    <div className="text-xs text-zinc-400 flex flex-wrap gap-x-2 gap-y-1">
                      <span className="font-mono text-zinc-300">{normalizePhoneNumber(s.telefono) || '—'}</span>
                      {s.email && (
                        <>
                          <span>·</span>
                          <span className="break-all">{s.email}</span>
                        </>
                      )}
                    </div>

                    <div className="text-xs text-zinc-400">
                      Ammissione:{' '}
                      <span className="text-zinc-200">
                        {s.dataAmmissione || s.data_registrazione}
                      </span>
                      {s.estremiDelibera ? ` · ${s.estremiDelibera}` : ''}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {cessato ? (
                        <span className="inline-flex items-center gap-1 text-rose-400 font-medium">
                          <UserMinus className="w-3.5 h-3.5" />
                          Cessato{s.dataCessazione ? ` ${s.dataCessazione}` : ''}
                          {s.causaCessazione ? ` · ${s.causaCessazione}` : ''}
                        </span>
                      ) : (
                        <>
                          <span
                            className={
                              s.quotaPagata
                                ? 'text-emerald-400 font-medium'
                                : 'text-amber-400 font-medium'
                            }
                          >
                            {s.quotaPagata ? 'Quota regolare' : 'Da incassare'}
                          </span>
                          <span className="text-zinc-600">·</span>
                          <span className="font-mono text-zinc-300">
                            Scad. {expiry.expiryFormatted}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop register table */}
            <div className="hidden lg:block">
              <table className="w-full table-fixed text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#272b36] text-xs font-medium text-zinc-400 bg-[#13161c]">
                    <th className="py-3 pl-4 pr-2 w-[64px]">
                      <button
                        type="button"
                        onClick={() => {
                          setSortMode((prev) =>
                            prev === 'default' || prev === 'prog_asc'
                              ? 'prog_desc'
                              : 'prog_asc'
                          );
                          setCurrentPage(1);
                        }}
                        title="Ordina per numero progressivo"
                        className={`inline-flex items-center gap-1 hover:text-zinc-100 transition-colors cursor-pointer ${
                          sortMode === 'default' ||
                          sortMode === 'prog_asc' ||
                          sortMode === 'prog_desc'
                            ? 'text-amber-300 font-semibold'
                            : ''
                        }`}
                      >
                        <span>N.</span>
                        {sortMode === 'prog_desc' ? (
                          <ArrowDown className="w-3 h-3" />
                        ) : (
                          <ArrowUp className="w-3 h-3" />
                        )}
                      </button>
                    </th>
                    <th className="py-3 px-2.5 w-[23%]">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <button
                          type="button"
                          onClick={() => {
                            setSortMode((prev) =>
                              prev === 'alpha_asc' ? 'alpha_desc' : 'alpha_asc'
                            );
                            setCurrentPage(1);
                          }}
                          title="Ordina alfabeticamente"
                          className={`inline-flex items-center gap-1 hover:text-zinc-100 transition-colors cursor-pointer ${
                            sortMode === 'alpha_asc' || sortMode === 'alpha_desc'
                              ? 'text-amber-300 font-semibold'
                              : ''
                          }`}
                        >
                          <span>Socio</span>
                          {sortMode === 'alpha_asc' ? (
                            <ArrowUp className="w-3 h-3" />
                          ) : sortMode === 'alpha_desc' ? (
                            <ArrowDown className="w-3 h-3" />
                          ) : (
                            <ArrowUpDown className="w-3 h-3 opacity-50" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSortMode((prev) =>
                              prev === 'birth_asc' ? 'birth_desc' : 'birth_asc'
                            );
                            setCurrentPage(1);
                          }}
                          title="Ordina per data di nascita"
                          className={`inline-flex items-center gap-1 hover:text-zinc-100 transition-colors cursor-pointer ${
                            sortMode === 'birth_asc' || sortMode === 'birth_desc'
                              ? 'text-amber-300 font-semibold'
                              : ''
                          }`}
                        >
                          <span>Nascita</span>
                          {sortMode === 'birth_asc' ? (
                            <ArrowUp className="w-3 h-3" />
                          ) : sortMode === 'birth_desc' ? (
                            <ArrowDown className="w-3 h-3" />
                          ) : (
                            <ArrowUpDown className="w-3 h-3 opacity-50" />
                          )}
                        </button>
                      </div>
                    </th>
                    <th className="py-3 px-2.5 w-[18%]">
                      <button
                        type="button"
                        onClick={() => {
                          setSortMode((prev) =>
                            prev === 'contacts_asc' ? 'contacts_desc' : 'contacts_asc'
                          );
                          setCurrentPage(1);
                        }}
                        title="Ordina per email / contatto"
                        className={`inline-flex items-center gap-1 hover:text-zinc-100 transition-colors cursor-pointer ${
                          sortMode === 'contacts_asc' || sortMode === 'contacts_desc'
                            ? 'text-amber-300 font-semibold'
                            : ''
                        }`}
                      >
                        <span>Contatti</span>
                        {sortMode === 'contacts_asc' ? (
                          <ArrowUp className="w-3 h-3" />
                        ) : sortMode === 'contacts_desc' ? (
                          <ArrowDown className="w-3 h-3" />
                        ) : (
                          <ArrowUpDown className="w-3 h-3 opacity-50" />
                        )}
                      </button>
                    </th>
                    <th className="py-3 px-2.5 w-[18%]">
                      <button
                        type="button"
                        onClick={() => {
                          setSortMode((prev) =>
                            prev === 'ammissione_desc'
                              ? 'ammissione_asc'
                              : 'ammissione_desc'
                          );
                          setCurrentPage(1);
                        }}
                        title="Ordina per data di ammissione"
                        className={`inline-flex items-center gap-1 hover:text-zinc-100 transition-colors cursor-pointer ${
                          sortMode === 'ammissione_desc' ||
                          sortMode === 'ammissione_asc'
                            ? 'text-amber-300 font-semibold'
                            : ''
                        }`}
                      >
                        <span>Ammissione &amp; Delibera</span>
                        {sortMode === 'ammissione_asc' ? (
                          <ArrowUp className="w-3 h-3" />
                        ) : sortMode === 'ammissione_desc' ? (
                          <ArrowDown className="w-3 h-3" />
                        ) : (
                          <ArrowUpDown className="w-3 h-3 opacity-50" />
                        )}
                      </button>
                    </th>
                    <th className="py-3 px-2.5 w-[14%]">
                      <button
                        type="button"
                        onClick={() => {
                          setSortMode((prev) =>
                            prev === 'category_asc' ? 'default' : 'category_asc'
                          );
                          setCurrentPage(1);
                        }}
                        title="Ordina per categoria e numero tessera"
                        className={`inline-flex items-center gap-1 hover:text-zinc-100 transition-colors cursor-pointer ${
                          sortMode === 'category_asc'
                            ? 'text-amber-300 font-semibold'
                            : ''
                        }`}
                      >
                        <span>Cat. / Tessera</span>
                        <ArrowUpDown className="w-3 h-3 opacity-50" />
                      </button>
                    </th>
                    <th className="py-3 px-2.5 w-[16%]">
                      <button
                        type="button"
                        onClick={() => {
                          setSortMode((prev) =>
                            prev === 'expiry_asc' ? 'status' : 'expiry_asc'
                          );
                          setCurrentPage(1);
                        }}
                        title="Ordina per scadenza tessera o stato quota"
                        className={`inline-flex items-center gap-1 hover:text-zinc-100 transition-colors cursor-pointer ${
                          sortMode === 'expiry_asc' ||
                          sortMode === 'expiry_desc' ||
                          sortMode === 'status'
                            ? 'text-amber-300 font-semibold'
                            : ''
                        }`}
                      >
                        <span>Quota &amp; Storico</span>
                        <ArrowUpDown className="w-3 h-3 opacity-50" />
                      </button>
                    </th>
                    <th className="py-3 pl-2 pr-4 w-[86px] text-right">Scheda</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#272b36] text-xs">
                  {pagedSoci.map((s) => {
                    const cessato = isSocioCessato(s);
                    const birth = getSocioBirthInfo(s);
                    const expiry = getMembershipExpiryInfo(s);
                    return (
                      <tr
                        key={s.id}
                        className={
                          cessato
                            ? 'bg-zinc-900/45 hover:bg-zinc-900/70'
                            : 'hover:bg-zinc-800/35'
                        }
                      >
                        <td className="py-3 pl-4 pr-2 align-top font-mono font-semibold tabular-nums text-amber-400">
                          {isInLibroSoci(s) ? `#${s.numeroProgressivo}` : '—'}
                        </td>
                        <td className="py-3 px-2.5 align-top min-w-0">
                          <div className="text-sm font-medium text-zinc-100 truncate">
                            {s.cognome} {s.nome}
                          </div>
                          <div className="font-mono text-zinc-300 mt-0.5 truncate">
                            {s.cf}
                          </div>
                          {(birth.luogoNascita || birth.dataNascita) && (
                            <div className="text-[11px] text-zinc-400 mt-0.5 truncate">
                              {[birth.luogoNascita, birth.dataNascita]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-2.5 align-top min-w-0">
                          <div className="font-mono text-zinc-200 tabular-nums truncate">
                            {normalizePhoneNumber(s.telefono) || '—'}
                          </div>
                          <div className="text-zinc-400 mt-0.5 truncate" title={s.email || undefined}>
                            {s.email || '—'}
                          </div>
                        </td>
                        <td className="py-3 px-2.5 align-top min-w-0">
                          <div className="font-mono text-zinc-200 tabular-nums">
                            {s.dataAmmissione || s.data_registrazione}
                          </div>
                          <div className="text-zinc-400 mt-0.5 truncate" title={s.estremiDelibera || undefined}>
                            {s.estremiDelibera || '—'}
                          </div>
                        </td>
                        <td className="py-3 px-2.5 align-top min-w-0">
                          <div className="text-zinc-200 font-medium truncate">
                            {s.categoriaSocio || 'Ordinario'}
                          </div>
                          <div className="font-mono text-zinc-400 mt-0.5 truncate">
                            {s.numeroTessera ? `Tess. ${s.numeroTessera}` : '—'}
                          </div>
                        </td>
                        <td className="py-3 px-2.5 align-top min-w-0">
                          {cessato ? (
                            <div className="text-rose-400 space-y-0.5">
                              <div className="font-medium">
                                Cessato{s.dataCessazione ? ` ${s.dataCessazione}` : ''}
                              </div>
                              {s.causaCessazione && (
                                <div className="text-[11px] truncate" title={s.causaCessazione}>
                                  {s.causaCessazione}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="space-y-0.5">
                              <div
                                className={
                                  s.quotaPagata
                                    ? 'text-emerald-400 font-medium'
                                    : 'text-amber-400 font-medium'
                                }
                              >
                                {s.quotaPagata ? 'Quota regolare' : 'Da incassare'}
                              </div>
                              <div className="font-mono text-zinc-400 tabular-nums">
                                Scad. {expiry.expiryFormatted}
                              </div>
                              {s.numeroRicevuta && (
                                <div className="font-mono text-[11px] text-zinc-500 truncate">
                                  Ric. {s.numeroRicevuta}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-3 pl-2 pr-4 align-top text-right">
                          <button
                            type="button"
                            onClick={() => onEditSocio(s)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer"
                          >
                            <Pencil className="w-3 h-3 text-amber-400" />
                            Modifica
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* Pagination */}
        {!loading && filteredSoci.length > ROWS_PER_PAGE && (
          <div className="px-4 sm:px-6 py-3.5 border-t border-[#272b36] bg-[#13161c] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-zinc-400 tabular-nums">
            <span>
              Pagina {safePage} di {totalPages} · {filteredSoci.length} nominativi
            </span>
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                aria-label="Pagina precedente"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] rounded-md bg-[#171a21] hover:bg-zinc-800 border border-[#2d3240] text-zinc-200 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
              >
                <ChevronLeft className="w-4 h-4" />
                <span className="hidden sm:inline">Prec.</span>
              </button>
              <PageJumpInput
                currentPage={safePage}
                totalPages={totalPages}
                onPageChange={setCurrentPage}
                ariaLabel="Vai alla pagina nel Libro Soci"
              />
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                aria-label="Pagina successiva"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] rounded-md bg-[#171a21] hover:bg-zinc-800 border border-[#2d3240] text-zinc-200 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
              >
                <span className="hidden sm:inline">Succ.</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {reorderModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="libro-reorder-prog-title"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div className="max-w-lg w-full bg-[#171a21] border border-[#272b36] rounded-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="libro-reorder-prog-title"
                  className="text-base sm:text-lg font-semibold text-zinc-100"
                >
                  Ordina N. Progressivo per data di immissione
                </h2>
                <p className="text-xs text-zinc-400 mt-1">
                  Ricalcola la numerazione (#1, #2, ...) dalla data di immissione/ammissione più vecchia alla più recente (a parità di data, in ordine alfabetico).
                </p>
              </div>
              <button
                type="button"
                disabled={isReorderingProgressivi}
                onClick={() => setReorderModalOpen(false)}
                aria-label="Chiudi finestra riordino"
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <label className="flex items-start gap-2.5 text-xs text-zinc-300 cursor-pointer bg-[#0e1015] border border-[#272b36] rounded-lg px-3.5 py-2.5">
              <input
                type="checkbox"
                checked={includeUnnumberedOnReorder}
                onChange={(e) => setIncludeUnnumberedOnReorder(e.target.checked)}
                className="mt-0.5 accent-amber-500 w-4 h-4 shrink-0 cursor-pointer"
              />
              <span>
                Includi anche i soci con tessera ACSI emessa (es. C3048449) non ancora numerati
              </span>
            </label>

            {loadingReorderDataset ? (
              <div className="flex items-center gap-2 text-xs text-zinc-400 py-2">
                <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
                <span>Caricamento elenco completo soci...</span>
              </div>
            ) : (
              <div className="bg-[#0e1015] border border-[#272b36] rounded-lg p-3 space-y-2">
                <div className="text-xs font-medium text-zinc-300 tabular-nums">
                  Anteprima ordine su {reorderPlanPreview.length} nominativi:
                </div>
                {reorderPlanPreview.length === 0 ? (
                  <p className="text-xs text-zinc-500">
                    Nessun socio numerato da riordinare. Spunta l&apos;opzione sopra per numerarli tutti.
                  </p>
                ) : (
                  <div className="max-h-44 overflow-y-auto divide-y divide-[#272b36] text-xs">
                    {reorderPlanPreview.slice(0, 8).map((item) => (
                      <div
                        key={item.socio.id}
                        className="py-1.5 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 truncate text-zinc-200">
                          <span className="font-mono font-semibold text-amber-400 mr-2 tabular-nums">
                            #{item.nextProg}
                          </span>
                          <span>
                            {item.socio.cognome} {item.socio.nome}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] text-zinc-400 shrink-0 tabular-nums">
                          {item.dateLabel}
                        </span>
                      </div>
                    ))}
                    {reorderPlanPreview.length > 8 && (
                      <div className="pt-1.5 text-[11px] text-zinc-500">
                        ... e altri {reorderPlanPreview.length - 8} nominativi
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#272b36]">
              <button
                type="button"
                disabled={isReorderingProgressivi}
                onClick={() => setReorderModalOpen(false)}
                className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-sm font-medium rounded-lg transition-colors cursor-pointer"
              >
                Annulla
              </button>
              <button
                type="button"
                disabled={
                  isReorderingProgressivi ||
                  loadingReorderDataset ||
                  reorderPlanPreview.length === 0
                }
                onClick={() => void handleConfirmReorderProgressivi()}
                className="inline-flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-sm font-semibold rounded-lg transition-colors cursor-pointer"
              >
                {isReorderingProgressivi ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ArrowUpDown className="w-4 h-4" />
                )}
                Applica ordine per data
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
