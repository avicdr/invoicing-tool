import {
  createTempCanvas,
  EphemeralImageSession,
  sanitizeErrorMessage,
} from '@/lib/privacy/ephemeralImage';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';
import { decodeImageFileToCanvas } from '@/engines/cv/exifAndDecoder';
import type { PreprocessedDocumentResult } from '@/engines/cv/preprocessingPipeline';
import {
  extractPackageSize,
  normalizeProductNameText,
  type ExtractedInvoiceHeader,
  type ExtractedInvoiceItem,
  type StructuredInvoiceExtraction,
} from '@/engines/parser/invoiceFieldExtractor';
import {
  validateInvoiceFinancials,
  type InvoiceFinancialValidation,
} from '@/engines/finance/financialValidator';
import {
  matchExtractedProduct,
  type ProductCatalogContext,
  type ProductMatchResult,
} from '@/engines/matching/productMatcher';
import type { ReconciledInvoiceExtraction } from './multiPassPipeline';
import {
  ALLOWED_GEMINI_MODELS,
  DEFAULT_GEMINI_MODEL,
  normalizeIsoDate,
  parseGeminiGenerateContentResponse,
  parseGeminiProductLabelResponse,
  sanitizeGstin,
  type CompactGeminiInvoiceResponse,
  type CompactGeminiItem,
  type GeminiInlineImagePart,
  type GeminiModelId,
  type GeminiProductLabelResult,
  type GeminiTokenUsage,
} from './geminiProtocol.mjs';

export type OcrEngineMode = 'auto' | 'gemini' | 'local';
export type GeminiDetailPreset = 'eco' | 'high';

const OCR_MODE_STORAGE = 'khatascan-ocr-engine-mode-v1';
const GEMINI_DETAIL_STORAGE = 'khatascan-gemini-detail-v1';
const GEMINI_MODEL_STORAGE = 'khatascan-gemini-model-v1';

export class GeminiNotConfiguredError extends Error {
  readonly code = 'GEMINI_NOT_CONFIGURED';
  constructor(message = 'Gemini AI OCR is not configured on the server yet.') {
    super(message);
    this.name = 'GeminiNotConfiguredError';
  }
}

export function getStoredOcrEngineMode(): OcrEngineMode {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'auto';
    const raw = window.localStorage.getItem(OCR_MODE_STORAGE);
    if (raw === 'gemini' || raw === 'local' || raw === 'auto') return raw;
  } catch {
    // ignore
  }
  return 'auto';
}

export function setStoredOcrEngineMode(mode: OcrEngineMode): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(OCR_MODE_STORAGE, mode);
    }
  } catch {
    // ignore
  }
}

export function getStoredGeminiDetailPreset(): GeminiDetailPreset {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'eco';
    const raw = window.localStorage.getItem(GEMINI_DETAIL_STORAGE);
    if (raw === 'eco' || raw === 'high') return raw;
  } catch {
    // ignore
  }
  return 'eco';
}

export function setStoredGeminiDetailPreset(preset: GeminiDetailPreset): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(GEMINI_DETAIL_STORAGE, preset);
    }
  } catch {
    // ignore
  }
}

export function getStoredGeminiModel(): GeminiModelId {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return DEFAULT_GEMINI_MODEL;
    // Remove any deprecated local key/model remnants cleanly
    window.localStorage.removeItem('khatascan-gemini-api-key-v1');
    const raw = window.localStorage.getItem(GEMINI_MODEL_STORAGE) as GeminiModelId | null;
    if (raw && ALLOWED_GEMINI_MODELS.includes(raw)) return raw;
    if (raw && raw.startsWith('gemini-2.5')) {
      window.localStorage.setItem(GEMINI_MODEL_STORAGE, DEFAULT_GEMINI_MODEL);
    }
  } catch {
    // ignore
  }
  return DEFAULT_GEMINI_MODEL;
}

export function setStoredGeminiModel(model: GeminiModelId): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(GEMINI_MODEL_STORAGE, model);
    }
  } catch {
    // ignore
  }
}

