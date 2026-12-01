import { useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import QRCode from 'qrcode';

interface CfBarcodeProps {
  cf: string;
  memberName?: string;
  mode?: 'both' | 'barcode' | 'qr';
  customQrDataUrl?: string;
  customQrText?: string;
}

export function generateBarcodeDataUrl(cf: string): string | null {
  const clean = cf.trim().toUpperCase();
  if (!clean || typeof document === 'undefined') return null;

  try {
    const canvas = document.createElement('canvas');
    JsBarcode(canvas, clean, {
      format: 'CODE128',
      width: 2,
      height: 54,
      displayValue: true,
      fontSize: 13,
      font: 'monospace',
      margin: 8,
      background: '#ffffff',
      lineColor: '#000000',
    });
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

export async function generateQrCodeDataUrl(cf: string): Promise<string | null> {
  const clean = cf.trim().toUpperCase();
  if (!clean) return null;

  try {
    return await QRCode.toDataURL(clean, {
      width: 240,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#09090b',
        light: '#ffffff',
      },
    });
  } catch {
    return null;
  }
}

export function CfBarcode({
  cf,
  memberName,
  mode = 'both',
  customQrDataUrl,
  customQrText,
}: CfBarcodeProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [generatedQrUrl, setGeneratedQrUrl] = useState<string | null>(null);
  const cleanCf = cf.trim().toUpperCase();

  const showBarcode = mode === 'both' || mode === 'barcode';
  const showQr =
    mode === 'qr' || (mode === 'both' && Boolean(customQrDataUrl));
  const resolvedQrUrl = customQrDataUrl || generatedQrUrl;

  useEffect(() => {
    if (!showBarcode || !svgRef.current || !cleanCf) return;
    try {
      JsBarcode(svgRef.current, cleanCf, {
        format: 'CODE128',
        width: 2,
        height: 60,
        displayValue: true,
        fontSize: 14,
        font: 'JetBrains Mono, monospace',
        textMargin: 6,
        margin: 8,
        background: '#ffffff',
        lineColor: '#09090b',
      });
    } catch {
      // Ignore unexpected SVG rendering failure
    }
  }, [cleanCf, showBarcode]);

  useEffect(() => {
    let cancelled = false;
    if (customQrDataUrl || !showQr || !cleanCf || mode === 'qr') {
      setGeneratedQrUrl(null);
      return;
    }
    void generateQrCodeDataUrl(cleanCf).then((url) => {
      if (!cancelled) {
        setGeneratedQrUrl(url);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [cleanCf, showQr, customQrDataUrl, mode]);

  if (!cleanCf) return null;

  return (
    <div
      className={`flex flex-col items-center bg-white text-zinc-950 rounded-lg px-4 py-4 border border-zinc-200 w-full space-y-2.5 ${
        mode === 'both' && resolvedQrUrl ? 'max-w-[460px]' : 'max-w-[340px]'
      }`}
    >
      {memberName && (
        <span className="text-xs font-semibold tracking-wide text-zinc-800 text-center break-words max-w-full">
          {memberName}
        </span>
      )}
      <div className="w-full flex flex-col sm:flex-row items-center justify-center gap-3 sm:gap-4">
        {showBarcode && (
          <div className="w-full sm:flex-1 flex flex-col items-center min-w-0">
            <svg
              ref={svgRef}
              aria-label={`Codice a barre Codice Fiscale ${cleanCf}`}
              className={`w-full h-auto ${
                mode === 'barcode' ? 'max-w-[300px]' : 'max-w-[270px]'
              }`}
            />
            <span className="text-[11px] text-zinc-500 font-medium">
              Codice a barre
            </span>
          </div>
        )}

        {showQr && resolvedQrUrl && (
          <div
            className={`flex flex-col items-center shrink-0 ${
              showBarcode ? 'sm:border-l sm:border-zinc-200 sm:pl-4' : ''
            }`}
          >
            <img
              src={resolvedQrUrl}
              alt={`QR Code tessera ${memberName || cleanCf}`}
              className={
                mode === 'qr'
                  ? 'w-44 h-44 object-contain'
                  : 'w-24 h-24 sm:w-26 sm:h-26 object-contain'
              }
            />
            {mode === 'qr' ? (
              <span className="mt-2 font-mono text-xs font-semibold tracking-wider text-zinc-800 text-center break-all max-w-[260px]">
                {customQrText || cleanCf}
              </span>
            ) : (
              <span className="mt-1 text-[11px] text-zinc-500 font-medium">
                QR Code
              </span>
            )}
          </div>
        )}

        {mode === 'qr' && !resolvedQrUrl && (
          <div className="py-6 px-4 text-center text-xs text-zinc-600">
            QR Code in attesa di assegnazione da parte della Reception.
          </div>
        )}
      </div>
    </div>
  );
}
