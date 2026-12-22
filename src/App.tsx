import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  doc,
  getCountFromServer,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  Timestamp,
  where,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  FileDown,
  Loader2,
  LogIn,
  LogOut,
  X,
} from 'lucide-react';
import { AuthAccessModal } from './components/AuthAccessModal';
import { CfBarcode } from './components/CfBarcode';
import { LibroSociView } from './components/LibroSociView';
import { LineupArchivio } from './components/LineupArchivio';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SocioForm } from './components/SocioForm';
import {
  auth,
  db,
  handleFirestoreError,
  isSharedAccessUser,
  isUserAdmin,
  OperationType,
  SHARED_ACCESS_EMAIL,
  signInWithAlternativeAccess,
  signInWithGoogle,
  signOutUser,
} from './firebase';
import type { AssociationSettings, Socio } from './types';
import { getMembershipExpiryInfo } from './utils/membershipExpiry';
import { generaSocioPDF } from './utils/pdfGenerator';

type ActiveTab = 'form' | 'archivio' | 'libroSoci' | 'scadenze';

const INITIAL_ADMIN_LIMIT = 50;
const ADMIN_LOAD_STEP = 50;

const DEFAULT_ASSOCIATION_SETTINGS: AssociationSettings = {
  annoTesseramento: new Date().getFullYear(),
  costoTessera: 5,
};

function formatQuota(amount: number): string {
  return Number.isInteger(amount)
    ? `${amount}€`
    : `${amount.toFixed(2).replace('.', ',')}€`;
}

const LOADED_LIMIT_STORAGE_PREFIX = 'disaster_admin_loaded_limit_v1_';
const SOCI_CACHE_STORAGE_PREFIX = 'disaster_soci_cache_v1_';
const EXPIRING_CACHE_STORAGE_PREFIX = 'disaster_expiring_cache_v1_';

interface CachedSocioRecord extends Omit<Socio, 'createdAt' | 'updatedAt'> {
  createdAtMs?: number | null;
  updatedAtMs?: number | null;
}

