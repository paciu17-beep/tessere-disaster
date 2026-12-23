import JSZip from 'jszip';
import type { ImportedRowPreview } from '../types';
import { decodeCodiceFiscale } from './codiceFiscaleCodec';
import {
  DEFAULT_ACSI_ASSICURAZIONE,
  DEFAULT_ACSI_DISCIPLINE_ACSI,
  DEFAULT_ACSI_QUALIFICA,
  normalizePhoneNumber,
  parseExcelRows,
} from './validation';

export interface AcsiSyncMemberData {
  cognome: string;
  nome: string;
  cf: string;
  email: string;
  telefono: string;
  dataNascita?: string;
  luogoNascita?: string;
  sesso?: string;
  senzaCfItaliano?: boolean;
  tipoTesseraAcsi?: string;
  personaConDisabilita?: boolean;
  dataCertificatoMedico?: string;
  qualificaAcsi?: string;
  disciplineAcsi?: string[];
  disciplineConi?: string[];
  assicurazioneAcsi?: string;
  consenso24?: 'Presto il consenso' | 'Non presto' | '';
  consenso25?: 'Presto il consenso' | 'Non presto' | '';
  autorizzazioneImmagine?: 'Autorizzo' | 'Non autorizzo' | '';
}

export interface AcsiExtractorOptions {
  clubId: string;
  apiBaseUrl: string;
  enrolledState: string;
  totalPages: number;
  includeDetails: boolean;
}

const IGNORED_NESTED_KEYS = new Set([
  'club',
  'sportingclub',
  'sporting_club',
  'association',
  'sodalizio',
  'entity',
  'committee',
  'comitato',
  'federation',
  'company',
  'organization',
  'admin',
  'creator',
  'created_by',
  'updated_by',
  'insurance',
  'assicurazione',
]);

const PRIORITY_NESTED_KEYS = [
  'detail',
  'details',
  'view',
  'data',
  'result',
  'item',
  'record',
  'user',
  'anagrafica',
  'enrolled_user',
  'enrolledUser',
  'enrolled_user_draft',
  'enrolledUserDraft',
  'member',
  'socio',
  'person',
  'persona',
  'profile',
  'profilo',
  'contacts',
  'contatti',
  'contact',
];

function collectFlattenedScalarFields(
  source: unknown,
  target: Record<string, unknown>,
  depth = 0
): void {
  if (!source || typeof source !== 'object' || depth > 5) return;

  if (Array.isArray(source)) {
    for (const entry of source) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const obj = entry as Record<string, unknown>;
        // Handle [{ type: 'email'|'mobile'|..., value: '...' }] contact lists
        const typeStr = String(obj.type ?? obj.kind ?? obj.label ?? obj.name ?? '').toLowerCase();
        const val = obj.value ?? obj.valore ?? obj.text ?? obj.contact ?? obj.address ?? obj.number;
        if (typeStr && val !== undefined && val !== null && String(val).trim() !== '') {
          if (/mail|pec/i.test(typeStr) && !target.email) {
            target.email = val;
          } else if (/cell|mobile|phone|tel/i.test(typeStr) && !target.cellulare) {
            target.cellulare = val;
          }
        }
        collectFlattenedScalarFields(obj, target, depth + 1);
      }
    }
    return;
  }

  const obj = source as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    if (typeof v !== 'object') {
      if (
        String(v).trim() !== '' &&
        (target[k] === undefined || target[k] === null || String(target[k]).trim() === '')
      ) {
        target[k] = v;
      }
    }
  }

  // First traverse priority nested member/detail keys
  for (const key of PRIORITY_NESTED_KEYS) {
    if (obj[key] && typeof obj[key] === 'object') {
      collectFlattenedScalarFields(obj[key], target, depth + 1);
    }
  }

  // Then traverse any other non-club object/array properties
  for (const [k, v] of Object.entries(obj)) {
    if (!v || typeof v !== 'object') continue;
    if (PRIORITY_NESTED_KEYS.includes(k)) continue;
    if (IGNORED_NESTED_KEYS.has(k.toLowerCase())) continue;
    collectFlattenedScalarFields(v, target, depth + 1);
  }
}

function flattenAcsiRecord(record: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  collectFlattenedScalarFields(record, merged, 0);

  // Normalize common ACSI view/index aliases before passing to parseExcelRows
  const pickFirst = (keys: string[], regexFallback?: RegExp): unknown => {
    for (const k of keys) {
      const found = Object.keys(merged).find(
        (mk) => mk.toLowerCase() === k.toLowerCase()
      );
      if (
        found &&
        merged[found] !== undefined &&
        merged[found] !== null &&
        String(merged[found]).trim() !== ''
      ) {
        return merged[found];
      }
    }
    if (regexFallback) {
      const found = Object.keys(merged).find((mk) => {
        if (!regexFallback.test(mk)) return false;
        const val = merged[mk];
        return val !== undefined && val !== null && String(val).trim() !== '';
      });
      if (found) return merged[found];
    }
    return undefined;
  };

  const out: Record<string, unknown> = { ...merged };
  const surname = pickFirst(['surname', 'cognome', 'last_name', 'lastName']);
  const name = pickFirst(['name', 'nome', 'first_name', 'firstName']);
  const taxcode = pickFirst([
    'taxcode',
    'tax_code',
    'fiscal_code',
    'fiscalcode',
    'codice_fiscale',
    'codiceFiscale',
    'cf',
  ]);
  const email = pickFirst(
    [
      'email',
      'e_mail',
      'e-mail',
      'email_address',
      'emailaddress',
      'mail',
      'mail_address',
      'user_email',
      'pec',
      'recapito_email',
      'contatto_email',
    ],
    /^(?!.*(?:club|sodalizio|assoc|admin)).*(?:e[-_]?mail|pec)/i
  );
  const phone = pickFirst(
    [
      'cellulare',
      'numero_cellulare',
      'num_cellulare',
      'cell',
      'cellphone',
      'cell_phone',
      'cellnumber',
      'cell_number',
      'mobile',
      'mobilephone',
      'mobile_phone',
      'mobilenumber',
      'mobile_number',
      'telefono',
      'numero_telefono',
      'tel',
      'phone',
      'phonenumber',
      'phone_number',
      'telephone',
      'telephone_number',
      'tel_cellulare',
      'recapito_telefonico',
      'whatsapp',
    ],
    /^(?!.*(?:fax|club|sodalizio|assoc|id|code|pref)).*(?:cell|mobile|phone|telefono|\btel\b|whatsapp)/i
  );
  const id = pickFirst(['id', 'idenrolleduser', 'id_enrolled_user']);
  const cardnumber = pickFirst(['cardnumber', 'card_number', 'tessera', 'numero_tessera']);
  const validFrom = pickFirst([
    'valid_from',
    'validfrom',
    'valida_dal',
    'valido_dal',
    'valida dal',
    'valido dal',
    'validity_start',
    'start_date',
  ]);
  const createdAt = pickFirst([
    'created_at',
    'createdAt',
    'inseriti_il',
    'inserito_il',
    'inseriti il',
    'inserito il',
    'inserted_at',
    'data_registrazione',
    'date',
  ]);

  if (surname !== undefined) out.surname = surname;
  if (name !== undefined) out.name = name;
  if (taxcode !== undefined) out.taxcode = taxcode;
  if (email !== undefined) out.email = email;
  if (phone !== undefined) out.telefono = phone;
  if (id !== undefined) out.id = id;
  if (cardnumber !== undefined) out.cardnumber = cardnumber;
  if (validFrom !== undefined) out.valid_from = validFrom;
  if (createdAt !== undefined) out.created_at = createdAt;

  return out;
}

export function extractAcsiArrayFromJson(parsed: unknown): Record<string, unknown>[] {
  if (Array.isArray(parsed)) {
    return parsed.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === 'object' && !Array.isArray(item)
    );
  }

  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const candidateKeys = ['data', 'items', 'rows', 'results', 'records', 'tesserati', 'soci'];
    for (const k of candidateKeys) {
      const val = obj[k];
      if (Array.isArray(val)) {
        return extractAcsiArrayFromJson(val);
      }
      if (val && typeof val === 'object') {
        const nested = extractAcsiArrayFromJson(val);
        if (nested.length > 0) return nested;
      }
    }

    // Single socio / view response object
    if (
      obj.taxcode !== undefined ||
      obj.cf !== undefined ||
      obj.codice_fiscale !== undefined ||
      obj.surname !== undefined ||
      obj.cognome !== undefined
    ) {
      return [obj];
    }
  }

  return [];
}

export function parseAcsiJsonToRows(rawInput: string | unknown): ImportedRowPreview[] {
  const parsed =
    typeof rawInput === 'string' ? JSON.parse(rawInput.trim()) : rawInput;
  const records = extractAcsiArrayFromJson(parsed);
  if (records.length === 0) return [];
  const normalizedRecords = records.map(flattenAcsiRecord);
  return parseExcelRows(normalizedRecords);
}

