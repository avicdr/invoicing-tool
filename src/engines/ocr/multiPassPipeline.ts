import { EphemeralImageSession, createTempCanvas } from '@/lib/privacy/ephemeralImage';
import type { PreprocessedDocumentResult } from '@/engines/cv/preprocessingPipeline';
import type { IOcrEngine, OcrProgress, OcrResult } from '@/engines/ocr/types';
import {
  reconstructInvoiceLayout,
  type ReconstructedDocumentLayout,
} from '@/engines/parser/layoutReconstructor';
import {
  extractStructuredInvoice,
  parseNumericValue,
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
import type { SupplierInvoiceTemplate } from '@/types/domain';

export interface MultiPassProgress {
  pass: 1 | 2 | 3 | 4;
  message: string;
  progress: number;
}

export interface ReconciledInvoiceExtraction {
  extraction: StructuredInvoiceExtraction;
  validation: InvoiceFinancialValidation;
  productMatches: Record<number, ProductMatchResult>;
  engineUsed: string;
  totalLatencyMs: number;
  passCount: number;
  reprocessedRows: number[];
}

function cropCanvasRegion(
  src: HTMLCanvasElement,
  bbox: { x0: number; y0: number; x1: number; y1: number },
  paddingPx: number,
  scaleFactor: number,
  session: EphemeralImageSession,
): HTMLCanvasElement {
  const sx = Math.max(0, Math.floor(bbox.x0 - paddingPx));
  const sy = Math.max(0, Math.floor(bbox.y0 - paddingPx));
  const sw = Math.min(src.width - sx, Math.ceil(bbox.x1 - bbox.x0 + paddingPx * 2));
  const sh = Math.min(src.height - sy, Math.ceil(bbox.y1 - bbox.y0 + paddingPx * 2));

  const out = createTempCanvas(
    Math.max(16, Math.round(sw * scaleFactor)),
    Math.max(16, Math.round(sh * scaleFactor)),
    session,
  );
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, out.width, out.height);
  }
  return out;
}

/**
 * Adaptive 4-Pass Document Intelligence Pipeline:
 * - Pass 1: Full corrected document (recommended variant, PSM 3) -> metadata + table region
 * - Pass 2: Focused tabular region OCR (PSM 4/6) when table region is detected
 * - Pass 3: Reprocess ONLY uncertain/mismatched rows using alternative variant & 1.75x upscale
 * - Pass 4: Cross-check competing OCR candidates with Financial Validator + Product Catalog
 */
