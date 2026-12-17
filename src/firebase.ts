import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInAnonymously,
  signInWithPopup,
  signOut,
  type User,
  type UserCredential,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
let dbInstance: Firestore;
try {
  dbInstance = initializeFirestore(
    app,
    {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
    },
    firebaseConfig.firestoreDatabaseId
  );
} catch {
  dbInstance = getFirestore(app, firebaseConfig.firestoreDatabaseId);
}
export const db = dbInstance;
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

interface PopupAttemptToken {
  settled: boolean;
}

interface InternalAuthPopup {
  close: () => void;
  [key: string]: unknown;
}

interface InternalPopupResolver {
  originValidationPromises?: Record<string, Promise<void>>;
  _openPopup?: (
    authInstance: unknown,
    provider: unknown,
    authType: unknown,
    eventId: string
  ) => Promise<InternalAuthPopup>;
  _originValidation?: (authInstance: unknown) => Promise<void>;
  _isIframeWebStorageSupported?: (
    authInstance: unknown,
    cb: (isSupported: boolean) => void
  ) => void;
}

const PATCHED_RESOLVER_SYM = Symbol.for('__aps_disaster_safe_popup_resolver__');
const ACTIVE_POPUP_TOKEN_SYM = Symbol.for('__aps_disaster_active_popup_token__');

function getGlobalPopupState(): { token: PopupAttemptToken | null } {
  const g = globalThis as Record<symbol, { token: PopupAttemptToken | null }>;
  if (!g[ACTIVE_POPUP_TOKEN_SYM]) {
    g[ACTIVE_POPUP_TOKEN_SYM] = { token: null };
  }
  return g[ACTIVE_POPUP_TOKEN_SYM];
}

function installSafePopupResolverGuard() {
  const resolver = (auth as unknown as { _popupRedirectResolver?: InternalPopupResolver })
    ._popupRedirectResolver;
  if (!resolver) return;

  const target = (Object.getPrototypeOf(resolver) || resolver) as InternalPopupResolver &
    Record<symbol, boolean>;
  if (target[PATCHED_RESOLVER_SYM]) return;
  target[PATCHED_RESOLVER_SYM] = true;

  const origOpenPopup = target._openPopup;
  if (typeof origOpenPopup === 'function') {
    target._openPopup = async function (
      authInstance: unknown,
      provider: unknown,
      authType: unknown,
      eventId: string
    ) {
      const popupState = getGlobalPopupState();
      const attemptToken = popupState.token;
      const authWindow = await origOpenPopup.call(
        this,
        authInstance,
        provider,
        authType,
        eventId
      );
      if (authWindow && typeof authWindow.close === 'function' && attemptToken) {
        const origClose = authWindow.close.bind(authWindow);
        authWindow.close = () => {
          attemptToken.settled = true;
          origClose();
        };
      }
      return authWindow;
    };
  }

  const origOriginValidation = target._originValidation;
  if (typeof origOriginValidation === 'function') {
    target._originValidation = function (authInstance: unknown) {
      const attemptToken = getGlobalPopupState().token;
      return Promise.resolve(origOriginValidation.call(this, authInstance)).catch(
        (err: unknown) => {
          const authWithKey = authInstance as { _key?: () => string };
          const resolverSelf = this as InternalPopupResolver;
          if (
            resolverSelf.originValidationPromises &&
            typeof authWithKey?._key === 'function'
          ) {
            delete resolverSelf.originValidationPromises[authWithKey._key()];
          }
          // Avoid triggering PopupOperation.reject() after its pendingPromise was already cleared
          if (attemptToken && !attemptToken.settled) {
            throw err;
          }
        }
      );
    };
  }

  const origWebStorageCheck = target._isIframeWebStorageSupported;
  if (typeof origWebStorageCheck === 'function') {
    target._isIframeWebStorageSupported = function (
      authInstance: unknown,
      cb: (isSupported: boolean) => void
    ) {
      const attemptToken = getGlobalPopupState().token;
      return origWebStorageCheck.call(this, authInstance, (isSupported: boolean) => {
        if (attemptToken && attemptToken.settled) {
          return;
        }
        cb(isSupported);
      });
    };
  }
}

installSafePopupResolverGuard();

export const ADMIN_EMAILS = [
  'paciu17@gmail.com',
  'disastercircolo@gmail.com',
] as const;

export const SHARED_ACCESS_EMAIL = 'iscrittidisaster@gmail.com';

export function isUserAdmin(user: User | null): boolean {
  if (!user || !user.email || !user.emailVerified) return false;
  return (ADMIN_EMAILS as readonly string[]).includes(user.email.toLowerCase());
}

export function isSharedAccessUser(user: User | null): boolean {
  if (!user) return false;
  if (user.isAnonymous) return true;
  return user.email?.trim().toLowerCase() === SHARED_ACCESS_EMAIL;
}

export function canSubmitRegistration(user: User | null): boolean {
  if (!user) return false;
  if (user.isAnonymous) return true;
  return Boolean(user.emailVerified);
}

let activeSignInPromise: Promise<UserCredential> | null = null;

export async function signInWithGoogle(loginHint?: string): Promise<UserCredential> {
  if (activeSignInPromise) {
    return activeSignInPromise;
  }

  installSafePopupResolverGuard();
  const token: PopupAttemptToken = { settled: false };
  const popupState = getGlobalPopupState();
  popupState.token = token;

  const provider = loginHint
    ? (() => {
        const p = new GoogleAuthProvider();
        p.setCustomParameters({
          prompt: 'select_account',
          login_hint: loginHint,
        });
        return p;
      })()
    : googleProvider;

  const promise = signInWithPopup(auth, provider).finally(() => {
    token.settled = true;
    if (popupState.token === token) {
      popupState.token = null;
    }
    if (activeSignInPromise === promise) {
      activeSignInPromise = null;
    }
  });

  activeSignInPromise = promise;
  return promise;
}

export async function signInWithAlternativeAccess(): Promise<UserCredential> {
  if (activeSignInPromise) {
    return activeSignInPromise;
  }

  const promise = signInAnonymously(auth).finally(() => {
    if (activeSignInPromise === promise) {
      activeSignInPromise = null;
    }
  });

  activeSignInPromise = promise;
  return promise;
}

export async function signOutUser() {
  return signOut(auth);
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

testConnection();