export function buildAcsiExtractorScript(options: AcsiExtractorOptions): string {
  const clubId = (options.clubId || '129056').replace(/[^0-9]/g, '') || '129056';
  const totalPages = Math.max(1, Math.min(500, Math.floor(options.totalPages || 1)));
  const apiBase = (options.apiBaseUrl || 'https://www.acsionline.org/api').replace(/\/+$/, '');
  const state = options.enrolledState || 'In Bozza';
  const includeDetails = Boolean(options.includeDetails);

  return `(async () => {
  const CLUB_ID = ${JSON.stringify(clubId)};
  const TOTAL_PAGES = ${totalPages};
  const FALLBACK_API_BASE = ${JSON.stringify(apiBase)};
  const ENROLLED_STATE = ${JSON.stringify(state)};
  const INCLUDE_DETAILS = ${JSON.stringify(includeDetails)};

  if (!/(^|\\.)acsionline\\.org$/i.test(window.location.hostname)) {
    console.warn('[DIS_ASTER ACSI] Apri prima la scheda https://www.acsionline.org (Tesseramenti in Bozza) ed esegui lo script lì.');
    return;
  }

  try {
    if (typeof performance?.setResourceTimingBufferSize === 'function') {
      performance.setResourceTimingBufferSize(1000);
    }
  } catch {}

  const normalizeOrigin = (urlStr) => {
    try {
      const u = new URL(urlStr, window.location.origin);
      if (
        /^(www\\.)?acsionline\\.org$/i.test(u.hostname) &&
        /^(www\\.)?acsionline\\.org$/i.test(window.location.hostname) &&
        u.origin !== window.location.origin
      ) {
        return (window.location.origin + u.pathname + u.search).replace(/\\/+$/, '');
      }
      return u.toString().replace(/\\/+$/, '');
    } catch {
      return urlStr;
    }
  };

  const detectIndexUrl = () => {
    try {
      const entries = performance.getEntriesByType('resource') || [];
      const hit = [...entries].reverse().find((e) =>
        typeof e.name === 'string' &&
        (e.name.includes('enrolled-user-draft/index') ||
          e.name.includes('enrolled-user-draft/') ||
          e.name.includes('enrolled-user/index'))
      );
      if (hit) return hit.name;
    } catch {}
    return '';
  };

  const detectCandidateBasesFromPerformance = () => {
    const found = [];
    try {
      const entries = performance.getEntriesByType('resource') || [];
      for (const e of [...entries].reverse()) {
        if (typeof e.name !== 'string') continue;
        const isApiCall =
          e.initiatorType === 'fetch' ||
          e.initiatorType === 'xmlhttprequest' ||
          /\\/api(\\/|$)/i.test(e.name);
        if (!isApiCall) continue;
        try {
          const u = new URL(e.name, window.location.origin);
          if (!/acsionline\\.org$/i.test(u.hostname)) continue;
          const m = u.pathname.match(/^(.*?\\/api(?:\\/v\\d+)?)(\\/|$)/i);
          if (m && m[1]) {
            found.push(u.origin + m[1]);
          } else if (u.hostname.startsWith('api.')) {
            found.push(u.origin);
            found.push(u.origin + '/api');
          }
        } catch {}
      }
    } catch {}
    return found;
  };

  const detectFromLoadedScripts = async () => {
    const bases = [];
    let draftRelPath = '';
    try {
      const scripts = [...document.querySelectorAll('script[src]')]
        .map((s) => s.src)
        .filter((src) => {
          try {
            return new URL(src, window.location.origin).origin === window.location.origin;
          } catch {
            return false;
          }
        });
      for (const src of scripts.slice(0, 15)) {
        try {
          const res = await fetch(src);
          if (!res.ok) continue;
          const txt = await res.text();
          if (!txt.includes('enrolled-user') && !txt.includes('acsionline')) continue;
          const urlMatches = txt.match(/https?:\\/\\/[a-z0-9.-]*acsionline\\.org(?:\\/[a-z0-9._~:/?#[\\]@!$&'()*+,;=-]*)?/gi) || [];
          for (const raw of urlMatches) {
            try {
              const u = new URL(raw);
              if (/\\/api/i.test(u.pathname) || u.hostname.startsWith('api.')) {
                const apiMatch = u.pathname.match(/^(.*?\\/api(?:\\/v\\d+)?)(\\/|$)/i);
                bases.push(apiMatch ? u.origin + apiMatch[1] : u.origin + u.pathname.replace(/\\/+$/, ''));
              }
            } catch {}
          }
          const envMatches = txt.match(/(?:apiUrl|apiBase|baseURL|api_url|VUE_APP_API[^:=]*|VITE_API[^:=]*)\\s*[:=]\\s*['"]([^'"]+)['"]/gi) || [];
          for (const em of envMatches) {
            const qm = em.match(/['"]([^'"]+)['"]/);
            if (qm && qm[1]) {
              try {
                const resolved = new URL(qm[1], window.location.origin);
                bases.push(resolved.toString().replace(/\\/+$/, ''));
              } catch {}
            }
          }
          const pathMatch = txt.match(/['"]([^'"]*enrolled-user-draft\\/index)['"]/);
          if (pathMatch && pathMatch[1]) {
            draftRelPath = pathMatch[1];
          }
        } catch {}
      }
    } catch {}
    return { bases, draftRelPath };
  };

  const detectToken = () => {
    const storages = [window.localStorage, window.sessionStorage];
    for (const st of storages) {
      try {
        for (let i = 0; i < st.length; i++) {
          const k = st.key(i);
          if (!k) continue;
          const v = st.getItem(k) || '';
          if (/^Bearer\\s+eyJ/i.test(v)) return v.trim();
          if (/^eyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\./.test(v)) return 'Bearer ' + v.trim();
          if (v.startsWith('{')) {
            try {
              const obj = JSON.parse(v);
              const t = obj?.token || obj?.access_token || obj?.jwt || obj?.data?.token;
              if (typeof t === 'string' && t.length > 20) {
                return t.startsWith('Bearer ') ? t : 'Bearer ' + t;
              }
            } catch {}
          }
        }
      } catch {}
    }
    return '';
  };

  let authHeader = detectToken();

  const waitForLiveEnrolledRequest = () =>
    new Promise((resolve, reject) => {
      console.warn(
        '[DIS_ASTER ACSI] Clicca ora nel menu di ACSI su "Tesseramenti in Bozza" (oppure cambia pagina 1 -> 2 o premi Cerca): catturo la richiesta in automatico!'
      );
      let settled = false;
      const origFetch = window.fetch.bind(window);
      const origOpen = XMLHttpRequest.prototype.open;
      const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
      const origSend = XMLHttpRequest.prototype.send;

      const cleanup = () => {
        window.fetch = origFetch;
        XMLHttpRequest.prototype.open = origOpen;
        XMLHttpRequest.prototype.setRequestHeader = origSetHeader;
        XMLHttpRequest.prototype.send = origSend;
      };

      const timeoutId = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(new Error('Tempo scaduto in attesa che venga aperta la lista Tesseramenti in Bozza.'));
        }
      }, 180000);

      const maybeCapture = (rawUrl, capturedAuth) => {
        if (settled || !rawUrl) return;
        const urlStr = String(rawUrl);
        const matchesEnrolled = /enrolled-user(-draft)?\\/(index|list)/i.test(urlStr);
        const matchesPagedClub =
          /idsportingclub=/i.test(urlStr) &&
          /page=/i.test(urlStr) &&
          !/\\/view\\b/i.test(urlStr);
        if (!matchesEnrolled && !matchesPagedClub) return;
        settled = true;
        clearTimeout(timeoutId);
        cleanup();
        resolve({ url: urlStr, auth: capturedAuth || '' });
      };

      const readHeaderFromHeaders = (headersObj, name) => {
        if (!headersObj) return '';
        try {
          if (typeof headersObj.get === 'function') {
            return headersObj.get(name) || headersObj.get(name.toLowerCase()) || '';
          }
          for (const k of Object.keys(headersObj)) {
            if (k.toLowerCase() === name.toLowerCase()) return String(headersObj[k] || '');
          }
        } catch {}
        return '';
      };

      window.fetch = function (input, init) {
        try {
          const u = typeof input === 'string' ? input : input?.url || '';
          const a = readHeaderFromHeaders(init?.headers, 'authorization') || readHeaderFromHeaders(input?.headers, 'authorization');
          maybeCapture(u, a);
        } catch {}
        return origFetch(input, init);
      };

      XMLHttpRequest.prototype.open = function (method, url) {
        try {
          this.__disUrl = url;
          this.__disHeaders = {};
        } catch {}
        return origOpen.apply(this, arguments);
      };

      XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
        try {
          if (this.__disHeaders) this.__disHeaders[String(k).toLowerCase()] = String(v);
        } catch {}
        return origSetHeader.apply(this, arguments);
      };

      XMLHttpRequest.prototype.send = function () {
        try {
          maybeCapture(this.__disUrl, this.__disHeaders?.authorization || '');
        } catch {}
        return origSend.apply(this, arguments);
      };
    });

  const buildFetchHeaders = () => {
    const h = { Accept: 'application/json' };
    if (authHeader) h.Authorization = authHeader;
    return h;
  };

  const fetchJson = async (url) => {
    const targetUrl = normalizeOrigin(url);
    const res = await fetch(targetUrl, {
      method: 'GET',
      mode: 'cors',
      credentials: 'same-origin',
      headers: buildFetchHeaders(),
    });
    if (!res.ok) {
      const err = new Error('HTTP ' + res.status + ' su ' + targetUrl);
      err.status = res.status;
      throw err;
    }
    return res.json();
  };

  const detectedUrl = detectIndexUrl();
  let apiPrefix = '';
  let indexPath = '/enrolled-user-draft/index';
  let baseQuery = new URLSearchParams({ idsportingclub: CLUB_ID });
  let firstPageJson = null;

  if (detectedUrl) {
    try {
      const u = new URL(normalizeOrigin(detectedUrl));
      const m = u.pathname.match(/^(.*?)(\\/enrolled-user(?:-draft)?\\/index)/i);
      if (m) {
        apiPrefix = m[1] ? u.origin + m[1] : u.origin;
        indexPath = m[2];
        baseQuery = new URLSearchParams(u.search);
      } else {
        apiPrefix = (u.origin + u.pathname.replace(/\\/enrolled-user-draft\\/.*$/, '')).replace(/\\/+$/, '');
      }
    } catch {}
  }

  if (!apiPrefix) {
    console.log('[DIS_ASTER ACSI] Ricerca automatica indirizzo API ACSI in corso...');
    const perfBases = detectCandidateBasesFromPerformance();
    const scriptInfo = await detectFromLoadedScripts();
    if (scriptInfo.draftRelPath) {
      const rel = scriptInfo.draftRelPath.startsWith('/') ? scriptInfo.draftRelPath : '/' + scriptInfo.draftRelPath;
      if (rel.includes('/enrolled-user')) indexPath = rel;
    }
    const candidates = [
      ...new Set(
        [
          ...perfBases,
          ...scriptInfo.bases,
          normalizeOrigin(FALLBACK_API_BASE),
          window.location.origin + '/api',
          window.location.origin + '/api/v1',
          window.location.origin + '/be/api',
          window.location.origin + '/backend/api',
          window.location.origin,
          'https://api.acsionline.org/api',
          'https://api.acsionline.org',
        ]
          .map((b) => normalizeOrigin(String(b || '').replace(/\\/+$/, '')))
          .filter(Boolean)
      ),
    ];

    for (const candidate of candidates) {
      const cleanBase = candidate.replace(/\\/+$/, '');
      const cleanPath = indexPath.startsWith('/') ? indexPath : '/' + indexPath;
      const probePath =
        cleanBase.endsWith('/api') && cleanPath.startsWith('/api/')
          ? cleanPath.slice(4)
          : cleanPath;
      const q = new URLSearchParams(baseQuery);
      q.set('page', '1');
      if (!q.get('idsportingclub')) q.set('idsportingclub', CLUB_ID);
      const testUrl = cleanBase + probePath + '?' + q.toString();
      try {
        firstPageJson = await fetchJson(testUrl);
        apiPrefix = cleanBase;
        indexPath = probePath;
        break;
      } catch (err) {
        if (err && (err.status === 401 || err.status === 403)) {
          apiPrefix = cleanBase;
          indexPath = probePath;
          break;
        }
      }
    }
  }

  if (!apiPrefix || (!firstPageJson && !authHeader)) {
    try {
      const live = await waitForLiveEnrolledRequest();
      if (live.auth && !authHeader) authHeader = live.auth;
      const u = new URL(normalizeOrigin(live.url));
      const m = u.pathname.match(/^(.*?)(\\/enrolled-user(?:-draft)?\\/(?:index|list))/i);
      if (m) {
        apiPrefix = (m[1] ? u.origin + m[1] : u.origin).replace(/\\/+$/, '');
        indexPath = m[2];
      } else {
        const lastSlash = u.pathname.lastIndexOf('/');
        apiPrefix = (u.origin + (lastSlash > 0 ? u.pathname.slice(0, lastSlash) : '')).replace(/\\/+$/, '');
        indexPath = lastSlash >= 0 ? u.pathname.slice(lastSlash) : u.pathname;
      }
      baseQuery = new URLSearchParams(u.search);
    } catch (waitErr) {
      console.error('[DIS_ASTER ACSI]', waitErr);
      return;
    }
  }

  if (!authHeader) {
    const entered = window.prompt(
      'Incolla il token Authorization (Bearer ...) copiato da Rete -> Intestazioni -> authorization:'
    );
    if (!entered || !entered.trim()) {
      console.warn('[DIS_ASTER ACSI] Operazione annullata: token mancante.');
      return;
    }
    authHeader = entered.trim().startsWith('Bearer ') ? entered.trim() : 'Bearer ' + entered.trim();
  }

  const viewPath = indexPath.replace(/\\/(index|list)$/i, '/view');
  const rows = [];
  console.log('[DIS_ASTER ACSI] Avvio estrazione pagine: 1..' + TOTAL_PAGES + ' da ' + apiPrefix + indexPath);

  try {
    for (let page = 1; page <= TOTAL_PAGES; page++) {
      const q = new URLSearchParams(baseQuery);
      q.set('page', String(page));
      if (!q.get('idsportingclub')) q.set('idsportingclub', CLUB_ID);
      const listUrl = apiPrefix + indexPath + '?' + q.toString();
      const json = page === 1 && firstPageJson ? firstPageJson : await fetchJson(listUrl);
      const pageItems = Array.isArray(json?.data)
        ? json.data
        : Array.isArray(json?.data?.data)
        ? json.data.data
        : Array.isArray(json)
        ? json
        : [];

      if (pageItems.length === 0) break;
      rows.push(...pageItems);
      console.log('[DIS_ASTER ACSI] Pagina ' + page + '/' + TOTAL_PAGES + ' -> ' + rows.length + ' tesserati');
      const rawLastPage = json?.last_page ?? json?.data?.last_page ?? json?.meta?.last_page ?? json?.pagination?.total_pages;
      const lastPage = Number(rawLastPage);
      if (Number.isFinite(lastPage) && lastPage >= 1 && page >= lastPage) break;
      if (page === TOTAL_PAGES && Number.isFinite(lastPage) && lastPage > TOTAL_PAGES) {
        console.warn('[DIS_ASTER ACSI] Attenzione: raggiunte ' + TOTAL_PAGES + ' pagine ma su ACSI ce ne sono ' + lastPage + '. Aumenta "Pagine max" nello strumento ACSI per non tagliare gli ultimi tesserati!');
      }
      await new Promise((r) => setTimeout(r, 120));
    }

    const unwrapDetailObject = (raw) => {
      let cur = raw;
      for (let d = 0; d < 4 && cur && typeof cur === 'object'; d++) {
        if (Array.isArray(cur)) {
          cur = cur.length > 0 ? cur[0] : null;
          continue;
        }
        if (cur.data && typeof cur.data === 'object' && !cur.taxcode && !cur.email && !cur.cellulare && !cur.phone && !cur.mobile) {
          cur = cur.data;
          continue;
        }
        if (cur.result && typeof cur.result === 'object' && !cur.taxcode && !cur.email) {
          cur = cur.result;
          continue;
        }
        if (cur.item && typeof cur.item === 'object' && !cur.taxcode && !cur.email) {
          cur = cur.item;
          continue;
        }
        break;
      }
      return cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : raw;
    };

    const extractDetailContacts = (obj, out = {}) => {
      if (!obj || typeof obj !== 'object') return out;
      if (Array.isArray(obj)) {
        for (const el of obj) extractDetailContacts(el, out);
        return out;
      }
      for (const [k, v] of Object.entries(obj)) {
        if (v !== null && v !== undefined && typeof v !== 'object') {
          const lk = k.toLowerCase();
          if (String(v).trim() !== '' && out[k] === undefined) {
            out[k] = v;
          }
          if (!out.email && /^(?!.*club).*(?:e[-_]?mail|pec)/i.test(lk) && String(v).includes('@')) {
            out.email = v;
          }
          if (!out.cellulare && /^(?!.*(?:fax|club|id|code|pref)).*(?:cell|mobile|phone|telefono|\\btel\\b)/i.test(lk) && /\\d{5,}/.test(String(v))) {
            out.cellulare = v;
          }
        }
      }
      for (const [k, v] of Object.entries(obj)) {
        if (v && typeof v === 'object' && !/^(club|sporting_?club|association|insurance)$/i.test(k)) {
          extractDetailContacts(v, out);
        }
      }
      return out;
    };

    const waitForLiveDetailCapture = (rowList) =>
      new Promise((resolve) => {
        console.warn(
          '[DIS_ASTER ACSI] Clicca ORA una volta sull’icona BLU (scheda) di un socio nella tabella ACSI: catturo la scheda completa e scarico email/cellulare per tutti!'
        );
        let settled = false;
        const origFetch = window.fetch.bind(window);
        const origOpen = XMLHttpRequest.prototype.open;
        const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
        const origSend = XMLHttpRequest.prototype.send;

        const cleanup = () => {
          window.fetch = origFetch;
          XMLHttpRequest.prototype.open = origOpen;
          XMLHttpRequest.prototype.setRequestHeader = origSetHeader;
          XMLHttpRequest.prototype.send = origSend;
        };

        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            cleanup();
            resolve(null);
          }
        }, 90000);

        const matchRowInText = (text) => {
          if (!text) return null;
          for (const r of rowList) {
            const candidates = [r?.id, r?.idenrolleduser, r?.id_enrolled_user, r?.taxcode]
              .map((v) => (v === undefined || v === null ? '' : String(v).trim()))
              .filter((v) => v.length >= 4);
            for (const tok of candidates) {
              if (text.includes(tok)) return { row: r, token: tok };
            }
          }
          return null;
        };

        const maybeCapture = (method, rawUrl, headersObj, bodyStr) => {
          if (settled || !rawUrl) return;
          const urlStr = normalizeOrigin(String(rawUrl));
          if (/enrolled-user(?:-draft)?\\/(?:index|list)/i.test(urlStr)) return;
          const hit = matchRowInText(urlStr + ' ' + (bodyStr || ''));
          const isDetailHint = /enrolled-user|view|edit|show|detail|member|user/i.test(urlStr);
          if (!hit && !isDetailHint) return;
          if (!hit) return;
          settled = true;
          clearTimeout(timer);
          cleanup();
          resolve({
            method: String(method || 'GET').toUpperCase(),
            url: urlStr,
            token: hit.token,
            body: bodyStr ? String(bodyStr) : '',
            headers: headersObj || {},
          });
        };

        const headersToObj = (h) => {
          const out = {};
          if (!h) return out;
          try {
            if (typeof h.forEach === 'function') {
              h.forEach((v, k) => { out[k] = v; });
            } else {
              for (const k of Object.keys(h)) out[k] = String(h[k]);
            }
          } catch {}
          return out;
        };

        window.fetch = function (input, init) {
          try {
            const u = typeof input === 'string' ? input : input?.url || '';
            const m = init?.method || input?.method || 'GET';
            const b = typeof init?.body === 'string' ? init.body : '';
            const h = { ...headersToObj(input?.headers), ...headersToObj(init?.headers) };
            maybeCapture(m, u, h, b);
          } catch {}
          return origFetch(input, init);
        };

        XMLHttpRequest.prototype.open = function (method, url) {
          try {
            this.__disDMethod = method;
            this.__disDUrl = url;
            this.__disDHeaders = {};
          } catch {}
          return origOpen.apply(this, arguments);
        };

        XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
          try {
            if (this.__disDHeaders) this.__disDHeaders[String(k)] = String(v);
          } catch {}
          return origSetHeader.apply(this, arguments);
        };

        XMLHttpRequest.prototype.send = function (body) {
          try {
            const b = typeof body === 'string' ? body : '';
            maybeCapture(this.__disDMethod, this.__disDUrl, this.__disDHeaders, b);
          } catch {}
          return origSend.apply(this, arguments);
        };
      });

    let resolvedDetailRunner = null;
    if (INCLUDE_DETAILS && rows.length > 0) {
      console.log('[DIS_ASTER ACSI] Scaricamento dettagli (email/telefono) per ' + rows.length + ' schede...');
      const clubParam = baseQuery.get('idsportingclub') || CLUB_ID;
      let perfViewBase = '';
      try {
        const entries = performance.getEntriesByType('resource') || [];
        const vHit = [...entries].reverse().find((e) => typeof e.name === 'string' && /\\/enrolled-user(?:-draft)?\\/(?:view|edit|show|detail|get)/i.test(e.name));
        if (vHit) {
          const vu = new URL(normalizeOrigin(vHit.name));
          perfViewBase = vu.origin + vu.pathname.replace(/\\/\\d+$/, '');
        }
      } catch {}

      const buildUrlRunners = (rid, itemState) => {
        const urls = [
          ...(perfViewBase
            ? [
                perfViewBase + '?' + new URLSearchParams({ id: String(rid), idsportingclub: clubParam, ...(itemState ? { enrolledstate: String(itemState) } : {}) }).toString(),
                perfViewBase + '?' + new URLSearchParams({ id: String(rid), idsportingclub: clubParam }).toString(),
                perfViewBase + '/' + encodeURIComponent(String(rid)),
              ]
            : []),
          apiPrefix + viewPath + '?' + new URLSearchParams({ id: String(rid), idsportingclub: clubParam, enrolledstate: String(itemState) }).toString(),
          apiPrefix + viewPath + '?' + new URLSearchParams({ id: String(rid), idsportingclub: clubParam }).toString(),
          apiPrefix + viewPath + '?' + new URLSearchParams({ id: String(rid) }).toString(),
          apiPrefix + viewPath + '/' + encodeURIComponent(String(rid)) + '?' + new URLSearchParams({ idsportingclub: clubParam }).toString(),
          apiPrefix + viewPath + '/' + encodeURIComponent(String(rid)),
          apiPrefix + viewPath.replace(/\\/view$/i, '/edit') + '?' + new URLSearchParams({ id: String(rid), idsportingclub: clubParam }).toString(),
          apiPrefix + viewPath.replace(/\\/view$/i, '/edit') + '/' + encodeURIComponent(String(rid)),
          apiPrefix + '/enrolled-user/view?' + new URLSearchParams({ id: String(rid), idsportingclub: clubParam }).toString(),
          apiPrefix + '/enrolled-user/edit?' + new URLSearchParams({ id: String(rid), idsportingclub: clubParam }).toString(),
          apiPrefix + '/enrolled-user-draft/show?' + new URLSearchParams({ id: String(rid), idsportingclub: clubParam }).toString(),
        ];
        return urls;
      };

      for (let i = 0; i < rows.length; i++) {
        const item = rows[i];
        const id = item?.id ?? item?.idenrolleduser ?? item?.id_enrolled_user;
        if (!id) continue;
        const itemState = item?.enrolledstate || item?.state || baseQuery.get('enrolledstate') || ENROLLED_STATE;

        let loaded = false;
        let lastErr = null;

        if (resolvedDetailRunner) {
          try {
            const rawDetail = await resolvedDetailRunner(id, item);
            const detailObj = unwrapDetailObject(rawDetail);
            const flatDetail = extractDetailContacts(detailObj, {});
            rows[i] = {
              ...item,
              ...(flatDetail && typeof flatDetail === 'object' ? flatDetail : {}),
              ...(detailObj && typeof detailObj === 'object' && !Array.isArray(detailObj) ? detailObj : {}),
              ...(item?.id !== undefined && item?.id !== null && String(item.id).trim() !== '' ? { id: item.id } : {}),
              detail: rawDetail,
            };
            loaded = true;
          } catch (err) {
            lastErr = err;
          }
        } else {
          const candidates = buildUrlRunners(id, itemState);
          for (let idx = 0; idx < candidates.length; idx++) {
            const candidateUrl = candidates[idx];
            try {
              const rawDetail = await fetchJson(candidateUrl);
              const detailObj = unwrapDetailObject(rawDetail);
              const flatDetail = extractDetailContacts(detailObj, {});
              rows[i] = {
                ...item,
                ...(flatDetail && typeof flatDetail === 'object' ? flatDetail : {}),
                ...(detailObj && typeof detailObj === 'object' && !Array.isArray(detailObj) ? detailObj : {}),
                ...(item?.id !== undefined && item?.id !== null && String(item.id).trim() !== '' ? { id: item.id } : {}),
                detail: rawDetail,
              };
              const runnerIdx = idx;
              resolvedDetailRunner = async (nextId, nextItem) => {
                const st = nextItem?.enrolledstate || nextItem?.state || baseQuery.get('enrolledstate') || ENROLLED_STATE;
                return fetchJson(buildUrlRunners(nextId, st)[runnerIdx]);
              };
              loaded = true;
              console.log('[DIS_ASTER ACSI] Endpoint scheda completa OK:', candidateUrl);
              break;
            } catch (err) {
              lastErr = err;
            }
          }

          if (!loaded && i === 0) {
            const captured = await waitForLiveDetailCapture(rows);
            if (captured) {
              console.log('[DIS_ASTER ACSI] Scheda catturata dal clic:', captured.method, captured.url);
              const makeRunner = (cap) => async (nextId, nextItem) => {
                const replacement = cap.token === String(nextItem?.taxcode || '')
                  ? String(nextItem?.taxcode || nextId)
                  : String(nextId);
                const nextUrl = cap.url.split(cap.token).join(encodeURIComponent(replacement));
                const nextBody = cap.body ? cap.body.split(cap.token).join(replacement) : undefined;
                const hdrs = { Accept: 'application/json', ...(cap.headers || {}) };
                if (authHeader && !hdrs.Authorization && !hdrs.authorization) {
                  hdrs.Authorization = authHeader;
                }
                const res = await fetch(nextUrl, {
                  method: cap.method || 'GET',
                  mode: 'cors',
                  credentials: 'same-origin',
                  headers: hdrs,
                  ...(nextBody && cap.method !== 'GET' && cap.method !== 'HEAD' ? { body: nextBody } : {}),
                });
                if (!res.ok) throw new Error('HTTP ' + res.status + ' su ' + nextUrl);
                return res.json();
              };
              resolvedDetailRunner = makeRunner(captured);
              try {
                const rawDetail = await resolvedDetailRunner(id, item);
                const detailObj = unwrapDetailObject(rawDetail);
                const flatDetail = extractDetailContacts(detailObj, {});
                rows[i] = {
                  ...item,
                  ...(flatDetail && typeof flatDetail === 'object' ? flatDetail : {}),
                  ...(detailObj && typeof detailObj === 'object' && !Array.isArray(detailObj) ? detailObj : {}),
                  ...(item?.id !== undefined && item?.id !== null && String(item.id).trim() !== '' ? { id: item.id } : {}),
                  detail: rawDetail,
                };
                loaded = true;
              } catch (err) {
                lastErr = err;
              }
            }
          }
        }

        if (!loaded) {
          console.warn('[DIS_ASTER ACSI] Dettaglio saltato per ID ' + id, lastErr);
        }
        if ((i + 1) % 25 === 0) {
          console.log('[DIS_ASTER ACSI] Dettagli: ' + (i + 1) + '/' + rows.length);
        }
        await new Promise((r) => setTimeout(r, 140));
      }
    }

    const withEmail = rows.filter((r) => Boolean(r?.email || r?.mail || r?.e_mail || r?.detail?.email)).length;
    const withPhone = rows.filter((r) => Boolean(r?.cellulare || r?.telefono || r?.mobile || r?.phone || r?.cell || r?.detail?.cellulare || r?.detail?.phone)).length;

    const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'acsi_tesserati_completi.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    console.log(
      '[DIS_ASTER ACSI] Completato! File scaricato: acsi_tesserati_completi.json (' +
        rows.length +
        ' record · con email: ' +
        withEmail +
        ' · con cellulare/tel: ' +
        withPhone +
        ')'
    );
  } catch (err) {
    console.error('[DIS_ASTER ACSI] Errore estrazione:', err);
    console.warn('[DIS_ASTER ACSI] Verifica di aver effettuato l’accesso su ' + window.location.origin + ' nella pagina Tesseramenti in Bozza e riprova.');
  }
})();`;
}