/**
 * Checks whether the server-side /api/gemini-ocr endpoint has GEMINI_API_KEY configured.
 * Sends zero image bytes and bypasses HTTP caches cleanly.
 */
export async function checkGeminiServerAvailability(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
  try {
    const res = await fetch('/api/gemini-ocr', {
      method: 'GET',
      cache: 'no-store',
    });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) return false;
    const data = (await res.json().catch(() => null)) as { available?: unknown } | null;
    return data?.available === true;
  } catch {
    return false;
  }
}

/**
 * Computes Gemini image tile dimensions & token count (258 tokens per <=384px image
 * or per 768x768 tile). Eco mode targets <= 2 tiles (~516 tokens/page).
 */
export function computeTokenMinimalDimensions(
  srcWidth: number,
  srcHeight: number,
  detail: GeminiDetailPreset = 'eco',
): { width: number; height: number; estimatedTokens: number } {
  const safeW = Math.max(1, srcWidth);
  const safeH = Math.max(1, srcHeight);
  const isLandscape = safeW > safeH * 1.15;

  const maxW = detail === 'eco' ? (isLandscape ? 1536 : 768) : 1536;
  const maxH = detail === 'eco' ? (isLandscape ? 768 : 1536) : 1536;

  const scale = Math.min(1, maxW / safeW, maxH / safeH);
  const width = Math.max(1, Math.round(safeW * scale));
  const height = Math.max(1, Math.round(safeH * scale));

  const estimatedTokens =
    width <= 384 && height <= 384
      ? 258
      : Math.ceil(width / 768) * Math.ceil(height / 768) * 258;

  return { width, height, estimatedTokens };
}

async function canvasToJpegBase64(canvas: HTMLCanvasElement, quality: number): Promise<string> {
  const isJsdom = typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
  let blob: Blob | null = null;
  if (!isJsdom && typeof canvas.toBlob === 'function') {
    blob = await new Promise<Blob | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 1500);
      canvas.toBlob(
        (b) => {
          clearTimeout(timer);
          resolve(b);
        },
        'image/jpeg',
        quality,
      );
    });
  }
  if (!blob) {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const comma = dataUrl.indexOf(',');
    return comma >= 0 ? dataUrl.slice(comma + 1) : '';
  }

  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Downscales and grayscale-optimizes a preprocessed document page into a temporary
 * ephemeral canvas to fit the smallest readable Gemini tile budget (~516 tokens in Eco mode).
 */
export async function prepareGeminiImagePart(
  preprocessed: PreprocessedDocumentResult,
  session: EphemeralImageSession,
  detail: GeminiDetailPreset = 'eco',
): Promise<{ part: GeminiInlineImagePart; estimatedTokens: number }> {
  const srcCanvas =
    detail === 'eco' ? preprocessed.variants.enhancedGray : preprocessed.correctedCanvas;
  const { width, height, estimatedTokens } = computeTokenMinimalDimensions(
    srcCanvas.width,
    srcCanvas.height,
    detail,
  );

  const scaled = createTempCanvas(width, height, session);
  const ctx = scaled.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(srcCanvas, 0, 0, width, height);
  }

  const quality = detail === 'eco' ? 0.78 : 0.86;
  const base64 = await canvasToJpegBase64(scaled, quality);
  return {
    part: {
      mimeType: 'image/jpeg',
      data: base64,
    },
    estimatedTokens,
  };
}

function normalizeUnit(raw: string | null | undefined): string {
  const cleaned = (raw ?? 'pcs').trim().toLowerCase();
  if (!cleaned) return 'pcs';
  if (['pc', 'pcs', 'nos', 'no', 'unit', 'ea', 'each', 'u'].includes(cleaned)) return 'pcs';
  if (['kg', 'kgs', 'kilo'].includes(cleaned)) return 'kg';
  if (['g', 'gm', 'gms', 'gram', 'grams'].includes(cleaned)) return 'g';
  if (['l', 'lt', 'ltr', 'ltrs', 'litre', 'litres'].includes(cleaned)) return 'l';
  if (['ml', 'mls'].includes(cleaned)) return 'ml';
  if (['pkt', 'pkts', 'pack', 'packet'].includes(cleaned)) return 'pkt';
  if (['bx', 'box', 'boxes'].includes(cleaned)) return 'box';
  if (['ctn', 'ctns', 'carton', 'case', 'cs'].includes(cleaned)) return 'ctn';
  if (['doz', 'dz', 'dozen'].includes(cleaned)) return 'doz';
  return cleaned;
}

function toFiniteNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function mapCompactItem(raw: CompactGeminiItem, rowIndex: number): ExtractedInvoiceItem {
  const rawName = (raw.n ?? '').trim();
  const normalizedName = normalizeProductNameText(rawName) || rawName;
  const packageSize = extractPackageSize(rawName);
  const paidQty = toFiniteNumber(raw.q);
  const freeQty = Math.max(0, toFiniteNumber(raw.fq) ?? 0);
  const packSize = Math.max(1, toFiniteNumber(raw.ps) ?? 1);
  const quantity = paidQty !== null ? paidQty + freeQty : freeQty > 0 ? freeQty : null;
  const purchaseRate = toFiniteNumber(raw.r);
  const mrp = toFiniteNumber(raw.m);
  const discount = Math.max(0, toFiniteNumber(raw.d) ?? 0);
  const taxRate = toFiniteNumber(raw.t);
  const taxableValue = toFiniteNumber(raw.tv);
  const lineTotal = toFiniteNumber(raw.lt);

  const missingCore = !rawName || quantity === null || (purchaseRate === null && lineTotal === null);

  return {
    rowIndex,
    originalDescription: rawName,
    normalizedName,
    supplierSku: raw.sku?.trim() || null,
    barcode: raw.bc?.trim() || null,
    hsnCode: raw.hsn?.trim() || null,
    brand: null,
    variant: null,
    packageSize,
    quantity,
    quantityUnit: normalizeUnit(raw.u),
    paidQuantity: paidQty,
    freeQuantity: freeQty,
    packSize,
    purchaseRate,
    mrp,
    discount,
    taxRate: taxRate ?? 0,
    taxableValue,
    lineTotal,
    batchNumber: raw.b?.trim() || null,
    manufacturingDate: null,
    expiryDate: normalizeIsoDate(raw.exp),
    bbox: { x0: 0, y0: 0, x1: 0, y1: 0 },
    fieldConfidence: {
      description: rawName ? 95 : 20,
      quantity: quantity !== null ? 95 : 20,
      purchaseRate: purchaseRate !== null ? 95 : 40,
      lineTotal: lineTotal !== null ? 95 : 40,
    },
    validationStatus: missingCore ? 'UNCERTAIN' : 'VALID',
    notes: [],
    isNegativeQuantity: (quantity ?? 0) < 0 || (paidQty ?? 0) < 0,
  };
}

