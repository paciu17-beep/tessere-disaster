import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { Socio } from '../types';
import { compareSociByImmissione } from './socioSorting';

const FIRESTORE_BATCH_CHUNK = 400;

export function hasValidProgressivo(s: Socio): boolean {
  return (
    typeof s.numeroProgressivo === 'number' &&
    Number.isInteger(s.numeroProgressivo) &&
    s.numeroProgressivo >= 1
  );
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
  const targets = includeUnnumbered
    ? [...allSoci]
    : allSoci.filter(hasValidProgressivo);

  const sorted = [...targets].sort(compareSociByImmissione);
  return sorted.map((socio, index) => ({
    socio,
    nextProg: index + 1,
    dateLabel: socio.dataAmmissione || socio.data_registrazione || '—',
  }));
}

export async function assignMissingProgressiviByImmissione(
  allSoci: Socio[]
): Promise<{ assigned: number; assignedMap: Map<string, number> }> {
  const unnumbered = allSoci.filter((s) => !hasValidProgressivo(s));
  const assignedMap = new Map<string, number>();
  if (unnumbered.length === 0) {
    return { assigned: 0, assignedMap };
  }

  let nextProg =
    allSoci.reduce(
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

  return { assigned: sorted.length, assignedMap };
}

export async function reorderProgressiviByImmissione(
  allSoci: Socio[],
  includeUnnumbered: boolean
): Promise<{ total: number; updated: number; assignedMap: Map<string, number> }> {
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
    assignedMap,
  };
}