export function buildFillAcsiConsoleScript(member: AcsiSyncMemberData): string {
  const cfDecoded = member.cf ? decodeCodiceFiscale(member.cf) : null;
  const cleanedDiscAcsi = Array.isArray(member.disciplineAcsi)
    ? member.disciplineAcsi.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  const payload: AcsiSyncMemberData = {
    cognome: (member.cognome || '').trim().toUpperCase(),
    nome: (member.nome || '').trim().toUpperCase(),
    cf: (member.cf || '').trim().toUpperCase(),
    email: (member.email || '').trim().toLowerCase(),
    telefono: normalizePhoneNumber(member.telefono),
    dataNascita: member.dataNascita || cfDecoded?.dataNascita || '',
    luogoNascita: member.luogoNascita || cfDecoded?.luogoNascita || '',
    sesso: member.sesso || cfDecoded?.sesso || '',
    senzaCfItaliano: Boolean(member.senzaCfItaliano),
    tipoTesseraAcsi: (member.tipoTesseraAcsi || '').trim(),
    personaConDisabilita: Boolean(member.personaConDisabilita),
    dataCertificatoMedico: (member.dataCertificatoMedico || '').trim(),
    qualificaAcsi: (member.qualificaAcsi || '').trim() || DEFAULT_ACSI_QUALIFICA,
    disciplineAcsi:
      cleanedDiscAcsi.length > 0
        ? cleanedDiscAcsi
        : [...DEFAULT_ACSI_DISCIPLINE_ACSI],
    disciplineConi: Array.isArray(member.disciplineConi)
      ? member.disciplineConi.map((s) => String(s || '').trim()).filter(Boolean)
      : [],
    assicurazioneAcsi:
      (member.assicurazioneAcsi || '').trim() || DEFAULT_ACSI_ASSICURAZIONE,
    consenso24: member.consenso24 || '',
    consenso25: member.consenso25 || '',
    autorizzazioneImmagine: member.autorizzazioneImmagine || '',
  };

  return `(async () => {
  const data = ${JSON.stringify(payload)};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const esc = (v) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : String(v).replace(/"/g, '\\\\"'));
  const isVisible = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const isPlaceholder = (txt) => {
    const n = norm(txt);
    return !n || n.startsWith('seleziona') || n === 'scegli' || n === 'nessuna' || n === 'nessuno' || n === 'tutti';
  };
  const toIsoDate = (raw) => {
    const s = String(raw || '').trim();
    if (/^\\d{4}-\\d{2}-\\d{2}$/.test(s)) return s;
    const m = s.match(/^(\\d{1,2})[\\/\\-.](\\d{1,2})[\\/\\-.](\\d{4})$/);
    if (!m) return '';
    return m[3] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0');
  };
  const toItDate = (raw) => {
    const s = String(raw || '').trim();
    const m = s.match(/^(\\d{4})-(\\d{2})-(\\d{2})$/);
    if (m) return m[3] + '/' + m[2] + '/' + m[1];
    return s;
  };
  const splitPhone = (tel) => {
    const t = String(tel || '').trim();
    const m = t.match(/^(\\+\\d{1,4})\\s*(.*)$/);
    return m ? { prefix: m[1], local: m[2] } : { prefix: '+39', local: t };
  };
  const findFieldContainer = (el) => {
    let cur = el.parentElement;
    let best = el.parentElement;
    for (let i = 0; i < 4 && cur && cur !== document.body; i++) {
      const inputsCount = cur.querySelectorAll('input:not([type=hidden]):not([type=radio]):not([type=checkbox]), select').length;
      if (inputsCount > 2) break;
      best = cur;
      const lbl = cur.querySelector(':scope > label, :scope > div > label, :scope > span > label, .v-label, .control-label');
      if (lbl && norm(lbl.textContent)) break;
      cur = cur.parentElement;
    }
    return best;
  };
  const labelFor = (el) => {
    const id = el.id ? document.querySelector('label[for="' + esc(el.id) + '"]') : null;
    const parentLabel = el.closest('label');
    const container = findFieldContainer(el);
    const groupLabel = container ? container.querySelector('label, .v-label, .control-label') : null;
    const prevLbl = container && container.previousElementSibling && /label|span|p|div/i.test(container.previousElementSibling.tagName)
      && (container.previousElementSibling.textContent || '').trim().length <= 80
      ? container.previousElementSibling.textContent
      : '';
    return norm([
      id?.textContent,
      parentLabel?.textContent,
      groupLabel?.textContent,
      !id && !parentLabel && !groupLabel ? prevLbl : '',
      el.getAttribute('placeholder'),
      el.getAttribute('aria-label'),
      el.getAttribute('formcontrolname'),
      el.getAttribute('data-vv-name'),
      el.getAttribute('name'),
      el.id,
    ].filter(Boolean).join(' '));
  };
  const fireClick = (el) => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    el.click();
  };
  const setVal = (el, val) => {
    if (!el || val === undefined || val === null || val === '') return false;
    if (el.tagName === 'SELECT') return setSelectVal(el, val);
    const next = el.type === 'date' ? toIsoDate(val) : (el.type === 'text' && /data/i.test(labelFor(el)) ? toItDate(val) : String(val));
    if (!next) return false;
    el.focus?.();
    const proto = HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, next);
    else el.value = next;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    return true;
  };
  const matchOption = (opts, rawVal) => {
    const target = norm(rawVal);
    if (!target) return null;
    const tokens = target.split(' ').filter((w) => w.length >= 2 || /^\\d+$/.test(w));
    const validOpts = opts.filter((o) => {
      const on = norm(o.textContent || o.value);
      return on.length > 0 && !isPlaceholder(o.textContent || o.value);
    });
    return (
      validOpts.find((o) => norm(o.value) === target || norm(o.textContent) === target) ||
      validOpts.find((o) => {
        const on = norm(o.textContent);
        return on.includes(target) || (on.length >= 3 && target.includes(on));
      }) ||
      validOpts.find((o) => {
        if (tokens.length < 2) return false;
        const on = norm(o.textContent);
        return tokens.every((tk) => on.includes(tk));
      }) ||
      null
    );
  };
  const setSelectVal = (el, rawVal) => {
    if (!el || rawVal === undefined || rawVal === null || rawVal === '') return false;
    const opts = [...el.options];
    if (el.multiple && Array.isArray(rawVal)) {
      const wanted = rawVal.map((v) => norm(v)).filter(Boolean);
      let changed = false;
      for (const opt of opts) {
        const on = norm(opt.textContent || opt.value);
        const match = opt.value !== '' && on.length > 0 && !isPlaceholder(opt.textContent || opt.value) && wanted.some((w) => norm(opt.value) === w || on === w || on.includes(w));
        if (opt.selected !== match) { opt.selected = match; changed = true; }
      }
      if (changed) {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
      }
      return changed || opts.some((o) => o.selected && !isPlaceholder(o.textContent || o.value));
    }
    const found = matchOption(opts, Array.isArray(rawVal) ? rawVal[0] : rawVal);
    if (!found) return false;
    if (el.value === found.value) return true;
    const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    if (desc && desc.set) desc.set.call(el, found.value);
    else el.value = found.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    return true;
  };
  const isPhonePrefixSelect = (el, hint) => {
    if (el.tagName !== 'SELECT') return false;
    if (hint.includes('prefiss')) return true;
    return [...el.options].some((o) => {
      const txt = String(o.textContent || o.value || '').trim();
      return norm(txt).includes('39 italy') || /^\\+39\\b/.test(txt);
    });
  };
  const TRIGGER_SEL = '[role="combobox"], [aria-haspopup="listbox"], [aria-haspopup="true"], .ng-select-container, .ng-select, .p-dropdown, .p-multiselect, .select2-selection, .v-select, .vs__dropdown-toggle, mat-select, .multiselect__tags, .multiselect, .choices__inner, .dropdown-toggle, .custom-select, .react-select__control, [class*="select__control"], [class*="dropdown-toggle"], [class*="select-trigger"], [class*="dropdown-trigger"], [class*="multiselect"], input[readonly], button, [tabindex="0"]';
  const isActionBtnText = (tn) => /seleziona tutti|deseleziona|calcola|salva|chiudi|annulla/.test(tn);
  const isMainFormInput = (el) => {
    const h = labelFor(el);
    return /\\b(cognome|surname|nome|first name|codice fiscale|taxcode|email|e mail|telefono|cellulare|mobile|phone|certificato)\\b/.test(h);
  };
  const findTriggerInside = (scope, lbl) => {
    if (!scope) return null;
    const known = [...scope.querySelectorAll(TRIGGER_SEL)].filter((t) => {
      if (!isVisible(t) || t.tagName === 'SELECT' || t === lbl || t.contains(lbl)) return false;
      const tn = norm(t.textContent);
      if (isActionBtnText(tn)) return false;
      if (t.tagName === 'INPUT') {
        if (t.type !== 'text' && t.type !== 'search') return false;
        if (!t.readOnly && t.getAttribute('role') !== 'combobox' && !t.closest('.ng-select, .v-select, .multiselect, .p-dropdown, .p-multiselect, .choices, .select2')) return false;
        if (isMainFormInput(t)) return false;
      }
      if (t.tagName === 'BUTTON' && !tn && !t.querySelector('svg')) return false;
      return true;
    });
    if (known.length > 0) return known[0];
    const fallback = [...scope.querySelectorAll('div, span, a, p')].filter((t) => {
      if (!isVisible(t) || t === lbl || t.contains(lbl) || lbl.contains(t)) return false;
      if (t.querySelector('input[type="radio"], input[type="checkbox"], select')) return false;
      const tn = norm(t.textContent);
      if (!tn || tn.length > 60 || isActionBtnText(tn)) return false;
      const looksPlaceholder = tn.startsWith('seleziona una opzione') || tn.startsWith('seleziona opzione') || tn.startsWith('seleziona un') || tn === 'seleziona';
      const looksPrefix = tn.includes('39 italy') || /^\\+?39\\b/.test(String(t.textContent || '').trim());
      if (!looksPlaceholder && !looksPrefix) return false;
      const r = t.getBoundingClientRect();
      return r.height >= 20 && r.height <= 80 && r.width >= 60;
    });
    if (fallback.length === 0) return null;
    fallback.sort((a, b) => {
      const ar = a.getBoundingClientRect();
      const br = b.getBoundingClientRect();
      return (ar.width * ar.height) - (br.width * br.height);
    });
    return fallback[0];
  };
  const findTriggerBelowLabel = (lbl) => {
    const lr = lbl.getBoundingClientRect();
    const candidates = [...document.querySelectorAll('button, input[readonly], [role="combobox"], [aria-haspopup], [tabindex="0"], .ng-select-container, .ng-select, .p-dropdown, .p-multiselect, .select2-selection, .v-select, .vs__dropdown-toggle, mat-select, .multiselect__tags, .multiselect, .choices__inner, .dropdown-toggle, .custom-select, div, span, a')].filter((el) => {
      if (!isVisible(el) || el === lbl || el.contains(lbl) || lbl.contains(el)) return false;
      if (el.tagName === 'SELECT' || el.tagName === 'LABEL') return false;
      if (el.querySelector('input[type="radio"], input[type="checkbox"], select')) return false;
      if (el.tagName === 'INPUT' && (!el.readOnly && el.getAttribute('role') !== 'combobox')) return false;
      if (el.tagName === 'INPUT' && isMainFormInput(el)) return false;
      const tn = norm(el.textContent);
      if (isActionBtnText(tn) || tn.length > 80) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 90 || r.height < 24 || r.height > 92) return false;
      const dy = r.top - lr.bottom;
      if (dy < -8 || dy > 85) return false;
      const dx = Math.abs(r.left - lr.left);
      return dx <= 160;
    });
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      const score = (el) => {
        const tn = norm(el.textContent);
        let s = 0;
        if (tn.startsWith('seleziona una opzione') || tn.startsWith('seleziona opzione') || tn.startsWith('seleziona un') || tn === 'seleziona') s -= 40;
        if (tn.includes('39 italy') || /^\\+?39\\b/.test(String(el.textContent || '').trim())) s -= 35;
        if (el.matches('[role="combobox"], [aria-haspopup], button, input[readonly], .ng-select-container, .p-dropdown, .p-multiselect, .select2-selection, .v-select, .multiselect__tags, .choices__inner')) s -= 25;
        if (el.getAttribute('tabindex') === '0') s -= 10;
        const r = el.getBoundingClientRect();
        s += Math.abs(r.top - lr.bottom) * 0.2;
        s += (r.width * r.height) / 5000;
        return s;
      };
      return score(a) - score(b);
    });
    return candidates[0];
  };
  const findCustomTriggerForLabel = (labelMatcher, skipTexts = []) => {
    const candidates = [...document.querySelectorAll('label, .v-label, .control-label, strong, b, span, p, div')].filter((el) => {
      if (!isVisible(el) || el.children.length > 3) return false;
      if (el.closest('button, [role="option"], [role="listbox"]')) return false;
      const txt = norm(el.textContent);
      if (!txt || txt.length > 70) return false;
      if (skipTexts.some((s) => txt.includes(s))) return false;
      return labelMatcher(txt);
    });
    candidates.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
    for (const lbl of candidates) {
      const geoTrig = findTriggerBelowLabel(lbl);
      if (geoTrig) return { trigger: geoTrig, scope: lbl.parentElement || document.body };
      let box = lbl.parentElement;
      for (let d = 0; d < 4 && box && box !== document.body; d++) {
        const textInputs = [...box.querySelectorAll('input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]):not([readonly])')].filter((i) => isVisible(i) && isMainFormInput(i));
        if (textInputs.length > 0 && !labelMatcher('cellulare prefisso')) break;
        const lblCount = [...box.querySelectorAll('label')].filter((l) => !l.closest('[role="listbox"], [class*="dropdown-menu"], [class*="options"]')).length;
        if (lblCount > 2 && d > 1) break;
        const trig = findTriggerInside(box, lbl) || findTriggerInside(box.nextElementSibling, lbl);
        if (trig) return { trigger: trig, scope: box };
        box = box.parentElement;
      }
    }
    return null;
  };
  const OPTION_SEL = '[role="option"], [role="listbox"] li, [role="listbox"] div, .ng-option, .p-dropdown-item, .p-multiselect-item, .select2-results__option, .v-list-item, mat-option, .multiselect__option, .multiselect__element, .choices__item--choice, .vs__dropdown-option, .dropdown-item, [class*="dropdown"] li, [class*="dropdown"] label, [class*="dropdown"] button, [class*="menu"] li, [class*="menu"] div, [class*="option"], [class*="listbox"] div, [class*="list"] li';
  const ALL_OPT_SCAN = OPTION_SEL + ', li, label, button, div, span, a';
  const snapshotVisible = () => new Set([...document.querySelectorAll(ALL_OPT_SCAN)].filter((el) => isVisible(el)));
  const findBestOption = (rawVal, beforeSet, trigger) => {
    const target = norm(rawVal);
    if (!target) return { el: null, count: 0 };
    const tokens = target.split(' ').filter((w) => w.length >= 2 || /^\\d+$/.test(w));
    const selItems = [...document.querySelectorAll(OPTION_SEL)].filter((el) => isVisible(el));
    const newItems = [...document.querySelectorAll('li, label, button, div, span, a')].filter((el) => !beforeSet.has(el) && isVisible(el));
    const merged = [...new Set([...newItems, ...selItems])].filter((el) => {
      if (trigger && (el === trigger || el.contains(trigger) || (trigger.contains(el) && !el.closest('[role="listbox"], [class*="menu"], [class*="dropdown-menu"], [class*="options"]')))) return false;
      if (el.children.length > 6) return false;
      const txt = (el.textContent || '').trim();
      if (!txt || txt.length > 140) return false;
      const tn = norm(txt);
      if (!tn || isPlaceholder(txt) || isActionBtnText(tn)) return false;
      return true;
    });
    const rank = (arr) => arr.sort((a, b) => {
      const aNew = beforeSet.has(a) ? 1 : 0;
      const bNew = beforeSet.has(b) ? 1 : 0;
      if (aNew !== bNew) return aNew - bNew;
      if (a.children.length !== b.children.length) return a.children.length - b.children.length;
      return (a.textContent || '').length - (b.textContent || '').length;
    });
    const exact = rank(merged.filter((el) => norm(el.textContent) === target));
    if (exact.length) return { el: exact[0], count: merged.length };
    const partial = rank(merged.filter((el) => {
      const on = norm(el.textContent);
      return on.includes(target) || (on.length >= 3 && target.includes(on));
    }));
    if (partial.length) return { el: partial[0], count: merged.length };
    if (tokens.length >= 2) {
      const byTokens = rank(merged.filter((el) => {
        const on = norm(el.textContent);
        return tokens.every((tk) => on.includes(tk));
      }));
      if (byTokens.length) return { el: byTokens[0], count: merged.length };
    }
    return { el: null, count: merged.length };
  };
  const findOverlaySearchInput = (beforeSet, trigger) => {
    const inputs = [...document.querySelectorAll('input[type="text"], input[type="search"], input:not([type])')].filter((i) => isVisible(i) && !i.readOnly && !isMainFormInput(i));
    const isInOverlay = (i) => Boolean(i.closest('[role="listbox"], [role="dialog"], .dropdown-menu, .ng-dropdown-panel, .p-dropdown-panel, .p-multiselect-panel, .select2-dropdown, .vs__dropdown-menu, .multiselect__content-wrapper'));
    const hasSearchHint = (i) => /cerca|search|filtr|filter/i.test([i.getAttribute('placeholder'), i.getAttribute('aria-label'), i.getAttribute('name'), i.className].filter(Boolean).join(' '));
    const fresh = inputs.find((i) => !beforeSet.has(i) && (isInOverlay(i) || hasSearchHint(i) || (trigger && trigger.contains(i))));
    if (fresh) return fresh;
    return (trigger ? inputs.find((i) => trigger.contains(i)) : null) || null;
  };
  const isAlreadySelected = (trigger, scope, val, isMulti) => {
    const tNorm = norm(trigger.textContent);
    const vNorm = norm(val);
    if (!vNorm) return false;
    if (/^\\+?\\d{1,4}$/.test(String(val).trim())) {
      return new RegExp('\\\\b' + vNorm + '\\\\b').test(tNorm);
    }
    if (!isMulti) return tNorm.includes(vNorm);
    if (tNorm.includes(vNorm)) return true;
    return scope ? [...scope.querySelectorAll('span, div, li')].some((c) => c !== trigger && norm(c.textContent) === vNorm) : false;
  };
  const closeDropdown = async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.body.click();
    await sleep(100);
  };
  const hasNewVisibleNodes = (beforeSet) => [...document.querySelectorAll('li, label, button, div, span, a, [role="option"]')].some((el) => !beforeSet.has(el) && isVisible(el));
  const openDropdownSmart = async (trigger, beforeSet) => {
    try { trigger.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch {}
    await sleep(60);
    trigger.click();
    await sleep(220);
    if (trigger.getAttribute('aria-expanded') === 'true' || hasNewVisibleNodes(beforeSet)) return;
    const r = trigger.getBoundingClientRect();
    const hit = document.elementFromPoint(r.right - Math.min(20, r.width / 4), r.top + r.height / 2) || trigger;
    hit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    hit.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    hit.click();
    await sleep(220);
  };
  const fillCustomDropdown = async (labelMatcher, wantedRaw, isMulti, skipTexts = [], debugLog = null, debugKey = '') => {
    const wanted = (Array.isArray(wantedRaw) ? wantedRaw : [wantedRaw]).map((v) => String(v || '').trim()).filter(Boolean);
    if (!wanted.length) return false;
    const found = findCustomTriggerForLabel(labelMatcher, skipTexts);
    if (!found) {
      if (debugLog) debugLog.push({ field: debugKey, trigger: false });
      return false;
    }
    const { trigger, scope } = found;
    if (wanted.every((w) => isAlreadySelected(trigger, scope, w, isMulti))) return true;
    const beforeSet = snapshotVisible();
    await openDropdownSmart(trigger, beforeSet);
    let ok = false;
    let lastCount = 0;
    for (const val of wanted) {
      let hit = null;
      for (let attempt = 0; attempt < 10; attempt++) {
        const res = findBestOption(val, beforeSet, trigger);
        lastCount = res.count;
        if (res.el) { hit = res.el; break; }
        await sleep(110);
      }
      if (!hit) {
        const searchEl = findOverlaySearchInput(beforeSet, trigger);
        if (searchEl) {
          setVal(searchEl, val);
          await sleep(280);
          const res2 = findBestOption(val, beforeSet, trigger);
          lastCount = res2.count;
          if (res2.el) hit = res2.el;
        }
      }
      if (hit) {
        const cb = hit.tagName === 'INPUT' && hit.type === 'checkbox' ? hit : hit.querySelector?.('input[type="checkbox"]');
        if (cb) {
          if (!cb.checked) fireClick(cb);
        } else {
          const alreadySel = hit.getAttribute('aria-selected') === 'true' || hit.classList.contains('selected') || hit.classList.contains('p-highlight') || hit.classList.contains('active');
          if (!alreadySel) fireClick(hit);
        }
        ok = true;
        await sleep(160);
      }
    }
    if (isMulti || !ok) await closeDropdown();
    if (debugLog) debugLog.push({ field: debugKey, trigger: true, tag: trigger.tagName, cls: String(trigger.className || '').slice(0, 60), ok, optionsSeen: lastCount });
    return ok;
  };
  const toBoolChoice = (val) => {
    if (typeof val === 'boolean') return val ? 'si' : 'no';
    const n = norm(val);
    if (!n) return null;
    if (n.includes('non presto') || n.includes('non autorizzo') || n === 'no' || n === '0' || n === 'false') return 'no';
    if (n.includes('presto') || n.includes('autorizzo') || n === 'si' || n === 'yes' || n === '1' || n === 'true') return 'si';
    return null;
  };
  const radioChoice = (el) => {
    const idLbl = el.id ? document.querySelector('label[for="' + esc(el.id) + '"]') : null;
    const lbl = el.closest('label');
    const itemWrap = el.closest('.v-radio, .form-check, .custom-control, .radio, .el-radio');
    const siblingText = el.nextElementSibling ? el.nextElementSibling.textContent : '';
    const raw = norm([idLbl?.textContent, lbl?.textContent, itemWrap?.textContent, siblingText, el.getAttribute('aria-label'), el.value].filter(Boolean).join(' '));
    if (/\\b(si|yes|true)\\b/.test(raw) && !/\\bno\\b/.test(raw)) return 'si';
    if (/\\bno\\b|\\bfalse\\b/.test(raw)) return 'no';
    if (el.value === '1' || el.value === 'Y') return 'si';
    if (el.value === '0' || el.value === 'N') return 'no';
    return null;
  };
  const radioTopic = (el) => {
    const attrHint = norm([el.getAttribute('name'), el.id, el.getAttribute('formcontrolname'), el.getAttribute('data-vv-name')].filter(Boolean).join(' '));
    const checkHint = (txt, isAttr) => {
      const hasSenzaCf = txt.includes('senza codice fiscale') || (isAttr && (txt.includes('senzacf') || txt.includes('notaxcode') || txt.includes('no cf')));
      const hasDisab = txt.includes('persona con disabilit') || txt.includes('disabilita') || (isAttr && (txt.includes('disab') || txt.includes('handicap')));
      const has24 = txt.includes('punto 2 4') || /\\b2 4\\b/.test(txt) || (isAttr && (txt.includes('24') || txt.includes('2 4')));
      const has25 = txt.includes('punto 2 5') || /\\b2 5\\b/.test(txt) || (isAttr && (txt.includes('25') || txt.includes('2 5')));
      const hasImg = txt.includes('fotografie') || txt.includes('riprese audio') || txt.includes('propria immagine') || txt.includes('autorizzato acsi') || txt.includes('marketing promo') || (isAttr && (txt.includes('image') || txt.includes('immagine') || txt.includes('photo')));
      if (hasSenzaCf && !hasDisab && !has24 && !has25 && !hasImg) return 'senzaCfItaliano';
      if (hasDisab && !hasSenzaCf && !has24 && !has25 && !hasImg) return 'personaConDisabilita';
      const count = (has24 ? 1 : 0) + (has25 ? 1 : 0) + (hasImg ? 1 : 0);
      if (count === 1) {
        if (has24) return 'consenso24';
        if (has25) return 'consenso25';
        if (hasImg) return 'autorizzazioneImmagine';
      }
      return count > 1 ? 'MULTI' : null;
    };
    const fromAttr = checkHint(attrHint, true);
    if (fromAttr && fromAttr !== 'MULTI') return fromAttr;
    let cur = el.parentElement;
    for (let depth = 0; depth < 7 && cur; depth++) {
      const hit = checkHint(norm(cur.textContent || ''), false);
      if (hit && hit !== 'MULTI') return hit;
      if (!hit && cur.previousElementSibling) {
        const prevHit = checkHint(norm(cur.previousElementSibling.textContent || ''), false);
        if (prevHit && prevHit !== 'MULTI') return prevHit;
      }
      if (hit === 'MULTI') {
        const radiosInBlock = [...cur.querySelectorAll('input[type="radio"]')];
        const groups = [];
        for (const r of radiosInBlock) {
          const gKey = r.name || r.closest('[role="radiogroup"], .v-input--radio-group, .form-group, div')?.outerHTML?.slice(0, 60) || '';
          if (!groups.length || (r.name ? groups[groups.length - 1].key !== r.name : groups[groups.length - 1].els.length >= 2 && groups[groups.length - 1].key !== gKey)) {
            groups.push({ key: r.name || gKey, els: [r] });
          } else {
            groups[groups.length - 1].els.push(r);
          }
        }
        const idx = groups.findIndex((g) => g.els.includes(el));
        if (groups.length >= 3 && idx >= groups.length - 3) {
          const tailIdx = idx - (groups.length - 3);
          return ['consenso24', 'consenso25', 'autorizzazioneImmagine'][tailIdx] || null;
        }
        break;
      }
      cur = cur.parentElement;
    }
    return null;
  };
  const selectRadio = (el) => {
    if (!el) return false;
    if (!el.checked) {
      el.click();
      if (!el.checked) {
        const lbl = (el.id && document.querySelector('label[for="' + esc(el.id) + '"]')) || el.closest('label, .v-radio, .custom-control, .form-check');
        if (lbl) lbl.click();
      }
      if (!el.checked) {
        el.checked = true;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    return true;
  };
  const stripCodePrefix = (s) => String(s || '').replace(/^\\s*[A-Za-z0-9]{1,10}\\s*[-–—]\\s*/, '').trim();
  const ACSI_DISCIPLINE_ALIASES = {
    'culturale ricreativa': ['circolo culturale', 'promozione sociale'],
    'attivita ricreativa': ['circolo culturale', 'promozione sociale'],
    'arti e cultura': ['circolo culturale', 'letteratura'],
    'attivita sociali e aps': ['promozione sociale', 'volontariato'],
    'musica e spettacolo': ['musica', 'attivita teatrali e spettacolo'],
  };
  const findMsOption = (listEl, rawVal, inputId = '') => {
    if (!listEl) return null;
    const opts = [...listEl.querySelectorAll('.multiselect__option, [role="option"], li')].filter((el) => {
      if (!el || el.classList.contains('multiselect__option--disabled')) return false;
      const t = (el.textContent || '').trim();
      const tn = norm(t);
      if (!tn || tn.includes('no elements found') || tn.includes('list is empty') || tn.includes('nessun risultato') || tn.includes('nessun elemento')) return false;
      if (el.tagName === 'LI' && el.querySelector('.multiselect__option')) return false;
      return true;
    });
    const baseTargets = [...new Set([norm(rawVal), norm(stripCodePrefix(rawVal))].filter(Boolean))];
    const targets = [...baseTargets];
    if (inputId === 'activities') {
      for (const bt of baseTargets) {
        const aliases = ACSI_DISCIPLINE_ALIASES[bt];
        if (aliases) {
          for (const a of aliases) {
            if (!targets.includes(a)) targets.push(a);
          }
        }
      }
    }
    for (const target of targets) {
      const exact = opts.find((o) => norm(o.textContent) === target);
      if (exact) return exact;
    }
    for (const target of targets) {
      const starts = opts.find((o) => norm(o.textContent).startsWith(target));
      if (starts) return starts;
    }
    for (const target of targets) {
      const contains = opts.find((o) => norm(o.textContent).includes(target));
      if (contains) return contains;
    }
    for (const target of targets) {
      const rev = opts.find((o) => {
        const on = norm(o.textContent);
        return on.length >= 4 && new RegExp('\\\\b' + on + '\\\\b').test(target);
      });
      if (rev) return rev;
    }
    for (const target of targets) {
      const tokens = target.split(' ').filter((w) => w.length >= 3 || /^\\d+$/.test(w));
      if (tokens.length >= 2) {
        const tok = opts.find((o) => {
          const on = norm(o.textContent);
          return tokens.every((tk) => on.includes(tk));
        });
        if (tok) return tok;
      }
    }
    return null;
  };
  const readMsSelected = (ms) => {
    const tags = [...ms.querySelectorAll('.multiselect__tag')].map((t) => norm(t.querySelector('span')?.textContent || t.textContent)).filter(Boolean);
    const single = ms.querySelector('.multiselect__single');
    if (single && norm(single.textContent) && !isPlaceholder(single.textContent)) return [norm(single.textContent), ...tags];
    const owns = ms.getAttribute('aria-owns');
    const list = (owns && document.getElementById(owns)) || ms.querySelector('.multiselect__content');
    if (list) {
      const selOpts = [...list.querySelectorAll('.multiselect__option--selected')].map((o) => norm(o.textContent)).filter((t) => t && !isPlaceholder(t));
      if (selOpts.length) return [...new Set([...tags, ...selOpts])];
    }
    return tags;
  };
  const closeVueMs = async (ms, input) => {
    if (!ms) return;
    const escOpts = { key: 'Escape', keyCode: 27, which: 27, bubbles: true };
    if (input) {
      input.dispatchEvent(new KeyboardEvent('keydown', escOpts));
      input.dispatchEvent(new KeyboardEvent('keyup', escOpts));
      try { input.blur(); } catch {}
    }
    ms.dispatchEvent(new KeyboardEvent('keydown', escOpts));
    ms.dispatchEvent(new KeyboardEvent('keyup', escOpts));
    try { ms.blur(); } catch {}
    await sleep(90);
    if (ms.classList.contains('multiselect--active')) {
      const arrow = ms.querySelector('.multiselect__select');
      if (arrow) {
        arrow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        await sleep(90);
      }
    }
    if (ms.classList.contains('multiselect--active')) {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      document.body.click();
      await sleep(90);
    }
  };
  const closeAllVueMs = async (exceptMs = null) => {
    for (const openMs of document.querySelectorAll('.multiselect--active')) {
      if (openMs === exceptMs) continue;
      await closeVueMs(openMs, openMs.querySelector('input.multiselect__input'));
    }
  };
  const setVueMultiselect = async (inputId, wantedRaw, isMulti, debugLog = null, debugKey = '', optsCfg = null) => {
    const pickFirstMatch = Boolean(optsCfg && optsCfg.pickFirstMatch);
    const input = document.getElementById(inputId);
    const ms = input ? input.closest('.multiselect') : null;
    if (!ms) {
      if (debugLog) debugLog.push({ field: debugKey, mode: 'vue-ms', found: false });
      return null;
    }
    const wanted = (Array.isArray(wantedRaw) ? wantedRaw : [wantedRaw]).map((v) => String(v || '').trim()).filter(Boolean);
    if (!wanted.length) return false;
    const matchesCur = (w, curList) => {
      const wn = norm(w);
      const ws = norm(stripCodePrefix(w));
      const checks = [wn, ws];
      if (inputId === 'activities') {
        for (const c of [wn, ws]) {
          const al = ACSI_DISCIPLINE_ALIASES[c];
          if (al) checks.push(...al);
        }
      }
      return curList.some((c) => checks.some((k) => k && (c === k || c.includes(k) || (c.length >= 4 && k.includes(c)))));
    };
    const isAlready = (w) => matchesCur(w, readMsSelected(ms));
    const alreadyDone = pickFirstMatch ? wanted.some(isAlready) : wanted.every(isAlready);
    if (alreadyDone) {
      if (ms.classList.contains('multiselect--active')) await closeVueMs(ms, input);
      if (debugLog) debugLog.push({ field: debugKey, mode: 'vue-ms', found: true, already: true, cur: readMsSelected(ms) });
      return true;
    }
    const getList = () => {
      const owns = ms.getAttribute('aria-owns');
      return (owns && document.getElementById(owns)) || ms.querySelector('.multiselect__content');
    };
    await closeAllVueMs(ms);
    try { ms.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch {}
    await sleep(60);
    if (!ms.classList.contains('multiselect--active')) {
      const arrow = ms.querySelector('.multiselect__select');
      if (arrow) {
        arrow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        await sleep(160);
      }
      if (!ms.classList.contains('multiselect--active')) {
        input.focus();
        await sleep(160);
      }
      if (!ms.classList.contains('multiselect--active') && arrow) {
        arrow.click();
        await sleep(160);
      }
    }
    let okCount = 0;
    let sampleOpts = [];
    for (const val of wanted) {
      if (isAlready(val)) {
        okCount++;
        if (pickFirstMatch) break;
        continue;
      }
      let list = getList();
      let opt = null;
      for (let attempt = 0; attempt < 6; attempt++) {
        list = getList();
        opt = findMsOption(list, val, inputId);
        if (opt) break;
        await sleep(90);
      }
      if (!opt) {
        const cleanSearch = stripCodePrefix(val) || val;
        setVal(input, cleanSearch);
        await sleep(240);
        list = getList();
        opt = findMsOption(list, val, inputId);
        if (!opt) {
          setVal(input, '');
          await sleep(120);
        }
      }
      if (list) {
        sampleOpts = [...list.querySelectorAll('.multiselect__option')].slice(0, 8).map((o) => String(o.textContent || '').trim().slice(0, 45));
      }
      if (opt) {
        try { opt.scrollIntoView({ block: 'nearest', behavior: 'instant' }); } catch {}
        await sleep(50);
        if (!opt.classList.contains('multiselect__option--selected')) {
          opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
          await sleep(120);
          if (!isAlready(val) && !opt.classList.contains('multiselect__option--selected')) {
            opt.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
            opt.click();
            await sleep(160);
          }
        }
        if (isAlready(val) || opt.classList.contains('multiselect__option--selected')) {
          okCount++;
          if (pickFirstMatch) break;
        }
      }
    }
    await closeVueMs(ms, input);
    const ok = okCount > 0;
    if (debugLog) debugLog.push({ field: debugKey, mode: 'vue-ms', found: true, ok, okCount, cur: readMsSelected(ms), sampleOpts });
    return ok;
  };
  const phoneParts = splitPhone(data.telefono);
  const done = new Set();
  const runPass = async () => {
    const inputs = [...document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select')];
    for (const el of inputs) {
      if (!isVisible(el)) continue;
      if (el.classList.contains('phone-number-local-input')) {
        if (!done.has('telefono') && setVal(el, phoneParts.local || data.telefono)) done.add('telefono');
        continue;
      }
      if (el.classList.contains('mx-input')) {
        if (!done.has('dataCertificatoMedico') && data.dataCertificatoMedico && setVal(el, toItDate(data.dataCertificatoMedico))) done.add('dataCertificatoMedico');
        continue;
      }
      if (el.classList.contains('multiselect__input')) continue;
      const hint = labelFor(el);
      if (!hint && !isPhonePrefixSelect(el, '')) continue;
      if (isPhonePrefixSelect(el, hint)) {
        if (!done.has('prefisso') && setSelectVal(el, phoneParts.prefix || '+39')) done.add('prefisso');
        continue;
      }
      if (!done.has('cognome') && (hint.includes('cognome') || hint.includes('surname')) && setVal(el, data.cognome)) done.add('cognome');
      else if (!done.has('nome') && (hint.includes('nome') || hint.includes('first name')) && !hint.includes('cognome') && setVal(el, data.nome)) done.add('nome');
      else if (!done.has('cf') && (hint.includes('codice fiscale') || hint.includes('taxcode') || hint === 'cf') && !hint.includes('senza') && setVal(el, data.cf)) done.add('cf');
      else if (!done.has('email') && (hint.includes('email') || hint.includes('e mail') || hint.includes('mail')) && setVal(el, data.email)) done.add('email');
      else if (!done.has('telefono') && (hint.includes('cellulare') || hint.includes('telefono') || hint.includes('mobile') || hint.includes('phone'))) {
        const box = findFieldContainer(el);
        const hasPrefixSibling = box ? [...box.querySelectorAll('select, [role="combobox"], button')].some((s) => s !== el && (/\\+39|italy|prefiss/i.test(s.textContent || ''))) : false;
        if (setVal(el, hasPrefixSibling ? phoneParts.local : data.telefono)) done.add('telefono');
      }
      else if (!done.has('dataNascita') && (hint.includes('data di nascita') || hint.includes('data nascita')) && setVal(el, data.dataNascita)) done.add('dataNascita');
      else if (!done.has('dataCertificatoMedico') && (hint.includes('certificato medico') || hint.includes('emissione certificato')) && setVal(el, data.dataCertificatoMedico)) done.add('dataCertificatoMedico');
      else if (!done.has('qualificaAcsi') && hint.includes('qualifica') && setSelectVal(el, data.qualificaAcsi)) done.add('qualificaAcsi');
      else if (!done.has('disciplineAcsi') && (hint.includes('discipline acsi') || hint.includes('disciplina acsi')) && data.disciplineAcsi?.length && setSelectVal(el, data.disciplineAcsi)) done.add('disciplineAcsi');
      else if (!done.has('disciplineConi') && (hint.includes('discipline coni') || hint.includes('disciplina coni')) && data.disciplineConi?.length && setSelectVal(el, data.disciplineConi)) done.add('disciplineConi');
      else if (!done.has('assicurazioneAcsi') && (hint.includes('assicurazione') || hint.includes('polizza')) && setSelectVal(el, data.assicurazioneAcsi)) done.add('assicurazioneAcsi');
      else if (!done.has('tipoTesseraAcsi') && el.tagName === 'SELECT' && /\\btessera\\b/.test(hint) && !hint.includes('numero') && !hint.includes('altra') && setSelectVal(el, data.tipoTesseraAcsi)) done.add('tipoTesseraAcsi');
    }
    const desiredRadios = {
      senzaCfItaliano: typeof data.senzaCfItaliano === 'boolean' ? toBoolChoice(data.senzaCfItaliano) : null,
      personaConDisabilita: typeof data.personaConDisabilita === 'boolean' ? toBoolChoice(data.personaConDisabilita) : null,
      consenso24: toBoolChoice(data.consenso24),
      consenso25: toBoolChoice(data.consenso25),
      autorizzazioneImmagine: toBoolChoice(data.autorizzazioneImmagine),
    };
    for (const r of document.querySelectorAll('input[type="radio"]')) {
      const topic = radioTopic(r);
      const choice = radioChoice(r);
      if (!topic || !choice) continue;
      if (desiredRadios[topic] && desiredRadios[topic] === choice && selectRadio(r)) {
        done.add(topic);
      }
    }
    const debugLog = [];
    const cardCandidates = [];
    const rawCard = String(data.tipoTesseraAcsi || '').trim();
    if (rawCard) cardCandidates.push(rawCard);
    const insClean = stripCodePrefix(data.assicurazioneAcsi);
    if (insClean && !cardCandidates.some((c) => norm(c) === norm(insClean))) cardCandidates.push(insClean);
    if (!cardCandidates.some((c) => norm(c) === 'culturale ricreativa')) cardCandidates.push('Culturale Ricreativa');
    if (!done.has('tipoTesseraAcsi') && cardCandidates.length) {
      const msRes = await setVueMultiselect('idmembercard', cardCandidates, false, debugLog, 'tipoTesseraAcsi', { pickFirstMatch: true });
      if (msRes === true) done.add('tipoTesseraAcsi');
      else if (msRes === null && rawCard && await fillCustomDropdown((t) => /\\btessera\\b/.test(t), rawCard, false, ['numero', 'altra', 'tesserato', 'inserimento'], debugLog, 'tipoTesseraAcsi')) done.add('tipoTesseraAcsi');
    }
    if (!done.has('qualificaAcsi') && data.qualificaAcsi) {
      const msRes = await setVueMultiselect('idroletype', data.qualificaAcsi, false, debugLog, 'qualificaAcsi');
      if (msRes === true) done.add('qualificaAcsi');
      else if (msRes === null && await fillCustomDropdown((t) => t.includes('qualifica'), data.qualificaAcsi, false, [], debugLog, 'qualificaAcsi')) done.add('qualificaAcsi');
    }
    if (!done.has('disciplineAcsi') && data.disciplineAcsi?.length) {
      const msRes = await setVueMultiselect('activities', data.disciplineAcsi, true, debugLog, 'disciplineAcsi');
      if (msRes === true) done.add('disciplineAcsi');
      else if (msRes === null && await fillCustomDropdown((t) => t.includes('discipline acsi') || t.includes('disciplina acsi'), data.disciplineAcsi, true, [], debugLog, 'disciplineAcsi')) done.add('disciplineAcsi');
    }
    if (!done.has('disciplineConi') && data.disciplineConi?.length) {
      const msRes = await setVueMultiselect('coni2activities', data.disciplineConi, true, debugLog, 'disciplineConi');
      if (msRes === true) done.add('disciplineConi');
      else if (msRes === null && await fillCustomDropdown((t) => t.includes('discipline coni') || t.includes('disciplina coni'), data.disciplineConi, true, [], debugLog, 'disciplineConi')) done.add('disciplineConi');
    }
    if (!done.has('assicurazioneAcsi') && data.assicurazioneAcsi) {
      const msRes = await setVueMultiselect('idinsurance', data.assicurazioneAcsi, false, debugLog, 'assicurazioneAcsi');
      if (msRes === true) done.add('assicurazioneAcsi');
      else if (msRes === null && await fillCustomDropdown((t) => t.includes('assicurazione') || t.includes('polizza'), data.assicurazioneAcsi, false, [], debugLog, 'assicurazioneAcsi')) done.add('assicurazioneAcsi');
    }
    return debugLog;
  };
  await runPass();
  await sleep(450);
  const lastDebug = await runPass();
  await closeAllVueMs();
  const matched = [...done];
  const expected = ['cognome', 'nome', 'cf', 'email', 'telefono', 'senzaCfItaliano', 'tipoTesseraAcsi', 'personaConDisabilita', 'qualificaAcsi', 'disciplineAcsi', 'assicurazioneAcsi', 'consenso24', 'consenso25', 'autorizzazioneImmagine'].filter((k) => {
    if (k === 'senzaCfItaliano' || k === 'personaConDisabilita' || k === 'tipoTesseraAcsi') return true;
    const v = data[k];
    return Array.isArray(v) ? v.length > 0 : Boolean(v);
  });
  const missing = expected.filter((k) => !done.has(k));
  console.log('[DIS_ASTER v1.7.3] Compilati:', matched.length, matched, 'Mancanti:', missing, 'Dropdown:', lastDebug);
  return { filled: matched.length, matched, missing, dropdownDebug: lastDebug };
})();`;
}

