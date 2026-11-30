import { jsPDF } from 'jspdf';
import {
  generateBarcodeDataUrl,
  generateQrCodeDataUrl,
} from '../components/CfBarcode';
import type { AssociationSettings, Socio } from '../types';

export async function generaSocioPDF(
  s: Socio,
  settings?: AssociationSettings
): Promise<void> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const marginX = 20;
  const maxWidth = 170;
  let y = 16;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text('DOMANDA DI TESSERAMENTO - APS DIS_ASTER', 105, y, { align: 'center' });
  y += 10;

  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');
  doc.text('Informazioni Sodalizio', marginX, y);
  y += 5;

  const anno = settings?.annoTesseramento ?? new Date().getFullYear();
  const costo = (settings?.costoTessera ?? 5).toFixed(2).replace('.', ',');

  doc.setFont('helvetica', 'normal');
  const clubLines = [
    'TIPOLOGIA TESSERAMENTO: 365 giorni',
    `COSTO TESSERA ANNO ${anno}: ${costo} EUR`,
    'TELEFONO/CELLULARE: 339 852 2749',
    'E-MAIL: disastercircolo@gmail.com',
    'CODICE FISCALE: 91046610191',
    'INDIRIZZO: Via IV Novembre - 26013 - Crema (CR)',
  ];
  for (const line of clubLines) {
    doc.text(line, marginX, y);
    y += 4.8;
  }

  y += 1.5;
  doc.line(marginX, y, 190, y);
  y += 7;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('DATI TESSERATO (Socio)', marginX, y);
  y += 6.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  const memberFields = [
    `Cognome: ${s.cognome || '—'}`,
    `Nome: ${s.nome || '—'}`,
    `Codice Fiscale: ${s.cf || '—'}`,
    `E-mail: ${s.email || '—'}`,
    `Cellulare: ${s.telefono || '—'}`,
  ];

  for (const field of memberFields) {
    const wrapped = doc.splitTextToSize(field, maxWidth) as string[];
    doc.text(wrapped, marginX, y);
    y += wrapped.length * 5;
  }

  y += 4;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('Dichiarazione ACSI', marginX, y);
  y += 5.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const dichiarazione =
    'Aderisce ad ACSI - Associazione di Cultura, Sport e Tempo libero APS, Ente di promozione sportiva riconosciuto dal CONI e dal CIP, nonché Rete Associativa di Terzo Settore in qualità di tesserato per il tramite del sodalizio affiliato: DIS_ASTER (Codice Fiscale: 91046610191). A tal fine, con la consegna del presente modulo di tesseramento, dichiara di: conoscere e rispettare lo Statuto ACSI ed i suoi regolamenti interni; conoscere le polizze assicurative con le specifiche condizioni, presenti nella versione integrale sul sito www.acsi.it; aver preso visione, letto e compreso l\'informativa sul trattamento dei dati personali ex art. 13 e 14 del Regolamento UE 2016/679 ("GDPR").';
  const dichLines = doc.splitTextToSize(dichiarazione, maxWidth) as string[];
  doc.text(dichLines, marginX, y);
  y += dichLines.length * 4 + 4;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  const c24 = (s.consenso24 || 'NON SPECIFICATO').toUpperCase();
  const c25 = (s.consenso25 || 'NON SPECIFICATO').toUpperCase();
  doc.text(
    `Trattamento dati personali per le finalità indicate al punto 2.4: ${c24}`,
    marginX,
    y
  );
  y += 5.5;
  doc.text(
    `Trattamento dati personali per le finalità indicate al punto 2.5: ${c25}`,
    marginX,
    y
  );
  y += 8;

  doc.setFontSize(10);
  doc.text('Autorizzazione uso Immagine', marginX, y);
  y += 5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  const imgText =
    "ACSI, in qualità di Titolare del trattamento, potrà realizzare, per mezzo degli operatori incaricati dalla stessa Associazione, fotografie e riprese audio e video della sua immagine e utilizzare, sia direttamente che attraverso la comunicazione/cessione a terzi, segnatamente partner e sponsor dell'Associazione, detti dati per attività di marketing promo-istituzionale effettuate dall'Associazione e/o dai richiamati soggetti terzi, su sito internet, social network e su qualsiasi mezzo di diffusione (es. giornali, e-mail). La sua immagine non verrà utilizzata in contesti che possano pregiudicare la sua dignità e comunque per fini diversi da quelli sopra indicati. Autorizzando, Lei conferma di non aver nulla a pretendere in ragione di quanto sopra indicato e di rinunciare irrevocabilmente ad ogni conseguente diritto, azione o pretesa.";
  const imgLines = doc.splitTextToSize(imgText, maxWidth) as string[];
  doc.text(imgLines, marginX, y);
  y += imgLines.length * 3.8 + 4;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  const imgAuth = (s.autorizzazioneImmagine || 'NON SPECIFICATO').toUpperCase();
  doc.text(`Autorizzazione uso immagine: ${imgAuth}`, marginX, y);
  y += 9;

  doc.setFontSize(10);
  doc.text('Accettazione Statuto e Privacy', marginX, y);
  y += 5.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(
    `- Accetto lo Statuto dell'APS DIS_ASTER (${s.accettoStatuto ? 'Letto e accettato' : 'Non confermato'})`,
    marginX,
    y
  );
  y += 5;
  doc.text(
    `- Accetto l'Informativa sulla Privacy (${s.accettoPrivacy ? 'Autorizzo il trattamento secondo GDPR' : 'Non confermato'})`,
    marginX,
    y
  );
  y += 12;

  const barcodeDataUrl = generateBarcodeDataUrl(s.cf || '');
  const qrDataUrl = await generateQrCodeDataUrl(s.cf || '');
  if (barcodeDataUrl) {
    doc.addImage(barcodeDataUrl, 'PNG', 110, y - 2, 53, 16);
  }
  if (qrDataUrl) {
    doc.addImage(qrDataUrl, 'PNG', 166, y - 5, 24, 24);
  }

  doc.text(`Data: ${s.data_registrazione || '—'}`, marginX, y);
  y += 14;
  doc.text('Firma del richiedente: ___________________________', marginX, y);

  const safeSurname = (s.cognome || 'Socio').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeName = (s.nome || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  doc.save(`Tesseramento_${safeSurname}${safeName ? '_' + safeName : ''}.pdf`);
}