export async function runAdaptiveMultiPassOcr(params: {
  preprocessed: PreprocessedDocumentResult;
  engine: IOcrEngine;
  languages: string[];
  catalog: ProductCatalogContext;
  supplierTemplate?: SupplierInvoiceTemplate | null;
  session: EphemeralImageSession;
  onProgress?: (p: MultiPassProgress) => void;
  abortSignal?: AbortSignal;
}): Promise<ReconciledInvoiceExtraction> {
  const {
    preprocessed,
    engine,
    languages,
    catalog,
    supplierTemplate,
    session,
    onProgress,
    abortSignal,
  } = params;

  const t0 = performance.now();
  await engine.initialize(languages, (ocrProg: OcrProgress) => {
    onProgress?.({
      pass: 1,
      message: ocrProg.stage,
      progress: Math.min(0.35, ocrProg.progress * 0.35),
    });
  });

  if (abortSignal?.aborted) throw new Error('OCR_CANCELLED');

  // PASS 1: Full page recognition
  const primaryVariant = preprocessed.variants[preprocessed.recommendedVariant];
  onProgress?.({ pass: 1, message: 'Pass 1: Reading document structure & headings', progress: 0.4 });
  const pass1Result = await engine.recognize(primaryVariant, {
    psm: '3',
    preserveInterwordSpaces: true,
  });

  let layout: ReconstructedDocumentLayout = reconstructInvoiceLayout(
    pass1Result.words,
    primaryVariant.width,
    primaryVariant.height,
    supplierTemplate,
  );

  let extraction = extractStructuredInvoice(layout);
  let passCount = 1;

  if (abortSignal?.aborted) throw new Error('OCR_CANCELLED');

  // PASS 2: Focused tabular recognition when table bounding box is identified cleanly
  if (layout.tableBbox && layout.rows.length > 0) {
    passCount = 2;
    onProgress?.({ pass: 2, message: 'Pass 2: Focused table cell extraction', progress: 0.6 });
    const tableHeight = layout.tableBbox.y1 - layout.tableBbox.y0;
    if (tableHeight > 60 && tableHeight < primaryVariant.height * 0.85) {
      const tableCrop = cropCanvasRegion(
        preprocessed.variants.softSharpened,
        layout.tableBbox,
        14,
        1.25,
        session,
      );
      const pass2Result: OcrResult = await engine.recognize(tableCrop, {
        psm: '6',
        preserveInterwordSpaces: true,
      });

      // Translate pass 2 coordinates back to page coordinates
      const pad = 14;
      const ox = Math.max(0, Math.floor(layout.tableBbox.x0 - pad));
      const oy = Math.max(0, Math.floor(layout.tableBbox.y0 - pad));
      const shiftedTableWords = pass2Result.words.map((w) => ({
        ...w,
        bbox: {
          x0: ox + w.bbox.x0 / 1.25,
          y0: oy + w.bbox.y0 / 1.25,
          x1: ox + w.bbox.x1 / 1.25,
          y1: oy + w.bbox.y1 / 1.25,
        },
      }));

      const tableOnlyLayout = reconstructInvoiceLayout(
        [
          ...layout.headerLines.flatMap((l) => l.words),
          ...shiftedTableWords,
          ...layout.footerLines.flatMap((l) => l.words),
        ],
        primaryVariant.width,
        primaryVariant.height,
        supplierTemplate,
      );

      if (tableOnlyLayout.rows.length >= layout.rows.length) {
        const altExtraction = extractStructuredInvoice(tableOnlyLayout);
        if (altExtraction.overallConfidence >= extraction.overallConfidence - 2) {
          layout = tableOnlyLayout;
          extraction = altExtraction;
        }
      }
    }
  }

  if (abortSignal?.aborted) throw new Error('OCR_CANCELLED');

  // PASS 3: Reprocess ONLY uncertain or arithmetically mismatched rows
  let validation = validateInvoiceFinancials(extraction.header, extraction.items);
  const reprocessedRows: number[] = [];
  const altVariant =
    preprocessed.recommendedVariant === 'adaptiveBinary'
      ? preprocessed.variants.enhancedGray
      : preprocessed.variants.adaptiveBinary;

  const uncertainRowIndices = extraction.items
    .filter((item) => {
      const check = validation.lineChecks.find((c) => c.rowIndex === item.rowIndex);
      return (
        item.validationStatus !== 'VALID' ||
        (check && !check.isBalanced) ||
        item.fieldConfidence.description < 72
      );
    })
    .slice(0, 8) // Cap targeted reprocessing for low-memory Android devices
    .map((i) => i.rowIndex);

  if (uncertainRowIndices.length > 0) {
    passCount = 3;
    onProgress?.({
      pass: 3,
      message: `Pass 3: Re-reading ${uncertainRowIndices.length} uncertain row(s)`,
      progress: 0.78,
    });

    for (const rowIdx of uncertainRowIndices) {
      if (abortSignal?.aborted) throw new Error('OCR_CANCELLED');
      const item = extraction.items.find((i) => i.rowIndex === rowIdx);
      if (!item) continue;

      const rowStrip = cropCanvasRegion(altVariant, item.bbox, 10, 1.75, session);
      const retryRes = await engine.recognize(rowStrip, {
        psm: '7',
        preserveInterwordSpaces: true,
      });

      if (retryRes.words.length > 0 && retryRes.confidence > item.fieldConfidence.description) {
        reprocessedRows.push(rowIdx);
        // If retry has cleaner trailing numeric tokens, surface improved values when balanced
        const nums = retryRes.words
          .map((w) => parseNumericValue(w.text))
          .filter((n): n is number => n !== null);

        if (nums.length >= 2 && item.lineTotal === null) {
          const candidateItem: ExtractedInvoiceItem = {
            ...item,
            lineTotal: nums[nums.length - 1],
            purchaseRate: item.purchaseRate ?? nums[nums.length - 2],
            fieldConfidence: {
              ...item.fieldConfidence,
              description: Math.max(item.fieldConfidence.description, retryRes.confidence),
            },
          };
          const idxInArr = extraction.items.findIndex((i) => i.rowIndex === rowIdx);
          if (idxInArr >= 0) extraction.items[idxInArr] = candidateItem;
        }
      }
    }
  }

  // PASS 4: Cross-check final rows with Financial Validation & Catalog Matching
  passCount = Math.max(passCount, 4);
  onProgress?.({
    pass: 4,
    message: 'Pass 4: Validating arithmetic & matching products',
    progress: 0.92,
  });

  validation = validateInvoiceFinancials(extraction.header, extraction.items);
  const productMatches: Record<number, ProductMatchResult> = {};
  for (const item of extraction.items) {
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

  onProgress?.({ pass: 4, message: 'Extraction complete', progress: 1 });

  return {
    extraction,
    validation,
    productMatches,
    engineUsed: engine.id,
    totalLatencyMs: Number((performance.now() - t0).toFixed(1)),
    passCount,
    reprocessedRows,
  };
}
