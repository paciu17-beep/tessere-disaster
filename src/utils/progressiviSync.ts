import { deleteField, doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { Socio } from '../types';
import { compareSociByImmissione } from './socioSorting';
import { isIssuedAcsiCardNumber } from './validation';

const FIRESTORE_BATCH_CHUNK = 400;

export function hasValidProgressivo(s: Socio): boolean {
  return (
    typeof s.numeroProgressivo === 'number' &&
    Number.isInteger(s.numeroProgressivo) &&
    s.numeroProgressivo >= 1
  );
}

export function isEligibleForLibroSoci(s: Socio): boolean {
  return isIssuedAcsiCardNumber(s.numeroTessera);
}

export function isInLibroSoci(s: Socio): boolean {
  return hasValidProgressivo(s) && isEligibleForLibroSoci(s);
}

export function needsInvalidProgressivoRemoval(s: Socio): boolean {
  return hasValidProgressivo(s) && !isEligibleForLibroSoci(s);
}

export interface ProgressiviReorderPreviewItem {
  socio: Socio;
  nextProg: number;
  dateLabel: string;
}

export function buildProgressiviOrderPlan(
  allSoci: Socio[],
  includeUnnumbered: boolean
): ProgressiviReorderPreviewItem[] {
  const eligible = allSoci.filter(isEligibleForLibroSoci);
  const targets = includeUnnumbered
    ? eligible
    : eligible.filter(hasValidProgressivo);

  const sorted = [...targets].sort(compareSociByImmissione);
  return sorted.map((socio, index) => ({
    socio,
    nextProg: index + 1,
    dateLabel: socio.dataAmmissione || socio.data_registrazione || '—',
  }));
}

export async function removeInvalidProgressiviFromLibroSoci(
  allSoci: Socio[]
): Promise<{ cleared: number; clearedIds: Set<string> }> {
  const toClear = allSoci.filter(needsInvalidProgressivoRemoval);
  const clearedIds = new Set<string>();
  if (toClear.length === 0) {
    return { cleared: 0, clearedIds };
  }

  for (let i = 0; i < toClear.length; i += FIRESTORE_BATCH_CHUNK) {
    const chunk = toClear.slice(i, i + FIRESTORE_BATCH_CHUNK);
    const batch = writeBatch(db);
    for (const s of chunk) {
      clearedIds.add(s.id);
      batch.update(doc(db, 'soci', s.id), {
        numeroProgressivo: deleteField(),
        updatedAt: serverTimestamp(),
      });
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'soci');
    }
  }

  return { cleared: toClear.length, clearedIds };
}

export async function assignMissingProgressiviByImmissione(
  allSoci: Socio[]
): Promise<{
  assigned: number;
  cleared: number;
  assignedMap: Map<string, number>;
  clearedIds: Set<string>;
}> {
  const { cleared, clearedIds } = await removeInvalidProgressiviFromLibroSoci(
    allSoci
  );
  const eligible = allSoci.filter(isEligibleForLibroSoci);
  const unnumbered = eligible.filter((s) => !hasValidProgressivo(s));
  const assignedMap = new Map<string, number>();
  if (unnumbered.length === 0) {
    return { assigned: 0, cleared, assignedMap, clearedIds };
  }

  let nextProg =
    eligible.reduce(
      (max, s) =>
        hasValidProgressivo(s) && (s.numeroProgressivo as number) > max
          ? (s.numeroProgressivo as number)
          : max,
      0
    ) + 1;

  const sorted = [...unnumbered].sort(compareSociByImmissione);
  for (let i = 0; i < sorted.length; i += FIRESTORE_BATCH_CHUNK) {
    const chunk = sorted.slice(i, i + FIRESTORE_BATCH_CHUNK);
    const batch = writeBatch(db);
    for (const s of chunk) {
      const prog = nextProg++;
      assignedMap.set(s.id, prog);
      batch.update(doc(db, 'soci', s.id), {
        numeroProgressivo: prog,
        updatedAt: serverTimestamp(),
      });
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'soci');
    }
  }

  return { assigned: sorted.length, cleared, assignedMap, clearedIds };
}

export async function reorderProgressiviByImmissione(
  allSoci: Socio[],
  includeUnnumbered: boolean
): Promise<{
  total: number;
  updated: number;
  cleared: number;
  assignedMap: Map<string, number>;
  clearedIds: Set<string>;
}> {
  const { cleared, clearedIds } = await removeInvalidProgressiviFromLibroSoci(
    allSoci
  );
  const plan = buildProgressiviOrderPlan(allSoci, includeUnnumbered);
  const assignedMap = new Map<string, number>();
  const changedItems: ProgressiviReorderPreviewItem[] = [];

  for (const item of plan) {
    assignedMap.set(item.socio.id, item.nextProg);
    if (item.socio.numeroProgressivo !== item.nextProg) {
      changedItems.push(item);
    }
  }

  for (let i = 0; i < changedItems.length; i += FIRESTORE_BATCH_CHUNK) {
    const chunk = changedItems.slice(i, i + FIRESTORE_BATCH_CHUNK);
    const batch = writeBatch(db);
    for (const item of chunk) {
      batch.update(doc(db, 'soci', item.socio.id), {
        numeroProgressivo: item.nextProg,
        updatedAt: serverTimestamp(),
      });
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'soci');
    }
  }

  return {
    total: plan.length,
    updated: changedItems.length,
    cleared,
    assignedMap,
    clearedIds,
  };
}
