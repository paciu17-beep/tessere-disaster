import type { Timestamp } from 'firebase/firestore';
import type { Socio } from '../types';

export const MEMBERSHIP_VALIDITY_DAYS = 365;
export const MEMBER_WARNING_DAYS = 10;
export const ADMIN_EXPIRING_WINDOW_DAYS = 30;

export type MembershipExpiryStatus =
  | 'expired'
  | 'warning_10d'
  | 'expiring_30d'
  | 'valid'
  | 'unknown';

export interface MembershipExpiryInfo {
  registeredDate: Date | null;
  registeredFormatted: string;
  expiryDate: Date | null;
  expiryFormatted: string;
  daysRemaining: number | null;
  status: MembershipExpiryStatus;
  shortLabel: string;
}

const MS_PER_DAY = 86_400_000;

export function formatItalianDate(date: Date): string {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}/${month}/${year}`;
}

function buildValidLocalDate(year: number, monthIndex: number, day: number): Date | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(monthIndex) ||
    !Number.isInteger(day) ||
    year < 1990 ||
    year > 2150 ||
    monthIndex < 0 ||
    monthIndex > 11 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const d = new Date(year, monthIndex, day);
  if (
    d.getFullYear() !== year ||
    d.getMonth() !== monthIndex ||
    d.getDate() !== day
  ) {
    return null;
  }
  return d;
}

export function parseItalianDate(
  dateStr?: string,
  fallbackTimestamp?: Timestamp | null
): Date | null {
  const raw = (dateStr || '').trim();
  if (raw) {
    const dmy = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (dmy) {
      const day = Number(dmy[1]);
      const monthIndex = Number(dmy[2]) - 1;
      const year = Number(dmy[3]);
      const parsed = buildValidLocalDate(year, monthIndex, day);
      if (parsed) return parsed;
    }

    const ymd = raw.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
    if (ymd) {
      const year = Number(ymd[1]);
      const monthIndex = Number(ymd[2]) - 1;
      const day = Number(ymd[3]);
      const parsed = buildValidLocalDate(year, monthIndex, day);
      if (parsed) return parsed;
    }
  }

  if (fallbackTimestamp && typeof fallbackTimestamp.toDate === 'function') {
    const dt = fallbackTimestamp.toDate();
    if (!Number.isNaN(dt.getTime())) {
      return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
    }
  }

  return null;
}

function toUtcMidnightMs(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

export function formatDaysRemainingLabel(daysRemaining: number): string {
  if (daysRemaining < 0) {
    const overdue = Math.abs(daysRemaining);
    return overdue === 1 ? 'Scaduta da 1 giorno' : `Scaduta da ${overdue} giorni`;
  }
  if (daysRemaining === 0) {
    return 'Scade oggi';
  }
  if (daysRemaining === 1) {
    return 'Scade domani (1 giorno)';
  }
  return `Scade tra ${daysRemaining} giorni`;
}

export function getMembershipExpiryInfo(
  socio: Pick<Socio, 'data_registrazione' | 'createdAt'>,
  referenceDate: Date = new Date()
): MembershipExpiryInfo {
  const registeredDate = parseItalianDate(socio.data_registrazione, socio.createdAt);

  if (!registeredDate) {
    return {
      registeredDate: null,
      registeredFormatted: socio.data_registrazione || '—',
      expiryDate: null,
      expiryFormatted: '—',
      daysRemaining: null,
      status: 'unknown',
      shortLabel: 'Scadenza non disponibile',
    };
  }

  const expiryDate = new Date(
    registeredDate.getFullYear(),
    registeredDate.getMonth(),
    registeredDate.getDate() + MEMBERSHIP_VALIDITY_DAYS
  );

  const daysRemaining = Math.round(
    (toUtcMidnightMs(expiryDate) - toUtcMidnightMs(referenceDate)) / MS_PER_DAY
  );

  let status: MembershipExpiryStatus;
  if (daysRemaining < 0) {
    status = 'expired';
  } else if (daysRemaining <= MEMBER_WARNING_DAYS) {
    status = 'warning_10d';
  } else if (daysRemaining <= ADMIN_EXPIRING_WINDOW_DAYS) {
    status = 'expiring_30d';
  } else {
    status = 'valid';
  }

  return {
    registeredDate,
    registeredFormatted: formatItalianDate(registeredDate),
    expiryDate,
    expiryFormatted: formatItalianDate(expiryDate),
    daysRemaining,
    status,
    shortLabel: formatDaysRemainingLabel(daysRemaining),
  };
}
