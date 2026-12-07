import { describe, expect, it } from 'vitest';
import {
  calculatePosCartTotals,
  suggestNumericFromOcrString,
  validateInvoiceFinancials,
} from '@/engines/finance/financialValidator';
import {
  sanitizeImportString,
  sanitizeSpreadsheetCell,
  validateInventoryImportRows,
} from '@/services/excelService';
import { validateBarcodeCheckDigit } from '@/engines/barcode/barcodeService';
import type { ExtractedInvoiceHeader, ExtractedInvoiceItem } from '@/engines/parser/invoiceFieldExtractor';

function makeBaseHeader(grandTotal: number | null = 1180): ExtractedInvoiceHeader {
  return {
    supplierName: 'Mahavir Wholesale',
    supplierAddress: null,
    supplierGstin: '27ABCDE1234F1Z5',
    invoiceNumber: 'INV-101',
    invoiceDate: '2026-11-20',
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
    grandTotal,
    isCreditNote: false,
  };
}

function makeItem(overrides: Partial<ExtractedInvoiceItem>): ExtractedInvoiceItem {
  return {
    rowIndex: 0,
    originalDescription: 'Tata Salt 1kg',
    normalizedName: 'Tata Salt 1kg',
    supplierSku: null,
    barcode: null,
    hsnCode: '2501',
    brand: null,
    variant: null,
    packageSize: '1kg',
    quantity: 10,
    quantityUnit: 'pcs',
    paidQuantity: 10,
    freeQuantity: 0,
    packSize: 1,
    purchaseRate: 20,
    mrp: 28,
    discount: 0,
    taxRate: 0,
    taxableValue: 200,
    lineTotal: 200,
    batchNumber: null,
    manufacturingDate: null,
    expiryDate: null,
    bbox: { x0: 0, y0: 0, x1: 100, y1: 20 },
    fieldConfidence: { description: 95 },
    validationStatus: 'VALID',
    notes: [],
    isNegativeQuantity: false,
    ...overrides,
  };
}

describe('Financial validation & Decimal precision', () => {
  it('computes GST-exclusive invoice reconciliation with zero floating-point drift', () => {
    const header = makeBaseHeader(1180);
    const items = [
      makeItem({
        rowIndex: 0,
        paidQuantity: 10,
        purchaseRate: 100,
        taxRate: 18,
        taxableValue: 1000,
        lineTotal: 1180,
      }),
    ];

    const res = validateInvoiceFinancials(header, items, { taxInclusive: false });
    expect(res.computedTaxable).toBe(1000);
    expect(res.computedTotalTax).toBe(180);
    expect(res.computedGrandTotal).toBe(1180);
    expect(res.isGrandTotalBalanced).toBe(true);
    expect(res.lineChecks[0].isBalanced).toBe(true);
    expect(res.discrepancies).toHaveLength(0);
  });

  it('detects missing decimal OCR error without silently mutating numbers', () => {
    const header = makeBaseHeader(1250);
    const items = [
      makeItem({
        rowIndex: 0,
        paidQuantity: 10,
        purchaseRate: 12500, // OCR missed decimal point (should be 125.00)
        taxRate: 0,
        lineTotal: 1250,
      }),
    ];

    const res = validateInvoiceFinancials(header, items);
    expect(res.lineChecks[0].isBalanced).toBe(false);
    expect(res.discrepancies.length).toBeGreaterThan(0);
    expect(items[0].purchaseRate).toBe(12500); // Never silently altered!
    expect(
      res.candidates.some((c) => c.field === 'purchaseRate' && c.suggestedValue === 125),
    ).toBe(true);
  });

  it('normalizes OCR letter-digit confusions in helper only', () => {
    expect(suggestNumericFromOcrString('1O5.S0')).toBe(105.5);
    expect(suggestNumericFromOcrString('B8I')).toBe(881);
  });

  it('calculates POS cart totals accurately for tax-inclusive and tax-exclusive modes', () => {
    const incl = calculatePosCartTotals({
      items: [{ quantity: 3, unitPrice: 33.33, discountAmount: 0, taxRate: 18 }],
      billDiscountAmount: 0,
      isTaxInclusive: true,
      autoRoundOff: false,
    });
    expect(incl.grandTotal).toBe(99.99);
    expect(Number((incl.taxableAmount + incl.cgstAmount + incl.sgstAmount).toFixed(2))).toBe(99.99);

    const excl = calculatePosCartTotals({
      items: [{ quantity: 2, unitPrice: 100, discountAmount: 10, taxRate: 12 }],
      billDiscountAmount: 5,
      isTaxInclusive: false,
      autoRoundOff: true,
    });
    expect(excl.taxableAmount).toBe(190);
    expect(excl.cgstAmount).toBe(11.4);
    expect(excl.sgstAmount).toBe(11.4);
    expect(excl.grandTotal).toBe(208); // 190 + 22.8 - 5 = 207.8 rounded to 208
  });
});

describe('Excel formula injection protection & validation', () => {
  it('neutralizes formula injection payloads on export and import', () => {
    expect(sanitizeSpreadsheetCell('=CMD("calc")')).toBe('\'=CMD("calc")');
    expect(sanitizeSpreadsheetCell('+SUM(A1:A5)')).toBe("'+SUM(A1:A5)");
    expect(sanitizeSpreadsheetCell('@HYPERLINK("http://evil")')).toBe("'@HYPERLINK(\"http://evil\")");
    expect(sanitizeImportString('=1+1')).toBe('1+1');
  });

  it('validates spreadsheet rows and detects duplicates & invalid values', () => {
    const res = validateInventoryImportRows(
      [
        { Product: 'Parle-G 80g', Barcode: '8901719101014', Stock: 50, Rate: 8, MRP: 10 },
        { Product: 'Parle-G 80g', Barcode: '8901719101014', Stock: 20, Rate: 8, MRP: 10 },
        { Product: 'Invalid Item', Barcode: '12345', Stock: -5, Rate: 10, MRP: 12 },
      ],
      { Product: 'name', Barcode: 'barcode', Stock: 'opening_stock', Rate: 'purchase_price', MRP: 'mrp' },
      new Set(),
      new Set(),
    );
    expect(res.validRows).toHaveLength(1);
    expect(res.duplicateCount).toBe(1);
    expect(res.errors).toHaveLength(2);
  });
});

describe('Barcode check digit verification', () => {
  it('validates standard EAN-13 check digits and preserves leading zeroes', () => {
    expect(validateBarcodeCheckDigit('8901058851298')).toBe(true);
    expect(validateBarcodeCheckDigit('0123456789012')).toBe(true);
    expect(validateBarcodeCheckDigit('8901058851299')).toBe(false);
  });
});
