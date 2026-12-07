import * as XLSX from 'xlsx';
import Decimal from 'decimal.js';
import type { ExtractedInvoiceHeader, ExtractedInvoiceItem } from '@/engines/parser/invoiceFieldExtractor';

const FORMULA_TRIGGER_REGEX = /^[=+\-@\t\r]/;

/**
 * Neutralizes Excel/CSV formula injection (CWE-1236) on untrusted string cells.
 */
export function sanitizeSpreadsheetCell(value: unknown): string | number | boolean {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'boolean') return value;
  const str = String(value);
  if (FORMULA_TRIGGER_REGEX.test(str)) {
    return `'${str}`;
  }
  return str;
}

export function sanitizeImportString(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value).trim();
  // Strip leading dangerous formula trigger characters during ingestion
  return str.replace(/^[=+\-@\t\r]+/, '').trim();
}

export interface ParsedSpreadsheetPreview {
  fileName: string;
  headers: string[];
  rows: Array<Record<string, unknown>>;
}

export async function parseSpreadsheetFile(file: File): Promise<ParsedSpreadsheetPreview> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', cellFormula: false, cellHTML: false });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('Spreadsheet contains no sheets.');
  }
  const sheet = workbook.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
  const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
  return {
    fileName: file.name,
    headers,
    rows,
  };
}

export type InventoryImportTargetField =
  | 'name'
  | 'sku'
  | 'barcode'
  | 'category'
  | 'brand'
  | 'variant'
  | 'package_size'
  | 'hsn_code'
  | 'tax_rate'
  | 'purchase_price'
  | 'selling_price'
  | 'mrp'
  | 'base_unit'
  | 'opening_stock'
  | 'reorder_threshold'
  | 'ignore';

export interface ValidatedInventoryImportRow {
  rowNumber: number;
  name: string;
  sku: string | null;
  barcode: string | null;
  category: string | null;
  brand: string | null;
  variant: string | null;
  package_size: string | null;
  hsn_code: string | null;
  tax_rate: number;
  purchase_price: number;
  selling_price: number;
  mrp: number | null;
  base_unit: string;
  opening_stock: number;
  reorder_threshold: number;
}

export interface ImportValidationError {
  rowNumber: number;
  rawName: string;
  reason: string;
}

export function suggestColumnMapping(headers: string[]): Record<string, InventoryImportTargetField> {
  const mapping: Record<string, InventoryImportTargetField> = {};
  for (const h of headers) {
    const low = h.toLowerCase().trim();
    if (/^(product|item|name|product\s*name|item\s*name|particulars)$/.test(low)) mapping[h] = 'name';
    else if (/^(sku|item\s*code|code)$/.test(low)) mapping[h] = 'sku';
    else if (/^(barcode|ean|upc|gtin)$/.test(low)) mapping[h] = 'barcode';
    else if (/^(category|group|dept)$/.test(low)) mapping[h] = 'category';
    else if (/^(brand|company|make)$/.test(low)) mapping[h] = 'brand';
    else if (/^(variant|flavour|flavor|type)$/.test(low)) mapping[h] = 'variant';
    else if (/^(size|pack\s*size|package\s*size|weight)$/.test(low)) mapping[h] = 'package_size';
    else if (/^(hsn|hsn\s*code|sac)$/.test(low)) mapping[h] = 'hsn_code';
    else if (/^(gst|gst%|tax|tax\s*rate|tax%)$/.test(low)) mapping[h] = 'tax_rate';
    else if (/^(rate|purchase\s*price|cost|pur\s*rate|buying\s*price)$/.test(low)) mapping[h] = 'purchase_price';
    else if (/^(selling\s*price|sale\s*price|sp|price)$/.test(low)) mapping[h] = 'selling_price';
    else if (/^(mrp|m\.r\.p)$/.test(low)) mapping[h] = 'mrp';
    else if (/^(unit|uom|base\s*unit)$/.test(low)) mapping[h] = 'base_unit';
    else if (/^(stock|qty|quantity|opening\s*stock|opening\s*qty)$/.test(low)) mapping[h] = 'opening_stock';
    else if (/^(reorder|min\s*stock|reorder\s*level)$/.test(low)) mapping[h] = 'reorder_threshold';
    else mapping[h] = 'ignore';
  }
  return mapping;
}

