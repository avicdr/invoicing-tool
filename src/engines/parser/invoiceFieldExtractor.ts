import type { BoundingBox } from '@/engines/ocr/types';
import type { ReconstructedDocumentLayout, ReconstructedTableRow } from './layoutReconstructor';

export type FieldValidationStatus = 'VALID' | 'UNCERTAIN' | 'MISSING' | 'DISCREPANCY';

export interface ExtractedInvoiceHeader {
  supplierName: string | null;
  supplierAddress: string | null;
  supplierGstin: string | null;
  supplierPhone?: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null; // YYYY-MM-DD
  dueDate: string | null;
  currency: string;
  subtotal: number | null;
  discount: number | null;
  taxableAmount: number | null;
  cgst: number | null;
  sgst: number | null;
  igst: number | null;
  cess: number | null;
  additionalCharges: number | null;
  roundOff: number | null;
  grandTotal: number | null;
  isCreditNote: boolean;
}

export interface ExtractedInvoiceItem {
  rowIndex: number;
  originalDescription: string;
  normalizedName: string;
  supplierSku: string | null;
  barcode: string | null;
  hsnCode: string | null;
  brand: string | null;
  variant: string | null;
  packageSize: string | null;
  quantity: number | null;
  quantityUnit: string;
  paidQuantity: number | null;
  freeQuantity: number;
  packSize: number;
  purchaseRate: number | null;
  mrp: number | null;
  discount: number;
  taxRate: number | null;
  taxableValue: number | null;
  lineTotal: number | null;
  batchNumber: string | null;
  manufacturingDate: string | null;
  expiryDate: string | null;
  bbox: BoundingBox;
  fieldConfidence: Record<string, number>;
  validationStatus: FieldValidationStatus;
  notes: string[];
  isNegativeQuantity: boolean;
}

export interface StructuredInvoiceExtraction {
  header: ExtractedInvoiceHeader;
  items: ExtractedInvoiceItem[];
  overallConfidence: number;
  layout: ReconstructedDocumentLayout;
}

const GSTIN_REGEX = /\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1})\b/;

export function normalizeProductNameText(raw: string): string {
  return raw
    .replace(/\bNDLS\b/gi, 'Noodles')
    .replace(/\bNSTL\b/gi, 'Nestle')
    .replace(/(\d+(?:\.\d+)?)\s*(?:gms?|grams?)\b/gi, '$1g')
    .replace(/(\d+(?:\.\d+)?)\s*(?:kgs?)\b/gi, '$1kg')
    .replace(/(\d+(?:\.\d+)?)\s*(?:ltrs?|litres?)\b/gi, '$1l')
    .replace(/(\d+(?:\.\d+)?)\s*(?:ml)\b/gi, '$1ml')
    .replace(/\bGM\b/gi, 'g')
    .replace(/\bGMS\b/gi, 'g')
    .replace(/\bKGS\b/gi, 'kg')
    .replace(/\bLTR\b/gi, 'l')
    .replace(/\bML\b/gi, 'ml')
    .replace(/\bPCS\b/gi, 'pcs')
    .replace(/\bPKT\b/gi, 'pkt')
    .replace(/\bCTN\b/gi, 'ctn')
    .replace(/[^\p{L}\p{N}\s.+-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractPackageSize(text: string): string | null {
  const match = text.match(/\b(\d+(?:\.\d+)?)\s*(kg|g|gm|gms|ml|l|ltr|pcs|pack|pkt)\b/i);
  if (!match) return null;
  let unit = match[2].toLowerCase();
  if (unit === 'gm' || unit === 'gms') unit = 'g';
  if (unit === 'ltr') unit = 'l';
  return `${match[1]}${unit}`;
}

export function parseNumericValue(raw: string | undefined | null): number | null {
  if (!raw) return null;
  // Clean currency symbols and spaces, keep negative sign & digits & dot
  const cleaned = raw
    .replace(/[₹,\s]/g, '')
    .replace(/^(rs\.?|inr)/i, '')
    .replace(/%$/, '');
  const match = cleaned.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) ? num : null;
}

function parseIndianDate(raw: string): string | null {
  const m1 = raw.match(/\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2}|\d{2})\b/);
  if (m1) {
    const day = m1[1].padStart(2, '0');
    const month = m1[2].padStart(2, '0');
    const year = m1[3].length === 2 ? `20${m1[3]}` : m1[3];
    if (Number(month) >= 1 && Number(month) <= 12 && Number(day) >= 1 && Number(day) <= 31) {
      return `${year}-${month}-${day}`;
    }
  }
  const months: Record<string, string> = {
    jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
    jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
  };
  const m2 = raw.match(/\b(\d{1,2})[\s-](jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,-]*(20\d{2})\b/i);
  if (m2) {
    const day = m2[1].padStart(2, '0');
    const mon = months[m2[2].toLowerCase().slice(0, 3)];
    return `${m2[3]}-${mon}-${day}`;
  }
  return null;
}

