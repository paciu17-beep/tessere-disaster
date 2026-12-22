import type {
  ConsensoValue,
  ImmagineValue,
  ImportedRowPreview,
  SocioFormState,
} from '../types';

// Synchronized verbatim with firebase-blueprint.json and firestore.rules
export const MAX_NAME_LENGTH = 80;
export const MAX_EMAIL_LENGTH = 160;
export const MAX_PHONE_LENGTH = 25;
export const MAX_DELIBERA_LENGTH = 120;
export const MAX_CATEGORY_LENGTH = 40;
export const MAX_TESSERA_NUM_LENGTH = 40;
export const MAX_DATE_STR_LENGTH = 20;
export const CF_LENGTH = 16;
export const MAX_FOREIGN_CF_LENGTH = 40;
export const MAX_ACSI_FIELD_LENGTH = 80;
export const MAX_ACSI_DISCIPLINES_COUNT = 30;
export const DEFAULT_ACSI_QUALIFICA = 'Socio Ordinario';
export const DEFAULT_ACSI_DISCIPLINE_ACSI: readonly string[] = [
  'Culturale Ricreativa',
];
export const DEFAULT_ACSI_ASSICURAZIONE = '101 - Culturale Ricreativa';

export const CF_REGEX =
  /^[A-Z]{6}[0-9LMNPQRSTUV]{2}[ABCDEHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]$/;
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const PHONE_REGEX = /^[+0-9\s()-]{6,25}$/;
export const SHARED_ACCESS_EMAIL = 'iscrittidisaster@gmail.com';

export function isNumericDraftCardNumber(value?: string): boolean {
  return /^\d+$/.test((value || '').trim());
}

export const ACSI_ISSUED_CARD_REGEX = /^[A-Za-z]+\d+$/;

export function isIssuedAcsiCardNumber(value?: string): boolean {
  return ACSI_ISSUED_CARD_REGEX.test((value || '').trim());
}

export function normalizePhoneNumber(raw?: string): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';

  // Keep explicit foreign international numbers (e.g. +41..., +44..., 0033...) untouched
  if (
    (trimmed.startsWith('+') && !trimmed.startsWith('+39')) ||
    (trimmed.startsWith('00') && !trimmed.startsWith('0039'))
  ) {
    return trimmed.slice(0, MAX_PHONE_LENGTH);
  }

  const hadPlusOr0039 = /^\s*(?:\+39|0039)\s*/i.test(trimmed);
  const rest = trimmed.replace(/^\s*(?:\+39|0039)\s*/i, '');
  let compact = rest.replace(/[\s\-().]/g, '');
  if (!compact) return '';

  // Keep non-numeric strings untouched so validation can report an invalid phone error
  if (!/^\d+$/.test(compact)) {
    return trimmed.slice(0, MAX_PHONE_LENGTH);
  }

  // Strip country code '39' written without '+' (e.g. ACSI '393335751240' -> '3335751240').
  // Require 11-12 digits for mobile so 10-digit local '393xxxxxxx' numbers stay intact.
  if (!hadPlusOr0039) {
    const mobileMatch = compact.match(/^39(3\d{8,9})$/);
    if (mobileMatch) {
      compact = mobileMatch[1];
    } else {
      const landlineMatch = compact.match(/^39(0\d{7,10})$/);
      if (landlineMatch) {
        compact = landlineMatch[1];
      }
    }
  }

  return `+39 ${compact}`.slice(0, MAX_PHONE_LENGTH);
}

const CF_OMOCODIA_MAP: Record<string, string> = {
  L: '0',
  M: '1',
  N: '2',
  P: '3',
  Q: '4',
  R: '5',
  S: '6',
  T: '7',
  U: '8',
  V: '9',
};

const CF_ODD_VALUES: Record<string, number> = {
  '0': 1, '1': 0, '2': 5, '3': 7, '4': 9, '5': 13, '6': 15, '7': 17, '8': 19, '9': 21,
  A: 1, B: 0, C: 5, D: 7, E: 9, F: 13, G: 15, H: 17, I: 19, J: 21,
  K: 2, L: 4, M: 18, N: 20, O: 11, P: 3, Q: 6, R: 8, S: 12, T: 14,
  U: 16, V: 10, W: 22, X: 25, Y: 24, Z: 23,
};