export function buildReadAcsiConsoleScript(): string {
  return `(() => {
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const esc = (v) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : String(v).replace(/"/g, '\\\\"'));
  const toItDate = (raw) => {
    const s = String(raw || '').trim();
    const m = s.match(/^(\\d{4})-(\\d{2})-(\\d{2})$/);
    if (m) return m[3] + '/' + m[2] + '/' + m[1];
    return s;
  };
  const isPlaceholder = (txt) => {
    const n = norm(txt);
    return !n || n.startsWith('seleziona') || n === 'scegli' || n === 'nessuna';
  };
  const readSelectValues = (el) => {
    if (el.multiple) {
      return [...el.selectedOptions]
        .map((o) => String(o.textContent || o.value || '').trim())
        .filter((t) => !isPlaceholder(t));
    }
    const opt = el.selectedOptions?.[0];
    if (!opt || opt.value === '') return '';
    const txt = String(opt.textContent || opt.value || '').trim();
    return isPlaceholder(txt) ? '' : txt;
  };
  const labelFor = (el) => {
    const id = el.id ? document.querySelector('label[for="' + esc(el.id) + '"]') : null;
    const parentLabel = el.closest('label');
    const formGroup = el.closest('.form-group, .v-input, .v-text-field, .el-form-item, .col, td, div');
    const groupLabel = formGroup ? formGroup.querySelector('label, .v-label, .control-label') : null;
    return norm([
      id?.textContent,
      parentLabel?.textContent,
      groupLabel?.textContent,
      el.getAttribute('placeholder'),
      el.getAttribute('aria-label'),
      el.getAttribute('formcontrolname'),
      el.getAttribute('data-vv-name'),
      el.getAttribute('name'),
      el.id,
    ].filter(Boolean).join(' '));
  };
  const radioChoice = (el) => {
    const idLbl = el.id ? document.querySelector('label[for="' + esc(el.id) + '"]') : null;
    const lbl = el.closest('label');
    const itemWrap = el.closest('.v-radio, .form-check, .custom-control, .radio, .el-radio');
    const siblingText = el.nextElementSibling ? el.nextElementSibling.textContent : '';
    const raw = norm([idLbl?.textContent, lbl?.textContent, itemWrap?.textContent, siblingText, el.getAttribute('aria-label'), el.value].filter(Boolean).join(' '));
    if (/\\b(si|yes|true)\\b/.test(raw) && !/\\bno\\b/.test(raw)) return 'si';
    if (/\\bno\\b|\\bfalse\\b/.test(raw)) return 'no';
    if (el.value === '1' || el.value === 'Y') return 'si';
    if (el.value === '0' || el.value === 'N') return 'no';
    return null;
  };
  const radioTopic = (el) => {
    const attrHint = norm([el.getAttribute('name'), el.id, el.getAttribute('formcontrolname'), el.getAttribute('data-vv-name')].filter(Boolean).join(' '));
    const checkHint = (txt, isAttr) => {
      const hasSenzaCf = txt.includes('senza codice fiscale') || (isAttr && (txt.includes('senzacf') || txt.includes('notaxcode') || txt.includes('no cf')));
      const hasDisab = txt.includes('persona con disabilit') || txt.includes('disabilita') || (isAttr && (txt.includes('disab') || txt.includes('handicap')));
      const has24 = txt.includes('punto 2 4') || /\\b2 4\\b/.test(txt) || (isAttr && (txt.includes('24') || txt.includes('2 4')));
      const has25 = txt.includes('punto 2 5') || /\\b2 5\\b/.test(txt) || (isAttr && (txt.includes('25') || txt.includes('2 5')));
      const hasImg = txt.includes('fotografie') || txt.includes('riprese audio') || txt.includes('propria immagine') || txt.includes('autorizzato acsi') || txt.includes('marketing promo') || (isAttr && (txt.includes('image') || txt.includes('immagine') || txt.includes('photo')));
      if (hasSenzaCf && !hasDisab && !has24 && !has25 && !hasImg) return 'senzaCfItaliano';
      if (hasDisab && !hasSenzaCf && !has24 && !has25 && !hasImg) return 'personaConDisabilita';
      const count = (has24 ? 1 : 0) + (has25 ? 1 : 0) + (hasImg ? 1 : 0);
      if (count === 1) {
        if (has24) return 'consenso24';
        if (has25) return 'consenso25';
        if (hasImg) return 'autorizzazioneImmagine';
      }
      return count > 1 ? 'MULTI' : null;
    };
    const fromAttr = checkHint(attrHint, true);
    if (fromAttr && fromAttr !== 'MULTI') return fromAttr;
    let cur = el.parentElement;
    for (let depth = 0; depth < 7 && cur; depth++) {
      const hit = checkHint(norm(cur.textContent || ''), false);
      if (hit && hit !== 'MULTI') return hit;
      if (!hit && cur.previousElementSibling) {
        const prevHit = checkHint(norm(cur.previousElementSibling.textContent || ''), false);
        if (prevHit && prevHit !== 'MULTI') return prevHit;
      }
      if (hit === 'MULTI') {
        const radiosInBlock = [...cur.querySelectorAll('input[type="radio"]')];
        const groups = [];
        for (const r of radiosInBlock) {
          const gKey = r.name || r.closest('[role="radiogroup"], .v-input--radio-group, .form-group, div')?.outerHTML?.slice(0, 60) || '';
          if (!groups.length || (r.name ? groups[groups.length - 1].key !== r.name : groups[groups.length - 1].els.length >= 2 && groups[groups.length - 1].key !== gKey)) {
            groups.push({ key: r.name || gKey, els: [r] });
          } else {
            groups[groups.length - 1].els.push(r);
          }
        }
        const idx = groups.findIndex((g) => g.els.includes(el));
        if (groups.length >= 3 && idx >= groups.length - 3) {
          const tailIdx = idx - (groups.length - 3);
          return ['consenso24', 'consenso25', 'autorizzazioneImmagine'][tailIdx] || null;
        }
        break;
      }
      cur = cur.parentElement;
    }
    return null;
  };
  const out = {
    cognome: '',
    nome: '',
    cf: '',
    email: '',
    telefono: '',
    senzaCfItaliano: false,
    tipoTesseraAcsi: '',
    personaConDisabilita: false,
    dataCertificatoMedico: '',
    qualificaAcsi: '',
    disciplineAcsi: [],
    disciplineConi: [],
    assicurazioneAcsi: '',
    consenso24: '',
    consenso25: '',
    autorizzazioneImmagine: '',
  };
  for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select')) {
    const hint = labelFor(el);
    if (!hint) continue;
    if (el.tagName === 'SELECT') {
      const sval = readSelectValues(el);
      if (Array.isArray(sval)) {
        if (sval.length > 0 && (hint.includes('discipline acsi') || hint.includes('disciplina acsi'))) out.disciplineAcsi = sval;
        else if (sval.length > 0 && (hint.includes('discipline coni') || hint.includes('disciplina coni'))) out.disciplineConi = sval;
      } else if (sval) {
        if (!out.qualificaAcsi && hint.includes('qualifica')) out.qualificaAcsi = sval;
        else if (!out.assicurazioneAcsi && (hint.includes('assicurazione') || hint.includes('polizza'))) out.assicurazioneAcsi = sval;
        else if (!out.tipoTesseraAcsi && hint.includes('tessera') && !hint.includes('numero') && !hint.includes('altra')) out.tipoTesseraAcsi = sval;
        else if (out.disciplineAcsi.length === 0 && (hint.includes('discipline acsi') || hint.includes('disciplina acsi'))) out.disciplineAcsi = [sval];
        else if (out.disciplineConi.length === 0 && (hint.includes('discipline coni') || hint.includes('disciplina coni'))) out.disciplineConi = [sval];
      }
      continue;
    }
    const val = (el.value || '').trim();
    if (!val) continue;
    if (!out.cognome && (hint.includes('cognome') || hint.includes('surname'))) out.cognome = val.toUpperCase();
    else if (!out.nome && (hint.includes('nome') || hint.includes('first name')) && !hint.includes('cognome')) out.nome = val.toUpperCase();
    else if (!out.cf && (hint.includes('codice fiscale') || hint.includes('taxcode') || hint === 'cf') && !hint.includes('senza')) out.cf = val.toUpperCase();
    else if (!out.email && (hint.includes('email') || hint.includes('mail'))) out.email = val.toLowerCase();
    else if (!out.telefono && (hint.includes('cellulare') || hint.includes('telefono') || hint.includes('mobile') || hint.includes('phone'))) out.telefono = val;
    else if (!out.dataCertificatoMedico && (hint.includes('certificato medico') || hint.includes('emissione certificato'))) out.dataCertificatoMedico = toItDate(val);
  }
  for (const r of document.querySelectorAll('input[type="radio"]:checked')) {
    const topic = radioTopic(r);
    const choice = radioChoice(r);
    if (!topic || !choice) continue;
    if (topic === 'senzaCfItaliano') out.senzaCfItaliano = choice === 'si';
    else if (topic === 'personaConDisabilita') out.personaConDisabilita = choice === 'si';
    else if (topic === 'consenso24') out.consenso24 = choice === 'si' ? 'Presto il consenso' : 'Non presto';
    else if (topic === 'consenso25') out.consenso25 = choice === 'si' ? 'Presto il consenso' : 'Non presto';
    else if (topic === 'autorizzazioneImmagine') out.autorizzazioneImmagine = choice === 'si' ? 'Autorizzo' : 'Non autorizzo';
  }
  const text = JSON.stringify(out, null, 2);
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).catch(() => {});
  console.log('[DIS_ASTER] Dati letti da ACSI (copiati negli appunti se consentito):\\n' + text);
  return out;
})();`;
}

