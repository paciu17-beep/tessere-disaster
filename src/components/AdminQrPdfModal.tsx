import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ensureMainThreadPdfWorker,
  isLegacyWindowsOrBrowser,
  readFileAsUint8Array,
} from '../utils/pdfCompat';
import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore';
import jsQR from 'jsqr';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import QRCode from 'qrcode';
import {
  BookOpen,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Crop,
  ExternalLink,
  FileText,
  FileUp,
  ImageUp,
  Loader2,
  QrCode,
  ScanSearch,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { CategoriaSocio, Socio } from '../types';
import { formatItalianDate } from '../utils/membershipExpiry';
import { isIssuedAcsiCardNumber } from '../utils/validation';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const CATEGORIE_SOCIO: CategoriaSocio[] = [
  'Ordinario',
  'Fondatore',
  'Sostenitore',
  'Volontario',
];

interface AdminQrPdfModalProps {
  socio: Socio;
  suggestedProgressivo: number;
  cachedPdfFile: File | null;
  onCachePdfFile: (file: File | null) => void;
  onClose: () => void;
  onUpdated: (
    updatedFields: Partial<
      Pick<
        Socio,
        | 'tesseraQrImage'
        | 'tesseraQrText'
        | 'tesseraFatta'
        | 'tesseraInBozza'
        | 'numeroProgressivo'
        | 'dataAmmissione'
        | 'categoriaSocio'
        | 'numeroTessera'
        | 'estremiDelibera'
      >
    >
  ) => void;
  onNotify: (message: string) => void;
}

interface NormalizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ExtractedQrPreview {
  croppedDataUrl: string;
  regeneratedDataUrl: string | null;
  decodedText: string;
  useRegenerated: boolean;
}

const MAX_QR_DATA_URL_LENGTH = 195_000;
const QR_BINARIZE_THRESHOLDS = [150, 185, 115];

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

function getReadbackContext2d(
  canvas: HTMLCanvasElement
): CanvasRenderingContext2D | null {
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) return ctx;
  } catch {
    // Fallback for browsers rejecting context attributes
  }
  return canvas.getContext('2d');
}

function hasNonWhitePixels(canvas: HTMLCanvasElement): boolean {
  const ctx = getReadbackContext2d(canvas);
  if (!ctx) return false;
  const { width, height } = canvas;
  if (width === 0 || height === 0) return false;
  const data = ctx.getImageData(0, 0, width, height).data;
  for (let i = 0; i < data.length; i += 48) {
    if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) {
      return true;
    }
  }
  return false;
}

function tileHasContrast(
  data: Uint8ClampedArray,
  width: number,
  height: number
): boolean {
  let darkCount = 0;
  const pixelCount = width * height;
  const step = Math.max(4, Math.floor(pixelCount / 3600)) * 4;
  for (let i = 0; i < data.length; i += step) {
    if (data[i] + data[i + 1] + data[i + 2] < 570) {
      darkCount++;
      if (darkCount >= 10) return true;
    }
  }
  return false;
}

function fitDataUrlWithinLimit(canvas: HTMLCanvasElement): string {
  const pngUrl = canvas.toDataURL('image/png');
  if (pngUrl.length <= MAX_QR_DATA_URL_LENGTH) {
    return pngUrl;
  }

  const smallCanvas = document.createElement('canvas');
  smallCanvas.width = 220;
  smallCanvas.height = 220;
  const sCtx = getReadbackContext2d(smallCanvas);
  if (sCtx) {
    sCtx.fillStyle = '#ffffff';
    sCtx.fillRect(0, 0, 220, 220);
    sCtx.drawImage(canvas, 0, 0, 220, 220);
    const smallPng = smallCanvas.toDataURL('image/png');
    if (smallPng.length <= MAX_QR_DATA_URL_LENGTH) {
      return smallPng;
    }
    return smallCanvas.toDataURL('image/jpeg', 0.9);
  }

  return canvas.toDataURL('image/jpeg', 0.9);
}

type QrScanHit = ReturnType<typeof jsQR>;

function scanImageDataForQr(
  imgData: ImageData,
  thresholds: number[] = QR_BINARIZE_THRESHOLDS
): QrScanHit {
  const { data, width, height } = imgData;
  if (width === 0 || height === 0) return null;
  if (!tileHasContrast(data, width, height)) return null;

  const direct = jsQR(data, width, height, {
    inversionAttempts: 'attemptBoth',
  });
  if (direct?.data) {
    return direct;
  }

  const binarized = new Uint8ClampedArray(data.length);
  for (const threshold of thresholds) {
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const v = lum < threshold ? 0 : 255;
      binarized[i] = v;
      binarized[i + 1] = v;
      binarized[i + 2] = v;
      binarized[i + 3] = 255;
    }
    const passHit = jsQR(binarized, width, height, {
      inversionAttempts: 'attemptBoth',
    });
    if (passHit?.data) {
      return passHit;
    }
  }

  return null;
}

async function scanImageDataForQrAsync(
  imgData: ImageData,
  thresholds: number[],
  shouldAbort: () => boolean
): Promise<QrScanHit> {
  const { data, width, height } = imgData;
  if (width === 0 || height === 0 || shouldAbort()) return null;
  if (!tileHasContrast(data, width, height)) return null;

  const direct = jsQR(data, width, height, {
    inversionAttempts: 'attemptBoth',
  });
  if (direct?.data) {
    return direct;
  }

  const binarized = new Uint8ClampedArray(data.length);
  for (const threshold of thresholds) {
    await yieldToUi();
    if (shouldAbort()) return null;

    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const v = lum < threshold ? 0 : 255;
      binarized[i] = v;
      binarized[i + 1] = v;
      binarized[i + 2] = v;
      binarized[i + 3] = 255;
    }
    const passHit = jsQR(binarized, width, height, {
      inversionAttempts: 'attemptBoth',
    });
    if (passHit?.data) {
      return passHit;
    }
  }

  return null;
}

function tryDecodeQrFromCanvas(canvas: HTMLCanvasElement): string | null {
  const ctx = getReadbackContext2d(canvas);
  if (!ctx) return null;
  const { width, height } = canvas;
  if (width === 0 || height === 0) return null;

  const imgData = ctx.getImageData(0, 0, width, height);
  const direct = scanImageDataForQr(imgData);
  if (direct?.data) {
    return direct.data;
  }

  // Upscale small selections with crisp nearest-neighbor scaling
  if (Math.max(width, height) < 320) {
    const upCanvas = document.createElement('canvas');
    upCanvas.width = width * 2;
    upCanvas.height = height * 2;
    const upCtx = getReadbackContext2d(upCanvas);
    if (upCtx) {
      upCtx.imageSmoothingEnabled = false;
      upCtx.fillStyle = '#ffffff';
      upCtx.fillRect(0, 0, upCanvas.width, upCanvas.height);
      upCtx.drawImage(canvas, 0, 0, upCanvas.width, upCanvas.height);
      const upImgData = upCtx.getImageData(0, 0, upCanvas.width, upCanvas.height);
      const upHit = scanImageDataForQr(upImgData);
      upCanvas.width = 0;
      upCanvas.height = 0;
      if (upHit?.data) {
        return upHit.data;
      }
    }
  }

  return null;
}

function normalizedRectFromQrLocation(
  location: NonNullable<QrScanHit>['location'],
  offsetX: number,
  offsetY: number,
  totalWidth: number,
  totalHeight: number
): NormalizedRect {
  const pts = [
    location.topLeftCorner,
    location.topRightCorner,
    location.bottomLeftCorner,
    location.bottomRightCorner,
  ];
  const minX = Math.min(...pts.map((p) => p.x)) + offsetX;
  const maxX = Math.max(...pts.map((p) => p.x)) + offsetX;
  const minY = Math.min(...pts.map((p) => p.y)) + offsetY;
  const maxY = Math.max(...pts.map((p) => p.y)) + offsetY;

  const padX = Math.max(10, (maxX - minX) * 0.14);
  const padY = Math.max(10, (maxY - minY) * 0.14);

  const x = Math.max(0, (minX - padX) / totalWidth);
  const y = Math.max(0, (minY - padY) / totalHeight);
  const right = Math.min(1, (maxX + padX) / totalWidth);
  const bottom = Math.min(1, (maxY + padY) / totalHeight);

  return {
    x,
    y,
    w: Math.max(0.02, right - x),
    h: Math.max(0.02, bottom - y),
  };
}