const CF_EVEN_VALUES: Record<string, number> = {
  '0': 0, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
  A: 0, B: 1, C: 2, D: 3, E: 4, F: 5, G: 6, H: 7, I: 8, J: 9,
  K: 10, L: 11, M: 12, N: 13, O: 14, P: 15, Q: 16, R: 17, S: 18, T: 19,
  U: 20, V: 21, W: 22, X: 23, Y: 24, Z: 25,
};

const CF_MONTH_MAX_DAYS: Record<string, number> = {
  A: 31, B: 29, C: 31, D: 30, E: 31, H: 30,
  L: 31, M: 31, P: 30, R: 31, S: 30, T: 31,
};

function decodeOmocodiaPair(pair: string): number {
  const d1 = CF_OMOCODIA_MAP[pair[0]] ?? pair[0];
  const d2 = CF_OMOCODIA_MAP[pair[1]] ?? pair[1];
  return Number(d1 + d2);
}

export function validateCodiceFiscale(rawCf: string): string | null {
  const cf = rawCf.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cf) {
    return 'Inserisci il Codice Fiscale.';
  }
  if (cf.length !== CF_LENGTH) {
    return `Il Codice Fiscale deve contenere esattamente 16 caratteri (attuali: ${cf.length}).`;
  }
  if (!CF_REGEX.test(cf)) {
    return 'Formato Codice Fiscale non valido (es. RSSMRA85M01D142I).';
  }

  const monthCode = cf[8];
  const rawDay = decodeOmocodiaPair(cf.slice(9, 11));
  const day = rawDay > 40 ? rawDay - 40 : rawDay;
  const maxDays = CF_MONTH_MAX_DAYS[monthCode] ?? 31;
  if (Number.isNaN(day) || day < 1 || day > maxDays) {
    return 'Giorno o mese di nascita non valido nel Codice Fiscale.';
  }

  let sum = 0;
  for (let i = 0; i < 15; i++) {
    const ch = cf[i];
    sum += i % 2 === 0 ? (CF_ODD_VALUES[ch] ?? 0) : (CF_EVEN_VALUES[ch] ?? 0);
  }
  const expectedControl = String.fromCharCode(65 + (sum % 26));
  if (cf[15] !== expectedControl) {
    return `Carattere di controllo finale non valido (atteso "${expectedControl}", trovato "${cf[15]}").`;
  }

  return null;
}

export interface ValidationErrors {
  cognome?: string;
  nome?: string;
  cf?: string;
  email?: string;
  telefono?: string;
  consenso24?: string;
  consenso25?: string;
  autorizzazioneImmagine?: string;
  accettoStatuto?: string;
  accettoPrivacy?: string;
}

export function normalizeSocioForm(form: SocioFormState): SocioFormState {
  const maxCf = form.senzaCfItaliano ? MAX_FOREIGN_CF_LENGTH : CF_LENGTH;
  const cleanedCf = form.senzaCfItaliano
    ? form.cf.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, maxCf)
    : form.cf.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CF_LENGTH);

  return {
    ...form,
    cognome: form.cognome.trim().toUpperCase().slice(0, MAX_NAME_LENGTH),
    nome: form.nome.trim().toUpperCase().slice(0, MAX_NAME_LENGTH),
    cf: cleanedCf,
    email: form.email.trim().toLowerCase().slice(0, MAX_EMAIL_LENGTH),
    telefono: normalizePhoneNumber(form.telefono),
    dataAmmissione: form.dataAmmissione.trim().slice(0, MAX_DATE_STR_LENGTH),
    estremiDelibera: form.estremiDelibera.trim().slice(0, MAX_DELIBERA_LENGTH),
    categoriaSocio: form.categoriaSocio.trim().slice(0, MAX_CATEGORY_LENGTH),
    numeroTessera: form.numeroTessera.trim().slice(0, MAX_TESSERA_NUM_LENGTH),
    dataCessazione: form.dataCessazione.trim().slice(0, MAX_DATE_STR_LENGTH),
    causaCessazione: form.causaCessazione.trim().slice(0, MAX_DELIBERA_LENGTH),
    senzaCfItaliano: Boolean(form.senzaCfItaliano),
    tipoTesseraAcsi: form.tipoTesseraAcsi.trim().slice(0, MAX_ACSI_FIELD_LENGTH),
    personaConDisabilita: Boolean(form.personaConDisabilita),
    dataCertificatoMedico: form.dataCertificatoMedico.trim().slice(0, MAX_DATE_STR_LENGTH),
    qualificaAcsi: form.qualificaAcsi.trim().slice(0, MAX_ACSI_FIELD_LENGTH),
    disciplineAcsi: Array.isArray(form.disciplineAcsi)
      ? form.disciplineAcsi
          .map((item) => item.trim().slice(0, MAX_ACSI_FIELD_LENGTH))
          .filter(Boolean)
          .slice(0, MAX_ACSI_DISCIPLINES_COUNT)
      : [],
    disciplineConi: Array.isArray(form.disciplineConi)
      ? form.disciplineConi
          .map((item) => item.trim().slice(0, MAX_ACSI_FIELD_LENGTH))
          .filter(Boolean)
          .slice(0, MAX_ACSI_DISCIPLINES_COUNT)
      : [],
    assicurazioneAcsi: form.assicurazioneAcsi.trim().slice(0, MAX_ACSI_FIELD_LENGTH),
  };
}

