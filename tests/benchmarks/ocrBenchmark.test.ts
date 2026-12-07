import { describe, expect, it } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import { PNG } from 'pngjs';
import { TesseractOcrEngine } from '@/engines/ocr/tesseractEngine';
import { assessImageQuality } from '@/engines/cv/qualityAssessment';
import { buildEnhancedVariantsFromPixels } from '@/engines/cv/preprocessingPipeline';
import { reconstructInvoiceLayout } from '@/engines/parser/layoutReconstructor';
import { extractStructuredInvoice } from '@/engines/parser/invoiceFieldExtractor';
import { validateInvoiceFinancials } from '@/engines/finance/financialValidator';
import { matchExtractedProduct } from '@/engines/matching/productMatcher';
import type { Product } from '@/types/domain';

interface BenchmarkGroundTruth {
  id: string;
  scenario: string;
  expectedSupplier: string;
  expectedInvoiceNumber: string;
  expectedGrandTotal: number;
  items: Array<{
    name: string;
    qty: number;
    rate: number;
    taxRate: number;
    lineTotal: number;
    expectedCatalogId: string | null;
  }>;
  referenceText: string;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function wordErrorRate(refText: string, hypText: string): number {
  const ref = refText.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const hyp = hypText.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (ref.length === 0) return 0;
  const m = ref.length;
  const n = hyp.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = ref[i - 1] === hyp[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n] / ref.length;
}

function pixelBufferToPngBuffer(width: number, height: number, data: Uint8ClampedArray): Buffer {
  const png = new PNG({ width, height });
  png.data = Buffer.from(data);
  return PNG.sync.write(png);
}

function renderSyntheticInvoice(options: {
  bordered: boolean;
  shadowGradient: boolean;
  skewDeg: number;
  lowContrastNoise: boolean;
}): { pngBuffer: Buffer; width: number; height: number; truth: BenchmarkGroundTruth } {
  const width = 1240;
  const height = 1000;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = options.lowContrastNoise ? '#ececec' : '#ffffff';
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  if (options.skewDeg !== 0) {
    ctx.translate(width / 2, height / 2);
    ctx.rotate((options.skewDeg * Math.PI) / 180);
    ctx.translate(-width / 2, -height / 2);
  }

  ctx.fillStyle = options.lowContrastNoise ? '#555555' : '#111111';
  ctx.font = 'bold 28px sans-serif';
  ctx.fillText('MAHAVIR TRADERS PVT LTD', 60, 75);
  ctx.font = '20px sans-serif';
  ctx.fillText('GSTIN: 27AAACM1234F1Z5', 60, 112);
  ctx.fillText('Invoice No: MT-2026-409', 60, 146);
  ctx.fillText('Date: 20/11/2026', 820, 146);

  const headerY = 230;
  if (options.bordered) {
    ctx.strokeStyle = '#333333';
    ctx.lineWidth = 2;
    ctx.strokeRect(50, headerY - 34, 1140, 340);
    ctx.beginPath();
    ctx.moveTo(50, headerY + 14);
    ctx.lineTo(1190, headerY + 14);
    ctx.stroke();
  }

  ctx.font = 'bold 20px sans-serif';
  ctx.fillText('Item Description', 70, headerY);
  ctx.fillText('HSN', 460, headerY);
  ctx.fillText('Qty', 580, headerY);
  ctx.fillText('Rate', 700, headerY);
  ctx.fillText('GST%', 860, headerY);
  ctx.fillText('Amount', 1020, headerY);

  const rows = [
    { name: 'TATA SALT 1KG', hsn: '2501', qty: 10, rate: 22.0, gst: 0, amt: 220.0, id: 'p1' },
    { name: 'MAGGI MASALA 70G', hsn: '1902', qty: 24, rate: 11.5, gst: 12, amt: 309.12, id: 'p2' },
    { name: 'PARLE G GOLD 100G', hsn: '1905', qty: 15, rate: 8.0, gst: 5, amt: 126.0, id: 'p3' },
    { name: 'SURF EXCEL 500G', hsn: '3402', qty: 8, rate: 62.0, gst: 18, amt: 585.28, id: 'p4' },
  ];

  ctx.font = '20px sans-serif';
  rows.forEach((r, idx) => {
    const y = headerY + 62 + idx * 58;
    ctx.fillText(r.name, 70, y);
    ctx.fillText(r.hsn, 460, y);
    ctx.fillText(String(r.qty), 580, y);
    ctx.fillText(r.rate.toFixed(2), 700, y);
    ctx.fillText(`${r.gst}%`, 860, y);
    ctx.fillText(r.amt.toFixed(2), 1020, y);
  });

  const footerY = 640;
  ctx.font = 'bold 22px sans-serif';
  ctx.fillText('Subtotal', 760, footerY);
  ctx.fillText('1112.00', 1020, footerY);
  ctx.fillText('Total GST', 760, footerY + 42);
  ctx.fillText('128.40', 1020, footerY + 42);
  ctx.font = 'bold 26px sans-serif';
  ctx.fillText('Grand Total', 760, footerY + 95);
  ctx.fillText('1240.40', 1020, footerY + 95);

  ctx.restore();

  if (options.shadowGradient) {
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, 'rgba(0,0,0,0.42)');
    grad.addColorStop(0.55, 'rgba(0,0,0,0.08)');
    grad.addColorStop(1, 'rgba(0,0,0,0.35)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }

  const rawPng = canvas.toBuffer('image/png');
  return {
    pngBuffer: rawPng,
    width,
    height,
    truth: {
      id: options.shadowGradient
        ? 'shadowed_photo'
        : options.skewDeg !== 0
          ? 'skewed_photo'
          : !options.bordered
            ? 'borderless_table'
            : options.lowContrastNoise
              ? 'low_contrast_faint'
              : 'clean_printed_gst',
      scenario: options.shadowGradient
        ? 'Shadowed Photo'
        : options.skewDeg !== 0
          ? `Skewed (${options.skewDeg}°)`
          : !options.bordered
            ? 'Borderless Table'
            : options.lowContrastNoise
              ? 'Faint Print'
              : 'Clean Printed GST',
      expectedSupplier: 'MAHAVIR TRADERS PVT LTD',
      expectedInvoiceNumber: 'MT-2026-409',
      expectedGrandTotal: 1240.4,
      items: rows.map((r) => ({
        name: r.name,
        qty: r.qty,
        rate: r.rate,
        taxRate: r.gst,
        lineTotal: r.amt,
        expectedCatalogId: r.id,
      })),
      referenceText:
        'MAHAVIR TRADERS PVT LTD GSTIN: 27AAACM1234F1Z5 Invoice No: MT-2026-409 Date: 20/11/2026 Item Description HSN Qty Rate GST% Amount TATA SALT 1KG 2501 10 22.00 0% 220.00 MAGGI MASALA 70G 1902 24 11.50 12% 309.12 PARLE G GOLD 100G 1905 15 8.00 5% 126.00 SURF EXCEL 500G 3402 8 62.00 18% 585.28 Subtotal 1112.00 Total GST 128.40 Grand Total 1240.40',
    },
  };
}

const BENCH_CATALOG: Product[] = [
  {
    id: 'p1',
    business_id: 'b',
    category_id: null,
    name: 'Tata Salt 1kg',
    normalized_name: 'tata salt 1kg',
    sku: null,
    brand: 'Tata',
    variant: null,
    package_size: '1kg',
    hsn_code: '2501',
    tax_rate: 0,
    is_tax_inclusive: true,
    purchase_price: 22,
    selling_price: 28,
    mrp: 28,
    base_unit: 'pkt',
    reorder_threshold: 5,
    track_batches: false,
    is_loose_item: false,
    is_active: true,
    created_at: '',
    updated_at: '',
  },
  {
    id: 'p2',
    business_id: 'b',
    category_id: null,
    name: 'Maggi Masala 70g',
    normalized_name: 'maggi masala 70g',
    sku: null,
    brand: 'Nestle',
    variant: 'Masala',
    package_size: '70g',
    hsn_code: '1902',
    tax_rate: 12,
    is_tax_inclusive: true,
    purchase_price: 11.5,
    selling_price: 14,
    mrp: 14,
    base_unit: 'pkt',
    reorder_threshold: 10,
    track_batches: false,
    is_loose_item: false,
    is_active: true,
    created_at: '',
    updated_at: '',
  },
  {
    id: 'p3',
    business_id: 'b',
    category_id: null,
    name: 'Parle G Gold 100g',
    normalized_name: 'parle g gold 100g',
    sku: null,
    brand: 'Parle',
    variant: 'Gold',
    package_size: '100g',
    hsn_code: '1905',
    tax_rate: 5,
    is_tax_inclusive: true,
    purchase_price: 8,
    selling_price: 10,
    mrp: 10,
    base_unit: 'pkt',
    reorder_threshold: 10,
    track_batches: false,
    is_loose_item: false,
    is_active: true,
    created_at: '',
    updated_at: '',
  },
  {
    id: 'p4',
    business_id: 'b',
    category_id: null,
    name: 'Surf Excel 500g',
    normalized_name: 'surf excel 500g',
    sku: null,
    brand: 'Surf Excel',
    variant: null,
    package_size: '500g',
    hsn_code: '3402',
    tax_rate: 18,
    is_tax_inclusive: true,
    purchase_price: 62,
    selling_price: 75,
    mrp: 75,
    base_unit: 'pkt',
    reorder_threshold: 5,
    track_batches: false,
    is_loose_item: false,
    is_active: true,
    created_at: '',
    updated_at: '',
  },
];

describe('Real Tesseract.js WASM OCR & Layout Benchmark Suite', () => {
  it('benchmarks clean printed, borderless, faint, and shadowed invoices with measured CER/WER/field accuracy', async () => {
    const engine = new TesseractOcrEngine();
    await engine.initialize(['eng']);

    const samples = [
      renderSyntheticInvoice({ bordered: true, shadowGradient: false, skewDeg: 0, lowContrastNoise: false }),
      renderSyntheticInvoice({ bordered: false, shadowGradient: false, skewDeg: 0, lowContrastNoise: false }),
      renderSyntheticInvoice({ bordered: true, shadowGradient: true, skewDeg: 0, lowContrastNoise: false }),
      renderSyntheticInvoice({ bordered: true, shadowGradient: false, skewDeg: 0, lowContrastNoise: true }),
      renderSyntheticInvoice({ bordered: true, shadowGradient: false, skewDeg: 3.5, lowContrastNoise: false }),
    ];

    const resultsTable: Array<Record<string, unknown>> = [];
    let cleanNumericExactRate = 0;

    try {
      for (const sample of samples) {
        const heapBefore = process.memoryUsage().heapUsed;
        const decoded = PNG.sync.read(sample.pngBuffer);
        let pixelBuf = {
          width: decoded.width,
          height: decoded.height,
          data: new Uint8ClampedArray(decoded.data),
        };

        const quality = assessImageQuality(pixelBuf);

        // Apply pure-canvas deskew if estimated skew >= 1.5 degrees (matching browser pipeline)
        if (Math.abs(quality.estimatedSkewDeg) >= 1.5) {
          const rotCanvas = createCanvas(decoded.width, decoded.height);
          const rctx = rotCanvas.getContext('2d');
          rctx.fillStyle = '#ffffff';
          rctx.fillRect(0, 0, decoded.width, decoded.height);
          rctx.translate(decoded.width / 2, decoded.height / 2);
          rctx.rotate((-quality.estimatedSkewDeg * Math.PI) / 180);
          const srcCanvas = createCanvas(decoded.width, decoded.height);
          const sctx = srcCanvas.getContext('2d');
          const imgD = sctx.createImageData(decoded.width, decoded.height);
          imgD.data.set(pixelBuf.data);
          sctx.putImageData(imgD, 0, 0);
          rctx.drawImage(srcCanvas, -decoded.width / 2, -decoded.height / 2);
          const deskewedPng = PNG.sync.read(rotCanvas.toBuffer('image/png'));
          pixelBuf = {
            width: deskewedPng.width,
            height: deskewedPng.height,
            data: new Uint8ClampedArray(deskewedPng.data),
          };
        }

        const variants = buildEnhancedVariantsFromPixels(pixelBuf);
        const chosen = variants[quality.recommendedVariant];
        const preprocessedPng = pixelBufferToPngBuffer(chosen.width, chosen.height, chosen.data);

        const ocrRes = await engine.recognize(preprocessedPng, { psm: '6' });
        const layout = reconstructInvoiceLayout(ocrRes.words, pixelBuf.width, pixelBuf.height);
        const extraction = extractStructuredInvoice(layout);
        const finValidation = validateInvoiceFinancials(extraction.header, extraction.items);

        const normalizedHyp = ocrRes.text.replace(/\s+/g, ' ').trim().toLowerCase();
        const normalizedRef = sample.truth.referenceText.replace(/\s+/g, ' ').trim().toLowerCase();
        const cer = levenshtein(normalizedRef, normalizedHyp) / normalizedRef.length;
        const wer = wordErrorRate(normalizedRef, normalizedHyp);

        let qtyHits = 0;
        let rateHits = 0;
        let taxHits = 0;
        let completeRows = 0;
        let matchCorrect = 0;
        let matchAttempted = 0;

        for (let i = 0; i < sample.truth.items.length; i++) {
          const gt = sample.truth.items[i];
          const ext = extraction.items[i];
          if (!ext) continue;
          const qOk = ext.paidQuantity === gt.qty;
          const rOk = ext.purchaseRate !== null && Math.abs(ext.purchaseRate - gt.rate) < 0.05;
          const tOk = ext.taxRate === gt.taxRate;
          if (qOk) qtyHits += 1;
          if (rOk) rateHits += 1;
          if (tOk) taxHits += 1;
          if (qOk && rOk && tOk) completeRows += 1;

          const m = matchExtractedProduct(
            { extractedName: ext.normalizedName, packageSize: ext.packageSize },
            { products: BENCH_CATALOG, barcodes: [], aliases: [], supplierMappings: [] },
          );
          if (m.matchedProduct) {
            matchAttempted += 1;
            if (m.matchedProduct.id === gt.expectedCatalogId) matchCorrect += 1;
          }
        }

        const totalOk =
          extraction.header.grandTotal !== null &&
          Math.abs(extraction.header.grandTotal - sample.truth.expectedGrandTotal) < 0.5;
        const rowRecall = extraction.items.length / sample.truth.items.length;
        const numericAccuracy =
          (qtyHits + rateHits + (totalOk ? 1 : 0)) / (sample.truth.items.length * 2 + 1);

        if (sample.truth.id === 'clean_printed_gst') {
          cleanNumericExactRate = numericAccuracy;
        }

        const heapDeltaMb = Number(
          ((process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024)).toFixed(2),
        );

        resultsTable.push({
          scenario: sample.truth.scenario,
          CER: Number(cer.toFixed(3)),
          WER: Number(wer.toFixed(3)),
          rowRecall: Number(rowRecall.toFixed(2)),
          qtyAcc: Number((qtyHits / sample.truth.items.length).toFixed(2)),
          rateAcc: Number((rateHits / sample.truth.items.length).toFixed(2)),
          taxAcc: Number((taxHits / sample.truth.items.length).toFixed(2)),
          totalExact: totalOk,
          completeRowAcc: Number((completeRows / sample.truth.items.length).toFixed(2)),
          matchPrecision: matchAttempted > 0 ? Number((matchCorrect / matchAttempted).toFixed(2)) : 1,
          balancedRows: finValidation.lineChecks.filter((c) => c.isBalanced).length,
          latencyMs: ocrRes.latencyMs,
          heapDeltaMb,
        });
      }
    } finally {
      await engine.terminate();
    }

    console.log('\n=== MEASURED OCR BENCHMARK REPORT ===');
    console.table(resultsTable);

    // Clean printed invoice target >= 95% numeric accuracy
    expect(cleanNumericExactRate).toBeGreaterThanOrEqual(0.95);
    // Every scenario must detect rows without crashing or leaking
    expect(resultsTable).toHaveLength(5);
  }, 90000);

  it('evaluates thermal receipt and noisy handwritten-style degradation gracefully', async () => {
    const engine = new TesseractOcrEngine();
    await engine.initialize(['eng']);
    try {
      // Narrow 58mm-like thermal receipt
      const thermCanvas = createCanvas(520, 680);
      const tctx = thermCanvas.getContext('2d');
      tctx.fillStyle = '#f9f9f6';
      tctx.fillRect(0, 0, 520, 680);
      tctx.fillStyle = '#222222';
      tctx.font = 'bold 20px monospace';
      tctx.fillText('METRO CASH & CARRY', 40, 50);
      tctx.font = '15px monospace';
      tctx.fillText('Invoice No: TH-908', 40, 82);
      tctx.fillText('Date: 01/12/2026', 40, 108);
      tctx.fillText('Item        Qty   Rate   Amount', 40, 160);
      tctx.fillText('AMUL MILK    4    28.00  112.00', 40, 200);
      tctx.fillText('BREAD BROWN  2    45.00   90.00', 40, 236);
      tctx.fillText('Grand Total              202.00', 40, 300);

      const tPng = thermCanvas.toBuffer('image/png');
      const tRes = await engine.recognize(tPng, { psm: '6' });
      const tLayout = reconstructInvoiceLayout(tRes.words, 520, 680);
      const tExt = extractStructuredInvoice(tLayout);
      expect(tExt.items.length).toBeGreaterThanOrEqual(2);
      expect(tExt.header.grandTotal).toBe(202);

      // Noisy / faint low-resolution sample triggers quality retake recommendation
      const badCanvas = createCanvas(360, 240);
      const bctx = badCanvas.getContext('2d');
      bctx.fillStyle = '#d4d4d4';
      bctx.fillRect(0, 0, 360, 240);
      bctx.fillStyle = '#bbbbbb';
      bctx.font = '16px serif';
      bctx.fillText('Illegible handwritten bill', 30, 120);
      const badPng = PNG.sync.write(
        Object.assign(new PNG({ width: 360, height: 240 }), {
          data: PNG.sync.read(badCanvas.toBuffer('image/png')).data,
        }),
      );
      const badDec = PNG.sync.read(badPng);
      const badQual = assessImageQuality({
        width: badDec.width,
        height: badDec.height,
        data: new Uint8ClampedArray(badDec.data),
      });
      expect(badQual.shouldRecommendRetake).toBe(true);
    } finally {
      await engine.terminate();
    }
  }, 60000);
});