export async function generateAcsiChromeExtensionZip(): Promise<Blob> {
  const zip = new JSZip();

  const manifest = {
    manifest_version: 3,
    name: 'APS DIS_ASTER ↔ ACSI Online Sync',
    version: '1.7.3',
    description:
      'Sincronizza in tempo reale anagrafica, campi ACSI con valori fissi preimpostati (No senza CF, No disabilità, +39, Socio Ordinario, CIRCOLO CULTURALE, 101 - Culturale Ricreativa) e consensi (2.4, 2.5, immagine) tra acsionline.org e APS DIS_ASTER.',
    permissions: ['storage', 'tabs'],
    host_permissions: [
      'https://www.acsionline.org/*',
      'https://acsionline.org/*',
      'https://paciu17-beep.github.io/*',
      'https://*.run.app/*',
    ],
    background: {
      service_worker: 'background.js',
    },
    content_scripts: [
      {
        matches: [
          'https://www.acsionline.org/*',
          'https://acsionline.org/*',
          'https://paciu17-beep.github.io/*',
          'https://*.run.app/*',
        ],
        js: ['content.js'],
        all_frames: true,
        run_at: 'document_idle',
      },
    ],
    action: {
      default_title: 'DIS_ASTER ↔ ACSI Sync',
      default_popup: 'popup.html',
    },
  };

  const backgroundJs = `const DEFAULT_STATE = {
  syncEnabled: true,
  lastData: null,
  lastDirection: '',
  updatedAt: 0
};

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(['syncEnabled'], (res) => {
    if (typeof res.syncEnabled !== 'boolean') {
      chrome.storage.local.set(DEFAULT_STATE);
    }
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === 'SYNC_UPDATE' && msg.data) {
    chrome.storage.local.get(['syncEnabled'], (res) => {
      if (res.syncEnabled === false) {
        sendResponse({ ok: false, disabled: true });
        return;
      }
      const record = {
        lastData: msg.data,
        lastDirection: msg.direction || '',
        updatedAt: Date.now()
      };
      chrome.storage.local.set(record, () => {
        chrome.tabs.query({}, (tabs) => {
          for (const tab of tabs) {
            if (!tab.id || (sender.tab && tab.id === sender.tab.id)) continue;
            chrome.tabs.sendMessage(tab.id, {
              type: 'APPLY_SYNC_DATA',
              direction: msg.direction,
              data: msg.data,
              force: Boolean(msg.force)
            }).catch(() => {});
          }
        });
        sendResponse({ ok: true });
      });
    });
    return true;
  }

  if (msg.type === 'MANUAL_PUSH_TO_TABS' && msg.target) {
    chrome.storage.local.get(['lastData'], (res) => {
      if (!res.lastData) {
        sendResponse({ ok: false, empty: true });
        return;
      }
      chrome.tabs.query({}, (tabs) => {
        for (const tab of tabs) {
          if (!tab.id) continue;
          chrome.tabs.sendMessage(tab.id, {
            type: 'APPLY_SYNC_DATA',
            direction: msg.target === 'acsi' ? 'APP_TO_ACSI' : 'ACSI_TO_APP',
            data: res.lastData,
            force: true
          }).catch(() => {});
        }
        sendResponse({ ok: true });
      });
    });
    return true;
  }

  return false;
});`;

  const contentJs = `(() => {
  const isAcsiSite = /(^|\\.)acsionline\\.org$/i.test(window.location.hostname);
  let suppressUntil = 0;
  let isFilling = false;
  let lastFingerprint = '';
  let debounceTimer = null;

  const norm = (s) => String(s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  const fingerprint = (d) =>
    [
      d?.cognome || '',
      d?.nome || '',
      d?.cf || '',
      d?.email || '',
      d?.telefono || '',
      d?.senzaCfItaliano ? '1' : '0',
      d?.tipoTesseraAcsi || '',
      d?.personaConDisabilita ? '1' : '0',
      d?.dataCertificatoMedico || '',
      d?.qualificaAcsi || '',
      Array.isArray(d?.disciplineAcsi) ? d.disciplineAcsi.join(',') : '',
      Array.isArray(d?.disciplineConi) ? d.disciplineConi.join(',') : '',
      d?.assicurazioneAcsi || '',
      d?.consenso24 || '',
      d?.consenso25 || '',
      d?.autorizzazioneImmagine || '',
    ].join('|');

  const esc = (v) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : String(v).replace(/"/g, '\\\\"'));

  const toIsoDate = (raw) => {
    const s = String(raw || '').trim();
    if (/^\\d{4}-\\d{2}-\\d{2}$/.test(s)) return s;
    const m = s.match(/^(\\d{1,2})[\\/\\-.](\\d{1,2})[\\/\\-.](\\d{4})$/);
    if (!m) return '';
    return m[3] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0');
  };

  const toItDate = (raw) => {
    const s = String(raw || '').trim();
    const m = s.match(/^(\\d{4})-(\\d{2})-(\\d{2})$/);
    if (m) return m[3] + '/' + m[2] + '/' + m[1];
    return s;
  };

  const splitPhone = (tel) => {
    const t = String(tel || '').trim();
    const m = t.match(/^(\\+\\d{1,4})\\s*(.*)$/);
    return m ? { prefix: m[1], local: m[2] } : { prefix: '+39', local: t };
  };

  const isPlaceholder = (txt) => {
    const n = norm(txt);
    return !n || n.startsWith('seleziona') || n === 'scegli' || n === 'nessuna';
  };

  const readSelectValues = (el) => {
    if (el.multiple) {
      return [...el.selectedOptions]
        .map((o) => String(o.textContent || o.value || '').trim())
        .filter((t) => !isPlaceholder(t));
    }
    const opt = el.selectedOptions?.[0];
    if (!opt || opt.value === '') return '';
    const txt = String(opt.textContent || opt.value || '').trim();
    return isPlaceholder(txt) ? '' : txt;
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const isVisible = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const fireClick = (el) => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    el.click();
  };

  const findFieldContainer = (el) => {
    let cur = el.parentElement;
    let best = el.parentElement;
    for (let i = 0; i < 4 && cur && cur !== document.body; i++) {
      const inputsCount = cur.querySelectorAll('input:not([type=hidden]):not([type=radio]):not([type=checkbox]), select').length;
      if (inputsCount > 2) break;
      best = cur;
      const lbl = cur.querySelector(':scope > label, :scope > div > label, :scope > span > label, .v-label, .control-label');
      if (lbl && norm(lbl.textContent)) break;
      cur = cur.parentElement;
    }
    return best;
  };

  const getHint = (el) => {
    const idLabel = el.id ? document.querySelector('label[for="' + esc(el.id) + '"]') : null;
    const parentLabel = el.closest('label');
    const wrapper = findFieldContainer(el);
    const wrapperLabel = wrapper ? wrapper.querySelector('label, .v-label, .control-label') : null;
    const prevLbl = wrapper && wrapper.previousElementSibling && /label|span|p|div/i.test(wrapper.previousElementSibling.tagName)
      && (wrapper.previousElementSibling.textContent || '').trim().length <= 80
      ? wrapper.previousElementSibling.textContent
      : '';
    return norm([
      idLabel?.textContent,
      parentLabel?.textContent,
      wrapperLabel?.textContent,
      !idLabel && !parentLabel && !wrapperLabel ? prevLbl : '',
      el.getAttribute('placeholder'),
      el.getAttribute('aria-label'),
      el.getAttribute('formcontrolname'),
      el.getAttribute('data-vv-name'),
      el.getAttribute('name'),
      el.id,
    ].filter(Boolean).join(' '));
  };

  const setNativeValue = (el, val) => {
    if (!el || val === undefined || val === null) return false;
    if (el.tagName === 'SELECT') return setNativeSelect(el, val);
    const next = el.type === 'date' ? toIsoDate(val) : (el.type === 'text' && /data/i.test(getHint(el)) ? toItDate(val) : String(val));
    if (!next) return false;
    if (el.value === next) return true;
    el.focus?.();
    const proto = HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, next);
    else el.value = next;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    return true;
  };

  const setNativeSelect = (el, rawVal) => {
    if (!el || rawVal === undefined || rawVal === null || rawVal === '') return false;
    const opts = [...el.options];
    if (el.multiple && Array.isArray(rawVal)) {
      const wanted = rawVal.map((v) => norm(v)).filter(Boolean);
      let changed = false;
      for (const opt of opts) {
        const on = norm(opt.textContent || opt.value);
        const match = opt.value !== '' && on.length > 0 && !isPlaceholder(opt.textContent || opt.value) && wanted.some((w) => norm(opt.value) === w || on === w || on.includes(w));
        if (opt.selected !== match) { opt.selected = match; changed = true; }
      }
      if (changed) {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
      }
      return changed || opts.some((o) => o.selected && !isPlaceholder(o.textContent || o.value));
    }
    const target = norm(Array.isArray(rawVal) ? rawVal[0] : rawVal);
    if (!target) return false;
    const tokens = target.split(' ').filter((w) => w.length >= 2 || /^\\d+$/.test(w));
    const validOpts = opts.filter((o) => {
      const on = norm(o.textContent || o.value);
      return on.length > 0 && !isPlaceholder(o.textContent || o.value);
    });
    const found =
      validOpts.find((o) => norm(o.value) === target || norm(o.textContent) === target) ||
      validOpts.find((o) => {
        const on = norm(o.textContent);
        return on.includes(target) || (on.length >= 3 && target.includes(on));
      }) ||
      validOpts.find((o) => {
        if (tokens.length < 2) return false;
        const on = norm(o.textContent);
        return tokens.every((tk) => on.includes(tk));
      });
    if (!found) return false;
    if (el.value === found.value) return true;
    const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    if (desc && desc.set) desc.set.call(el, found.value);
    else el.value = found.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    return true;
  };

  const TRIGGER_SEL = '[role="combobox"], [aria-haspopup="listbox"], [aria-haspopup="true"], .ng-select-container, .ng-select, .p-dropdown, .p-multiselect, .select2-selection, .v-select, .vs__dropdown-toggle, mat-select, .multiselect__tags, .multiselect, .choices__inner, .dropdown-toggle, .custom-select, .react-select__control, [class*="select__control"], [class*="dropdown-toggle"], [class*="select-trigger"], [class*="dropdown-trigger"], [class*="multiselect"], input[readonly], button, [tabindex="0"]';
  const isActionBtnText = (tn) => /seleziona tutti|deseleziona|calcola|salva|chiudi|annulla/.test(tn);

  const isMainFormInput = (el) => {
    const h = getHint(el);
    return /\\b(cognome|surname|nome|first name|codice fiscale|taxcode|email|e mail|telefono|cellulare|mobile|phone|certificato)\\b/.test(h);
  };

  const findTriggerInside = (scope, lbl) => {
    if (!scope) return null;
    const known = [...scope.querySelectorAll(TRIGGER_SEL)].filter((t) => {
      if (!isVisible(t) || t.tagName === 'SELECT' || t === lbl || t.contains(lbl)) return false;
      const tn = norm(t.textContent);
      if (isActionBtnText(tn)) return false;
      if (t.tagName === 'INPUT') {
        if (t.type !== 'text' && t.type !== 'search') return false;
        if (!t.readOnly && t.getAttribute('role') !== 'combobox' && !t.closest('.ng-select, .v-select, .multiselect, .p-dropdown, .p-multiselect, .choices, .select2')) return false;
        if (isMainFormInput(t)) return false;
      }
      if (t.tagName === 'BUTTON' && !tn && !t.querySelector('svg')) return false;
      return true;
    });
    if (known.length > 0) return known[0];
    const fallback = [...scope.querySelectorAll('div, span, a, p')].filter((t) => {
      if (!isVisible(t) || t === lbl || t.contains(lbl) || lbl.contains(t)) return false;
      if (t.querySelector('input[type="radio"], input[type="checkbox"], select')) return false;
      const tn = norm(t.textContent);
      if (!tn || tn.length > 60 || isActionBtnText(tn)) return false;
      const looksPlaceholder = tn.startsWith('seleziona una opzione') || tn.startsWith('seleziona opzione') || tn.startsWith('seleziona un') || tn === 'seleziona';
      const looksPrefix = tn.includes('39 italy') || /^\\+?39\\b/.test(String(t.textContent || '').trim());
      if (!looksPlaceholder && !looksPrefix) return false;
      const r = t.getBoundingClientRect();
      return r.height >= 20 && r.height <= 80 && r.width >= 60;
    });
    if (fallback.length === 0) return null;
    fallback.sort((a, b) => {
      const ar = a.getBoundingClientRect();
      const br = b.getBoundingClientRect();
      return (ar.width * ar.height) - (br.width * br.height);
    });
    return fallback[0];
  };

  const findTriggerBelowLabel = (lbl) => {
    const lr = lbl.getBoundingClientRect();
    const candidates = [...document.querySelectorAll('button, input[readonly], [role="combobox"], [aria-haspopup], [tabindex="0"], .ng-select-container, .ng-select, .p-dropdown, .p-multiselect, .select2-selection, .v-select, .vs__dropdown-toggle, mat-select, .multiselect__tags, .multiselect, .choices__inner, .dropdown-toggle, .custom-select, div, span, a')].filter((el) => {
      if (!isVisible(el) || el === lbl || el.contains(lbl) || lbl.contains(el)) return false;
      if (el.tagName === 'SELECT' || el.tagName === 'LABEL') return false;
      if (el.querySelector('input[type="radio"], input[type="checkbox"], select')) return false;
      if (el.tagName === 'INPUT' && (!el.readOnly && el.getAttribute('role') !== 'combobox')) return false;
      if (el.tagName === 'INPUT' && isMainFormInput(el)) return false;
      const tn = norm(el.textContent);
      if (isActionBtnText(tn) || tn.length > 80) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 90 || r.height < 24 || r.height > 92) return false;
      const dy = r.top - lr.bottom;
      if (dy < -8 || dy > 85) return false;
      const dx = Math.abs(r.left - lr.left);
      return dx <= 160;
    });
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      const score = (el) => {
        const tn = norm(el.textContent);
        let s = 0;
        if (tn.startsWith('seleziona una opzione') || tn.startsWith('seleziona opzione') || tn.startsWith('seleziona un') || tn === 'seleziona') s -= 40;
        if (tn.includes('39 italy') || /^\\+?39\\b/.test(String(el.textContent || '').trim())) s -= 35;
        if (el.matches('[role="combobox"], [aria-haspopup], button, input[readonly], .ng-select-container, .p-dropdown, .p-multiselect, .select2-selection, .v-select, .multiselect__tags, .choices__inner')) s -= 25;
        if (el.getAttribute('tabindex') === '0') s -= 10;
        const r = el.getBoundingClientRect();
        s += Math.abs(r.top - lr.bottom) * 0.2;
        s += (r.width * r.height) / 5000;
        return s;
      };
      return score(a) - score(b);
    });
    return candidates[0];
  };

  const findCustomTriggerForLabel = (labelMatcher, skipTexts = []) => {
    const candidates = [...document.querySelectorAll('label, .v-label, .control-label, strong, b, span, p, div')].filter((el) => {
      if (!isVisible(el) || el.children.length > 3) return false;
      if (el.closest('button, [role="option"], [role="listbox"]')) return false;
      const txt = norm(el.textContent);
      if (!txt || txt.length > 70) return false;
      if (skipTexts.some((s) => txt.includes(s))) return false;
      return labelMatcher(txt);
    });
    candidates.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
    for (const lbl of candidates) {
      const geoTrig = findTriggerBelowLabel(lbl);
      if (geoTrig) return { trigger: geoTrig, scope: lbl.parentElement || document.body };
      let box = lbl.parentElement;
      for (let d = 0; d < 4 && box && box !== document.body; d++) {
        const textInputs = [...box.querySelectorAll('input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]):not([readonly])')].filter((i) => isVisible(i) && isMainFormInput(i));
        if (textInputs.length > 0 && !labelMatcher('cellulare prefisso')) break;
        const lblCount = [...box.querySelectorAll('label')].filter((l) => !l.closest('[role="listbox"], [class*="dropdown-menu"], [class*="options"]')).length;
        if (lblCount > 2 && d > 1) break;
        const trig = findTriggerInside(box, lbl) || findTriggerInside(box.nextElementSibling, lbl);
        if (trig) return { trigger: trig, scope: box };
        box = box.parentElement;
      }
    }
    return null;
  };

  const OPTION_SEL = '[role="option"], [role="listbox"] li, [role="listbox"] div, .ng-option, .p-dropdown-item, .p-multiselect-item, .select2-results__option, .v-list-item, mat-option, .multiselect__option, .multiselect__element, .choices__item--choice, .vs__dropdown-option, .dropdown-item, [class*="dropdown"] li, [class*="dropdown"] label, [class*="dropdown"] button, [class*="menu"] li, [class*="menu"] div, [class*="option"], [class*="listbox"] div, [class*="list"] li';
  const ALL_OPT_SCAN = OPTION_SEL + ', li, label, button, div, span, a';
  const snapshotVisible = () => new Set([...document.querySelectorAll(ALL_OPT_SCAN)].filter((el) => isVisible(el)));

  const findBestOption = (rawVal, beforeSet, trigger) => {
    const target = norm(rawVal);
    if (!target) return { el: null, count: 0 };
    const tokens = target.split(' ').filter((w) => w.length >= 2 || /^\\d+$/.test(w));
    const selItems = [...document.querySelectorAll(OPTION_SEL)].filter((el) => isVisible(el));
    const newItems = [...document.querySelectorAll('li, label, button, div, span, a')].filter((el) => !beforeSet.has(el) && isVisible(el));
    const merged = [...new Set([...newItems, ...selItems])].filter((el) => {
      if (trigger && (el === trigger || el.contains(trigger) || (trigger.contains(el) && !el.closest('[role="listbox"], [class*="menu"], [class*="dropdown-menu"], [class*="options"]')))) return false;
      if (el.children.length > 6) return false;
      const txt = (el.textContent || '').trim();
      if (!txt || txt.length > 140) return false;
      const tn = norm(txt);
      if (!tn || isPlaceholder(txt) || isActionBtnText(tn)) return false;
      return true;
    });
    const rank = (arr) => arr.sort((a, b) => {
      const aNew = beforeSet.has(a) ? 1 : 0;
      const bNew = beforeSet.has(b) ? 1 : 0;
      if (aNew !== bNew) return aNew - bNew;
      if (a.children.length !== b.children.length) return a.children.length - b.children.length;
      return (a.textContent || '').length - (b.textContent || '').length;
    });
    const exact = rank(merged.filter((el) => norm(el.textContent) === target));
    if (exact.length) return { el: exact[0], count: merged.length };
    const partial = rank(merged.filter((el) => {
      const on = norm(el.textContent);
      return on.includes(target) || (on.length >= 3 && target.includes(on));
    }));
    if (partial.length) return { el: partial[0], count: merged.length };
    if (tokens.length >= 2) {
      const byTokens = rank(merged.filter((el) => {
        const on = norm(el.textContent);
        return tokens.every((tk) => on.includes(tk));
      }));
      if (byTokens.length) return { el: byTokens[0], count: merged.length };
    }
    return { el: null, count: merged.length };
  };

  const findOverlaySearchInput = (beforeSet, trigger) => {
    const inputs = [...document.querySelectorAll('input[type="text"], input[type="search"], input:not([type])')].filter((i) => isVisible(i) && !i.readOnly && !isMainFormInput(i));
    const isInOverlay = (i) => Boolean(i.closest('[role="listbox"], [role="dialog"], .dropdown-menu, .ng-dropdown-panel, .p-dropdown-panel, .p-multiselect-panel, .select2-dropdown, .vs__dropdown-menu, .multiselect__content-wrapper'));
    const hasSearchHint = (i) => /cerca|search|filtr|filter/i.test([i.getAttribute('placeholder'), i.getAttribute('aria-label'), i.getAttribute('name'), i.className].filter(Boolean).join(' '));
    const fresh = inputs.find((i) => !beforeSet.has(i) && (isInOverlay(i) || hasSearchHint(i) || (trigger && trigger.contains(i))));
    if (fresh) return fresh;
    return (trigger ? inputs.find((i) => trigger.contains(i)) : null) || null;
  };

  const isAlreadySelected = (trigger, scope, val, isMulti) => {
    const tNorm = norm(trigger.textContent);
    const vNorm = norm(val);
    if (!vNorm) return false;
    if (/^\\+?\\d{1,4}$/.test(String(val).trim())) {
      return new RegExp('\\\\b' + vNorm + '\\\\b').test(tNorm);
    }
    if (!isMulti) return tNorm.includes(vNorm);
    if (tNorm.includes(vNorm)) return true;
    return scope ? [...scope.querySelectorAll('span, div, li')].some((c) => c !== trigger && norm(c.textContent) === vNorm) : false;
  };

  const closeDropdown = async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.body.click();
    await sleep(100);
  };

  const hasNewVisibleNodes = (beforeSet) => [...document.querySelectorAll('li, label, button, div, span, a, [role="option"]')].some((el) => !beforeSet.has(el) && isVisible(el));

  const openDropdownSmart = async (trigger, beforeSet) => {
    try { trigger.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch {}
    await sleep(60);
    trigger.click();
    await sleep(220);
    if (trigger.getAttribute('aria-expanded') === 'true' || hasNewVisibleNodes(beforeSet)) return;
    const r = trigger.getBoundingClientRect();
    const hit = document.elementFromPoint(r.right - Math.min(20, r.width / 4), r.top + r.height / 2) || trigger;
    hit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    hit.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    hit.click();
    await sleep(220);
  };

  const fillCustomDropdown = async (labelMatcher, wantedRaw, isMulti, skipTexts = [], debugLog = null, debugKey = '') => {
    const wanted = (Array.isArray(wantedRaw) ? wantedRaw : [wantedRaw]).map((v) => String(v || '').trim()).filter(Boolean);
    if (!wanted.length) return false;
    const found = findCustomTriggerForLabel(labelMatcher, skipTexts);
    if (!found) {
      if (debugLog) debugLog.push({ field: debugKey, trigger: false });
      return false;
    }
    const { trigger, scope } = found;
    if (wanted.every((w) => isAlreadySelected(trigger, scope, w, isMulti))) return true;
    const beforeSet = snapshotVisible();
    await openDropdownSmart(trigger, beforeSet);
    let ok = false;
    let lastCount = 0;
    for (const val of wanted) {
      let hit = null;
      for (let attempt = 0; attempt < 10; attempt++) {
        const res = findBestOption(val, beforeSet, trigger);
        lastCount = res.count;
        if (res.el) { hit = res.el; break; }
        await sleep(110);
      }
      if (!hit) {
        const searchEl = findOverlaySearchInput(beforeSet, trigger);
        if (searchEl) {
          setNativeValue(searchEl, val);
          await sleep(280);
          const res2 = findBestOption(val, beforeSet, trigger);
          lastCount = res2.count;
          if (res2.el) hit = res2.el;
        }
      }
      if (hit) {
        const cb = hit.tagName === 'INPUT' && hit.type === 'checkbox' ? hit : hit.querySelector?.('input[type="checkbox"]');
        if (cb) {
          if (!cb.checked) fireClick(cb);
        } else {
          const alreadySel = hit.getAttribute('aria-selected') === 'true' || hit.classList.contains('selected') || hit.classList.contains('p-highlight') || hit.classList.contains('active');
          if (!alreadySel) fireClick(hit);
        }
        ok = true;
        await sleep(160);
      }
    }
    if (isMulti || !ok) await closeDropdown();
    if (debugLog) debugLog.push({ field: debugKey, trigger: true, tag: trigger.tagName, cls: String(trigger.className || '').slice(0, 60), ok, optionsSeen: lastCount });
    return ok;
  };

  const showSyncToast = (filledCount, missingKeys) => {
    const prev = document.getElementById('disaster-acsi-toast');
    if (prev) prev.remove();
    const el = document.createElement('div');
    el.id = 'disaster-acsi-toast';
    el.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:2147483647;max-width:340px;padding:10px 14px;border-radius:10px;background:#13161c;border:1px solid #f59e0b;color:#f4f4f5;font:12px/1.4 system-ui,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.45);';
    const labelMap = {
      cognome: 'Cognome', nome: 'Nome', cf: 'CF', email: 'Email', telefono: 'Cellulare',
      prefisso: 'Prefisso', senzaCfItaliano: 'Senza CF', personaConDisabilita: 'Disabilità',
      tipoTesseraAcsi: 'Tessera', dataCertificatoMedico: 'Cert. medico', qualificaAcsi: 'Qualifica',
      disciplineAcsi: 'Disc. ACSI', disciplineConi: 'Disc. CONI', assicurazioneAcsi: 'Assicurazione',
      consenso24: 'Cons. 2.4', consenso25: 'Cons. 2.5', autorizzazioneImmagine: 'Immagine',
    };
    const missText = missingKeys.length ? ' · Da verificare: ' + missingKeys.map((k) => labelMap[k] || k).join(', ') : '';
    el.textContent = 'DIS_ASTER: compilati ' + filledCount + ' campi' + missText;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), missingKeys.length ? 8000 : 4500);
  };

  const toBoolChoice = (val) => {
    if (typeof val === 'boolean') return val ? 'si' : 'no';
    const n = norm(val);
    if (!n) return null;
    if (n.includes('non presto') || n.includes('non autorizzo') || n === 'no' || n === '0' || n === 'false') return 'no';
    if (n.includes('presto') || n.includes('autorizzo') || n === 'si' || n === 'yes' || n === '1' || n === 'true') return 'si';
    return null;
  };

  const radioChoice = (el) => {
    const idLbl = el.id ? document.querySelector('label[for="' + esc(el.id) + '"]') : null;
    const lbl = el.closest('label');
    const itemWrap = el.closest('.v-radio, .form-check, .custom-control, .radio, .el-radio');
    const siblingText = el.nextElementSibling ? el.nextElementSibling.textContent : '';
    const raw = norm([idLbl?.textContent, lbl?.textContent, itemWrap?.textContent, siblingText, el.getAttribute('aria-label'), el.value].filter(Boolean).join(' '));
    if (/\\b(si|yes|true)\\b/.test(raw) && !/\\bno\\b/.test(raw)) return 'si';
    if (/\\bno\\b|\\bfalse\\b/.test(raw)) return 'no';
    if (el.value === '1' || el.value === 'Y') return 'si';
    if (el.value === '0' || el.value === 'N') return 'no';
    return null;
  };

  const radioTopic = (el) => {
    const attrHint = norm([el.getAttribute('name'), el.id, el.getAttribute('formcontrolname'), el.getAttribute('data-vv-name')].filter(Boolean).join(' '));
    const checkHint = (txt, isAttr) => {
      const hasSenzaCf = txt.includes('senza codice fiscale') || (isAttr && (txt.includes('senzacf') || txt.includes('notaxcode') || txt.includes('no cf')));
      const hasDisab = txt.includes('persona con disabilit') || txt.includes('disabilita') || (isAttr && (txt.includes('disab') || txt.includes('handicap')));
      const has24 = txt.includes('punto 2 4') || /\\b2 4\\b/.test(txt) || (isAttr && (txt.includes('24') || txt.includes('2 4')));
      const has25 = txt.includes('punto 2 5') || /\\b2 5\\b/.test(txt) || (isAttr && (txt.includes('25') || txt.includes('2 5')));
      const hasImg = txt.includes('fotografie') || txt.includes('riprese audio') || txt.includes('propria immagine') || txt.includes('autorizzato acsi') || txt.includes('marketing promo') || (isAttr && (txt.includes('image') || txt.includes('immagine') || txt.includes('photo')));
      if (hasSenzaCf && !hasDisab && !has24 && !has25 && !hasImg) return 'senzaCfItaliano';
      if (hasDisab && !hasSenzaCf && !has24 && !has25 && !hasImg) return 'personaConDisabilita';
      const count = (has24 ? 1 : 0) + (has25 ? 1 : 0) + (hasImg ? 1 : 0);
      if (count === 1) {
        if (has24) return 'consenso24';
        if (has25) return 'consenso25';
        if (hasImg) return 'autorizzazioneImmagine';
      }
      return count > 1 ? 'MULTI' : null;
    };
    const fromAttr = checkHint(attrHint, true);
    if (fromAttr && fromAttr !== 'MULTI') return fromAttr;
    let cur = el.parentElement;
    for (let depth = 0; depth < 7 && cur; depth++) {
      const hit = checkHint(norm(cur.textContent || ''), false);
      if (hit && hit !== 'MULTI') return hit;
      if (!hit && cur.previousElementSibling) {
        const prevHit = checkHint(norm(cur.previousElementSibling.textContent || ''), false);
        if (prevHit && prevHit !== 'MULTI') return prevHit;
      }
      if (hit === 'MULTI') {
        const radiosInBlock = [...cur.querySelectorAll('input[type="radio"]')];
        const groups = [];
        for (const r of radiosInBlock) {
          const gKey = r.name || r.closest('[role="radiogroup"], .v-input--radio-group, .form-group, div')?.outerHTML?.slice(0, 60) || '';
          if (!groups.length || (r.name ? groups[groups.length - 1].key !== r.name : groups[groups.length - 1].els.length >= 2 && groups[groups.length - 1].key !== gKey)) {
            groups.push({ key: r.name || gKey, els: [r] });
          } else {
            groups[groups.length - 1].els.push(r);
          }
        }
        const idx = groups.findIndex((g) => g.els.includes(el));
        if (groups.length >= 3 && idx >= groups.length - 3) {
          const tailIdx = idx - (groups.length - 3);
          return ['consenso24', 'consenso25', 'autorizzazioneImmagine'][tailIdx] || null;
        }
        break;
      }
      cur = cur.parentElement;
    }
    return null;
  };

  const selectRadio = (el) => {
    if (!el || el.checked) return;
    el.click();
    if (!el.checked) {
      const lbl = (el.id && document.querySelector('label[for="' + esc(el.id) + '"]')) || el.closest('label, .v-radio, .custom-control, .form-check');
      if (lbl) lbl.click();
    }
    if (!el.checked) {
      el.checked = true;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };

  const readAcsiFields = () => {
    const data = {
      cognome: '',
      nome: '',
      cf: '',
      email: '',
      telefono: '',
      dataNascita: '',
      senzaCfItaliano: false,
      tipoTesseraAcsi: '',
      personaConDisabilita: false,
      dataCertificatoMedico: '',
      qualificaAcsi: '',
      disciplineAcsi: [],
      disciplineConi: [],
      assicurazioneAcsi: '',
      consenso24: '',
      consenso25: '',
      autorizzazioneImmagine: '',
    };
    const fields = document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select');
    for (const el of fields) {
      if (el.closest('[role="listbox"], .dropdown-menu, .ng-dropdown-panel, .p-dropdown-panel, .p-multiselect-panel, .select2-dropdown, .multiselect__content-wrapper')) continue;
      if (el.classList.contains('multiselect__input')) continue;
      if (el.classList.contains('phone-number-local-input')) {
        if ((el.value || '').trim()) data.telefono = el.value.trim();
        continue;
      }
      if (el.classList.contains('mx-input')) {
        if ((el.value || '').trim()) data.dataCertificatoMedico = toItDate(el.value.trim());
        continue;
      }
      const hint = getHint(el);
      if (!hint || /\\b(cerca|search|filtr)\\b/.test(hint)) continue;
      if (el.tagName === 'SELECT') {
        const sval = readSelectValues(el);
        if (Array.isArray(sval)) {
          if (sval.length > 0 && (hint.includes('discipline acsi') || hint.includes('disciplina acsi'))) data.disciplineAcsi = sval;
          else if (sval.length > 0 && (hint.includes('discipline coni') || hint.includes('disciplina coni'))) data.disciplineConi = sval;
        } else if (sval) {
          if (!data.qualificaAcsi && hint.includes('qualifica')) data.qualificaAcsi = sval;
          else if (!data.assicurazioneAcsi && (hint.includes('assicurazione') || hint.includes('polizza'))) data.assicurazioneAcsi = sval;
          else if (!data.tipoTesseraAcsi && hint.includes('tessera') && !hint.includes('numero') && !hint.includes('altra')) data.tipoTesseraAcsi = sval;
          else if (data.disciplineAcsi.length === 0 && (hint.includes('discipline acsi') || hint.includes('disciplina acsi'))) data.disciplineAcsi = [sval];
          else if (data.disciplineConi.length === 0 && (hint.includes('discipline coni') || hint.includes('disciplina coni'))) data.disciplineConi = [sval];
        }
        continue;
      }
      const val = (el.value || '').trim();
      if (!val) continue;
      if (!data.cognome && (hint.includes('cognome') || hint.includes('surname'))) data.cognome = val.toUpperCase();
      else if (!data.nome && (hint.includes('nome') || hint.includes('first name')) && !hint.includes('cognome')) data.nome = val.toUpperCase();
      else if (!data.cf && (hint.includes('codice fiscale') || hint.includes('taxcode') || hint === 'cf') && !hint.includes('senza')) data.cf = val.toUpperCase();
      else if (!data.email && (hint.includes('email') || hint.includes('mail'))) data.email = val.toLowerCase();
      else if (!data.telefono && (hint.includes('cellulare') || hint.includes('telefono') || hint.includes('mobile') || hint.includes('phone'))) data.telefono = val;
      else if (!data.dataNascita && (hint.includes('data di nascita') || hint.includes('data nascita'))) data.dataNascita = val;
      else if (!data.dataCertificatoMedico && (hint.includes('certificato medico') || hint.includes('emissione certificato'))) data.dataCertificatoMedico = toItDate(val);
    }
    const readVueMs = (inputId, multi) => {
      const inp = document.getElementById(inputId);
      const ms = inp ? inp.closest('.multiselect') : null;
      if (!ms) return multi ? [] : '';
      if (multi) {
        return [...ms.querySelectorAll('.multiselect__tag')].map((t) => String(t.querySelector('span')?.textContent || t.textContent || '').trim()).filter((t) => t && !isPlaceholder(t));
      }
      const single = ms.querySelector('.multiselect__single');
      const txt = single ? String(single.textContent || '').trim() : '';
      if (txt && !isPlaceholder(txt)) return txt;
      const owns = ms.getAttribute('aria-owns');
      const list = (owns && document.getElementById(owns)) || ms.querySelector('.multiselect__content');
      const selOpt = list ? list.querySelector('.multiselect__option--selected') : null;
      const selTxt = selOpt ? String(selOpt.textContent || '').trim() : '';
      return selTxt && !isPlaceholder(selTxt) ? selTxt : '';
    };
    const msTessera = readVueMs('idmembercard', false);
    if (msTessera) data.tipoTesseraAcsi = msTessera;
    const msQual = readVueMs('idroletype', false);
    if (msQual) data.qualificaAcsi = msQual;
    const msAcsi = readVueMs('activities', true);
    if (msAcsi.length) data.disciplineAcsi = msAcsi;
    const msConi = readVueMs('coni2activities', true);
    if (msConi.length) data.disciplineConi = msConi;
    const msAssic = readVueMs('idinsurance', false);
    if (msAssic) data.assicurazioneAcsi = msAssic;
    for (const r of document.querySelectorAll('input[type="radio"]:checked')) {
      const topic = radioTopic(r);
      const choice = radioChoice(r);
      if (!topic || !choice) continue;
      if (topic === 'senzaCfItaliano') data.senzaCfItaliano = choice === 'si';
      else if (topic === 'personaConDisabilita') data.personaConDisabilita = choice === 'si';
      else if (topic === 'consenso24') data.consenso24 = choice === 'si' ? 'Presto il consenso' : 'Non presto';
      else if (topic === 'consenso25') data.consenso25 = choice === 'si' ? 'Presto il consenso' : 'Non presto';
      else if (topic === 'autorizzazioneImmagine') data.autorizzazioneImmagine = choice === 'si' ? 'Autorizzo' : 'Non autorizzo';
    }
    return data;
  };

  const FIXED_DEFAULTS = {
    senzaCfItaliano: false,
    personaConDisabilita: false,
    qualificaAcsi: ${JSON.stringify(DEFAULT_ACSI_QUALIFICA)},
    disciplineAcsi: ${JSON.stringify([...DEFAULT_ACSI_DISCIPLINE_ACSI])},
    assicurazioneAcsi: ${JSON.stringify(DEFAULT_ACSI_ASSICURAZIONE)},
  };

  const withFixedDefaults = (raw) => {
    const src = raw || {};
    const disc = Array.isArray(src.disciplineAcsi)
      ? src.disciplineAcsi.map((s) => String(s || '').trim()).filter(Boolean)
      : [];
    return {
      ...src,
      senzaCfItaliano: typeof src.senzaCfItaliano === 'boolean' ? src.senzaCfItaliano : FIXED_DEFAULTS.senzaCfItaliano,
      personaConDisabilita: typeof src.personaConDisabilita === 'boolean' ? src.personaConDisabilita : FIXED_DEFAULTS.personaConDisabilita,
      qualificaAcsi: String(src.qualificaAcsi || '').trim() || FIXED_DEFAULTS.qualificaAcsi,
      disciplineAcsi: disc.length > 0 ? disc : FIXED_DEFAULTS.disciplineAcsi.slice(),
      assicurazioneAcsi: String(src.assicurazioneAcsi || '').trim() || FIXED_DEFAULTS.assicurazioneAcsi,
    };
  };

  const isPhonePrefixSelect = (el, hint) => {
    if (el.tagName !== 'SELECT') return false;
    if (hint.includes('prefiss')) return true;
    return [...el.options].some((o) => {
      const txt = String(o.textContent || o.value || '').trim();
      return norm(txt).includes('39 italy') || /^\\+39\\b/.test(txt);
    });
  };

  const stripCodePrefix = (s) => String(s || '').replace(/^\\s*[A-Za-z0-9]{1,10}\\s*[-–—]\\s*/, '').trim();

  const ACSI_DISCIPLINE_ALIASES = {
    'culturale ricreativa': ['circolo culturale', 'promozione sociale'],
    'attivita ricreativa': ['circolo culturale', 'promozione sociale'],
    'arti e cultura': ['circolo culturale', 'letteratura'],
    'attivita sociali e aps': ['promozione sociale', 'volontariato'],
    'musica e spettacolo': ['musica', 'attivita teatrali e spettacolo'],
  };

  const findMsOption = (listEl, rawVal, inputId = '') => {
    if (!listEl) return null;
    const opts = [...listEl.querySelectorAll('.multiselect__option, [role="option"], li')].filter((el) => {
      if (!el || el.classList.contains('multiselect__option--disabled')) return false;
      const t = (el.textContent || '').trim();
      const tn = norm(t);
      if (!tn || tn.includes('no elements found') || tn.includes('list is empty') || tn.includes('nessun risultato') || tn.includes('nessun elemento')) return false;
      if (el.tagName === 'LI' && el.querySelector('.multiselect__option')) return false;
      return true;
    });
    const baseTargets = [...new Set([norm(rawVal), norm(stripCodePrefix(rawVal))].filter(Boolean))];
    const targets = [...baseTargets];
    if (inputId === 'activities') {
      for (const bt of baseTargets) {
        const aliases = ACSI_DISCIPLINE_ALIASES[bt];
        if (aliases) {
          for (const a of aliases) {
            if (!targets.includes(a)) targets.push(a);
          }
        }
      }
    }
    for (const target of targets) {
      const exact = opts.find((o) => norm(o.textContent) === target);
      if (exact) return exact;
    }
    for (const target of targets) {
      const starts = opts.find((o) => norm(o.textContent).startsWith(target));
      if (starts) return starts;
    }
    for (const target of targets) {
      const contains = opts.find((o) => norm(o.textContent).includes(target));
      if (contains) return contains;
    }
    for (const target of targets) {
      const rev = opts.find((o) => {
        const on = norm(o.textContent);
        return on.length >= 4 && new RegExp('\\\\b' + on + '\\\\b').test(target);
      });
      if (rev) return rev;
    }
    for (const target of targets) {
      const tokens = target.split(' ').filter((w) => w.length >= 3 || /^\\d+$/.test(w));
      if (tokens.length >= 2) {
        const tok = opts.find((o) => {
          const on = norm(o.textContent);
          return tokens.every((tk) => on.includes(tk));
        });
        if (tok) return tok;
      }
    }
    return null;
  };

  const readMsSelected = (ms) => {
    const tags = [...ms.querySelectorAll('.multiselect__tag')].map((t) => norm(t.querySelector('span')?.textContent || t.textContent)).filter(Boolean);
    const single = ms.querySelector('.multiselect__single');
    if (single && norm(single.textContent) && !isPlaceholder(single.textContent)) return [norm(single.textContent), ...tags];
    const owns = ms.getAttribute('aria-owns');
    const list = (owns && document.getElementById(owns)) || ms.querySelector('.multiselect__content');
    if (list) {
      const selOpts = [...list.querySelectorAll('.multiselect__option--selected')].map((o) => norm(o.textContent)).filter((t) => t && !isPlaceholder(t));
      if (selOpts.length) return [...new Set([...tags, ...selOpts])];
    }
    return tags;
  };

  const closeVueMs = async (ms, input) => {
    if (!ms) return;
    const escOpts = { key: 'Escape', keyCode: 27, which: 27, bubbles: true };
    if (input) {
      input.dispatchEvent(new KeyboardEvent('keydown', escOpts));
      input.dispatchEvent(new KeyboardEvent('keyup', escOpts));
      try { input.blur(); } catch {}
    }
    ms.dispatchEvent(new KeyboardEvent('keydown', escOpts));
    ms.dispatchEvent(new KeyboardEvent('keyup', escOpts));
    try { ms.blur(); } catch {}
    await sleep(90);
    if (ms.classList.contains('multiselect--active')) {
      const arrow = ms.querySelector('.multiselect__select');
      if (arrow) {
        arrow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        await sleep(90);
      }
    }
    if (ms.classList.contains('multiselect--active')) {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      document.body.click();
      await sleep(90);
    }
  };

  const closeAllVueMs = async (exceptMs = null) => {
    for (const openMs of document.querySelectorAll('.multiselect--active')) {
      if (openMs === exceptMs) continue;
      await closeVueMs(openMs, openMs.querySelector('input.multiselect__input'));
    }
  };

  const setVueMultiselect = async (inputId, wantedRaw, isMulti, debugLog = null, debugKey = '', optsCfg = null) => {
    const pickFirstMatch = Boolean(optsCfg && optsCfg.pickFirstMatch);
    const input = document.getElementById(inputId);
    const ms = input ? input.closest('.multiselect') : null;
    if (!ms) {
      if (debugLog) debugLog.push({ field: debugKey, mode: 'vue-ms', found: false });
      return null;
    }
    const wanted = (Array.isArray(wantedRaw) ? wantedRaw : [wantedRaw]).map((v) => String(v || '').trim()).filter(Boolean);
    if (!wanted.length) return false;
    const matchesCur = (w, curList) => {
      const wn = norm(w);
      const ws = norm(stripCodePrefix(w));
      const checks = [wn, ws];
      if (inputId === 'activities') {
        for (const c of [wn, ws]) {
          const al = ACSI_DISCIPLINE_ALIASES[c];
          if (al) checks.push(...al);
        }
      }
      return curList.some((c) => checks.some((k) => k && (c === k || c.includes(k) || (c.length >= 4 && k.includes(c)))));
    };
    const isAlready = (w) => matchesCur(w, readMsSelected(ms));
    const alreadyDone = pickFirstMatch ? wanted.some(isAlready) : wanted.every(isAlready);
    if (alreadyDone) {
      if (ms.classList.contains('multiselect--active')) await closeVueMs(ms, input);
      if (debugLog) debugLog.push({ field: debugKey, mode: 'vue-ms', found: true, already: true, cur: readMsSelected(ms) });
      return true;
    }
    const getList = () => {
      const owns = ms.getAttribute('aria-owns');
      return (owns && document.getElementById(owns)) || ms.querySelector('.multiselect__content');
    };
    await closeAllVueMs(ms);
    try { ms.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch {}
    await sleep(60);
    if (!ms.classList.contains('multiselect--active')) {
      const arrow = ms.querySelector('.multiselect__select');
      if (arrow) {
        arrow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        await sleep(160);
      }
      if (!ms.classList.contains('multiselect--active')) {
        input.focus();
        await sleep(160);
      }
      if (!ms.classList.contains('multiselect--active') && arrow) {
        arrow.click();
        await sleep(160);
      }
    }
    let okCount = 0;
    let sampleOpts = [];
    for (const val of wanted) {
      if (isAlready(val)) {
        okCount++;
        if (pickFirstMatch) break;
        continue;
      }
      let list = getList();
      let opt = null;
      for (let attempt = 0; attempt < 6; attempt++) {
        list = getList();
        opt = findMsOption(list, val, inputId);
        if (opt) break;
        await sleep(90);
      }
      if (!opt) {
        const cleanSearch = stripCodePrefix(val) || val;
        setNativeValue(input, cleanSearch);
        await sleep(240);
        list = getList();
        opt = findMsOption(list, val, inputId);
        if (!opt) {
          setNativeValue(input, '');
          await sleep(120);
        }
      }
      if (list) {
        sampleOpts = [...list.querySelectorAll('.multiselect__option')].slice(0, 8).map((o) => String(o.textContent || '').trim().slice(0, 45));
      }
      if (opt) {
        try { opt.scrollIntoView({ block: 'nearest', behavior: 'instant' }); } catch {}
        await sleep(50);
        if (!opt.classList.contains('multiselect__option--selected')) {
          opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
          await sleep(120);
          if (!isAlready(val) && !opt.classList.contains('multiselect__option--selected')) {
            opt.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
            opt.click();
            await sleep(160);
          }
        }
        if (isAlready(val) || opt.classList.contains('multiselect__option--selected')) {
          okCount++;
          if (pickFirstMatch) break;
        }
      }
    }
    await closeVueMs(ms, input);
    const ok = okCount > 0;
    if (debugLog) debugLog.push({ field: debugKey, mode: 'vue-ms', found: true, ok, okCount, cur: readMsSelected(ms), sampleOpts });
    return ok;
  };

  const fillAcsiFields = async (rawData) => {
    if (!rawData) return;
    const data = withFixedDefaults(rawData);
    isFilling = true;
    suppressUntil = Date.now() + 10000;
    const phoneParts = splitPhone(data.telefono);
    const done = new Set();
    let lastDebug = [];
    try {

    const runPass = async () => {
      const fields = document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select');
      for (const el of fields) {
        if (!isVisible(el)) continue;
        if (el.classList.contains('phone-number-local-input')) {
          if (!done.has('telefono') && data.telefono && setNativeValue(el, phoneParts.local || data.telefono)) done.add('telefono');
          continue;
        }
        if (el.classList.contains('mx-input')) {
          if (!done.has('dataCertificatoMedico') && data.dataCertificatoMedico && setNativeValue(el, toItDate(data.dataCertificatoMedico))) done.add('dataCertificatoMedico');
          continue;
        }
        if (el.classList.contains('multiselect__input')) continue;
        const hint = getHint(el);
        if (!hint && !isPhonePrefixSelect(el, '')) continue;
        if (isPhonePrefixSelect(el, hint)) {
          if (!done.has('prefisso') && setNativeSelect(el, phoneParts.prefix || '+39')) done.add('prefisso');
          continue;
        }
        if (!done.has('cognome') && (hint.includes('cognome') || hint.includes('surname')) && data.cognome && setNativeValue(el, data.cognome)) done.add('cognome');
        else if (!done.has('nome') && (hint.includes('nome') || hint.includes('first name')) && !hint.includes('cognome') && data.nome && setNativeValue(el, data.nome)) done.add('nome');
        else if (!done.has('cf') && (hint.includes('codice fiscale') || hint.includes('taxcode') || hint === 'cf') && !hint.includes('senza') && data.cf && setNativeValue(el, data.cf)) done.add('cf');
        else if (!done.has('email') && (hint.includes('email') || hint.includes('e mail') || hint.includes('mail')) && data.email && setNativeValue(el, data.email)) done.add('email');
        else if (!done.has('telefono') && (hint.includes('cellulare') || hint.includes('telefono') || hint.includes('mobile') || hint.includes('phone')) && data.telefono) {
          const box = findFieldContainer(el);
          const hasPrefixSibling = box ? [...box.querySelectorAll('select, [role="combobox"], button')].some((s) => s !== el && /\\+39|italy|prefiss/i.test(s.textContent || '')) : false;
          if (setNativeValue(el, hasPrefixSibling ? phoneParts.local : data.telefono)) done.add('telefono');
        }
        else if (!done.has('dataNascita') && (hint.includes('data di nascita') || hint.includes('data nascita')) && data.dataNascita && setNativeValue(el, data.dataNascita)) done.add('dataNascita');
        else if (!done.has('dataCertificatoMedico') && (hint.includes('certificato medico') || hint.includes('emissione certificato')) && data.dataCertificatoMedico && setNativeValue(el, data.dataCertificatoMedico)) done.add('dataCertificatoMedico');
        else if (!done.has('qualificaAcsi') && hint.includes('qualifica') && data.qualificaAcsi && setNativeSelect(el, data.qualificaAcsi)) done.add('qualificaAcsi');
        else if (!done.has('disciplineAcsi') && (hint.includes('discipline acsi') || hint.includes('disciplina acsi')) && Array.isArray(data.disciplineAcsi) && data.disciplineAcsi.length > 0 && setNativeSelect(el, data.disciplineAcsi)) done.add('disciplineAcsi');
        else if (!done.has('disciplineConi') && (hint.includes('discipline coni') || hint.includes('disciplina coni')) && Array.isArray(data.disciplineConi) && data.disciplineConi.length > 0 && setNativeSelect(el, data.disciplineConi)) done.add('disciplineConi');
        else if (!done.has('assicurazioneAcsi') && (hint.includes('assicurazione') || hint.includes('polizza')) && data.assicurazioneAcsi && setNativeSelect(el, data.assicurazioneAcsi)) done.add('assicurazioneAcsi');
        else if (!done.has('tipoTesseraAcsi') && el.tagName === 'SELECT' && /\\btessera\\b/.test(hint) && !hint.includes('numero') && !hint.includes('altra') && data.tipoTesseraAcsi && setNativeSelect(el, data.tipoTesseraAcsi)) done.add('tipoTesseraAcsi');
      }
      const desiredRadios = {
        senzaCfItaliano: toBoolChoice(data.senzaCfItaliano),
        personaConDisabilita: toBoolChoice(data.personaConDisabilita),
        consenso24: toBoolChoice(data.consenso24),
        consenso25: toBoolChoice(data.consenso25),
        autorizzazioneImmagine: toBoolChoice(data.autorizzazioneImmagine),
      };
      for (const r of document.querySelectorAll('input[type="radio"]')) {
        const topic = radioTopic(r);
        const choice = radioChoice(r);
        if (!topic || !choice) continue;
        if (desiredRadios[topic] && desiredRadios[topic] === choice) {
          selectRadio(r);
          done.add(topic);
        }
      }
      const debugLog = [];
      const cardCandidates = [];
      const rawCard = String(data.tipoTesseraAcsi || '').trim();
      if (rawCard) cardCandidates.push(rawCard);
      const insClean = stripCodePrefix(data.assicurazioneAcsi);
      if (insClean && !cardCandidates.some((c) => norm(c) === norm(insClean))) cardCandidates.push(insClean);
      if (!cardCandidates.some((c) => norm(c) === 'culturale ricreativa')) cardCandidates.push('Culturale Ricreativa');
      if (!done.has('tipoTesseraAcsi') && cardCandidates.length) {
        const msRes = await setVueMultiselect('idmembercard', cardCandidates, false, debugLog, 'tipoTesseraAcsi', { pickFirstMatch: true });
        if (msRes === true) done.add('tipoTesseraAcsi');
        else if (msRes === null && rawCard && await fillCustomDropdown((t) => /\\btessera\\b/.test(t), rawCard, false, ['numero', 'altra', 'tesserato', 'inserimento'], debugLog, 'tipoTesseraAcsi')) done.add('tipoTesseraAcsi');
      }
      if (!done.has('qualificaAcsi') && data.qualificaAcsi) {
        const msRes = await setVueMultiselect('idroletype', data.qualificaAcsi, false, debugLog, 'qualificaAcsi');
        if (msRes === true) done.add('qualificaAcsi');
        else if (msRes === null && await fillCustomDropdown((t) => t.includes('qualifica'), data.qualificaAcsi, false, [], debugLog, 'qualificaAcsi')) done.add('qualificaAcsi');
      }
      if (!done.has('disciplineAcsi') && Array.isArray(data.disciplineAcsi) && data.disciplineAcsi.length > 0) {
        const msRes = await setVueMultiselect('activities', data.disciplineAcsi, true, debugLog, 'disciplineAcsi');
        if (msRes === true) done.add('disciplineAcsi');
        else if (msRes === null && await fillCustomDropdown((t) => t.includes('discipline acsi') || t.includes('disciplina acsi'), data.disciplineAcsi, true, [], debugLog, 'disciplineAcsi')) done.add('disciplineAcsi');
      }
      if (!done.has('disciplineConi') && Array.isArray(data.disciplineConi) && data.disciplineConi.length > 0) {
        const msRes = await setVueMultiselect('coni2activities', data.disciplineConi, true, debugLog, 'disciplineConi');
        if (msRes === true) done.add('disciplineConi');
        else if (msRes === null && await fillCustomDropdown((t) => t.includes('discipline coni') || t.includes('disciplina coni'), data.disciplineConi, true, [], debugLog, 'disciplineConi')) done.add('disciplineConi');
      }
      if (!done.has('assicurazioneAcsi') && data.assicurazioneAcsi) {
        const msRes = await setVueMultiselect('idinsurance', data.assicurazioneAcsi, false, debugLog, 'assicurazioneAcsi');
        if (msRes === true) done.add('assicurazioneAcsi');
        else if (msRes === null && await fillCustomDropdown((t) => t.includes('assicurazione') || t.includes('polizza'), data.assicurazioneAcsi, false, [], debugLog, 'assicurazioneAcsi')) done.add('assicurazioneAcsi');
      }
      return debugLog;
    };

    await runPass();
    await sleep(450);
    lastDebug = await runPass();
    await closeAllVueMs();
    } finally {
      isFilling = false;
      suppressUntil = Date.now() + 1500;
    }

    const expected = ['cognome', 'nome', 'cf', 'email', 'telefono', 'senzaCfItaliano', 'tipoTesseraAcsi', 'personaConDisabilita', 'qualificaAcsi', 'disciplineAcsi', 'assicurazioneAcsi', 'consenso24', 'consenso25', 'autorizzazioneImmagine'].filter((k) => {
      if (k === 'senzaCfItaliano' || k === 'personaConDisabilita' || k === 'tipoTesseraAcsi') return true;
      const v = data[k];
      return Array.isArray(v) ? v.length > 0 : Boolean(v);
    });
    const missing = expected.filter((k) => !done.has(k));
    console.log('[DIS_ASTER v1.7.3] Compilati:', done.size, [...done], 'Mancanti:', missing, 'Dropdown:', lastDebug);
    showSyncToast(done.size, missing);
  };

  if (isAcsiSite) {
    const pushFromAcsi = () => {
      if (isFilling || Date.now() < suppressUntil) return;
      const data = readAcsiFields();
      const hasAny =
        data.cognome ||
        data.nome ||
        data.cf ||
        data.email ||
        data.telefono ||
        data.senzaCfItaliano ||
        data.tipoTesseraAcsi ||
        data.personaConDisabilita ||
        data.dataCertificatoMedico ||
        data.qualificaAcsi ||
        data.disciplineAcsi.length > 0 ||
        data.disciplineConi.length > 0 ||
        data.assicurazioneAcsi ||
        data.consenso24 ||
        data.consenso25 ||
        data.autorizzazioneImmagine;
      if (!hasAny) return;
      const fp = fingerprint(data);
      if (fp === lastFingerprint) return;
      lastFingerprint = fp;
      chrome.runtime.sendMessage({ type: 'SYNC_UPDATE', direction: 'ACSI_TO_APP', data }).catch(() => {});
    };
    document.addEventListener('input', () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(pushFromAcsi, 300);
    }, true);
    document.addEventListener('change', () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(pushFromAcsi, 150);
    }, true);
  } else {
    window.addEventListener('message', (event) => {
      if (event.origin !== window.location.origin) return;
      const payload = event.data;
      if (!payload || payload.source !== 'DISASTER_TESSERE_APP' || payload.type !== 'APP_TO_ACSI') return;
      if (Date.now() < suppressUntil) return;
      const fp = fingerprint(payload.data);
      if (!payload.force && fp === lastFingerprint) return;
      lastFingerprint = fp;
      chrome.runtime.sendMessage({ type: 'SYNC_UPDATE', direction: 'APP_TO_ACSI', force: Boolean(payload.force), data: payload.data }).catch(() => {});
    });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return false;
    if (msg.type === 'APPLY_SYNC_DATA' && msg.data) {
      if (isAcsiSite && (msg.direction === 'APP_TO_ACSI' || msg.force)) {
        lastFingerprint = fingerprint(msg.data);
        void fillAcsiFields(msg.data);
        sendResponse({ ok: true });
      } else if (!isAcsiSite && (msg.direction === 'ACSI_TO_APP' || msg.force)) {
        suppressUntil = Date.now() + 700;
        lastFingerprint = fingerprint(msg.data);
        window.postMessage(
          { source: 'DISASTER_ACSI_EXT', type: 'ACSI_TO_APP', data: msg.data },
          window.location.origin
        );
        sendResponse({ ok: true });
      }
    }
    if (msg.type === 'READ_ACSI_NOW' && isAcsiSite) {
      const data = readAcsiFields();
      chrome.runtime.sendMessage({ type: 'SYNC_UPDATE', direction: 'ACSI_TO_APP', data }).catch(() => {});
      sendResponse({ ok: true, data });
    }
    if (msg.type === 'INSPECT_ACSI_DOM' && isAcsiSite) {
      (async () => {
        const describeEl = (el) => el ? {
          tag: el.tagName,
          id: el.id || '',
          name: el.getAttribute('name') || '',
          role: el.getAttribute('role') || '',
          tabindex: el.getAttribute('tabindex') || '',
          ariaHasPopup: el.getAttribute('aria-haspopup') || '',
          ariaExpanded: el.getAttribute('aria-expanded') || '',
          cls: String(el.className || '').slice(0, 120),
          text: String(el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 60),
          outer: el.outerHTML.slice(0, 260),
        } : null;
        const specs = [
          ['tessera', (t) => /\\btessera\\b/.test(t), ['numero', 'altra', 'tesserato', 'inserimento']],
          ['cellulare', (t) => t.includes('cellulare') || t.includes('prefiss'), []],
          ['qualifica', (t) => t.includes('qualifica'), []],
          ['disciplineAcsi', (t) => t.includes('discipline acsi') || t.includes('disciplina acsi'), []],
          ['disciplineConi', (t) => t.includes('discipline coni') || t.includes('disciplina coni'), []],
          ['assicurazione', (t) => t.includes('assicurazione') || t.includes('polizza'), []],
          ['certificato', (t) => t.includes('certificato'), []],
        ];
        const fields = {};
        for (const [key, matcher, skip] of specs) {
          const hit = findCustomTriggerForLabel(matcher, skip);
          fields[key] = hit ? { trigger: describeEl(hit.trigger), parent: describeEl(hit.trigger.parentElement) } : { trigger: null };
        }
        const selects = [...document.querySelectorAll('select')].filter((s) => isVisible(s)).map((s) => ({
          id: s.id || '', name: s.name || '', multiple: s.multiple, hint: getHint(s).slice(0, 60), opts: s.options.length,
        }));
        const phoneLocal = document.querySelector('input.phone-number-local-input');
        const certDate = document.querySelector('input.mx-input');
        const specialInputs = {
          phoneLocal: phoneLocal ? { present: true, type: phoneLocal.type || '', hasValue: Boolean((phoneLocal.value || '').trim()), cls: String(phoneLocal.className || '').slice(0, 80) } : { present: false },
          certDate: certDate ? { present: true, type: certDate.type || '', hasValue: Boolean((certDate.value || '').trim()), cls: String(certDate.className || '').slice(0, 80) } : { present: false },
          msActive: [...document.querySelectorAll('.multiselect--active input.multiselect__input')].map((i) => i.id || ''),
        };
        const msIds = ['idmembercard', 'idroletype', 'activities', 'coni2activities', 'idinsurance'];
        const listboxes = {};
        for (const id of msIds) {
          const inp = document.getElementById(id);
          const ms = inp ? inp.closest('.multiselect') : null;
          if (!ms) { listboxes[id] = null; continue; }
          const owns = ms.getAttribute('aria-owns');
          const list = (owns && document.getElementById(owns)) || ms.querySelector('.multiselect__content');
          listboxes[id] = {
            selected: readMsSelected(ms),
            singleText: String(ms.querySelector('.multiselect__single')?.textContent || '').trim(),
            options: list ? [...list.querySelectorAll('.multiselect__option')].slice(0, 15).map((o) => String(o.textContent || '').trim().slice(0, 50)) : [],
          };
        }
        const report = JSON.stringify({ url: location.href, version: '1.7.3', specialInputs, listboxes, selects, fields }, null, 2);
        sendResponse({ ok: true, report });
      })();
      return true;
    }
    return false;
  });
})();`;

  const popupHtml = `<!doctype html>
<html lang="it">
<head>
  <meta charset="utf-8" />
  <title>DIS_ASTER ↔ ACSI Sync</title>
  <style>
    body { margin: 0; padding: 14px; width: 290px; font-family: system-ui, sans-serif; background: #13161c; color: #f4f4f5; }
    h1 { font-size: 14px; margin: 0 0 6px; color: #fbbf24; }
    p { font-size: 12px; color: #a1a1aa; margin: 0 0 12px; line-height: 1.4; }
    .card { background: #1c2029; border: 1px solid #2b303d; border-radius: 8px; padding: 10px; margin-bottom: 10px; font-size: 12px; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    button { width: 100%; padding: 8px 10px; border-radius: 6px; border: 0; font-weight: 600; font-size: 12px; cursor: pointer; margin-top: 6px; }
    .primary { background: #f59e0b; color: #09090b; }
    .secondary { background: #272b36; color: #e4e4e7; }
    .mono { font-family: monospace; color: #e4e4e7; word-break: break-all; }
  </style>
</head>
<body>
  <h1>APS DIS_ASTER ↔ ACSI <span style="font-size:11px;color:#a1a1aa;font-weight:500;">v1.7.3</span></h1>
  <p>Sincronizza automaticamente i campi tra ACSI Online e il modulo tesseramento (con valori fissi preimpostati).</p>
  <div class="card">
    <div class="row">
      <span>Sync automatica</span>
      <input id="toggleSync" type="checkbox" checked />
    </div>
  </div>
  <div class="card" id="preview">Nessun dato sincronizzato ancora.</div>
  <button id="pushToAcsi" class="primary" type="button">Compila scheda su ACSI</button>
  <button id="readFromAcsi" class="secondary" type="button">Leggi scheda da ACSI</button>
  <button id="inspectAcsi" class="secondary" type="button" style="font-size:11px;color:#a1a1aa;font-weight:500;">Copia diagnostica campi ACSI</button>
  <div id="diagMsg" style="font-size:11px;color:#fbbf24;margin-top:6px;display:none;"></div>
  <textarea id="diagBox" rows="4" readonly style="display:none;width:100%;box-sizing:border-box;margin-top:6px;background:#0b0d12;color:#e4e4e7;border:1px solid #2b303d;border-radius:6px;padding:6px;font:10px monospace;"></textarea>
  <script src="popup.js"></script>
</body>
</html>`;

  const popupJs = `const toggleEl = document.getElementById('toggleSync');
const previewEl = document.getElementById('preview');

const escHtml = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderState() {
  chrome.storage.local.get(['syncEnabled', 'lastData'], (res) => {
    toggleEl.checked = res.syncEnabled !== false;
    if (res.lastData) {
      const raw = res.lastData;
      const discAcsi = Array.isArray(raw.disciplineAcsi)
        ? raw.disciplineAcsi.map((s) => String(s || '').trim()).filter(Boolean)
        : [];
      const d = {
        ...raw,
        senzaCfItaliano: Boolean(raw.senzaCfItaliano),
        personaConDisabilita: Boolean(raw.personaConDisabilita),
        qualificaAcsi: String(raw.qualificaAcsi || '').trim() || ${JSON.stringify(DEFAULT_ACSI_QUALIFICA)},
        disciplineAcsi: discAcsi.length > 0 ? discAcsi : ${JSON.stringify([...DEFAULT_ACSI_DISCIPLINE_ACSI])},
        assicurazioneAcsi: String(raw.assicurazioneAcsi || '').trim() || ${JSON.stringify(DEFAULT_ACSI_ASSICURAZIONE)},
      };
      const flags = [
        'Senza CF IT: ' + (d.senzaCfItaliano ? 'Sì' : 'No'),
        'Disabilità: ' + (d.personaConDisabilita ? 'Sì' : 'No'),
        d.tipoTesseraAcsi ? 'Tessera: ' + d.tipoTesseraAcsi : '',
        'Qualifica: ' + d.qualificaAcsi,
        d.dataCertificatoMedico ? 'Cert.: ' + d.dataCertificatoMedico : '',
        'ACSI: ' + d.disciplineAcsi.join(', '),
        Array.isArray(d.disciplineConi) && d.disciplineConi.length ? 'CONI: ' + d.disciplineConi.join(', ') : '',
        'Assic.: ' + d.assicurazioneAcsi,
      ].filter(Boolean);
      const c24 = d.consenso24 ? (d.consenso24.startsWith('Presto') ? '2.4: Sì' : '2.4: No') : '';
      const c25 = d.consenso25 ? (d.consenso25.startsWith('Presto') ? '2.5: Sì' : '2.5: No') : '';
      const img = d.autorizzazioneImmagine ? (d.autorizzazioneImmagine === 'Autorizzo' ? 'Img: Sì' : 'Img: No') : '';
      const choices = [c24, c25, img].filter(Boolean).join(' · ');
      const telDisplay = d.telefono ? d.telefono : 'Pref.: +39';
      previewEl.innerHTML =
        '<strong>' + escHtml(d.cognome) + ' ' + escHtml(d.nome) + '</strong><br/>' +
        '<span class="mono">' + escHtml(d.cf || (d.senzaCfItaliano ? 'Senza CF italiano' : 'CF mancante')) + '</span><br/>' +
        '<span>' + escHtml(d.email) + (d.email ? ' · ' : '') + escHtml(telDisplay) + '</span>' +
        (flags.length ? '<br/><span class="mono">' + escHtml(flags.join(' · ')) + '</span>' : '') +
        (choices ? '<br/><span class="mono">' + escHtml(choices) + '</span>' : '');
    }
  });
}

toggleEl.addEventListener('change', () => {
  chrome.storage.local.set({ syncEnabled: toggleEl.checked });
});

document.getElementById('pushToAcsi').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'MANUAL_PUSH_TO_TABS', target: 'acsi' }, () => window.close());
});

document.getElementById('readFromAcsi').addEventListener('click', () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs[0];
    if (tab?.id) {
      chrome.tabs.sendMessage(tab.id, { type: 'READ_ACSI_NOW' }, () => {
        chrome.runtime.sendMessage({ type: 'MANUAL_PUSH_TO_TABS', target: 'app' }, () => window.close());
      });
    }
  });
});

document.getElementById('inspectAcsi').addEventListener('click', () => {
  const msgEl = document.getElementById('diagMsg');
  const boxEl = document.getElementById('diagBox');
  msgEl.style.display = 'block';
  msgEl.textContent = 'Analisi pagina ACSI in corso...';
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs[0];
    if (!tab?.id) {
      msgEl.textContent = 'Apri prima la scheda di acsionline.org.';
      return;
    }
    chrome.tabs.sendMessage(tab.id, { type: 'INSPECT_ACSI_DOM' }, async (res) => {
      if (chrome.runtime.lastError || !res?.report) {
        msgEl.textContent = 'Apri la scheda di acsionline.org e ricaricala dopo l’aggiornamento.';
        return;
      }
      boxEl.style.display = 'block';
      boxEl.value = res.report;
      try {
        await navigator.clipboard.writeText(res.report);
        msgEl.textContent = 'Diagnostica copiata! Incollala qui in chat.';
      } catch {
        boxEl.select();
        msgEl.textContent = 'Seleziona il testo qui sotto e premi Ctrl+C.';
      }
    });
  });
});

renderState();`;

  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file('background.js', backgroundJs);
  zip.file('content.js', contentJs);
  zip.file('popup.html', popupHtml);
  zip.file('popup.js', popupJs);

  return zip.generateAsync({ type: 'blob' });
}