export function validateSocioForm(
  form: SocioFormState,
  options?: {
    allowEmptyPhone?: boolean;
    forbidSharedAccessEmail?: boolean;
    allowForeignOrEmptyCf?: boolean;
  }
): ValidationErrors {
  const n = normalizeSocioForm(form);
  const errors: ValidationErrors = {};

  if (!n.cognome) {
    errors.cognome = 'Inserisci il cognome.';
  } else if (n.cognome.length > MAX_NAME_LENGTH) {
    errors.cognome = `Massimo ${MAX_NAME_LENGTH} caratteri.`;
  }

  if (!n.nome) {
    errors.nome = 'Inserisci il nome.';
  } else if (n.nome.length > MAX_NAME_LENGTH) {
    errors.nome = `Massimo ${MAX_NAME_LENGTH} caratteri.`;
  }

  if (options?.allowForeignOrEmptyCf && n.senzaCfItaliano) {
    if (n.cf.length > MAX_FOREIGN_CF_LENGTH) {
      errors.cf = `Massimo ${MAX_FOREIGN_CF_LENGTH} caratteri.`;
    }
  } else {
    const cfError = validateCodiceFiscale(n.cf);
    if (cfError) {
      errors.cf = cfError;
    }
  }

  if (n.email && !EMAIL_REGEX.test(n.email)) {
    errors.email = 'Formato e-mail non valido.';
  } else if (
    options?.forbidSharedAccessEmail &&
    n.email === SHARED_ACCESS_EMAIL
  ) {
    errors.email =
      "L'e-mail iscrittidisaster@gmail.com serve solo per accedere: inserisci la tua e-mail personale o lascia vuoto.";
  }

  if (!n.telefono) {
    if (!options?.allowEmptyPhone) {
      errors.telefono = 'Inserisci un numero di cellulare.';
    }
  } else if (
    !PHONE_REGEX.test(n.telefono) ||
    n.telefono.replace(/^\+39\s*/, '').replace(/\D/g, '').length < 6
  ) {
    errors.telefono = 'Numero non valido (inserisci almeno 6 cifre).';
  }

  if (n.consenso24 !== 'Presto il consenso' && n.consenso24 !== 'Non presto') {
    errors.consenso24 = 'Seleziona una scelta per il consenso punto 2.4.';
  }

  if (n.consenso25 !== 'Presto il consenso' && n.consenso25 !== 'Non presto') {
    errors.consenso25 = 'Seleziona una scelta per il consenso punto 2.5.';
  }

  if (
    n.autorizzazioneImmagine !== 'Autorizzo' &&
    n.autorizzazioneImmagine !== 'Non autorizzo'
  ) {
    errors.autorizzazioneImmagine = 'Seleziona una scelta per uso immagine.';
  }

  if (!n.accettoStatuto) {
    errors.accettoStatuto = "È obbligatorio accettare lo Statuto dell'APS DIS_ASTER.";
  }

  if (!n.accettoPrivacy) {
    errors.accettoPrivacy = "È obbligatorio accettare l'Informativa sulla Privacy GDPR.";
  }

  return errors;
}

