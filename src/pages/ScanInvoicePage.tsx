import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  Crop,
  FileSpreadsheet,
  Flashlight,
  Lock,
  Plus,
  RotateCw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { db } from '@/db/dexie';
import { useAppStore } from '@/stores/appStore';
import { EphemeralImageSession, sanitizeErrorMessage } from '@/lib/privacy/ephemeralImage';
import {
  decodeImageFileToCanvas,
  renderPdfToCanvases,
  rotateCanvasBy90,
} from '@/engines/cv/exifAndDecoder';
import {
  getDefaultFullQuad,
  runDocumentPreprocessing,
  type DocumentQuad,
  type PreprocessedDocumentResult,
} from '@/engines/cv/preprocessingPipeline';
import type { PreprocessingVariantName } from '@/engines/cv/qualityAssessment';
import { TesseractOcrEngine } from '@/engines/ocr/tesseractEngine';
import { runAdaptiveMultiPassOcr, type MultiPassProgress } from '@/engines/ocr/multiPassPipeline';
import {
  checkGeminiServerAvailability,
  extractInvoicesWithGemini,
  GeminiNotConfiguredError,
  getStoredGeminiDetailPreset,
  getStoredGeminiModel,
  getStoredOcrEngineMode,
  setStoredGeminiDetailPreset,
  setStoredOcrEngineMode,
  type GeminiDetailPreset,
  type OcrEngineMode,
} from '@/engines/ocr/geminiEngine';
import type { GeminiTokenUsage } from '@/engines/ocr/geminiProtocol.mjs';
import type {
  ExtractedInvoiceHeader,
  ExtractedInvoiceItem,
} from '@/engines/parser/invoiceFieldExtractor';
import { findSupplierTemplate } from '@/engines/parser/supplierTemplateEngine';
import {
  validateInvoiceFinancials,
  type OcrCorrectionCandidate,
} from '@/engines/finance/financialValidator';
import {
  matchExtractedProduct,
  type ProductMatchResult,
} from '@/engines/matching/productMatcher';
import type { ReconstructedDocumentLayout } from '@/engines/parser/layoutReconstructor';
import { exportStandaloneInvoiceToExcel } from '@/services/excelService';
import { approvePurchaseInvoiceTransaction } from '@/services/inventoryService';
import type { Product } from '@/types/domain';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SelectNative } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Checkbox } from '@/components/ui/checkbox';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from 'sonner';

interface EditableRow extends ExtractedInvoiceItem {
  rowKey: string;
  selected: boolean;
  matchedProductId: string | null;
  conversionFactor: number;
  baseUnit: string;
  sellingPrice: number | null;
}