function parseQuantityAndScheme(rawQty: string | undefined, rawFree: string | undefined): {
  paidQty: number | null;
  freeQty: number;
  unit: string;
} {
  let paidQty: number | null = null;
  let freeQty = parseNumericValue(rawFree) ?? 0;
  let unit = 'pcs';

  if (rawQty) {
    const schemeMatch = rawQty.match(/(-?\d+(?:\.\d+)?)\s*\+\s*(\d+(?:\.\d+)?)/);
    if (schemeMatch) {
      paidQty = Number(schemeMatch[1]);
      freeQty += Number(schemeMatch[2]);
    } else {
      paidQty = parseNumericValue(rawQty);
    }
    const unitMatch = rawQty.match(/\b(pcs|pc|nos|pkt|pkts|box|ctn|carton|kg|g|l|ltr|ml|btl|bottles?)\b/i);
    if (unitMatch) {
      unit = unitMatch[1].toLowerCase();
    }
  }

  return { paidQty, freeQty, unit };
}

function extractFooterNumber(lines: string[], patterns: RegExp[]): number | null {
  for (const line of lines) {
    for (const pat of patterns) {
      if (pat.test(line)) {
        const nums = line.match(/-?\d[\d,]*\.?\d*/g);
        if (nums && nums.length > 0) {
          return parseNumericValue(nums[nums.length - 1]);
        }
      }
    }
  }
  return null;
}

function extractItemFromRow(row: ReconstructedTableRow): ExtractedInvoiceItem {
  const descRaw = row.cells.description?.text?.trim() ?? row.rawText;
  const { paidQty, freeQty, unit: qtyUnit } = parseQuantityAndScheme(
    row.cells.quantity?.text,
    row.cells.freeQty?.text,
  );
  const unitCellText = row.cells.unit?.text?.trim().toLowerCase();
  const unit = unitCellText || qtyUnit || 'pcs';

  const rate = parseNumericValue(row.cells.rate?.text);
  const mrp = parseNumericValue(row.cells.mrp?.text);
  const discount = parseNumericValue(row.cells.discount?.text) ?? 0;
  const taxRate = parseNumericValue(row.cells.taxRate?.text);
  const taxableValue = parseNumericValue(row.cells.taxableValue?.text);
  const lineTotal = parseNumericValue(row.cells.amount?.text);

  // Extract explicit barcode ONLY if a valid 8-14 digit token exists in description/SKU
  const barcodeMatch = descRaw.match(/\b(\d{8}|\d{12}|\d{13}|\d{14})\b/);
  const hsnMatch = (row.cells.hsn?.text ?? '').match(/\b(\d{4,8})\b/);
  const batchText = row.cells.batch?.text?.trim() || null;
  const expText = row.cells.expiry?.text ? parseIndianDate(row.cells.expiry.text) : null;

  const totalQty = paidQty !== null ? paidQty + freeQty : null;

  const fieldConfidence: Record<string, number> = {
    description: row.cells.description?.confidence ?? row.rowConfidence,
    quantity: row.cells.quantity?.confidence ?? (paidQty !== null ? row.rowConfidence : 0),
    purchaseRate: row.cells.rate?.confidence ?? (rate !== null ? row.rowConfidence : 0),
    lineTotal: row.cells.amount?.confidence ?? (lineTotal !== null ? row.rowConfidence : 0),
    taxRate: row.cells.taxRate?.confidence ?? (taxRate !== null ? row.rowConfidence : 0),
  };

  const notes: string[] = [];
  if (paidQty === null) notes.push('Quantity missing or unreadable');
  if (rate === null) notes.push('Purchase rate missing');
  if (lineTotal === null) notes.push('Line total missing');
  if (row.isNegativeQuantity) notes.push('Negative quantity / credit item requires confirmation');

  const minConf = Math.min(
    fieldConfidence.description,
    fieldConfidence.quantity || 100,
    fieldConfidence.purchaseRate || 100,
    fieldConfidence.lineTotal || 100,
  );

  let validationStatus: FieldValidationStatus = 'VALID';
  if (paidQty === null || rate === null || lineTotal === null) {
    validationStatus = 'MISSING';
  } else if (minConf < 72 || row.isNegativeQuantity) {
    validationStatus = 'UNCERTAIN';
  }

  return {
    rowIndex: row.rowIndex,
    originalDescription: descRaw,
    normalizedName: normalizeProductNameText(descRaw),
    supplierSku: null,
    barcode: barcodeMatch ? barcodeMatch[1] : null,
    hsnCode: hsnMatch ? hsnMatch[1] : null,
    brand: null,
    variant: null,
    packageSize: extractPackageSize(descRaw),
    quantity: totalQty,
    quantityUnit: unit,
    paidQuantity: paidQty,
    freeQuantity: freeQty,
    packSize: 1,
    purchaseRate: rate,
    mrp, // strictly null unless printed!
    discount,
    taxRate,
    taxableValue,
    lineTotal,
    batchNumber: batchText, // strictly null unless printed!
    manufacturingDate: null,
    expiryDate: expText, // strictly null unless printed!
    bbox: row.bbox,
    fieldConfidence,
    validationStatus,
    notes,
    isNegativeQuantity: row.isNegativeQuantity,
  };
}