async function findQrOnCanvasWithTilesAsync(
  sourceCanvas: HTMLCanvasElement,
  thresholds: number[],
  shouldAbort: () => boolean
): Promise<{ data: string; rect: NormalizedRect } | null> {
  const srcCtx = getReadbackContext2d(sourceCanvas);
  if (!srcCtx || shouldAbort()) return null;
  const { width, height } = sourceCanvas;
  if (width < 20 || height < 20) return null;

  // 1. Full-canvas multi-threshold scan
  const fullImg = srcCtx.getImageData(0, 0, width, height);
  const fullHit = await scanImageDataForQrAsync(fullImg, thresholds, shouldAbort);
  if (shouldAbort()) return null;
  if (fullHit?.data) {
    return {
      data: fullHit.data,
      rect: normalizedRectFromQrLocation(fullHit.location, 0, 0, width, height),
    };
  }

  // 2. Overlapping sub-region scans isolate small QRs from surrounding text/barcodes
  const tileRegions: Array<{ rx: number; ry: number; rw: number; rh: number }> = [
    { rx: 0.22, ry: 0.22, rw: 0.56, rh: 0.56 },
  ];
  for (const ry of [0, 0.38]) {
    for (const rx of [0, 0.38]) {
      tileRegions.push({ rx, ry, rw: 0.62, rh: 0.62 });
    }
  }
  for (const ry of [0, 0.27, 0.54]) {
    for (const rx of [0, 0.27, 0.54]) {
      tileRegions.push({ rx, ry, rw: 0.46, rh: 0.46 });
    }
  }

  const tileCanvas = document.createElement('canvas');
  const tileCtx = getReadbackContext2d(tileCanvas);
  if (!tileCtx) return null;

  try {
    for (const region of tileRegions) {
      await yieldToUi();
      if (shouldAbort()) return null;

      const sx = Math.max(0, Math.floor(region.rx * width));
      const sy = Math.max(0, Math.floor(region.ry * height));
      const sw = Math.min(width - sx, Math.ceil(region.rw * width));
      const sh = Math.min(height - sy, Math.ceil(region.rh * height));
      if (sw < 32 || sh < 32) continue;

      if (tileCanvas.width !== sw || tileCanvas.height !== sh) {
        tileCanvas.width = sw;
        tileCanvas.height = sh;
      }
      tileCtx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
      const tileImg = tileCtx.getImageData(0, 0, sw, sh);
      const tileHit = await scanImageDataForQrAsync(
        tileImg,
        thresholds,
        shouldAbort
      );
      if (shouldAbort()) return null;
      if (tileHit?.data) {
        return {
          data: tileHit.data,
          rect: normalizedRectFromQrLocation(
            tileHit.location,
            sx,
            sy,
            width,
            height
          ),
        };
      }
    }
  } finally {
    tileCanvas.width = 0;
    tileCanvas.height = 0;
  }

  return null;
}