function normalizeHeaderKey(key: string): string {
  return key
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function findRawColumnValue(
  row: Record<string, unknown>,
  exactOrWordPatterns: string[],
  options?: { exactOnly?: boolean }
): unknown {
  const keys = Object.keys(row);
  // First pass: exact normalized header match
  for (const pat of exactOrWordPatterns) {
    const match = keys.find((k) => normalizeHeaderKey(k) === pat);
    if (
      match &&
      row[match] !== undefined &&
      row[match] !== null &&
      String(row[match]).trim() !== ''
    ) {
      return row[match];
    }
  }
  if (options?.exactOnly) return undefined;

  // Second pass: substring match on clean header words
  for (const pat of exactOrWordPatterns) {
    const match = keys.find((k) => normalizeHeaderKey(k).includes(pat));
    if (
      match &&
      row[match] !== undefined &&
      row[match] !== null &&
      String(row[match]).trim() !== ''
    ) {
      return row[match];
    }
  }
  return undefined;
}

function findColumnValue(
  row: Record<string, unknown>,
  exactOrWordPatterns: string[],
  options?: { exactOnly?: boolean }
): string {
  const val = findRawColumnValue(row, exactOrWordPatterns, options);
  if (val === undefined || val === null) return '';
  return String(val);
}

function formatDateUtcParts(year: number, month: number, day: number): string {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return '';
  }
  return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
}

function parseExcelDateCell(raw: unknown): string {
  if (raw === undefined || raw === null) return '';

  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return formatDateUtcParts(raw.getFullYear(), raw.getMonth() + 1, raw.getDate());
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 1 && raw <= 100000) {
    // Excel serial date (epoch 1899-12-30 accounts for Excel 1900 leap-year bug)
    const ms = Date.UTC(1899, 11, 30) + Math.floor(raw) * 86_400_000;
    const d = new Date(ms);
    return formatDateUtcParts(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }

  const text = String(raw).trim();
  if (!text || text === '-' || text === '—') return '';

  // Numeric string representing Excel serial date (e.g. "46057.908")
  if (/^\d{5}(?:\.\d+)?$/.test(text)) {
    const num = Number(text);
    if (num >= 20000 && num <= 90000) {
      const ms = Date.UTC(1899, 11, 30) + Math.floor(num) * 86_400_000;
      const d = new Date(ms);
      return formatDateUtcParts(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    }
  }

  // DD/MM/YYYY or D/M/YYYY or DD.MM.YYYY (with optional time, e.g. "04/02/2026 21:48:04")
  const itMatch = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?:\s+.*)?$/);
  if (itMatch) {
    const rawYear = Number(itMatch[3]);
    const fullYear = itMatch[3].length === 2 ? 2000 + rawYear : rawYear;
    return formatDateUtcParts(fullYear, Number(itMatch[2]), Number(itMatch[1]));
  }

  // YYYY-MM-DD (with optional ISO time)
  const isoMatch = text.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) {
    return formatDateUtcParts(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  }

  return '';
}