export interface RicevutaOptions {
  numeroRicevuta: string;
  dataPagamento: string;
  importo: number;
  anno: number;
}

export async function generaRicevutaPDF(
  s: Socio,
  options: RicevutaOptions
): Promise<void> {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const marginX = 20;
  const maxWidth = 170;
  let y = 20;

  doc.setDrawColor(40);
  doc.rect(14, 12, 182, 134);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text('RICEVUTA QUOTA ASSOCIATIVA', 105, y, { align: 'center' });
  y += 7;

  doc.setFontSize(10);
  doc.text('APS DIS_ASTER', 105, y, { align: 'center' });
  y += 5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(
    'Via IV Novembre - 26013 Crema (CR) | CF: 91046610191 | Tel: 339 852 2749',
    105,
    y,
    { align: 'center' }
  );
  y += 6;
  doc.line(marginX, y, 190, y);
  y += 8;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text(`Ricevuta N.: ${options.numeroRicevuta || '—'}`, marginX, y);
  doc.text(`Data: ${options.dataPagamento || '—'}`, 190, y, { align: 'right' });
  y += 10;

  doc.setFont('helvetica', 'normal');
  doc.text('Si riceve dal Socio:', marginX, y);
  y += 6;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(`${s.cognome || ''} ${s.nome || ''}`.trim() || '—', marginX, y);
  y += 6;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Codice Fiscale: ${s.cf || '—'}`, marginX, y);
  y += 5;
  if (s.email) {
    doc.text(`E-mail: ${s.email}`, marginX, y);
    y += 5;
  }
  doc.text(`Cellulare: ${s.telefono || '—'}`, marginX, y);
  y += 9;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  const importoStr = options.importo.toFixed(2).replace('.', ',');
  doc.text(`Importo versato: EUR ${importoStr}`, marginX, y);
  y += 6;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  const causale = `Causale: Quota associativa annuale APS DIS_ASTER e tesseramento ACSI (Anno ${options.anno} - validita 365 giorni).`;
  const causaleLines = doc.splitTextToSize(causale, maxWidth) as string[];
  doc.text(causaleLines, marginX, y);
  y += causaleLines.length * 4.8 + 4;

  doc.setFontSize(8);
  const note =
    'Ricevuta non fiscale rilasciata per quota associativa istituzionale versata ad Ente del Terzo Settore / APS non commerciale (art. 148 TUIR e art. 4 DPR 633/72).';
  const noteLines = doc.splitTextToSize(note, maxWidth) as string[];
  doc.text(noteLines, marginX, y);
  y += noteLines.length * 4 + 6;

  const barcodeDataUrl = generateBarcodeDataUrl(s.cf || '');
  const qrDataUrl = await generateQrCodeDataUrl(s.cf || '');
  if (barcodeDataUrl) {
    doc.addImage(barcodeDataUrl, 'PNG', marginX, y, 54, 16);
  }
  if (qrDataUrl) {
    doc.addImage(qrDataUrl, 'PNG', 78, y - 2, 22, 22);
  }

  doc.setFontSize(9);
  doc.text('Firma / Timbro Reception:', 125, y + 5);
  doc.text('________________________________', 125, y + 15);

  const safeSurname = (s.cognome || 'Socio').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeName = (s.nome || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  doc.save(`Ricevuta_${safeSurname}${safeName ? '_' + safeName : ''}.pdf`);
}