export function AdminQrPdfModal({
  socio,
  suggestedProgressivo,
  cachedPdfFile,
  onCachePdfFile,
  onClose,
  onUpdated,
  onNotify,
}: AdminQrPdfModalProps) {
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const pageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const pdfLoadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(
    null
  );
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);
  const progEditedRef = useRef<boolean>(false);
  const detectEpochRef = useRef<number>(0);
  const manualSelectionRef = useRef<boolean>(false);
  const loadSeqRef = useRef<number>(0);
  const loadedFileRef = useRef<File | null>(null);
  const pdfBlobUrlRef = useRef<string | null>(null);
  const compatModeRef = useRef<'compat' | 'hybrid'>('compat');

  const hasExistingProgressivo =
    typeof socio.numeroProgressivo === 'number' &&
    Number.isInteger(socio.numeroProgressivo) &&
    socio.numeroProgressivo >= 1 &&
    isIssuedAcsiCardNumber(socio.numeroTessera);

  const [viewMode, setViewMode] = useState<'reader' | 'canvas' | 'crop'>(() =>
    isLegacyWindowsOrBrowser() ? 'reader' : 'canvas'
  );
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [pdfFileName, setPdfFileName] = useState<string>('');
  const [capturedImageSrc, setCapturedImageSrc] = useState<string | null>(null);
  const [capturingScreen, setCapturingScreen] = useState<boolean>(false);
  const [readerNotice, setReaderNotice] = useState<string | null>(null);
  const [docVersion, setDocVersion] = useState<number>(0);
  const [numPages, setNumPages] = useState<number>(0);
  const [pageNumber, setPageNumber] = useState<number>(1);
  const [pageInput, setPageInput] = useState<string>('1');
  const [zoom, setZoom] = useState<number>(1);
  const [loadingPdf, setLoadingPdf] = useState<boolean>(false);
  const [renderingPage, setRenderingPage] = useState<boolean>(false);
  const [detectingQr, setDetectingQr] = useState<boolean>(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const [selection, setSelection] = useState<NormalizedRect | null>(null);
  const [dragOrigin, setDragOrigin] = useState<{ x: number; y: number } | null>(
    null
  );
  const [preview, setPreview] = useState<ExtractedQrPreview | null>(null);
  const [saving, setSaving] = useState<boolean>(false);

  const [enrollInLibroSoci, setEnrollInLibroSoci] = useState<boolean>(true);
  const [numeroProgressivoInput, setNumeroProgressivoInput] = useState<string>(
    hasExistingProgressivo
      ? String(socio.numeroProgressivo)
      : String(Math.max(1, suggestedProgressivo))
  );
  const [loadingGlobalMax, setLoadingGlobalMax] = useState<boolean>(false);
  const [dataAmmissioneInput, setDataAmmissioneInput] = useState<string>(
    socio.dataAmmissione || formatItalianDate(new Date())
  );
  const [categoriaSocioInput, setCategoriaSocioInput] = useState<string>(
    socio.categoriaSocio || 'Ordinario'
  );
  const [numeroTesseraInput, setNumeroTesseraInput] = useState<string>(
    socio.numeroTessera || ''
  );
  const [estremiDeliberaInput, setEstremiDeliberaInput] = useState<string>(
    socio.estremiDelibera || ''
  );

  useEffect(() => {
    if (hasExistingProgressivo) return;
    let cancelled = false;
    setLoadingGlobalMax(true);
    getDocs(
      query(
        collection(db, 'soci'),
        orderBy('numeroProgressivo', 'desc'),
        limit(1)
      )
    )
      .then((snap) => {
        if (cancelled || progEditedRef.current) return;
        const topProg = snap.docs[0]?.data()?.numeroProgressivo;
        const globalNext =
          typeof topProg === 'number' &&
          Number.isInteger(topProg) &&
          topProg >= 1
            ? topProg + 1
            : 1;
        setNumeroProgressivoInput(
          String(Math.max(1, suggestedProgressivo, globalNext))
        );
      })
      .catch(() => {
        // Keep suggestedProgressivo fallback
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingGlobalMax(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [hasExistingProgressivo, suggestedProgressivo]);

  const loadPdfFromFile = useCallback(
    async (file: File, modeOverride?: 'compat' | 'hybrid') => {
      const mySeq = ++loadSeqRef.current;
      loadedFileRef.current = file;
      compatModeRef.current = modeOverride || 'compat';
      detectEpochRef.current += 1;
      manualSelectionRef.current = false;
      setPdfError(null);
      setLoadingPdf(true);
      setDetectingQr(false);
      setSelection(null);
      setPreview(null);

      try {
        renderTaskRef.current?.cancel();
      } catch {
        // Ignore cancel error
      }
      if (pdfLoadingTaskRef.current) {
        try {
          await pdfLoadingTaskRef.current.destroy();
        } catch {
          // Ignore cleanup error
        }
        if (loadSeqRef.current !== mySeq) return;
        pdfLoadingTaskRef.current = null;
      }
      pdfDocRef.current = null;

      try {
        const rawBytes = await readFileAsUint8Array(file);
        if (loadSeqRef.current !== mySeq) return;
        if (rawBytes.byteLength === 0) {
          throw new Error('Il file selezionato è vuoto (0 byte).');
        }

        const openWithCompatWorker = async (
          bytes: Uint8Array,
          mode: 'compat' | 'hybrid'
        ) => {
          await ensureMainThreadPdfWorker();
          if (loadSeqRef.current !== mySeq) {
            throw new Error('SUPERSEDED');
          }
          const compatTask = pdfjsLib.getDocument({
            data: bytes,
            useWasm: mode === 'hybrid' && typeof WebAssembly === 'object',
            enableHWA: false,
            disableWorkerRendering: true,
            isOffscreenCanvasSupported:
              mode === 'hybrid' && typeof OffscreenCanvas !== 'undefined',
            isImageDecoderSupported:
              mode === 'hybrid' && typeof ImageDecoder !== 'undefined',
          });
          pdfLoadingTaskRef.current = compatTask;
          return compatTask.promise;
        };

        let loadedDoc: pdfjsLib.PDFDocumentProxy;
        if (modeOverride) {
          loadedDoc = await openWithCompatWorker(rawBytes.slice(), modeOverride);
        } else if (isLegacyWindowsOrBrowser()) {
          loadedDoc = await openWithCompatWorker(rawBytes.slice(), 'compat');
        } else {
          const primaryTask = pdfjsLib.getDocument({ data: rawBytes.slice() });
          pdfLoadingTaskRef.current = primaryTask;
          try {
            loadedDoc = await primaryTask.promise;
          } catch (primaryErr) {
            if (loadSeqRef.current !== mySeq) return;
            const isPasswordErr =
              typeof primaryErr === 'object' &&
              primaryErr !== null &&
              'name' in primaryErr &&
              (primaryErr as { name?: string }).name === 'PasswordException';
            if (isPasswordErr) {
              throw primaryErr;
            }
            try {
              await primaryTask.destroy();
            } catch {
              // Ignore cleanup error before fallback retry
            }
            if (loadSeqRef.current !== mySeq) return;
            loadedDoc = await openWithCompatWorker(rawBytes.slice(), 'compat');
          }
        }

        if (loadSeqRef.current !== mySeq) {
          try {
            await loadedDoc.cleanup();
          } catch {
            // Ignore stale doc cleanup
          }
          return;
        }

        pdfDocRef.current = loadedDoc;
        setPdfFileName(file.name);
        setNumPages(loadedDoc.numPages);
        setPageNumber(1);
        setPageInput('1');
        setDocVersion((v) => v + 1);
      } catch (err) {
        if (loadSeqRef.current !== mySeq) return;
        if (err instanceof Error && err.message === 'SUPERSEDED') return;

        const errName =
          typeof err === 'object' && err !== null && 'name' in err
            ? String((err as { name?: unknown }).name || '')
            : '';
        const errMsg =
          err instanceof Error
            ? err.message
            : typeof err === 'string'
            ? err
            : '';

        if (errName === 'PasswordException') {
          setPdfError(
            'Questo PDF è protetto da password. Rimuovi la password dal PDF o usane una copia sbloccata.'
          );
        } else if (errName === 'NotReadableError') {
          setPdfError(
            'Il browser non riesce a leggere il file PDF dal disco (chiudilo se è aperto in un altro programma o copialo sul Desktop e riprova).'
          );
        } else {
          setPdfError(
            errMsg
              ? `Impossibile aprire il PDF in modalità diretta (${errMsg}). Usa il "Lettore PDF" qui sotto.`
              : 'Impossibile aprire il PDF in modalità diretta. Usa il "Lettore PDF" qui sotto.'
          );
        }
        setNumPages(0);
      } finally {
        if (loadSeqRef.current === mySeq) {
          setLoadingPdf(false);
        }
      }
    },
    []
  );

  const registerPdfFile = useCallback(
    (file: File) => {
      loadedFileRef.current = file;
      setPdfFileName(file.name);
      setPdfError(null);
      setReaderNotice(null);
      setCapturedImageSrc(null);
      setSelection(null);
      setPreview(null);
      setNumPages(0);
      setDocVersion(0);
      setZoom(1);

      const nextUrl = URL.createObjectURL(file);
      if (pdfBlobUrlRef.current) {
        try {
          URL.revokeObjectURL(pdfBlobUrlRef.current);
        } catch {
          // Ignore revoke error
        }
      }
      pdfBlobUrlRef.current = nextUrl;
      setPdfBlobUrl(nextUrl);

      if (isLegacyWindowsOrBrowser()) {
        setViewMode('reader');
      } else {
        setViewMode('canvas');
        void loadPdfFromFile(file);
      }
    },
    [loadPdfFromFile]
  );

  useEffect(() => {
    if (cachedPdfFile && cachedPdfFile !== loadedFileRef.current) {
      registerPdfFile(cachedPdfFile);
    }
  }, [cachedPdfFile, registerPdfFile]);

  useEffect(() => {
    return () => {
      loadSeqRef.current += 1;
      detectEpochRef.current += 1;
      try {
        renderTaskRef.current?.cancel();
      } catch {
        // Ignore
      }
      if (pdfLoadingTaskRef.current) {
        void pdfLoadingTaskRef.current.destroy();
        pdfLoadingTaskRef.current = null;
      }
      pdfDocRef.current = null;
      if (pdfBlobUrlRef.current) {
        try {
          URL.revokeObjectURL(pdfBlobUrlRef.current);
        } catch {
          // Ignore revoke error
        }
        pdfBlobUrlRef.current = null;
      }
    };
  }, []);

  const extractSelectionFromCanvas = useCallback(
    async (
      rect: NormalizedRect,
      sourceCanvasOverride?: HTMLCanvasElement,
      preDecodedText?: string
    ) => {
      const canvas = sourceCanvasOverride || pageCanvasRef.current;
      if (!canvas) return;

      const sx = Math.max(0, Math.floor(rect.x * canvas.width));
      const sy = Math.max(0, Math.floor(rect.y * canvas.height));
      const sw = Math.min(canvas.width - sx, Math.ceil(rect.w * canvas.width));
      const sh = Math.min(canvas.height - sy, Math.ceil(rect.h * canvas.height));

      if (sw < 12 || sh < 12) return;

      // Create padded square crop canvas (280x280 with 12px white margin)
      const targetSize = 280;
      const innerSize = 256;
      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = targetSize;
      cropCanvas.height = targetSize;
      const ctx = getReadbackContext2d(cropCanvas);
      if (!ctx) return;

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetSize, targetSize);

      const fitScale = Math.min(innerSize / sw, innerSize / sh);
      const drawW = sw * fitScale;
      const drawH = sh * fitScale;
      const offsetX = (targetSize - drawW) / 2;
      const offsetY = (targetSize - drawH) / 2;
      ctx.drawImage(canvas, sx, sy, sw, sh, offsetX, offsetY, drawW, drawH);

      // Also decode directly from native crop resolution for maximum accuracy
      let decoded = preDecodedText || null;
      if (!decoded) {
        const rawCropCanvas = document.createElement('canvas');
        rawCropCanvas.width = sw;
        rawCropCanvas.height = sh;
        const rawCtx = getReadbackContext2d(rawCropCanvas);
        if (rawCtx) {
          rawCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
        }

        decoded =
          tryDecodeQrFromCanvas(rawCropCanvas) ||
          tryDecodeQrFromCanvas(cropCanvas);
        rawCropCanvas.width = 0;
        rawCropCanvas.height = 0;
      }

      // If manual drag on display canvas missed a tiny QR, try a crisp offscreen PDF crop
      if (
        !decoded &&
        !sourceCanvasOverride &&
        viewMode === 'canvas' &&
        pdfDocRef.current
      ) {
        try {
          const page = await pdfDocRef.current.getPage(pageNumber);
          const baseViewport = page.getViewport({ scale: 1 });
          const hiScale = Math.min(
            4.0,
            Math.max(
              2.6,
              2400 / Math.max(1, Math.max(baseViewport.width, baseViewport.height))
            )
          );
          const hiViewport = page.getViewport({ scale: hiScale });
          const hiCanvas = document.createElement('canvas');
          hiCanvas.width = Math.floor(hiViewport.width);
          hiCanvas.height = Math.floor(hiViewport.height);
          const hiCtx = getReadbackContext2d(hiCanvas);
          if (hiCtx) {
            hiCtx.fillStyle = '#ffffff';
            hiCtx.fillRect(0, 0, hiCanvas.width, hiCanvas.height);
            await page.render({
              canvasContext: hiCtx,
              canvas: hiCanvas,
              viewport: hiViewport,
            }).promise;

            const hsx = Math.max(0, Math.floor(rect.x * hiCanvas.width));
            const hsy = Math.max(0, Math.floor(rect.y * hiCanvas.height));
            const hsw = Math.min(
              hiCanvas.width - hsx,
              Math.ceil(rect.w * hiCanvas.width)
            );
            const hsh = Math.min(
              hiCanvas.height - hsy,
              Math.ceil(rect.h * hiCanvas.height)
            );
            if (hsw >= 16 && hsh >= 16) {
              const hiCrop = document.createElement('canvas');
              hiCrop.width = hsw;
              hiCrop.height = hsh;
              const hiCropCtx = getReadbackContext2d(hiCrop);
              if (hiCropCtx) {
                hiCropCtx.drawImage(
                  hiCanvas,
                  hsx,
                  hsy,
                  hsw,
                  hsh,
                  0,
                  0,
                  hsw,
                  hsh
                );
                decoded = tryDecodeQrFromCanvas(hiCrop);
              }
              hiCrop.width = 0;
              hiCrop.height = 0;
            }
          }
          hiCanvas.width = 0;
          hiCanvas.height = 0;
        } catch {
          // Ignore fallback hi-res crop error
        }
      }

      const croppedDataUrl = fitDataUrlWithinLimit(cropCanvas);
      cropCanvas.width = 0;
      cropCanvas.height = 0;

      let regeneratedDataUrl: string | null = null;
      if (decoded) {
        try {
          regeneratedDataUrl = await QRCode.toDataURL(decoded, {
            width: 280,
            margin: 1,
            errorCorrectionLevel: 'M',
            color: { dark: '#09090b', light: '#ffffff' },
          });
        } catch {
          regeneratedDataUrl = null;
        }
      }

      const cleanDecoded = (decoded || '').trim();
      if (
        cleanDecoded &&
        /^[A-Za-z0-9/._-]{3,30}$/.test(cleanDecoded) &&
        !cleanDecoded.toLowerCase().startsWith('http')
      ) {
        setNumeroTesseraInput((prev) =>
          prev.trim() ? prev : cleanDecoded.slice(0, 30)
        );
      }

      setPreview({
        croppedDataUrl,
        regeneratedDataUrl,
        decodedText: decoded || '',
        useRegenerated: Boolean(regeneratedDataUrl),
      });
    },
    [pageNumber, viewMode]
  );

  const detectQrOnPage = useCallback(
    async ({
      silentIfNotFound,
      expectedEpoch,
    }: {
      silentIfNotFound: boolean;
      expectedEpoch: number;
    }) => {
      const displayCanvas = pageCanvasRef.current;
      if (!displayCanvas || displayCanvas.width === 0 || displayCanvas.height === 0) {
        return;
      }

      const shouldAbort = () => detectEpochRef.current !== expectedEpoch;
      const thresholds = silentIfNotFound ? [150] : [150, 185, 115];

      setDetectingQr(true);
      if (!silentIfNotFound) {
        setPdfError(null);
      }

      try {
        await yieldToUi();
        if (shouldAbort()) return;

        if (!hasNonWhitePixels(displayCanvas)) {
          if (!silentIfNotFound) {
            setPdfError(
              'La pagina PDF visualizzata risulta vuota: impossibile rilevare il QR Code.'
            );
          }
          return;
        }

        const displayMatch = await findQrOnCanvasWithTilesAsync(
          displayCanvas,
          thresholds,
          shouldAbort
        );
        if (shouldAbort()) return;
        if (displayMatch) {
          setSelection(displayMatch.rect);
          await extractSelectionFromCanvas(
            displayMatch.rect,
            displayCanvas,
            displayMatch.data
          );
          return;
        }

        // High-DPI offscreen PDF render capped at 1750px to avoid Win7 CPU freezes
        const pdfDoc = viewMode === 'canvas' ? pdfDocRef.current : null;
        if (pdfDoc && pageNumber >= 1 && pageNumber <= numPages) {
          const page = await pdfDoc.getPage(pageNumber);
          if (shouldAbort()) return;

          const baseViewport = page.getViewport({ scale: 1 });
          const hiResScale = Math.min(
            3.2,
            Math.max(
              2.0,
              1750 / Math.max(1, Math.max(baseViewport.width, baseViewport.height))
            )
          );
          const hiViewport = page.getViewport({ scale: hiResScale });
          const hiCanvas = document.createElement('canvas');
          hiCanvas.width = Math.floor(hiViewport.width);
          hiCanvas.height = Math.floor(hiViewport.height);
          const hiCtx = getReadbackContext2d(hiCanvas);

          try {
            if (hiCtx) {
              hiCtx.fillStyle = '#ffffff';
              hiCtx.fillRect(0, 0, hiCanvas.width, hiCanvas.height);
              await page.render({
                canvasContext: hiCtx,
                canvas: hiCanvas,
                viewport: hiViewport,
              }).promise;

              if (shouldAbort()) return;

              const hiMatch = await findQrOnCanvasWithTilesAsync(
                hiCanvas,
                thresholds,
                shouldAbort
              );
              if (shouldAbort()) return;
              if (hiMatch) {
                setSelection(hiMatch.rect);
                await extractSelectionFromCanvas(
                  hiMatch.rect,
                  hiCanvas,
                  hiMatch.data
                );
                return;
              }
            }
          } finally {
            hiCanvas.width = 0;
            hiCanvas.height = 0;
          }
        }

        if (!shouldAbort() && !silentIfNotFound) {
          setPdfError(
            'Nessun QR Code rilevato automaticamente su questa pagina. Trascina un riquadro direttamente intorno al QR Code desiderato.'
          );
        }
      } catch {
        if (!shouldAbort() && !silentIfNotFound) {
          setPdfError(
            'Impossibile completare il rilevamento automatico su questa pagina. Trascina un riquadro direttamente intorno al QR Code desiderato.'
          );
        }
      } finally {
        if (!shouldAbort()) {
          setDetectingQr(false);
        }
      }
    },
    [extractSelectionFromCanvas, numPages, pageNumber, viewMode]
  );

  const renderCurrentPage = useCallback(async () => {
    const pdfDoc = pdfDocRef.current;
    const canvas = pageCanvasRef.current;
    if (!pdfDoc || !canvas || pageNumber < 1 || pageNumber > numPages) return;

    try {
      renderTaskRef.current?.cancel();
    } catch {
      // Ignore
    }

    const renderEpoch = ++detectEpochRef.current;
    setRenderingPage(true);
    setPdfError(null);
    let renderedCleanly = false;

    try {
      const page = await pdfDoc.getPage(pageNumber);
      const baseViewport = page.getViewport({ scale: 1 });
      const targetWidth = 860 * zoom;
      const scale = Math.min(3.5, Math.max(1.4, targetWidth / baseViewport.width));
      const viewport = page.getViewport({ scale });

      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);

      const ctx = getReadbackContext2d(canvas);
      if (!ctx) return;

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const task = page.render({
        canvasContext: ctx,
        canvas,
        viewport,
      });
      renderTaskRef.current = task;
      await task.promise;
      renderedCleanly = true;
    } catch (err) {
      if (
        typeof err === 'object' &&
        err !== null &&
        'name' in err &&
        (err as { name?: string }).name === 'RenderingCancelledException'
      ) {
        return;
      }
      setPdfError('Errore durante il rendering della pagina PDF.');
    } finally {
      setRenderingPage(false);
    }

    if (
      renderedCleanly &&
      detectEpochRef.current === renderEpoch &&
      !hasNonWhitePixels(canvas)
    ) {
      if (
        compatModeRef.current === 'compat' &&
        loadedFileRef.current &&
        (typeof OffscreenCanvas !== 'undefined' ||
          typeof WebAssembly === 'object')
      ) {
        void loadPdfFromFile(loadedFileRef.current, 'hybrid');
        return;
      }
      if (pdfBlobUrlRef.current) {
        setPdfError(null);
        setReaderNotice(
          'Questo browser mostra meglio il file nel Lettore PDF nativo: scorri fino al QR Code e clicca "Cattura e seleziona QR" (oppure usa Ctrl+V dopo aver ritagliato il QR).'
        );
        setViewMode('reader');
        return;
      }
      setPdfError(
        'La pagina PDF risulta vuota su questo browser. Prova ad aprire il PDF con il Lettore PDF o a incollare uno screenshot (Ctrl+V).'
      );
      return;
    }

    // PDF opens directly for manual QR selection without heavy automatic page scanning
  }, [loadPdfFromFile, numPages, pageNumber, zoom]);

  useEffect(() => {
    if (viewMode === 'canvas' && docVersion > 0 && numPages > 0) {
      void renderCurrentPage();
    }
  }, [docVersion, numPages, renderCurrentPage, viewMode]);

  useEffect(() => {
    if (viewMode !== 'crop' || !capturedImageSrc) return;
    let cancelled = false;
    const img = new Image();
    img.onload = async () => {
      if (cancelled) return;
      const canvas = pageCanvasRef.current;
      if (!canvas) return;
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = getReadbackContext2d(canvas);
      if (!ctx) return;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);

      // If pasted/loaded image is already a compact crop (e.g. from Snipping Tool), try decoding immediately
      if (canvas.width <= 700 && canvas.height <= 700) {
        const directDecoded = tryDecodeQrFromCanvas(canvas);
        if (directDecoded && !cancelled) {
          const fullRect: NormalizedRect = { x: 0, y: 0, w: 1, h: 1 };
          setSelection(fullRect);
          await extractSelectionFromCanvas(fullRect, canvas, directDecoded);
        }
      }
    };
    img.onerror = () => {
      if (!cancelled) {
        setPdfError("Impossibile caricare l'immagine acquisita.");
      }
    };
    img.src = capturedImageSrc;
    return () => {
      cancelled = true;
    };
  }, [capturedImageSrc, extractSelectionFromCanvas, viewMode]);

  const openCapturedImageBlob = useCallback((blob: Blob) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPdfError(null);
        setReaderNotice(null);
        setSelection(null);
        setPreview(null);
        setZoom(1);
        setCapturedImageSrc(reader.result);
        setViewMode('crop');
      }
    };
    reader.onerror = () => {
      setPdfError("Impossibile leggere l'immagine dagli appunti o dal file.");
    };
    reader.readAsDataURL(blob);
  }, []);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            openCapturedImageBlob(file);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [openCapturedImageBlob]);

  const handleCaptureFromReader = async () => {
    if (capturingScreen) return;
    setPdfError(null);

    const mediaDevices = navigator.mediaDevices as
      | (MediaDevices & {
          getDisplayMedia?: (
            constraints?: DisplayMediaStreamOptions & {
              preferCurrentTab?: boolean;
            }
          ) => Promise<MediaStream>;
        })
      | undefined;

    if (!mediaDevices || typeof mediaDevices.getDisplayMedia !== 'function') {
      setPdfError(
        'La cattura diretta dello schermo non è supportata su questo browser. Fai uno screenshot con Stamp o Strumento di cattura e premi Ctrl+V qui, oppure usa "Carica immagine".'
      );
      return;
    }

    setCapturingScreen(true);
    let stream: MediaStream | null = null;
    try {
      try {
        stream = await mediaDevices.getDisplayMedia({
          video: true,
          audio: false,
          preferCurrentTab: true,
        });
      } catch (constraintErr) {
        if (
          constraintErr instanceof Error &&
          (constraintErr.name === 'TypeError' ||
            constraintErr.name === 'OverconstrainedError')
        ) {
          stream = await mediaDevices.getDisplayMedia({
            video: true,
            audio: false,
          });
        } else {
          throw constraintErr;
        }
      }

      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;

      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(
          () => reject(new Error('Timeout acquisizione schermata.')),
          6000
        );
        video.onloadedmetadata = () => {
          window.clearTimeout(timer);
          resolve();
        };
        video.onerror = () => {
          window.clearTimeout(timer);
          reject(new Error('Errore acquisizione flusso video.'));
        };
      });

      await video.play();
      await new Promise((resolve) => window.setTimeout(resolve, 220));

      const w = video.videoWidth;
      const h = video.videoHeight;
      if (w < 32 || h < 32) {
        throw new Error('Immagine acquisita non valida.');
      }

      const shotCanvas = document.createElement('canvas');
      shotCanvas.width = w;
      shotCanvas.height = h;
      const shotCtx = getReadbackContext2d(shotCanvas);
      if (!shotCtx) {
        throw new Error('Canvas non disponibile per acquisire la schermata.');
      }
      shotCtx.drawImage(video, 0, 0, w, h);
      const dataUrl = shotCanvas.toDataURL('image/png');
      shotCanvas.width = 0;
      shotCanvas.height = 0;

      video.pause();
      video.srcObject = null;

      setReaderNotice(null);
      setSelection(null);
      setPreview(null);
      setZoom(1);
      setCapturedImageSrc(dataUrl);
      setViewMode('crop');
    } catch (err) {
      const name =
        typeof err === 'object' && err !== null && 'name' in err
          ? String((err as { name?: unknown }).name || '')
          : '';
      if (name === 'AbortError' || name === 'NotAllowedError') {
        setPdfError(
          'Cattura annullata o non consentita. Puoi riprovare oppure usare Strumento di cattura / Stamp e premere Ctrl+V per incollare il ritaglio.'
        );
      } else {
        setPdfError(
          'Impossibile acquisire la schermata dal browser. Usa Stamp o Strumento di cattura e premi Ctrl+V qui, oppure usa "Carica immagine".'
        );
      }
    } finally {
      if (stream) {
        stream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {
            // Ignore
          }
        });
      }
      setCapturingScreen(false);
    }
  };

  const handlePasteFromClipboardButton = async () => {
    setPdfError(null);
    const clip = navigator.clipboard as
      | (Clipboard & {
          read?: () => Promise<ClipboardItem[]>;
        })
      | undefined;

    if (clip && typeof clip.read === 'function') {
      try {
        const items = await clip.read();
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            openCapturedImageBlob(blob);
            return;
          }
        }
        setPdfError(
          'Negli appunti non è presente alcuna immagine. Copia prima uno screenshot o un ritaglio del QR Code e premi Ctrl+V.'
        );
        return;
      } catch {
        // Fallback to manual Ctrl+V instruction
      }
    }

    setReaderNotice(
      'Premi Ctrl+V sulla tastiera dopo aver copiato il QR Code o uno screenshot con Strumento di cattura / Stamp.'
    );
  };

  const handleImageInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    openCapturedImageBlob(file);
  };

  const handleSwitchViewMode = (nextMode: 'reader' | 'canvas') => {
    setPdfError(null);
    setReaderNotice(null);
    setSelection(null);
    setViewMode(nextMode);
    if (
      nextMode === 'canvas' &&
      loadedFileRef.current &&
      numPages === 0 &&
      !loadingPdf
    ) {
      void loadPdfFromFile(loadedFileRef.current);
    }
  };

  const handleAutoDetectOnPage = async () => {
    manualSelectionRef.current = false;
    const epoch = ++detectEpochRef.current;
    await detectQrOnPage({
      silentIfNotFound: false,
      expectedEpoch: epoch,
    });
  };

  const getRelativePoint = (
    e: React.PointerEvent<HTMLDivElement>
  ): { x: number; y: number } | null => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (renderingPage || loadingPdf) return;
    const pt = getRelativePoint(e);
    if (!pt) return;
    detectEpochRef.current += 1;
    manualSelectionRef.current = true;
    setDetectingQr(false);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors on older drivers
    }
    setDragOrigin(pt);
    setSelection({ x: pt.x, y: pt.y, w: 0, h: 0 });
    setPdfError(null);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragOrigin) return;
    const pt = getRelativePoint(e);
    if (!pt) return;
    setSelection({
      x: Math.min(dragOrigin.x, pt.x),
      y: Math.min(dragOrigin.y, pt.y),
      w: Math.abs(pt.x - dragOrigin.x),
      h: Math.abs(pt.y - dragOrigin.y),
    });
  };

  const handlePointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragOrigin) return;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore pointer capture release errors
    }
    const pt = getRelativePoint(e);
    const finalRect: NormalizedRect | null = pt
      ? {
          x: Math.min(dragOrigin.x, pt.x),
          y: Math.min(dragOrigin.y, pt.y),
          w: Math.abs(pt.x - dragOrigin.x),
          h: Math.abs(pt.y - dragOrigin.y),
        }
      : selection;

    setDragOrigin(null);

    if (!finalRect || !pageCanvasRef.current) {
      setSelection(null);
      return;
    }

    const pxW = finalRect.w * pageCanvasRef.current.width;
    const pxH = finalRect.h * pageCanvasRef.current.height;
    if (pxW < 14 || pxH < 14) {
      setSelection(null);
      setPdfError(
        'Selezione troppo piccola: tieni premuto e trascina un riquadro intorno al QR Code.'
      );
      return;
    }

    setSelection(finalRect);
    await extractSelectionFromCanvas(finalRect);
  };

  const goToPage = (targetPage: number) => {
    if (numPages <= 0) return;
    const clamped = Math.min(numPages, Math.max(1, targetPage));
    detectEpochRef.current += 1;
    manualSelectionRef.current = false;
    setDetectingQr(false);
    setPageNumber(clamped);
    setPageInput(String(clamped));
    setSelection(null);
    setPreview(null);
  };

  const handlePdfInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    onCachePdfFile(file);
    registerPdfFile(file);
  };

  const activePreviewUrl = preview
    ? preview.useRegenerated && preview.regeneratedDataUrl
      ? preview.regeneratedDataUrl
      : preview.croppedDataUrl
    : null;

  const handleSaveQrToMember = async () => {
    if (!activePreviewUrl || saving) return;
    setPdfError(null);

    let libroSociUpdate: Partial<
      Pick<
        Socio,
        | 'numeroProgressivo'
        | 'dataAmmissione'
        | 'categoriaSocio'
        | 'numeroTessera'
        | 'estremiDelibera'
      >
    > = {};

    if (enrollInLibroSoci) {
      const parsedProg = Number(numeroProgressivoInput.trim());
      if (
        !numeroProgressivoInput.trim() ||
        !Number.isInteger(parsedProg) ||
        parsedProg < 1 ||
        parsedProg > 1000000
      ) {
        setPdfError(
          'Inserisci un numero progressivo valido (intero compreso tra 1 e 1.000.000) per il Libro Soci.'
        );
        return;
      }

      const cleanDataAmm = dataAmmissioneInput.trim().slice(0, 20);
      if (!cleanDataAmm) {
        setPdfError('Inserisci la data di ammissione per il Libro Soci.');
        return;
      }

      const cleanCat = (categoriaSocioInput.trim() || 'Ordinario').slice(0, 40);
      const cleanTessera = numeroTesseraInput.trim().slice(0, 40);
      if (!isIssuedAcsiCardNumber(cleanTessera)) {
        setPdfError(
          'Per inserire il socio nel Libro Soci è necessario un N. Tessera ACSI nel formato lettera + numero (es. C3048449 o V12592938).'
        );
        return;
      }
      const cleanDelibera = estremiDeliberaInput.trim().slice(0, 120);

      libroSociUpdate = {
        numeroProgressivo: parsedProg,
        dataAmmissione: cleanDataAmm,
        categoriaSocio: cleanCat,
        numeroTessera: cleanTessera,
        estremiDelibera: cleanDelibera,
      };
    }

    setSaving(true);
    try {
      const qrTextTrimmed = (preview?.decodedText || '').trim().slice(0, 1000);
      const updatedFields = {
        tesseraQrImage: activePreviewUrl,
        tesseraQrText: qrTextTrimmed,
        tesseraFatta: true,
        tesseraInBozza: false,
        ...libroSociUpdate,
      };

      try {
        await updateDoc(doc(db, 'soci', socio.id), {
          ...updatedFields,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `soci/${socio.id}`);
      }

      onUpdated(updatedFields);
      onNotify(
        enrollInLibroSoci && typeof libroSociUpdate.numeroProgressivo === 'number'
          ? `QR Code salvato e ${socio.cognome} ${socio.nome} ${
              hasExistingProgressivo ? 'aggiornato nel' : 'aggiunto al'
            } Libro Soci (#${libroSociUpdate.numeroProgressivo}).`
          : `QR Code aggiornato sulla tessera di ${socio.cognome} ${socio.nome}.`
      );
      onClose();
    } catch (err) {
      setPdfError(
        err instanceof Error
          ? err.message
          : 'Errore durante il salvataggio del QR Code sulla tessera.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleClearQrFromMember = async () => {
    if (saving || !socio.tesseraQrImage) return;
    setPdfError(null);
    setSaving(true);
    try {
      try {
        await updateDoc(doc(db, 'soci', socio.id), {
          tesseraQrImage: '',
          tesseraQrText: '',
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `soci/${socio.id}`);
      }
      onUpdated({
        tesseraQrImage: '',
        tesseraQrText: '',
      });
      onNotify(`QR Code rimosso dalla tessera di ${socio.cognome} ${socio.nome}.`);
      onClose();
    } catch (err) {
      setPdfError(
        err instanceof Error
          ? err.message
          : 'Errore durante la rimozione del QR Code.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-3 sm:p-4"
    >
      <div className="max-w-4xl w-full bg-[#171a21] border border-[#272b36] rounded-xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-[#272b36] flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-zinc-100">
              Aggiorna QR Code Tessera da PDF
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              {socio.cognome} {socio.nome} ·{' '}
              <span className="font-mono text-zinc-300">{socio.cf}</span>
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Chiudi finestra QR PDF"
            className="text-zinc-400 hover:text-white p-1 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto flex-1 p-4 sm:p-5 space-y-3">
          {/* Current assigned QR status */}
          <div className="bg-[#0e1015] border border-[#272b36] rounded-lg px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              {socio.tesseraQrImage ? (
                <img
                  src={socio.tesseraQrImage}
                  alt={`QR Code attuale ${socio.cognome} ${socio.nome}`}
                  className="w-9 h-9 rounded bg-white p-0.5 object-contain shrink-0"
                />
              ) : (
                <div className="w-9 h-9 rounded bg-[#171a21] border border-[#272b36] flex items-center justify-center shrink-0">
                  <QrCode className="w-4 h-4 text-zinc-500" />
                </div>
              )}
              <div className="min-w-0">
                <div className="text-xs font-medium text-zinc-200 flex items-center gap-1.5">
                  {socio.tesseraQrImage ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span>QR Code attualmente assegnato alla tessera</span>
                    </>
                  ) : (
                    <span>Nessun QR Code ancora assegnato alla tessera</span>
                  )}
                </div>
                <p className="text-[11px] text-zinc-400 truncate">
                  {socio.tesseraQrText
                    ? `Contenuto: ${socio.tesseraQrText}`
                    : 'Carica il PDF, trascina un riquadro intorno al QR Code e salva.'}
                </p>
              </div>
            </div>

            {socio.tesseraQrImage && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleClearQrFromMember()}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-300 hover:text-red-200 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 rounded-md transition-colors cursor-pointer shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Rimuovi QR
              </button>
            )}
          </div>

          {/* PDF Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 bg-[#13161c] border border-[#272b36] rounded-lg p-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={loadingPdf || capturingScreen}
                onClick={() => pdfInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap"
              >
                <FileUp className="w-3.5 h-3.5" />
                {pdfFileName ? 'Cambia file PDF' : 'Seleziona file PDF'}
              </button>
              <input
                ref={pdfInputRef}
                type="file"
                accept="application/pdf,.pdf"
                onChange={handlePdfInputChange}
                className="hidden"
              />
              <button
                type="button"
                disabled={capturingScreen}
                onClick={() => imageInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap"
              >
                <ImageUp className="w-3.5 h-3.5 text-amber-400" />
                Carica immagine
              </button>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                onChange={handleImageInputChange}
                className="hidden"
              />
              {pdfFileName && (
                <span className="text-xs text-zinc-300 truncate max-w-[180px] sm:max-w-[230px]">
                  {pdfFileName}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {pdfBlobUrl && (
                <div className="inline-flex items-center bg-[#0e1015] border border-[#2d3240] rounded-md p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => handleSwitchViewMode('reader')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded transition-colors cursor-pointer whitespace-nowrap ${
                      viewMode === 'reader'
                        ? 'bg-amber-500 text-zinc-950 font-semibold'
                        : 'text-zinc-300 hover:text-white'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    Lettore PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchViewMode('canvas')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded transition-colors cursor-pointer whitespace-nowrap ${
                      viewMode === 'canvas'
                        ? 'bg-amber-500 text-zinc-950 font-semibold'
                        : 'text-zinc-300 hover:text-white'
                    }`}
                  >
                    <Crop className="w-3.5 h-3.5" />
                    Ritaglio diretto
                  </button>
                </div>
              )}

              {viewMode === 'canvas' && numPages > 0 && (
                <div className="inline-flex items-center gap-1 bg-[#0e1015] border border-[#2d3240] rounded-md px-1.5 py-1">
                  <button
                    type="button"
                    disabled={pageNumber <= 1 || renderingPage}
                    onClick={() => goToPage(pageNumber - 1)}
                    aria-label="Pagina precedente"
                    className="p-1 text-zinc-300 hover:text-white disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const parsed = Number(pageInput);
                      if (Number.isInteger(parsed)) {
                        goToPage(parsed);
                      } else {
                        setPageInput(String(pageNumber));
                      }
                    }}
                    className="inline-flex items-center gap-1 text-xs text-zinc-300 tabular-nums"
                  >
                    <span>Pag.</span>
                    <input
                      type="number"
                      min={1}
                      max={numPages}
                      value={pageInput}
                      onChange={(e) => setPageInput(e.target.value)}
                      onBlur={() => {
                        const parsed = Number(pageInput);
                        if (Number.isInteger(parsed)) {
                          goToPage(parsed);
                        } else {
                          setPageInput(String(pageNumber));
                        }
                      }}
                      aria-label="Numero pagina PDF"
                      className="w-12 px-1.5 py-0.5 bg-[#171a21] border border-[#2d3240] rounded text-center font-mono text-zinc-100 focus:outline-none focus:border-amber-500"
                    />
                    <span className="text-zinc-400">/ {numPages}</span>
                  </form>
                  <button
                    type="button"
                    disabled={pageNumber >= numPages || renderingPage}
                    onClick={() => goToPage(pageNumber + 1)}
                    aria-label="Pagina successiva"
                    className="p-1 text-zinc-300 hover:text-white disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}

              {((viewMode === 'canvas' && numPages > 0) ||
                (viewMode === 'crop' && capturedImageSrc)) && (
                <>
                  <div className="inline-flex items-center gap-1 bg-[#0e1015] border border-[#2d3240] rounded-md px-1.5 py-1 text-xs">
                    <button
                      type="button"
                      disabled={zoom <= 0.75}
                      onClick={() => setZoom((z) => Math.max(0.75, z - 0.25))}
                      title="Riduci zoom"
                      className="p-1 text-zinc-300 hover:text-white disabled:opacity-40 cursor-pointer"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <span className="px-1 font-mono text-zinc-300 tabular-nums">
                      {Math.round(zoom * 100)}%
                    </span>
                    <button
                      type="button"
                      disabled={zoom >= 2.5}
                      onClick={() => setZoom((z) => Math.min(2.5, z + 0.25))}
                      title="Aumenta zoom"
                      className="p-1 text-zinc-300 hover:text-white disabled:opacity-40 cursor-pointer"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={renderingPage || detectingQr}
                    onClick={() => void handleAutoDetectOnPage()}
                    className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-60 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer disabled:cursor-wait whitespace-nowrap"
                  >
                    {detectingQr ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                    ) : (
                      <ScanSearch className="w-3.5 h-3.5 text-amber-400" />
                    )}
                    {detectingQr ? 'Ricerca QR...' : 'Rileva QR'}
                  </button>
                </>
              )}
            </div>
          </div>

          {readerNotice && (
            <div className="bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs rounded-lg px-3.5 py-2.5">
              {readerNotice}
            </div>
          )}

          {pdfError && (
            <div
              role="alert"
              className="bg-red-500/10 border border-red-500/30 text-red-300 text-xs rounded-lg px-3.5 py-2.5"
            >
              {pdfError}
            </div>
          )}

          {/* Workspace: Native PDF Reader / Interactive Crop + Preview */}
          {loadingPdf && viewMode === 'canvas' ? (
            <div className="py-14 flex flex-col items-center justify-center gap-2 text-xs text-zinc-400 bg-[#0e1015] border border-[#272b36] rounded-lg">
              <Loader2 className="w-6 h-6 animate-spin text-amber-400" />
              <span>Caricamento PDF in corso...</span>
            </div>
          ) : !pdfBlobUrl && !capturedImageSrc ? (
            <div className="py-12 px-4 text-center space-y-2.5 bg-[#0e1015] border border-dashed border-[#2d3240] rounded-lg">
              <FileUp className="w-7 h-7 text-zinc-500 mx-auto" />
              <p className="text-sm text-zinc-200 font-medium">
                Seleziona un documento PDF per aprirlo e scegliere il QR Code
              </p>
              <p className="text-xs text-zinc-400 max-w-lg mx-auto">
                Puoi aprire il PDF direttamente nel Lettore PDF del browser e
                selezionare il QR Code, oppure incollare uno screenshot (Ctrl+V) o
                caricare un&apos;immagine.
              </p>
            </div>
          ) : viewMode === 'canvas' && numPages === 0 ? (
            <div className="py-12 px-4 text-center space-y-3 bg-[#0e1015] border border-dashed border-[#2d3240] rounded-lg">
              <FileText className="w-7 h-7 text-zinc-500 mx-auto" />
              <p className="text-sm text-zinc-200 font-medium">
                Impossibile visualizzare questo PDF in modalità diretta
              </p>
              {pdfBlobUrl && (
                <button
                  type="button"
                  onClick={() => handleSwitchViewMode('reader')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold rounded-md transition-colors cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  Apri con Lettore PDF
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-[1fr_250px] gap-4 items-start">
              {viewMode === 'reader' && pdfBlobUrl ? (
                /* Native Browser PDF Reader */
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-[#0e1015] border border-[#272b36] rounded-lg p-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={capturingScreen}
                        onClick={() => void handleCaptureFromReader()}
                        className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-zinc-950 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap"
                      >
                        {capturingScreen ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Camera className="w-3.5 h-3.5" />
                        )}
                        {capturingScreen
                          ? 'Acquisizione...'
                          : 'Cattura e seleziona QR'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handlePasteFromClipboardButton()}
                        className="inline-flex items-center gap-1.5 min-h-[36px] px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 border border-[#2d3240] text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <ClipboardPaste className="w-3.5 h-3.5 text-amber-400" />
                        Incolla (Ctrl+V)
                      </button>
                    </div>
                    <a
                      href={pdfBlobUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-amber-400 hover:text-amber-300 px-2 py-1 whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Apri in nuova scheda
                    </a>
                  </div>

                  <div className="bg-[#0e1015] border border-[#272b36] rounded-lg overflow-hidden">
                    <iframe
                      key={pdfBlobUrl}
                      src={pdfBlobUrl}
                      title={pdfFileName || 'Lettore PDF'}
                      className="w-full h-[52vh] min-h-[320px] bg-white border-0 block"
                    />
                  </div>
                  <p className="text-[11px] text-zinc-400">
                    Inquadra il QR Code nel Lettore PDF e premi{' '}
                    <span className="text-zinc-200 font-medium">
                      Cattura e seleziona QR
                    </span>{' '}
                    per trascinare il riquadro sopra il QR Code (oppure ritaglialo
                    con Strumento di cattura / Stamp e premi{' '}
                    <span className="text-zinc-200 font-mono">Ctrl+V</span>).
                  </p>
                </div>
              ) : (
                /* Interactive PDF / Screenshot Crop Canvas */
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                    <span className="inline-flex items-center gap-1.5">
                      <Crop className="w-3.5 h-3.5 text-amber-400" />
                      Trascina un riquadro sopra il QR Code nell&apos;immagine
                    </span>
                  <div className="flex items-center gap-2">
                    {viewMode === 'crop' && pdfBlobUrl && (
                      <button
                        type="button"
                        onClick={() => handleSwitchViewMode('reader')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-[#2d3240] rounded text-[11px] font-medium cursor-pointer"
                      >
                        <FileText className="w-3 h-3 text-amber-400" />
                        Torna al Lettore PDF
                      </button>
                    )}
                    {(renderingPage || detectingQr) && (
                      <span className="inline-flex items-center gap-1 text-amber-400">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        {renderingPage ? 'Rendering...' : 'Ricerca QR...'}
                      </span>
                    )}
                  </div>
                </div>

                <div className="bg-[#0e1015] border border-[#272b36] rounded-lg p-3 overflow-auto min-h-[260px] max-h-[58vh] flex justify-center items-start">
                  <div
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={(e) => void handlePointerUp(e)}
                    style={
                      viewMode === 'crop' && zoom > 1
                        ? { width: `${Math.round(zoom * 100)}%` }
                        : undefined
                    }
                    className={`relative inline-block touch-none select-none cursor-crosshair shrink-0 ${
                      zoom <= 1 ? 'max-w-full' : ''
                    }`}
                  >
                    <canvas
                      ref={pageCanvasRef}
                      className={`block h-auto rounded shadow-sm bg-white ${
                        viewMode === 'crop' && zoom > 1 ? 'w-full' : 'max-w-full'
                      }`}
                    />
                    {selection && selection.w > 0 && selection.h > 0 && (
                      <div
                        style={{
                          left: `${selection.x * 100}%`,
                          top: `${selection.y * 100}%`,
                          width: `${selection.w * 100}%`,
                          height: `${selection.h * 100}%`,
                        }}
                        className="absolute border-2 border-amber-400 bg-amber-400/20 pointer-events-none"
                      />
                    )}
                  </div>
                </div>
              </div>
              )}

              {/* Selected QR Preview */}
              <div className="bg-[#0e1015] border border-[#272b36] rounded-lg p-4 space-y-3">
                <div className="text-xs font-semibold text-zinc-200">
                  Anteprima QR selezionato
                </div>

                {activePreviewUrl ? (
                  <div className="space-y-3">
                    <div className="bg-white rounded-lg p-3 flex items-center justify-center">
                      <img
                        src={activePreviewUrl}
                        alt="Anteprima QR Code selezionato"
                        className="w-40 h-40 object-contain"
                      />
                    </div>

                    {preview?.decodedText ? (
                      <div className="space-y-1.5 text-xs">
                        <div className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          <span>QR Code riconosciuto</span>
                        </div>
                        <div className="font-mono text-[11px] text-zinc-300 bg-[#171a21] border border-[#272b36] rounded px-2 py-1.5 break-all max-h-20 overflow-y-auto">
                          {preview.decodedText}
                        </div>
                        {preview.regeneratedDataUrl && (
                          <label className="inline-flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer pt-1">
                            <input
                              type="checkbox"
                              checked={preview.useRegenerated}
                              onChange={(e) =>
                                setPreview((prev) =>
                                  prev
                                    ? { ...prev, useRegenerated: e.target.checked }
                                    : null
                                )
                              }
                              className="accent-amber-500 w-3.5 h-3.5"
                            />
                            Ricostruisci QR ad alta nitidezza
                          </label>
                        )}
                      </div>
                    ) : (
                      <p className="text-[11px] text-zinc-400 leading-relaxed">
                        Ritaglio immagine acquisito dalla pagina PDF (verrà salvato
                        così com&apos;è sulla tessera).
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="py-10 text-center space-y-2 text-xs text-zinc-500">
                    {detectingQr ? (
                      <>
                        <Loader2 className="w-7 h-7 mx-auto animate-spin text-amber-400" />
                        <p className="text-zinc-300">
                          Ricerca automatica del QR Code in corso...
                        </p>
                      </>
                    ) : (
                      <>
                        <QrCode className="w-8 h-8 mx-auto text-zinc-600" />
                        <p>
                          Nessuna selezione ancora effettuata su questa pagina.
                        </p>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Auto-enrollment into Libro Soci APS */}
          <div className="bg-[#0e1015] border border-[#272b36] rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2.5 text-xs sm:text-sm font-semibold text-zinc-100 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enrollInLibroSoci}
                  onChange={(e) => setEnrollInLibroSoci(e.target.checked)}
                  className="accent-amber-500 w-4 h-4 cursor-pointer"
                />
                <BookOpen className="w-4 h-4 text-amber-400 shrink-0" />
                <span>
                  {hasExistingProgressivo
                    ? 'Aggiorna iscrizione nel Libro Soci APS al salvataggio del QR'
                    : 'Aggiungi automaticamente al Libro Soci APS al salvataggio del QR'}
                </span>
              </label>
              <span className="text-[11px] font-mono text-zinc-400">
                {hasExistingProgressivo
                  ? `Già iscritto (#${socio.numeroProgressivo})`
                  : loadingGlobalMax
                  ? 'Calcolo progressivo...'
                  : `Prossimo #${numeroProgressivoInput}`}
              </span>
            </div>

            {enrollInLibroSoci && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 pt-1">
                <div>
                  <label
                    htmlFor="qrModalProgressivo"
                    className="block text-[11px] font-medium text-zinc-400 mb-1"
                  >
                    N. Progressivo *
                  </label>
                  <input
                    id="qrModalProgressivo"
                    type="number"
                    min={1}
                    max={1000000}
                    value={numeroProgressivoInput}
                    onChange={(e) => {
                      progEditedRef.current = true;
                      setNumeroProgressivoInput(e.target.value);
                    }}
                    className="w-full px-2.5 py-1.5 bg-[#171a21] border border-[#2d3240] rounded-md text-xs font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-amber-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="qrModalDataAmmissione"
                    className="block text-[11px] font-medium text-zinc-400 mb-1"
                  >
                    Data ammissione *
                  </label>
                  <input
                    id="qrModalDataAmmissione"
                    type="text"
                    maxLength={20}
                    value={dataAmmissioneInput}
                    onChange={(e) => setDataAmmissioneInput(e.target.value)}
                    placeholder="01/12/2026"
                    className="w-full px-2.5 py-1.5 bg-[#171a21] border border-[#2d3240] rounded-md text-xs font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-amber-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="qrModalCategoria"
                    className="block text-[11px] font-medium text-zinc-400 mb-1"
                  >
                    Categoria socio
                  </label>
                  <select
                    id="qrModalCategoria"
                    value={categoriaSocioInput}
                    onChange={(e) => setCategoriaSocioInput(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-[#171a21] border border-[#2d3240] rounded-md text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
                  >
                    {CATEGORIE_SOCIO.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="qrModalNumeroTessera"
                    className="block text-[11px] font-medium text-zinc-400 mb-1"
                  >
                    N. Tessera ACSI *
                  </label>
                  <input
                    id="qrModalNumeroTessera"
                    type="text"
                    maxLength={40}
                    value={numeroTesseraInput}
                    onChange={(e) => setNumeroTesseraInput(e.target.value)}
                    placeholder="es. C3048449"
                    className="w-full px-2.5 py-1.5 bg-[#171a21] border border-[#2d3240] rounded-md text-xs font-mono text-zinc-100 focus:outline-none focus:border-amber-500"
                  />
                </div>
                <div>
                  <label
                    htmlFor="qrModalEstremiDelibera"
                    className="block text-[11px] font-medium text-zinc-400 mb-1"
                  >
                    Estremi delibera
                  </label>
                  <input
                    id="qrModalEstremiDelibera"
                    type="text"
                    maxLength={120}
                    value={estremiDeliberaInput}
                    onChange={(e) => setEstremiDeliberaInput(e.target.value)}
                    placeholder="Verbale CD..."
                    className="w-full px-2.5 py-1.5 bg-[#171a21] border border-[#2d3240] rounded-md text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
                  />
                </div>
                {!isIssuedAcsiCardNumber(numeroTesseraInput) && (
                  <p className="sm:col-span-2 lg:col-span-5 text-[11px] text-amber-300">
                    Per l&apos;iscrizione nel Libro Soci inserisci il codice tessera ACSI emesso nel formato lettera + numero (es. C3048449 o V12592938), oppure deseleziona la casella sopra per salvare solo il QR.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 py-4 border-t border-[#272b36] flex flex-wrap items-center justify-end gap-2.5 bg-[#13161c]">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-sm font-medium rounded-lg transition-colors cursor-pointer"
          >
            Chiudi
          </button>
          <button
            type="button"
            disabled={!activePreviewUrl || saving}
            onClick={() => void handleSaveQrToMember()}
            className="inline-flex items-center gap-2 px-4 py-2 bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-700 disabled:text-zinc-400 text-zinc-950 text-sm font-semibold rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            {saving ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <CheckCircle2 className="w-4 h-4" />
            )}
            {enrollInLibroSoci
              ? hasExistingProgressivo
                ? 'Salva QR e Aggiorna Libro Soci'
                : 'Salva QR e Aggiungi al Libro Soci'
              : 'Salva QR sulla tessera'}
          </button>
        </div>
      </div>
    </div>
  );
}