export function extractStructuredInvoice(
  layout: ReconstructedDocumentLayout,
): StructuredInvoiceExtraction {
  const headerTexts = layout.headerLines.map((l) => l.text);
  const fullHeaderText = headerTexts.join('\n');
  const footerTexts = layout.footerLines.map((l) => l.text);

  // Supplier name: first prominent header line that isn't a generic invoice title or GSTIN
  let supplierName: string | null = null;
  for (const line of headerTexts) {
    const lower = line.toLowerCase();
    if (
      line.length >= 3 &&
      !/^(tax\s*invoice|invoice|cash\s*memo|bill\s*of\s*supply|retail\s*invoice|credit\s*note|gstin)/i.test(
        lower,
      ) &&
      !GSTIN_REGEX.test(line)
    ) {
      supplierName = line.replace(/\s+/g, ' ').trim();
      break;
    }
  }

  const gstMatch = fullHeaderText.match(GSTIN_REGEX);
  const invNoMatch = fullHeaderText.match(
    /(?:invoice\s*(?:no|number|#)|bill\s*(?:no|#)|inv\s*no\.?)\s*[:-]?\s*([A-Z0-9/-]{2,30})/i,
  );
  const invDateMatch = fullHeaderText.match(
    /(?:invoice\s*date|bill\s*date|dated?|dt\.?)\s*[:-]?\s*([^\n,;]{6,22})/i,
  );
  const dueDateMatch = fullHeaderText.match(/(?:due\s*date)\s*[:-]?\s*([^\n,;]{6,22})/i);

  const invoiceDate = invDateMatch ? parseIndianDate(invDateMatch[1]) : parseIndianDate(fullHeaderText);
  const dueDate = dueDateMatch ? parseIndianDate(dueDateMatch[1]) : null;

  const addressLines = headerTexts
    .slice(1, 5)
    .filter((l) => l !== supplierName && !GSTIN_REGEX.test(l) && !/invoice\s*no/i.test(l));

  const subtotal = extractFooterNumber(footerTexts, [/\bsub\s*total\b/i, /\btotal\s*amt\b/i]);
  const taxableAmount = extractFooterNumber(footerTexts, [/\btaxable\s*(?:value|amt|amount)\b/i]);
  const discount = extractFooterNumber(footerTexts, [/\b(?:bill|addl|additional)?\s*discount\b/i]);
  const cgst = extractFooterNumber(footerTexts, [/\bcgst\b/i]);
  const sgst = extractFooterNumber(footerTexts, [/\bsgst\b/i]);
  const igst = extractFooterNumber(footerTexts, [/\bigst\b/i]);
  const cess = extractFooterNumber(footerTexts, [/\bcess\b/i]);
  const additionalCharges = extractFooterNumber(footerTexts, [
    /\b(?:freight|transport|delivery|packing)\b/i,
  ]);
  const roundOff = extractFooterNumber(footerTexts, [/\bround\s*off\b/i]);
  const grandTotal = extractFooterNumber(footerTexts, [
    /\bgrand\s*total\b/i,
    /\bnet\s*(?:payable|amount)\b/i,
    /\binvoice\s*total\b/i,
    /\btotal\s*payable\b/i,
  ]);

  const isCreditNote = /\bcredit\s*note\b/i.test(fullHeaderText);

  const items = layout.rows.map(extractItemFromRow);
  const overallConfidence =
    items.length > 0
      ? Number((items.reduce((s, i) => s + (i.fieldConfidence.description || 0), 0) / items.length).toFixed(1))
      : 0;

  return {
    header: {
      supplierName,
      supplierAddress: addressLines.length > 0 ? addressLines.join(', ') : null,
      supplierGstin: gstMatch ? gstMatch[1] : null,
      invoiceNumber: invNoMatch ? invNoMatch[1].trim() : null,
      invoiceDate,
      dueDate,
      currency: 'INR',
      subtotal,
      discount,
      taxableAmount,
      cgst,
      sgst,
      igst,
      cess,
      additionalCharges,
      roundOff,
      grandTotal,
      isCreditNote,
    },
    items,
    overallConfidence,
    layout,
  };
}