function cleanAcsiAnnotation(raw: string): string {
  return raw
    .replace(
      /\s*[-–]\s*no\s*(?:e?-?mail|cell(?:ulare)?|tel(?:efono)?)(?:\s+(?:no\s+)?(?:e?-?mail|cell(?:ulare)?|tel(?:efono)?))*\s*$/i,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function isPlaceholderMissingContact(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  return (
    !v ||
    v === '-' ||
    v === '—' ||
    v === 'n/d' ||
    v === 'nd' ||
    v === 'na' ||
    v === 'n/a' ||
    v === 'nessuno' ||
    v === 'no mail' ||
    v === 'no email' ||
    v === 'no cell' ||
    v === 'no tel' ||
    v === 'no telefono'
  );
}

function parseOptionalBooleanFlag(raw: string): boolean | undefined {
  const v = raw.trim().toLowerCase();
  if (!v) return undefined;
  if (v === 'si' || v === 'sì' || v === 'yes' || v === 'true' || v === '1' || v === 'x') {
    return true;
  }
  if (v === 'no' || v === 'false' || v === '0') {
    return false;
  }
  return undefined;
}

function parseConsenso(raw: string, fallback: ConsensoValue): ConsensoValue {
  const v = raw.trim().toLowerCase();
  if (!v) return fallback;
  if (v.includes('non') || v === 'no' || v === 'false' || v === '0') {
    return 'Non presto';
  }
  if (v.includes('presto') || v === 'si' || v === 'sì' || v === 'yes' || v === 'true' || v === '1') {
    return 'Presto il consenso';
  }
  return fallback;
}

function parseImmagine(raw: string, fallback: ImmagineValue): ImmagineValue {
  const v = raw.trim().toLowerCase();
  if (!v) return fallback;
  if (v.includes('non') || v === 'no' || v === 'false' || v === '0') {
    return 'Non autorizzo';
  }
  if (v.includes('autorizz') || v === 'si' || v === 'sì' || v === 'yes' || v === 'true' || v === '1') {
    return 'Autorizzo';
  }
  return fallback;
}

export function parseExcelRows(rawData: Record<string, unknown>[]): ImportedRowPreview[] {
  const nonEmptyEntries = rawData
    .map((row, idx) => ({ row, rowIndex: idx + 2 }))
    .filter(({ row }) =>
      Object.values(row).some(
        (v) => v !== undefined && v !== null && String(v).trim() !== ''
      )
    );

  return nonEmptyEntries.map(({ row, rowIndex }) => {
    const normalizedKeys = Object.keys(row).map(normalizeHeaderKey);
    const hasAcsiSignature =
      normalizedKeys.includes('taxcode') ||
      (normalizedKeys.includes('surname') && normalizedKeys.includes('name')) ||
      normalizedKeys.includes('idinsurance') ||
      normalizedKeys.includes('created at') ||
      normalizedKeys.includes('inseriti il') ||
      normalizedKeys.includes('inserito il') ||
      normalizedKeys.includes('valida dal') ||
      normalizedKeys.includes('valido dal');

    const rawCognome = findColumnValue(row, [
      'cognome',
      'last name',
      'lastname',
      'surname',
    ]);
    const rawNome = findColumnValue(row, [
      'nome',
      'first name',
      'firstname',
      'name',
    ]);
    const cognome = cleanAcsiAnnotation(rawCognome)
      .toUpperCase()
      .slice(0, MAX_NAME_LENGTH);
    const nome = cleanAcsiAnnotation(rawNome)
      .toUpperCase()
      .slice(0, MAX_NAME_LENGTH);

    const cf = findColumnValue(row, [
      'codice fiscale',
      'cf',
      'codicefiscale',
      'fiscal code',
      'taxcode',
      'tax code',
    ])
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, CF_LENGTH);

    const rawEmail = findColumnValue(row, [
      'email',
      'e-mail',
      'mail',
      'posta elettronica',
    ]).trim();
    const email = isPlaceholderMissingContact(rawEmail)
      ? ''
      : rawEmail.toLowerCase().slice(0, MAX_EMAIL_LENGTH);

    const rawTelefono = findColumnValue(row, [
      'cellulare',
      'telefono',
      'tel',
      'cell',
      'phone',
      'mobile',
    ]).trim();
    const telefono = isPlaceholderMissingContact(rawTelefono)
      ? ''
      : normalizePhoneNumber(rawTelefono);

    const rawProg = findColumnValue(row, [
      'n. progressivo',
      'numero progressivo',
      'progressivo',
      'n prog',
    ]).trim();
    const parsedProg = Number(rawProg);
    const numeroProgressivo =
      rawProg &&
      Number.isInteger(parsedProg) &&
      parsedProg >= 1 &&
      parsedProg <= 1_000_000
        ? parsedProg
        : undefined;

    const rawValidFrom = findRawColumnValue(row, [
      'valida dal',
      'valido dal',
      'validita dal',
      'data validita',
      'data inizio',
      'valid from',
      'validfrom',
      'validity start',
      'start date',
      'data emissione',
      'emissione',
    ]);
    const rawCreatedAt = findRawColumnValue(row, [
      'inseriti il',
      'inserito il',
      'data inserimento',
      'inserimento',
      'created at',
      'created_at',
      'inserted at',
      'inserted_at',
    ]);
    const rawRegDate = findRawColumnValue(row, [
      'data registrazione',
      'data_registrazione',
      'registrazione',
      'data tesseramento',
    ]);
    const validFromDate = parseExcelDateCell(rawValidFrom);
    const createdAtDate = parseExcelDateCell(rawCreatedAt);
    const regDate = parseExcelDateCell(rawRegDate);
    // Use "Valida dal" as primary validity/registration date (drives 365-day expiry),
    // falling back to "Data registrazione" or "Inseriti il" when "Valida dal" is empty.
    const dataRegistrazione = validFromDate || regDate || createdAtDate;

    const rawAmmDate = findRawColumnValue(row, [
      'data ammissione',
      'ammissione',
    ]);
    const dataAmmissione =
      parseExcelDateCell(rawAmmDate) || createdAtDate || dataRegistrazione;

    const estremiDelibera = findColumnValue(row, [
      'estremi delibera',
      'delibera',
      'verbale',
    ])
      .trim()
      .slice(0, MAX_DELIBERA_LENGTH);

    const categoriaSocio = findColumnValue(row, [
      'categoria socio',
      'categoria',
      'qualifica',
    ])
      .trim()
      .slice(0, MAX_CATEGORY_LENGTH);

    const explicitTessera = findColumnValue(row, [
      'n. tessera',
      'numero tessera',
      'tessera',
      'cardnumber',
      'card number',
    ]).trim();
    const acsiIdTessera = findColumnValue(row, ['id'], { exactOnly: true }).trim();
    const numeroTessera = (explicitTessera || acsiIdTessera).slice(
      0,
      MAX_TESSERA_NUM_LENGTH
    );

    const explicitTesseraFatta = parseOptionalBooleanFlag(
      findColumnValue(row, ['tessera fatta', 'tessera_fatta'])
    );
    const explicitTesseraInBozza = parseOptionalBooleanFlag(
      findColumnValue(row, ['in bozza', 'tessera in bozza', 'tessera_in_bozza'])
    );
    const isNumericDraft = isNumericDraftCardNumber(numeroTessera);
    const tesseraInBozza =
      explicitTesseraInBozza !== undefined
        ? explicitTesseraInBozza
        : explicitTesseraFatta === true
        ? false
        : hasAcsiSignature && isNumericDraft
        ? true
        : undefined;
    const tesseraFatta =
      explicitTesseraFatta !== undefined
        ? explicitTesseraFatta
        : hasAcsiSignature && Boolean(numeroTessera)
        ? !isNumericDraft
        : undefined;

    const quotaPagata = parseOptionalBooleanFlag(
      findColumnValue(row, ['quota pagata', 'quota_pagata'])
    );

    const dataCessazione = parseExcelDateCell(
      findRawColumnValue(row, ['data cessazione', 'cessazione'])
    ).slice(0, MAX_DATE_STR_LENGTH);
    const causaCessazione = findColumnValue(row, [
      'causa cessazione',
      'motivo cessazione',
    ])
      .trim()
      .slice(0, MAX_DELIBERA_LENGTH);

    const rawC24 = findColumnValue(row, ['consenso 2.4', 'consenso24', '2.4']);
    const rawC25 = findColumnValue(row, ['consenso 2.5', 'consenso25', '2.5']);
    const rawImg = findColumnValue(row, [
      'autorizzazione immagine',
      'immagine',
      'foto',
    ]);

    const consenso24 = parseConsenso(rawC24, 'Presto il consenso');
    const consenso25 = parseConsenso(rawC25, 'Presto il consenso');
    const autorizzazioneImmagine = parseImmagine(rawImg, 'Autorizzo');

    const errors: string[] = [];
    if (!cognome) errors.push('Cognome mancante');
    if (!nome) errors.push('Nome mancante');
    const cfErr = validateCodiceFiscale(cf);
    if (cfErr) {
      errors.push(cfErr);
    }
    if (email && !EMAIL_REGEX.test(email)) {
      errors.push('Email non valida');
    }
    if (telefono && !PHONE_REGEX.test(telefono)) {
      errors.push('Telefono non valido');
    }

    return {
      rowIndex,
      cognome,
      nome,
      cf,
      email,
      telefono,
      ...(dataRegistrazione ? { dataRegistrazione } : {}),
      ...(numeroProgressivo !== undefined ? { numeroProgressivo } : {}),
      ...(dataAmmissione ? { dataAmmissione } : {}),
      ...(estremiDelibera ? { estremiDelibera } : {}),
      ...(categoriaSocio ? { categoriaSocio } : {}),
      ...(numeroTessera ? { numeroTessera } : {}),
      ...(tesseraFatta !== undefined ? { tesseraFatta } : {}),
      ...(tesseraInBozza !== undefined ? { tesseraInBozza } : {}),
      ...(quotaPagata !== undefined ? { quotaPagata } : {}),
      ...(dataCessazione ? { dataCessazione } : {}),
      ...(causaCessazione ? { causaCessazione } : {}),
      sourceFormat: hasAcsiSignature ? 'acsi' : 'standard',
      consenso24,
      consenso25,
      autorizzazioneImmagine,
      valid: errors.length === 0,
      errors,
    };
  });
}