function readSavedLoadedLimit(uid: string): number | null {
  try {
    const raw = window.localStorage.getItem(`${LOADED_LIMIT_STORAGE_PREFIX}${uid}`);
    if (raw === 'all') return null;
    if (raw) {
      const parsed = Number(raw);
      if (Number.isInteger(parsed) && parsed >= INITIAL_ADMIN_LIMIT) {
        return parsed;
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return INITIAL_ADMIN_LIMIT;
}

function saveLoadedLimitPref(uid: string, value: number | null): void {
  try {
    window.localStorage.setItem(
      `${LOADED_LIMIT_STORAGE_PREFIX}${uid}`,
      value === null ? 'all' : String(value)
    );
  } catch {
    // Ignore storage write errors
  }
}

function readCachedSoci(uid: string): Socio[] {
  try {
    const raw = window.localStorage.getItem(`${SOCI_CACHE_STORAGE_PREFIX}${uid}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is CachedSocioRecord => Boolean(item && typeof item.id === 'string'))
      .map((item) => {
        const { createdAtMs, updatedAtMs, ...rest } = item;
        return {
          ...rest,
          createdAt:
            typeof createdAtMs === 'number' ? Timestamp.fromMillis(createdAtMs) : null,
          updatedAt:
            typeof updatedAtMs === 'number' ? Timestamp.fromMillis(updatedAtMs) : null,
        };
      });
  } catch {
    return [];
  }
}

function writeCachedSoci(uid: string, items: Socio[]): void {
  try {
    const key = `${SOCI_CACHE_STORAGE_PREFIX}${uid}`;
    const serialize = (stripQr: boolean): string =>
      JSON.stringify(
        items.map((s) => {
          const { createdAt, updatedAt, tesseraQrImage, ...rest } = s;
          return {
            ...rest,
            ...(!stripQr && tesseraQrImage ? { tesseraQrImage } : {}),
            createdAtMs: createdAt?.toMillis?.() ?? null,
            updatedAtMs: updatedAt?.toMillis?.() ?? null,
          };
        })
      );
    try {
      window.localStorage.setItem(key, serialize(false));
    } catch {
      window.localStorage.setItem(key, serialize(true));
    }
  } catch {
    // Ignore quota or private mode errors
  }
}

function clearUserSociCache(uid: string): void {
  try {
    window.localStorage.removeItem(`${SOCI_CACHE_STORAGE_PREFIX}${uid}`);
    window.localStorage.removeItem(`${LOADED_LIMIT_STORAGE_PREFIX}${uid}`);
    window.localStorage.removeItem(`${EXPIRING_CACHE_STORAGE_PREFIX}${uid}`);
  } catch {
    // Ignore storage removal errors
  }
}

function getTodayIsoKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isExpiringOrExpiredSocio(socio: Socio): boolean {
  if (socio.dataCessazione?.trim() || socio.causaCessazione?.trim()) {
    return false;
  }
  const { status } = getMembershipExpiryInfo(socio);
  return status === 'expired' || status === 'warning_10d' || status === 'expiring_30d';
}

function readCachedExpiringSoci(uid: string): { date: string; items: Socio[] } | null {
  try {
    const raw = window.localStorage.getItem(`${EXPIRING_CACHE_STORAGE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { date?: unknown; items?: unknown };
    if (typeof parsed?.date !== 'string' || !Array.isArray(parsed?.items)) {
      return null;
    }
    const items = parsed.items
      .filter((item): item is CachedSocioRecord => Boolean(item && typeof item.id === 'string'))
      .map((item) => {
        const { createdAtMs, updatedAtMs, ...rest } = item;
        return {
          ...rest,
          createdAt:
            typeof createdAtMs === 'number' ? Timestamp.fromMillis(createdAtMs) : null,
          updatedAt:
            typeof updatedAtMs === 'number' ? Timestamp.fromMillis(updatedAtMs) : null,
        };
      });
    return { date: parsed.date, items };
  } catch {
    return null;
  }
}

function writeCachedExpiringSoci(uid: string, items: Socio[], date = getTodayIsoKey()): void {
  try {
    const serialized = items.map((s) => {
      const { createdAt, updatedAt, tesseraQrImage: _dropQr, ...rest } = s;
      void _dropQr;
      return {
        ...rest,
        createdAtMs: createdAt?.toMillis?.() ?? null,
        updatedAtMs: updatedAt?.toMillis?.() ?? null,
      };
    });
    window.localStorage.setItem(
      `${EXPIRING_CACHE_STORAGE_PREFIX}${uid}`,
      JSON.stringify({ date, items: serialized })
    );
  } catch {
    // Ignore storage quota or private mode errors
  }
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalAlternative, setAuthModalAlternative] = useState(false);
  const [altAuthDisabledByConsole, setAltAuthDisabledByConsole] = useState(false);

  const [activeTab, setActiveTab] = useState<ActiveTab>('form');
  const [editingSocio, setEditingSocio] = useState<Socio | null>(null);
  const [formResetNonce, setFormResetNonce] = useState(0);

  const [soci, setSoci] = useState<Socio[]>([]);
  const [adminQuickSoci, setAdminQuickSoci] = useState<Socio[] | null>(null);
  const [expiringExtraSoci, setExpiringExtraSoci] = useState<Socio[]>([]);
  const [expiringScanComplete, setExpiringScanComplete] = useState(false);
  const [expiringScanning, setExpiringScanning] = useState(false);
  const [expiringScanNonce, setExpiringScanNonce] = useState(0);
  const [loadingSoci, setLoadingSoci] = useState(false);
  const [sociError, setSociError] = useState<string | null>(null);
  const [loadedLimit, setLoadedLimit] = useState<number | null>(INITIAL_ADMIN_LIMIT);
  const [totalSociCount, setTotalSociCount] = useState<number | null>(null);
  const [associationSettings, setAssociationSettings] =
    useState<AssociationSettings>(DEFAULT_ASSOCIATION_SETTINGS);

  const [toast, setToast] = useState<{
    message: string;
    socioForPdf?: Socio;
  } | null>(null);
  const [submittedReceipt, setSubmittedReceipt] = useState<Socio | null>(null);
  const [expiryBannerDismissed, setExpiryBannerDismissed] = useState(false);
  const [adminExpiryBannerDismissed, setAdminExpiryBannerDismissed] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  const admin = isUserAdmin(user);
  const sharedAccess = isSharedAccessUser(user);
  const autoLandedMemberUidRef = useRef<string | null>(null);

  const expiringMemberCards = useMemo(() => {
    if (!user || admin || sharedAccess) return [];
    return soci
      .map((socio) => ({
        socio,
        expiry: getMembershipExpiryInfo(socio),
      }))
      .filter(
        ({ expiry }) =>
          expiry.status === 'expired' || expiry.status === 'warning_10d'
      )
      .sort(
        (a, b) =>
          (a.expiry.daysRemaining ?? 9999) - (b.expiry.daysRemaining ?? 9999)
      );
  }, [user, admin, soci]);

  const hasExpiredMemberCard = expiringMemberCards.some(
    ({ expiry }) => expiry.status === 'expired'
  );

  const expiringMergedSoci = useMemo(() => {
    if (!user || !admin) return soci;
    if (loadedLimit === null) return soci;
    const merged = new Map<string, Socio>();
    for (const s of expiringExtraSoci) {
      merged.set(s.id, s);
    }
    // Live snapshot entries always win so recent edits/renewals appear immediately
    for (const s of soci) {
      merged.set(s.id, s);
    }
    return Array.from(merged.values());
  }, [user, admin, loadedLimit, soci, expiringExtraSoci]);

  const expiringAdminCards = useMemo(() => {
    if (!user || !admin) return [];
    return expiringMergedSoci
      .filter(
        (socio) =>
          !socio.dataCessazione?.trim() && !socio.causaCessazione?.trim()
      )
      .map((socio) => ({
        socio,
        expiry: getMembershipExpiryInfo(socio),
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
  }, [user, admin, expiringMergedSoci]);

  const adminExpiredCount = useMemo(
    () =>
      expiringAdminCards.filter(({ expiry }) => expiry.status === 'expired')
        .length,
    [expiringAdminCards]
  );

  const adminWithin10DaysCount = useMemo(
    () =>
      expiringAdminCards.filter(({ expiry }) => expiry.status === 'warning_10d')
        .length,
    [expiringAdminCards]
  );

  const adminWithin30DaysCount = useMemo(
    () =>
      expiringAdminCards.filter(({ expiry }) => expiry.status === 'expiring_30d')
        .length,
    [expiringAdminCards]
  );

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setExpiryBannerDismissed(false);
      setAdminExpiryBannerDismissed(false);
      if (firebaseUser) {
        setAuthError(null);
        setAuthModalOpen(false);
        setAltAuthDisabledByConsole(false);
        const isShared = isSharedAccessUser(firebaseUser);
        const isAdminUser = isUserAdmin(firebaseUser);
        if (isShared) {
          autoLandedMemberUidRef.current = null;
          setActiveTab('form');
        }
        if (firebaseUser.emailVerified && !isShared) {
          if (isAdminUser) {
            setLoadedLimit(readSavedLoadedLimit(firebaseUser.uid));
          } else {
            setLoadedLimit(INITIAL_ADMIN_LIMIT);
          }
          const cached = readCachedSoci(firebaseUser.uid);
          if (cached.length > 0) {
            setSoci(cached);
            setLoadingSoci(false);
            if (!isAdminUser && autoLandedMemberUidRef.current !== firebaseUser.uid) {
              autoLandedMemberUidRef.current = firebaseUser.uid;
              setActiveTab('archivio');
            }
          }
        } else {
          setSoci([]);
          setAdminQuickSoci(null);
          setTotalSociCount(null);
          setLoadingSoci(false);
        }
      } else {
        autoLandedMemberUidRef.current = null;
        setSoci([]);
        setAdminQuickSoci(null);
        setTotalSociCount(null);
        setLoadedLimit(INITIAL_ADMIN_LIMIT);
        setActiveTab('form');
      }
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (
      authReady &&
      user &&
      user.emailVerified &&
      !admin &&
      !sharedAccess &&
      soci.length > 0 &&
      !editingSocio &&
      !submittedReceipt &&
      autoLandedMemberUidRef.current !== user.uid
    ) {
      autoLandedMemberUidRef.current = user.uid;
      setActiveTab('archivio');
    }
  }, [authReady, user, admin, sharedAccess, soci.length, editingSocio, submittedReceipt]);

  useEffect(() => {
    const settingsRef = doc(db, 'settings', 'association');
    const unsub = onSnapshot(
      settingsRef,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as Partial<AssociationSettings>;
          setAssociationSettings({
            annoTesseramento:
              typeof data.annoTesseramento === 'number'
                ? data.annoTesseramento
                : DEFAULT_ASSOCIATION_SETTINGS.annoTesseramento,
            costoTessera:
              typeof data.costoTessera === 'number'
                ? data.costoTessera
                : DEFAULT_ASSOCIATION_SETTINGS.costoTessera,
          });
        }
      },
      (err) => {
        console.warn('Impossibile leggere settings/association:', err);
      }
    );
    return () => unsub();
  }, []);

  const refreshTotalSociCount = useCallback(async () => {
    if (!authReady || !user || !user.emailVerified || !admin) {
      setTotalSociCount(null);
      return;
    }
    try {
      const countSnap = await getCountFromServer(collection(db, 'soci'));
      setTotalSociCount(countSnap.data().count);
    } catch {
      // Fall back gracefully to loaded count if aggregation is unavailable
    }
  }, [authReady, user, admin]);

  useEffect(() => {
    if (admin && authReady && user?.emailVerified) {
      void refreshTotalSociCount();
    }
  }, [activeTab, admin, authReady, user, refreshTotalSociCount]);

  useEffect(() => {
    const shouldLoadForUser =
      authReady &&
      Boolean(user) &&
      Boolean(user?.emailVerified) &&
      !sharedAccess;

    if (!shouldLoadForUser || !user) {
      if (!user || !user.emailVerified || sharedAccess) {
        setSoci([]);
        setTotalSociCount(null);
      }
      setLoadingSoci(false);
      return;
    }

    setLoadingSoci(readCachedSoci(user.uid).length === 0);
    setSociError(null);

    if (admin) {
      const q =
        loadedLimit !== null
          ? query(
              collection(db, 'soci'),
              orderBy('createdAt', 'desc'),
              limit(loadedLimit)
            )
          : query(collection(db, 'soci'), orderBy('createdAt', 'desc'));

      const unsub = onSnapshot(
        q,
        (snapshot) => {
          const items: Socio[] = [];
          snapshot.forEach((d) => {
            const data = d.data() as Omit<Socio, 'id'>;
            items.push({ id: d.id, ...data });
          });

          setSoci(items);
          writeCachedSoci(user.uid, items);
          if (loadedLimit === null) {
            setTotalSociCount(items.length);
            setAdminQuickSoci(items);
          }
          setLoadingSoci(false);
        },
        (err) => {
          setLoadingSoci(false);
          setSociError('Permessi insufficienti o errore di lettura archivio.');
          handleFirestoreError(err, OperationType.GET, 'soci');
        }
      );

      return () => unsub();
    }

    const normalizedUserEmail = user.email?.trim().toLowerCase() ?? '';
    const byUidMap = new Map<string, Socio>();
    const byEmailMap = new Map<string, Socio>();
    let uidLoaded = false;
    let emailLoaded = !normalizedUserEmail;

    const syncMergedMemberSoci = () => {
      const merged = new Map<string, Socio>();
      byUidMap.forEach((socio, id) => merged.set(id, socio));
      byEmailMap.forEach((socio, id) => merged.set(id, socio));
      const items = Array.from(merged.values()).sort((a, b) => {
        const ta = a.createdAt?.toMillis?.() ?? 0;
        const tb = b.createdAt?.toMillis?.() ?? 0;
        return tb - ta;
      });
      setSoci(items);
      writeCachedSoci(user.uid, items);
      if (uidLoaded && emailLoaded) {
        setLoadingSoci(false);
      }
    };

    const unsubs: Array<() => void> = [];

    unsubs.push(
      onSnapshot(
        query(collection(db, 'soci'), where('submittedByUid', '==', user.uid)),
        (snapshot) => {
          byUidMap.clear();
          snapshot.forEach((d) => {
            const data = d.data() as Omit<Socio, 'id'>;
            byUidMap.set(d.id, { id: d.id, ...data });
          });
          uidLoaded = true;
          syncMergedMemberSoci();
        },
        (err) => {
          uidLoaded = true;
          setLoadingSoci(false);
          setSociError('Permessi insufficienti o errore di lettura archivio.');
          handleFirestoreError(err, OperationType.GET, 'soci');
        }
      )
    );

    if (normalizedUserEmail) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'soci'), where('email', '==', normalizedUserEmail)),
          (snapshot) => {
            byEmailMap.clear();
            snapshot.forEach((d) => {
              const data = d.data() as Omit<Socio, 'id'>;
              byEmailMap.set(d.id, { id: d.id, ...data });
            });
            emailLoaded = true;
            syncMergedMemberSoci();
          },
          (err) => {
            emailLoaded = true;
            setLoadingSoci(false);
            setSociError('Permessi insufficienti o errore di lettura archivio.');
            handleFirestoreError(err, OperationType.GET, 'soci');
          }
        )
      );
    }

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [authReady, user, admin, sharedAccess, loadedLimit]);

  useEffect(() => {
    if (!authReady || !user?.emailVerified || !admin) {
      setExpiringExtraSoci([]);
      setExpiringScanComplete(false);
      setExpiringScanning(false);
      return;
    }

    if (loadedLimit === null) {
      setExpiringScanComplete(true);
      setExpiringScanning(false);
      return;
    }

    const todayKey = getTodayIsoKey();
    if (expiringScanNonce === 0) {
      const cached = readCachedExpiringSoci(user.uid);
      if (cached && cached.date === todayKey) {
        setExpiringExtraSoci(cached.items);
        setExpiringScanComplete(true);
        setExpiringScanning(false);
        return;
      }
    }

    let cancelled = false;
    setExpiringScanning(true);

    (async () => {
      try {
        const snap = await getDocs(
          query(collection(db, 'soci'), orderBy('createdAt', 'desc'))
        );
        if (cancelled) return;
        const expiringOnly: Socio[] = [];
        snap.forEach((d) => {
          const data = d.data() as Omit<Socio, 'id'>;
          const record: Socio = { id: d.id, ...data };
          if (isExpiringOrExpiredSocio(record)) {
            expiringOnly.push(record);
          }
        });
        setTotalSociCount(snap.size);
        setExpiringExtraSoci(expiringOnly);
        writeCachedExpiringSoci(user.uid, expiringOnly, todayKey);
        setExpiringScanComplete(true);
      } catch (err) {
        console.warn('Impossibile controllare scadenze complete:', err);
      } finally {
        if (!cancelled) {
          setExpiringScanning(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, user, admin, loadedLimit, expiringScanNonce]);

  const handleMutateExpiringSocio = useCallback(
    (id: string, updated: Socio | null) => {
      if (!user?.uid || !admin) return;
      setExpiringExtraSoci((prev) => {
        let next: Socio[];
        if (!updated || !isExpiringOrExpiredSocio(updated)) {
          next = prev.filter((item) => item.id !== id);
        } else {
          const exists = prev.some((item) => item.id === id);
          next = exists
            ? prev.map((item) => (item.id === id ? updated : item))
            : [updated, ...prev];
        }
        writeCachedExpiringSoci(user.uid, next);
        return next;
      });
    },
    [user, admin]
  );

  const handleRefreshExpiring = useCallback(() => {
    setExpiringScanComplete(false);
    setExpiringScanNonce((n) => n + 1);
  }, []);

  const fetchAllSociForExport = useCallback(async (): Promise<Socio[]> => {
    if (
      !admin ||
      loadedLimit === null ||
      (totalSociCount !== null && soci.length >= totalSociCount)
    ) {
      return soci;
    }
    try {
      const snap = await getDocs(
        query(collection(db, 'soci'), orderBy('createdAt', 'desc'))
      );
      const allItems: Socio[] = [];
      snap.forEach((d) => {
        const data = d.data() as Omit<Socio, 'id'>;
        allItems.push({ id: d.id, ...data });
      });
      setTotalSociCount(allItems.length);
      return allItems;
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'soci');
    }
  }, [admin, loadedLimit, totalSociCount, soci]);

  const ensureAdminQuickSoci = useCallback(async (): Promise<Socio[]> => {
    if (!admin || !user?.emailVerified) return [];
    if (loadedLimit === null && soci.length > 0) return soci;
    if (adminQuickSoci) return adminQuickSoci;
    const all = await fetchAllSociForExport();
    setSoci(all);
    writeCachedSoci(user.uid, all);
    setAdminQuickSoci(all);
    setLoadedLimit(null);
    saveLoadedLimitPref(user.uid, null);
    return all;
  }, [admin, user, loadedLimit, soci, adminQuickSoci, fetchAllSociForExport]);

  const lookupSocioByCf = useCallback(
    async (cf: string): Promise<Socio[]> => {
      if (!admin || !user?.emailVerified) return [];
      const cleanCf = cf.trim().toUpperCase();
      if (cleanCf.length !== 16) return [];
      try {
        const snap = await getDocs(
          query(collection(db, 'soci'), where('cf', '==', cleanCf))
        );
        const found: Socio[] = [];
        snap.forEach((d) => {
          const data = d.data() as Omit<Socio, 'id'>;
          found.push({ id: d.id, ...data });
        });
        return found;
      } catch {
        return [];
      }
    },
    [admin, user]
  );

  const openAccessModal = (alternativeFirst = false) => {
    setAuthError(null);
    setAltAuthDisabledByConsole(false);
    setAuthModalAlternative(alternativeFirst);
    setAuthModalOpen(true);
  };

  const handleSignIn = async (loginHint?: string) => {
    if (signingIn) return;
    setAuthError(null);
    setAltAuthDisabledByConsole(false);
    setSigningIn(true);
    try {
      await signInWithGoogle(loginHint);
      setAuthModalOpen(false);
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/popup-closed-by-user'
      ) {
        return;
      }
      if (code === 'auth/popup-blocked') {
        setAuthError(
          'Il browser ha bloccato la finestra di accesso Google. Consenti i popup e riprova.'
        );
      } else if (code === 'auth/web-storage-unsupported') {
        setAuthError(
          'I cookie o l’archiviazione locale del browser sono bloccati. Abilita i cookie per accedere con Google.'
        );
      } else if (code === 'auth/unauthorized-domain') {
        setAuthError(
          'Dominio non ancora autorizzato in Firebase Authentication. Riprova dall’indirizzo ufficiale dell’app.'
        );
      } else if (code === 'auth/network-request-failed') {
        setAuthError(
          'Errore di rete durante l’accesso con Google. Controlla la connessione e riprova.'
        );
      } else {
        const msg =
          err instanceof Error
            ? err.message
            : 'Accesso con Google non riuscito.';
        setAuthError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleAlternativeSignIn = async () => {
    if (signingIn) return;
    setAuthError(null);
    setAltAuthDisabledByConsole(false);
    setSigningIn(true);
    try {
      await signInWithAlternativeAccess();
      setAuthModalOpen(false);
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (
        code === 'auth/operation-not-allowed' ||
        code === 'auth/admin-restricted-operation'
      ) {
        setAltAuthDisabledByConsole(true);
        setAuthError(
          `L’accesso alternativo diretto senza Google richiede l’attivazione del provider "Anonimo" in Firebase Authentication. Puoi comunque accedere tramite Google con ${SHARED_ACCESS_EMAIL}.`
        );
      } else if (code === 'auth/network-request-failed') {
        setAuthError(
          'Errore di rete durante l’accesso alternativo. Controlla la connessione e riprova.'
        );
      } else {
        const msg =
          err instanceof Error
            ? err.message
            : 'Accesso alternativo non riuscito.';
        setAuthError(msg);
      }
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    if (user?.uid) {
      clearUserSociCache(user.uid);
    }
    autoLandedMemberUidRef.current = null;
    setAuthError(null);
    setEditingSocio(null);
    setAdminQuickSoci(null);
    setExpiringExtraSoci([]);
    setExpiringScanComplete(false);
    setExpiringScanning(false);
    setSoci([]);
    setTotalSociCount(null);
    setLoadedLimit(INITIAL_ADMIN_LIMIT);
    setSubmittedReceipt(null);
    setToast(null);
    setActiveTab('form');
    await signOutUser();
  };

  const goToCleanForm = () => {
    if (user?.uid) {
      autoLandedMemberUidRef.current = user.uid;
    }
    setEditingSocio(null);
    setSubmittedReceipt(null);
    setFormResetNonce((n) => n + 1);
    setActiveTab('form');
  };

  const handleSwitchTab = (tab: ActiveTab) => {
    if (user?.uid) {
      autoLandedMemberUidRef.current = user.uid;
    }
    if (tab === 'form') {
      goToCleanForm();
      return;
    }
    setEditingSocio(null);
    setActiveTab(tab);
  };

  const handleEditSocio = (socio: Socio) => {
    setEditingSocio(socio);
    setActiveTab('form');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSaved = (message: string, savedSocio?: Socio) => {
    const wasEditing = Boolean(editingSocio);
    setEditingSocio(null);
    if (user?.uid) {
      autoLandedMemberUidRef.current = user.uid;
    }
    if (savedSocio) {
      setAdminQuickSoci((prev) => {
        if (!prev) return prev;
        const exists = prev.some((item) => item.id === savedSocio.id);
        return exists
          ? prev.map((item) => (item.id === savedSocio.id ? savedSocio : item))
          : [savedSocio, ...prev];
      });
      if (admin) {
        handleMutateExpiringSocio(savedSocio.id, savedSocio);
      }
    }
    if (!wasEditing && savedSocio) {
      setToast(null);
      setSubmittedReceipt(savedSocio);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      setToast({ message, socioForPdf: savedSocio });
      if (wasEditing && admin) {
        setActiveTab('archivio');
      }
    }
  };

  const handleDownloadSocioPdf = async (socio: Socio) => {
    if (downloadingPdf) return;
    setDownloadingPdf(true);
    try {
      await generaSocioPDF(socio, associationSettings);
    } catch {
      setAuthError('Impossibile generare o scaricare il modulo PDF.');
    } finally {
      setDownloadingPdf(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0e1015] text-zinc-100 flex flex-col">
      {/* Top Bar Contract: 3 zones separated by gap-8 on desktop, compact single row on mobile */}
      <header className="border-b border-[#272b36] bg-[#13161c]">
        <div className="max-w-[1220px] mx-auto px-4 sm:px-6 py-3 sm:py-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-x-3 gap-y-2.5 sm:gap-6">
          {/* Zone 1: Brand logo */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              goToCleanForm();
            }}
            aria-label="APS DIS_ASTER — Torna al modulo"
            className="inline-flex items-center shrink-0"
          >
            <img
              src={`${import.meta.env.BASE_URL}assets/aistudio/image_1f59cba4_f2cd140f.jpg`}
              alt="APS DIS_ASTER"
              className="h-7 sm:h-9 w-auto max-w-[120px] sm:max-w-[170px] object-contain mix-blend-lighten select-none"
            />
          </a>

          {/* Zone 2: Navigation links (second row on mobile when logged in with tabs, single row on sm+) */}
          <nav
            aria-label="Navigazione principale"
            className={`${
              user && !sharedAccess
                ? 'flex flex-wrap basis-full order-3 pt-2.5 border-t border-[#222631]'
                : 'hidden'
            } sm:flex sm:flex-nowrap sm:basis-auto sm:order-none sm:pt-0 sm:border-t-0 items-center gap-1 sm:gap-2 text-xs sm:text-sm font-medium min-w-0`}
          >
            {user && !admin && !sharedAccess ? (
              <>
                <button
                  type="button"
                  aria-current={activeTab === 'archivio' ? 'page' : undefined}
                  onClick={() => handleSwitchTab('archivio')}
                  className={`px-2.5 sm:px-3 py-1.5 rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    activeTab === 'archivio'
                      ? 'bg-amber-500/15 border-amber-400/60 text-amber-300 font-semibold'
                      : 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/50'
                  }`}
                >
                  Tessere
                </button>
                <button
                  type="button"
                  aria-current={activeTab === 'form' ? 'page' : undefined}
                  onClick={() => handleSwitchTab('form')}
                  className={`px-2.5 sm:px-3 py-1.5 rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    activeTab === 'form'
                      ? 'bg-amber-500/15 border-amber-400/60 text-amber-300 font-semibold'
                      : 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/50'
                  }`}
                >
                  Modulo
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  aria-current={activeTab === 'form' ? 'page' : undefined}
                  onClick={() => handleSwitchTab('form')}
                  className={`px-2.5 sm:px-3 py-1.5 rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    activeTab === 'form'
                      ? 'bg-amber-500/15 border-amber-400/60 text-amber-300 font-semibold'
                      : 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/50'
                  }`}
                >
                  Modulo
                </button>
                {user && !sharedAccess && (
                  <button
                    type="button"
                    aria-current={activeTab === 'archivio' ? 'page' : undefined}
                    onClick={() => handleSwitchTab('archivio')}
                    className={`px-2.5 sm:px-3 py-1.5 rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      activeTab === 'archivio'
                        ? 'bg-amber-500/15 border-amber-400/60 text-amber-300 font-semibold'
                        : 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/50'
                    }`}
                  >
                    Lineup
                  </button>
                )}
                {user && admin && (
                  <button
                    type="button"
                    aria-current={activeTab === 'libroSoci' ? 'page' : undefined}
                    onClick={() => handleSwitchTab('libroSoci')}
                    className={`px-2.5 sm:px-3 py-1.5 rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      activeTab === 'libroSoci'
                        ? 'bg-amber-500/15 border-amber-400/60 text-amber-300 font-semibold'
                        : 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/50'
                    }`}
                  >
                    Libro Soci
                  </button>
                )}
                {user && admin && (
                  <button
                    type="button"
                    aria-current={activeTab === 'scadenze' ? 'page' : undefined}
                    onClick={() => handleSwitchTab('scadenze')}
                    className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      activeTab === 'scadenze'
                        ? 'bg-amber-500/15 border-amber-400/60 text-amber-300 font-semibold'
                        : 'border-transparent text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/50'
                    }`}
                  >
                    <span>Scadenze</span>
                    {expiringAdminCards.length > 0 && (
                      <span
                        className={`text-[11px] font-semibold tabular-nums ${
                          adminExpiredCount > 0
                            ? 'text-red-400'
                            : 'text-amber-400'
                        }`}
                      >
                        ({expiringAdminCards.length})
                      </span>
                    )}
                  </button>
                )}
              </>
            )}
          </nav>

          {/* Zone 3: Install & Auth actions */}
          <div className="flex items-center gap-2 shrink-0 ml-auto sm:ml-0">
            <PWAInstallButton />
            {!authReady ? (
              <span className="text-xs text-zinc-500 whitespace-nowrap">
                Verifica...
              </span>
            ) : user ? (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                title={
                  sharedAccess
                    ? `Accesso alternativo (${SHARED_ACCESS_EMAIL})`
                    : user.email || 'Account Google'
                }
                className="inline-flex items-center justify-center gap-1.5 min-h-[38px] sm:min-h-[40px] px-2.5 sm:px-3.5 py-1.5 sm:py-2 bg-[#171a21] hover:bg-zinc-800 border border-[#272b36] text-zinc-200 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3.5 h-3.5 text-zinc-400" />
                <span>Esci</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={signingIn}
                onClick={() => openAccessModal(false)}
                className="inline-flex items-center justify-center gap-1.5 min-h-[38px] sm:min-h-[40px] px-3 sm:px-4 py-1.5 sm:py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-zinc-950 text-xs font-semibold rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>{signingIn ? 'Accesso...' : 'Accedi'}</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1220px] w-full mx-auto px-4 sm:px-6 py-4 sm:py-8 space-y-4 sm:space-y-6">
        {authError && !authModalOpen && (
          <div
            role="alert"
            className="bg-red-500/10 border border-red-500/30 text-red-300 text-sm rounded-lg px-4 py-3 flex items-center justify-between gap-4"
          >
            <span>{authError}</span>
            <button
              type="button"
              onClick={() => setAuthError(null)}
              className="text-red-300 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {user &&
          admin &&
          activeTab !== 'scadenze' &&
          expiringAdminCards.length > 0 &&
          !adminExpiryBannerDismissed && (
            <section
              role="status"
              aria-live="polite"
              className={`bg-[#171a21] border rounded-xl px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                adminExpiredCount > 0
                  ? 'border-red-500/40'
                  : 'border-amber-500/40'
              }`}
            >
              <div className="flex items-start gap-3 min-w-0">
                <CalendarClock
                  className={`w-5 h-5 shrink-0 mt-0.5 ${
                    adminExpiredCount > 0 ? 'text-red-400' : 'text-amber-400'
                  }`}
                />
                <div className="min-w-0 space-y-0.5">
                  <p
                    className={`text-sm font-semibold ${
                      adminExpiredCount > 0 ? 'text-red-300' : 'text-amber-300'
                    }`}
                  >
                    {expiringAdminCards.length === 1
                      ? 'C’è 1 tessera scaduta o in scadenza'
                      : `Ci sono ${expiringAdminCards.length} tessere scadute o in scadenza`}
                  </p>
                  <p className="text-xs text-zinc-400 tabular-nums">
                    {adminExpiredCount}{' '}
                    {adminExpiredCount === 1 ? 'scaduta' : 'scadute'} ·{' '}
                    {adminWithin10DaysCount} entro 10 gg ·{' '}
                    {adminWithin30DaysCount} entro 30 gg
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleSwitchTab('scadenze')}
                  className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                >
                  <span>Apri tessere in scadenza</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setAdminExpiryBannerDismissed(true)}
                  aria-label="Chiudi notifica scadenze"
                  className="p-2 text-zinc-400 hover:text-white rounded-lg cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </section>
          )}

        {user &&
          !admin &&
          expiringMemberCards.length > 0 &&
          !expiryBannerDismissed && (
            <section
              role="alert"
              className={`bg-[#171a21] border rounded-xl p-4 sm:p-5 space-y-3 ${
                hasExpiredMemberCard
                  ? 'border-red-500/40'
                  : 'border-amber-500/40'
              }`}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <AlertTriangle
                    className={`w-5 h-5 shrink-0 mt-0.5 ${
                      hasExpiredMemberCard ? 'text-red-400' : 'text-amber-400'
                    }`}
                  />
                  <div className="space-y-1">
                    <h2
                      className={`text-sm sm:text-base font-semibold ${
                        hasExpiredMemberCard ? 'text-red-300' : 'text-amber-300'
                      }`}
                    >
                      {hasExpiredMemberCard
                        ? 'Attenzione: tessera ACSI scaduta o in scadenza'
                        : 'Avviso scadenza tessera ACSI (entro 10 giorni)'}
                    </h2>
                    <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
                      La tessera ha validità 365 giorni. Passa in Reception per il
                      rinnovo (quota{' '}
                      <span className="font-semibold text-amber-400 tabular-nums">
                        {formatQuota(associationSettings.costoTessera)}
                      </span>
                      ) oppure invia una nuova richiesta dal modulo.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setExpiryBannerDismissed(true)}
                  aria-label="Chiudi avviso scadenza"
                  className="text-zinc-400 hover:text-white p-1 cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="pt-3 border-t border-[#272b36] divide-y divide-[#272b36]">
                {expiringMemberCards.map(({ socio, expiry }) => (
                  <div
                    key={socio.id}
                    className="py-2 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs sm:text-sm"
                  >
                    <div className="text-zinc-200">
                      <span className="font-medium">
                        {socio.cognome} {socio.nome}
                      </span>
                      <span className="text-zinc-600 mx-2" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono text-zinc-400 tabular-nums">
                        {socio.cf}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                      <span
                        className={`font-semibold ${
                          expiry.status === 'expired'
                            ? 'text-red-400'
                            : 'text-amber-400'
                        }`}
                      >
                        {expiry.shortLabel}
                      </span>
                      <span className="text-zinc-600" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-zinc-400 font-mono">
                        Scadenza {expiry.expiryFormatted}
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                {activeTab === 'form' ? (
                  <button
                    type="button"
                    onClick={() => handleSwitchTab('archivio')}
                    className="inline-flex items-center justify-center min-h-[40px] px-4 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Vedi Le Mie Tessere
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => goToCleanForm()}
                    className="inline-flex items-center justify-center min-h-[40px] px-4 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Compila nuovo modulo
                  </button>
                )}
              </div>
            </section>
          )}

        {submittedReceipt && activeTab === 'form' && (
          <section
            role="status"
            aria-live="polite"
            className="bg-[#171a21] border border-emerald-500/40 rounded-xl p-5 sm:p-7 space-y-5"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-6 h-6 text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h2 className="text-lg font-semibold text-emerald-300">
                    Registrazione completata
                  </h2>
                  <p className="text-sm sm:text-base text-zinc-100 leading-relaxed">
                    Modulo inviato correttamente, chiedere in Reception per la firma del
                    modulo e pagare la quota di{' '}
                    <strong className="text-amber-400 tabular-nums">
                      {formatQuota(associationSettings.costoTessera)}
                    </strong>
                    .
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSubmittedReceipt(null)}
                aria-label="Chiudi ricevuta"
                className="text-zinc-400 hover:text-white p-1 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="pt-4 border-t border-[#272b36] flex flex-col md:flex-row md:items-center justify-between gap-5">
              <div className="space-y-2">
                <p className="text-xs font-medium text-zinc-400">
                  {submittedReceipt.tesseraQrImage
                    ? 'Codice a barre e QR Code associati alla tessera (da mostrare in Reception)'
                    : 'Codice a barre associato al Codice Fiscale (da mostrare in Reception)'}
                </p>
                <div className="flex flex-wrap items-start gap-4">
                  <CfBarcode
                    cf={submittedReceipt.cf}
                    memberName={`${submittedReceipt.cognome} ${submittedReceipt.nome}`}
                    mode="barcode"
                  />
                  {submittedReceipt.tesseraQrImage && (
                    <CfBarcode
                      cf={submittedReceipt.cf}
                      memberName={`${submittedReceipt.cognome} ${submittedReceipt.nome}`}
                      mode="qr"
                      customQrDataUrl={submittedReceipt.tesseraQrImage}
                      customQrText={submittedReceipt.tesseraQrText}
                    />
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-3 shrink-0">
                {admin && (
                  <button
                    type="button"
                    disabled={downloadingPdf}
                    onClick={() => void handleDownloadSocioPdf(submittedReceipt)}
                    className="inline-flex items-center justify-center gap-2 min-h-[42px] px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
                  >
                    {downloadingPdf ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <FileDown className="w-4 h-4" />
                    )}
                    Scarica Modulo PDF
                  </button>
                )}
                {user && !admin && !sharedAccess && (
                  <button
                    type="button"
                    onClick={() => {
                      setSubmittedReceipt(null);
                      handleSwitchTab('archivio');
                    }}
                    className="inline-flex items-center justify-center min-h-[42px] px-4 py-2.5 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Vedi Le Mie Tessere
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => goToCleanForm()}
                  className="inline-flex items-center justify-center min-h-[42px] px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                >
                  Nuova registrazione
                </button>
              </div>
            </div>
          </section>
        )}

        {toast && (
          <div
            role="status"
            className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 text-sm rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-4"
          >
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{toast.message}</span>
            </div>
            <div className="flex items-center gap-3">
              {admin && toast.socioForPdf && (
                <button
                  type="button"
                  disabled={downloadingPdf}
                  onClick={() => void handleDownloadSocioPdf(toast.socioForPdf!)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-semibold rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
                >
                  {downloadingPdf ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FileDown className="w-3.5 h-3.5" />
                  )}
                  Scarica PDF
                </button>
              )}
              <button
                type="button"
                onClick={() => setToast(null)}
                aria-label="Chiudi avviso"
                className="text-emerald-300 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {activeTab === 'form' || sharedAccess ? (
          <SocioForm
            user={user}
            isAdmin={admin}
            signingIn={signingIn}
            associationSettings={associationSettings}
            editingSocio={editingSocio}
            resetNonce={formResetNonce}
            adminSociList={
              loadedLimit === null && soci.length > 0
                ? soci
                : adminQuickSoci ?? soci
            }
            onEnsureAdminSoci={ensureAdminQuickSoci}
            onOpenSocioCard={handleEditSocio}
            onCancelEdit={() => goToCleanForm()}
            onSaved={handleSaved}
            onNotify={(message) => setToast({ message })}
            onSignIn={() => handleSignIn()}
            onOpenAlternativeAccess={() => openAccessModal(true)}
          />
        ) : user && admin && activeTab === 'libroSoci' ? (
          <LibroSociView
            soci={soci}
            totalCount={Math.max(totalSociCount ?? 0, soci.length)}
            hasMoreOnServer={
              loadedLimit !== null &&
              totalSociCount !== null &&
              soci.length < totalSociCount
            }
            loading={loadingSoci}
            error={sociError}
            associationSettings={associationSettings}
            onEditSocio={handleEditSocio}
            onLoadAll={() => {
              setLoadedLimit(null);
              if (user?.uid && admin) {
                saveLoadedLimitPref(user.uid, null);
              }
            }}
            onExportAll={fetchAllSociForExport}
            onGoToLineup={() => handleSwitchTab('archivio')}
            onNotify={(message) => setToast({ message })}
          />
        ) : user ? (
          <LineupArchivio
            viewMode={admin && activeTab === 'scadenze' ? 'expiring' : 'all'}
            user={user}
            isAdmin={admin}
            associationSettings={associationSettings}
            soci={admin && activeTab === 'scadenze' ? expiringMergedSoci : soci}
            loadedCount={soci.length}
            expiringScanComplete={expiringScanComplete}
            expiringScanning={expiringScanning}
            totalCount={
              admin ? Math.max(totalSociCount ?? 0, soci.length) : soci.length
            }
            hasMoreOnServer={
              admin &&
              loadedLimit !== null &&
              totalSociCount !== null &&
              soci.length < totalSociCount
            }
            loading={loadingSoci}
            error={sociError}
            onEditSocio={handleEditSocio}
            onGoToForm={() => goToCleanForm()}
            onBackToLineup={() => handleSwitchTab('archivio')}
            onLoadMore={() =>
              setLoadedLimit((prev) => {
                const next = prev === null ? null : prev + ADMIN_LOAD_STEP;
                if (user?.uid && admin) {
                  saveLoadedLimitPref(user.uid, next);
                }
                return next;
              })
            }
            onLoadAll={() => {
              setLoadedLimit(null);
              if (user?.uid && admin) {
                saveLoadedLimitPref(user.uid, null);
              }
            }}
            onExportAll={fetchAllSociForExport}
            onLookupCf={lookupSocioByCf}
            onRefreshCount={refreshTotalSociCount}
            onRefreshExpiring={handleRefreshExpiring}
            onExpiringItemChanged={handleMutateExpiringSocio}
            onNotify={(message) => setToast({ message })}
          />
        ) : null}
      </main>

      <footer className="border-t border-[#272b36] py-5 text-xs text-zinc-500">
        <div className="max-w-[1220px] mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-center sm:text-left">
          <div>APS DIS_ASTER · Via IV Novembre, Crema (CR) · CF 91046610191</div>
          {user && (
            <div className="flex flex-wrap items-center justify-center gap-3 text-zinc-400">
              <span className="truncate max-w-[260px]">
                {sharedAccess
                  ? `Accesso alternativo (${SHARED_ACCESS_EMAIL})`
                  : user.email}
              </span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="text-amber-400 hover:text-amber-300 font-medium underline underline-offset-4 cursor-pointer"
              >
                Esci dall&apos;account
              </button>
            </div>
          )}
        </div>
      </footer>
      <AuthAccessModal
        open={authModalOpen}
        initialShowAlternative={authModalAlternative}
        signingIn={signingIn}
        error={authError}
        alternativeDisabledByConsole={altAuthDisabledByConsole}
        onClose={() => setAuthModalOpen(false)}
        onSignInGoogle={handleSignIn}
        onSignInAlternative={handleAlternativeSignIn}
        onClearError={() => {
          setAuthError(null);
          setAltAuthDisabledByConsole(false);
        }}
      />
      <OfflineIndicator />
    </div>
  );
}
