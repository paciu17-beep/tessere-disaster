import { useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import {
  AlertTriangle,
  FileDown,
  ImageDown,
  Loader2,
  QrCode,
  ScanBarcode,
} from 'lucide-react';
import type { AssociationSettings, Socio } from '../types';
import type { MembershipExpiryInfo } from '../utils/membershipExpiry';
import { generaSocioPDF } from '../utils/pdfGenerator';

interface TesseraSocioCardProps {
  socio: Socio;
  expiry: MembershipExpiryInfo;
  associationSettings: AssociationSettings;
  onOpenCodeModal: (socio: Socio, mode: 'barcode' | 'qr') => void;
  onNotify: (message: string) => void;
}

// ISO/IEC 7810 ID-1 (Bancomat): 85.6 mm x 54.0 mm at 300 DPI -> 1011 x 638 px
const BANCOMAT_WIDTH_PX = 1011;
const BANCOMAT_HEIGHT_PX = 638;
const PIXELS_PER_METER_300_DPI = 11811; // Math.round(300 / 0.0254)

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function injectPng300DpiMetadata(pngBytes: Uint8Array): Uint8Array {
  // Verify PNG signature (8 bytes) + IHDR chunk (25 bytes -> ends at offset 33)
  if (pngBytes.length < 33) return pngBytes;
  const insertOffset = 33;

  const physChunk = new Uint8Array(21);
  const view = new DataView(physChunk.buffer);
  view.setUint32(0, 9, false); // chunk data length
  // 'pHYs'
  physChunk[4] = 0x70;
  physChunk[5] = 0x48;
  physChunk[6] = 0x59;
  physChunk[7] = 0x73;
  view.setUint32(8, PIXELS_PER_METER_300_DPI, false);
  view.setUint32(12, PIXELS_PER_METER_300_DPI, false);
  physChunk[16] = 1; // unit: meter

  const checksum = crc32(physChunk.subarray(4, 17));
  view.setUint32(17, checksum, false);

  const output = new Uint8Array(pngBytes.length + physChunk.length);
  output.set(pngBytes.subarray(0, insertOffset), 0);
  output.set(physChunk, insertOffset);
  output.set(pngBytes.subarray(insertOffset), insertOffset + physChunk.length);
  return output;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawDisasterLogoOnCanvas(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number
) {
  ctx.save();
  drawRoundedRect(ctx, x, y, size, size, size * 0.22);
  ctx.fillStyle = '#1b1f29';
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#f59e0b';
  ctx.stroke();

  const cx = x + size / 2;
  const cy = y + size / 2;
  const rOuter = size * 0.34;
  const rInner = size * 0.14;

  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4 - Math.PI / 2;
    const rad = i % 2 === 0 ? rOuter : rInner;
    const px = cx + Math.cos(angle) * rad;
    const py = cy + Math.sin(angle) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = '#f59e0b';
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(cx, cy - size * 0.11);
  ctx.lineTo(cx + size * 0.11, cy);
  ctx.lineTo(cx, cy + size * 0.11);
  ctx.lineTo(cx - size * 0.11, cy);
  ctx.closePath();
  ctx.fillStyle = '#13161c';
  ctx.fill();
  ctx.restore();
}

function loadImageElement(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export function DisasterLogoMark({
  className = 'w-7 h-7',
}: {
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect
        x="1.5"
        y="1.5"
        width="45"
        height="45"
        rx="10"
        fill="#1b1f29"
        stroke="#f59e0b"
        strokeWidth="2.2"
      />
      <path
        d="M24 8.5L27.8 18.2L38.2 14.8L31.4 24L38.2 33.2L27.8 29.8L24 39.5L20.2 29.8L9.8 33.2L16.6 24L9.8 14.8L20.2 18.2L24 8.5Z"
        fill="#f59e0b"
      />
      <path d="M24 19L29 24L24 29L19 24L24 19Z" fill="#13161c" />
    </svg>
  );
}

export async function downloadTesseraSocioPng(
  socio: Socio,
  expiry: MembershipExpiryInfo
): Promise<void> {
  const width = BANCOMAT_WIDTH_PX;
  const height = BANCOMAT_HEIGHT_PX;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Impossibile inizializzare il canvas per la tessera.');
  }

  // Card background (ISO ID-1 Bancomat 85.6 x 54 mm)
  drawRoundedRect(ctx, 0, 0, width, height, 34);
  ctx.fillStyle = '#13161c';
  ctx.fill();

  drawRoundedRect(ctx, 2, 2, width - 4, height - 4, 32);
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#2b303d';
  ctx.stroke();

  // Top amber accent bar
  ctx.save();
  drawRoundedRect(ctx, 2, 2, width - 4, height - 4, 32);
  ctx.clip();
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(0, 0, width, 10);
  ctx.restore();

  // Header: DIS_ASTER APS Logo + Title
  drawDisasterLogoOnCanvas(ctx, 42, 40, 74);

  ctx.fillStyle = '#fbbf24';
  ctx.font = '700 32px Outfit, "DM Sans", sans-serif';
  ctx.textBaseline = 'top';
  ctx.fillText('DIS_ASTER APS', 134, 42);

  ctx.fillStyle = '#e4e4e7';
  ctx.font = '500 18px "DM Sans", sans-serif';
  ctx.fillText('Tessera Socio ACSI · 365 giorni', 134, 84);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#a1a1aa';
  ctx.font = '500 16px "DM Sans", sans-serif';
  ctx.fillText('Crema (CR) · CF 91046610191', width - 42, 48);

  ctx.fillStyle =
    expiry.status === 'expired'
      ? '#f87171'
      : expiry.status === 'warning_10d'
      ? '#fbbf24'
      : '#34d399';
  ctx.font = '600 17px "DM Sans", sans-serif';
  ctx.fillText(
    expiry.status === 'expired'
      ? 'Tessera scaduta'
      : expiry.status === 'warning_10d'
      ? expiry.shortLabel
      : 'Tessera attiva',
    width - 42,
    78
  );

  ctx.textAlign = 'left';
  ctx.strokeStyle = '#272b36';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(42, 138);
  ctx.lineTo(width - 42, 138);
  ctx.stroke();

  // Member data & Validity dates
  const fullName = `${socio.cognome} ${socio.nome}`.trim() || 'SOCIO';
  ctx.fillStyle = '#a1a1aa';
  ctx.font = '500 16px "DM Sans", sans-serif';
  ctx.fillText('Socio intestatario', 42, 162);

  let nameFontSize = 33;
  ctx.font = `700 ${nameFontSize}px Outfit, "DM Sans", sans-serif`;
  while (ctx.measureText(fullName).width > 530 && nameFontSize > 22) {
    nameFontSize -= 2;
    ctx.font = `700 ${nameFontSize}px Outfit, "DM Sans", sans-serif`;
  }
  ctx.fillStyle = '#fafafa';
  ctx.fillText(fullName, 42, 188);

  ctx.fillStyle = '#a1a1aa';
  ctx.font = '500 16px "DM Sans", sans-serif';
  ctx.fillText('Codice Fiscale', 42, 240);

  ctx.fillStyle = '#f4f4f5';
  ctx.font = '600 24px "JetBrains Mono", monospace';
  ctx.fillText(socio.cf.trim().toUpperCase(), 42, 266);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#a1a1aa';
  ctx.font = '500 16px "DM Sans", sans-serif';
  ctx.fillText('Validità tessera', width - 42, 162);

  ctx.fillStyle = '#fbbf24';
  ctx.font = '700 24px "JetBrains Mono", monospace';
  ctx.fillText(`Fino al ${expiry.expiryFormatted}`, width - 42, 192);

  ctx.fillStyle = '#d4d4d8';
  ctx.font = '500 17px "JetBrains Mono", monospace';
  ctx.fillText(`Emessa il ${expiry.registeredFormatted}`, width - 42, 234);

  ctx.fillStyle = '#a1a1aa';
  ctx.font = '400 15px "DM Sans", sans-serif';
  ctx.fillText('Da mostrare in Reception DIS_ASTER', width - 42, 270);

  ctx.textAlign = 'left';

  // White scan panel at bottom
  const panelX = 42;
  const panelY = 324;
  const panelW = width - 84;
  const panelH = 270;
  drawRoundedRect(ctx, panelX, panelY, panelW, panelH, 22);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  const cleanCf = socio.cf.trim().toUpperCase();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#18181b';
  ctx.font = '600 20px "DM Sans", sans-serif';
  ctx.fillText(fullName, width / 2, panelY + 20);

  const barcodeCanvas = document.createElement('canvas');
  JsBarcode(barcodeCanvas, cleanCf, {
    format: 'CODE128',
    width: 2.4,
    height: 92,
    displayValue: true,
    fontSize: 18,
    font: 'monospace',
    textMargin: 6,
    margin: 6,
    background: '#ffffff',
    lineColor: '#09090b',
  });

  const qrImg = socio.tesseraQrImage
    ? await loadImageElement(socio.tesseraQrImage)
    : null;

  const leftAreaCenterX = qrImg ? panelX + panelW * 0.34 : width / 2;
  const maxBarcodeW = qrImg ? panelW * 0.56 : panelW * 0.72;
  const scale = Math.min(1, maxBarcodeW / barcodeCanvas.width);
  const drawBarcodeW = barcodeCanvas.width * scale;
  const drawBarcodeH = barcodeCanvas.height * scale;

  ctx.drawImage(
    barcodeCanvas,
    leftAreaCenterX - drawBarcodeW / 2,
    panelY + 64,
    drawBarcodeW,
    drawBarcodeH
  );

  ctx.fillStyle = '#71717a';
  ctx.font = '500 16px "DM Sans", sans-serif';
  ctx.fillText('Codice a barre', leftAreaCenterX, panelY + 224);

  if (qrImg) {
    const dividerX = panelX + panelW * 0.67;
    ctx.strokeStyle = '#e4e4e7';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(dividerX, panelY + 58);
    ctx.lineTo(dividerX, panelY + panelH - 24);
    ctx.stroke();

    const rightAreaCenterX = panelX + panelW * 0.835;
    const qrDrawSize = 158;
    ctx.drawImage(
      qrImg,
      rightAreaCenterX - qrDrawSize / 2,
      panelY + 56,
      qrDrawSize,
      qrDrawSize
    );

    ctx.fillStyle = '#71717a';
    ctx.font = '500 16px "DM Sans", sans-serif';
    ctx.fillText('QR Code', rightAreaCenterX, panelY + 224);
  }

  const safeSurname = (socio.cognome || 'Socio').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeName = (socio.nome || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `Tessera_DISASTER_${safeSurname}${
    safeName ? `_${safeName}` : ''
  }.png`;

  const rawBlob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/png')
  );

  if (rawBlob) {
    const buffer = new Uint8Array(await rawBlob.arrayBuffer());
    const withDpi = injectPng300DpiMetadata(buffer);
    const dpiCopy = new Uint8Array(withDpi.length);
    dpiCopy.set(withDpi);
    const dpiBlob = new Blob([dpiCopy], { type: 'image/png' });
    const url = URL.createObjectURL(dpiBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } else {
    const dataUrl = canvas.toDataURL('image/png');
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }
}

export function TesseraSocioCard({
  socio,
  expiry,
  associationSettings,
  onOpenCodeModal,
  onNotify,
}: TesseraSocioCardProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [savingPng, setSavingPng] = useState(false);
  const [savingPdf, setSavingPdf] = useState(false);

  const cleanCf = socio.cf.trim().toUpperCase();
  const fullName = `${socio.cognome} ${socio.nome}`.trim();
  const assignedQrUrl = socio.tesseraQrImage || '';
  const showWarning =
    expiry.status === 'expired' || expiry.status === 'warning_10d';

  useEffect(() => {
    if (!svgRef.current || !cleanCf) return;
    try {
      JsBarcode(svgRef.current, cleanCf, {
        format: 'CODE128',
        width: 1.5,
        height: 36,
        displayValue: true,
        fontSize: 10,
        font: 'JetBrains Mono, monospace',
        textMargin: 2,
        margin: 2,
        background: '#ffffff',
        lineColor: '#09090b',
      });
    } catch {
      // Ignore unexpected SVG rendering failure
    }
  }, [cleanCf]);

  const handleSavePng = async () => {
    if (savingPng) return;
    setSavingPng(true);
    try {
      await downloadTesseraSocioPng(socio, expiry);
      onNotify(`Tessera salvata per ${fullName}.`);
    } catch {
      onNotify('Impossibile salvare la tessera come immagine.');
    } finally {
      setSavingPng(false);
    }
  };

  const handleSavePdf = async () => {
    if (savingPdf) return;
    setSavingPdf(true);
    try {
      await generaSocioPDF(socio, associationSettings);
      onNotify(`Modulo PDF scaricato per ${fullName}.`);
    } catch {
      onNotify('Impossibile generare il modulo PDF.');
    } finally {
      setSavingPdf(false);
    }
  };

  return (
    <div className="w-full max-w-[360px] space-y-2.5">
      {/* Bancomat / ISO 7810 ID-1 Card (85.6 x 54 mm proportion) */}
      <article className="bg-[#13161c] border border-[#2b303d] rounded-xl overflow-hidden flex flex-col sm:aspect-[85.6/54]">
        <div className="h-1 bg-amber-500 w-full shrink-0" />
        <div className="p-3 flex-1 flex flex-col justify-between gap-2 min-h-0">
          {/* Card Header with DIS_ASTER APS Logo */}
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#272b36]">
            <div className="flex items-center gap-2 min-w-0">
              <DisasterLogoMark className="w-7 h-7 shrink-0" />
              <div className="min-w-0 leading-tight">
                <div className="font-display text-xs font-bold tracking-tight text-amber-400 truncate">
                  DIS_ASTER APS
                </div>
                <div className="text-[10px] text-zinc-400 truncate">
                  Tessera ACSI · 365 gg
                </div>
              </div>
            </div>
            <div className="text-right leading-tight shrink-0 tabular-nums">
              <div
                className={`text-[10px] font-semibold ${
                  expiry.status === 'expired'
                    ? 'text-red-400'
                    : expiry.status === 'warning_10d'
                    ? 'text-amber-400'
                    : 'text-emerald-400'
                }`}
              >
                {expiry.status === 'expired'
                  ? 'Scaduta'
                  : expiry.status === 'warning_10d'
                  ? expiry.shortLabel
                  : 'Attiva'}
              </div>
              <div className="text-[9px] text-zinc-400">Crema (CR)</div>
            </div>
          </div>

          {/* Member Details & Validity Dates */}
          <div className="flex items-start justify-between gap-2 text-xs leading-tight">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="font-semibold text-zinc-100 truncate">
                {fullName}
              </div>
              <div className="font-mono text-[10px] text-zinc-300 tabular-nums truncate">
                {cleanCf}
              </div>
            </div>

            <div className="text-right shrink-0 space-y-0.5 tabular-nums">
              <div className="font-mono text-[11px] font-semibold text-amber-400">
                Valida {expiry.expiryFormatted}
              </div>
              <div className="font-mono text-[9px] text-zinc-400">
                Emessa {expiry.registeredFormatted}
              </div>
            </div>
          </div>

          {/* White Barcode + Admin-assigned QR Scan Strip */}
          <div className="bg-white text-zinc-950 rounded-md px-2.5 py-1.5 flex items-center justify-between gap-2">
            <div className="flex-1 min-w-0 flex flex-col items-center">
              <svg
                ref={svgRef}
                aria-label={`Codice a barre Codice Fiscale ${cleanCf}`}
                className="w-full max-w-[215px] h-auto"
              />
            </div>

            {assignedQrUrl && (
              <div className="shrink-0 border-l border-zinc-200 pl-2 flex items-center justify-center">
                <img
                  src={assignedQrUrl}
                  alt={`QR Code tessera ${fullName || cleanCf}`}
                  className="w-13 h-13 object-contain"
                />
              </div>
            )}
          </div>
        </div>
      </article>

      {showWarning && (
        <div
          className={`flex items-center gap-1.5 text-xs font-medium tabular-nums ${
            expiry.status === 'expired' ? 'text-red-400' : 'text-amber-400'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{expiry.shortLabel} · Passa in Reception per il rinnovo</span>
        </div>
      )}

      {/* Actions */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={savingPng}
          onClick={() => void handleSavePng()}
          className="col-span-2 inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-zinc-950 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap"
        >
          {savingPng ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <ImageDown className="w-3.5 h-3.5" />
          )}
          Salva Tessera
        </button>

        <button
          type="button"
          disabled={savingPdf}
          onClick={() => void handleSavePdf()}
          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-semibold rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
        >
          {savingPdf ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <FileDown className="w-3.5 h-3.5" />
          )}
          PDF
        </button>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => onOpenCodeModal(socio, 'barcode')}
            title="Ingrandisci Codice a barre"
            className="inline-flex items-center justify-center gap-1 min-h-[40px] px-2 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap"
          >
            <ScanBarcode className="w-3.5 h-3.5 text-amber-400" />
            Bar
          </button>

          <button
            type="button"
            disabled={!assignedQrUrl}
            onClick={() => onOpenCodeModal(socio, 'qr')}
            title={
              assignedQrUrl
                ? 'Ingrandisci QR Code'
                : 'QR Code disponibile dopo aggiornamento da parte della Reception'
            }
            className="inline-flex items-center justify-center gap-1 min-h-[40px] px-2 py-2 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            <QrCode className="w-3.5 h-3.5 text-amber-400" />
            QR
          </button>
        </div>
      </div>
    </div>
  );
}
