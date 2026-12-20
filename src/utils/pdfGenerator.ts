import { jsPDF } from 'jspdf';
import {
  generateBarcodeDataUrl,
  generateQrCodeDataUrl,
} from '../components/CfBarcode';
import type { AssociationSettings, Socio } from '../types';
import { getSocioBirthInfo } from './codiceFiscaleCodec';
import { getMembershipExpiryInfo } from './membershipExpiry';
import { isInLibroSoci } from './progressiviSync';
import { normalizePhoneNumber } from './validation';

function triggerPdfDownload(doc: jsPDF, fileName: string): void {
  if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
    try {
      const pdfBlob = doc.output('blob');
      const url = URL.createObjectURL(pdfBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      link.rel = 'noopener';
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 40_000);
      return;
    } catch {
      // Fall back to jsPDF built-in save
    }
  }
  doc.save(fileName);
}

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
    'VALIDA TESSERA: 365 giorni',
    `COSTO TESSERA ANNO ${anno}: ${costo} EUR`,
    'WHATSAPP: 339 852 2749',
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
  const birth = getSocioBirthInfo(s);
  const memberFields = [
    `Cognome: ${s.cognome || '—'}`,
    `Nome: ${s.nome || '—'}`,
    `Codice Fiscale: ${s.cf || '—'}`,
    ...(birth.dataNascita || birth.luogoNascita
      ? [
          `Nascita: ${[birth.luogoNascita, birth.dataNascita]
            .filter(Boolean)
            .join(' · ')}`,
        ]
      : []),
    `E-mail: ${s.email || '—'}`,
    `Cellulare: ${normalizePhoneNumber(s.telefono) || '—'}`,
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
  const c24Lines = doc.splitTextToSize(
    `Trattamento dati personali per le finalità indicate al punto 2.4: ${c24}`,
    maxWidth
  ) as string[];
  doc.text(c24Lines, marginX, y);
  y += c24Lines.length * 4.5 + 1;

  const c25Lines = doc.splitTextToSize(
    `Trattamento dati personali per le finalità indicate al punto 2.5: ${c25}`,
    maxWidth
  ) as string[];
  doc.text(c25Lines, marginX, y);
  y += c25Lines.length * 4.5 + 4;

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
  const imgAuthLines = doc.splitTextToSize(
    `Autorizzazione uso immagine: ${imgAuth}`,
    maxWidth
  ) as string[];
  doc.text(imgAuthLines, marginX, y);
  y += imgAuthLines.length * 4.5 + 4.5;

  doc.setFontSize(10);
  doc.text('Accettazione Statuto e Privacy', marginX, y);
  y += 5.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  const statutoLines = doc.splitTextToSize(
    `- Accetto lo Statuto dell'APS DIS_ASTER (${s.accettoStatuto ? 'Letto e accettato' : 'Non confermato'})`,
    maxWidth
  ) as string[];
  doc.text(statutoLines, marginX, y);
  y += statutoLines.length * 4.5 + 0.5;

  const privacyLines = doc.splitTextToSize(
    `- Accetto l'Informativa sulla Privacy (${s.accettoPrivacy ? 'Autorizzo il trattamento secondo GDPR' : 'Non confermato'})`,
    maxWidth
  ) as string[];
  doc.text(privacyLines, marginX, y);
  y += privacyLines.length * 4.5 + 7;

  if (y + 28 > 282) {
    doc.addPage();
    y = 20;
  }

  const barcodeDataUrl = generateBarcodeDataUrl(s.cf || '');
  const qrDataUrl = s.tesseraQrImage || null;
  if (barcodeDataUrl) {
    try {
      if (qrDataUrl) {
        doc.addImage(barcodeDataUrl, 'PNG', 102, y - 2, 50, 15);
      } else {
        doc.addImage(barcodeDataUrl, 'PNG', 132, y - 2, 58, 17);
      }
    } catch {
      // Ignore unexpected image encoding failure
    }
  }
  if (qrDataUrl) {
    try {
      const qrFormat = qrDataUrl.startsWith('data:image/jpeg') ? 'JPEG' : 'PNG';
      doc.addImage(qrDataUrl, qrFormat, 166, y - 3, 24, 24);
    } catch {
      // Ignore unexpected image encoding failure
    }
  }

  const expiry = getMembershipExpiryInfo(s);
  doc.text(`Data: ${s.data_registrazione || '—'}`, marginX, y);
  if (expiry.expiryDate) {
    doc.text(`Valida fino al: ${expiry.expiryFormatted}`, marginX, y + 5.5);
  }
  y += 15;
  doc.text('Firma del richiedente: ___________________________', marginX, y);

  const safeSurname = (s.cognome || 'Socio').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeName = (s.nome || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  triggerPdfDownload(
    doc,
    `Tesseramento_${safeSurname}${safeName ? '_' + safeName : ''}.pdf`
  );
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
    'Via IV Novembre - 26013 Crema (CR) | CF: 91046610191 | WhatsApp: 339 852 2749',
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
  doc.text(`Cellulare: ${normalizePhoneNumber(s.telefono) || '—'}`, marginX, y);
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
  const qrDataUrl = s.tesseraQrImage || null;
  if (barcodeDataUrl) {
    try {
      doc.addImage(barcodeDataUrl, 'PNG', marginX, y, 54, 16);
    } catch {
      // Ignore unexpected image encoding failure
    }
  }
  if (qrDataUrl) {
    try {
      const qrFormat = qrDataUrl.startsWith('data:image/jpeg') ? 'JPEG' : 'PNG';
      doc.addImage(qrDataUrl, qrFormat, 84, y - 2, 22, 22);
    } catch {
      // Ignore unexpected image encoding failure
    }
  }

  doc.setFontSize(9);
  doc.text('Firma / Timbro Reception:', 125, y + 5);
  doc.text('________________________________', 125, y + 15);

  const safeSurname = (s.cognome || 'Socio').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeName = (s.nome || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  triggerPdfDownload(
    doc,
    `Ricevuta_${safeSurname}${safeName ? '_' + safeName : ''}.pdf`
  );
}

export interface LibroSociPdfOptions {
  filterLabel?: string;
  anno?: number;
}

export async function generaLibroSociPDF(
  soci: Socio[],
  settings?: AssociationSettings,
  options?: LibroSociPdfOptions
): Promise<void> {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = 297;
  const pageHeight = 210;
  const marginX = 12;
  const usableWidth = pageWidth - marginX * 2; // 273mm
  const bottomLimit = pageHeight - 16;

  const orderedSoci = [...soci].sort((a, b) => {
    const pa =
      typeof a.numeroProgressivo === 'number'
        ? a.numeroProgressivo
        : Number.MAX_SAFE_INTEGER;
    const pb =
      typeof b.numeroProgressivo === 'number'
        ? b.numeroProgressivo
        : Number.MAX_SAFE_INTEGER;
    if (pa !== pb) return pa - pb;
    const ta = a.createdAt?.toMillis?.() ?? 0;
    const tb = b.createdAt?.toMillis?.() ?? 0;
    return ta - tb;
  });

  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  const todayIt = `${dd}/${mm}/${yyyy}`;
  const todayIso = `${yyyy}-${mm}-${dd}`;

  const totalRows = orderedSoci.length;
  const ceasedRows = orderedSoci.filter((s) =>
    Boolean(s.dataCessazione?.trim() || s.causaCessazione?.trim())
  ).length;
  const activeRows = totalRows - ceasedRows;

  const columns = [
    { header: 'N.', width: 12 },
    { header: 'Socio e Nascita (da CF)', width: 45 },
    { header: 'Codice Fiscale', width: 35 },
    { header: 'Contatti', width: 45 },
    { header: 'Ammissione / Delibera', width: 35 },
    { header: 'Categoria / Tessera', width: 30 },
    { header: 'Quota e Stato', width: 31 },
    { header: 'Cessazione (Storico)', width: 40 },
  ] as const;

  const drawReportHeader = (firstPage: boolean): number => {
    let y = 12;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(firstPage ? 14 : 11);
    doc.setTextColor(20, 20, 25);
    doc.text('LIBRO DEGLI ASSOCIATI (LIBRO SOCI APS) - APS DIS_ASTER', marginX, y);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(80, 85, 95);
    doc.text(`Stampato il ${todayIt}`, pageWidth - marginX, y, {
      align: 'right',
    });
    y += 5;

    if (firstPage) {
      doc.setFontSize(8.5);
      doc.text(
        'Via IV Novembre - 26013 Crema (CR) | CF: 91046610191 | E-mail: disastercircolo@gmail.com | Tenuto ai sensi art. 15 D.Lgs. 117/2017 (RUNTS)',
        marginX,
        y
      );
      y += 4.5;
      const filterDesc = options?.filterLabel || 'Tutti gli iscritti nel registro';
      const anno = options?.anno ?? settings?.annoTesseramento ?? yyyy;
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(35, 38, 45);
      doc.text(
        `Anno ${anno}  |  Filtro: ${filterDesc}  |  Totale: ${totalRows} (Attivi: ${activeRows} · Cessati in storico: ${ceasedRows})`,
        marginX,
        y
      );
      y += 4;
    }

    doc.setDrawColor(180, 185, 195);
    doc.line(marginX, y, pageWidth - marginX, y);
    return y + 3;
  };

  const drawTableHeader = (startY: number): number => {
    const headerHeight = 7.5;
    doc.setFillColor(24, 28, 36);
    doc.rect(marginX, startY, usableWidth, headerHeight, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(250, 250, 250);

    let x = marginX;
    for (const col of columns) {
      doc.text(col.header, x + 1.5, startY + 5);
      x += col.width;
    }
    doc.setTextColor(20, 20, 25);
    return startY + headerHeight;
  };

  let cursorY = drawReportHeader(true);
  cursorY = drawTableHeader(cursorY);

  if (orderedSoci.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(10);
    doc.setTextColor(90, 95, 105);
    doc.text(
      'Nessun socio presente per i criteri selezionati.',
      marginX,
      cursorY + 10
    );
  } else {
    for (let i = 0; i < orderedSoci.length; i++) {
      const s = orderedSoci[i];
      const birth = getSocioBirthInfo(s);
      const expiry = getMembershipExpiryInfo(s, now);
      const cessato = Boolean(
        s.dataCessazione?.trim() || s.causaCessazione?.trim()
      );

      const progText = isInLibroSoci(s) ? String(s.numeroProgressivo) : '—';
      const fullName = `${s.cognome || ''} ${s.nome || ''}`.trim() || '—';
      const birthLine =
        birth.luogoNascita || birth.dataNascita
          ? `Nato: ${[birth.luogoNascita, birth.dataNascita]
              .filter(Boolean)
              .join(' · ')}`
          : '';
      const contactLines = [normalizePhoneNumber(s.telefono) || '—', s.email || ''].filter(Boolean);
      const ammLines = [
        `Amm: ${s.dataAmmissione || s.data_registrazione || '—'}`,
        s.estremiDelibera ? `Del: ${s.estremiDelibera}` : '',
      ].filter(Boolean);
      const catLines = [
        s.categoriaSocio || 'Ordinario',
        s.numeroTessera ? `Tess. ${s.numeroTessera}` : '',
      ].filter(Boolean);

      const quotaStatus = cessato
        ? 'Cessato'
        : s.quotaPagata
        ? 'Quota regolare'
        : 'Da incassare';
      const stateLines = [
        quotaStatus,
        !cessato
          ? `Scad. ${expiry.expiryFormatted}`
          : 'Storico conservato',
        s.numeroRicevuta ? `Ric. ${s.numeroRicevuta}` : '',
      ].filter(Boolean);

      const cessLines = cessato
        ? [
            s.dataCessazione ? `Data: ${s.dataCessazione}` : '',
            s.causaCessazione || '',
          ].filter(Boolean)
        : ['—'];

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);

      const cellContents: string[][] = [
        [progText],
        doc.splitTextToSize(
          [fullName, birthLine].filter(Boolean).join('\n'),
          columns[1].width - 3
        ) as string[],
        [s.cf || '—'],
        doc.splitTextToSize(
          contactLines.join('\n'),
          columns[3].width - 3
        ) as string[],
        doc.splitTextToSize(
          ammLines.join('\n'),
          columns[4].width - 3
        ) as string[],
        doc.splitTextToSize(
          catLines.join('\n'),
          columns[5].width - 3
        ) as string[],
        doc.splitTextToSize(
          stateLines.join('\n'),
          columns[6].width - 3
        ) as string[],
        doc.splitTextToSize(
          cessLines.join('\n'),
          columns[7].width - 3
        ) as string[],
      ];

      const maxLines = Math.max(1, ...cellContents.map((c) => c.length));
      const lineHeight = 3.6;
      const rowHeight = Math.max(7.5, maxLines * lineHeight + 3.2);

      if (cursorY + rowHeight > bottomLimit) {
        doc.addPage();
        cursorY = drawReportHeader(false);
        cursorY = drawTableHeader(cursorY);
      }

      if (cessato) {
        doc.setFillColor(253, 242, 244);
        doc.rect(marginX, cursorY, usableWidth, rowHeight, 'F');
      } else if (i % 2 === 1) {
        doc.setFillColor(246, 247, 249);
        doc.rect(marginX, cursorY, usableWidth, rowHeight, 'F');
      }

      doc.setDrawColor(218, 222, 230);
      doc.rect(marginX, cursorY, usableWidth, rowHeight, 'S');

      let colX = marginX;
      for (let colIdx = 0; colIdx < columns.length; colIdx++) {
        const col = columns[colIdx];
        if (colIdx > 0) {
          doc.line(colX, cursorY, colX, cursorY + rowHeight);
        }
        const lines = cellContents[colIdx];
        doc.setFont('helvetica', colIdx === 0 ? 'bold' : 'normal');
        doc.setFontSize(colIdx === 2 ? 7.2 : 7.5);
        doc.setTextColor(cessato && colIdx === 7 ? 155 : 25, 28, 36);
        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
          if (colIdx === 1 && lineIdx === 0) {
            doc.setFont('helvetica', 'bold');
          } else if (colIdx === 1) {
            doc.setFont('helvetica', 'normal');
          }
          doc.text(
            lines[lineIdx],
            colX + 1.5,
            cursorY + 4.3 + lineIdx * lineHeight
          );
        }
        colX += col.width;
      }

      cursorY += rowHeight;
    }
  }

  // Closing attestation & signature block
  if (cursorY + 24 > bottomLimit) {
    doc.addPage();
    cursorY = drawReportHeader(false) + 4;
  } else {
    cursorY += 7;
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(75, 80, 90);
  doc.text(
    'Nota legale e GDPR: i soci cessati non vengono eliminati né rinumerati ai fini della tracciabilità storica (art. 15 D.Lgs. 117/2017). Trattamento riservato agli organi sociali ai sensi del Reg. UE 2016/679.',
    marginX,
    cursorY
  );
  cursorY += 9;
  doc.setFontSize(8.5);
  doc.setTextColor(25, 28, 36);
  doc.text(`Crema, lì ${todayIt}`, marginX, cursorY);
  doc.text(
    'Il Presidente / Segretario APS DIS_ASTER: _______________________________',
    pageWidth - marginX,
    cursorY,
    { align: 'right' }
  );

  // Page numbering footer on all pages
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(210, 214, 222);
    doc.line(marginX, pageHeight - 12, pageWidth - marginX, pageHeight - 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(95, 100, 110);
    doc.text(
      'APS DIS_ASTER · Libro Soci RUNTS (Art. 15 D.Lgs. 117/2017)',
      marginX,
      pageHeight - 7
    );
    doc.text(`Pagina ${p} di ${totalPages}`, pageWidth - marginX, pageHeight - 7, {
      align: 'right',
    });
  }

  triggerPdfDownload(doc, `Libro_Soci_DISASTER_${todayIso}.pdf`);
}

