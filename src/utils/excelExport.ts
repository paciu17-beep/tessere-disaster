import * as XLSX from 'xlsx';
import type { Socio } from '../types';

export function esportaSociExcel(soci: Socio[]): void {
  const rows = soci.map((s) => ({
    Cognome: s.cognome,
    Nome: s.nome,
    'Codice Fiscale': s.cf,
    'E-mail': s.email || '',
    Cellulare: s.telefono,
    'Consenso 2.4': s.consenso24,
    'Consenso 2.5': s.consenso25,
    'Autorizzazione Immagine': s.autorizzazioneImmagine,
    'Statuto Accettato': s.accettoStatuto ? 'SI' : 'NO',
    'Privacy Accettata': s.accettoPrivacy ? 'SI' : 'NO',
    'Data Registrazione': s.data_registrazione,
    'Quota Pagata': s.quotaPagata ? 'SI' : 'NO',
    'Importo (€)':
      typeof s.importoPagato === 'number' ? s.importoPagato : '',
    'Data Pagamento': s.dataPagamento || '',
    'N. Ricevuta': s.numeroRicevuta || '',
  }));

  const foglio = XLSX.utils.json_to_sheet(rows);
  foglio['!cols'] = [
    { wch: 20 },
    { wch: 18 },
    { wch: 20 },
    { wch: 28 },
    { wch: 18 },
    { wch: 20 },
    { wch: 20 },
    { wch: 22 },
    { wch: 16 },
    { wch: 16 },
    { wch: 18 },
    { wch: 14 },
    { wch: 14 },
    { wch: 16 },
    { wch: 18 },
  ];

  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, foglio, 'Soci DIS_ASTER');

  const today = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(libro, `Archivio_DISASTER_${today}.xlsx`);
}
