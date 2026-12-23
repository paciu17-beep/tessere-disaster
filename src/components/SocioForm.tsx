import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteField,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  ArrowRight,
  Calendar,
  CheckCircle2,
  ChevronDown,
  Chrome,
  ExternalLink,
  FileText,
  IdCard,
  Loader2,
  LogIn,
  Mail,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import {
  canSubmitRegistration,
  db,
  handleFirestoreError,
  isSharedAccessUser,
  OperationType,
  SHARED_ACCESS_EMAIL,
} from '../firebase';
import type { AssociationSettings, Socio, SocioFormState } from '../types';
import type { AcsiSyncMemberData } from '../utils/acsiBridge';
import { AcsiToolsModal } from './AcsiToolsModal';
import { CfBarcode } from './CfBarcode';
import {
  computeCodiceFiscale,
  decodeCodiceFiscale,
  formatComuneDisplay,
  parseBirthDateItalian,
  resolveComune,
  searchComuni,
} from '../utils/codiceFiscaleCodec';
import { formatItalianDate, parseItalianDate } from '../utils/membershipExpiry';
import {
  CF_LENGTH,
  DEFAULT_ACSI_ASSICURAZIONE,
  DEFAULT_ACSI_DISCIPLINE_ACSI,
  DEFAULT_ACSI_QUALIFICA,
  isIssuedAcsiCardNumber,
  MAX_ACSI_DISCIPLINES_COUNT,
  MAX_ACSI_FIELD_LENGTH,
  MAX_DATE_STR_LENGTH,
  MAX_DELIBERA_LENGTH,
  MAX_EMAIL_LENGTH,
  MAX_FOREIGN_CF_LENGTH,
  MAX_NAME_LENGTH,
  MAX_PHONE_LENGTH,
  MAX_TESSERA_NUM_LENGTH,
  normalizePhoneNumber,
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
  resetNonce?: number;
  adminSociList?: Socio[];
  onEnsureAdminSoci?: () => Promise<Socio[]>;
  onOpenSocioCard?: (socio: Socio) => void;
  onCancelEdit: () => void;
  onSaved: (message: string, savedSocio?: Socio) => void;
  onNotify: (message: string) => void;
  onSignIn: () => Promise<void>;
  onOpenAlternativeAccess: () => void;
}

const ACSI_PRIVACY_INFORMATIVA_URL =
  'https://acsi.it/wp-content/uploads/documenti/INFORMATIVA_SUL_TRATTAMENTO_DEI_DATI_PERSONALI.pdf';

const ACSI_TESSERA_OPTIONS = [
  'Culturale Ricreativa',
  'Ordinaria',
  'Socio',
  'Atleta',
  'Volontario',
  'Dirigente',
];

const ACSI_QUALIFICA_OPTIONS = [
  'Socio Ordinario',
  'Volontario',
  'Dirigente',
  'Presidente',
  'Vice Presidente',
  'Consigliere',
  'Segretario',
  'Tesoriere',
  'Atleta',
  'Tecnico',
  'Istruttore',
  'Operatore',
];

const ACSI_DISCIPLINE_ACSI_OPTIONS = [
  'Culturale Ricreativa',
  'Attività ricreativa',
  'Musica e Spettacolo',
  'Arti e Cultura',
  'Attività Sociali e APS',
  'Giochi e Tempo Libero',
  'Sport vari',
];

const ACSI_DISCIPLINE_CONI_OPTIONS = [
  'Attività ginnico-motorie',
  'Attività ricreativa e culturale',
  'Danza sportiva',
  'Fitness e wellness',
  'Sport vari',
];

const ACSI_ASSICURAZIONE_OPTIONS = [
  '101 - Culturale Ricreativa',
  'Base',
  'Integrativa',
  'Superintegrativa',
];

const ACSI_PHONE_PREFIX_OPTIONS = [
  { code: '+39', label: '+39 - Italy' },
  { code: '+41', label: '+41 - Switzerland' },
  { code: '+33', label: '+33 - France' },
  { code: '+49', label: '+49 - Germany' },
  { code: '+44', label: '+44 - United Kingdom' },
  { code: '+34', label: '+34 - Spain' },
  { code: '+43', label: '+43 - Austria' },
  { code: '+31', label: '+31 - Netherlands' },
  { code: '+32', label: '+32 - Belgium' },
];

const EMPTY_FORM: SocioFormState = {
  cognome: '',
  nome: '',
  cf: '',
  email: '',
  telefono: '',
  consenso24: 'Presto il consenso',
  consenso25: 'Presto il consenso',
  autorizzazioneImmagine: 'Autorizzo',
  accettoStatuto: true,
  accettoPrivacy: true,
  data_registrazione: '',
  tesseraFatta: false,
  tesseraInBozza: false,
  tesseraAltraAssociazione: false,
  numeroProgressivo: '',
  dataAmmissione: '',
  estremiDelibera: '',
  categoriaSocio: 'Ordinario',
  numeroTessera: '',
  dataCessazione: '',
  causaCessazione: '',
  senzaCfItaliano: false,
  tipoTesseraAcsi: '',
  personaConDisabilita: false,
  dataCertificatoMedico: '',
  qualificaAcsi: DEFAULT_ACSI_QUALIFICA,
  disciplineAcsi: [...DEFAULT_ACSI_DISCIPLINE_ACSI],
  disciplineConi: [],
  assicurazioneAcsi: DEFAULT_ACSI_ASSICURAZIONE,
};

function getLinkedGoogleEmail(user: User | null, isAdmin: boolean): string {
  if (isAdmin || !user?.email || isSharedAccessUser(user)) return '';
  return user.email.trim().toLowerCase().slice(0, MAX_EMAIL_LENGTH);
}

function hasForeignPhonePrefix(tel: string): boolean {
  const t = tel.trim();
  return t.startsWith('+') && !t.startsWith('+39');
}

function extractItalianLocalPhone(tel: string): string {
  const trimmed = tel.trim();
  if (!trimmed) return '';
  if (hasForeignPhonePrefix(trimmed)) return tel;
  const normalized = normalizePhoneNumber(tel);
  if (normalized.startsWith('+39 ')) {
    return normalized.slice(4);
  }
  return tel.replace(/^\s*(?:\+39|0039)\s*/i, '');
}

function formatPhoneWithPrefix39(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  if (
    (trimmed.startsWith('+') && !trimmed.startsWith('+39')) ||
    (trimmed.startsWith('00') && !trimmed.startsWith('0039'))
  ) {
    return rawInput.slice(0, MAX_PHONE_LENGTH);
  }
  const stripped = rawInput
    .replace(/^\s*(?:\+39|0039)\s*/i, '')
    .replace(/^\s+/, '');
  if (!stripped) return '';
  return `+39 ${stripped}`.slice(0, MAX_PHONE_LENGTH);
}

function splitPhonePrefix(tel: string): { prefix: string; local: string } {
  const trimmed = tel.trim();
  if (!trimmed) return { prefix: '+39', local: '' };
  for (const opt of ACSI_PHONE_PREFIX_OPTIONS) {
    if (trimmed === opt.code) return { prefix: opt.code, local: '' };
    if (trimmed.startsWith(`${opt.code} `)) {
      return { prefix: opt.code, local: trimmed.slice(opt.code.length + 1) };
    }
    if (trimmed.startsWith(opt.code)) {
      return { prefix: opt.code, local: trimmed.slice(opt.code.length).trim() };
    }
  }
  if (trimmed.startsWith('+')) {
    const m = trimmed.match(/^(\+\d{1,4})\s*(.*)$/);
    if (m) return { prefix: m[1], local: m[2] };
  }
  return { prefix: '+39', local: extractItalianLocalPhone(trimmed) };
}

function joinPhonePrefix(prefix: string, localRaw: string): string {
  const local = localRaw.replace(/^\s+/, '');
  if (!local) return '';
  if (prefix === '+39') {
    return formatPhoneWithPrefix39(local);
  }
  return `${prefix} ${local}`.slice(0, MAX_PHONE_LENGTH);
}