export function validateInventoryImportRows(
  rows: Array<Record<string, unknown>>,
  mapping: Record<string, InventoryImportTargetField>,
  existingBarcodes: Set<string>,
  existingNames: Set<string>,
): {
  validRows: ValidatedInventoryImportRow[];
  errors: ImportValidationError[];
  duplicateCount: number;
} {
  const validRows: ValidatedInventoryImportRow[] = [];
  const errors: ImportValidationError[] = [];
  let duplicateCount = 0;

  const seenBarcodes = new Set(existingBarcodes);
  const seenNames = new Set(existingNames);

  const reverseMap = new Map<InventoryImportTargetField, string>();
  for (const [col, target] of Object.entries(mapping)) {
    if (target !== 'ignore' && !reverseMap.has(target)) {
      reverseMap.set(target, col);
    }
  }

  const getVal = (row: Record<string, unknown>, field: InventoryImportTargetField) => {
    const col = reverseMap.get(field);
    return col ? row[col] : undefined;
  };

  rows.forEach((row, idx) => {
    const rowNumber = idx + 2;
    const rawName = sanitizeImportString(getVal(row, 'name'));
    if (!rawName) {
      errors.push({ rowNumber, rawName: '', reason: 'Missing required Product Name' });
      return;
    }

    const barcode = sanitizeImportString(getVal(row, 'barcode')) || null;
    const normName = rawName.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

    if ((barcode && seenBarcodes.has(barcode)) || seenNames.has(normName)) {
      duplicateCount += 1;
      errors.push({
        rowNumber,
        rawName,
        reason: barcode && seenBarcodes.has(barcode) ? `Duplicate barcode ${barcode}` : 'Duplicate product name',
      });
      return;
    }

    const purchasePrice = Number(getVal(row, 'purchase_price') || 0);
    const sellingPrice = Number(getVal(row, 'selling_price') || 0);
    const mrpRaw = getVal(row, 'mrp');
    const mrp = mrpRaw !== '' && mrpRaw !== undefined ? Number(mrpRaw) : null;
    const taxRate = Number(getVal(row, 'tax_rate') || 0);
    const openingStock = Number(getVal(row, 'opening_stock') || 0);
    const reorder = Number(getVal(row, 'reorder_threshold') || 5);

    if (
      [purchasePrice, sellingPrice, taxRate, openingStock, reorder].some(
        (n) => !Number.isFinite(n) || n < 0,
      )
    ) {
      errors.push({ rowNumber, rawName, reason: 'Negative or non-numeric price/stock/tax value' });
      return;
    }

    if (barcode) seenBarcodes.add(barcode);
    seenNames.add(normName);

    validRows.push({
      rowNumber,
      name: rawName,
      sku: sanitizeImportString(getVal(row, 'sku')) || null,
      barcode,
      category: sanitizeImportString(getVal(row, 'category')) || null,
      brand: sanitizeImportString(getVal(row, 'brand')) || null,
      variant: sanitizeImportString(getVal(row, 'variant')) || null,
      package_size: sanitizeImportString(getVal(row, 'package_size')) || null,
      hsn_code: sanitizeImportString(getVal(row, 'hsn_code')) || null,
      tax_rate: new Decimal(taxRate).toDecimalPlaces(2).toNumber(),
      purchase_price: new Decimal(purchasePrice).toDecimalPlaces(2).toNumber(),
      selling_price: new Decimal(sellingPrice > 0 ? sellingPrice : purchasePrice).toDecimalPlaces(2).toNumber(),
      mrp: mrp !== null && Number.isFinite(mrp) && mrp >= 0 ? mrp : null,
      base_unit: sanitizeImportString(getVal(row, 'base_unit')).toLowerCase() || 'pcs',
      opening_stock: new Decimal(openingStock).toDecimalPlaces(3).toNumber(),
      reorder_threshold: new Decimal(reorder).toDecimalPlaces(3).toNumber(),
    });
  });

  return { validRows, errors, duplicateCount };
}

export function exportRowsToExcel(
  filename: string,
  sheetName: string,
  rows: Array<Record<string, unknown>>,
): void {
  const sanitizedRows = rows.map((row) => {
    const out: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = sanitizeSpreadsheetCell(v);
    }
    return out;
  });

  const worksheet = XLSX.utils.json_to_sheet(sanitizedRows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName.slice(0, 31));
  XLSX.writeFile(workbook, filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`);
}

export function exportStandaloneInvoiceToExcel(
  header: ExtractedInvoiceHeader,
  items: ExtractedInvoiceItem[],
): void {
  const rows = items.map((item, idx) => ({
    'S.No': idx + 1,
    Supplier: header.supplierName ?? '',
    'Supplier GSTIN': header.supplierGstin ?? '',
    'Invoice No': header.invoiceNumber ?? '',
    'Invoice Date': header.invoiceDate ?? '',
    Description: item.originalDescription,
    HSN: item.hsnCode ?? '',
    Barcode: item.barcode ?? '',
    Qty: item.paidQuantity ?? item.quantity ?? 0,
    Free: item.freeQuantity,
    Unit: item.quantityUnit,
    'Purchase Rate': item.purchaseRate ?? 0,
    MRP: item.mrp ?? '',
    Discount: item.discount,
    'GST %': item.taxRate ?? 0,
    'Taxable Value': item.taxableValue ?? '',
    'Line Total': item.lineTotal ?? 0,
    Batch: item.batchNumber ?? '',
    Expiry: item.expiryDate ?? '',
  }));

  const safeInv = (header.invoiceNumber ?? 'scanned-bill').replace(/[^a-zA-Z0-9_-]/g, '_');
  exportRowsToExcel(`Invoice_${safeInv}.xlsx`, 'Invoice Items', rows);
}
