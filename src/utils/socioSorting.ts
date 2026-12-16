import type { Socio } from '../types';
import { getSocioBirthInfo } from './codiceFiscaleCodec';
import {
  getMembershipExpiryInfo,
  parseItalianDate,
  type MembershipExpiryInfo,
} from './membershipExpiry';

export type SocioSortMode =
  | 'default'
  | 'alpha_asc'
  | 'alpha_desc'
  | 'prog_asc'
  | 'prog_desc'
  | 'date_desc'
  | 'date_asc'
  | 'expiry_asc'
  | 'expiry_desc'
  | 'ammissione_desc'
  | 'ammissione_asc'
  | 'birth_asc'
  | 'birth_desc'
  | 'contacts_asc'
  | 'contacts_desc'
  | 'category_asc'
  | 'status';

export const LINEUP_SORT_OPTIONS: Array<{ value: SocioSortMode; label: string }> = [
  { value: 'default', label: 'Ordine scheda (automatico)' },
  { value: 'alpha_asc', label: 'Alfabetico (A → Z)' },
  { value: 'alpha_desc', label: 'Alfabetico (Z → A)' },
  { value: 'prog_asc', label: 'N. Progressivo (1 → N)' },
  { value: 'prog_desc', label: 'N. Progressivo (N → 1)' },
  { value: 'date_desc', label: 'Data tessera (più recenti)' },
  { value: 'date_asc', label: 'Data tessera (meno recenti)' },
  { value: 'expiry_asc', label: 'Scadenza (prima in scadenza)' },
  { value: 'expiry_desc', label: 'Scadenza (più lontane)' },
  { value: 'ammissione_desc', label: 'Ammissione (più recenti)' },
  { value: 'ammissione_asc', label: 'Ammissione (meno recenti)' },
  { value: 'birth_asc', label: 'Data nascita (più anziani)' },
  { value: 'birth_desc', label: 'Data nascita (più giovani)' },
  { value: 'contacts_asc', label: 'Contatti / Email (A → Z)' },
  { value: 'status', label: 'Stato (da fare / da incassare)' },
];

export const LIBRO_SORT_OPTIONS: Array<{ value: SocioSortMode; label: string }> = [
  { value: 'default', label: 'Ordine Libro Soci (1 → N)' },
  { value: 'prog_desc', label: 'N. Progressivo (N → 1)' },
  { value: 'alpha_asc', label: 'Alfabetico (A → Z)' },
  { value: 'alpha_desc', label: 'Alfabetico (Z → A)' },
  { value: 'ammissione_desc', label: 'Data ammissione (più recenti)' },
  { value: 'ammissione_asc', label: 'Data ammissione (meno recenti)' },
  { value: 'expiry_asc', label: 'Scadenza (prima in scadenza)' },
  { value: 'expiry_desc', label: 'Scadenza (più lontane)' },
  { value: 'birth_asc', label: 'Data nascita (più anziani)' },
  { value: 'birth_desc', label: 'Data nascita (più giovani)' },
  { value: 'category_asc', label: 'Categoria / Tessera (A → Z)' },
  { value: 'contacts_asc', label: 'Contatti / Email (A → Z)' },
  { value: 'status', label: 'Stato quota (da incassare prima)' },
];

function parseAnyItalianDateMs(dateStr?: string): number | null {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  let day: number;
  let month: number;
  let year: number;
  if (isoMatch) {
    year = Number(isoMatch[1]);
    month = Number(isoMatch[2]);
    day = Number(isoMatch[3]);
  } else {
    const match = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (!match) return null;
    day = Number(match[1]);
    month = Number(match[2]);
    year = Number(match[3]);
  }
  if (
    !Number.isInteger(day) ||
    !Number.isInteger(month) ||
    !Number.isInteger(year) ||
    year < 1900 ||
    year > 2150 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const d = new Date(year, month - 1, day);
  if (
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    return null;
  }
  return d.getTime();
}

function compareAlpha(a: Socio, b: Socio): number {
  const c = (a.cognome || '').localeCompare(b.cognome || '', 'it', {
    sensitivity: 'base',
  });
  if (c !== 0) return c;
  const n = (a.nome || '').localeCompare(b.nome || '', 'it', {
    sensitivity: 'base',
  });
  if (n !== 0) return n;
  return (a.cf || '').localeCompare(b.cf || '', 'it', { sensitivity: 'base' });
}

function getProg(s: Socio): number | null {
  return typeof s.numeroProgressivo === 'number' &&
    Number.isInteger(s.numeroProgressivo) &&
    s.numeroProgressivo >= 1
    ? s.numeroProgressivo
    : null;
}

function compareNullableNumbers(
  a: number | null,
  b: number | null,
  dir: 'asc' | 'desc'
): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1; // Keep missing values at the bottom
  if (b === null) return -1;
  return dir === 'asc' ? a - b : b - a;
}

export function getSocioImmissioneMs(s: Socio): number | null {
  return (
    parseAnyItalianDateMs(s.dataAmmissione) ??
    parseAnyItalianDateMs(s.data_registrazione) ??
    (typeof s.createdAt?.toMillis === 'function' ? s.createdAt.toMillis() : null)
  );
}

export function compareSociByImmissione(a: Socio, b: Socio): number {
  const primaryDiff = compareNullableNumbers(
    getSocioImmissioneMs(a),
    getSocioImmissioneMs(b),
    'asc'
  );
  if (primaryDiff !== 0) return primaryDiff;

  const regDiff = compareNullableNumbers(
    parseAnyItalianDateMs(a.data_registrazione),
    parseAnyItalianDateMs(b.data_registrazione),
    'asc'
  );
  if (regDiff !== 0) return regDiff;

  const createdDiff = compareNullableNumbers(
    typeof a.createdAt?.toMillis === 'function' ? a.createdAt.toMillis() : null,
    typeof b.createdAt?.toMillis === 'function' ? b.createdAt.toMillis() : null,
    'asc'
  );
  if (createdDiff !== 0) return createdDiff;

  return compareAlpha(a, b);
}

