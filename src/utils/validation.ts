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

export const CF_REGEX =
  /^[A-Z]{6}[0-9LMNPQRSTUV]{2}[ABCDEHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]$/;
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const PHONE_REGEX = /^[+0-9\s()-]{6,25}$/;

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
  return {
    ...form,
    cognome: form.cognome.trim().toUpperCase().slice(0, MAX_NAME_LENGTH),
    nome: form.nome.trim().toUpperCase().slice(0, MAX_NAME_LENGTH),
    cf: form.cf.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CF_LENGTH),
    email: form.email.trim().toLowerCase().slice(0, MAX_EMAIL_LENGTH),
    telefono: form.telefono.trim().slice(0, MAX_PHONE_LENGTH),
    dataAmmissione: form.dataAmmissione.trim().slice(0, MAX_DATE_STR_LENGTH),
    estremiDelibera: form.estremiDelibera.trim().slice(0, MAX_DELIBERA_LENGTH),
    categoriaSocio: form.categoriaSocio.trim().slice(0, MAX_CATEGORY_LENGTH),
    numeroTessera: form.numeroTessera.trim().slice(0, MAX_TESSERA_NUM_LENGTH),
    dataCessazione: form.dataCessazione.trim().slice(0, MAX_DATE_STR_LENGTH),
    causaCessazione: form.causaCessazione.trim().slice(0, MAX_DELIBERA_LENGTH),
  };
}

export function validateSocioForm(form: SocioFormState): ValidationErrors {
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

  const cfError = validateCodiceFiscale(n.cf);
  if (cfError) {
    errors.cf = cfError;
  }

  if (n.email && !EMAIL_REGEX.test(n.email)) {
    errors.email = 'Formato e-mail non valido.';
  }

  if (!n.telefono) {
    errors.telefono = 'Inserisci un numero di cellulare.';
  } else if (!PHONE_REGEX.test(n.telefono)) {
    errors.telefono = 'Numero non valido (6-25 caratteri: cifre, +, spazi, trattini).';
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

function findColumnValue(row: Record<string, unknown>, exactOrWordPatterns: string[]): string {
  const keys = Object.keys(row);
  // First pass: exact normalized header match
  for (const pat of exactOrWordPatterns) {
    const match = keys.find(
      (k) => k.trim().toLowerCase().replace(/[_-]+/g, ' ') === pat
    );
    if (match && row[match] !== undefined && row[match] !== null) {
      return String(row[match]);
    }
  }
  // Second pass: substring match on clean header words
  for (const pat of exactOrWordPatterns) {
    const match = keys.find((k) =>
      k.trim().toLowerCase().replace(/[_-]+/g, ' ').includes(pat)
    );
    if (match && row[match] !== undefined && row[match] !== null) {
      return String(row[match]);
    }
  }
  return '';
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
  return rawData.map((row, idx) => {
    const cognome = findColumnValue(row, ['cognome', 'last name', 'lastname', 'surname'])
      .trim()
      .toUpperCase()
      .slice(0, MAX_NAME_LENGTH);
    const nome = findColumnValue(row, ['nome', 'first name', 'firstname', 'name'])
      .trim()
      .toUpperCase()
      .slice(0, MAX_NAME_LENGTH);
    const cf = findColumnValue(row, ['codice fiscale', 'cf', 'codicefiscale', 'fiscal code'])
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, CF_LENGTH);
    const email = findColumnValue(row, ['email', 'e-mail', 'mail', 'posta elettronica'])
      .trim()
      .toLowerCase()
      .slice(0, MAX_EMAIL_LENGTH);
    const telefono = findColumnValue(row, ['cellulare', 'telefono', 'tel', 'cell', 'phone', 'mobile'])
      .trim()
      .slice(0, MAX_PHONE_LENGTH);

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

    const dataAmmissione = findColumnValue(row, ['data ammissione', 'ammissione'])
      .trim()
      .slice(0, MAX_DATE_STR_LENGTH);
    const estremiDelibera = findColumnValue(row, ['estremi delibera', 'delibera', 'verbale'])
      .trim()
      .slice(0, MAX_DELIBERA_LENGTH);
    const categoriaSocio = findColumnValue(row, ['categoria socio', 'categoria', 'qualifica'])
      .trim()
      .slice(0, MAX_CATEGORY_LENGTH);
    const numeroTessera = findColumnValue(row, ['n. tessera', 'numero tessera', 'tessera'])
      .trim()
      .slice(0, MAX_TESSERA_NUM_LENGTH);
    const dataCessazione = findColumnValue(row, ['data cessazione', 'cessazione'])
      .trim()
      .slice(0, MAX_DATE_STR_LENGTH);
    const causaCessazione = findColumnValue(row, ['causa cessazione', 'motivo cessazione'])
      .trim()
      .slice(0, MAX_DELIBERA_LENGTH);

    const rawC24 = findColumnValue(row, ['consenso 2.4', 'consenso24', '2.4']);
    const rawC25 = findColumnValue(row, ['consenso 2.5', 'consenso25', '2.5']);
    const rawImg = findColumnValue(row, ['autorizzazione immagine', 'immagine', 'foto']);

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
    if (!telefono || !PHONE_REGEX.test(telefono)) {
      errors.push('Telefono mancante o non valido');
    }

    return {
      rowIndex: idx + 2,
      cognome,
      nome,
      cf,
      email,
      telefono,
      ...(numeroProgressivo !== undefined ? { numeroProgressivo } : {}),
      ...(dataAmmissione ? { dataAmmissione } : {}),
      ...(estremiDelibera ? { estremiDelibera } : {}),
      ...(categoriaSocio ? { categoriaSocio } : {}),
      ...(numeroTessera ? { numeroTessera } : {}),
      ...(dataCessazione ? { dataCessazione } : {}),
      ...(causaCessazione ? { causaCessazione } : {}),
      consenso24,
      consenso25,
      autorizzazioneImmagine,
      valid: errors.length === 0,
      errors,
    };
  });
}
