import * as XLSX from 'xlsx';
import type { Socio } from '../types';
import { getSocioBirthInfo } from './codiceFiscaleCodec';
import { getMembershipExpiryInfo } from './membershipExpiry';
import { isInLibroSoci } from './progressiviSync';
import { normalizePhoneNumber } from './validation';

export function esportaSociExcel(soci: Socio[]): void {
  const orderedSoci = [...soci].sort((a, b) => {
    const pa = typeof a.numeroProgressivo === 'number' ? a.numeroProgressivo : Number.MAX_SAFE_INTEGER;
    const pb = typeof b.numeroProgressivo === 'number' ? b.numeroProgressivo : Number.MAX_SAFE_INTEGER;
    if (pa !== pb) return pa - pb;
    const ta = a.createdAt?.toMillis?.() ?? 0;
    const tb = b.createdAt?.toMillis?.() ?? 0;
    return ta - tb;
  });

  const rows = orderedSoci.map((s) => {
    const expiry = getMembershipExpiryInfo(s);
    const birth = getSocioBirthInfo(s);
    const isCessato = Boolean(s.dataCessazione || s.causaCessazione);
    const regolaritaQuota = isCessato
      ? 'Cessato'
      : expiry.status === 'expired'
      ? 'Scaduta / Da rinnovare'
      : s.quotaPagata
      ? 'Regolare'
      : 'Da incassare';

    return {
      'N. Progressivo': isInLibroSoci(s) ? (s.numeroProgressivo as number) : '',
      Cognome: s.cognome,
      Nome: s.nome,
      'Codice Fiscale': s.cf,
      Sesso: birth.sesso || '',
      'Data di Nascita': birth.dataNascita,
      'Luogo di Nascita': birth.luogoNascita,
      'E-mail': s.email || '',
      Cellulare: normalizePhoneNumber(s.telefono),
      'Categoria Socio': s.categoriaSocio || 'Ordinario',
      'N. Tessera': s.numeroTessera || '',
      'Data Registrazione': s.data_registrazione,
      'Data Ammissione': s.dataAmmissione || s.data_registrazione,
      'Estremi Delibera': s.estremiDelibera || '',
      'Stato Iscrizione': isCessato ? 'Cessato' : 'Attivo',
      'Regolarità Quote': regolaritaQuota,
      'Data Scadenza': isCessato ? '—' : expiry.expiryFormatted,
      'Stato Tessera': isCessato
        ? 'Cessata'
        : expiry.status === 'valid'
        ? 'Attiva'
        : expiry.shortLabel,
      'Tessera Fatta': s.tesseraFatta ? 'SI' : 'NO',
      'In Bozza': s.tesseraInBozza ? 'SI' : 'NO',
      'Tessera Altra Associazione': s.tesseraAltraAssociazione ? 'SI' : 'NO',
      'Quota Pagata': s.quotaPagata ? 'SI' : 'NO',
      'Importo (€)':
        typeof s.importoPagato === 'number' ? s.importoPagato : '',
      'Data Pagamento': s.dataPagamento || '',
      'N. Ricevuta': s.numeroRicevuta || '',
      'Data Cessazione': s.dataCessazione || '',
      'Causa Cessazione': s.causaCessazione || '',
      'Consenso 2.4': s.consenso24,
      'Consenso 2.5': s.consenso25,
      'Autorizzazione Immagine': s.autorizzazioneImmagine,
      'Statuto Accettato': s.accettoStatuto ? 'SI' : 'NO',
      'Privacy Accettata': s.accettoPrivacy ? 'SI' : 'NO',
    };
  });

  const foglio = XLSX.utils.json_to_sheet(rows);
  foglio['!cols'] = [
    { wch: 14 }, // N. Progressivo
    { wch: 18 }, // Cognome
    { wch: 18 }, // Nome
    { wch: 20 }, // CF
    { wch: 8 }, // Sesso
    { wch: 14 }, // Data Nascita
    { wch: 24 }, // Luogo Nascita
    { wch: 26 }, // Email
    { wch: 16 }, // Cellulare
    { wch: 15 }, // Categoria Socio
    { wch: 16 }, // N. Tessera
    { wch: 16 }, // Data Registrazione
    { wch: 16 }, // Data Ammissione
    { wch: 28 }, // Estremi Delibera
    { wch: 14 }, // Stato Iscrizione
    { wch: 20 }, // Regolarità Quote
    { wch: 14 }, // Data Scadenza
    { wch: 20 }, // Stato Tessera
    { wch: 13 }, // Tessera Fatta
    { wch: 11 }, // In Bozza
    { wch: 22 }, // Tessera Altra Associazione
    { wch: 13 }, // Quota Pagata
    { wch: 12 }, // Importo
    { wch: 15 }, // Data Pagamento
    { wch: 16 }, // N. Ricevuta
    { wch: 15 }, // Data Cessazione
    { wch: 26 }, // Causa Cessazione
    { wch: 18 }, // Consenso 2.4
    { wch: 18 }, // Consenso 2.5
    { wch: 20 }, // Immagine
    { wch: 16 }, // Statuto
    { wch: 16 }, // Privacy
  ];

  const notesRows = [
    {
      Ambito: 'Obbligo di legge (Art. 15 D.Lgs. 117/2017 - CTS)',
      Regola:
        'Il Libro degli Associati (Libro Soci) è libro sociale obbligatorio per le APS iscritte al RUNTS, tenuto a cura dell’Organo di Amministrazione in ordine cronologico con numerazione progressiva.',
    },
    {
      Ambito: 'Conservazione dello storico e divieto di cancellazione',
      Regola:
        'I nominativi dei soci cessati per recesso, decadenza per morosità, esclusione o decesso NON vanno cancellati né rinumerati: si annotano Data Cessazione e Causa Cessazione preservando la tracciabilità storica per verifiche RUNTS, fiscali e assembleari.',
    },
    {
      Ambito: 'Ammissione ed estremi delibera',
      Regola:
        'L’ammissione di un nuovo socio deve essere deliberata dall’organo competente (es. Consiglio Direttivo) e annotata con data di ammissione ed estremi del verbale.',
    },
    {
      Ambito: 'Regolarità quote e tesseramento',
      Regola:
        'La tracciatura di importo, data pagamento, numero ricevuta e numero tessera ACSI consente la verifica della regolarità associativa ai fini del diritto di voto e della copertura assicurativa.',
    },
    {
      Ambito: 'Privacy e GDPR (Reg. UE 2016/679)',
      Regola:
        'I dati del Libro Soci sono trattati dal Titolare APS DIS_ASTER esclusivamente per finalità associative e obblighi di legge, con accesso limitato agli amministratori autorizzati, nel rispetto dei consensi resi e del diritto di accesso dell’interessato (art. 15 CTS / artt. 13-15 GDPR).',
    },
  ];
  const foglioNote = XLSX.utils.json_to_sheet(notesRows);
  foglioNote['!cols'] = [{ wch: 40 }, { wch: 110 }];

  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, foglio, 'Libro Soci APS');
  XLSX.utils.book_append_sheet(libro, foglioNote, 'Note Tenuta e GDPR');

  const today = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(libro, `Libro_Soci_DISASTER_${today}.xlsx`);
}

