import { describe, expect, it } from 'vitest';
import { reconstructInvoiceLayout } from '@/engines/parser/layoutReconstructor';
import { extractStructuredInvoice } from '@/engines/parser/invoiceFieldExtractor';
import {
  arePackageSizesCompatible,
  matchExtractedProduct,
} from '@/engines/matching/productMatcher';
import type { OcrWord } from '@/engines/ocr/types';
import type { Product } from '@/types/domain';

function makeWord(text: string, x0: number, y0: number, width = 60, conf = 94): OcrWord {
  return {
    text,
    confidence: conf,
    bbox: { x0, y0, x1: x0 + width, y1: y0 + 18 },
  };
}

describe('Geometric invoice layout parser & structured extraction', () => {
  it('separates header metadata, wrapped product rows, scheme qty, and footer totals without misclassifying totals as products', () => {
    const words: OcrWord[] = [
      // Metadata header
      makeWord('SHREE LAXMI DISTRIBUTORS', 40, 20, 260),
      makeWord('GSTIN: 27AAACS1234F1Z5', 40, 48, 220),
      makeWord('Invoice No: SL-2026-884', 40, 76, 200),
      makeWord('Date: 15/11/2026', 450, 76, 140),

      // Table Header
      makeWord('Particulars', 40, 140, 120),
      makeWord('HSN', 340, 140, 50),
      makeWord('Qty', 430, 140, 45),
      makeWord('Rate', 540, 140, 50),
      makeWord('GST%', 650, 140, 50),
      makeWord('Amount', 760, 140, 70),

      // Row 1 (with scheme 10+2 and wrapped second line description)
      makeWord('MAGGI', 40, 180, 70),
      makeWord('MASALA', 120, 180, 70),
      makeWord('70G', 200, 180, 40),
      makeWord('1902', 340, 180, 45),
      makeWord('10+2', 430, 180, 50),
      makeWord('11.50', 540, 180, 55),
      makeWord('12%', 650, 180, 40),
      makeWord('128.80', 760, 180, 70),
      // Wrapped description continuation (no numeric columns)
      makeWord('FAMILY', 40, 206, 65),
      makeWord('PACK', 115, 206, 55),

      // Repeated page header (should be ignored cleanly)
      makeWord('Particulars', 40, 250, 120),
      makeWord('Qty', 430, 250, 45),
      makeWord('Rate', 540, 250, 50),
      makeWord('Amount', 760, 250, 70),

      // Row 2
      makeWord('TATA', 40, 290, 50),
      makeWord('SALT', 100, 290, 50),
      makeWord('1KG', 160, 290, 40),
      makeWord('2501', 340, 290, 45),
      makeWord('20', 430, 290, 35),
      makeWord('22.00', 540, 290, 55),
      makeWord('0%', 650, 290, 35),
      makeWord('440.00', 760, 290, 70),

      // Footer Totals (MUST NOT become product rows)
      makeWord('Freight', 540, 350, 70),
      makeWord('50.00', 760, 350, 60),
      makeWord('CGST', 540, 380, 55),
      makeWord('6.90', 760, 380, 55),
      makeWord('SGST', 540, 410, 55),
      makeWord('6.90', 760, 410, 55),
      makeWord('Grand', 540, 450, 60),
      makeWord('Total', 610, 450, 60),
      makeWord('618.80', 760, 450, 70),
    ];

    const layout = reconstructInvoiceLayout(words, 900, 600);
    const extraction = extractStructuredInvoice(layout);

    expect(extraction.header.supplierName).toBe('SHREE LAXMI DISTRIBUTORS');
    expect(extraction.header.supplierGstin).toBe('27AAACS1234F1Z5');
    expect(extraction.header.invoiceNumber).toBe('SL-2026-884');
    expect(extraction.header.invoiceDate).toBe('2026-11-15');
    expect(extraction.header.additionalCharges).toBe(50);
    expect(extraction.header.grandTotal).toBe(618.8);

    // Exactly 2 real product rows (wrapped line merged, repeated header skipped, footers excluded)
    expect(extraction.items).toHaveLength(2);
    expect(extraction.items[0].originalDescription).toContain('MAGGI MASALA 70G FAMILY PACK');
    expect(extraction.items[0].paidQuantity).toBe(10);
    expect(extraction.items[0].freeQuantity).toBe(2);
    expect(extraction.items[0].quantity).toBe(12);
    expect(extraction.items[0].purchaseRate).toBe(11.5);
    expect(extraction.items[0].packageSize).toBe('70g');
    // Strictly never fabricates missing expiry/batch/MRP
    expect(extraction.items[0].expiryDate).toBeNull();
    expect(extraction.items[0].batchNumber).toBeNull();
    expect(extraction.items[0].mrp).toBeNull();
  });
});

describe('Intelligent product matching with package size protection', () => {
  const catalogProducts: Product[] = [
    {
      id: 'prod-maggi-70',
      business_id: 'biz-1',
      category_id: null,
      name: 'Maggi Masala Noodles 70g',
      normalized_name: 'maggi masala noodles 70g',
      sku: 'MAG-70',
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
      id: 'prod-maggi-280',
      business_id: 'biz-1',
      category_id: null,
      name: 'Maggi Masala Noodles 280g',
      normalized_name: 'maggi masala noodles 280g',
      sku: 'MAG-280',
      brand: 'Nestle',
      variant: 'Masala',
      package_size: '280g',
      hsn_code: '1902',
      tax_rate: 12,
      is_tax_inclusive: true,
      purchase_price: 46,
      selling_price: 56,
      mrp: 56,
      base_unit: 'pkt',
      reorder_threshold: 5,
      track_batches: false,
      is_loose_item: false,
      is_active: true,
      created_at: '',
      updated_at: '',
    },
  ];

  it('matches supplier abbreviation NSTL MAGGI NDLS 70GM to 70g SKU without merging 280g', () => {
    expect(arePackageSizesCompatible('70g', '280g')).toBe(false);
    expect(arePackageSizesCompatible('1kg', '1000g')).toBe(true);

    const match70 = matchExtractedProduct(
      { extractedName: 'NSTL MAGGI NDLS 70GM', packageSize: '70g' },
      { products: catalogProducts, barcodes: [], aliases: [], supplierMappings: [] },
      { autoMatchMinScore: 0.7, suggestMinScore: 0.4 },
    );
    expect(match70.matchedProduct?.id).toBe('prod-maggi-70');

    // A 140g pack must NOT auto-merge into either 70g or 280g
    const match140 = matchExtractedProduct(
      { extractedName: 'MAGGI MASALA NOODLES 140G', packageSize: '140g' },
      { products: catalogProducts, barcodes: [], aliases: [], supplierMappings: [] },
    );
    expect(match140.matchedProduct).toBeNull();
    expect(match140.requiresManualReview).toBe(true);
  });
});
