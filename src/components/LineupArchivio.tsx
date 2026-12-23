import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  collection,
  deleteField,
  doc,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Chrome,
  Download,
  FileDown,
  Hash,
  Loader2,
  Pencil,
  QrCode,
  Receipt,
  RefreshCw,
  ScanBarcode,
  Search,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  Upload,
  UserCheck,
  UserMinus,
  Users,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { AssociationSettings, ImportedRowPreview, Socio } from '../types';
import {
  parseAcsiJsonToRows,
  type AcsiSyncMemberData,
} from '../utils/acsiBridge';
import { getSocioBirthInfo } from '../utils/codiceFiscaleCodec';
import { esportaSociExcel } from '../utils/excelExport';
import {
  formatItalianDate,
  getMembershipExpiryInfo,
  type MembershipExpiryInfo,
} from '../utils/membershipExpiry';
import { generaRicevutaPDF, generaSocioPDF } from '../utils/pdfGenerator';
import {
  LINEUP_SORT_OPTIONS,
  sortSociList,
  type SocioSortMode,
} from '../utils/socioSorting';
import {
  assignMissingProgressiviByImmissione,
  buildProgressiviOrderPlan,
  hasValidProgressivo,
  isEligibleForLibroSoci,
  isInLibroSoci,
  needsInvalidProgressivoRemoval,
  removeInvalidProgressiviFromLibroSoci,
  reorderProgressiviByImmissione,
} from '../utils/progressiviSync';
import {
  DEFAULT_ACSI_ASSICURAZIONE,
  DEFAULT_ACSI_DISCIPLINE_ACSI,
  DEFAULT_ACSI_QUALIFICA,
  isIssuedAcsiCardNumber,
  isNumericDraftCardNumber,
  normalizePhoneNumber,
  parseExcelRows,
} from '../utils/validation';
import { AcsiToolsModal } from './AcsiToolsModal';
import { CfBarcode } from './CfBarcode';
import { PageJumpInput } from './PageJumpInput';
import { TesseraSocioCard } from './TesseraSocioCard';

const AdminQrPdfModal = lazy(() =>
  import('./AdminQrPdfModal').then((m) => ({ default: m.AdminQrPdfModal }))
);

interface LineupArchivioProps {
  viewMode?: 'all' | 'expiring';
  user: User;
  isAdmin: boolean;
  associationSettings: AssociationSettings;
  soci: Socio[];
  loadedCount?: number;
  expiringScanComplete?: boolean;
  expiringScanning?: boolean;
  totalCount: number;
  hasMoreOnServer: boolean;
  loading: boolean;
  error: string | null;
  onEditSocio: (socio: Socio) => void;
  onGoToForm: () => void;
  onBackToLineup?: () => void;
  onLoadMore: () => void;
  onLoadAll: () => void;
  onExportAll: () => Promise<Socio[]>;
  onLookupCf: (cf: string) => Promise<Socio[]>;
  onRefreshCount: () => Promise<void>;
  onRefreshExpiring?: () => void;
  onExpiringItemChanged?: (id: string, updated: Socio | null) => void;
  onNotify: (message: string) => void;
}

const FIRESTORE_BATCH_CHUNK = 400;
const ROWS_PER_PAGE = 25;
const NUMERIC_DRAFT_MIGRATION_STORAGE_KEY = 'disaster_numeric_drafts_to_bozza_v1';
const LIBRO_SOCI_ISSUED_ONLY_MIGRATION_KEY = 'disaster_libro_soci_issued_only_v1';

const STANDARD_CAUSE_CESSAZIONE = [
  'Dimissioni volontarie',
  'Mancato rinnovo quota',
  'Decadenza per morosità',
  'Esclusione deliberata da CD/Assemblea',
  'Decesso',
];

function isSocioCessato(s: Socio): boolean {
  return Boolean(s.dataCessazione?.trim() || s.causaCessazione?.trim());
}

function needsNumericDraftToBozzaMigration(s: Socio): boolean {
  return (
    isNumericDraftCardNumber(s.numeroTessera) &&
    (Boolean(s.tesseraFatta) || !s.tesseraInBozza)
  );
}