export function reconcileCompactGeminiInvoice(params: {
  compact: CompactGeminiInvoiceResponse;
  catalog: ProductCatalogContext;
  model: GeminiModelId;
  usage: GeminiTokenUsage;
  latencyMs: number;
}): ReconciledInvoiceExtraction & {
  usage: GeminiTokenUsage;
  suggestedTaxInclusive: boolean;
} {
  const { compact, catalog, model, usage, latencyMs } = params;
  const h = compact.h ?? {};

  const cgst = toFiniteNumber(h.cg);
  const sgst = toFiniteNumber(h.sgst);
  const igst = toFiniteNumber(h.ig);

  const header: ExtractedInvoiceHeader = {
    supplierName: h.sn?.trim() || null,
    supplierAddress: h.sa?.trim() || null,
    supplierGstin: sanitizeGstin(h.sg),
    supplierPhone: h.sp?.trim() || null,
    invoiceNumber: h.in?.trim() || null,
    invoiceDate: normalizeIsoDate(h.dt),
    dueDate: normalizeIsoDate(h.dd),
    currency: 'INR',
    subtotal: toFiniteNumber(h.st),
    discount: toFiniteNumber(h.dc),
    taxableAmount: toFiniteNumber(h.tx),
    cgst,
    sgst,
    igst,
    cess: toFiniteNumber(h.ce),
    additionalCharges: toFiniteNumber(h.ac),
    roundOff: toFiniteNumber(h.ro),
    grandTotal: toFiniteNumber(h.gt),
    isCreditNote: Boolean(h.cn),
  };

  const items = (compact.it ?? [])
    .filter((it) => Boolean(it?.n && it.n.trim().length > 0))
    .map((it, idx) => mapCompactItem(it, idx));

  const exclusiveValidation = validateInvoiceFinancials(header, items, { taxInclusive: false });
  const inclusiveValidation = validateInvoiceFinancials(header, items, { taxInclusive: true });

  const excBalanced = exclusiveValidation.lineChecks.filter((l) => l.isBalanced).length;
  const incBalanced = inclusiveValidation.lineChecks.filter((l) => l.isBalanced).length;
  let suggestedTaxInclusive = Boolean(h.inc);
  let validation: InvoiceFinancialValidation = suggestedTaxInclusive
    ? inclusiveValidation
    : exclusiveValidation;

  if (incBalanced > excBalanced) {
    suggestedTaxInclusive = true;
    validation = inclusiveValidation;
  } else if (excBalanced > incBalanced) {
    suggestedTaxInclusive = false;
    validation = exclusiveValidation;
  } else if (
    inclusiveValidation.headerTotalDelta !== 0 ||
    exclusiveValidation.headerTotalDelta !== 0
  ) {
    if (
      Math.abs(inclusiveValidation.headerTotalDelta) <
      Math.abs(exclusiveValidation.headerTotalDelta)
    ) {
      suggestedTaxInclusive = true;
      validation = inclusiveValidation;
    } else if (
      Math.abs(exclusiveValidation.headerTotalDelta) <
      Math.abs(inclusiveValidation.headerTotalDelta)
    ) {
      suggestedTaxInclusive = false;
      validation = exclusiveValidation;
    }
  }

  const productMatches: Record<number, ProductMatchResult> = {};
  for (const item of items) {
    productMatches[item.rowIndex] = matchExtractedProduct(
      {
        extractedName: item.normalizedName || item.originalDescription,
        barcode: item.barcode,
        supplierSku: item.supplierSku,
        packageSize: item.packageSize,
      },
      catalog,
    );
  }

  const extraction: StructuredInvoiceExtraction = {
    header,
    items,
    overallConfidence: items.length > 0 ? 94 : 40,
    layout: {
      pageWidth: 0,
      pageHeight: 0,
      headerLines: [],
      tableHeaderLine: null,
      tableBbox: null,
      columns: [],
      rows: [],
      footerLines: [],
      usedSupplierTemplate: false,
    },
  };

  return {
    extraction,
    validation,
    productMatches,
    engineUsed: model,
    totalLatencyMs: Number(latencyMs.toFixed(1)),
    passCount: 1,
    reprocessedRows: [],
    usage,
    suggestedTaxInclusive,
  };
}

async function postToGeminiServerProxy(
  body: Record<string, unknown>,
  abortSignal?: AbortSignal,
): Promise<unknown> {
  const buildHeaders = async (forceRefresh = false): Promise<Record<string, string>> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const supabase = getSupabaseClient();
    if (supabase && isSupabaseConfigured()) {
      const sessionRes = forceRefresh
        ? await supabase.auth.refreshSession()
        : await supabase.auth.getSession();
      const token = sessionRes.data.session?.access_token;
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }
    return headers;
  };

  let res = await fetch('/api/gemini-ocr', {
    method: 'POST',
    headers: await buildHeaders(false),
    body: JSON.stringify(body),
    signal: abortSignal,
  });

  if (res.status === 401 && isSupabaseConfigured()) {
    res = await fetch('/api/gemini-ocr', {
      method: 'POST',
      headers: await buildHeaders(true),
      body: JSON.stringify(body),
      signal: abortSignal,
    });
  }

  const json = await res.json().catch(() => null);
  const errCode = (json as { code?: string } | null)?.code;
  if (
    res.status === 404 ||
    res.status === 405 ||
    res.status === 503 ||
    errCode === 'GEMINI_NOT_CONFIGURED'
  ) {
    throw new GeminiNotConfiguredError(
      (json as { error?: string } | null)?.error ||
        'GEMINI_API_KEY is not configured on the server.',
    );
  }
  if (!res.ok) {
    const errMsg =
      (json as { error?: string } | null)?.error || `Gemini OCR proxy error (${res.status})`;
    throw new Error(errMsg);
  }
  return json;
}

