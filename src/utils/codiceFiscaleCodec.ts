import { COMUNI } from 'codice-fiscale-js/src/lista-comuni.js';

export interface ComuneEntry {
  cc: string;
  prov: string;
  nome: string;
  active: boolean;
}

export interface DecodedCodiceFiscale {
  cf: string;
  day: number;
  month: number;
  year: number;
  dataNascita: string;
  sesso: 'M' | 'F';
  belfioreCode: string;
  comuneNome: string;
  provincia: string;
  luogoNascita: string;
}

export interface ComputeCodiceFiscaleInput {
  cognome: string;
  nome: string;
  dataNascita: string;
  sesso: 'M' | 'F' | '';
  luogoNascita: string;
}

export interface SocioBirthInfo {
  dataNascita: string;
  luogoNascita: string;
  sesso: 'M' | 'F' | '';
}

const MONTH_CODES = ['A', 'B', 'C', 'D', 'E', 'H', 'L', 'M', 'P', 'R', 'S', 'T'] as const;

const MONTH_DAYS: Record<number, number> = {
  1: 31,
  2: 29,
  3: 31,
  4: 30,
  5: 31,
  6: 30,
  7: 31,
  8: 31,
  9: 30,
  10: 31,
  11: 30,
  12: 31,
};

const OMOCODIA_TO_DIGIT: Record<string, string> = {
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

const NUMERIC_POSITIONS = [6, 7, 9, 10, 12, 13, 14] as const;

const CHECK_ODD: Record<string, number> = {
  '0': 1, '1': 0, '2': 5, '3': 7, '4': 9, '5': 13, '6': 15, '7': 17, '8': 19, '9': 21,
  A: 1, B: 0, C: 5, D: 7, E: 9, F: 13, G: 15, H: 17, I: 19, J: 21,
  K: 2, L: 4, M: 18, N: 20, O: 11, P: 3, Q: 6, R: 8, S: 12, T: 14,
  U: 16, V: 10, W: 22, X: 25, Y: 24, Z: 23,
};

const CHECK_EVEN: Record<string, number> = {
  '0': 0, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
  A: 0, B: 1, C: 2, D: 3, E: 4, F: 5, G: 6, H: 7, I: 8, J: 9,
  K: 10, L: 11, M: 12, N: 13, O: 14, P: 15, Q: 16, R: 17, S: 18, T: 19,
  U: 20, V: 21, W: 22, X: 23, Y: 24, Z: 25,
};

const CF_STRICT_REGEX =
  /^[A-Z]{6}[0-9LMNPQRSTUV]{2}[ABCDEHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]$/;

const comuniByCC = new Map<string, ComuneEntry>();
const comuniByNormalizedName = new Map<string, ComuneEntry[]>();
const allUniqueComuni: ComuneEntry[] = [];

function normalizeComuneText(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[ÀÁÂÃÄ]/g, "A'")
    .replace(/[ÈÉÊË]/g, "E'")
    .replace(/[ÌÍÎÏ]/g, "I'")
    .replace(/[ÒÓÔÕÖ]/g, "O'")
    .replace(/[ÙÚÛÜ]/g, "U'")
    .replace(/\s+/g, ' ');
}