export function LineupArchivio({
  viewMode = 'all',
  user,
  isAdmin,
  associationSettings,
  soci,
  loadedCount,
  expiringScanComplete = false,
  expiringScanning = false,
  totalCount,
  hasMoreOnServer,
  loading,
  error,
  onEditSocio,
  onGoToForm,
  onBackToLineup,
  onLoadMore,
  onLoadAll,
  onExportAll,
  onLookupCf,
  onRefreshCount,
  onRefreshExpiring,
  onExpiringItemChanged,
  onNotify,
}: LineupArchivioProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'libro' | 'active' | 'todo' | 'bozza' | 'expiring' | 'ceased'
  >('all');
  const [sortMode, setSortMode] = useState<SocioSortMode>('default');
  const [expiringFilter, setExpiringFilter] = useState<
    'all' | 'expired' | 'warning_10d' | 'expiring_30d'
  >('all');
  const [expiringSearch, setExpiringSearch] = useState('');
  const [showLibroSociRules, setShowLibroSociRules] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [cfLookupResults, setCfLookupResults] = useState<Socio[]>([]);
  const [isExporting, setIsExporting] = useState(false);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const [togglingTesseraId, setTogglingTesseraId] = useState<string | null>(null);
  const [togglingInBozzaId, setTogglingInBozzaId] = useState<string | null>(null);
  const [togglingAltraAssId, setTogglingAltraAssId] = useState<string | null>(null);
  const [isMigratingNumericDrafts, setIsMigratingNumericDrafts] = useState(false);
  const numericDraftAutoRunRef = useRef(false);
  const [isCleaningInvalidLibroSoci, setIsCleaningInvalidLibroSoci] = useState(false);
  const invalidLibroAutoRunRef = useRef(false);
  const [downloadingPdfId, setDownloadingPdfId] = useState<string | null>(null);
  const [renewModalSocio, setRenewModalSocio] = useState<Socio | null>(null);
  const [isRenewing, setIsRenewing] = useState(false);
  const [renewError, setRenewError] = useState<string | null>(null);

  const [isAssigningProgressivi, setIsAssigningProgressivi] = useState(false);
  const [reorderModalOpen, setReorderModalOpen] = useState(false);
  const [reorderDataset, setReorderDataset] = useState<Socio[] | null>(null);
  const [loadingReorderDataset, setLoadingReorderDataset] = useState(false);
  const [includeUnnumberedOnReorder, setIncludeUnnumberedOnReorder] = useState(false);
  const [isReorderingProgressivi, setIsReorderingProgressivi] = useState(false);
  const [cessazioneSocio, setCessazioneSocio] = useState<Socio | null>(null);
  const [cessazioneData, setCessazioneData] = useState('');
  const [cessazioneCausa, setCessazioneCausa] = useState('');
  const [cessazioneError, setCessazioneError] = useState<string | null>(null);
  const [isSavingCessazione, setIsSavingCessazione] = useState(false);

  const [importPreview, setImportPreview] = useState<ImportedRowPreview[] | null>(
    null
  );
  const [importError, setImportError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [updateExistingOnImport, setUpdateExistingOnImport] = useState(true);
  const [acsiToolsOpen, setAcsiToolsOpen] = useState(false);
  const [acsiToolsTab, setAcsiToolsTab] = useState<'sync' | 'extractor' | 'import'>('extractor');
  const [acsiSyncMember, setAcsiSyncMember] = useState<AcsiSyncMemberData | undefined>(undefined);
  const [codeModal, setCodeModal] = useState<{
    socio: Socio;
    mode: 'barcode' | 'qr';
  } | null>(null);
  const [adminQrSocio, setAdminQrSocio] = useState<Socio | null>(null);
  const [cachedPdfFile, setCachedPdfFile] = useState<File | null>(null);

  const [ricevutaSocio, setRicevutaSocio] = useState<Socio | null>(null);
  const [ricevutaNumero, setRicevutaNumero] = useState('');
  const [ricevutaData, setRicevutaData] = useState('');
  const [ricevutaImporto, setRicevutaImporto] = useState('');
  const [ricevutaError, setRicevutaError] = useState<string | null>(null);
  const [savingRicevuta, setSavingRicevuta] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const openCessazioneModal = (s: Socio) => {
    setCessazioneSocio(s);
    setCessazioneData(s.dataCessazione || formatItalianDate(new Date()));
    setCessazioneCausa(s.causaCessazione || '');
    setCessazioneError(null);
  };

  const handleSaveCessazione = async () => {
    if (!isAdmin || !cessazioneSocio || isSavingCessazione) return;
    const dataCess = cessazioneData.trim().slice(0, 20);
    const causaCess = cessazioneCausa.trim().slice(0, 120);

    if (!dataCess) {
      setCessazioneError('Inserisci la data di cessazione.');
      return;
    }
    if (!causaCess) {
      setCessazioneError('Inserisci o seleziona la causa di cessazione.');
      return;
    }

    setCessazioneError(null);
    setIsSavingCessazione(true);
    try {
      try {
        await updateDoc(doc(db, 'soci', cessazioneSocio.id), {
          dataCessazione: dataCess,
          causaCessazione: causaCess,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.UPDATE,
          `soci/${cessazioneSocio.id}`
        );
      }

      setCfLookupResults((prev) =>
        prev.map((item) =>
          item.id === cessazioneSocio.id
            ? { ...item, dataCessazione: dataCess, causaCessazione: causaCess }
            : item
        )
      );
      onExpiringItemChanged?.(cessazioneSocio.id, {
        ...cessazioneSocio,
        dataCessazione: dataCess,
        causaCessazione: causaCess,
      });
      const fullName = `${cessazioneSocio.cognome} ${cessazioneSocio.nome}`;
      setCessazioneSocio(null);
      onNotify(
        `Cessazione registrata nello storico per ${fullName} (record conservato ai sensi RUNTS).`
      );
    } catch (err) {
      setCessazioneError(
        err instanceof Error ? err.message : 'Errore salvataggio cessazione.'
      );
    } finally {
      setIsSavingCessazione(false);
    }
  };

  const handleRiattivaSocio = async () => {
    if (!isAdmin || !cessazioneSocio || isSavingCessazione) return;
    setCessazioneError(null);
    setIsSavingCessazione(true);
    try {
      try {
        await updateDoc(doc(db, 'soci', cessazioneSocio.id), {
          dataCessazione: '',
          causaCessazione: '',
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.UPDATE,
          `soci/${cessazioneSocio.id}`
        );
      }

      setCfLookupResults((prev) =>
        prev.map((item) =>
          item.id === cessazioneSocio.id
            ? { ...item, dataCessazione: '', causaCessazione: '' }
            : item
        )
      );
      onExpiringItemChanged?.(cessazioneSocio.id, {
        ...cessazioneSocio,
        dataCessazione: '',
        causaCessazione: '',
      });
      const fullName = `${cessazioneSocio.cognome} ${cessazioneSocio.nome}`;
      setCessazioneSocio(null);
      onNotify(`Socio ${fullName} ripristinato come attivo nel Libro Soci.`);
    } catch (err) {
      setCessazioneError(
        err instanceof Error ? err.message : 'Errore durante la riattivazione.'
      );
    } finally {
      setIsSavingCessazione(false);
    }
  };

  const handleSendSocioToExtension = (s: Socio) => {
    const birth = getSocioBirthInfo(s);
    const payload: AcsiSyncMemberData = {
      cognome: (s.cognome || '').trim().toUpperCase(),
      nome: (s.nome || '').trim().toUpperCase(),
      cf: (s.cf || '').trim().toUpperCase(),
      email: (s.email || '').trim().toLowerCase(),
      telefono: normalizePhoneNumber(s.telefono),
      dataNascita: birth.dataNascita || '',
      luogoNascita: birth.luogoNascita || '',
      sesso: birth.sesso || '',
      senzaCfItaliano: Boolean(s.senzaCfItaliano),
      tipoTesseraAcsi: s.tipoTesseraAcsi || '',
      personaConDisabilita: Boolean(s.personaConDisabilita),
      dataCertificatoMedico: s.dataCertificatoMedico || '',
      qualificaAcsi: s.qualificaAcsi || DEFAULT_ACSI_QUALIFICA,
      disciplineAcsi:
        Array.isArray(s.disciplineAcsi) && s.disciplineAcsi.length > 0
          ? s.disciplineAcsi
          : [...DEFAULT_ACSI_DISCIPLINE_ACSI],
      disciplineConi: Array.isArray(s.disciplineConi) ? s.disciplineConi : [],
      assicurazioneAcsi: s.assicurazioneAcsi || DEFAULT_ACSI_ASSICURAZIONE,
      consenso24: s.consenso24 || '',
      consenso25: s.consenso25 || '',
      autorizzazioneImmagine: s.autorizzazioneImmagine || '',
    };
    window.postMessage(
      {
        source: 'DISASTER_TESSERE_APP',
        type: 'APP_TO_ACSI',
        force: true,
        data: payload,
      },
      window.location.origin
    );
    setAcsiSyncMember(payload);
    onNotify(
      `Dati di ${s.cognome} ${s.nome} inviati all’estensione Chrome (se aperta su ACSI Online).`
    );
  };

  const handleAssignProgressivi = async () => {
    if (!isAdmin || isAssigningProgressivi) return;
    setIsAssigningProgressivi(true);
    try {
      const fullList = await onExportAll();
      const { assigned, cleared, assignedMap, clearedIds } =
        await assignMissingProgressiviByImmissione(fullList);
      if (assigned === 0 && cleared === 0) {
        onNotify(
          'Tutti i soci con tessera ACSI emessa (lettera + numero) hanno già un numero progressivo.'
        );
        return;
      }

      setCfLookupResults((prev) =>
        prev.map((item) => {
          if (clearedIds.has(item.id)) {
            return { ...item, numeroProgressivo: undefined };
          }
          const prog = assignedMap.get(item.id);
          return prog ? { ...item, numeroProgressivo: prog } : item;
        })
      );
      const parts: string[] = [];
      if (assigned > 0) {
        parts.push(
          `Assegnati ${assigned} numeri progressivi in base alla data di immissione.`
        );
      }
      if (cleared > 0) {
        parts.push(
          `Rimossi ${cleared} nominativi senza tessera ACSI emessa dal Libro Soci.`
        );
      }
      onNotify(parts.join(' '));
    } finally {
      setIsAssigningProgressivi(false);
    }
  };

  const openReorderProgressiviModal = async () => {
    if (!isAdmin || isReorderingProgressivi) return;
    setIncludeUnnumberedOnReorder(libroSociCount === 0);
    setReorderDataset(soci);
    setReorderModalOpen(true);
    if (hasMoreOnServer) {
      setLoadingReorderDataset(true);
      try {
        const fullList = await onExportAll();
        setReorderDataset(fullList);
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
    if (!isAdmin || isReorderingProgressivi) return;
    setIsReorderingProgressivi(true);
    try {
      const fullList = reorderDataset ?? (await onExportAll());
      const { total, updated, cleared, assignedMap, clearedIds } =
        await reorderProgressiviByImmissione(
          fullList,
          includeUnnumberedOnReorder
        );
      setCfLookupResults((prev) =>
        prev.map((item) => {
          if (clearedIds.has(item.id)) {
            return { ...item, numeroProgressivo: undefined };
          }
          const prog = assignedMap.get(item.id);
          return prog ? { ...item, numeroProgressivo: prog } : item;
        })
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

  const openRicevutaModal = (s: Socio) => {
    const defaultNum = `${associationSettings.annoTesseramento}-${s.id
      .slice(-4)
      .toUpperCase()}`;
    const todayIt = formatItalianDate(new Date());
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

  const handleToggleTesseraFatta = async (s: Socio) => {
    if (!isAdmin || togglingTesseraId) return;
    const nextValue = !s.tesseraFatta;
    setTogglingTesseraId(s.id);
    try {
      const payload: Record<string, unknown> = {
        tesseraFatta: nextValue,
        updatedAt: serverTimestamp(),
      };
      if (nextValue) {
        payload.tesseraInBozza = false;
      }
      try {
        await updateDoc(doc(db, 'soci', s.id), payload);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `soci/${s.id}`);
      }

      setCfLookupResults((prev) =>
        prev.map((item) =>
          item.id === s.id
            ? {
                ...item,
                tesseraFatta: nextValue,
                ...(nextValue ? { tesseraInBozza: false } : {}),
              }
            : item
        )
      );
      onNotify(
        nextValue
          ? `Tessera fatta registrata per ${s.cognome} ${s.nome}.`
          : `Tessera impostata come da fare per ${s.cognome} ${s.nome}.`
      );
    } catch (err) {
      onNotify(
        err instanceof Error
          ? err.message
          : 'Errore durante aggiornamento stato tessera.'
      );
    } finally {
      setTogglingTesseraId(null);
    }
  };

  const handleToggleTesseraInBozza = async (s: Socio) => {
    if (!isAdmin || togglingInBozzaId) return;
    const nextValue = !s.tesseraInBozza;
    setTogglingInBozzaId(s.id);
    try {
      const payload: Record<string, unknown> = {
        tesseraInBozza: nextValue,
        updatedAt: serverTimestamp(),
      };
      if (nextValue) {
        payload.tesseraFatta = false;
      }
      try {
        await updateDoc(doc(db, 'soci', s.id), payload);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `soci/${s.id}`);
      }

      setCfLookupResults((prev) =>
        prev.map((item) =>
          item.id === s.id
            ? {
                ...item,
                tesseraInBozza: nextValue,
                ...(nextValue ? { tesseraFatta: false } : {}),
              }
            : item
        )
      );
      onNotify(
        nextValue
          ? `Tessera segnata In bozza per ${s.cognome} ${s.nome}.`
          : `Stato In bozza rimosso per ${s.cognome} ${s.nome}.`
      );
    } catch (err) {
      onNotify(
        err instanceof Error
          ? err.message
          : 'Errore durante aggiornamento stato In bozza.'
      );
    } finally {
      setTogglingInBozzaId(null);
    }
  };

  const runNumericDraftsToBozzaMigration = async (isAutomatic: boolean) => {
    if (!isAdmin || isMigratingNumericDrafts) return;
    setIsMigratingNumericDrafts(true);
    try {
      const allDocs = await onExportAll();
      const toFix = allDocs.filter(needsNumericDraftToBozzaMigration);
      if (toFix.length === 0) {
        try {
          window.localStorage.setItem(NUMERIC_DRAFT_MIGRATION_STORAGE_KEY, 'done');
        } catch {
          // ignore storage errors
        }
        if (!isAutomatic) {
          onNotify(
            'Tutti i nominativi con tessera numerica risultano già impostati In bozza.'
          );
        }
        return;
      }

      const updatedIds = new Set<string>();
      for (let i = 0; i < toFix.length; i += FIRESTORE_BATCH_CHUNK) {
        const chunk = toFix.slice(i, i + FIRESTORE_BATCH_CHUNK);
        const batch = writeBatch(db);
        for (const item of chunk) {
          batch.update(doc(db, 'soci', item.id), {
            tesseraFatta: false,
            tesseraInBozza: true,
            updatedAt: serverTimestamp(),
          });
          updatedIds.add(item.id);
        }
        try {
          await batch.commit();
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, 'soci');
        }
      }

      setCfLookupResults((prev) =>
        prev.map((item) =>
          updatedIds.has(item.id)
            ? { ...item, tesseraFatta: false, tesseraInBozza: true }
            : item
        )
      );
      try {
        window.localStorage.setItem(NUMERIC_DRAFT_MIGRATION_STORAGE_KEY, 'done');
      } catch {
        // ignore storage errors
      }
      onNotify(
        `Aggiornati ${toFix.length} nominativi con codice numerico: rimossa spunta Tessera fatta e impostato In bozza.`
      );
    } catch (err) {
      if (!isAutomatic) {
        onNotify(
          err instanceof Error
            ? err.message
            : 'Errore durante aggiornamento automatico dei codici numerici In bozza.'
        );
      }
    } finally {
      setIsMigratingNumericDrafts(false);
    }
  };

  useEffect(() => {
    if (!isAdmin || loading || soci.length === 0 || numericDraftAutoRunRef.current) {
      return;
    }
    let alreadyMigrated = false;
    try {
      alreadyMigrated =
        window.localStorage.getItem(NUMERIC_DRAFT_MIGRATION_STORAGE_KEY) === 'done';
    } catch {
      alreadyMigrated = false;
    }
    const hasVisiblePending = soci.some(needsNumericDraftToBozzaMigration);
    if (!alreadyMigrated || hasVisiblePending) {
      numericDraftAutoRunRef.current = true;
      void runNumericDraftsToBozzaMigration(true);
    }
  }, [isAdmin, loading, soci]); // eslint-disable-line react-hooks/exhaustive-deps

  const runRemoveInvalidProgressiviMigration = async (isAutomatic: boolean) => {
    if (!isAdmin || isCleaningInvalidLibroSoci) return;
    setIsCleaningInvalidLibroSoci(true);
    try {
      const allDocs = await onExportAll();
      const { cleared, clearedIds } = await removeInvalidProgressiviFromLibroSoci(
        allDocs
      );
      if (cleared === 0) {
        try {
          window.localStorage.setItem(LIBRO_SOCI_ISSUED_ONLY_MIGRATION_KEY, 'done');
        } catch {
          // ignore storage errors
        }
        if (!isAutomatic) {
          onNotify(
            'Il Libro Soci contiene già solo tessere ACSI nel formato lettera + numero.'
          );
        }
        return;
      }

      setCfLookupResults((prev) =>
        prev.map((item) =>
          clearedIds.has(item.id)
            ? { ...item, numeroProgressivo: undefined }
            : item
        )
      );
      try {
        window.localStorage.setItem(LIBRO_SOCI_ISSUED_ONLY_MIGRATION_KEY, 'done');
      } catch {
        // ignore storage errors
      }
      onNotify(
        `Rimossi dal Libro Soci ${cleared} nominativi senza tessera ACSI emessa (formato lettera + numero).`
      );
    } catch (err) {
      if (!isAutomatic) {
        onNotify(
          err instanceof Error
            ? err.message
            : 'Errore durante la pulizia dei nominativi non ammessi al Libro Soci.'
        );
      }
    } finally {
      setIsCleaningInvalidLibroSoci(false);
    }
  };

  useEffect(() => {
    if (!isAdmin || loading || soci.length === 0 || invalidLibroAutoRunRef.current) {
      return;
    }
    let alreadyMigrated = false;
    try {
      alreadyMigrated =
        window.localStorage.getItem(LIBRO_SOCI_ISSUED_ONLY_MIGRATION_KEY) === 'done';
    } catch {
      alreadyMigrated = false;
    }
    const hasVisibleInvalid = soci.some(needsInvalidProgressivoRemoval);
    if (!alreadyMigrated || hasVisibleInvalid) {
      invalidLibroAutoRunRef.current = true;
      void runRemoveInvalidProgressiviMigration(true);
    }
  }, [isAdmin, loading, soci]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleToggleTesseraAltraAssociazione = async (s: Socio) => {
    if (!isAdmin || togglingAltraAssId) return;
    const nextValue = !s.tesseraAltraAssociazione;
    setTogglingAltraAssId(s.id);
    try {
      try {
        await updateDoc(doc(db, 'soci', s.id), {
          tesseraAltraAssociazione: nextValue,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `soci/${s.id}`);
      }

      setCfLookupResults((prev) =>
        prev.map((item) =>
          item.id === s.id
            ? { ...item, tesseraAltraAssociazione: nextValue }
            : item
        )
      );
      onNotify(
        nextValue
          ? `Tessera altra associazione segnata per ${s.cognome} ${s.nome}.`
          : `Tessera altra associazione rimossa per ${s.cognome} ${s.nome}.`
      );
    } catch (err) {
      onNotify(
        err instanceof Error
          ? err.message
          : 'Errore durante aggiornamento stato tessera altra associazione.'
      );
    } finally {
      setTogglingAltraAssId(null);
    }
  };

  const handleDownloadSocioPdf = async (s: Socio) => {
    if (downloadingPdfId) return;
    setDownloadingPdfId(s.id);
    try {
      await generaSocioPDF(s, associationSettings);
      onNotify(`Modulo PDF scaricato per ${s.cognome} ${s.nome}.`);
    } catch {
      onNotify('Impossibile generare il modulo PDF.');
    } finally {
      setDownloadingPdfId(null);
    }
  };

  const handleRenewSocio = async (openReceiptAfter: boolean) => {
    if (!isAdmin || !renewModalSocio || isRenewing) return;
    setRenewError(null);
    setIsRenewing(true);
    const todayFormatted = formatItalianDate(new Date());

    try {
      try {
        await updateDoc(doc(db, 'soci', renewModalSocio.id), {
          data_registrazione: todayFormatted,
          quotaPagata: false,
          tesseraFatta: false,
          tesseraInBozza: false,
          dataPagamento: '',
          numeroRicevuta: '',
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.UPDATE,
          `soci/${renewModalSocio.id}`
        );
      }

      const renewedSocio: Socio = {
        ...renewModalSocio,
        data_registrazione: todayFormatted,
        quotaPagata: false,
        tesseraFatta: false,
        tesseraInBozza: false,
        dataPagamento: '',
        numeroRicevuta: '',
      };

      setCfLookupResults((prev) =>
        prev.map((item) =>
          item.id === renewModalSocio.id ? renewedSocio : item
        )
      );
      onExpiringItemChanged?.(renewModalSocio.id, renewedSocio);

      const fullName = `${renewModalSocio.cognome} ${renewModalSocio.nome}`;
      setRenewModalSocio(null);
      onNotify(
        `Tessera rinnovata per ${fullName} con decorrenza ${todayFormatted} (validità 365 giorni).`
      );

      if (openReceiptAfter) {
        openRicevutaModal(renewedSocio);
      }
    } catch (err) {
      setRenewError(
        err instanceof Error ? err.message : 'Errore durante il rinnovo.'
      );
    } finally {
      setIsRenewing(false);
    }
  };

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, statusFilter, sortMode]);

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

  const expiryById = useMemo(() => {
    const map = new Map<string, MembershipExpiryInfo>();
    const now = new Date();
    for (const s of combinedSoci) {
      map.set(s.id, getMembershipExpiryInfo(s, now));
    }
    return map;
  }, [combinedSoci]);

  const expiringSectionItems = useMemo(() => {
    return soci
      .filter((socio) => !isSocioCessato(socio))
      .map((socio) => ({
        socio,
        expiry: expiryById.get(socio.id) ?? getMembershipExpiryInfo(socio),
      }))
      .filter(
        ({ expiry }) =>
          expiry.status === 'expired' ||
          expiry.status === 'warning_10d' ||
          expiry.status === 'expiring_30d'
      )
      .sort(
        (a, b) =>
          (a.expiry.daysRemaining ?? 9999) - (b.expiry.daysRemaining ?? 9999)
      );
  }, [soci, expiryById]);

  const expiredCount = useMemo(
    () =>
      expiringSectionItems.filter(({ expiry }) => expiry.status === 'expired')
        .length,
    [expiringSectionItems]
  );

  const within10DaysCount = useMemo(
    () =>
      expiringSectionItems.filter(
        ({ expiry }) => expiry.status === 'warning_10d'
      ).length,
    [expiringSectionItems]
  );

  const within30DaysCount = useMemo(
    () =>
      expiringSectionItems.filter(
        ({ expiry }) => expiry.status === 'expiring_30d'
      ).length,
    [expiringSectionItems]
  );

  const filteredExpiringItems = useMemo(() => {
    const q = expiringSearch.trim().toLowerCase();
    return expiringSectionItems.filter(({ socio, expiry }) => {
      if (expiringFilter !== 'all' && expiry.status !== expiringFilter) {
        return false;
      }
      if (!q) return true;
      const hay = `${socio.cognome || ''} ${socio.nome || ''} ${socio.cf || ''} ${normalizePhoneNumber(socio.telefono)} ${socio.telefono || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [expiringSectionItems, expiringFilter, expiringSearch]);

  const activeCount = useMemo(
    () => soci.filter((s) => !isSocioCessato(s)).length,
    [soci]
  );

  const ceasedCount = useMemo(
    () => soci.filter((s) => isSocioCessato(s)).length,
    [soci]
  );

  const unnumberedCount = useMemo(
    () =>
      soci.filter(
        (s) => isEligibleForLibroSoci(s) && !hasValidProgressivo(s)
      ).length,
    [soci]
  );

  const libroSociCount = useMemo(
    () => soci.filter((s) => isInLibroSoci(s)).length,
    [soci]
  );

  const nextProgressivoSuggestion = useMemo(
    () =>
      soci.reduce(
        (max, s) =>
          isInLibroSoci(s) && (s.numeroProgressivo ?? 0) > max
            ? (s.numeroProgressivo as number)
            : max,
        0
      ) + 1,
    [soci]
  );

  const todoTesseraCount = useMemo(
    () => soci.filter((s) => !s.tesseraFatta && !isSocioCessato(s)).length,
    [soci]
  );

  const bozzaCount = useMemo(
    () => soci.filter((s) => Boolean(s.tesseraInBozza) && !isSocioCessato(s)).length,
    [soci]
  );

  const numericDraftPendingCount = useMemo(
    () => soci.filter(needsNumericDraftToBozzaMigration).length,
    [soci]
  );

  const invalidLibroSociPendingCount = useMemo(
    () => soci.filter(needsInvalidProgressivoRemoval).length,
    [soci]
  );

  const filteredSoci = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const baseList = q
      ? combinedSoci.filter((s) => {
          const birth = getSocioBirthInfo(s);
          return (
            s.cognome.toLowerCase().includes(q) ||
            s.nome.toLowerCase().includes(q) ||
            s.cf.toLowerCase().includes(q) ||
            (s.email || '').toLowerCase().includes(q) ||
            (s.numeroTessera || '').toLowerCase().includes(q) ||
            birth.luogoNascita.toLowerCase().includes(q) ||
            birth.dataNascita.toLowerCase().includes(q) ||
            (s.estremiDelibera || '').toLowerCase().includes(q) ||
            (isInLibroSoci(s) && String(s.numeroProgressivo).includes(q))
          );
        })
      : soci;

    let scopedList = baseList;

    if (isAdmin && statusFilter === 'libro') {
      scopedList = baseList
        .filter((s) => isInLibroSoci(s))
        .sort((a, b) => (a.numeroProgressivo ?? 0) - (b.numeroProgressivo ?? 0));
    } else if (isAdmin && statusFilter === 'active') {
      scopedList = baseList.filter((s) => !isSocioCessato(s));
    } else if (isAdmin && statusFilter === 'ceased') {
      scopedList = baseList.filter((s) => isSocioCessato(s));
    } else if (isAdmin && statusFilter === 'todo') {
      scopedList = baseList.filter((s) => !s.tesseraFatta && !isSocioCessato(s));
    } else if (isAdmin && statusFilter === 'bozza') {
      scopedList = baseList.filter((s) => Boolean(s.tesseraInBozza) && !isSocioCessato(s));
    } else if (isAdmin && statusFilter === 'expiring') {
      scopedList = baseList
        .filter((s) => {
          if (isSocioCessato(s)) return false;
          const info = expiryById.get(s.id) ?? getMembershipExpiryInfo(s);
          return (
            info.status === 'expired' ||
            info.status === 'warning_10d' ||
            info.status === 'expiring_30d'
          );
        })
        .sort((a, b) => {
          const da =
            expiryById.get(a.id)?.daysRemaining ??
            getMembershipExpiryInfo(a).daysRemaining ??
            9999;
          const dbVal =
            expiryById.get(b.id)?.daysRemaining ??
            getMembershipExpiryInfo(b).daysRemaining ??
            9999;
          return da - dbVal;
        });
    }

    return sortMode === 'default'
      ? scopedList
      : sortSociList(scopedList, sortMode, expiryById);
  }, [soci, combinedSoci, searchQuery, isAdmin, statusFilter, sortMode, expiryById]);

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
      const eligibleRows = allRows.filter(isEligibleForLibroSoci);
      if (eligibleRows.length === 0) {
        onNotify(
          'Nessun nominativo con tessera ACSI emessa (es. C3048449 o V12592938) da esportare nel Libro Soci.'
        );
        return;
      }
      esportaSociExcel(eligibleRows);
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
      for (const id of selectedIds) {
        onExpiringItemChanged?.(id, null);
      }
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
      const lowerName = file.name.toLowerCase();
      if (lowerName.endsWith('.json')) {
        const text = await file.text();
        const parsed = parseAcsiJsonToRows(text);
        if (parsed.length === 0) {
          setImportError('Il file JSON non contiene nominativi validi.');
          return;
        }
        setImportPreview(parsed);
        return;
      }

      const buffer = await file.arrayBuffer();
      const isCsv = lowerName.endsWith('.csv');
      const workbook = isCsv
        ? XLSX.read(new TextDecoder('utf-8').decode(buffer), {
            type: 'string',
            raw: true,
          })
        : XLSX.read(new Uint8Array(buffer), { type: 'array' });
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
      if (parsed.length === 0) {
        setImportError('Il foglio Excel non contiene righe compilate.');
        return;
      }
      setImportPreview(parsed);
    } catch {
      setImportError('Impossibile leggere il file Excel o JSON selezionato.');
    }
  };

  const handleConfirmImport = async () => {
    if (!isAdmin || !importPreview || isImporting) return;
    const validRows = importPreview.filter((r) => r.valid);
    if (validRows.length === 0) return;

    setIsImporting(true);
    const todayFormatted = formatItalianDate(new Date());

    try {
      const existingByCf = new Map<string, Socio>();
      if (updateExistingOnImport) {
        const allExisting = await onExportAll();
        for (const existing of allExisting) {
          const cfKey = (existing.cf || '').trim().toUpperCase();
          if (cfKey && !existingByCf.has(cfKey)) {
            existingByCf.set(cfKey, existing);
          }
        }
      }

      type ImportAction =
        | { kind: 'create'; payload: Record<string, unknown> }
        | { kind: 'update'; id: string; payload: Record<string, unknown> };

      const actions: ImportAction[] = [];

      for (const row of validRows) {
        const existing = updateExistingOnImport ? existingByCf.get(row.cf) : undefined;
        if (existing) {
          const updateFields: Record<string, unknown> = {};
          if (!existing.email && row.email) updateFields.email = row.email;
          const normalizedExistingTel = normalizePhoneNumber(existing.telefono);
          if (!existing.telefono && row.telefono) {
            updateFields.telefono = normalizePhoneNumber(row.telefono);
          } else if (
            existing.telefono &&
            normalizedExistingTel &&
            normalizedExistingTel !== existing.telefono
          ) {
            updateFields.telefono = normalizedExistingTel;
          }
          if (
            row.numeroTessera &&
            (!existing.numeroTessera ||
              (isNumericDraftCardNumber(existing.numeroTessera) &&
                !isNumericDraftCardNumber(row.numeroTessera)))
          ) {
            updateFields.numeroTessera = row.numeroTessera.slice(0, 40);
          }
          if (row.tesseraInBozza === true && (!existing.tesseraInBozza || existing.tesseraFatta)) {
            updateFields.tesseraInBozza = true;
            updateFields.tesseraFatta = false;
          } else if (!existing.tesseraFatta && row.tesseraFatta === true) {
            updateFields.tesseraFatta = true;
            if (existing.tesseraInBozza) {
              updateFields.tesseraInBozza = false;
            }
          }
          if (!existing.quotaPagata && row.quotaPagata) {
            updateFields.quotaPagata = true;
          }
          if (row.dataAmmissione) {
            if (
              !existing.dataAmmissione ||
              (row.sourceFormat === 'acsi' &&
                existing.dataAmmissione === existing.data_registrazione &&
                row.dataAmmissione !== existing.dataAmmissione)
            ) {
              updateFields.dataAmmissione = row.dataAmmissione.slice(0, 20);
            }
          }
          if (
            row.dataRegistrazione &&
            row.dataRegistrazione.length >= 8 &&
            (!existing.data_registrazione ||
              (row.sourceFormat === 'acsi' &&
                row.dataRegistrazione !== existing.data_registrazione))
          ) {
            updateFields.data_registrazione = row.dataRegistrazione;
          }
          if (Object.keys(updateFields).length > 0) {
            updateFields.updatedAt = serverTimestamp();
            actions.push({ kind: 'update', id: existing.id, payload: updateFields });
          }
          continue;
        }

        const payload: Record<string, unknown> = {
          cognome: row.cognome,
          nome: row.nome,
          cf: row.cf,
          email: row.email,
          telefono: normalizePhoneNumber(row.telefono),
          consenso24: row.consenso24,
          consenso25: row.consenso25,
          autorizzazioneImmagine: row.autorizzazioneImmagine,
          accettoStatuto: true,
          accettoPrivacy: true,
          data_registrazione:
            row.dataRegistrazione && row.dataRegistrazione.length >= 8
              ? row.dataRegistrazione
              : todayFormatted,
          submittedByUid: user.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (
          isIssuedAcsiCardNumber(row.numeroTessera) &&
          typeof row.numeroProgressivo === 'number' &&
          Number.isInteger(row.numeroProgressivo) &&
          row.numeroProgressivo >= 1 &&
          row.numeroProgressivo <= 1000000
        ) {
          payload.numeroProgressivo = row.numeroProgressivo;
        }
        if (row.dataAmmissione) payload.dataAmmissione = row.dataAmmissione.slice(0, 20);
        if (row.estremiDelibera) payload.estremiDelibera = row.estremiDelibera.slice(0, 120);
        payload.categoriaSocio = (row.categoriaSocio || 'Ordinario').slice(0, 40);
        if (row.numeroTessera) payload.numeroTessera = row.numeroTessera.slice(0, 40);
        if (typeof row.tesseraFatta === 'boolean') payload.tesseraFatta = row.tesseraFatta;
        if (typeof row.tesseraInBozza === 'boolean') payload.tesseraInBozza = row.tesseraInBozza;
        if (typeof row.quotaPagata === 'boolean') payload.quotaPagata = row.quotaPagata;
        if (row.dataCessazione) payload.dataCessazione = row.dataCessazione.slice(0, 20);
        if (row.causaCessazione) payload.causaCessazione = row.causaCessazione.slice(0, 120);

        actions.push({ kind: 'create', payload });
      }

      let createdCount = 0;
      let updatedCount = 0;

      for (let i = 0; i < actions.length; i += FIRESTORE_BATCH_CHUNK) {
        const chunk = actions.slice(i, i + FIRESTORE_BATCH_CHUNK);
        const batch = writeBatch(db);
        for (const act of chunk) {
          if (act.kind === 'create') {
            batch.set(doc(collection(db, 'soci')), act.payload);
            createdCount++;
          } else {
            batch.update(doc(db, 'soci', act.id), act.payload);
            updatedCount++;
          }
        }
        try {
          await batch.commit();
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, 'soci');
        }
      }

      setImportPreview(null);
      void onRefreshCount();
      if (createdCount === 0 && updatedCount === 0) {
        onNotify('Tutti i nominativi erano già presenti e aggiornati in archivio.');
      } else {
        onNotify(
          `Importazione completata: ${createdCount} nuovi soci, ${updatedCount} aggiornati.`
        );
      }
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

  const isExpiringPage = isAdmin && viewMode === 'expiring';

  return (
    <div className="space-y-6">
      {isExpiringPage ? (
        <div className="space-y-5">
          {/* Dedicated Expiring Cards Header */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2.5">
                <CalendarClock className="w-6 h-6 text-amber-400 shrink-0" />
                <h1 className="text-2xl font-semibold text-zinc-100">
                  Tessere in scadenza
                </h1>
              </div>
              <p className="text-sm text-zinc-400">
                Validità 365 giorni · monitoraggio entro 30 giorni e avviso ai soci 10 giorni prima
              </p>
            </div>
            {onBackToLineup && (
              <button
                type="button"
                onClick={onBackToLineup}
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 bg-[#171a21] hover:bg-zinc-800 border border-[#272b36] text-zinc-200 text-xs sm:text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap self-start sm:self-auto"
              >
                <ArrowLeft className="w-4 h-4 text-zinc-400" />
                Torna a Lineup
              </button>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="bg-red-500/10 border border-red-500/30 text-red-300 text-sm rounded-lg px-4 py-3"
            >
              {error}
            </div>
          )}

          {/* Filter & Search Bar */}
          <div className="bg-[#171a21] border border-[#272b36] rounded-xl p-4 space-y-3">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={expiringSearch}
                  onChange={(e) => setExpiringSearch(e.target.value)}
                  placeholder="Cerca tra le tessere in scadenza per nome, CF o cellulare..."
                  className="w-full pl-10 pr-4 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
                />
              </div>

              <div
                role="tablist"
                aria-label="Filtra scadenze"
                className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#0e1015] border border-[#2d3240] rounded-lg shrink-0"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={expiringFilter === 'all'}
                  onClick={() => setExpiringFilter('all')}
                  className={`px-2.5 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                    expiringFilter === 'all'
                      ? 'bg-amber-500 text-zinc-950 font-semibold shadow-sm'
                      : 'text-zinc-400 hover:text-zinc-200 font-medium'
                  }`}
                >
                  Tutte ({expiringSectionItems.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={expiringFilter === 'expired'}
                  onClick={() => setExpiringFilter('expired')}
                  className={`px-2.5 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                    expiringFilter === 'expired'
                      ? 'bg-red-500/25 text-red-200 border border-red-400/60 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-200 font-medium'
                  }`}
                >
                  Scadute ({expiredCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={expiringFilter === 'warning_10d'}
                  onClick={() => setExpiringFilter('warning_10d')}
                  className={`px-2.5 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                    expiringFilter === 'warning_10d'
                      ? 'bg-amber-500/25 text-amber-200 border border-amber-400/60 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-200 font-medium'
                  }`}
                >
                  Entro 10 gg ({within10DaysCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={expiringFilter === 'expiring_30d'}
                  onClick={() => setExpiringFilter('expiring_30d')}
                  className={`px-2.5 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                    expiringFilter === 'expiring_30d'
                      ? 'bg-zinc-700 text-zinc-100 font-semibold'
                      : 'text-zinc-400 hover:text-zinc-200 font-medium'
                  }`}
                >
                  Entro 30 gg ({within30DaysCount})
                </button>
              </div>
            </div>

            {hasMoreOnServer && (
              <div className="pt-2 border-t border-[#272b36] flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                <span className="tabular-nums inline-flex items-center gap-1.5">
                  {expiringScanning ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400 shrink-0" />
                      Controllo scadenze in corso su tutti i {totalCount} soci in archivio...
                    </>
                  ) : expiringScanComplete ? (
                    <>
                      Controllo scadenze eseguito su tutti i {totalCount} soci in archivio (nel Lineup restano caricati i {loadedCount ?? soci.length} più recenti).
                    </>
                  ) : (
                    <>
                      Controllo scadenze sui {loadedCount ?? soci.length} soci caricati (su {totalCount} in archivio).
                    </>
                  )}
                </span>
                <div className="flex flex-wrap items-center gap-3">
                  {onRefreshExpiring && (
                    <button
                      type="button"
                      disabled={expiringScanning}
                      onClick={onRefreshExpiring}
                      className="inline-flex items-center gap-1 text-zinc-300 hover:text-white font-medium underline underline-offset-4 cursor-pointer whitespace-nowrap disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${expiringScanning ? 'animate-spin' : ''}`} />
                      Aggiorna scadenze
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onLoadAll}
                    className="text-amber-400 hover:text-amber-300 font-medium underline underline-offset-4 cursor-pointer whitespace-nowrap"
                  >
                    Carica tutti nel Lineup ({totalCount})
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Dedicated List */}
          <section
            aria-label="Elenco tessere in scadenza"
            className="bg-[#171a21] border border-[#272b36] rounded-xl overflow-hidden"
          >
            {loading ? (
              <div className="px-5 py-8 text-sm text-zinc-400 text-center">
                Verifica scadenze in corso...
              </div>
            ) : filteredExpiringItems.length === 0 ? (
              <div className="px-6 py-12 text-center space-y-2.5">
                <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto" />
                <p className="text-sm font-medium text-zinc-100">
                  {expiringSectionItems.length === 0
                    ? 'Nessuna tessera scaduta o in scadenza nei prossimi 30 giorni.'
                    : 'Nessuna tessera corrisponde ai filtri selezionati.'}
                </p>
                {expiringSectionItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setExpiringFilter('all');
                      setExpiringSearch('');
                    }}
                    className="text-xs font-medium text-amber-400 hover:text-amber-300 underline underline-offset-4 cursor-pointer"
                  >
                    Mostra tutte le scadenze
                  </button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-[#272b36]">
                {filteredExpiringItems.map(({ socio, expiry }) => {
                  const isExpired = expiry.status === 'expired';
                  const isUrgent10d = expiry.status === 'warning_10d';
                  return (
                    <div
                      key={socio.id}
                      className="px-4 sm:px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                          <span className="font-semibold text-zinc-100">
                            {socio.cognome} {socio.nome}
                          </span>
                          <span className="text-zinc-600" aria-hidden="true">
                            ·
                          </span>
                          <span className="font-mono text-xs text-zinc-300 tabular-nums">
                            {socio.cf}
                          </span>
                          <span className="text-zinc-600" aria-hidden="true">
                            ·
                          </span>
                          <span className="font-mono text-xs text-zinc-300 tabular-nums">
                            {normalizePhoneNumber(socio.telefono) || '—'}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums">
                          <span
                            className={`inline-flex items-center gap-1 font-semibold ${
                              isExpired
                                ? 'text-red-400'
                                : isUrgent10d
                                ? 'text-amber-400'
                                : 'text-zinc-200'
                            }`}
                          >
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            {expiry.shortLabel}
                          </span>
                          <span className="text-zinc-600" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-zinc-300 font-mono">
                            Scade il {expiry.expiryFormatted}
                          </span>
                          <span className="text-zinc-600" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-zinc-500 font-mono">
                            Registrata {expiry.registeredFormatted}
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setRenewError(null);
                            setRenewModalSocio(socio);
                          }}
                          className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          Rinnova 365 gg
                        </button>
                        <button
                          type="button"
                          onClick={() => openRicevutaModal(socio)}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Receipt className="w-3.5 h-3.5 text-amber-400" />
                          Ricevuta
                        </button>
                        <button
                          type="button"
                          onClick={() => onEditSocio(socio)}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Pencil className="w-3.5 h-3.5 text-zinc-400" />
                          Modifica
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      ) : (
        <>
      {/* Header & Actions */}
      <div
        className={`flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
          !isAdmin && soci.length <= 1 ? 'max-w-[400px] mx-auto w-full text-center lg:text-left' : ''
        }`}
      >
        <div className={!isAdmin && soci.length <= 1 ? 'w-full' : undefined}>
          <h1 className="text-2xl font-semibold text-zinc-100">
            {isAdmin ? 'Libro Soci APS · Lineup' : 'Le Mie Tessere'}
          </h1>
          <div className="text-sm text-zinc-400 tabular-nums mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
            {isAdmin ? (
              <>
                <span>
                  {totalCount} {totalCount === 1 ? 'tesserato registrato' : 'tesserati registrati'}
                  {ceasedCount > 0 ? ` · ${ceasedCount} cessati in storico` : ''}
                  {hasMoreOnServer ? ` · ${soci.length} caricati` : ''}
                  {searchQuery.trim() ? ` · ${filteredSoci.length} risultati` : ''}
                </span>
                {hasMoreOnServer && (
                  <button
                    type="button"
                    onClick={onLoadAll}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Carica tutti ({totalCount})
                  </button>
                )}
              </>
            ) : (
              <span>
                {totalCount} {totalCount === 1 ? 'tessera registrata' : 'tessere registrate'}
                {searchQuery.trim() ? ` · ${filteredSoci.length} risultati` : ''}
              </span>
            )}
          </div>
        </div>

        {isAdmin && (
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:items-center gap-2 sm:gap-2.5">
            {numericDraftPendingCount > 0 && (
              <button
                type="button"
                disabled={isMigratingNumericDrafts}
                onClick={() => void runNumericDraftsToBozzaMigration(false)}
                title="Rimuove Tessera fatta e imposta In bozza a tutti i nominativi con numero tessera solo numerico"
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/50 text-amber-200 text-xs sm:text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                {isMigratingNumericDrafts ? (
                  <Loader2 className="w-4 h-4 animate-spin text-amber-300" />
                ) : (
                  <RefreshCw className="w-4 h-4 text-amber-400" />
                )}
                {isMigratingNumericDrafts
                  ? 'Aggiornamento bozze...'
                  : `Sposta codici numerici In bozza (${numericDraftPendingCount})`}
              </button>
            )}

            {invalidLibroSociPendingCount > 0 && (
              <button
                type="button"
                disabled={isCleaningInvalidLibroSoci}
                onClick={() => void runRemoveInvalidProgressiviMigration(false)}
                title="Rimuove dal Libro Soci i nominativi senza tessera ACSI emessa (formato lettera + numero)"
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/50 text-amber-200 text-xs sm:text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                {isCleaningInvalidLibroSoci ? (
                  <Loader2 className="w-4 h-4 animate-spin text-amber-300" />
                ) : (
                  <RefreshCw className="w-4 h-4 text-amber-400" />
                )}
                {isCleaningInvalidLibroSoci
                  ? 'Pulizia Libro Soci...'
                  : `Escludi non emesse da Libro Soci (${invalidLibroSociPendingCount})`}
              </button>
            )}

            {unnumberedCount > 0 && (
              <button
                type="button"
                disabled={isAssigningProgressivi}
                onClick={() => void handleAssignProgressivi()}
                title="Assegna in base alla data di immissione il numero progressivo ai soci che non ne hanno ancora uno"
                className={`inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 border text-xs sm:text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  isAssigningProgressivi
                    ? 'bg-amber-500/20 border-amber-400 text-amber-200 ring-1 ring-amber-400/40'
                    : 'bg-amber-500/10 hover:bg-amber-500/20 border-amber-500/45 text-amber-300'
                }`}
              >
                {isAssigningProgressivi ? (
                  <Loader2 className="w-4 h-4 animate-spin text-amber-300" />
                ) : (
                  <Hash className="w-4 h-4 text-amber-400" />
                )}
                {isAssigningProgressivi
                  ? 'Numerazione in corso...'
                  : `Numera progressivi (${unnumberedCount})`}
              </button>
            )}

            {soci.length > 0 && (
              <button
                type="button"
                disabled={isReorderingProgressivi}
                onClick={() => void openReorderProgressiviModal()}
                title="Ordina e ricalcola i numeri progressivi (#1, #2, ...) in base alla data di immissione"
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-[#171a21] hover:bg-zinc-800 border border-[#272b36] text-zinc-100 text-xs sm:text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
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
              onClick={() => setShowLibroSociRules((v) => !v)}
              aria-expanded={showLibroSociRules}
              className={`inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 border text-xs sm:text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                showLibroSociRules
                  ? 'bg-amber-500/15 border-amber-400/70 text-amber-300 font-semibold ring-1 ring-amber-400/30'
                  : 'bg-[#171a21] hover:bg-zinc-800 border-[#272b36] text-zinc-100'
              }`}
            >
              <BookOpen className="w-4 h-4 text-amber-400" />
              Regole &amp; GDPR
              {showLibroSociRules ? (
                <ChevronUp className="w-3.5 h-3.5 text-amber-300" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void handleExportClick()}
              disabled={totalCount === 0 || isExporting}
              className={`inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 sm:px-4 py-2 disabled:opacity-50 border text-xs sm:text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                isExporting
                  ? 'bg-amber-500/15 border-amber-400/70 text-amber-300'
                  : 'bg-[#171a21] hover:bg-zinc-800 border-[#272b36] text-zinc-100'
              }`}
            >
              {isExporting ? (
                <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
              ) : (
                <Download className="w-4 h-4 text-amber-400" />
              )}
              Esporta Libro Soci
            </button>

            <button
              type="button"
              onClick={() => {
                setAcsiSyncMember(undefined);
                setAcsiToolsTab('extractor');
                setAcsiToolsOpen(true);
              }}
              className={`inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 sm:px-4 py-2 border text-xs sm:text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                acsiToolsOpen
                  ? 'bg-amber-500/15 border-amber-400/70 text-amber-300 font-semibold ring-1 ring-amber-400/30'
                  : 'bg-[#171a21] hover:bg-zinc-800 border-[#272b36] text-zinc-100'
              }`}
            >
              <Terminal className="w-4 h-4 text-amber-400" />
              Strumenti ACSI
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 sm:px-4 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Upload className="w-4 h-4" />
              Importa Excel / JSON
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.csv,.json"
              onChange={handleFileChange}
              className="hidden"
            />
          </div>
        )}
      </div>

      {/* Collapsible RUNTS Libro Soci & GDPR Rules Panel */}
      {isAdmin && showLibroSociRules && (
        <section
          aria-labelledby="libro-soci-rules-title"
          className="bg-[#171a21] border border-amber-500/50 ring-1 ring-amber-500/20 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="libro-soci-rules-title"
                    className="text-base font-semibold text-zinc-100"
                  >
                    Regole di tenuta Libro Soci APS (RUNTS) &amp; Privacy GDPR
                  </h2>
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/40 text-amber-300">
                    Sezione aperta
                  </span>
                </div>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Riferimento: D.Lgs. 117/2017 (Codice del Terzo Settore, art. 15) e Regolamento UE 2016/679 (GDPR)
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowLibroSociRules(false)}
              aria-label="Chiudi note Libro Soci"
              className="text-zinc-400 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-zinc-300 leading-relaxed">
            <div className="bg-[#0e1015] border border-[#272b36] rounded-lg p-3.5 space-y-1">
              <div className="font-semibold text-zinc-100">
                1. Numerazione progressiva e continuità
              </div>
              <p className="text-zinc-400">
                I soci sono iscritti in ordine cronologico con numero progressivo univoco. I numeri già assegnati non vanno mai alterati o riutilizzati per nuovi ingressi.
              </p>
            </div>
            <div className="bg-[#0e1015] border border-[#272b36] rounded-lg p-3.5 space-y-1">
              <div className="font-semibold text-zinc-100">
                2. Conservazione dello storico (no cancellazioni)
              </div>
              <p className="text-zinc-400">
                In caso di dimissioni, morosità o esclusione, non eliminare la scheda del socio: usa &quot;Cessazione&quot; per registrare data e causa, mantenendo intatto lo storico associativo.
              </p>
            </div>
            <div className="bg-[#0e1015] border border-[#272b36] rounded-lg p-3.5 space-y-1">
              <div className="font-semibold text-zinc-100">
                3. Delibere, categorie e quote
              </div>
              <p className="text-zinc-400">
                Annota data di ammissione ed estremi della delibera del Consiglio Direttivo, la categoria statutaria (Ordinario, Fondatore, Sostenitore, Volontario), il numero tessera ACSI e la regolarità della quota con ricevuta.
              </p>
            </div>
            <div className="bg-[#0e1015] border border-[#272b36] rounded-lg p-3.5 space-y-1">
              <div className="font-semibold text-zinc-100">
                4. Privacy GDPR e diritto di accesso
              </div>
              <p className="text-zinc-400">
                L&apos;accesso completo al Libro Soci è riservato ai soli amministratori autorizzati; ciascun socio accede esclusivamente ai propri dati. I dati e le ricevute vanno conservati per almeno 10 anni ai fini legali e fiscali.
              </p>
            </div>
          </div>
        </section>
      )}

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

      {/* Expiring memberships are now shown in the dedicated Scadenze tab */}

      {/* Search & Batch Bar (shown for admins or members with multiple cards) */}
      {(isAdmin || soci.length > 1) && (
      <div className="bg-[#171a21] border border-[#272b36] rounded-xl p-4 space-y-3 min-w-0">
        {/* Row 1: Search & Sort */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 min-w-0">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                isAdmin
                  ? 'Cerca per cognome, nome, CF, email, n. tessera o progressivo...'
                  : 'Cerca tra le tue tessere per nome o Codice Fiscale...'
              }
              className="w-full min-w-0 pl-10 pr-4 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
            />
          </div>

          {isAdmin && (
            <div className="inline-flex items-center gap-1.5 shrink-0">
              <label
                htmlFor="lineup-sort-select"
                className="text-xs text-zinc-400 whitespace-nowrap"
              >
                Ordina:
              </label>
              <select
                id="lineup-sort-select"
                aria-label="Ordina nominativi nella cartella selezionata"
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SocioSortMode)}
                className={`min-w-0 max-w-full px-2.5 py-2 bg-[#0e1015] border rounded-lg text-xs focus:outline-none focus:border-amber-500 cursor-pointer ${
                  sortMode !== 'default'
                    ? 'border-amber-500/70 text-amber-200 font-medium'
                    : 'border-[#2d3240] text-zinc-200'
                }`}
              >
                {LINEUP_SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Row 2: Filter tabs (wrap cleanly inside card bounds) */}
        {isAdmin && (
          <div className="min-w-0">
            <div
              role="tablist"
              aria-label="Filtra stato Libro Soci"
              className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#0e1015] border border-[#2d3240] rounded-lg max-w-full"
            >
              <button
                type="button"
                role="tab"
                aria-selected={statusFilter === 'all'}
                onClick={() => setStatusFilter('all')}
                className={`px-2.5 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                  statusFilter === 'all'
                    ? 'bg-amber-500 text-zinc-950 font-semibold shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200 font-medium'
                }`}
              >
                Tutte ({soci.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={statusFilter === 'libro'}
                onClick={() => setStatusFilter('libro')}
                className={`px-2.5 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                  statusFilter === 'libro'
                    ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/60 font-semibold'
                    : 'text-zinc-400 hover:text-zinc-200 font-medium'
                }`}
              >
                Libro Soci ({libroSociCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={statusFilter === 'active'}
                onClick={() => setStatusFilter('active')}
                className={`px-2.5 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                  statusFilter === 'active'
                    ? 'bg-amber-500 text-zinc-950 font-semibold shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200 font-medium'
                }`}
              >
                Attivi ({activeCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={statusFilter === 'todo'}
                onClick={() => setStatusFilter('todo')}
                className={`px-2.5 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                  statusFilter === 'todo'
                    ? 'bg-amber-500 text-zinc-950 font-semibold shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200 font-medium'
                }`}
              >
                Da fare ({todoTesseraCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={statusFilter === 'bozza'}
                onClick={() => setStatusFilter('bozza')}
                className={`px-2.5 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                  statusFilter === 'bozza'
                    ? 'bg-amber-500/25 text-amber-200 border border-amber-400/60 font-semibold'
                    : 'text-zinc-400 hover:text-zinc-200 font-medium'
                }`}
              >
                In bozza ({bozzaCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={statusFilter === 'expiring'}
                onClick={() => setStatusFilter('expiring')}
                className={`px-2.5 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                  statusFilter === 'expiring'
                    ? 'bg-amber-500 text-zinc-950 font-semibold shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200 font-medium'
                }`}
              >
                In scadenza ({expiringSectionItems.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={statusFilter === 'ceased'}
                onClick={() => setStatusFilter('ceased')}
                className={`px-2.5 py-1.5 text-xs rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                  statusFilter === 'ceased'
                    ? 'bg-rose-500/25 text-rose-200 border border-rose-400/60 font-semibold'
                    : 'text-zinc-400 hover:text-zinc-200 font-medium'
                }`}
              >
                Cessati ({ceasedCount})
              </button>
            </div>
          </div>
        )}

        {/* Row 3: Selection actions bar (always contained within card width) */}
        {isAdmin && selectedIds.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 bg-red-500/10 border border-red-500/30 rounded-lg min-w-0">
            <span className="text-xs font-medium text-red-200 tabular-nums">
              {selectedIds.length}{' '}
              {selectedIds.length === 1 ? 'nominativo selezionato' : 'nominativi selezionati'}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="inline-flex items-center justify-center min-h-[36px] px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium rounded-lg border border-[#2d3240] transition-colors cursor-pointer whitespace-nowrap"
              >
                Annulla selezione
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteOpen(true)}
                className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3.5 py-1.5 bg-red-600 hover:bg-red-500 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                {selectedIds.length === 1 ? 'Elimina selezionato' : 'Elimina selezionati'}
              </button>
            </div>
          </div>
        )}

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
      )}

      {/* Member Card Grid (Soci only) vs Admin Data Table */}
      {!isAdmin && !loading && filteredSoci.length > 0 ? (
        <div
          className={
            filteredSoci.length === 1
              ? 'flex justify-center'
              : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 sm:gap-6 justify-items-center'
          }
        >
          {filteredSoci.map((s) => {
            const expiry = expiryById.get(s.id) ?? getMembershipExpiryInfo(s);
            return (
              <TesseraSocioCard
                key={s.id}
                socio={s}
                expiry={expiry}
                onOpenCodeModal={(socioItem, mode) =>
                  setCodeModal({ socio: socioItem, mode })
                }
                onNotify={onNotify}
              />
            );
          })}
        </div>
      ) : (
      <div
        className={`bg-[#171a21] border border-[#272b36] rounded-xl overflow-hidden ${
          !isAdmin && soci.length === 0 ? 'max-w-[400px] mx-auto w-full' : ''
        }`}
      >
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

              {pagedSoci.map((s) => {
                const cessato = isSocioCessato(s);
                const birth = getSocioBirthInfo(s);
                const expiry =
                  expiryById.get(s.id) ?? getMembershipExpiryInfo(s);
                const showWarning =
                  !cessato &&
                  (expiry.status === 'expired' ||
                    expiry.status === 'warning_10d' ||
                    (isAdmin && expiry.status === 'expiring_30d'));
                return (
                <div
                  key={s.id}
                  className={`p-4 space-y-3 ${cessato ? 'bg-zinc-900/45' : ''}`}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0 flex-wrap">
                        {isAdmin && (
                          <input
                            type="checkbox"
                            aria-label={`Seleziona ${s.cognome} ${s.nome}`}
                            checked={selectedIds.includes(s.id)}
                            onChange={() => toggleSelectOne(s.id)}
                            className="accent-amber-500 w-4 h-4 shrink-0 cursor-pointer"
                          />
                        )}
                        {isAdmin && isInLibroSoci(s) ? (
                          <span className="font-mono text-xs font-semibold text-amber-400 tabular-nums">
                            #{s.numeroProgressivo}
                          </span>
                        ) : (
                          isAdmin &&
                          !cessato &&
                          isEligibleForLibroSoci(s) && (
                            <span className="text-[11px] font-medium px-2 py-0.5 bg-zinc-800/80 border border-[#2d3240] text-zinc-300 rounded">
                              Da iscrivere
                            </span>
                          )
                        )}
                        {isAdmin && (
                          <span className="text-[11px] font-medium px-2 py-0.5 bg-[#0e1015] border border-[#2d3240] text-zinc-300 rounded">
                            {s.categoriaSocio || 'Ordinario'}
                          </span>
                        )}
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

                    <div className="min-w-0">
                      <div className="font-semibold text-base leading-snug text-zinc-100 break-words">
                        <span>{s.cognome}</span>{' '}
                        <span className="font-normal text-zinc-300">{s.nome}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs text-zinc-300 tabular-nums">
                        <span className="whitespace-nowrap">{s.cf}</span>
                        {isAdmin && s.numeroTessera && (
                          <>
                            <span className="text-zinc-600" aria-hidden="true">
                              ·
                            </span>
                            <span className="whitespace-nowrap text-zinc-300">
                              Tessera {s.numeroTessera}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    {isAdmin && (
                      <div className="flex flex-col gap-1 rounded-lg bg-[#0e1015]/80 border border-[#242834] px-3 py-2">
                        <button
                          type="button"
                          disabled={togglingTesseraId === s.id}
                          onClick={() => void handleToggleTesseraFatta(s)}
                          className={`inline-flex items-center justify-start gap-2 w-full min-h-[28px] text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 text-left ${
                            s.tesseraFatta
                              ? 'text-emerald-400 hover:text-emerald-300'
                              : 'text-zinc-300 hover:text-zinc-100'
                          }`}
                        >
                          {togglingTesseraId === s.id ? (
                            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                          ) : s.tesseraFatta ? (
                            <CheckSquare className="w-4 h-4 shrink-0" />
                          ) : (
                            <Square className="w-4 h-4 shrink-0" />
                          )}
                          <span>
                            {s.tesseraFatta ? 'Tessera fatta' : 'Tessera da fare'}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={togglingInBozzaId === s.id}
                          onClick={() => void handleToggleTesseraInBozza(s)}
                          className={`inline-flex items-center justify-start gap-2 w-full min-h-[28px] text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 text-left ${
                            s.tesseraInBozza
                              ? 'text-amber-300 hover:text-amber-200'
                              : 'text-zinc-300 hover:text-zinc-100'
                          }`}
                        >
                          {togglingInBozzaId === s.id ? (
                            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                          ) : s.tesseraInBozza ? (
                            <CheckSquare className="w-4 h-4 shrink-0" />
                          ) : (
                            <Square className="w-4 h-4 shrink-0" />
                          )}
                          <span>In bozza</span>
                        </button>
                        <button
                          type="button"
                          disabled={togglingAltraAssId === s.id}
                          onClick={() =>
                            void handleToggleTesseraAltraAssociazione(s)
                          }
                          className={`inline-flex items-center justify-start gap-2 w-full min-h-[28px] text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 text-left ${
                            s.tesseraAltraAssociazione
                              ? 'text-sky-400 hover:text-sky-300'
                              : 'text-zinc-300 hover:text-zinc-100'
                          }`}
                        >
                          {togglingAltraAssId === s.id ? (
                            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                          ) : s.tesseraAltraAssociazione ? (
                            <CheckSquare className="w-4 h-4 shrink-0" />
                          ) : (
                            <Square className="w-4 h-4 shrink-0" />
                          )}
                          <span>Tessera altra associazione</span>
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5 text-xs text-zinc-400">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-mono text-zinc-300 tabular-nums">
                        {normalizePhoneNumber(s.telefono) || '—'}
                      </span>
                      <span className="text-zinc-600" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono tabular-nums">
                        {s.data_registrazione}
                      </span>
                      {!cessato && (
                        <>
                          <span className="text-zinc-600" aria-hidden="true">
                            ·
                          </span>
                          <span className="font-mono tabular-nums text-zinc-300">
                            Scade {expiry.expiryFormatted}
                          </span>
                        </>
                      )}
                    </div>
                    {s.email && (
                      <div className="text-zinc-400 break-words">{s.email}</div>
                    )}
                    {(birth.dataNascita || birth.luogoNascita) && (
                      <div>
                        <span className="text-zinc-500">Nascita:</span>{' '}
                        <span className="text-zinc-300">
                          {[birth.luogoNascita, birth.dataNascita]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </div>
                    )}
                    {isAdmin && (s.dataAmmissione || s.estremiDelibera) && (
                      <div>
                        <span className="text-zinc-500">Ammissione:</span>{' '}
                        <span className="text-zinc-300">
                          {s.dataAmmissione || '—'}
                          {s.estremiDelibera ? ` · ${s.estremiDelibera}` : ''}
                        </span>
                      </div>
                    )}
                  </div>

                  {cessato && (
                    <div className="text-xs font-medium text-rose-400 flex items-center gap-1.5">
                      <UserMinus className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        Cessato{s.dataCessazione ? ` il ${s.dataCessazione}` : ''}
                        {s.causaCessazione ? ` · ${s.causaCessazione}` : ''}
                      </span>
                    </div>
                  )}

                  {showWarning && (
                    <div
                      className={`flex items-center gap-1.5 text-xs font-medium tabular-nums ${
                        expiry.status === 'expired'
                          ? 'text-red-400'
                          : expiry.status === 'warning_10d'
                          ? 'text-amber-400'
                          : 'text-zinc-200'
                      }`}
                    >
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {expiry.shortLabel}
                        {!isAdmin ? ' · Passa in Reception per il rinnovo' : ''}
                      </span>
                    </div>
                  )}

                  {s.tesseraQrImage && (
                    <button
                      type="button"
                      onClick={() => setCodeModal({ socio: s, mode: 'qr' })}
                      className="w-full flex items-center gap-3 bg-[#0e1015] hover:bg-[#13161c] border border-emerald-500/30 rounded-lg px-3 py-2 text-left transition-colors cursor-pointer"
                    >
                      <img
                        src={s.tesseraQrImage}
                        alt={`QR Code tessera ${s.cognome} ${s.nome}`}
                        className="w-11 h-11 rounded bg-white p-0.5 object-contain shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-emerald-300">
                          QR Code tessera assegnato
                        </div>
                        <div className="text-[11px] text-zinc-400 truncate">
                          {s.tesseraQrText || 'Tocca per ingrandire il QR Code'}
                        </div>
                      </div>
                    </button>
                  )}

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
                      onClick={() =>
                        isAdmin
                          ? setAdminQrSocio(s)
                          : setCodeModal({ socio: s, mode: 'qr' })
                      }
                      className={`inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border text-xs font-medium rounded-md transition-colors cursor-pointer ${
                        isAdmin && s.tesseraQrImage
                          ? 'border-emerald-500/50'
                          : 'border-[#2d3240]'
                      }`}
                    >
                      <QrCode
                        className={`w-3.5 h-3.5 ${
                          isAdmin && s.tesseraQrImage
                            ? 'text-emerald-400'
                            : 'text-amber-400'
                        }`}
                      />
                      <span>
                        QR Code{isAdmin && s.tesseraQrImage ? ' ✓' : ''}
                      </span>
                    </button>
                    {isAdmin && (
                      <button
                        type="button"
                        disabled={downloadingPdfId === s.id}
                        onClick={() => void handleDownloadSocioPdf(s)}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-semibold rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed"
                      >
                        {downloadingPdfId === s.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FileDown className="w-3.5 h-3.5" />
                        )}
                        PDF
                      </button>
                    )}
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
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5 text-amber-400" />
                          Modifica
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSendSocioToExtension(s)}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-zinc-800 hover:bg-zinc-700 text-amber-300 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer"
                        >
                          <Chrome className="w-3.5 h-3.5 shrink-0" />
                          <span>Invia all&apos;estensione</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openCessazioneModal(s)}
                          className={`col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 border text-xs font-medium rounded-md transition-colors cursor-pointer ${
                            cessato
                              ? 'bg-rose-500/15 hover:bg-rose-500/25 border-rose-500/40 text-rose-300'
                              : 'bg-zinc-800 hover:bg-zinc-700 border-[#2d3240] text-zinc-200'
                          }`}
                        >
                          <UserMinus className="w-3.5 h-3.5 text-rose-400" />
                          {cessato ? 'Storico cessazione' : 'Cessazione'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
                );
              })}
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
                    <th className="py-3 px-2.5">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <button
                          type="button"
                          onClick={() =>
                            setSortMode((prev) =>
                              prev === 'alpha_asc' ? 'alpha_desc' : 'alpha_asc'
                            )
                          }
                          title="Ordina alfabeticamente per Cognome e Nome"
                          className={`inline-flex items-center gap-1 hover:text-zinc-100 transition-colors cursor-pointer ${
                            sortMode === 'alpha_asc' || sortMode === 'alpha_desc'
                              ? 'text-amber-300 font-semibold'
                              : ''
                          }`}
                        >
                          <span>Socio (A-Z)</span>
                          {sortMode === 'alpha_asc' ? (
                            <ArrowUp className="w-3 h-3" />
                          ) : sortMode === 'alpha_desc' ? (
                            <ArrowDown className="w-3 h-3" />
                          ) : (
                            <ArrowUpDown className="w-3 h-3 opacity-50" />
                          )}
                        </button>

                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() =>
                              setSortMode((prev) =>
                                prev === 'prog_asc' ? 'prog_desc' : 'prog_asc'
                              )
                            }
                            title="Ordina per Numero Progressivo"
                            className={`inline-flex items-center gap-1 hover:text-zinc-100 transition-colors cursor-pointer ${
                              sortMode === 'prog_asc' || sortMode === 'prog_desc'
                                ? 'text-amber-300 font-semibold'
                                : ''
                            }`}
                          >
                            <span>N. Prog</span>
                            {sortMode === 'prog_asc' ? (
                              <ArrowUp className="w-3 h-3" />
                            ) : sortMode === 'prog_desc' ? (
                              <ArrowDown className="w-3 h-3" />
                            ) : (
                              <ArrowUpDown className="w-3 h-3 opacity-50" />
                            )}
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() =>
                            setSortMode((prev) =>
                              prev === 'date_desc' ? 'date_asc' : 'date_desc'
                            )
                          }
                          title="Ordina per Data validità / registrazione tessera"
                          className={`inline-flex items-center gap-1 hover:text-zinc-100 transition-colors cursor-pointer ${
                            sortMode === 'date_desc' || sortMode === 'date_asc'
                              ? 'text-amber-300 font-semibold'
                              : ''
                          }`}
                        >
                          <span>Data</span>
                          {sortMode === 'date_asc' ? (
                            <ArrowUp className="w-3 h-3" />
                          ) : sortMode === 'date_desc' ? (
                            <ArrowDown className="w-3 h-3" />
                          ) : (
                            <ArrowUpDown className="w-3 h-3 opacity-50" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            setSortMode((prev) =>
                              prev === 'expiry_asc' ? 'expiry_desc' : 'expiry_asc'
                            )
                          }
                          title="Ordina per data di scadenza tessera"
                          className={`inline-flex items-center gap-1 hover:text-zinc-100 transition-colors cursor-pointer ${
                            sortMode === 'expiry_asc' || sortMode === 'expiry_desc'
                              ? 'text-amber-300 font-semibold'
                              : ''
                          }`}
                        >
                          <span>Scadenza</span>
                          {sortMode === 'expiry_asc' ? (
                            <ArrowUp className="w-3 h-3" />
                          ) : sortMode === 'expiry_desc' ? (
                            <ArrowDown className="w-3 h-3" />
                          ) : (
                            <ArrowUpDown className="w-3 h-3 opacity-50" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            setSortMode((prev) =>
                              prev === 'birth_asc' ? 'birth_desc' : 'birth_asc'
                            )
                          }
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
                    <th className="py-3 px-2.5 w-[155px] xl:w-[175px]">
                      <button
                        type="button"
                        onClick={() =>
                          setSortMode((prev) =>
                            prev === 'contacts_asc' ? 'contacts_desc' : 'contacts_asc'
                          )
                        }
                        title="Ordina per Email / Contatto"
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
                    {isAdmin && (
                      <th className="py-3 px-2.5 w-[178px] xl:w-[192px]">
                        <button
                          type="button"
                          onClick={() =>
                            setSortMode((prev) =>
                              prev === 'status' ? 'default' : 'status'
                            )
                          }
                          title="Ordina per stato tessera e pagamento"
                          className={`inline-flex items-center gap-1 hover:text-zinc-100 transition-colors cursor-pointer ${
                            sortMode === 'status' ? 'text-amber-300 font-semibold' : ''
                          }`}
                        >
                          <span>Stato</span>
                          <ArrowUpDown className="w-3 h-3 opacity-70" />
                        </button>
                      </th>
                    )}
                    <th
                      className={`py-3 pl-1.5 pr-3 text-right ${
                        isAdmin ? 'w-[375px] xl:w-[410px]' : 'w-[245px]'
                      }`}
                    >
                      Azioni
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#272b36] text-sm">
                  {pagedSoci.map((s) => {
                    const cessato = isSocioCessato(s);
                    const birth = getSocioBirthInfo(s);
                    const expiry =
                      expiryById.get(s.id) ?? getMembershipExpiryInfo(s);
                    const showWarning =
                      !cessato &&
                      (expiry.status === 'expired' ||
                        expiry.status === 'warning_10d' ||
                        (isAdmin && expiry.status === 'expiring_30d'));
                    return (
                    <tr
                      key={s.id}
                      className={`transition-colors ${
                        cessato
                          ? 'bg-zinc-900/45 hover:bg-zinc-900/70'
                          : 'hover:bg-zinc-800/35'
                      }`}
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
                        <div className="flex items-start gap-2.5 min-w-0">
                          {s.tesseraQrImage && (
                            <button
                              type="button"
                              onClick={() => setCodeModal({ socio: s, mode: 'qr' })}
                              title="Ingrandisci QR Code"
                              className="shrink-0 mt-0.5 rounded bg-white p-0.5 border border-emerald-500/50 hover:border-amber-400 transition-colors cursor-pointer"
                            >
                              <img
                                src={s.tesseraQrImage}
                                alt={`QR Code ${s.cognome} ${s.nome}`}
                                className="w-9 h-9 object-contain block"
                              />
                            </button>
                          )}
                          <div className="min-w-0 flex-1">
                        <div className="font-medium text-zinc-100 truncate flex items-center gap-1.5">
                          {isAdmin && isInLibroSoci(s) ? (
                            <span className="font-mono text-xs text-amber-400 tabular-nums shrink-0">
                              #{s.numeroProgressivo}
                            </span>
                          ) : (
                            isAdmin &&
                            !cessato &&
                            isEligibleForLibroSoci(s) && (
                              <span className="text-[10px] font-medium px-1.5 py-0.5 bg-zinc-800/80 border border-[#2d3240] text-zinc-400 rounded shrink-0">
                                Da iscrivere
                              </span>
                            )
                          )}
                          <span className="truncate">
                            <span>{s.cognome}</span>{' '}
                            <span className="font-normal text-zinc-300">{s.nome}</span>
                          </span>
                          {isAdmin && (
                            <span className="text-[11px] font-medium px-1.5 py-0.5 bg-[#0e1015] border border-[#2d3240] text-zinc-300 rounded shrink-0">
                              {s.categoriaSocio || 'Ordinario'}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-zinc-400 font-mono tabular-nums">
                          <span className="text-zinc-300">{s.cf}</span>
                          {isAdmin && s.numeroTessera && (
                            <>
                              <span className="text-zinc-600" aria-hidden="true">
                                ·
                              </span>
                              <span className="text-zinc-300">
                                T.{s.numeroTessera}
                              </span>
                            </>
                          )}
                          <span className="text-zinc-600" aria-hidden="true">
                            ·
                          </span>
                          <span>{s.data_registrazione}</span>
                          {!cessato && (
                            <>
                              <span className="text-zinc-600" aria-hidden="true">
                                ·
                              </span>
                              <span className="text-zinc-300">
                                Scade {expiry.expiryFormatted}
                              </span>
                            </>
                          )}
                        </div>
                        {(birth.dataNascita ||
                          birth.luogoNascita ||
                          (isAdmin && (s.dataAmmissione || s.estremiDelibera))) && (
                          <div className="mt-0.5 text-[11px] text-zinc-400 truncate">
                            {[
                              birth.luogoNascita || birth.dataNascita
                                ? `Nato: ${[birth.luogoNascita, birth.dataNascita]
                                    .filter(Boolean)
                                    .join(' · ')}`
                                : '',
                              isAdmin && s.dataAmmissione
                                ? `Amm. ${s.dataAmmissione}`
                                : '',
                              isAdmin && s.estremiDelibera ? s.estremiDelibera : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        )}
                        {cessato && (
                          <div className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-rose-400">
                            <UserMinus className="w-3 h-3 shrink-0" />
                            <span>
                              Cessato{s.dataCessazione ? ` ${s.dataCessazione}` : ''}
                              {s.causaCessazione ? ` · ${s.causaCessazione}` : ''}
                            </span>
                          </div>
                        )}
                        {showWarning && (
                          <div
                            className={`mt-1 inline-flex items-center gap-1 text-xs font-medium tabular-nums ${
                              expiry.status === 'expired'
                                ? 'text-red-400'
                                : expiry.status === 'warning_10d'
                                ? 'text-amber-400'
                                : 'text-zinc-300'
                            }`}
                          >
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span>{expiry.shortLabel}</span>
                          </div>
                        )}
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-2.5 align-middle min-w-0">
                        <div className="font-mono text-xs text-zinc-200 tabular-nums truncate">
                          {normalizePhoneNumber(s.telefono) || '—'}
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
                          <div className="space-y-1">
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
                              <div className="text-amber-400 font-medium">
                                Da incassare
                              </div>
                            )}
                            <div>
                              <button
                                type="button"
                                disabled={togglingTesseraId === s.id}
                                onClick={() => void handleToggleTesseraFatta(s)}
                                className={`inline-flex items-center gap-1.5 font-medium transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                                  s.tesseraFatta
                                    ? 'text-emerald-400 hover:text-emerald-300'
                                    : 'text-zinc-400 hover:text-zinc-200'
                                }`}
                              >
                                {togglingTesseraId === s.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                                ) : s.tesseraFatta ? (
                                  <CheckSquare className="w-3.5 h-3.5 shrink-0" />
                                ) : (
                                  <Square className="w-3.5 h-3.5 shrink-0" />
                                )}
                                <span>
                                  {s.tesseraFatta ? 'Tessera fatta' : 'Tessera da fare'}
                                </span>
                              </button>
                            </div>
                            <div>
                              <button
                                type="button"
                                disabled={togglingInBozzaId === s.id}
                                onClick={() => void handleToggleTesseraInBozza(s)}
                                className={`inline-flex items-center gap-1.5 font-medium transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                                  s.tesseraInBozza
                                    ? 'text-amber-300 hover:text-amber-200'
                                    : 'text-zinc-400 hover:text-zinc-200'
                                }`}
                              >
                                {togglingInBozzaId === s.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                                ) : s.tesseraInBozza ? (
                                  <CheckSquare className="w-3.5 h-3.5 shrink-0" />
                                ) : (
                                  <Square className="w-3.5 h-3.5 shrink-0" />
                                )}
                                <span>In bozza</span>
                              </button>
                            </div>
                            <div>
                              <button
                                type="button"
                                disabled={togglingAltraAssId === s.id}
                                onClick={() =>
                                  void handleToggleTesseraAltraAssociazione(s)
                                }
                                className={`inline-flex items-center gap-1.5 font-medium transition-colors cursor-pointer disabled:opacity-50 text-left leading-snug ${
                                  s.tesseraAltraAssociazione
                                    ? 'text-sky-400 hover:text-sky-300'
                                    : 'text-zinc-400 hover:text-zinc-200'
                                }`}
                              >
                                {togglingAltraAssId === s.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                                ) : s.tesseraAltraAssociazione ? (
                                  <CheckSquare className="w-3.5 h-3.5 shrink-0" />
                                ) : (
                                  <Square className="w-3.5 h-3.5 shrink-0" />
                                )}
                                <span>Tessera altra associazione</span>
                              </button>
                            </div>
                            <div>
                              <button
                                type="button"
                                onClick={() => handleSendSocioToExtension(s)}
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-400 hover:text-amber-300 transition-colors cursor-pointer whitespace-nowrap"
                              >
                                <Chrome className="w-3 h-3 shrink-0" />
                                <span>Invia all&apos;estensione</span>
                              </button>
                            </div>
                            <div>
                              <button
                                type="button"
                                onClick={() => openCessazioneModal(s)}
                                className={`inline-flex items-center gap-1 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                                  cessato
                                    ? 'text-rose-400 hover:text-rose-300'
                                    : 'text-zinc-500 hover:text-rose-300'
                                }`}
                              >
                                <UserMinus className="w-3 h-3 shrink-0" />
                                <span>{cessato ? 'Gestisci cessazione' : 'Registra cessazione'}</span>
                              </button>
                            </div>
                          </div>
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
                            onClick={() =>
                              isAdmin
                                ? setAdminQrSocio(s)
                                : setCodeModal({ socio: s, mode: 'qr' })
                            }
                            title={
                              isAdmin
                                ? s.tesseraQrImage
                                  ? 'Aggiorna o gestisci QR Code da PDF'
                                  : 'Seleziona QR Code da pagina PDF'
                                : 'Visualizza QR Code'
                            }
                            className={`inline-flex items-center gap-1 px-2 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                              isAdmin && s.tesseraQrImage
                                ? 'border-emerald-500/50'
                                : 'border-[#2d3240]'
                            }`}
                          >
                            <QrCode
                              className={`w-3.5 h-3.5 ${
                                isAdmin && s.tesseraQrImage
                                  ? 'text-emerald-400'
                                  : 'text-amber-400'
                              }`}
                            />
                            <span>
                              QR<span className="hidden xl:inline"> Code</span>
                              {isAdmin && s.tesseraQrImage ? ' ✓' : ''}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={downloadingPdfId === s.id}
                            onClick={() => void handleDownloadSocioPdf(s)}
                            className="inline-flex items-center gap-1 px-2 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-semibold rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
                          >
                            {downloadingPdfId === s.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <FileDown className="w-3.5 h-3.5" />
                            )}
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
                    );
                  })}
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
                      <PageJumpInput
                        currentPage={safePage}
                        totalPages={totalPages}
                        onPageChange={setCurrentPage}
                        ariaLabel="Vai alla pagina nell'elenco tesserati"
                      />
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
      )}
        </>
      )}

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
                  {importPreview.some((r) => r.sourceFormat === 'acsi')
                    ? 'Formato ACSI rilevato · '
                    : ''}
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
                      CF: {row.cf || '—'} · Tel: {normalizePhoneNumber(row.telefono) || '—'}
                      {row.numeroTessera ? ` · Tessera: ${row.numeroTessera}` : ''}
                      {row.dataRegistrazione ? ` · Valida dal: ${row.dataRegistrazione}` : ''}
                      {row.dataAmmissione && row.dataAmmissione !== row.dataRegistrazione
                        ? ` · Inserito: ${row.dataAmmissione}`
                        : ''}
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

            <div className="px-6 py-4 border-t border-[#272b36] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={updateExistingOnImport}
                  onChange={(e) => setUpdateExistingOnImport(e.target.checked)}
                  className="w-4 h-4 accent-amber-500 rounded"
                />
                <span>
                  Aggiorna i soci già presenti con stesso CF (completa email, cellulare, tessera e date ACSI senza duplicati)
                </span>
              </label>

              <div className="flex items-center justify-end gap-3 shrink-0">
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
                  {codeModal.mode === 'qr'
                    ? 'QR Code ufficiale assegnato alla tessera dalla Reception'
                    : 'Scansionabile in Reception per identificazione tramite Codice Fiscale'}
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
                customQrDataUrl={codeModal.socio.tesseraQrImage}
                customQrText={codeModal.socio.tesseraQrText}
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

      {/* Admin PDF QR Selector Modal */}
      {isAdmin && adminQrSocio && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
              <div className="bg-[#171a21] border border-[#272b36] rounded-xl px-5 py-4 flex items-center gap-3 text-sm text-zinc-200">
                <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
                <span>Caricamento lettore PDF...</span>
              </div>
            </div>
          }
        >
          <AdminQrPdfModal
            socio={adminQrSocio}
            suggestedProgressivo={nextProgressivoSuggestion}
            cachedPdfFile={cachedPdfFile}
            onCachePdfFile={setCachedPdfFile}
            onClose={() => setAdminQrSocio(null)}
            onUpdated={(updatedFields) => {
              setCfLookupResults((prev) =>
                prev.map((item) =>
                  item.id === adminQrSocio.id
                    ? { ...item, ...updatedFields }
                    : item
                )
              );
            }}
            onNotify={onNotify}
          />
        </Suspense>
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
      {/* Admin Renewal Confirmation Modal */}
      {isAdmin && renewModalSocio && (() => {
        const currentExpiry =
          expiryById.get(renewModalSocio.id) ??
          getMembershipExpiryInfo(renewModalSocio);
        const today = new Date();
        const todayStr = formatItalianDate(today);
        const nextExpiryStr = formatItalianDate(
          new Date(today.getFullYear(), today.getMonth(), today.getDate() + 365)
        );
        return (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          >
            <div className="max-w-lg w-full bg-[#171a21] border border-[#272b36] rounded-xl p-6 space-y-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold text-zinc-100">
                    Rinnova Tessera ACSI (+365 giorni)
                  </h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    {renewModalSocio.cognome} {renewModalSocio.nome} ·{' '}
                    <span className="font-mono">{renewModalSocio.cf}</span>
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isRenewing}
                  onClick={() => setRenewModalSocio(null)}
                  aria-label="Chiudi rinnovo"
                  className="text-zinc-400 hover:text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="bg-[#0e1015] border border-[#272b36] rounded-lg p-4 space-y-2 text-xs text-zinc-300 tabular-nums">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">Scadenza attuale</span>
                  <span className="font-mono text-zinc-200">
                    {currentExpiry.expiryFormatted} · {currentExpiry.shortLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">Nuova decorrenza</span>
                  <span className="font-mono text-emerald-400 font-medium">
                    {todayStr} → scade {nextExpiryStr}
                  </span>
                </div>
              </div>

              <p className="text-xs text-zinc-400 leading-relaxed">
                Confermando, la data di registrazione viene aggiornata a oggi e la
                quota associativa viene impostata come &quot;Da incassare&quot; per
                il nuovo anno.
              </p>

              {renewError && (
                <p className="text-xs text-red-400">{renewError}</p>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-[#272b36]">
                <button
                  type="button"
                  disabled={isRenewing}
                  onClick={() => setRenewModalSocio(null)}
                  className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-sm font-medium rounded-lg transition-colors cursor-pointer"
                >
                  Annulla
                </button>
                <button
                  type="button"
                  disabled={isRenewing}
                  onClick={() => void handleRenewSocio(false)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 border border-[#2d3240] text-zinc-100 text-sm font-medium rounded-lg transition-colors cursor-pointer"
                >
                  {isRenewing && <Loader2 className="w-4 h-4 animate-spin" />}
                  Solo rinnovo
                </button>
                <button
                  type="button"
                  disabled={isRenewing}
                  onClick={() => void handleRenewSocio(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-sm font-semibold rounded-lg transition-colors cursor-pointer"
                >
                  {isRenewing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Receipt className="w-4 h-4" />
                  )}
                  Rinnova e registra ricevuta
                </button>
              </div>
            </div>
          </div>
        );
      })()}
      {/* Admin Cessation (Storico RUNTS) Modal */}
      {isAdmin && cessazioneSocio && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div className="max-w-lg w-full bg-[#171a21] border border-[#272b36] rounded-xl p-6 space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold text-zinc-100">
                  Cessazione Socio (Conservazione Storico)
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  {isInLibroSoci(cessazioneSocio)
                    ? `#${cessazioneSocio.numeroProgressivo} · `
                    : ''}
                  {cessazioneSocio.cognome} {cessazioneSocio.nome} ·{' '}
                  <span className="font-mono">{cessazioneSocio.cf}</span>
                </p>
              </div>
              <button
                type="button"
                disabled={isSavingCessazione}
                onClick={() => setCessazioneSocio(null)}
                aria-label="Chiudi cessazione"
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-[#0e1015] border border-[#272b36] rounded-lg p-3.5 text-xs text-zinc-400 leading-relaxed">
              Ai sensi dell&apos;art. 15 D.Lgs. 117/2017 (RUNTS), il socio cessato
              non viene cancellato dal Libro Soci né rinumerato: vengono registrati
              data e causa di cessazione mantenendo l&apos;intero storico.
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="cessazioneDataModal"
                  className="block text-xs font-medium text-zinc-300 mb-1"
                >
                  Data cessazione
                </label>
                <input
                  id="cessazioneDataModal"
                  type="text"
                  maxLength={20}
                  value={cessazioneData}
                  onChange={(e) => setCessazioneData(e.target.value)}
                  placeholder="01/12/2026"
                  className="w-full px-3 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-amber-500"
                />
              </div>

              <div>
                <label
                  htmlFor="cessazioneCausaModal"
                  className="block text-xs font-medium text-zinc-300 mb-1"
                >
                  Causa cessazione
                </label>
                <input
                  id="cessazioneCausaModal"
                  type="text"
                  maxLength={120}
                  list="modal-cause-cessazione"
                  value={cessazioneCausa}
                  onChange={(e) => setCessazioneCausa(e.target.value)}
                  placeholder="Dimissioni volontarie..."
                  className="w-full px-3 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm text-zinc-100 focus:outline-none focus:border-amber-500"
                />
                <datalist id="modal-cause-cessazione">
                  {STANDARD_CAUSE_CESSAZIONE.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {STANDARD_CAUSE_CESSAZIONE.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCessazioneCausa(c)}
                  className={`px-2.5 py-1 text-xs rounded border transition-colors cursor-pointer ${
                    cessazioneCausa === c
                      ? 'bg-rose-500/20 border-rose-500/50 text-rose-200'
                      : 'bg-[#0e1015] border-[#2d3240] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {c}
                </button>
              ))}
            </div>

            {cessazioneError && (
              <p className="text-xs text-red-400">{cessazioneError}</p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#272b36]">
              <div>
                {isSocioCessato(cessazioneSocio) && (
                  <button
                    type="button"
                    disabled={isSavingCessazione}
                    onClick={() => void handleRiattivaSocio()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-emerald-300 hover:text-emerald-200 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 rounded-lg transition-colors cursor-pointer"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    Riattiva socio
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isSavingCessazione}
                  onClick={() => setCessazioneSocio(null)}
                  className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-sm font-medium rounded-lg transition-colors cursor-pointer"
                >
                  Annulla
                </button>
                <button
                  type="button"
                  disabled={isSavingCessazione}
                  onClick={() => void handleSaveCessazione()}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
                >
                  {isSavingCessazione ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <UserMinus className="w-4 h-4" />
                  )}
                  Registra nello storico
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {reorderModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="reorder-prog-title"
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div className="max-w-lg w-full bg-[#171a21] border border-[#272b36] rounded-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="reorder-prog-title"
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

      {acsiToolsOpen && (
        <AcsiToolsModal
          initialTab={acsiToolsTab}
          currentMember={acsiSyncMember}
          onParsedImportRows={(rows) => setImportPreview(rows)}
          onNotify={onNotify}
          onClose={() => setAcsiToolsOpen(false)}
        />
      )}
    </div>
  );
}