export function sortSociList(
  list: Socio[],
  mode: SocioSortMode,
  expiryById?: Map<string, MembershipExpiryInfo>
): Socio[] {
  if (mode === 'default') return list;

  const getExpiry = (s: Socio): MembershipExpiryInfo =>
    expiryById?.get(s.id) ?? getMembershipExpiryInfo(s);

  return [...list].sort((a, b) => {
    switch (mode) {
      case 'alpha_asc':
        return compareAlpha(a, b);
      case 'alpha_desc':
        return compareAlpha(b, a);
      case 'prog_asc': {
        const diff = compareNullableNumbers(getProg(a), getProg(b), 'asc');
        return diff !== 0 ? diff : compareAlpha(a, b);
      }
      case 'prog_desc': {
        const diff = compareNullableNumbers(getProg(a), getProg(b), 'desc');
        return diff !== 0 ? diff : compareAlpha(a, b);
      }
      case 'date_desc': {
        const da = parseItalianDate(a.data_registrazione, a.createdAt)?.getTime() ?? null;
        const db = parseItalianDate(b.data_registrazione, b.createdAt)?.getTime() ?? null;
        const diff = compareNullableNumbers(da, db, 'desc');
        return diff !== 0 ? diff : compareAlpha(a, b);
      }
      case 'date_asc': {
        const da = parseItalianDate(a.data_registrazione, a.createdAt)?.getTime() ?? null;
        const db = parseItalianDate(b.data_registrazione, b.createdAt)?.getTime() ?? null;
        const diff = compareNullableNumbers(da, db, 'asc');
        return diff !== 0 ? diff : compareAlpha(a, b);
      }
      case 'expiry_asc': {
        const ea = getExpiry(a).daysRemaining;
        const eb = getExpiry(b).daysRemaining;
        const diff = compareNullableNumbers(ea, eb, 'asc');
        return diff !== 0 ? diff : compareAlpha(a, b);
      }
      case 'expiry_desc': {
        const ea = getExpiry(a).daysRemaining;
        const eb = getExpiry(b).daysRemaining;
        const diff = compareNullableNumbers(ea, eb, 'desc');
        return diff !== 0 ? diff : compareAlpha(a, b);
      }
      case 'ammissione_desc': {
        const da = parseAnyItalianDateMs(a.dataAmmissione || a.data_registrazione);
        const db = parseAnyItalianDateMs(b.dataAmmissione || b.data_registrazione);
        const diff = compareNullableNumbers(da, db, 'desc');
        return diff !== 0 ? diff : compareAlpha(a, b);
      }
      case 'ammissione_asc': {
        const da = parseAnyItalianDateMs(a.dataAmmissione || a.data_registrazione);
        const db = parseAnyItalianDateMs(b.dataAmmissione || b.data_registrazione);
        const diff = compareNullableNumbers(da, db, 'asc');
        return diff !== 0 ? diff : compareAlpha(a, b);
      }
      case 'birth_asc': {
        const ba = parseAnyItalianDateMs(getSocioBirthInfo(a).dataNascita);
        const bb = parseAnyItalianDateMs(getSocioBirthInfo(b).dataNascita);
        const diff = compareNullableNumbers(ba, bb, 'asc');
        return diff !== 0 ? diff : compareAlpha(a, b);
      }
      case 'birth_desc': {
        const ba = parseAnyItalianDateMs(getSocioBirthInfo(a).dataNascita);
        const bb = parseAnyItalianDateMs(getSocioBirthInfo(b).dataNascita);
        const diff = compareNullableNumbers(ba, bb, 'desc');
        return diff !== 0 ? diff : compareAlpha(a, b);
      }
      case 'contacts_asc':
      case 'contacts_desc': {
        const ca = (a.email || a.telefono || '').trim();
        const cb = (b.email || b.telefono || '').trim();
        if (!ca && !cb) return compareAlpha(a, b);
        if (!ca) return 1;
        if (!cb) return -1;
        const diff = ca.localeCompare(cb, 'it', { sensitivity: 'base' });
        if (diff !== 0) return mode === 'contacts_asc' ? diff : -diff;
        return compareAlpha(a, b);
      }
      case 'category_asc': {
        const ca = (a.categoriaSocio || 'Ordinario').trim();
        const cb = (b.categoriaSocio || 'Ordinario').trim();
        const diff = ca.localeCompare(cb, 'it', { sensitivity: 'base' });
        if (diff !== 0) return diff;
        const ta = (a.numeroTessera || '').trim();
        const tb = (b.numeroTessera || '').trim();
        if (!ta && tb) return 1;
        if (ta && !tb) return -1;
        const tDiff = ta.localeCompare(tb, 'it', { numeric: true, sensitivity: 'base' });
        return tDiff !== 0 ? tDiff : compareAlpha(a, b);
      }
      case 'status': {
        const rank = (s: Socio): number => {
          const cessato = Boolean(s.dataCessazione?.trim() || s.causaCessazione?.trim());
          if (cessato) return 4;
          if (!s.tesseraFatta && !s.quotaPagata) return 0;
          if (!s.tesseraFatta) return 1;
          if (!s.quotaPagata) return 2;
          return 3;
        };
        const diff = rank(a) - rank(b);
        return diff !== 0 ? diff : compareAlpha(a, b);
      }
      default:
        return 0;
    }
  });
}