function normalizeSearchText(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`]/g, '')
    .replace(/\s+/g, ' ');
}

const seenSearchKey = new Set<string>();
for (const item of COMUNI) {
  const [cc, prov, nome, activeFlag] = item;
  const entry: ComuneEntry = {
    cc,
    prov,
    nome,
    active: activeFlag === 1,
  };

  if (entry.active || !comuniByCC.has(cc)) {
    comuniByCC.set(cc, entry);
  }

  const normKey = normalizeSearchText(nome);
  const list = comuniByNormalizedName.get(normKey) ?? [];
  list.push(entry);
  comuniByNormalizedName.set(normKey, list);

  const uniqueKey = `${cc}|${prov}|${nome}`;
  if (!seenSearchKey.has(uniqueKey)) {
    seenSearchKey.add(uniqueKey);
    allUniqueComuni.push(entry);
  }
}

export function formatComuneDisplay(entry: ComuneEntry): string {
  return entry.prov ? `${entry.nome} (${entry.prov})` : entry.nome;
}

export function getComuneByBelfiore(code: string): ComuneEntry | null {
  return comuniByCC.get(code.trim().toUpperCase()) ?? null;
}

export function resolveComune(input: string): ComuneEntry | null {
  const raw = input.trim();
  if (!raw) return null;

  const upper = raw.toUpperCase();
  if (/^[A-Z]\d{3}$/.test(upper)) {
    return comuniByCC.get(upper) ?? null;
  }

  // Match pattern "COMUNE (PR)" or "COMUNE, PR"
  const provMatch = upper.match(/^(.+?)\s*(?:\(([A-Z]{2})\)|,\s*([A-Z]{2}))$/);
  const rawName = provMatch ? provMatch[1] : raw;
  const provFilter = provMatch ? (provMatch[2] || provMatch[3]) : undefined;

  const normQuery = normalizeSearchText(rawName);
  const candidates = comuniByNormalizedName.get(normQuery);
  if (candidates && candidates.length > 0) {
    if (provFilter) {
      const withProv = candidates.filter((c) => c.prov === provFilter);
      if (withProv.length > 0) {
        return withProv.find((c) => c.active) ?? withProv[0];
      }
    }
    const activeOnes = candidates.filter((c) => c.active);
    if (activeOnes.length === 1) return activeOnes[0];
    if (candidates.length === 1) return candidates[0];
    if (activeOnes.length > 0) return activeOnes[0];
    return candidates[0];
  }

  // Fallback with apostrophe normalization used by lista-comuni (e.g. FORLI')
  const altNorm = normalizeSearchText(normalizeComuneText(rawName));
  const altCandidates = comuniByNormalizedName.get(altNorm);
  if (altCandidates && altCandidates.length > 0) {
    if (provFilter) {
      const withProv = altCandidates.filter((c) => c.prov === provFilter);
      if (withProv.length > 0) {
        return withProv.find((c) => c.active) ?? withProv[0];
      }
    }
    return altCandidates.find((c) => c.active) ?? altCandidates[0];
  }

  return null;
}

export function searchComuni(query: string, limit = 12): ComuneEntry[] {
  const clean = normalizeSearchText(query.replace(/\([A-Za-z]{2}\)\s*$/, ''));
  if (clean.length < 2) return [];

  const exactMatches: ComuneEntry[] = [];
  const prefixMatches: ComuneEntry[] = [];
  const containsMatches: ComuneEntry[] = [];

  for (const entry of allUniqueComuni) {
    const norm = normalizeSearchText(entry.nome);
    if (norm === clean) {
      exactMatches.push(entry);
    } else if (norm.startsWith(clean)) {
      prefixMatches.push(entry);
    } else if (norm.includes(clean)) {
      containsMatches.push(entry);
    }
  }

  const sortActiveFirst = (a: ComuneEntry, b: ComuneEntry) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return a.nome.localeCompare(b.nome, 'it');
  };

  exactMatches.sort(sortActiveFirst);
  prefixMatches.sort(sortActiveFirst);
  containsMatches.sort(sortActiveFirst);

  return [...exactMatches, ...prefixMatches, ...containsMatches].slice(0, limit);
}

function getCheckChar(first15: string): string {
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    const ch = first15[i];
    sum += i % 2 === 0 ? (CHECK_ODD[ch] ?? 0) : (CHECK_EVEN[ch] ?? 0);
  }
  return String.fromCharCode(65 + (sum % 26));
}

function normalizeOriginalCf(cf: string): string {
  const chars = cf.split('');
  for (const pos of NUMERIC_POSITIONS) {
    const ch = chars[pos];
    if (OMOCODIA_TO_DIGIT[ch] !== undefined) {
      chars[pos] = OMOCODIA_TO_DIGIT[ch];
    }
  }
  return chars.join('');
}

function isValidCalendarDate(day: number, month: number, year: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  if (month === 2) {
    const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return day <= (isLeap ? 29 : 28);
  }
  return day <= (MONTH_DAYS[month] ?? 31);
}

export function decodeCodiceFiscale(rawCf: string): DecodedCodiceFiscale | null {
  const cf = rawCf.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cf.length !== 16 || !CF_STRICT_REGEX.test(cf)) return null;
  if (getCheckChar(cf.slice(0, 15)) !== cf[15]) return null;

  const base = normalizeOriginalCf(cf);
  const yearTwo = Number(base.slice(6, 8));
  const monthIdx = MONTH_CODES.indexOf(base[8] as (typeof MONTH_CODES)[number]);
  const rawDay = Number(base.slice(9, 11));
  if (Number.isNaN(yearTwo) || monthIdx < 0 || Number.isNaN(rawDay)) return null;

  const sesso: 'M' | 'F' = rawDay > 40 ? 'F' : 'M';
  const day = rawDay > 40 ? rawDay - 40 : rawDay;
  const month = monthIdx + 1;

  const currentYear = new Date().getFullYear();
  const year2000 = 2000 + yearTwo;
  const year = year2000 > currentYear ? 1900 + yearTwo : year2000;

  if (!isValidCalendarDate(day, month, year)) return null;

  const belfioreCode = base.slice(11, 15);
  const comune = getComuneByBelfiore(belfioreCode);

  const dd = String(day).padStart(2, '0');
  const mm = String(month).padStart(2, '0');

  return {
    cf,
    day,
    month,
    year,
    dataNascita: `${dd}/${mm}/${year}`,
    sesso,
    belfioreCode,
    comuneNome: comune?.nome ?? belfioreCode,
    provincia: comune?.prov ?? '',
    luogoNascita: comune ? formatComuneDisplay(comune) : belfioreCode,
  };
}

function sanitizeLetters(value: string): { consonants: string; vowels: string } {
  const clean = value
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z]/g, '');

  let consonants = '';
  let vowels = '';
  for (const ch of clean) {
    if ('AEIOU'.includes(ch)) {
      vowels += ch;
    } else {
      consonants += ch;
    }
  }
  return { consonants, vowels };
}

export function computeSurnameCode(cognome: string): string {
  const { consonants, vowels } = sanitizeLetters(cognome);
  return `${consonants}${vowels}XXX`.slice(0, 3);
}

export function computeNameCode(nome: string): string {
  const { consonants, vowels } = sanitizeLetters(nome);
  if (consonants.length >= 4) {
    return `${consonants[0]}${consonants[2]}${consonants[3]}`;
  }
  return `${consonants}${vowels}XXX`.slice(0, 3);
}

export function parseBirthDateItalian(rawDate: string): {
  day: number;
  month: number;
  year: number;
} | null {
  const clean = rawDate.trim();
  const itMatch = clean.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if (itMatch) {
    const day = Number(itMatch[1]);
    const month = Number(itMatch[2]);
    const year = Number(itMatch[3]);
    if (year >= 1900 && year <= new Date().getFullYear() && isValidCalendarDate(day, month, year)) {
      return { day, month, year };
    }
    return null;
  }

  const isoMatch = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (year >= 1900 && year <= new Date().getFullYear() && isValidCalendarDate(day, month, year)) {
      return { day, month, year };
    }
  }
  return null;
}

export function computeCodiceFiscale(
  input: ComputeCodiceFiscaleInput
): { cf: string; comune: ComuneEntry } | { error: string } {
  const cognome = input.cognome.trim();
  const nome = input.nome.trim();
  if (!cognome || !nome) {
    return { error: 'Inserisci prima Cognome e Nome.' };
  }

  const parsedDate = parseBirthDateItalian(input.dataNascita);
  if (!parsedDate) {
    return { error: 'Data di nascita non valida (usa GG/MM/AAAA).' };
  }

  if (input.sesso !== 'M' && input.sesso !== 'F') {
    return { error: 'Seleziona il sesso (M o F).' };
  }

  const comune = resolveComune(input.luogoNascita);
  if (!comune) {
    return {
      error:
        'Comune o Stato Estero di nascita non riconosciuto: selezionalo dai suggerimenti.',
    };
  }

  const sCode = computeSurnameCode(cognome);
  const nCode = computeNameCode(nome);
  const yCode = String(parsedDate.year).slice(-2);
  const mCode = MONTH_CODES[parsedDate.month - 1];
  const dayVal = input.sesso === 'F' ? parsedDate.day + 40 : parsedDate.day;
  const dCode = String(dayVal).padStart(2, '0');

  const first15 = `${sCode}${nCode}${yCode}${mCode}${dCode}${comune.cc}`;
  const cf = `${first15}${getCheckChar(first15)}`;
  return { cf, comune };
}

export function getSocioBirthInfo(socio: {
  cf?: string;
  dataNascita?: string;
  luogoNascita?: string;
}): SocioBirthInfo {
  const decoded = socio.cf ? decodeCodiceFiscale(socio.cf) : null;
  if (decoded) {
    return {
      dataNascita: decoded.dataNascita,
      luogoNascita: decoded.luogoNascita,
      sesso: decoded.sesso,
    };
  }
  return {
    dataNascita: socio.dataNascita || '',
    luogoNascita: socio.luogoNascita || '',
    sesso: '',
  };
}