function formatBirthDateAuto(raw: string, prev: string): string {
  // Allow user to type e.g. "1/" or "01/8/" to pad single-digit day/month
  if (raw.length > prev.length && raw.endsWith('/')) {
    const parts = raw.slice(0, -1).split('/');
    if (parts.length === 1 && /^\d{1,2}$/.test(parts[0])) {
      return `${parts[0].padStart(2, '0')}/`;
    }
    if (
      parts.length === 2 &&
      /^\d{2}$/.test(parts[0]) &&
      /^\d{1,2}$/.test(parts[1])
    ) {
      return `${parts[0]}/${parts[1].padStart(2, '0')}/`;
    }
  }

  const digits = raw.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4, 8)}`;
}

function toIsoBirthDate(italianDate: string): string {
  const parsed = parseBirthDateItalian(italianDate);
  if (!parsed) return '';
  return `${parsed.year}-${String(parsed.month).padStart(2, '0')}-${String(
    parsed.day
  ).padStart(2, '0')}`;
}

function fromIsoBirthDate(isoDate: string): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';
  return `${match[3]}/${match[2]}/${match[1]}`;
}

export function SocioForm({
  user,
  isAdmin,
  signingIn = false,
  associationSettings,
  editingSocio,
  resetNonce = 0,
  adminSociList = [],
  onEnsureAdminSoci,
  onOpenSocioCard,
  onCancelEdit,
  onSaved,
  onNotify,
  onSignIn,
  onOpenAlternativeAccess,
}: SocioFormProps) {
  const fieldScopeId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [fieldEpoch, setFieldEpoch] = useState(0);
  const fieldName = (key: string) => `nohist_${fieldScopeId}_${fieldEpoch}_${key}`;
  const noSuggestAutoComplete =
    typeof navigator !== 'undefined' &&
    /Chrome|Chromium|Edg|CriOS/i.test(navigator.userAgent)
      ? 'one-time-code'
      : 'off';
  const useDesktopReadOnlyGuard =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(pointer: fine)').matches);
  const unlockedFieldsRef = useRef<Set<string>>(new Set());
  const armNoSuggestInput = (key: string) => ({
    autoComplete: noSuggestAutoComplete,
    autoCorrect: 'off' as const,
    spellCheck: false,
    'aria-autocomplete': 'none' as const,
    'data-lpignore': 'true',
    'data-1p-ignore': 'true',
    'data-form-type': 'other',
    ref: (el: HTMLInputElement | null) => {
      if (el && useDesktopReadOnlyGuard && !unlockedFieldsRef.current.has(key)) {
        el.readOnly = true;
      }
    },
    onMouseDown: (e: React.MouseEvent<HTMLInputElement>) => {
      unlockedFieldsRef.current.add(key);
      if (e.currentTarget.readOnly) {
        e.currentTarget.readOnly = false;
      }
    },
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => {
      unlockedFieldsRef.current.add(key);
      if (e.currentTarget.readOnly) {
        e.currentTarget.readOnly = false;
      }
    },
  });

  const sharedAccess = isSharedAccessUser(user);
  const linkedGoogleEmail = getLinkedGoogleEmail(user, isAdmin);
  const [form, setForm] = useState<SocioFormState>(() => ({
    ...EMPTY_FORM,
    email: linkedGoogleEmail,
  }));
  const prevLinkedEmailRef = useRef<string>(linkedGoogleEmail);
  const [errors, setErrors] = useState<ValidationErrors>({});
  const [cfTouched, setCfTouched] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [birthDateInput, setBirthDateInput] = useState('');
  const [genderInput, setGenderInput] = useState<'M' | 'F' | ''>('');
  const [birthPlaceInput, setBirthPlaceInput] = useState('');
  const [showComuneSuggestions, setShowComuneSuggestions] = useState(false);
  const cfAutoComputedRef = useRef(false);
  const [acsiSyncModalOpen, setAcsiSyncModalOpen] = useState(false);
  const suppressAcsiBroadcastUntilRef = useRef(0);
  const [showCfCalculator, setShowCfCalculator] = useState(false);
  const [phonePrefix, setPhonePrefix] = useState('+39');
  const [openMultiDropdown, setOpenMultiDropdown] = useState<'acsi' | 'coni' | null>(null);

  const [editingFee, setEditingFee] = useState(false);
  const [draftYear, setDraftYear] = useState(
    String(associationSettings.annoTesseramento)
  );
  const [draftCost, setDraftCost] = useState(
    associationSettings.costoTessera.toFixed(2)
  );
  const [feeError, setFeeError] = useState<string | null>(null);
  const [savingFee, setSavingFee] = useState(false);

  const [quickSearchQuery, setQuickSearchQuery] = useState('');
  const [quickSociPool, setQuickSociPool] = useState<Socio[]>([]);
  const [loadingQuickSearch, setLoadingQuickSearch] = useState(false);
  const quickSearchLoadedRef = useRef(false);

  useEffect(() => {
    if (!editingFee) {
      setDraftYear(String(associationSettings.annoTesseramento));
      setDraftCost(associationSettings.costoTessera.toFixed(2));
    }
  }, [associationSettings, editingFee]);

  useEffect(() => {
    if (!isAdmin) {
      setQuickSearchQuery('');
      setQuickSociPool([]);
      quickSearchLoadedRef.current = false;
    }
  }, [isAdmin]);

  const effectiveQuickSoci = useMemo(
    () =>
      adminSociList.length >= quickSociPool.length
        ? adminSociList
        : quickSociPool,
    [adminSociList, quickSociPool]
  );

  const ensureQuickSociLoaded = async () => {
    if (!isAdmin || !onEnsureAdminSoci || quickSearchLoadedRef.current) return;
    quickSearchLoadedRef.current = true;
    setLoadingQuickSearch(true);
    try {
      const loaded = await onEnsureAdminSoci();
      setQuickSociPool(loaded);
    } catch {
      quickSearchLoadedRef.current = false;
    } finally {
      setLoadingQuickSearch(false);
    }
  };

  const quickSearchResults = useMemo(() => {
    const tokens = quickSearchQuery
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (tokens.length === 0) {
      return { total: 0, items: [] as Socio[] };
    }
    const matches = effectiveQuickSoci.filter((s) => {
      const haystack = [
        s.cognome,
        s.nome,
        s.cf,
        s.email,
        s.telefono,
        s.numeroTessera,
        typeof s.numeroProgressivo === 'number' &&
        isIssuedAcsiCardNumber(s.numeroTessera)
          ? `#${s.numeroProgressivo}`
          : '',
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
    matches.sort((a, b) => {
      const cognomeCmp = (a.cognome || '').localeCompare(b.cognome || '', 'it');
      if (cognomeCmp !== 0) return cognomeCmp;
      return (a.nome || '').localeCompare(b.nome || '', 'it');
    });
    return {
      total: matches.length,
      items: matches.slice(0, 10),
    };
  }, [quickSearchQuery, effectiveQuickSoci]);

  const cfCleaned = form.senzaCfItaliano
    ? form.cf.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '')
    : form.cf.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const liveCfError =
    isAdmin && form.senzaCfItaliano
      ? null
      : cfCleaned.length === CF_LENGTH || (cfTouched && cfCleaned.length > 0)
      ? validateCodiceFiscale(cfCleaned)
      : null;
  const isCfValid =
    !(isAdmin && form.senzaCfItaliano) &&
    cfCleaned.length === CF_LENGTH &&
    !validateCodiceFiscale(cfCleaned);
  const decodedFromCf = useMemo(
    () => (isCfValid ? decodeCodiceFiscale(cfCleaned) : null),
    [isCfValid, cfCleaned]
  );

  const comuneSuggestions = useMemo(
    () => searchComuni(birthPlaceInput, 10),
    [birthPlaceInput]
  );

  const computedFromBirth = useMemo(() => {
    if (
      !form.cognome.trim() ||
      !form.nome.trim() ||
      !birthDateInput.trim() ||
      !genderInput ||
      !birthPlaceInput.trim()
    ) {
      return null;
    }
    const res = computeCodiceFiscale({
      cognome: form.cognome,
      nome: form.nome,
      dataNascita: birthDateInput,
      sesso: genderInput,
      luogoNascita: birthPlaceInput,
    });
    return 'cf' in res ? res : null;
  }, [form.cognome, form.nome, birthDateInput, genderInput, birthPlaceInput]);

  const syncBirthFromCf = (rawCf: string) => {
    const decoded = decodeCodiceFiscale(rawCf);
    if (!decoded) return;
    setBirthDateInput(decoded.dataNascita);
    setGenderInput(decoded.sesso);
    setBirthPlaceInput(decoded.luogoNascita);
    setShowComuneSuggestions(false);
  };

  const tryComputeCfFromBirth = (
    cognomeVal: string,
    nomeVal: string,
    dateVal: string,
    sexVal: 'M' | 'F' | '',
    placeVal: string,
    onlyIfEmptyOrAuto = false
  ) => {
    if (onlyIfEmptyOrAuto && form.cf.trim() !== '' && !cfAutoComputedRef.current) {
      return;
    }
    const res = computeCodiceFiscale({
      cognome: cognomeVal,
      nome: nomeVal,
      dataNascita: dateVal,
      sesso: sexVal,
      luogoNascita: placeVal,
    });
    if ('cf' in res) {
      cfAutoComputedRef.current = true;
      setForm((f) => ({ ...f, cf: res.cf }));
      setErrors((prev) => (prev.cf ? { ...prev, cf: undefined } : prev));
    }
  };

  const resetToCleanForm = useCallback(
    (clearSearch = false) => {
      setForm({
        ...EMPTY_FORM,
        email: linkedGoogleEmail,
      });
      setBirthDateInput('');
      setGenderInput('');
      setBirthPlaceInput('');
      setShowComuneSuggestions(false);
      setShowCfCalculator(false);
      setPhonePrefix('+39');
      setOpenMultiDropdown(null);
      cfAutoComputedRef.current = false;
      setErrors({});
      setCfTouched(false);
      setSubmitError(null);
      unlockedFieldsRef.current.clear();
      setFieldEpoch((prev) => prev + 1);
      if (clearSearch) {
        setQuickSearchQuery('');
      }
    },
    [linkedGoogleEmail]
  );

  useEffect(() => {
    if (editingSocio) {
      const normalizedTel = normalizePhoneNumber(editingSocio.telefono || '');
      setForm({
        cognome: editingSocio.cognome || '',
        nome: editingSocio.nome || '',
        cf: editingSocio.cf || '',
        email: editingSocio.email || '',
        telefono: normalizedTel,
        consenso24: editingSocio.consenso24 || '',
        consenso25: editingSocio.consenso25 || '',
        autorizzazioneImmagine: editingSocio.autorizzazioneImmagine || '',
        accettoStatuto: Boolean(editingSocio.accettoStatuto),
        accettoPrivacy: Boolean(editingSocio.accettoPrivacy),
        data_registrazione: editingSocio.data_registrazione || '',
        tesseraFatta: Boolean(editingSocio.tesseraFatta),
        tesseraInBozza: Boolean(editingSocio.tesseraInBozza),
        tesseraAltraAssociazione: Boolean(editingSocio.tesseraAltraAssociazione),
        numeroProgressivo:
          typeof editingSocio.numeroProgressivo === 'number' &&
          isIssuedAcsiCardNumber(editingSocio.numeroTessera)
            ? String(editingSocio.numeroProgressivo)
            : '',
        dataAmmissione: editingSocio.dataAmmissione || '',
        estremiDelibera: editingSocio.estremiDelibera || '',
        categoriaSocio: editingSocio.categoriaSocio || 'Ordinario',
        numeroTessera: editingSocio.numeroTessera || '',
        dataCessazione: editingSocio.dataCessazione || '',
        causaCessazione: editingSocio.causaCessazione || '',
        senzaCfItaliano: Boolean(editingSocio.senzaCfItaliano),
        tipoTesseraAcsi: editingSocio.tipoTesseraAcsi || '',
        personaConDisabilita: Boolean(editingSocio.personaConDisabilita),
        dataCertificatoMedico: editingSocio.dataCertificatoMedico || '',
        qualificaAcsi: editingSocio.qualificaAcsi || DEFAULT_ACSI_QUALIFICA,
        disciplineAcsi:
          Array.isArray(editingSocio.disciplineAcsi) &&
          editingSocio.disciplineAcsi.length > 0
            ? editingSocio.disciplineAcsi
            : [...DEFAULT_ACSI_DISCIPLINE_ACSI],
        disciplineConi: Array.isArray(editingSocio.disciplineConi)
          ? editingSocio.disciplineConi
          : [],
        assicurazioneAcsi:
          editingSocio.assicurazioneAcsi || DEFAULT_ACSI_ASSICURAZIONE,
      });
      setPhonePrefix(splitPhonePrefix(normalizedTel).prefix);
      const decoded = decodeCodiceFiscale(editingSocio.cf || '');
      setBirthDateInput(decoded?.dataNascita || editingSocio.dataNascita || '');
      setGenderInput(decoded?.sesso || '');
      setBirthPlaceInput(decoded?.luogoNascita || editingSocio.luogoNascita || '');
      setShowComuneSuggestions(false);
      setShowCfCalculator(false);
      setOpenMultiDropdown(null);
      cfAutoComputedRef.current = false;
      setErrors({});
      setCfTouched(false);
      setSubmitError(null);
    } else {
      resetToCleanForm(false);
    }
  }, [editingSocio]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (resetNonce === 0 || editingSocio) return;
    resetToCleanForm(true);
  }, [resetNonce, editingSocio, resetToCleanForm]);

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted && !editingSocio) {
        resetToCleanForm(true);
      }
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [editingSocio, resetToCleanForm]);

  const hasFormData = useMemo(() => {
    if (editingSocio) return false;
    return Boolean(
      form.cognome.trim() ||
        form.nome.trim() ||
        form.cf.trim() ||
        form.telefono.trim() ||
        (form.email.trim().toLowerCase() &&
          form.email.trim().toLowerCase() !== linkedGoogleEmail) ||
        birthDateInput.trim() ||
        genderInput ||
        birthPlaceInput.trim() ||
        form.consenso24 !== EMPTY_FORM.consenso24 ||
        form.consenso25 !== EMPTY_FORM.consenso25 ||
        form.autorizzazioneImmagine !== EMPTY_FORM.autorizzazioneImmagine ||
        form.accettoStatuto !== EMPTY_FORM.accettoStatuto ||
        form.accettoPrivacy !== EMPTY_FORM.accettoPrivacy
    );
  }, [
    editingSocio,
    form,
    linkedGoogleEmail,
    birthDateInput,
    genderInput,
    birthPlaceInput,
  ]);

  useEffect(() => {
    const prevEmail = prevLinkedEmailRef.current;
    prevLinkedEmailRef.current = linkedGoogleEmail;

    if (editingSocio) return;

    setForm((prev) => {
      const currentEmail = prev.email.trim().toLowerCase();
      if (linkedGoogleEmail) {
        if (currentEmail === '' || currentEmail === prevEmail) {
          return { ...prev, email: linkedGoogleEmail };
        }
      } else if (prevEmail && currentEmail === prevEmail) {
        return { ...prev, email: '' };
      }
      return prev;
    });
  }, [linkedGoogleEmail, editingSocio]);

  const applyAcsiDataToForm = (data: AcsiSyncMemberData) => {
    suppressAcsiBroadcastUntilRef.current = Date.now() + 700;
    const isForeign =
      typeof data.senzaCfItaliano === 'boolean'
        ? data.senzaCfItaliano
        : form.senzaCfItaliano;
    const cleanCf = (data.cf || '')
      .trim()
      .toUpperCase()
      .replace(isForeign ? /[^A-Z0-9-]/g : /[^A-Z0-9]/g, '')
      .slice(0, isForeign ? MAX_FOREIGN_CF_LENGTH : CF_LENGTH);
    const normalizedTel = data.telefono ? normalizePhoneNumber(data.telefono) : '';
    const cleanCertDate = (() => {
      const raw = (data.dataCertificatoMedico || '').trim();
      if (!raw) return '';
      const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      return (iso ? `${iso[3]}/${iso[2]}/${iso[1]}` : raw).slice(
        0,
        MAX_DATE_STR_LENGTH
      );
    })();
    const cleanList = (arr?: string[]) =>
      Array.isArray(arr)
        ? arr
            .map((item) => String(item || '').trim().slice(0, MAX_ACSI_FIELD_LENGTH))
            .filter(Boolean)
            .slice(0, MAX_ACSI_DISCIPLINES_COUNT)
        : undefined;
    const nextDiscAcsi = cleanList(data.disciplineAcsi);
    const nextDiscConi = cleanList(data.disciplineConi);

    setForm((prev) => ({
      ...prev,
      cognome: data.cognome
        ? data.cognome.trim().toUpperCase().slice(0, MAX_NAME_LENGTH)
        : prev.cognome,
      nome: data.nome
        ? data.nome.trim().toUpperCase().slice(0, MAX_NAME_LENGTH)
        : prev.nome,
      cf: cleanCf || prev.cf,
      email: data.email
        ? data.email.trim().toLowerCase().slice(0, MAX_EMAIL_LENGTH)
        : prev.email,
      telefono: normalizedTel || prev.telefono,
      senzaCfItaliano:
        typeof data.senzaCfItaliano === 'boolean'
          ? data.senzaCfItaliano
          : prev.senzaCfItaliano,
      tipoTesseraAcsi: data.tipoTesseraAcsi
        ? data.tipoTesseraAcsi.trim().slice(0, MAX_ACSI_FIELD_LENGTH)
        : prev.tipoTesseraAcsi,
      personaConDisabilita:
        typeof data.personaConDisabilita === 'boolean'
          ? data.personaConDisabilita
          : prev.personaConDisabilita,
      dataCertificatoMedico: cleanCertDate || prev.dataCertificatoMedico,
      qualificaAcsi: data.qualificaAcsi
        ? data.qualificaAcsi.trim().slice(0, MAX_ACSI_FIELD_LENGTH)
        : prev.qualificaAcsi,
      disciplineAcsi:
        nextDiscAcsi && nextDiscAcsi.length > 0
          ? nextDiscAcsi
          : prev.disciplineAcsi,
      disciplineConi:
        nextDiscConi && nextDiscConi.length > 0
          ? nextDiscConi
          : prev.disciplineConi,
      assicurazioneAcsi: data.assicurazioneAcsi
        ? data.assicurazioneAcsi.trim().slice(0, MAX_ACSI_FIELD_LENGTH)
        : prev.assicurazioneAcsi,
      consenso24:
        data.consenso24 === 'Presto il consenso' || data.consenso24 === 'Non presto'
          ? data.consenso24
          : prev.consenso24,
      consenso25:
        data.consenso25 === 'Presto il consenso' || data.consenso25 === 'Non presto'
          ? data.consenso25
          : prev.consenso25,
      autorizzazioneImmagine:
        data.autorizzazioneImmagine === 'Autorizzo' ||
        data.autorizzazioneImmagine === 'Non autorizzo'
          ? data.autorizzazioneImmagine
          : prev.autorizzazioneImmagine,
    }));

    if (normalizedTel) {
      setPhonePrefix(splitPhonePrefix(normalizedTel).prefix);
    }

    if (!isForeign && cleanCf.length === CF_LENGTH) {
      const decoded = decodeCodiceFiscale(cleanCf);
      if (decoded) {
        setBirthDateInput(decoded.dataNascita);
        setGenderInput(decoded.sesso);
        setBirthPlaceInput(decoded.luogoNascita);
      }
    } else if (data.dataNascita) {
      setBirthDateInput(data.dataNascita);
    }
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const msg = event.data as
        | { source?: string; type?: string; data?: AcsiSyncMemberData }
        | undefined;
      if (!msg || msg.source !== 'DISASTER_ACSI_EXT' || msg.type !== 'ACSI_TO_APP' || !msg.data) {
        return;
      }
      applyAcsiDataToForm(msg.data);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    if (Date.now() < suppressAcsiBroadcastUntilRef.current) return;
    if (
      !form.cognome &&
      !form.nome &&
      !form.cf &&
      !form.email &&
      !form.telefono &&
      !form.senzaCfItaliano &&
      !form.tipoTesseraAcsi &&
      !form.personaConDisabilita &&
      !form.dataCertificatoMedico &&
      form.qualificaAcsi === DEFAULT_ACSI_QUALIFICA &&
      form.disciplineAcsi.length === DEFAULT_ACSI_DISCIPLINE_ACSI.length &&
      form.disciplineAcsi.every((v, i) => v === DEFAULT_ACSI_DISCIPLINE_ACSI[i]) &&
      form.disciplineConi.length === 0 &&
      form.assicurazioneAcsi === DEFAULT_ACSI_ASSICURAZIONE &&
      form.consenso24 === EMPTY_FORM.consenso24 &&
      form.consenso25 === EMPTY_FORM.consenso25 &&
      form.autorizzazioneImmagine === EMPTY_FORM.autorizzazioneImmagine
    ) {
      return;
    }

    const timer = window.setTimeout(() => {
      if (Date.now() < suppressAcsiBroadcastUntilRef.current) return;
      window.postMessage(
        {
          source: 'DISASTER_TESSERE_APP',
          type: 'APP_TO_ACSI',
          data: {
            cognome: form.cognome.trim().toUpperCase(),
            nome: form.nome.trim().toUpperCase(),
            cf: form.cf.trim().toUpperCase(),
            email: form.email.trim().toLowerCase(),
            telefono: form.telefono.trim(),
            dataNascita: birthDateInput || decodedFromCf?.dataNascita || '',
            luogoNascita: birthPlaceInput || decodedFromCf?.luogoNascita || '',
            sesso: genderInput || decodedFromCf?.sesso || '',
            senzaCfItaliano: form.senzaCfItaliano,
            tipoTesseraAcsi: form.tipoTesseraAcsi,
            personaConDisabilita: form.personaConDisabilita,
            dataCertificatoMedico: form.dataCertificatoMedico,
            qualificaAcsi: form.qualificaAcsi,
            disciplineAcsi: form.disciplineAcsi,
            disciplineConi: form.disciplineConi,
            assicurazioneAcsi: form.assicurazioneAcsi,
            consenso24: form.consenso24,
            consenso25: form.consenso25,
            autorizzazioneImmagine: form.autorizzazioneImmagine,
          } satisfies AcsiSyncMemberData,
        },
        window.location.origin
      );
    }, 220);

    return () => window.clearTimeout(timer);
  }, [
    isAdmin,
    form.cognome,
    form.nome,
    form.cf,
    form.email,
    form.telefono,
    form.senzaCfItaliano,
    form.tipoTesseraAcsi,
    form.personaConDisabilita,
    form.dataCertificatoMedico,
    form.qualificaAcsi,
    form.disciplineAcsi,
    form.disciplineConi,
    form.assicurazioneAcsi,
    form.consenso24,
    form.consenso25,
    form.autorizzazioneImmagine,
    birthDateInput,
    birthPlaceInput,
    genderInput,
    decodedFromCf,
  ]);

  const handleSubmit = async () => {
    if (isSubmitting) return;
    setSubmitError(null);

    if (!user) {
      setSubmitError(
        `Devi effettuare l’accesso (con Google o con l’e-mail alternativa ${SHARED_ACCESS_EMAIL}) prima di inviare la scheda di tesseramento.`
      );
      return;
    }

    if (!canSubmitRegistration(user)) {
      setSubmitError('Il tuo indirizzo email Google non risulta verificato.');
      return;
    }

    const validationErrors = validateSocioForm(form, {
      allowEmptyPhone: isAdmin,
      forbidSharedAccessEmail: !isAdmin,
      allowForeignOrEmptyCf: isAdmin && form.senzaCfItaliano,
    });
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      setSubmitError('Controlla i campi evidenziati prima di proseguire.');
      return;
    }

    setErrors({});
    setIsSubmitting(true);

    const normalized = normalizeSocioForm(form);
    const todayFormatted = formatItalianDate(new Date());

    let normalizedRegDate = editingSocio?.data_registrazione || todayFormatted;
    if (editingSocio && isAdmin) {
      const parsedReg = parseItalianDate(form.data_registrazione);
      if (!parsedReg) {
        setSubmitError(
          'Inserisci una data di registrazione valida nel formato GG/MM/AAAA (es. 30/11/2026).'
        );
        setIsSubmitting(false);
        return;
      }
      normalizedRegDate = formatItalianDate(parsedReg);
    }

    const adminAcsiFields = isAdmin
      ? {
          senzaCfItaliano: normalized.senzaCfItaliano,
          tipoTesseraAcsi: normalized.tipoTesseraAcsi,
          personaConDisabilita: normalized.personaConDisabilita,
          dataCertificatoMedico: normalized.dataCertificatoMedico,
          qualificaAcsi: normalized.qualificaAcsi,
          disciplineAcsi: normalized.disciplineAcsi,
          disciplineConi: normalized.disciplineConi,
          assicurazioneAcsi: normalized.assicurazioneAcsi,
        }
      : {};

    try {
      if (editingSocio) {
        const docRef = doc(db, 'soci', editingSocio.id);
        let parsedProg: number | undefined;
        if (isAdmin && form.numeroProgressivo.trim()) {
          if (!isIssuedAcsiCardNumber(normalized.numeroTessera)) {
            setSubmitError(
              'Per inserire il socio nel Libro Soci (N. Progressivo) la tessera ACSI deve avere formato lettera + numero (es. C3048449 o V12592938).'
            );
            setIsSubmitting(false);
            return;
          }
          const n = Number(form.numeroProgressivo.trim());
          if (!Number.isInteger(n) || n < 1 || n > 1_000_000) {
            setSubmitError(
              'Il numero progressivo deve essere un numero intero positivo.'
            );
            setIsSubmitting(false);
            return;
          }
          parsedProg = n;
        }

        const shouldClearProg =
          isAdmin &&
          typeof editingSocio.numeroProgressivo === 'number' &&
          parsedProg === undefined;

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
          data_registrazione: normalizedRegDate,
          ...(isAdmin
            ? {
                tesseraFatta: form.tesseraFatta,
                tesseraInBozza: form.tesseraInBozza,
                tesseraAltraAssociazione: form.tesseraAltraAssociazione,
                ...(parsedProg !== undefined
                  ? { numeroProgressivo: parsedProg }
                  : shouldClearProg
                  ? { numeroProgressivo: deleteField() }
                  : {}),
                dataAmmissione: normalized.dataAmmissione,
                estremiDelibera: normalized.estremiDelibera,
                categoriaSocio: normalized.categoriaSocio || 'Ordinario',
                numeroTessera: normalized.numeroTessera,
                dataCessazione: normalized.dataCessazione,
                causaCessazione: normalized.causaCessazione,
                ...adminAcsiFields,
              }
            : {}),
          updatedAt: serverTimestamp(),
        };

        try {
          await updateDoc(docRef, updatePayload);
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `soci/${editingSocio.id}`);
        }

        const updatedSocio: Socio = {
          ...editingSocio,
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
          data_registrazione: normalizedRegDate,
          ...(isAdmin
            ? {
                tesseraFatta: form.tesseraFatta,
                tesseraInBozza: form.tesseraInBozza,
                tesseraAltraAssociazione: form.tesseraAltraAssociazione,
                numeroProgressivo: parsedProg,
                dataAmmissione: normalized.dataAmmissione,
                estremiDelibera: normalized.estremiDelibera,
                categoriaSocio: normalized.categoriaSocio || 'Ordinario',
                numeroTessera: normalized.numeroTessera,
                dataCessazione: normalized.dataCessazione,
                causaCessazione: normalized.causaCessazione,
                ...adminAcsiFields,
              }
            : {}),
          updatedAt: editingSocio.updatedAt,
        };
        resetToCleanForm(false);
        onSaved(
          `Scheda di ${normalized.cognome} ${normalized.nome} aggiornata correttamente.`,
          updatedSocio
        );
      } else {
        const publicAcsiDefaults = {
          senzaCfItaliano: false,
          personaConDisabilita: false,
          qualificaAcsi: DEFAULT_ACSI_QUALIFICA,
          disciplineAcsi: [...DEFAULT_ACSI_DISCIPLINE_ACSI],
          assicurazioneAcsi: DEFAULT_ACSI_ASSICURAZIONE,
        };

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
          ...(isAdmin
            ? {
                tesseraInBozza: form.tesseraInBozza,
                tesseraFatta: form.tesseraFatta,
                ...adminAcsiFields,
              }
            : publicAcsiDefaults),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        let createdId = '';
        try {
          const ref = await addDoc(collection(db, 'soci'), createPayload);
          createdId = ref.id;
        } catch (err) {
          if (isAdmin) {
            const rawMsg = err instanceof Error ? err.message : String(err);
            const code =
              err && typeof err === 'object' && 'code' in err
                ? String((err as { code?: unknown }).code || '')
                : '';
            const diag = {
              code,
              isAdmin,
              keysCount: Object.keys(createPayload).length,
              keys: Object.keys(createPayload).sort(),
              cognomeLen: normalized.cognome.length,
              nomeLen: normalized.nome.length,
              cfLen: normalized.cf.length,
              cfOkIt:
                /^[A-Z]{6}[0-9LMNPQRSTUV]{2}[ABCDEHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]$/.test(
                  normalized.cf
                ),
              cfOkFor:
                normalized.cf === '' || /^[A-Z0-9-]{1,40}$/.test(normalized.cf),
              emailLen: normalized.email.length,
              emailOk:
                normalized.email === '' ||
                /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized.email),
              telLen: normalized.telefono.length,
              telOk:
                normalized.telefono === '' ||
                /^[+0-9\s()-]{6,25}$/.test(normalized.telefono),
              regDateLen: todayFormatted.length,
              senzaCf: normalized.senzaCfItaliano,
              disab: normalized.personaConDisabilita,
              tesseraTipoLen: normalized.tipoTesseraAcsi.length,
              certLen: normalized.dataCertificatoMedico.length,
              qualLen: normalized.qualificaAcsi.length,
              discAcsiLen: normalized.disciplineAcsi.length,
              discConiLen: normalized.disciplineConi.length,
              assicLen: normalized.assicurazioneAcsi.length,
              statuto: createPayload.accettoStatuto,
              privacy: createPayload.accettoPrivacy,
              uidMatch: createPayload.submittedByUid === user.uid,
              rawMsg,
            };
            console.error('Firestore CREATE diag:', JSON.stringify(diag));
            try {
              handleFirestoreError(err, OperationType.CREATE, 'soci');
            } catch (wrapped) {
              const base =
                wrapped instanceof Error ? wrapped.message : String(wrapped);
              throw new Error(`${base}\nDIAG:${JSON.stringify(diag)}`);
            }
          }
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
          ...(isAdmin
            ? {
                tesseraInBozza: form.tesseraInBozza,
                tesseraFatta: form.tesseraFatta,
                ...adminAcsiFields,
              }
            : publicAcsiDefaults),
        };

        resetToCleanForm(false);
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
    <div className="grid grid-cols-1 lg:grid-cols-[380px_1fr] xl:grid-cols-[410px_1fr] gap-4 sm:gap-6 xl:gap-8 items-start">
      {/* Left column: Association summary, legal disclosures & PC-only admin quick search */}
      <div className="space-y-4 sm:space-y-6 lg:self-stretch">
        <aside className="bg-[#171a21] border border-[#272b36] rounded-xl p-4 sm:p-6 divide-y divide-[#272b36]">
        <div className="pb-4 sm:pb-5 space-y-3 sm:space-y-4">
          <div className="space-y-1">
            <p className="text-xs font-medium text-amber-400 tracking-wide">
              Domanda di Tesseramento ACSI
            </p>
            <h1 className="text-xl sm:text-2xl font-semibold text-zinc-100 text-balance">
              APS DIS_ASTER
            </h1>
            <p className="text-xs sm:text-sm text-zinc-400">
              Via IV Novembre, 26013 Crema (CR)
            </p>
          </div>

          <div className="pt-3.5 sm:pt-4 border-t border-[#272b36] space-y-2 sm:space-y-2.5 text-sm">
            <div className="flex items-center justify-between gap-4">
              <span className="text-zinc-400">Valida tessera</span>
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

        <div className="pt-4 sm:pt-5 space-y-2.5 sm:space-y-3">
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
            <a
              href="https://www.acsi.it"
              target="_blank"
              rel="noopener noreferrer"
              className="text-zinc-200 hover:text-amber-300 font-medium underline underline-offset-4 transition-colors"
            >
              www.acsi.it
            </a>{' '}
            e di aver letto e compreso l&apos;
            <a
              href={ACSI_PRIVACY_INFORMATIVA_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-amber-400 hover:text-amber-300 font-medium underline underline-offset-4 transition-colors"
            >
              informativa sul trattamento dei dati personali ACSI
            </a>{' '}
            ex artt. 13 e 14 Reg. UE 2016/679 (GDPR).
          </p>
        </div>
      </aside>

        {isAdmin && onOpenSocioCard && (
          <section
            aria-label="Ricerca rapida soci"
            className="hidden lg:block lg:sticky lg:top-6 bg-[#171a21] border border-[#272b36] rounded-xl p-5 space-y-3.5"
          >
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
                <Search className="w-4 h-4 text-amber-400 shrink-0" />
                <span>Ricerca rapida soci</span>
              </div>
              <p className="text-xs text-zinc-400">
                Cerca un tesserato e apri direttamente la sua scheda.
              </p>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id={`f_${fieldScopeId}_qs`}
                name={fieldName('qs')}
                type="text"
                inputMode="search"
                {...armNoSuggestInput('qs')}
                value={quickSearchQuery}
                onFocus={(e) => {
                  unlockedFieldsRef.current.add('qs');
                  if (e.currentTarget.readOnly) {
                    e.currentTarget.readOnly = false;
                  }
                  void ensureQuickSociLoaded();
                }}
                onChange={(e) => {
                  setQuickSearchQuery(e.target.value);
                  void ensureQuickSociLoaded();
                }}
                placeholder="Cognome, nome, CF, n. tessera..."
                aria-label="Cerca socio per aprire la scheda"
                className="w-full pl-9 pr-8 py-2 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
              />
              {quickSearchQuery && (
                <button
                  type="button"
                  onClick={() => setQuickSearchQuery('')}
                  aria-label="Pulisci ricerca socio"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {loadingQuickSearch && (
              <div className="flex items-center gap-2 text-xs text-zinc-400 py-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400 shrink-0" />
                <span>Caricamento elenco soci...</span>
              </div>
            )}

            {quickSearchQuery.trim().length > 0 && !loadingQuickSearch && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>
                    {quickSearchResults.total === 0
                      ? 'Nessun socio trovato'
                      : quickSearchResults.total > quickSearchResults.items.length
                      ? `Mostrati ${quickSearchResults.items.length} di ${quickSearchResults.total} risultati`
                      : `${quickSearchResults.total} ${
                          quickSearchResults.total === 1 ? 'risultato' : 'risultati'
                        }`}
                  </span>
                </div>

                {quickSearchResults.items.length > 0 && (
                  <div className="max-h-[320px] overflow-y-auto divide-y divide-[#272b36] border border-[#272b36] rounded-lg bg-[#0e1015]">
                    {quickSearchResults.items.map((s) => {
                      const isCurrent = editingSocio?.id === s.id;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => onOpenSocioCard(s)}
                          className={`w-full px-3 py-2.5 text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                            isCurrent
                              ? 'bg-amber-500/15'
                              : 'hover:bg-zinc-800/70'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100 truncate">
                              {typeof s.numeroProgressivo === 'number' &&
                                isIssuedAcsiCardNumber(s.numeroTessera) && (
                                  <span className="font-mono text-amber-400 tabular-nums shrink-0">
                                    #{s.numeroProgressivo}
                                  </span>
                                )}
                              <span className="truncate">
                                {s.cognome}{' '}
                                <span className="font-normal text-zinc-300">
                                  {s.nome}
                                </span>
                              </span>
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-zinc-400 tabular-nums truncate">
                              {s.cf}
                              {s.numeroTessera ? ` · T.${s.numeroTessera}` : ''}
                            </div>
                          </div>

                          <span
                            className={`inline-flex items-center gap-1 text-[11px] font-medium shrink-0 ${
                              isCurrent ? 'text-amber-300' : 'text-amber-400'
                            }`}
                          >
                            <span>{isCurrent ? 'Aperta' : 'Apri scheda'}</span>
                            <ArrowRight className="w-3 h-3" />
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </div>

      {/* Right column: Controlled Registration Form */}
      <section className="bg-[#171a21] border border-[#272b36] rounded-xl p-4 sm:p-7 space-y-5 sm:space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#272b36]">
          <div className="space-y-0.5">
            <h2 className="text-lg font-semibold text-zinc-100">
              {editingSocio
                ? 'Modifica Tesserato'
                : isAdmin
                ? 'Inserimento Tesserato'
                : 'Dati del Socio'}
            </h2>
            <p className="text-xs text-zinc-400">
              {editingSocio
                ? `${editingSocio.cognome} ${editingSocio.nome}${
                    editingSocio.cf ? ` · ${editingSocio.cf}` : ''
                  }`
                : isAdmin
                ? 'Modulo admin conforme allo schema ACSI Online.'
                : 'Compila tutti i campi obbligatori (*) per generare il modulo ACSI.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!editingSocio && hasFormData && (
              <button
                type="button"
                onClick={() => resetToCleanForm(false)}
                className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-zinc-200 hover:text-white px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-[#2d3240] transition-colors cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Pulisci modulo
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => setAcsiSyncModalOpen(true)}
                className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-amber-300 hover:text-amber-200 px-3 py-2 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Chrome className="w-3.5 h-3.5" />
                Sync ACSI
              </button>
            )}
            {editingSocio && (
              <button
                type="button"
                onClick={onCancelEdit}
                className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-zinc-200 hover:text-white px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 transition-colors cursor-pointer whitespace-nowrap"
              >
                <X className="w-3.5 h-3.5" />
                Annulla modifica
              </button>
            )}
          </div>
        </div>

        {editingSocio && (form.cf || editingSocio.cf) && (
          <div className="flex flex-wrap items-start justify-center sm:justify-start gap-4">
            <CfBarcode
              cf={form.cf || editingSocio.cf}
              memberName={`${form.cognome || editingSocio.cognome} ${
                form.nome || editingSocio.nome
              }`.trim()}
              mode="barcode"
            />
            {editingSocio.tesseraQrImage && (
              <CfBarcode
                cf={form.cf || editingSocio.cf}
                memberName={`${form.cognome || editingSocio.cognome} ${
                  form.nome || editingSocio.nome
                }`.trim()}
                mode="qr"
                customQrDataUrl={editingSocio.tesseraQrImage}
                customQrText={editingSocio.tesseraQrText}
              />
            )}
          </div>
        )}

        {!user ? (
          <div className="pb-5 border-b border-[#272b36] space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-sm text-zinc-300 leading-relaxed">
                Accedi con Google per inviare la richiesta di tesseramento e
                visualizzare la tua tessera digitale.
              </p>
              <button
                type="button"
                disabled={signingIn}
                onClick={() => void onSignIn()}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-zinc-950 font-semibold text-sm rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              >
                <LogIn className="w-4 h-4" />
                {signingIn ? 'Accesso in corso...' : 'Accedi con Google'}
              </button>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2.5 border-t border-[#272b36]/70 text-xs text-zinc-400">
              <span>
                Non hai un&apos;email Google? Puoi accedere usando l&apos;e-mail alternativa{' '}
                <span className="text-zinc-200 font-medium">{SHARED_ACCESS_EMAIL}</span> solo
                per accedere.
              </span>
              <button
                type="button"
                disabled={signingIn}
                onClick={onOpenAlternativeAccess}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 bg-[#0e1015] hover:bg-zinc-800 border border-[#2d3240] text-amber-300 font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Mail className="w-3.5 h-3.5" />
                Accedi con {SHARED_ACCESS_EMAIL}
              </button>
            </div>
          </div>
        ) : !isAdmin && sharedAccess ? (
          <div className="pb-4 border-b border-[#272b36] flex items-center gap-2.5 text-xs text-zinc-300">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              Accesso alternativo attivo ({SHARED_ACCESS_EMAIL}) solo per inviare il modulo:
              inserisci qui sotto i tuoi dati personali.
            </span>
          </div>
        ) : null}

        {(() => {
          const cognomeField = (
            <div>
              <label
                htmlFor={`f_${fieldScopeId}_1`}
                className="block text-xs font-medium text-zinc-300 mb-1.5"
              >
                Cognome *
              </label>
              <input
                id={`f_${fieldScopeId}_1`}
                name={fieldName('f1')}
                type="text"
                autoCapitalize="characters"
                {...armNoSuggestInput('f1')}
                maxLength={MAX_NAME_LENGTH}
                value={form.cognome}
                onChange={(e) => {
                  const val = e.target.value;
                  setForm((f) => ({ ...f, cognome: val }));
                  tryComputeCfFromBirth(
                    val,
                    form.nome,
                    birthDateInput,
                    genderInput,
                    birthPlaceInput,
                    true
                  );
                }}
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
          );

          const nomeField = (
            <div>
              <label
                htmlFor={`f_${fieldScopeId}_2`}
                className="block text-xs font-medium text-zinc-300 mb-1.5"
              >
                Nome *
              </label>
              <input
                id={`f_${fieldScopeId}_2`}
                name={fieldName('f2')}
                type="text"
                autoCapitalize="characters"
                {...armNoSuggestInput('f2')}
                maxLength={MAX_NAME_LENGTH}
                value={form.nome}
                onChange={(e) => {
                  const val = e.target.value;
                  setForm((f) => ({ ...f, nome: val }));
                  tryComputeCfFromBirth(
                    form.cognome,
                    val,
                    birthDateInput,
                    genderInput,
                    birthPlaceInput,
                    true
                  );
                }}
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
          );

          const cfField = (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor={`f_${fieldScopeId}_3`}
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
                id={`f_${fieldScopeId}_3`}
                name={fieldName('f3')}
                type="text"
                inputMode="text"
                autoCapitalize="characters"
                {...armNoSuggestInput('f3')}
                maxLength={24}
                value={form.cf}
                onBlur={() => {
                  setCfTouched(true);
                  const cleaned = form.cf
                    .trim()
                    .toUpperCase()
                    .replace(/[^A-Z0-9]/g, '');
                  setForm((f) => ({ ...f, cf: cleaned }));
                  syncBirthFromCf(cleaned);
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  cfAutoComputedRef.current = false;
                  setForm((f) => ({ ...f, cf: val }));
                  setErrors((prev) =>
                    prev.cf ? { ...prev, cf: undefined } : prev
                  );
                  const cleaned = val
                    .trim()
                    .toUpperCase()
                    .replace(/[^A-Z0-9]/g, '');
                  if (cleaned.length === CF_LENGTH) {
                    syncBirthFromCf(cleaned);
                  }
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
                  <span>
                    Codice Fiscale valido
                    {decodedFromCf
                      ? ` · ${decodedFromCf.dataNascita} · ${decodedFromCf.luogoNascita}`
                      : ''}
                  </span>
                </p>
              )}
            </div>
          );

          const telefonoField = (
            <div>
              <label
                htmlFor={`f_${fieldScopeId}_4`}
                className="block text-xs font-medium text-zinc-300 mb-1.5"
              >
                Cellulare (+39) *
              </label>
              {!hasForeignPhonePrefix(form.telefono) ? (
                <div className="flex items-stretch rounded-lg border border-[#2d3240] focus-within:border-amber-500 bg-[#0e1015] overflow-hidden transition-colors">
                  <span
                    aria-hidden="true"
                    className="inline-flex items-center px-3 bg-[#171a21] border-r border-[#2d3240] text-sm font-mono font-medium text-zinc-300 select-none shrink-0"
                  >
                    +39
                  </span>
                  <input
                    id={`f_${fieldScopeId}_4`}
                    name={fieldName('f4')}
                    type="text"
                    inputMode="tel"
                    {...armNoSuggestInput('f4')}
                    maxLength={MAX_PHONE_LENGTH - 4}
                    value={extractItalianLocalPhone(form.telefono)}
                    onChange={(e) => {
                      const nextTel = formatPhoneWithPrefix39(e.target.value);
                      setForm((f) => ({ ...f, telefono: nextTel }));
                      setErrors((prev) =>
                        prev.telefono ? { ...prev, telefono: undefined } : prev
                      );
                    }}
                    onBlur={() => {
                      setForm((f) => ({
                        ...f,
                        telefono: normalizePhoneNumber(f.telefono),
                      }));
                    }}
                    placeholder="3391234567"
                    className="w-full min-w-0 px-3 py-2.5 bg-transparent text-sm font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
                    required
                  />
                </div>
              ) : (
                <input
                  id={`f_${fieldScopeId}_4`}
                  name={fieldName('f4')}
                  type="text"
                  inputMode="tel"
                  {...armNoSuggestInput('f4')}
                  maxLength={MAX_PHONE_LENGTH}
                  value={form.telefono}
                  onChange={(e) => {
                    const val = e.target.value;
                    setForm((f) => ({ ...f, telefono: val }));
                    setErrors((prev) =>
                      prev.telefono ? { ...prev, telefono: undefined } : prev
                    );
                  }}
                  onBlur={() => {
                    setForm((f) => ({
                      ...f,
                      telefono: normalizePhoneNumber(f.telefono),
                    }));
                  }}
                  placeholder="+39 3391234567"
                  className="w-full px-3.5 py-2.5 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
                  required
                />
              )}
              {errors.telefono && (
                <p className="mt-1 text-xs text-red-400">{errors.telefono}</p>
              )}
            </div>
          );

          const emailField = (
            <div>
              <label
                htmlFor={`f_${fieldScopeId}_5`}
                className="block text-xs font-medium text-zinc-300 mb-1.5"
              >
                {!isAdmin && linkedGoogleEmail
                  ? 'Indirizzo e-mail (collegato a Google)'
                  : 'Indirizzo e-mail (opzionale)'}
              </label>
              <input
                id={`f_${fieldScopeId}_5`}
                name={fieldName('f5')}
                type="text"
                inputMode="email"
                autoCapitalize="none"
                {...armNoSuggestInput('f5')}
                maxLength={MAX_EMAIL_LENGTH}
                value={form.email}
                onChange={(e) => {
                  const val = e.target.value;
                  setForm((f) => ({ ...f, email: val }));
                  setErrors((prev) =>
                    prev.email ? { ...prev, email: undefined } : prev
                  );
                }}
                placeholder="nome@esempio.it"
                className="w-full px-3.5 py-2.5 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
              />
              {errors.email && (
                <p className="mt-1 text-xs text-red-400">{errors.email}</p>
              )}
              {!errors.email && !isAdmin && linkedGoogleEmail && (
                form.email.trim().toLowerCase() === linkedGoogleEmail ? (
                  <p className="mt-1.5 text-xs text-emerald-400 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Collegata all&apos;account Google ({linkedGoogleEmail})</span>
                  </p>
                ) : (
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                    <span>
                      Usa l&apos;email Google per collegare la tessera al tuo profilo.
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setForm((f) => ({ ...f, email: linkedGoogleEmail }));
                        setErrors((prev) =>
                          prev.email ? { ...prev, email: undefined } : prev
                        );
                      }}
                      className="text-amber-400 hover:text-amber-300 font-medium underline underline-offset-2 cursor-pointer"
                    >
                      Usa email Google ({linkedGoogleEmail})
                    </button>
                  </div>
                )
              )}
              {!errors.email && !isAdmin && sharedAccess && (
                <p className="mt-1.5 text-xs text-zinc-400">
                  L&apos;e-mail {SHARED_ACCESS_EMAIL} vale solo per l&apos;accesso e non viene inserita nel modulo: scrivi la tua eventuale e-mail personale o lascia vuoto.
                </p>
              )}
              {!errors.email && !isAdmin && !user && (
                <p className="mt-1.5 text-xs text-zinc-500">
                  Accedendo con Google personale viene collegata la tua email; con {SHARED_ACCESS_EMAIL} questo campo resta vuoto per inserire la tua email.
                </p>
              )}
            </div>
          );

          const dataRegField = editingSocio && isAdmin ? (
            <div>
              <label
                htmlFor={`f_${fieldScopeId}_6`}
                className="block text-xs font-medium text-zinc-300 mb-1.5"
              >
                Valida dal / Data registrazione (GG/MM/AAAA)
              </label>
              <input
                id={`f_${fieldScopeId}_6`}
                name={fieldName('f6')}
                type="text"
                autoComplete="one-time-code"
                autoCorrect="off"
                spellCheck={false}
                data-lpignore="true"
                maxLength={MAX_DATE_STR_LENGTH}
                value={form.data_registrazione}
                onChange={(e) =>
                  setForm((f) => ({ ...f, data_registrazione: e.target.value }))
                }
                placeholder="30/11/2026"
                className="w-full px-3.5 py-2.5 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm font-mono tabular-nums text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
              />
            </div>
          ) : null;

          const birthFieldsBlock = (
            <div className="bg-[#0e1015] border border-[#272b36] rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-medium text-zinc-200">
                    Data e Luogo di nascita (sincronizzati con Codice Fiscale)
                  </div>
                  <p className="text-[11px] text-zinc-400 mt-0.5">
                    {isAdmin
                      ? 'Compila in ordine ACSI per calcolare il Codice Fiscale, oppure inserisci direttamente il CF per autocompilarli.'
                      : 'Inserisci il Codice Fiscale per recuperarli in automatico, oppure compila questi campi per calcolare il Codice Fiscale.'}
                  </p>
                </div>
                {computedFromBirth &&
                  cfCleaned &&
                  computedFromBirth.cf !== cfCleaned && (
                    <button
                      type="button"
                      onClick={() => {
                        cfAutoComputedRef.current = true;
                        setForm((f) => ({ ...f, cf: computedFromBirth.cf }));
                        setErrors((prev) =>
                          prev.cf ? { ...prev, cf: undefined } : prev
                        );
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Aggiorna CF ({computedFromBirth.cf})
                    </button>
                  )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-4">
                  <label
                    htmlFor={`f_${fieldScopeId}_7`}
                    className="block text-xs font-medium text-zinc-300 mb-1"
                  >
                    Data di nascita
                  </label>
                  <div className="relative">
                    <input
                      id={`f_${fieldScopeId}_7`}
                      name={fieldName('f7')}
                      type="text"
                      inputMode="numeric"
                      {...armNoSuggestInput('f7')}
                      maxLength={10}
                      value={birthDateInput}
                      onChange={(e) => {
                        const formatted = formatBirthDateAuto(
                          e.target.value,
                          birthDateInput
                        );
                        setBirthDateInput(formatted);
                        tryComputeCfFromBirth(
                          form.cognome,
                          form.nome,
                          formatted,
                          genderInput,
                          birthPlaceInput
                        );
                      }}
                      placeholder="GGMMAAAA (es. 01081985)"
                      className={`w-full pl-3 pr-10 py-2 bg-[#171a21] border rounded-lg text-sm font-mono tabular-nums text-zinc-100 placeholder:text-zinc-500 focus:outline-none transition-colors ${
                        birthDateInput.replace(/\D/g, '').length === 8 &&
                        !parseBirthDateItalian(birthDateInput)
                          ? 'border-red-500/70 focus:border-red-400'
                          : 'border-[#2d3240] focus:border-amber-500'
                      }`}
                    />
                    <div
                      title="Scegli dal calendario"
                      className="absolute inset-y-0 right-0 w-9 flex items-center justify-center text-zinc-400 hover:text-amber-400 transition-colors"
                    >
                      <Calendar className="w-4 h-4 pointer-events-none" />
                      <input
                        type="date"
                        name={fieldName('f7p')}
                        autoComplete="off"
                        aria-label="Scegli data di nascita dal calendario"
                        min="1900-01-01"
                        max={new Date().toISOString().slice(0, 10)}
                        value={toIsoBirthDate(birthDateInput)}
                        onChange={(e) => {
                          const it = fromIsoBirthDate(e.target.value);
                          if (!it) return;
                          setBirthDateInput(it);
                          tryComputeCfFromBirth(
                            form.cognome,
                            form.nome,
                            it,
                            genderInput,
                            birthPlaceInput
                          );
                        }}
                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer [color-scheme:dark]"
                      />
                    </div>
                  </div>
                  {birthDateInput.replace(/\D/g, '').length === 8 &&
                    !parseBirthDateItalian(birthDateInput) && (
                      <p className="mt-1 text-[11px] text-red-400">
                        Data non valida (es. 01/08/1985)
                      </p>
                    )}
                </div>

                <div className="sm:col-span-2">
                  <span className="block text-xs font-medium text-zinc-300 mb-1">
                    Sesso
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(['M', 'F'] as const).map((sex) => (
                      <button
                        key={sex}
                        type="button"
                        aria-pressed={genderInput === sex}
                        onClick={() => {
                          setGenderInput(sex);
                          tryComputeCfFromBirth(
                            form.cognome,
                            form.nome,
                            birthDateInput,
                            sex,
                            birthPlaceInput
                          );
                        }}
                        className={`py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                          genderInput === sex
                            ? 'bg-amber-500 border-amber-500 text-zinc-950'
                            : 'bg-[#171a21] border-[#2d3240] text-zinc-300 hover:border-zinc-500'
                        }`}
                      >
                        {sex}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="sm:col-span-6 relative">
                  <label
                    htmlFor={`f_${fieldScopeId}_8`}
                    className="block text-xs font-medium text-zinc-300 mb-1"
                  >
                    Luogo di nascita (Comune o Stato Estero)
                  </label>
                  <input
                    id={`f_${fieldScopeId}_8`}
                    name={fieldName('f8')}
                    type="text"
                    {...armNoSuggestInput('f8')}
                    value={birthPlaceInput}
                    onFocus={(e) => {
                      unlockedFieldsRef.current.add('f8');
                      if (e.currentTarget.readOnly) {
                        e.currentTarget.readOnly = false;
                      }
                      setShowComuneSuggestions(true);
                    }}
                    onBlur={() => {
                      setTimeout(() => setShowComuneSuggestions(false), 120);
                    }}
                    onChange={(e) => {
                      const val = e.target.value;
                      setBirthPlaceInput(val);
                      setShowComuneSuggestions(true);
                      if (resolveComune(val)) {
                        tryComputeCfFromBirth(
                          form.cognome,
                          form.nome,
                          birthDateInput,
                          genderInput,
                          val
                        );
                      }
                    }}
                    placeholder="Es. Crema (CR) o Stato Estero"
                    className="w-full px-3 py-2 bg-[#171a21] border border-[#2d3240] rounded-lg text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
                  />

                  {showComuneSuggestions && comuneSuggestions.length > 0 && (
                    <ul
                      role="listbox"
                      aria-label="Suggerimenti comuni e stati esteri"
                      className="absolute z-30 left-0 right-0 mt-1 max-h-52 overflow-y-auto bg-[#171a21] border border-[#2d3240] rounded-lg shadow-xl divide-y divide-[#272b36]"
                    >
                      {comuneSuggestions.map((item) => {
                        const display = formatComuneDisplay(item);
                        return (
                          <li key={`${item.cc}-${item.prov}-${item.nome}`}>
                            <button
                              type="button"
                              onMouseDown={(ev) => {
                                ev.preventDefault();
                                setBirthPlaceInput(display);
                                setShowComuneSuggestions(false);
                                tryComputeCfFromBirth(
                                  form.cognome,
                                  form.nome,
                                  birthDateInput,
                                  genderInput,
                                  display
                                );
                              }}
                              className="w-full px-3 py-2 text-left text-xs text-zinc-200 hover:bg-zinc-800 flex items-center justify-between gap-2 cursor-pointer"
                            >
                              <span className="truncate">{display}</span>
                              <span className="font-mono text-[11px] text-zinc-500 shrink-0">
                                {item.cc}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          );

          const toggleDiscipline = (kind: 'acsi' | 'coni', value: string) => {
            setForm((f) => {
              const key = kind === 'acsi' ? 'disciplineAcsi' : 'disciplineConi';
              const list = f[key] || [];
              const next = list.includes(value)
                ? list.filter((item) => item !== value)
                : [...list, value];
              return { ...f, [key]: next };
            });
          };

          const renderMultiDisciplineField = (
            kind: 'acsi' | 'coni',
            label: string,
            options: string[],
            selected: string[]
          ) => {
            const isOpen = openMultiDropdown === kind;
            return (
              <div className="relative">
                <div className="flex flex-wrap items-center gap-2 mb-1.5">
                  <span className="text-xs font-medium text-zinc-300">{label}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setForm((f) => ({
                        ...f,
                        [kind === 'acsi' ? 'disciplineAcsi' : 'disciplineConi']: [
                          ...options,
                        ],
                      }))
                    }
                    className="px-2 py-0.5 text-[11px] font-semibold text-white bg-sky-600 hover:bg-sky-500 rounded transition-colors cursor-pointer"
                  >
                    Seleziona Tutti
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setForm((f) => ({
                        ...f,
                        [kind === 'acsi' ? 'disciplineAcsi' : 'disciplineConi']: [],
                      }))
                    }
                    className="px-2 py-0.5 text-[11px] font-semibold text-white bg-sky-600 hover:bg-sky-500 rounded transition-colors cursor-pointer"
                  >
                    Deseleziona Tutti
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setOpenMultiDropdown(isOpen ? null : kind)}
                  aria-expanded={isOpen}
                  className="w-full px-3.5 py-2.5 bg-[#0e1015] border border-[#2d3240] hover:border-zinc-500 focus:border-amber-500 rounded-lg text-sm text-left flex items-center justify-between gap-2 transition-colors cursor-pointer focus:outline-none"
                >
                  <span
                    className={`truncate ${
                      selected.length > 0 ? 'text-zinc-100' : 'text-zinc-500'
                    }`}
                  >
                    {selected.length === 0
                      ? 'Seleziona una opzione'
                      : selected.length <= 2
                      ? selected.join(', ')
                      : `${selected.length} selezionate`}
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-zinc-400 shrink-0 transition-transform ${
                      isOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {isOpen && (
                  <div className="mt-1.5 p-2 bg-[#0e1015] border border-[#2d3240] rounded-lg space-y-1 max-h-52 overflow-y-auto">
                    {options.map((opt) => {
                      const checked = selected.includes(opt);
                      return (
                        <label
                          key={opt}
                          className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-md hover:bg-zinc-800/70 text-sm text-zinc-200 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleDiscipline(kind, opt)}
                            className="accent-sky-500 w-4 h-4 shrink-0"
                          />
                          <span>{opt}</span>
                        </label>
                      );
                    })}
                  </div>
                )}

                {selected.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {selected.map((item) => (
                      <span
                        key={item}
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-sky-200 bg-sky-500/15 border border-sky-500/30 rounded"
                      >
                        {item}
                        <button
                          type="button"
                          onClick={() => toggleDiscipline(kind, item)}
                          aria-label={`Rimuovi ${item}`}
                          className="hover:text-white cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          };

          return (
            <div role="form" aria-label="Modulo di tesseramento" className="space-y-5">
              {isAdmin ? (
                <>
                  {/* Admin ACSI Online Exact Verbatim Layout */}
                  <div className="space-y-4">
                    {/* 1. Tesserato senza codice fiscale italiano * */}
                    <fieldset className="space-y-1.5">
                      <legend className="text-xs font-medium text-zinc-300">
                        Tesserato senza codice fiscale italiano *
                      </legend>
                      <div className="flex items-center gap-6 text-sm text-zinc-200">
                        <label className="inline-flex items-center gap-2 min-h-[34px] cursor-pointer">
                          <input
                            type="radio"
                            name="senzaCfItaliano"
                            checked={form.senzaCfItaliano === true}
                            onChange={() => {
                              setForm((f) => ({ ...f, senzaCfItaliano: true }));
                              setErrors((prev) =>
                                prev.cf ? { ...prev, cf: undefined } : prev
                              );
                            }}
                            className="accent-sky-500 w-4 h-4 shrink-0"
                          />
                          Si
                        </label>
                        <label className="inline-flex items-center gap-2 min-h-[34px] cursor-pointer">
                          <input
                            type="radio"
                            name="senzaCfItaliano"
                            checked={form.senzaCfItaliano === false}
                            onChange={() =>
                              setForm((f) => ({ ...f, senzaCfItaliano: false }))
                            }
                            className="accent-sky-500 w-4 h-4 shrink-0"
                          />
                          No
                        </label>
                      </div>
                    </fieldset>

                    {/* 2. Tessera [Deseleziona] */}
                    <div>
                      <div className="flex items-center gap-2 mb-1.5">
                        <label
                          htmlFor={`f_${fieldScopeId}_acsi_tessera`}
                          className="text-xs font-medium text-zinc-300"
                        >
                          Tessera
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setForm((f) => ({ ...f, tipoTesseraAcsi: '' }))
                          }
                          className="px-2 py-0.5 text-[11px] font-semibold text-white bg-sky-600 hover:bg-sky-500 rounded transition-colors cursor-pointer"
                        >
                          Deseleziona
                        </button>
                      </div>
                      <select
                        id={`f_${fieldScopeId}_acsi_tessera`}
                        name={fieldName('acsi_tessera')}
                        value={form.tipoTesseraAcsi}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, tipoTesseraAcsi: e.target.value }))
                        }
                        className={`w-full px-3.5 py-2.5 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm focus:outline-none focus:border-amber-500 transition-colors ${
                          form.tipoTesseraAcsi ? 'text-zinc-100' : 'text-zinc-500'
                        }`}
                      >
                        <option value="">Seleziona una opzione</option>
                        {ACSI_TESSERA_OPTIONS.map((opt) => (
                          <option key={opt} value={opt} className="text-zinc-100">
                            {opt}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* 3. Cognome * */}
                    {cognomeField}

                    {/* 4. Nome * */}
                    {nomeField}

                    {/* 5. Persona con disabilità * */}
                    <fieldset className="space-y-1.5">
                      <legend className="text-xs font-medium text-zinc-300">
                        Persona con disabilità *
                      </legend>
                      <div className="flex items-center gap-6 text-sm text-zinc-200">
                        <label className="inline-flex items-center gap-2 min-h-[34px] cursor-pointer">
                          <input
                            type="radio"
                            name="personaConDisabilita"
                            checked={form.personaConDisabilita === true}
                            onChange={() =>
                              setForm((f) => ({ ...f, personaConDisabilita: true }))
                            }
                            className="accent-sky-500 w-4 h-4 shrink-0"
                          />
                          Si
                        </label>
                        <label className="inline-flex items-center gap-2 min-h-[34px] cursor-pointer">
                          <input
                            type="radio"
                            name="personaConDisabilita"
                            checked={form.personaConDisabilita === false}
                            onChange={() =>
                              setForm((f) => ({ ...f, personaConDisabilita: false }))
                            }
                            className="accent-sky-500 w-4 h-4 shrink-0"
                          />
                          No
                        </label>
                      </div>
                    </fieldset>

                    {/* 6. Codice Fiscale * + [Calcola] */}
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label
                          htmlFor={`f_${fieldScopeId}_3`}
                          className="block text-xs font-medium text-zinc-300"
                        >
                          {form.senzaCfItaliano
                            ? 'Codice Fiscale (opzionale / estero)'
                            : 'Codice Fiscale *'}
                        </label>
                        <span
                          className={`text-xs font-mono tabular-nums ${
                            isCfValid ? 'text-emerald-400' : 'text-zinc-500'
                          }`}
                        >
                          {cfCleaned.length}/
                          {form.senzaCfItaliano ? MAX_FOREIGN_CF_LENGTH : CF_LENGTH}
                        </span>
                      </div>
                      <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                        <input
                          id={`f_${fieldScopeId}_3`}
                          name={fieldName('f3')}
                          type="text"
                          inputMode="text"
                          autoCapitalize="characters"
                          {...armNoSuggestInput('f3')}
                          maxLength={
                            form.senzaCfItaliano ? MAX_FOREIGN_CF_LENGTH : 24
                          }
                          value={form.cf}
                          onBlur={() => {
                            setCfTouched(true);
                            const cleaned = form.senzaCfItaliano
                              ? form.cf
                                  .trim()
                                  .toUpperCase()
                                  .replace(/[^A-Z0-9-]/g, '')
                              : form.cf
                                  .trim()
                                  .toUpperCase()
                                  .replace(/[^A-Z0-9]/g, '');
                            setForm((f) => ({ ...f, cf: cleaned }));
                            if (!form.senzaCfItaliano) {
                              syncBirthFromCf(cleaned);
                            }
                          }}
                          onChange={(e) => {
                            const val = e.target.value;
                            cfAutoComputedRef.current = false;
                            setForm((f) => ({ ...f, cf: val }));
                            setErrors((prev) =>
                              prev.cf ? { ...prev, cf: undefined } : prev
                            );
                            if (!form.senzaCfItaliano) {
                              const cleaned = val
                                .trim()
                                .toUpperCase()
                                .replace(/[^A-Z0-9]/g, '');
                              if (cleaned.length === CF_LENGTH) {
                                syncBirthFromCf(cleaned);
                              }
                            }
                          }}
                          placeholder={
                            form.senzaCfItaliano
                              ? 'Codice identificativo estero (opzionale)'
                              : 'RSSMRA85M01D142I'
                          }
                          className={`flex-1 min-w-[180px] px-3.5 py-2.5 bg-[#0e1015] border rounded-lg text-sm font-mono uppercase text-zinc-100 placeholder:text-zinc-500 focus:outline-none transition-colors ${
                            errors.cf || liveCfError
                              ? 'border-red-500/70 focus:border-red-400'
                              : isCfValid
                              ? 'border-emerald-500/60 focus:border-emerald-400'
                              : 'border-[#2d3240] focus:border-amber-500'
                          }`}
                          required={!form.senzaCfItaliano}
                        />
                        <button
                          type="button"
                          onClick={() => setShowCfCalculator((v) => !v)}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[42px] px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                        >
                          <IdCard className="w-4 h-4" />
                          Calcola
                        </button>
                      </div>
                      {(errors.cf || liveCfError) && (
                        <p className="mt-1 text-xs text-red-400">
                          {errors.cf || liveCfError}
                        </p>
                      )}
                      {!errors.cf && !liveCfError && isCfValid && (
                        <p className="mt-1 text-xs text-emerald-400 flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            Codice Fiscale valido
                            {decodedFromCf
                              ? ` · ${decodedFromCf.dataNascita} · ${decodedFromCf.luogoNascita}`
                              : ''}
                          </span>
                        </p>
                      )}
                      {showCfCalculator && (
                        <div className="mt-3">{birthFieldsBlock}</div>
                      )}
                    </div>

                    {/* 7. E-mail */}
                    <div>
                      <label
                        htmlFor={`f_${fieldScopeId}_5`}
                        className="block text-xs font-medium text-zinc-300 mb-1.5"
                      >
                        E-mail
                      </label>
                      <input
                        id={`f_${fieldScopeId}_5`}
                        name={fieldName('f5')}
                        type="text"
                        inputMode="email"
                        autoCapitalize="none"
                        {...armNoSuggestInput('f5')}
                        maxLength={MAX_EMAIL_LENGTH}
                        value={form.email}
                        onChange={(e) => {
                          const val = e.target.value;
                          setForm((f) => ({ ...f, email: val }));
                          setErrors((prev) =>
                            prev.email ? { ...prev, email: undefined } : prev
                          );
                        }}
                        placeholder="nome@esempio.it"
                        className="w-full px-3.5 py-2.5 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
                      />
                      {errors.email && (
                        <p className="mt-1 text-xs text-red-400">{errors.email}</p>
                      )}
                    </div>

                    {/* 8. Cellulare */}
                    <div>
                      <label
                        htmlFor={`f_${fieldScopeId}_4`}
                        className="block text-xs font-medium text-zinc-300 mb-1.5"
                      >
                        Cellulare
                      </label>
                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <select
                          aria-label="Prefisso telefonico internazionale"
                          value={
                            ACSI_PHONE_PREFIX_OPTIONS.some(
                              (opt) => opt.code === phonePrefix
                            )
                              ? phonePrefix
                              : '+39'
                          }
                          onChange={(e) => {
                            const nextPrefix = e.target.value;
                            const { local } = splitPhonePrefix(form.telefono);
                            setPhonePrefix(nextPrefix);
                            setForm((f) => ({
                              ...f,
                              telefono: joinPhonePrefix(nextPrefix, local),
                            }));
                          }}
                          className="sm:w-44 px-3 py-2.5 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm text-zinc-200 focus:outline-none focus:border-amber-500 transition-colors shrink-0"
                        >
                          {ACSI_PHONE_PREFIX_OPTIONS.map((opt) => (
                            <option key={opt.code} value={opt.code}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <input
                          id={`f_${fieldScopeId}_4`}
                          name={fieldName('f4')}
                          type="text"
                          inputMode="tel"
                          {...armNoSuggestInput('f4')}
                          maxLength={MAX_PHONE_LENGTH - phonePrefix.length}
                          value={splitPhonePrefix(form.telefono).local}
                          onChange={(e) => {
                            const nextTel = joinPhonePrefix(
                              phonePrefix,
                              e.target.value
                            );
                            setForm((f) => ({ ...f, telefono: nextTel }));
                            setErrors((prev) =>
                              prev.telefono ? { ...prev, telefono: undefined } : prev
                            );
                          }}
                          onBlur={() => {
                            const normalizedTel = normalizePhoneNumber(
                              form.telefono
                            );
                            setForm((f) => ({ ...f, telefono: normalizedTel }));
                            setPhonePrefix(splitPhonePrefix(normalizedTel).prefix);
                          }}
                          placeholder="Numero di telefono"
                          className="w-full min-w-0 px-3.5 py-2.5 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
                        />
                      </div>
                      {errors.telefono && (
                        <p className="mt-1 text-xs text-red-400">{errors.telefono}</p>
                      )}
                    </div>

                    {/* 9. Data emissione certificato medico */}
                    <div>
                      <label
                        htmlFor={`f_${fieldScopeId}_cert_med`}
                        className="block text-xs font-medium text-zinc-300 mb-1.5"
                      >
                        Data emissione certificato medico
                      </label>
                      <div className="relative max-w-xs">
                        <input
                          id={`f_${fieldScopeId}_cert_med`}
                          name={fieldName('cert_med')}
                          type="text"
                          inputMode="numeric"
                          {...armNoSuggestInput('cert_med')}
                          maxLength={10}
                          value={form.dataCertificatoMedico}
                          onChange={(e) => {
                            const formatted = formatBirthDateAuto(
                              e.target.value,
                              form.dataCertificatoMedico
                            );
                            setForm((f) => ({
                              ...f,
                              dataCertificatoMedico: formatted,
                            }));
                          }}
                          placeholder="Seleziona una data"
                          className="w-full pl-3.5 pr-10 py-2.5 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm font-mono tabular-nums text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 transition-colors"
                        />
                        <div
                          title="Scegli data dal calendario"
                          className="absolute inset-y-0 right-0 w-9 flex items-center justify-center text-zinc-400 hover:text-amber-400 transition-colors"
                        >
                          <Calendar className="w-4 h-4 pointer-events-none" />
                          <input
                            type="date"
                            name={fieldName('cert_med_p')}
                            autoComplete="off"
                            aria-label="Scegli data emissione certificato medico dal calendario"
                            value={toIsoBirthDate(form.dataCertificatoMedico)}
                            onChange={(e) => {
                              const it = fromIsoBirthDate(e.target.value);
                              setForm((f) => ({
                                ...f,
                                dataCertificatoMedico: it,
                              }));
                            }}
                            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer [color-scheme:dark]"
                          />
                        </div>
                      </div>
                    </div>

                    {/* 10. Qualifica [Deseleziona] */}
                    <div>
                      <div className="flex items-center gap-2 mb-1.5">
                        <label
                          htmlFor={`f_${fieldScopeId}_acsi_qualifica`}
                          className="text-xs font-medium text-zinc-300"
                        >
                          Qualifica
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setForm((f) => ({ ...f, qualificaAcsi: '' }))
                          }
                          className="px-2 py-0.5 text-[11px] font-semibold text-white bg-sky-600 hover:bg-sky-500 rounded transition-colors cursor-pointer"
                        >
                          Deseleziona
                        </button>
                      </div>
                      <select
                        id={`f_${fieldScopeId}_acsi_qualifica`}
                        name={fieldName('acsi_qualifica')}
                        value={form.qualificaAcsi}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, qualificaAcsi: e.target.value }))
                        }
                        className={`w-full px-3.5 py-2.5 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm focus:outline-none focus:border-amber-500 transition-colors ${
                          form.qualificaAcsi ? 'text-zinc-100' : 'text-zinc-500'
                        }`}
                      >
                        <option value="">Seleziona una opzione</option>
                        {ACSI_QUALIFICA_OPTIONS.map((opt) => (
                          <option key={opt} value={opt} className="text-zinc-100">
                            {opt}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* 11. Discipline ACSI Praticate */}
                    {renderMultiDisciplineField(
                      'acsi',
                      'Discipline ACSI Praticate',
                      ACSI_DISCIPLINE_ACSI_OPTIONS,
                      form.disciplineAcsi
                    )}

                    {/* 12. Discipline CONI Praticate */}
                    {renderMultiDisciplineField(
                      'coni',
                      'Discipline CONI Praticate',
                      ACSI_DISCIPLINE_CONI_OPTIONS,
                      form.disciplineConi
                    )}

                    {/* 13. Assicurazione [Deseleziona] */}
                    <div>
                      <div className="flex items-center gap-2 mb-1.5">
                        <label
                          htmlFor={`f_${fieldScopeId}_acsi_assicurazione`}
                          className="text-xs font-medium text-zinc-300"
                        >
                          Assicurazione
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setForm((f) => ({ ...f, assicurazioneAcsi: '' }))
                          }
                          className="px-2 py-0.5 text-[11px] font-semibold text-white bg-sky-600 hover:bg-sky-500 rounded transition-colors cursor-pointer"
                        >
                          Deseleziona
                        </button>
                      </div>
                      <select
                        id={`f_${fieldScopeId}_acsi_assicurazione`}
                        name={fieldName('acsi_assicurazione')}
                        value={form.assicurazioneAcsi}
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            assicurazioneAcsi: e.target.value,
                          }))
                        }
                        className={`w-full px-3.5 py-2.5 bg-[#0e1015] border border-[#2d3240] rounded-lg text-sm focus:outline-none focus:border-amber-500 transition-colors ${
                          form.assicurazioneAcsi ? 'text-zinc-100' : 'text-zinc-500'
                        }`}
                      >
                        <option value="">Seleziona una opzione</option>
                        {ACSI_ASSICURAZIONE_OPTIONS.map((opt) => (
                          <option key={opt} value={opt} className="text-zinc-100">
                            {opt}
                          </option>
                        ))}
                      </select>
                    </div>

                    {dataRegField}
                  </div>

                  {/* 14. Verbatim ACSI GDPR declaration */}
                  <div className="pt-5 border-t border-[#272b36] space-y-4">
                    <div className="space-y-2">
                      <p className="text-sm font-semibold text-zinc-100 leading-relaxed">
                        Il sodalizio dichiara di aver fornito all&apos;interessato il modulo di tesseramento ad ACSI e la relativa informativa sul trattamento dei dati personali allegata al predetto modulo e che il tesserato, relativamente alle finalità ivi indicate ha:
                      </p>
                      <a
                        href={ACSI_PRIVACY_INFORMATIVA_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-amber-400 hover:text-amber-300 underline underline-offset-4 font-medium transition-colors"
                      >
                        <span>
                          Informativa sul trattamento dei dati personali ACSI (PDF)
                        </span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    </div>

                    <fieldset className="space-y-1.5">
                      <legend className="text-xs text-zinc-200 leading-relaxed">
                        prestato il consenso al trattamento dei propri dati personali per le finalità ivi indicate al punto 2.4 *
                      </legend>
                      <div className="flex items-center gap-6 text-sm text-zinc-200">
                        <label className="inline-flex items-center gap-2 min-h-[34px] cursor-pointer">
                          <input
                            type="radio"
                            name="consenso24"
                            value="Presto il consenso"
                            checked={form.consenso24 === 'Presto il consenso'}
                            onChange={() =>
                              setForm((f) => ({
                                ...f,
                                consenso24: 'Presto il consenso',
                              }))
                            }
                            className="accent-sky-500 w-4 h-4 shrink-0"
                          />
                          Si
                        </label>
                        <label className="inline-flex items-center gap-2 min-h-[34px] cursor-pointer">
                          <input
                            type="radio"
                            name="consenso24"
                            value="Non presto"
                            checked={form.consenso24 === 'Non presto'}
                            onChange={() =>
                              setForm((f) => ({ ...f, consenso24: 'Non presto' }))
                            }
                            className="accent-sky-500 w-4 h-4 shrink-0"
                          />
                          No
                        </label>
                      </div>
                      {errors.consenso24 && (
                        <p className="text-xs text-red-400">{errors.consenso24}</p>
                      )}
                    </fieldset>

                    <fieldset className="pt-3 border-t border-[#272b36]/70 space-y-1.5">
                      <legend className="text-xs text-zinc-200 leading-relaxed">
                        prestato il consenso al trattamento dei propri dati personali per le finalità ivi indicate al punto 2.5 *
                      </legend>
                      <div className="flex items-center gap-6 text-sm text-zinc-200">
                        <label className="inline-flex items-center gap-2 min-h-[34px] cursor-pointer">
                          <input
                            type="radio"
                            name="consenso25"
                            value="Presto il consenso"
                            checked={form.consenso25 === 'Presto il consenso'}
                            onChange={() =>
                              setForm((f) => ({
                                ...f,
                                consenso25: 'Presto il consenso',
                              }))
                            }
                            className="accent-sky-500 w-4 h-4 shrink-0"
                          />
                          Si
                        </label>
                        <label className="inline-flex items-center gap-2 min-h-[34px] cursor-pointer">
                          <input
                            type="radio"
                            name="consenso25"
                            value="Non presto"
                            checked={form.consenso25 === 'Non presto'}
                            onChange={() =>
                              setForm((f) => ({ ...f, consenso25: 'Non presto' }))
                            }
                            className="accent-sky-500 w-4 h-4 shrink-0"
                          />
                          No
                        </label>
                      </div>
                      {errors.consenso25 && (
                        <p className="text-xs text-red-400">{errors.consenso25}</p>
                      )}
                    </fieldset>

                    <fieldset className="pt-3 border-t border-[#272b36]/70 space-y-1.5">
                      <legend className="text-xs text-zinc-200 leading-relaxed">
                        autorizzato ACSI, a realizzare, per mezzo degli operatori incaricati dalla stessa Associazione, fotografie e riprese audio e video della propria immagine e ad utilizzarle per attività di marketing promo istituzionali, effettuate dalla Associazione e/o dai terzi, segnatamente partner e sponsor della medesima, su sito internet, social network e su qualsiasi mezzo di diffusione (es. giornali, e-mail). *
                      </legend>
                      <div className="flex items-center gap-6 text-sm text-zinc-200">
                        <label className="inline-flex items-center gap-2 min-h-[34px] cursor-pointer">
                          <input
                            type="radio"
                            name="autorizzazioneImmagine"
                            value="Autorizzo"
                            checked={form.autorizzazioneImmagine === 'Autorizzo'}
                            onChange={() =>
                              setForm((f) => ({
                                ...f,
                                autorizzazioneImmagine: 'Autorizzo',
                              }))
                            }
                            className="accent-sky-500 w-4 h-4 shrink-0"
                          />
                          Si
                        </label>
                        <label className="inline-flex items-center gap-2 min-h-[34px] cursor-pointer">
                          <input
                            type="radio"
                            name="autorizzazioneImmagine"
                            value="Non autorizzo"
                            checked={form.autorizzazioneImmagine === 'Non autorizzo'}
                            onChange={() =>
                              setForm((f) => ({
                                ...f,
                                autorizzazioneImmagine: 'Non autorizzo',
                              }))
                            }
                            className="accent-sky-500 w-4 h-4 shrink-0"
                          />
                          No
                        </label>
                      </div>
                      {errors.autorizzazioneImmagine && (
                        <p className="text-xs text-red-400">
                          {errors.autorizzazioneImmagine}
                        </p>
                      )}
                    </fieldset>
                  </div>
                </>
              ) : (
                <>
                  {/* Standard Member Form Layout (unchanged) */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {cognomeField}
                    {nomeField}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {cfField}
                    {telefonoField}
                  </div>
                  <div className="grid grid-cols-1 gap-4">
                    {emailField}
                  </div>
                  {birthFieldsBlock}

                  {/* GDPR consent controls separated by hairlines */}
                  <div className="pt-5 border-t border-[#272b36] space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                      <span>Consensi previsti dall&apos;informativa ACSI:</span>
                      <a
                        href={ACSI_PRIVACY_INFORMATIVA_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-amber-400 hover:text-amber-300 underline underline-offset-4 font-medium transition-colors"
                      >
                        <span>
                          Informativa sul trattamento dei dati personali ACSI (PDF)
                        </span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    </div>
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
                              setForm((f) => ({
                                ...f,
                                consenso24: 'Presto il consenso',
                              }))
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
                              setForm((f) => ({
                                ...f,
                                consenso25: 'Presto il consenso',
                              }))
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
                              setForm((f) => ({
                                ...f,
                                autorizzazioneImmagine: 'Autorizzo',
                              }))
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
                              setForm((f) => ({
                                ...f,
                                autorizzazioneImmagine: 'Non autorizzo',
                              }))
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
                </>
              )}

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
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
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
                <a
                  href={ACSI_PRIVACY_INFORMATIVA_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-amber-400 hover:text-amber-300 underline underline-offset-4 transition-colors"
                >
                  <span>Leggi informativa ACSI (PDF)</span>
                  <ExternalLink className="w-3 h-3 shrink-0" />
                </a>
              </div>
              {errors.accettoPrivacy && (
                <p className="mt-1 text-xs text-red-400">{errors.accettoPrivacy}</p>
              )}
            </div>
          </div>

          {editingSocio && isAdmin && (
            <div className="pt-5 border-t border-[#272b36] space-y-5">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-400">
                4. Stato Tessera ACSI e Libro Soci APS (RUNTS)
              </h3>
              <div className="flex flex-col gap-3">
                <label className="inline-flex items-start gap-3 py-1 cursor-pointer text-sm text-zinc-200">
                  <input
                    type="checkbox"
                    checked={form.tesseraFatta}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setForm((f) => ({
                        ...f,
                        tesseraFatta: checked,
                        ...(checked ? { tesseraInBozza: false } : {}),
                      }));
                    }}
                    className="mt-0.5 accent-amber-500 w-4 h-4 shrink-0"
                  />
                  <span>
                    <span className="font-medium text-zinc-100">Tessera fatta</span>
                    <span className="block text-xs text-zinc-400 mt-0.5">
                      Segna la tessera fisica/ACSI come emessa e pronta per il socio.
                    </span>
                  </span>
                </label>

                <label className="inline-flex items-start gap-3 py-1 cursor-pointer text-sm text-zinc-200">
                  <input
                    type="checkbox"
                    checked={form.tesseraInBozza}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setForm((f) => ({
                        ...f,
                        tesseraInBozza: checked,
                        ...(checked ? { tesseraFatta: false } : {}),
                      }));
                    }}
                    className="mt-0.5 accent-amber-500 w-4 h-4 shrink-0"
                  />
                  <span>
                    <span className="font-medium text-zinc-100">In bozza</span>
                    <span className="block text-xs text-zinc-400 mt-0.5">
                      Indica che il tesseramento su ACSI è ancora in bozza in attesa di emissione definitiva.
                    </span>
                  </span>
                </label>

                <label className="inline-flex items-start gap-3 py-1 cursor-pointer text-sm text-zinc-200">
                  <input
                    type="checkbox"
                    checked={form.tesseraAltraAssociazione}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        tesseraAltraAssociazione: e.target.checked,
                      }))
                    }
                    className="mt-0.5 accent-sky-500 w-4 h-4 shrink-0"
                  />
                  <span>
                    <span className="font-medium text-zinc-100">
                      Tessera altra associazione
                    </span>
                    <span className="block text-xs text-zinc-400 mt-0.5">
                      Indica se il socio possiede già una tessera rilasciata da un&apos;altra associazione.
                    </span>
                  </span>
                </label>
              </div>

              <div className="bg-[#0e1015] border border-[#272b36] rounded-lg p-4 space-y-4">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-400">
                    Dati Libro Soci APS (RUNTS)
                  </h3>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Campi riservati all&apos;Organo di Amministrazione per ammissione,
                    delibera e cessazione storica.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor={`f_${fieldScopeId}_9`}
                      className="block text-xs font-medium text-zinc-300 mb-1"
                    >
                      N. Progressivo
                    </label>
                    <input
                      id={`f_${fieldScopeId}_9`}
                      name={fieldName('f9')}
                      type="number"
                      autoComplete="one-time-code"
                      min={1}
                      max={1000000}
                      value={form.numeroProgressivo}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          numeroProgressivo: e.target.value,
                        }))
                      }
                      placeholder="1"
                      className="w-full px-3 py-2 bg-[#171a21] border border-[#2d3240] rounded-lg text-sm font-mono tabular-nums text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`f_${fieldScopeId}_9c`}
                      className="block text-xs font-medium text-zinc-300 mb-1"
                    >
                      Categoria socio
                    </label>
                    <select
                      id={`f_${fieldScopeId}_9c`}
                      name={fieldName('f9c')}
                      autoComplete="off"
                      value={form.categoriaSocio}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          categoriaSocio: e.target.value,
                        }))
                      }
                      className="w-full px-3 py-2 bg-[#171a21] border border-[#2d3240] rounded-lg text-sm text-zinc-100 focus:outline-none focus:border-amber-500"
                    >
                      <option value="Ordinario">Ordinario</option>
                      <option value="Fondatore">Fondatore</option>
                      <option value="Sostenitore">Sostenitore</option>
                      <option value="Volontario">Volontario</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor={`f_${fieldScopeId}_10`}
                      className="block text-xs font-medium text-zinc-300 mb-1"
                    >
                      Numero tessera
                    </label>
                    <input
                      id={`f_${fieldScopeId}_10`}
                      name={fieldName('f10')}
                      type="text"
                      autoComplete="one-time-code"
                      autoCorrect="off"
                      spellCheck={false}
                      data-lpignore="true"
                      maxLength={MAX_TESSERA_NUM_LENGTH}
                      value={form.numeroTessera}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, numeroTessera: e.target.value }))
                      }
                      placeholder="ACSI-2026-001"
                      className="w-full px-3 py-2 bg-[#171a21] border border-[#2d3240] rounded-lg text-sm font-mono text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor={`f_${fieldScopeId}_11`}
                      className="block text-xs font-medium text-zinc-300 mb-1"
                    >
                      Data ammissione (GG/MM/AAAA)
                    </label>
                    <input
                      id={`f_${fieldScopeId}_11`}
                      name={fieldName('f11')}
                      type="text"
                      autoComplete="one-time-code"
                      autoCorrect="off"
                      spellCheck={false}
                      data-lpignore="true"
                      maxLength={MAX_DATE_STR_LENGTH}
                      value={form.dataAmmissione}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          dataAmmissione: e.target.value,
                        }))
                      }
                      placeholder="30/11/2026"
                      className="w-full px-3 py-2 bg-[#171a21] border border-[#2d3240] rounded-lg text-sm font-mono tabular-nums text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`f_${fieldScopeId}_12`}
                      className="block text-xs font-medium text-zinc-300 mb-1"
                    >
                      Estremi delibera ammissione
                    </label>
                    <input
                      id={`f_${fieldScopeId}_12`}
                      name={fieldName('f12')}
                      type="text"
                      autoComplete="one-time-code"
                      autoCorrect="off"
                      spellCheck={false}
                      data-lpignore="true"
                      maxLength={MAX_DELIBERA_LENGTH}
                      value={form.estremiDelibera}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          estremiDelibera: e.target.value,
                        }))
                      }
                      placeholder="Verbale CD n. 4 del 30/11/2026"
                      className="w-full px-3 py-2 bg-[#171a21] border border-[#2d3240] rounded-lg text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#272b36]">
                  <div>
                    <label
                      htmlFor={`f_${fieldScopeId}_13`}
                      className="block text-xs font-medium text-zinc-300 mb-1"
                    >
                      Data cessazione (storico)
                    </label>
                    <input
                      id={`f_${fieldScopeId}_13`}
                      name={fieldName('f13')}
                      type="text"
                      autoComplete="one-time-code"
                      autoCorrect="off"
                      spellCheck={false}
                      data-lpignore="true"
                      maxLength={MAX_DATE_STR_LENGTH}
                      value={form.dataCessazione}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          dataCessazione: e.target.value,
                        }))
                      }
                      placeholder="GG/MM/AAAA (vuoto se attivo)"
                      className="w-full px-3 py-2 bg-[#171a21] border border-[#2d3240] rounded-lg text-sm font-mono tabular-nums text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`f_${fieldScopeId}_14`}
                      className="block text-xs font-medium text-zinc-300 mb-1"
                    >
                      Causa cessazione
                    </label>
                    <input
                      id={`f_${fieldScopeId}_14`}
                      name={fieldName('f14')}
                      type="text"
                      autoComplete="one-time-code"
                      autoCorrect="off"
                      spellCheck={false}
                      data-lpignore="true"
                      list="cause-cessazione-list"
                      maxLength={MAX_DELIBERA_LENGTH}
                      value={form.causaCessazione}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          causaCessazione: e.target.value,
                        }))
                      }
                      placeholder="Es. Dimissioni volontarie"
                      className="w-full px-3 py-2 bg-[#171a21] border border-[#2d3240] rounded-lg text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
                    />
                    <datalist id="cause-cessazione-list">
                      <option value="Dimissioni volontarie" />
                      <option value="Mancato rinnovo quota" />
                      <option value="Decadenza per morosità" />
                      <option value="Esclusione deliberata da CD/Assemblea" />
                      <option value="Decesso" />
                    </datalist>
                  </div>
                </div>
              </div>
            </div>
          )}

          {submitError && (
            <div
              role="alert"
              className="bg-red-500/10 border border-red-500/30 text-red-300 text-xs sm:text-sm rounded-lg px-4 py-3 whitespace-pre-wrap break-all"
            >
              {submitError}
            </div>
          )}

          <div className="pt-2">
            <button
              type="button"
              onClick={() => void handleSubmit()}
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
            </div>
          );
        })()}
      </section>

      {acsiSyncModalOpen && (
        <AcsiToolsModal
          initialTab="sync"
          currentMember={{
            cognome: form.cognome,
            nome: form.nome,
            cf: form.cf,
            email: form.email,
            telefono: form.telefono,
            dataNascita: birthDateInput || decodedFromCf?.dataNascita || '',
            luogoNascita: birthPlaceInput || decodedFromCf?.luogoNascita || '',
            sesso: genderInput || decodedFromCf?.sesso || '',
            senzaCfItaliano: form.senzaCfItaliano,
            tipoTesseraAcsi: form.tipoTesseraAcsi,
            personaConDisabilita: form.personaConDisabilita,
            dataCertificatoMedico: form.dataCertificatoMedico,
            qualificaAcsi: form.qualificaAcsi,
            disciplineAcsi: form.disciplineAcsi,
            disciplineConi: form.disciplineConi,
            assicurazioneAcsi: form.assicurazioneAcsi,
            consenso24: form.consenso24,
            consenso25: form.consenso25,
            autorizzazioneImmagine: form.autorizzazioneImmagine,
          }}
          onApplyToForm={applyAcsiDataToForm}
          onNotify={onNotify}
          onClose={() => setAcsiSyncModalOpen(false)}
        />
      )}
    </div>
  );
}