export function ScanInvoicePage() {
  const { activeBusinessId, activeStoreId, entitlement } = useAppStore();

  // Ephemeral in-memory image session (disposed via try/finally on finish/cancel/unmount)
  const sessionRef = useRef<EphemeralImageSession | null>(null);
  const ocrEngineRef = useRef<TesseractOcrEngine | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);

  const [stage, setStage] = useState<'capture' | 'adjust' | 'processing' | 'verify'>('capture');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStreamVersion, setCameraStreamVersion] = useState(0);
  const [torchOn, setTorchOn] = useState(false);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');

  // Multi-page temporary canvases in memory ONLY
  const [pageCanvases, setPageCanvases] = useState<HTMLCanvasElement[]>([]);
  const [activePageIndex, setActivePageIndex] = useState(0);
  const [rotationSteps, setRotationSteps] = useState(0);
  const [cropMarginPct, setCropMarginPct] = useState(2);
  const [preprocessed, setPreprocessed] = useState<PreprocessedDocumentResult | null>(null);
  const [previewVariant, setPreviewVariant] = useState<'original' | PreprocessingVariantName>(
    'enhancedGray',
  );
  const [ocrLanguage, setOcrLanguage] = useState<'eng' | 'hin' | 'eng+hin'>('eng+hin');
  const [ocrEngineMode, setOcrEngineMode] = useState<OcrEngineMode>(() => getStoredOcrEngineMode());
  const [geminiDetail, setGeminiDetail] = useState<GeminiDetailPreset>(() =>
    getStoredGeminiDetailPreset(),
  );
  const [serverGeminiAvailable, setServerGeminiAvailable] = useState(false);
  const [lastTokenUsage, setLastTokenUsage] = useState<GeminiTokenUsage | null>(null);
  const [lastEngineUsed, setLastEngineUsed] = useState<string>('tesseract-wasm');
  const [ocrProgress, setOcrProgress] = useState<MultiPassProgress>({
    pass: 1,
    message: 'Initializing OCR...',
    progress: 0,
  });

  // Verification workspace state (structured data only, zero images)
  const [header, setHeader] = useState<ExtractedInvoiceHeader | null>(null);
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [matchMap, setMatchMap] = useState<Record<number, ProductMatchResult>>({});
  const [layoutMeta, setLayoutMeta] = useState<ReconstructedDocumentLayout | null>(null);
  const [focusedRowIndex, setFocusedRowIndex] = useState<number | null>(null);
  const [amountPaid, setAmountPaid] = useState(0);
  const [taxInclusiveMode, setTaxInclusiveMode] = useState(false);
  const [catalogProducts, setCatalogProducts] = useState<Product[]>([]);
  const [mobileTab, setMobileTab] = useState<'editor' | 'preview'>('editor');
  const [approving, setApproving] = useState(false);

  const stopCamera = useCallback(() => {
    if (cameraStreamRef.current) {
      for (const track of cameraStreamRef.current.getTracks()) {
        track.stop();
      }
      cameraStreamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    setTorchOn(false);
  }, []);

  // Attach MediaStream only after React mounts <video ref={videoRef} /> when cameraActive is true
  useEffect(() => {
    if (!cameraActive) return;
    const video = videoRef.current;
    const stream = cameraStreamRef.current;
    if (!video || !stream) return;

    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    video.muted = true;
    video.playsInline = true;
    void video.play().catch(() => {
      // Safari / mobile browsers may resume on loadedmetadata handler
    });
  }, [cameraActive, cameraStreamVersion]);

  /**
   * Deterministic cleanup of all temporary image objects, Object URLs, ImageBitmaps,
   * OpenCV Mats, canvas backing pixels, and OCR workers.
   */
  const cleanupEphemeralImages = useCallback(async () => {
    stopCamera();
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;

    if (ocrEngineRef.current) {
      try {
        await ocrEngineRef.current.terminate();
      } catch {
        // ignore termination errors
      }
      ocrEngineRef.current = null;
    }

    if (sessionRef.current) {
      await sessionRef.current.dispose();
      sessionRef.current = null;
    }

    if (previewCanvasRef.current) {
      const ctx = previewCanvasRef.current.getContext('2d');
      ctx?.clearRect(0, 0, previewCanvasRef.current.width, previewCanvasRef.current.height);
      previewCanvasRef.current.width = 0;
      previewCanvasRef.current.height = 0;
    }

    setPageCanvases([]);
    setPreprocessed(null);
  }, [stopCamera]);

  // Guaranteed unmount & inactivity timeout cleanup
  useEffect(() => {
    const timer = setTimeout(() => {
      if (sessionRef.current) {
        void cleanupEphemeralImages();
      }
    }, 15 * 60 * 1000);

    return () => {
      clearTimeout(timer);
      void cleanupEphemeralImages();
    };
  }, [cleanupEphemeralImages]);

  useEffect(() => {
    void checkGeminiServerAvailability().then(setServerGeminiAvailable);
  }, []);

  useEffect(() => {
    if (!activeBusinessId) return;
    void db.products
      .where('business_id')
      .equals(activeBusinessId)
      .filter((p) => p.is_active)
      .toArray()
      .then(setCatalogProducts);
  }, [activeBusinessId]);

  const getOrCreateSession = () => {
    if (!sessionRef.current || sessionRef.current.isDisposed) {
      sessionRef.current = new EphemeralImageSession();
    }
    return sessionRef.current;
  };

  // Draw active temporary preview canvas + optional bounding box highlight
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    let src: HTMLCanvasElement | null = null;
    if (stage === 'adjust' && pageCanvases[activePageIndex]) {
      src = pageCanvases[activePageIndex];
    } else if (preprocessed) {
      src =
        previewVariant === 'original'
          ? preprocessed.correctedCanvas
          : preprocessed.variants[previewVariant];
    }
    if (!src || src.width === 0 || src.height === 0) return;

    canvas.width = src.width;
    canvas.height = src.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(src, 0, 0);

    if (focusedRowIndex !== null) {
      const row = rows.find((r) => r.rowIndex === focusedRowIndex);
      if (row && row.bbox && row.bbox.x1 > row.bbox.x0) {
        ctx.save();
        ctx.strokeStyle = '#D97706';
        ctx.lineWidth = Math.max(3, Math.round(canvas.width / 300));
        ctx.fillStyle = 'rgba(217, 119, 6, 0.16)';
        const bx = Math.max(0, row.bbox.x0 - 8);
        const by = Math.max(0, row.bbox.y0 - 6);
        const bw = row.bbox.x1 - row.bbox.x0 + 16;
        const bh = row.bbox.y1 - row.bbox.y0 + 12;
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeRect(bx, by, bw, bh);
        ctx.restore();
      }
    }
  }, [stage, pageCanvases, activePageIndex, preprocessed, previewVariant, focusedRowIndex, rows]);

  async function startCamera() {
    try {
      if (cameraStreamRef.current) {
        for (const track of cameraStreamRef.current.getTracks()) {
          track.stop();
        }
        cameraStreamRef.current = null;
      }

      const constraints: MediaStreamConstraints = {
        video: selectedCameraId
          ? { deviceId: { exact: selectedCameraId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
          : { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      cameraStreamRef.current = stream;
      setCameraActive(true);
      setCameraStreamVersion((v) => v + 1);

      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((d) => d.kind === 'videoinput');
      setCameras(videoInputs);
    } catch (err) {
      stopCamera();
      toast.error(
        `Camera access denied or unavailable (${sanitizeErrorMessage(err)}). You can upload an image or PDF instead.`,
      );
    }
  }

  async function toggleTorch() {
    const track = cameraStreamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      const next = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      toast.error('Flashlight control is not supported on this device.');
    }
  }

  async function captureCameraFrame() {
    if (!videoRef.current) return;
    const video = videoRef.current;
    if (video.videoWidth === 0 || video.videoHeight === 0) {
      toast.info('Camera preview is still warming up. Wait a moment and tap Capture again.');
      return;
    }
    const session = getOrCreateSession();
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    session.registerCanvas(canvas);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    stopCamera();
    setPageCanvases((prev) => [...prev, canvas]);
    setActivePageIndex(pageCanvases.length);
    setStage('adjust');
  }

  async function handleFilesSelected(files: FileList | File[]) {
    const list = Array.from(files);
    if (list.length === 0) return;

    const session = getOrCreateSession();
    const loaded: HTMLCanvasElement[] = [];

    try {
      for (const file of list) {
        if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
          const pdfPages = await renderPdfToCanvases(file, session, 6);
          loaded.push(...pdfPages);
        } else if (
          ['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
          /\.(jpe?g|png|webp)$/i.test(file.name)
        ) {
          const c = await decodeImageFileToCanvas(file, session, 2200);
          loaded.push(c);
        } else {
          toast.error(`Unsupported file type: ${file.name}. Use JPEG, PNG, WebP, or PDF.`);
        }
      }

      if (loaded.length > 0) {
        setPageCanvases((prev) => [...prev, ...loaded]);
        setActivePageIndex(0);
        setRotationSteps(0);
        setStage('adjust');
      }
    } catch (err) {
      toast.error(`Failed to decode document: ${sanitizeErrorMessage(err)}`);
    }
  }

  const shouldUseGemini = ocrEngineMode === 'gemini' || (ocrEngineMode === 'auto' && serverGeminiAvailable);

  async function runPreprocessingAndOcr() {
    if (pageCanvases.length === 0 || !activeBusinessId) return;
    const session = getOrCreateSession();
    const abort = new AbortController();
    abortControllerRef.current = abort;

    setStage('processing');
    setOcrProgress({ pass: 1, message: 'Preprocessing & checking image quality...', progress: 0.1 });

    try {
      const [products, barcodes, aliases, supplierMappings] = await Promise.all([
        db.products.where('business_id').equals(activeBusinessId).toArray(),
        db.product_barcodes.where('business_id').equals(activeBusinessId).toArray(),
        db.product_aliases.where('business_id').equals(activeBusinessId).toArray(),
        db.supplier_product_mappings.where('business_id').equals(activeBusinessId).toArray(),
      ]);

      const aggregatedItems: EditableRow[] = [];
      let firstHeader: ExtractedInvoiceHeader | null = null;
      let firstPreprocessed: PreprocessedDocumentResult | null = null;
      let firstLayout: ReconstructedDocumentLayout | null = null;
      const matchesAcc: Record<number, ProductMatchResult> = {};
      const preprocessedPages: PreprocessedDocumentResult[] = [];

      for (let pIdx = 0; pIdx < pageCanvases.length; pIdx++) {
        if (abort.signal.aborted) throw new Error('OCR_CANCELLED');
        const rawCanvas = pageCanvases[pIdx];
        const rotated = rotateCanvasBy90(rawCanvas, rotationSteps, session);
        const m = cropMarginPct / 100;
        const manualQuad: DocumentQuad | null =
          cropMarginPct > 0
            ? {
                topLeft: { x: m, y: m },
                topRight: { x: 1 - m, y: m },
                bottomRight: { x: 1 - m, y: 1 - m },
                bottomLeft: { x: m, y: 1 - m },
                detectedAutomatically: false,
              }
            : getDefaultFullQuad();

        const prep = await runDocumentPreprocessing(rotated, session, manualQuad);
        preprocessedPages.push(prep);
        if (pIdx === 0) {
          firstPreprocessed = prep;
          setPreprocessed(prep);
          setPreviewVariant(prep.recommendedVariant);
        }
      }

      const catalogCtx = { products, barcodes, aliases, supplierMappings };
      let extractedViaGemini = false;
      let geminiAvailableNow = serverGeminiAvailable;
      if (ocrEngineMode !== 'local' && !geminiAvailableNow) {
        geminiAvailableNow = await checkGeminiServerAvailability();
        setServerGeminiAvailable(geminiAvailableNow);
      }
      const useGeminiNow =
        ocrEngineMode === 'gemini' || (ocrEngineMode === 'auto' && geminiAvailableNow);

      if (useGeminiNow) {
        try {
          setOcrProgress({
            pass: 1,
            message: `Compressing image (${geminiDetail === 'eco' ? '~516 img tokens' : 'high detail'}) & extracting with Gemini...`,
            progress: 0.4,
          });

          const model = getStoredGeminiModel();
          let tokenTotals: GeminiTokenUsage = {
            promptTokens: 0,
            outputTokens: 0,
            thoughtTokens: 0,
            totalTokens: 0,
            estimatedImageTokens: 0,
          };
          let detectedTaxInclusive = false;

          for (let start = 0; start < preprocessedPages.length; start += 4) {
            const batch = preprocessedPages.slice(start, start + 4);
            const gRes = await extractInvoicesWithGemini({
              preprocessedPages: batch,
              catalog: catalogCtx,
              session,
              languageHint: ocrLanguage,
              model,
              detail: geminiDetail,
              abortSignal: abort.signal,
            });

            if (!firstHeader) {
              firstHeader = gRes.extraction.header;
              detectedTaxInclusive = gRes.suggestedTaxInclusive;
            } else {
              const prevHeader = firstHeader as ExtractedInvoiceHeader;
              firstHeader = {
                ...prevHeader,
                grandTotal: prevHeader.grandTotal ?? gRes.extraction.header.grandTotal,
                cgst: prevHeader.cgst ?? gRes.extraction.header.cgst,
                sgst: prevHeader.sgst ?? gRes.extraction.header.sgst,
                igst: prevHeader.igst ?? gRes.extraction.header.igst,
              };
            }

            tokenTotals = {
              promptTokens: tokenTotals.promptTokens + gRes.usage.promptTokens,
              outputTokens: tokenTotals.outputTokens + gRes.usage.outputTokens,
              thoughtTokens: tokenTotals.thoughtTokens + gRes.usage.thoughtTokens,
              totalTokens: tokenTotals.totalTokens + gRes.usage.totalTokens,
              estimatedImageTokens: tokenTotals.estimatedImageTokens + gRes.usage.estimatedImageTokens,
            };

            for (const item of gRes.extraction.items) {
              const rowIndex = aggregatedItems.length;
              const match = gRes.productMatches[item.rowIndex];
              matchesAcc[rowIndex] = match;
              aggregatedItems.push({
                ...item,
                rowIndex,
                rowKey: `row-g-${rowIndex}-${Date.now()}`,
                selected: false,
                matchedProductId: match?.matchedProduct?.id ?? null,
                conversionFactor: item.packSize > 1 ? item.packSize : 1,
                baseUnit: match?.matchedProduct?.base_unit ?? item.quantityUnit ?? 'pcs',
                sellingPrice: match?.matchedProduct?.selling_price ?? item.mrp ?? null,
              });
            }
          }

          setTaxInclusiveMode(detectedTaxInclusive);
          setLastTokenUsage(tokenTotals);
          setLastEngineUsed(model);
          setOcrProgress({ pass: 4, message: 'Gemini extraction complete', progress: 1 });
          extractedViaGemini = true;
        } catch (gErr) {
          if (gErr instanceof GeminiNotConfiguredError) {
            setServerGeminiAvailable(false);
            if (ocrEngineMode === 'gemini') {
              throw new Error(
                'Server Gemini OCR is not configured (GEMINI_API_KEY missing on Vercel). Switch to Local Only or contact support.',
              );
            }
            toast.info('Server Gemini OCR unavailable; switching to Local Offline OCR.');
          } else {
            throw gErr;
          }
        }
      }

      if (!extractedViaGemini) {
        if (!ocrEngineRef.current) {
          ocrEngineRef.current = new TesseractOcrEngine();
        }
        const langs = ocrLanguage.split('+');
        setLastTokenUsage(null);
        setLastEngineUsed('tesseract-wasm');

        for (let pIdx = 0; pIdx < preprocessedPages.length; pIdx++) {
          const prep = preprocessedPages[pIdx];
          setOcrProgress({
            pass: 1,
            message: `Preprocessed (${prep.usedOpenCv ? 'OpenCV' : 'Fallback'}). Starting Tesseract WASM...`,
            progress: 0.2,
          });

          const result = await runAdaptiveMultiPassOcr({
            preprocessed: prep,
            engine: ocrEngineRef.current,
            languages: langs,
            catalog: catalogCtx,
            session,
            onProgress: setOcrProgress,
            abortSignal: abort.signal,
          });

          if (result.extraction.header.supplierName || result.extraction.header.supplierGstin) {
            const tpl = await findSupplierTemplate(
              activeBusinessId,
              result.extraction.header.supplierGstin,
              result.extraction.header.supplierName,
            );
            if (tpl) {
              setLayoutMeta(result.extraction.layout);
            }
          }

          if (!firstHeader) firstHeader = result.extraction.header;
          if (!firstLayout) firstLayout = result.extraction.layout;

          for (const item of result.extraction.items) {
            const rowIndex = aggregatedItems.length;
            const match = result.productMatches[item.rowIndex];
            matchesAcc[rowIndex] = match;
            aggregatedItems.push({
              ...item,
              rowIndex,
              rowKey: `row-${pIdx}-${rowIndex}-${Date.now()}`,
              selected: false,
              matchedProductId: match?.matchedProduct?.id ?? null,
              conversionFactor: 1,
              baseUnit: match?.matchedProduct?.base_unit ?? item.quantityUnit ?? 'pcs',
              sellingPrice: match?.matchedProduct?.selling_price ?? item.mrp ?? null,
            });
          }
        }
      }

      if (firstPreprocessed?.quality.shouldRecommendRetake) {
        toast.warning(
          'Low image quality detected (blur/glare/resolution). Review extracted numbers carefully or retake the photo.',
        );
      }

      setHeader(
        firstHeader ?? {
          supplierName: '',
          supplierAddress: null,
          supplierGstin: null,
          invoiceNumber: '',
          invoiceDate: new Date().toISOString().slice(0, 10),
          dueDate: null,
          currency: 'INR',
          subtotal: null,
          discount: null,
          taxableAmount: null,
          cgst: null,
          sgst: null,
          igst: null,
          cess: null,
          additionalCharges: null,
          roundOff: null,
          grandTotal: null,
          isCreditNote: false,
        },
      );
      setRows(aggregatedItems);
      setMatchMap(matchesAcc);
      setLayoutMeta(firstLayout);
      setStage('verify');
    } catch (err) {
      const msg = sanitizeErrorMessage(err);
      if (msg.includes('OCR_CANCELLED')) {
        toast.info('Extraction cancelled.');
        setStage('adjust');
      } else {
        toast.error(`Extraction failed: ${msg}`);
        setStage('adjust');
      }
    }
  }

  const financialValidation = useMemo(() => {
    if (!header) return null;
    return validateInvoiceFinancials(header, rows, { taxInclusive: taxInclusiveMode });
  }, [header, rows, taxInclusiveMode]);

  const verificationSummary = useMemo(() => {
    const matched = rows.filter((r) => Boolean(r.matchedProductId)).length;
    const newProducts = rows.length - matched;
    const uncertain = rows.filter(
      (r) => r.validationStatus !== 'VALID' || (r.fieldConfidence.description ?? 100) < 72,
    ).length;
    const discrepancies = financialValidation?.discrepancies.length ?? 0;
    return {
      totalItems: rows.length,
      matched,
      newProducts,
      uncertain,
      discrepancies,
    };
  }, [rows, financialValidation]);

  function updateRow(rowKey: string, patch: Partial<EditableRow>) {
    setRows((prev) =>
      prev.map((r) => {
        if (r.rowKey !== rowKey) return r;
        const next = { ...r, ...patch };
        if (patch.matchedProductId !== undefined) {
          const prod = catalogProducts.find((p) => p.id === patch.matchedProductId);
          if (prod) {
            next.baseUnit = prod.base_unit;
            next.sellingPrice = prod.selling_price;
          }
        }
        return next;
      }),
    );
  }

  function applyCorrectionCandidate(cand: OcrCorrectionCandidate) {
    setRows((prev) =>
      prev.map((r) => {
        if (r.rowIndex !== cand.rowIndex) return r;
        if (cand.field === 'purchaseRate') return { ...r, purchaseRate: cand.suggestedValue };
        if (cand.field === 'lineTotal') return { ...r, lineTotal: cand.suggestedValue };
        if (cand.field === 'quantity') return { ...r, paidQuantity: cand.suggestedValue, quantity: cand.suggestedValue + r.freeQuantity };
        return r;
      }),
    );
    toast.success('Applied suggested numeric correction.');
  }

  function addBlankRow() {
    const rowIndex = rows.length;
    setRows((prev) => [
      ...prev,
      {
        rowKey: `manual-${Date.now()}`,
        rowIndex,
        originalDescription: '',
        normalizedName: '',
        supplierSku: null,
        barcode: null,
        hsnCode: null,
        brand: null,
        variant: null,
        packageSize: null,
        quantity: 1,
        quantityUnit: 'pcs',
        paidQuantity: 1,
        freeQuantity: 0,
        packSize: 1,
        purchaseRate: 0,
        mrp: null,
        discount: 0,
        taxRate: 0,
        taxableValue: 0,
        lineTotal: 0,
        batchNumber: null,
        manufacturingDate: null,
        expiryDate: null,
        bbox: { x0: 0, y0: 0, x1: 0, y1: 0 },
        fieldConfidence: { description: 100 },
        validationStatus: 'VALID',
        notes: [],
        isNegativeQuantity: false,
        selected: false,
        matchedProductId: null,
        conversionFactor: 1,
        baseUnit: 'pcs',
        sellingPrice: null,
      },
    ]);
  }

  function deleteSelectedRows() {
    setRows((prev) => prev.filter((r) => !r.selected));
  }

  async function handleApproveInvoice() {
    if (!activeBusinessId || !activeStoreId || !header) return;
    setApproving(true);
    try {
      const { purchaseInvoice } = await approvePurchaseInvoiceTransaction({
        businessId: activeBusinessId,
        storeId: activeStoreId,
        entitlement,
        supplier: {
          id: null,
          name: header.supplierName || 'Unnamed Supplier',
          gstin: header.supplierGstin,
          phone: header.supplierPhone ?? null,
          address: header.supplierAddress,
        },
        invoiceNumber: header.invoiceNumber || `BILL-${Date.now().toString().slice(-6)}`,
        invoiceDate: header.invoiceDate || new Date().toISOString().slice(0, 10),
        dueDate: header.dueDate,
        subtotal: financialValidation?.computedSubtotal ?? header.subtotal ?? 0,
        discountAmount: header.discount ?? 0,
        taxableAmount: financialValidation?.computedTaxable ?? header.taxableAmount ?? 0,
        cgstAmount: header.cgst ?? 0,
        sgstAmount: header.sgst ?? 0,
        igstAmount: header.igst ?? 0,
        cessAmount: header.cess ?? 0,
        additionalCharges: header.additionalCharges ?? 0,
        roundOff: header.roundOff ?? 0,
        grandTotal: header.grandTotal ?? financialValidation?.computedGrandTotal ?? 0,
        amountPaid,
        isCreditNote: header.isCreditNote,
        ocrEngineUsed: lastEngineUsed,
        taxConvention: taxInclusiveMode ? 'INCLUSIVE' : 'EXCLUSIVE',
        layout: layoutMeta ?? undefined,
        items: rows.map((r) => ({
          product_id: r.matchedProductId,
          original_description: r.originalDescription || r.normalizedName,
          normalized_name: r.normalizedName || r.originalDescription,
          supplier_sku: r.supplierSku,
          barcode: r.barcode,
          hsn_code: r.hsnCode,
          brand: r.brand,
          variant: r.variant,
          package_size: r.packageSize,
          paid_quantity: r.paidQuantity ?? r.quantity ?? 0,
          free_quantity: r.freeQuantity,
          purchase_unit: r.quantityUnit,
          conversion_factor: r.conversionFactor,
          base_unit: r.baseUnit,
          purchase_rate: r.purchaseRate ?? 0,
          selling_price: r.sellingPrice,
          mrp: r.mrp,
          discount_amount: r.discount,
          tax_rate: r.taxRate ?? 0,
          taxable_value: r.taxableValue ?? 0,
          line_total: r.lineTotal ?? 0,
          batch_number: r.batchNumber,
          expiry_date: r.expiryDate,
          extraction_confidence: (r.fieldConfidence.description ?? 0) / 100,
        })),
      });

      toast.success(
        `Invoice #${purchaseInvoice.invoice_number} approved and inventory updated!`,
      );
      setHeader(null);
      setRows([]);
      setStage('capture');
    } catch (err) {
      toast.error(sanitizeErrorMessage(err));
    } finally {
      setApproving(false);
      // STRICT PRIVACY CLEANUP IN FINALLY
      await cleanupEphemeralImages();
    }
  }

  async function handleCancelAndClear() {
    try {
      setHeader(null);
      setRows([]);
      setStage('capture');
      toast.info('Scan session cancelled and all temporary invoice images cleared.');
    } finally {
      await cleanupEphemeralImages();
    }
  }

  // Re-run matching manually if user edits description
  async function handleRematchRow(rowKey: string, desc: string) {
    if (!activeBusinessId) return;
    const [products, barcodes, aliases, supplierMappings] = await Promise.all([
      db.products.where('business_id').equals(activeBusinessId).toArray(),
      db.product_barcodes.where('business_id').equals(activeBusinessId).toArray(),
      db.product_aliases.where('business_id').equals(activeBusinessId).toArray(),
      db.supplier_product_mappings.where('business_id').equals(activeBusinessId).toArray(),
    ]);
    const row = rows.find((r) => r.rowKey === rowKey);
    if (!row) return;
    const res = matchExtractedProduct(
      { extractedName: desc, barcode: row.barcode, packageSize: row.packageSize },
      { products, barcodes, aliases, supplierMappings },
    );
    setMatchMap((prev) => ({ ...prev, [row.rowIndex]: res }));
    if (res.matchedProduct) {
      updateRow(rowKey, { matchedProductId: res.matchedProduct.id });
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Scan & Verify Purchase Invoice</h1>
          <p className="text-xs text-slate-500">
            Local OpenCV preprocessing + multi-pass Tesseract WASM OCR + Decimal financial verification.
          </p>
        </div>
        {stage !== 'capture' && (
          <Button variant="outline" size="sm" onClick={handleCancelAndClear}>
            <X className="h-4 w-4" />
            Discard & Clear Images
          </Button>
        )}
      </div>

      {/* Mandatory Device Privacy Notice */}
      <div
        role="note"
        className="rounded-lg border border-teal-200 bg-teal-50/90 px-4 py-2.5 flex items-center gap-2.5 text-xs sm:text-sm text-teal-950 font-medium"
      >
        <Lock className="h-4 w-4 text-teal-700 shrink-0" />
        <span>
          Your bill is processed directly on your device. Invoice photos are never uploaded or stored by us.
        </span>
      </div>

      {/* STAGE 1: CAPTURE / UPLOAD */}
      {stage === 'capture' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Camera className="h-5 w-5 text-teal-700" />
                Live Camera Scanner
              </CardTitle>
              <CardDescription>
                Capture paper bills with rear camera selection and torch support.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {cameraActive ? (
                <div className="space-y-3">
                  <div className="relative rounded-lg overflow-hidden bg-slate-950 aspect-[3/4] sm:aspect-video">
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      onLoadedMetadata={(e) => {
                        void e.currentTarget.play().catch(() => {});
                      }}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-6 border-2 border-dashed border-amber-400/80 rounded-md pointer-events-none" />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="touch" className="flex-1" onClick={captureCameraFrame}>
                      Capture Bill Page
                    </Button>
                    <Button variant="outline" size="touch" onClick={toggleTorch}>
                      <Flashlight className="h-4 w-4" />
                      {torchOn ? 'Flash Off' : 'Flash'}
                    </Button>
                    <Button variant="destructive" size="touch" onClick={stopCamera}>
                      Close
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {cameras.length > 1 && (
                    <SelectNative
                      aria-label="Select camera"
                      value={selectedCameraId}
                      onChange={(e) => setSelectedCameraId(e.target.value)}
                    >
                      <option value="">Auto-select Rear Camera</option>
                      {cameras.map((c, idx) => (
                        <option key={c.deviceId} value={c.deviceId}>
                          {c.label || `Camera ${idx + 1}`}
                        </option>
                      ))}
                    </SelectNative>
                  )}
                  <Button size="touch" className="w-full" onClick={startCamera}>
                    <Camera className="h-5 w-5" />
                    Open Document Camera
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>

          <Card
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (e.dataTransfer.files) void handleFilesSelected(e.dataTransfer.files);
            }}
          >
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Upload className="h-5 w-5 text-amber-600" />
                Upload Bill Photos or PDF
              </CardTitle>
              <CardDescription>
                Drag & drop JPEG, PNG, WebP, or multi-page PDF invoices. Processed 100% locally.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <label className="flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-slate-300 bg-slate-50/60 p-8 cursor-pointer hover:border-teal-600 hover:bg-teal-50/30 transition-colors text-center">
                <Upload className="h-8 w-8 text-slate-400 mb-2" />
                <span className="text-sm font-semibold text-slate-800">
                  Choose Invoice Image(s) or PDF
                </span>
                <span className="text-xs text-slate-500 mt-1">
                  Supports multi-page wholesale & GST invoices
                </span>
                <input
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  className="sr-only"
                  onChange={(e) => {
                    if (e.target.files) void handleFilesSelected(e.target.files);
                  }}
                />
              </label>

              <div className="flex items-center justify-between text-xs text-slate-600 pt-1">
                <span>OCR Language:</span>
                <SelectNative
                  className="w-48 h-8 text-xs"
                  value={ocrLanguage}
                  onChange={(e) => setOcrLanguage(e.target.value as 'eng' | 'hin' | 'eng+hin')}
                >
                  <option value="eng+hin">English + Hindi</option>
                  <option value="eng">English Only (Fastest)</option>
                  <option value="hin">Hindi Only</option>
                </SelectNative>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* STAGE 2: ROTATE / CROP / START OCR */}
      {stage === 'adjust' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Card className="lg:col-span-2">
            <CardHeader className="pb-2 flex flex-row items-center justify-between">
              <div>
                <CardTitle>
                  Document Preview ({pageCanvases.length} page{pageCanvases.length > 1 ? 's' : ''})
                </CardTitle>
                <CardDescription>Rotate or adjust border crop before local OCR extraction.</CardDescription>
              </div>
              {pageCanvases.length > 1 && (
                <div className="flex gap-1">
                  {pageCanvases.map((_, idx) => (
                    <Button
                      key={idx}
                      size="sm"
                      variant={activePageIndex === idx ? 'default' : 'outline'}
                      onClick={() => setActivePageIndex(idx)}
                    >
                      P{idx + 1}
                    </Button>
                  ))}
                </div>
              )}
            </CardHeader>
            <CardContent>
              <div className="rounded-md border border-slate-200 bg-slate-900/5 overflow-auto max-h-[520px] flex justify-center p-2">
                <canvas
                  ref={previewCanvasRef}
                  className="max-w-full h-auto rounded shadow-sm"
                  style={{ transform: `rotate(${rotationSteps * 90}deg)` }}
                />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Scanner Controls</CardTitle>
              <CardDescription>Ensure text is upright and clearly legible.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-2">
                <Button variant="outline" onClick={() => setRotationSteps((s) => (s + 1) % 4)}>
                  <RotateCw className="h-4 w-4" />
                  Rotate 90°
                </Button>
                <label className="inline-flex items-center justify-center gap-2 rounded-md border border-input bg-background px-3 py-2 text-sm font-semibold cursor-pointer hover:bg-slate-100">
                  <Plus className="h-4 w-4" />
                  Add Page
                  <input
                    type="file"
                    multiple
                    accept="image/jpeg,image/png,image/webp,application/pdf"
                    className="sr-only"
                    onChange={(e) => {
                      if (e.target.files) void handleFilesSelected(e.target.files);
                    }}
                  />
                </label>
              </div>

              <div className="space-y-1.5">
                <Label className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Crop className="h-3.5 w-3.5" /> Edge Crop Margin
                  </span>
                  <span className="font-mono">{cropMarginPct}%</span>
                </Label>
                <input
                  type="range"
                  min={0}
                  max={12}
                  value={cropMarginPct}
                  onChange={(e) => setCropMarginPct(Number(e.target.value))}
                  className="w-full accent-teal-700"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label>Extraction Engine</Label>
                  <span
                    className={`text-[11px] font-semibold ${
                      serverGeminiAvailable ? 'text-teal-700' : 'text-slate-500'
                    }`}
                  >
                    {serverGeminiAvailable ? 'Server Gemini Ready' : 'Local Fallback'}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      ['auto', 'Smart Auto'],
                      ['gemini', 'Gemini AI'],
                      ['local', 'Local Only'],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => {
                        setOcrEngineMode(mode);
                        setStoredOcrEngineMode(mode);
                        if (mode !== 'local' && !serverGeminiAvailable) {
                          void checkGeminiServerAvailability().then(setServerGeminiAvailable);
                        }
                      }}
                      className={`rounded-md border px-2 py-1.5 text-xs font-semibold transition-colors ${
                        ocrEngineMode === mode
                          ? 'border-teal-700 bg-teal-50 text-teal-900'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {ocrEngineMode !== 'local' && (
                <div className="space-y-1.5">
                  <Label>Gemini Token Mode</Label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setGeminiDetail('eco');
                        setStoredGeminiDetailPreset('eco');
                      }}
                      className={`rounded-md border px-2 py-1.5 text-xs font-medium ${
                        geminiDetail === 'eco'
                          ? 'border-teal-700 bg-teal-50 text-teal-900 font-semibold'
                          : 'border-slate-200 bg-white text-slate-600'
                      }`}
                    >
                      Eco (~516 img tok)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setGeminiDetail('high');
                        setStoredGeminiDetailPreset('high');
                      }}
                      className={`rounded-md border px-2 py-1.5 text-xs font-medium ${
                        geminiDetail === 'high'
                          ? 'border-teal-700 bg-teal-50 text-teal-900 font-semibold'
                          : 'border-slate-200 bg-white text-slate-600'
                      }`}
                    >
                      High Detail (~1032 tok)
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <Label>OCR Language Pack</Label>
                <SelectNative
                  value={ocrLanguage}
                  onChange={(e) => setOcrLanguage(e.target.value as 'eng' | 'hin' | 'eng+hin')}
                >
                  <option value="eng+hin">English + Hindi</option>
                  <option value="eng">English Only (Fastest)</option>
                  <option value="hin">Hindi Only</option>
                </SelectNative>
              </div>

              <Button size="touch" className="w-full" onClick={runPreprocessingAndOcr}>
                <Sparkles className="h-4 w-4" />
                {shouldUseGemini ? 'Extract Items with Gemini AI' : 'Extract Items Locally'}
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {/* STAGE 3: PROCESSING PROGRESS */}
      {stage === 'processing' && (
        <Card className="max-w-xl mx-auto">
          <CardHeader>
            <CardTitle>
              {shouldUseGemini
                ? 'Running Minimal-Token Gemini Invoice Intelligence'
                : 'Running On-Device Document Intelligence'}
            </CardTitle>
            <CardDescription>
              {shouldUseGemini
                ? ocrProgress.message
                : `Pass ${ocrProgress.pass} of 4 — ${ocrProgress.message}`}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Progress value={Math.round(ocrProgress.progress * 100)} />
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>
                {shouldUseGemini
                  ? 'Compressed in memory to minimal tiles · zero stored invoice images'
                  : 'Zero cloud uploads — processing strictly inside browser WebAssembly'}
              </span>
              <Button variant="destructive" size="sm" onClick={() => abortControllerRef.current?.abort()}>
                Cancel OCR
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* STAGE 4: EXCEL-LIKE VERIFICATION WORKSPACE */}
      {stage === 'verify' && header && (
        <div className="space-y-4">
          {/* Quality Alerts */}
          {preprocessed && preprocessed.quality.issues.length > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 space-y-1">
              <div className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4 text-amber-700" />
                Image Quality Notices
              </div>
              {preprocessed.quality.issues.map((iss, idx) => (
                <div key={idx}>• {iss.message}</div>
              ))}
            </div>
          )}

          {/* Verification Summary Bar */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            <div className="rounded-md border bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">Extracted Items</div>
              <div className="text-lg font-bold tabular-nums">{verificationSummary.totalItems}</div>
            </div>
            <div className="rounded-md border bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">Matched Products</div>
              <div className="text-lg font-bold tabular-nums text-emerald-700">
                {verificationSummary.matched}
              </div>
            </div>
            <div className="rounded-md border bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">New SKUs</div>
              <div className="text-lg font-bold tabular-nums text-sky-700">
                {verificationSummary.newProducts}
              </div>
            </div>
            <div className="rounded-md border bg-white px-3 py-2">
              <div className="text-[11px] text-slate-500">Uncertain Cells</div>
              <div className="text-lg font-bold tabular-nums text-amber-700">
                {verificationSummary.uncertain}
              </div>
            </div>
            <div className="rounded-md border bg-white px-3 py-2 col-span-2 sm:col-span-1">
              <div className="text-[11px] text-slate-500">Math Discrepancies</div>
              <div
                className={`text-lg font-bold tabular-nums ${verificationSummary.discrepancies > 0 ? 'text-red-700' : 'text-emerald-700'}`}
              >
                {verificationSummary.discrepancies}
              </div>
            </div>
          </div>

          {/* Mobile Tabs Switcher */}
          <div className="lg:hidden">
            <Tabs value={mobileTab} onValueChange={(v) => setMobileTab(v as 'editor' | 'preview')}>
              <TabsList className="w-full grid grid-cols-2">
                <TabsTrigger value="editor">Item Editor ({rows.length})</TabsTrigger>
                <TabsTrigger value="preview">Bill Preview</TabsTrigger>
              </TabsList>
              <TabsContent value="preview" />
              <TabsContent value="editor" />
            </Tabs>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* LEFT: Temporary Document Preview */}
            <Card
              className={`min-w-0 lg:col-span-4 lg:sticky lg:top-16 ${mobileTab === 'preview' ? 'block' : 'hidden lg:block'}`}
            >
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-sm">Temporary Bill Preview</CardTitle>
                  <SelectNative
                    className="h-8 w-36 text-xs"
                    value={previewVariant}
                    onChange={(e) =>
                      setPreviewVariant(e.target.value as 'original' | PreprocessingVariantName)
                    }
                  >
                    <option value="original">Original</option>
                    <option value="enhancedGray">Enhanced Gray</option>
                    <option value="adaptiveBinary">Adaptive Binary</option>
                    <option value="softSharpened">Soft Sharpened</option>
                  </SelectNative>
                </div>
                <CardDescription>Click any row on the right to jump to its region.</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="rounded border border-slate-200 bg-slate-950/5 overflow-auto max-h-[580px]">
                  <canvas ref={previewCanvasRef} className="w-full h-auto" />
                </div>
              </CardContent>
            </Card>

            {/* RIGHT: Editable Header + Excel-like Item Grid */}
            <div
              className={`min-w-0 lg:col-span-8 space-y-4 ${mobileTab === 'editor' ? 'block' : 'hidden lg:block'}`}
            >
              <Card>
                <CardHeader className="pb-3 flex flex-row flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-sm">Invoice Header & Supplier Metadata</CardTitle>
                  {lastTokenUsage && (
                    <Badge variant="info" className="text-[11px] font-mono">
                      {lastEngineUsed} · {lastTokenUsage.totalTokens} tokens (
                      {lastTokenUsage.estimatedImageTokens} img)
                    </Badge>
                  )}
                </CardHeader>
                <CardContent className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <Label>Supplier Name *</Label>
                    <Input
                      value={header.supplierName ?? ''}
                      onChange={(e) => setHeader({ ...header, supplierName: e.target.value })}
                      placeholder="Distributor / Wholesaler name"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Supplier GSTIN</Label>
                    <Input
                      className="font-mono uppercase"
                      value={header.supplierGstin ?? ''}
                      onChange={(e) =>
                        setHeader({ ...header, supplierGstin: e.target.value.toUpperCase() || null })
                      }
                      placeholder="Optional"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Supplier Phone</Label>
                    <Input
                      value={header.supplierPhone ?? ''}
                      onChange={(e) =>
                        setHeader({ ...header, supplierPhone: e.target.value || null })
                      }
                      placeholder="Optional"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Invoice Number *</Label>
                    <Input
                      className="font-mono"
                      value={header.invoiceNumber ?? ''}
                      onChange={(e) => setHeader({ ...header, invoiceNumber: e.target.value })}
                      placeholder="INV-001"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Invoice Date</Label>
                    <Input
                      type="date"
                      value={header.invoiceDate ?? new Date().toISOString().slice(0, 10)}
                      onChange={(e) => setHeader({ ...header, invoiceDate: e.target.value })}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Printed Grand Total (₹)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      className="font-mono tabular-nums"
                      value={header.grandTotal ?? ''}
                      onChange={(e) =>
                        setHeader({
                          ...header,
                          grandTotal: e.target.value === '' ? null : Number(e.target.value),
                        })
                      }
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>Amount Paid Now (₹)</Label>
                    <Input
                      type="number"
                      step="0.01"
                      className="font-mono tabular-nums"
                      value={amountPaid}
                      onChange={(e) => setAmountPaid(Number(e.target.value || 0))}
                    />
                  </div>
                </CardContent>
              </Card>

              {/* Arithmetic Discrepancies & OCR Correction Candidates */}
              {financialValidation &&
                (financialValidation.discrepancies.length > 0 ||
                  financialValidation.candidates.length > 0) && (
                  <Card className="border-amber-300 bg-amber-50/70">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm text-amber-950 flex items-center gap-2">
                        <AlertTriangle className="h-4 w-4 text-amber-700" />
                        Financial Verification Flags (Manual Confirmation Required)
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2 text-xs text-amber-950">
                      {financialValidation.discrepancies.map((d, i) => (
                        <div key={i}>• {d}</div>
                      ))}
                      {financialValidation.candidates.length > 0 && (
                        <div className="pt-2 space-y-1.5">
                          <div className="font-semibold">Evidence-Based Suggestions:</div>
                          {financialValidation.candidates.map((c, idx) => (
                            <div
                              key={idx}
                              className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-200 bg-white px-2.5 py-1.5"
                            >
                              <span>{c.reason}</span>
                              <Button
                                size="sm"
                                variant="amber"
                                onClick={() => applyCorrectionCandidate(c)}
                              >
                                Apply {c.suggestedValue}
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                )}

              {/* Editable Spreadsheet Table */}
              <Card>
                <CardHeader className="pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-sm">Extracted Items Verification Grid</CardTitle>
                    <CardDescription>
                      Confidence scores are guidance only. Review quantities, units, and rates before approving.
                    </CardDescription>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => setTaxInclusiveMode((v) => !v)}>
                      Tax: {taxInclusiveMode ? 'Inclusive' : 'Exclusive'}
                    </Button>
                    <Button size="sm" variant="outline" onClick={addBlankRow}>
                      <Plus className="h-3.5 w-3.5" /> Add Row
                    </Button>
                    {rows.some((r) => r.selected) && (
                      <Button size="sm" variant="destructive" onClick={deleteSelectedRows}>
                        <Trash2 className="h-3.5 w-3.5" /> Delete Selected
                      </Button>
                    )}
                  </div>
                </CardHeader>
                <CardContent className="p-0 overflow-x-auto">
                  <table className="w-full min-w-[1140px] text-xs border-collapse">
                    <thead className="bg-slate-100 border-y border-slate-200 text-slate-700">
                      <tr>
                        <th className="p-2 w-9 min-w-[36px]">
                          <Checkbox
                            checked={rows.length > 0 && rows.every((r) => r.selected)}
                            onCheckedChange={(chk) =>
                              setRows((prev) => prev.map((r) => ({ ...r, selected: Boolean(chk) })))
                            }
                          />
                        </th>
                        <th className="p-2 text-left min-w-[210px] whitespace-nowrap">Product / Description</th>
                        <th className="p-2 text-left min-w-[180px] whitespace-nowrap">Catalog Match</th>
                        <th className="p-2 text-right min-w-[90px] whitespace-nowrap">Paid Qty</th>
                        <th className="p-2 text-right min-w-[80px] whitespace-nowrap">Free</th>
                        <th className="p-2 text-left min-w-[132px] whitespace-nowrap">Unit × Conv</th>
                        <th className="p-2 text-right min-w-[104px] whitespace-nowrap">Pur. Rate</th>
                        <th className="p-2 text-right min-w-[98px] whitespace-nowrap">MRP</th>
                        <th className="p-2 text-right min-w-[80px] whitespace-nowrap">GST%</th>
                        <th className="p-2 text-right min-w-[114px] whitespace-nowrap">Total</th>
                        <th className="p-2 text-center min-w-[80px] whitespace-nowrap">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => {
                        const lineCheck = financialValidation?.lineChecks.find(
                          (c) => c.rowIndex === row.rowIndex,
                        );
                        const match = matchMap[row.rowIndex];
                        const uncertain =
                          row.validationStatus !== 'VALID' ||
                          (lineCheck && !lineCheck.isBalanced) ||
                          row.isNegativeQuantity;

                        return (
                          <tr
                            key={row.rowKey}
                            onClick={() => setFocusedRowIndex(row.rowIndex)}
                            className={`border-b border-slate-100 ${
                              focusedRowIndex === row.rowIndex
                                ? 'bg-teal-50/60'
                                : uncertain
                                  ? 'bg-amber-50/40'
                                  : 'bg-white'
                            }`}
                          >
                            <td className="p-2">
                              <Checkbox
                                checked={row.selected}
                                onCheckedChange={(chk) =>
                                  updateRow(row.rowKey, { selected: Boolean(chk) })
                                }
                              />
                            </td>
                            <td className="p-1.5">
                              <Input
                                className="h-8 min-w-[195px] px-2 text-xs"
                                value={row.originalDescription}
                                onChange={(e) =>
                                  updateRow(row.rowKey, {
                                    originalDescription: e.target.value,
                                    normalizedName: e.target.value,
                                  })
                                }
                                onBlur={(e) => void handleRematchRow(row.rowKey, e.target.value)}
                              />
                              <div className="flex items-center gap-1 mt-1 text-[10px] text-slate-500">
                                {row.batchNumber && <span>Batch: {row.batchNumber}</span>}
                                {row.expiryDate && <span>Exp: {row.expiryDate}</span>}
                              </div>
                            </td>
                            <td className="p-1.5">
                              <SelectNative
                                className="h-8 min-w-[165px] text-xs"
                                value={row.matchedProductId ?? ''}
                                onChange={(e) =>
                                  updateRow(row.rowKey, {
                                    matchedProductId: e.target.value || null,
                                  })
                                }
                              >
                                <option value="">+ Create New Product</option>
                                {catalogProducts.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name} ({p.package_size || p.base_unit})
                                  </option>
                                ))}
                              </SelectNative>
                              {match?.blockedReason && !row.matchedProductId && (
                                <div className="text-[10px] text-amber-800 mt-0.5">
                                  {match.blockedReason}
                                </div>
                              )}
                            </td>
                            <td className="p-1.5">
                              <Input
                                type="number"
                                step="0.01"
                                className="h-8 min-w-[78px] px-2 text-xs text-right font-mono tabular-nums no-spinner"
                                value={row.paidQuantity ?? ''}
                                onChange={(e) =>
                                  updateRow(row.rowKey, {
                                    paidQuantity: Number(e.target.value || 0),
                                    quantity: Number(e.target.value || 0) + row.freeQuantity,
                                  })
                                }
                              />
                            </td>
                            <td className="p-1.5">
                              <Input
                                type="number"
                                step="0.01"
                                className="h-8 min-w-[68px] px-2 text-xs text-right font-mono tabular-nums no-spinner"
                                value={row.freeQuantity}
                                onChange={(e) =>
                                  updateRow(row.rowKey, {
                                    freeQuantity: Number(e.target.value || 0),
                                    quantity: (row.paidQuantity ?? 0) + Number(e.target.value || 0),
                                  })
                                }
                              />
                            </td>
                            <td className="p-1.5">
                              <div className="flex gap-1 items-center">
                                <Input
                                  className="h-8 w-14 min-w-[52px] text-xs px-1.5"
                                  value={row.quantityUnit}
                                  onChange={(e) =>
                                    updateRow(row.rowKey, { quantityUnit: e.target.value })
                                  }
                                />
                                <span className="text-slate-400">×</span>
                                <Input
                                  type="number"
                                  step="0.01"
                                  className="h-8 w-14 min-w-[52px] text-xs px-1.5 font-mono tabular-nums no-spinner"
                                  value={row.conversionFactor}
                                  onChange={(e) =>
                                    updateRow(row.rowKey, {
                                      conversionFactor: Math.max(0.001, Number(e.target.value || 1)),
                                    })
                                  }
                                />
                              </div>
                            </td>
                            <td className="p-1.5">
                              <Input
                                type="number"
                                step="0.01"
                                className="h-8 min-w-[92px] px-2 text-xs text-right font-mono tabular-nums no-spinner"
                                value={row.purchaseRate ?? ''}
                                onChange={(e) =>
                                  updateRow(row.rowKey, { purchaseRate: Number(e.target.value || 0) })
                                }
                              />
                            </td>
                            <td className="p-1.5">
                              <Input
                                type="number"
                                step="0.01"
                                className="h-8 min-w-[84px] px-2 text-xs text-right font-mono tabular-nums no-spinner"
                                placeholder="Null"
                                value={row.mrp ?? ''}
                                onChange={(e) =>
                                  updateRow(row.rowKey, {
                                    mrp: e.target.value === '' ? null : Number(e.target.value),
                                  })
                                }
                              />
                            </td>
                            <td className="p-1.5">
                              <Input
                                type="number"
                                step="0.5"
                                className="h-8 min-w-[68px] px-2 text-xs text-right font-mono tabular-nums no-spinner"
                                value={row.taxRate ?? 0}
                                onChange={(e) =>
                                  updateRow(row.rowKey, { taxRate: Number(e.target.value || 0) })
                                }
                              />
                            </td>
                            <td className="p-1.5">
                              <Input
                                type="number"
                                step="0.01"
                                className="h-8 min-w-[100px] px-2 text-xs text-right font-mono tabular-nums no-spinner"
                                value={row.lineTotal ?? ''}
                                onChange={(e) =>
                                  updateRow(row.rowKey, { lineTotal: Number(e.target.value || 0) })
                                }
                              />
                            </td>
                            <td className="p-1.5 text-center">
                              {lineCheck?.isBalanced ? (
                                <Badge variant="success" className="text-[10px]">
                                  <Check className="h-3 w-3" />
                                </Badge>
                              ) : (
                                <Badge variant="warning" className="text-[10px]">
                                  Check
                                </Badge>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </CardContent>
              </Card>

              {/* Sticky Approval & Export Bar */}
              <div className="sticky bottom-16 md:bottom-4 z-20 rounded-lg border border-slate-300 bg-white/95 backdrop-blur p-3 sm:p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs sm:text-sm space-y-0.5 tabular-nums">
                  <div className="font-bold text-slate-900">
                    Computed Total: ₹{(financialValidation?.computedGrandTotal ?? 0).toFixed(2)}
                    {header.grandTotal !== null && (
                      <span className="ml-2 text-xs font-normal text-slate-500">
                        (Printed: ₹{header.grandTotal.toFixed(2)})
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-500">
                    Approving atomically updates inventory, supplier balance, batches, and cleans up temporary images.
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    onClick={() => exportStandaloneInvoiceToExcel(header, rows)}
                  >
                    <FileSpreadsheet className="h-4 w-4" />
                    Export to Excel Only
                  </Button>
                  <Button size="lg" disabled={approving} onClick={handleApproveInvoice}>
                    <CheckCircle2 className="h-4 w-4" />
                    {approving ? 'Approving...' : 'Approve & Update Inventory'}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