export async function extractInvoicesWithGemini(params: {
  preprocessedPages: PreprocessedDocumentResult[];
  catalog: ProductCatalogContext;
  session: EphemeralImageSession;
  languageHint?: string;
  model?: GeminiModelId;
  detail?: GeminiDetailPreset;
  abortSignal?: AbortSignal;
}): Promise<
  ReconciledInvoiceExtraction & {
    usage: GeminiTokenUsage;
    suggestedTaxInclusive: boolean;
  }
> {
  const {
    preprocessedPages,
    catalog,
    session,
    languageHint,
    model = getStoredGeminiModel(),
    detail = getStoredGeminiDetailPreset(),
    abortSignal,
  } = params;

  const t0 = performance.now();
  const maxPages = Math.min(preprocessedPages.length, 4);
  let images: GeminiInlineImagePart[] = [];
  let estimatedImageTokens = 0;

  try {
    // Check server availability cleanly with zero image payload before preparing/uploading images
    const serverReady = await checkGeminiServerAvailability();
    if (!serverReady) {
      throw new GeminiNotConfiguredError();
    }

    for (let i = 0; i < maxPages; i++) {
      if (abortSignal?.aborted) throw new Error('OCR_CANCELLED');
      const prepared = await prepareGeminiImagePart(preprocessedPages[i], session, detail);
      images.push(prepared.part);
      estimatedImageTokens += prepared.estimatedTokens;
    }

    const apiJson = await postToGeminiServerProxy(
      {
        images,
        model,
        languageHint,
        detail,
      },
      abortSignal,
    );

    const { parsed, usage } = parseGeminiGenerateContentResponse(apiJson, estimatedImageTokens);
    return reconcileCompactGeminiInvoice({
      compact: parsed,
      catalog,
      model,
      usage,
      latencyMs: performance.now() - t0,
    });
  } catch (err) {
    if (err instanceof GeminiNotConfiguredError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('OCR_CANCELLED');
    }
    throw new Error(sanitizeErrorMessage(err));
  } finally {
    for (const part of images) {
      part.data = '';
    }
    images = [];
  }
}

/**
 * Reads product name, brand, pack size, and MRP from a single packet-front photo
 * resized to <= 384px (fixed 258 image tokens). Disposes temporary image memory immediately.
 */
export async function extractProductMetaFromPacketFile(
  file: File,
): Promise<GeminiProductLabelResult> {
  const session = new EphemeralImageSession();
  let part: GeminiInlineImagePart | null = null;
  try {
    const serverReady = await checkGeminiServerAvailability();
    if (!serverReady) {
      throw new GeminiNotConfiguredError();
    }

    const rawCanvas = await decodeImageFileToCanvas(file, session, 1024);
    const scale = Math.min(1, 384 / Math.max(1, rawCanvas.width, rawCanvas.height));
    const w = Math.max(1, Math.round(rawCanvas.width * scale));
    const h = Math.max(1, Math.round(rawCanvas.height * scale));
    const smallCanvas = createTempCanvas(w, h, session);
    const ctx = smallCanvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(rawCanvas, 0, 0, w, h);
    }

    const base64 = await canvasToJpegBase64(smallCanvas, 0.8);
    part = { mimeType: 'image/jpeg', data: base64 };
    const model = getStoredGeminiModel();
    const apiJson = await postToGeminiServerProxy({
      images: [part],
      model,
      mode: 'product_label',
    });

    return parseGeminiProductLabelResponse(apiJson);
  } finally {
    if (part) part.data = '';
    await session.dispose();
  }
}
