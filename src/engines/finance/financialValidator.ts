import Decimal from 'decimal.js';
import type { ExtractedInvoiceHeader, ExtractedInvoiceItem } from '@/engines/parser/invoiceFieldExtractor';

export interface OcrCorrectionCandidate {
  rowIndex: number;
  field: 'quantity' | 'purchaseRate' | 'lineTotal';
  parsedValue: number;
  suggestedValue: number;
  reason: string;
}

export interface LineFinancialCheck {
  rowIndex: number;
  computedTaxable: number;
  computedLineTotal: number;
  lineDelta: number;
  isBalanced: boolean;
  candidates: OcrCorrectionCandidate[];
  warning: string | null;
}

export interface InvoiceFinancialValidation {
  computedSubtotal: number;
  computedTaxable: number;
  computedTotalTax: number;
  computedGrandTotal: number;
  headerTotalDelta: number;
  isGrandTotalBalanced: boolean;
  lineChecks: LineFinancialCheck[];
  discrepancies: string[];
  candidates: OcrCorrectionCandidate[];
}

export interface ValidateInvoiceOptions {
  taxInclusive?: boolean;
  toleranceRupees?: number;
}

function generateDecimalShiftCandidates(val: number): number[] {
  const candidates: number[] = [];
  const d = new Decimal(val);
  candidates.push(d.div(10).toDecimalPlaces(2).toNumber());
  candidates.push(d.div(100).toDecimalPlaces(2).toNumber());
  candidates.push(d.mul(10).toDecimalPlaces(2).toNumber());
  return candidates.filter((c) => c > 0 && Number.isFinite(c));
}

function generateDigitConfusionCandidates(val: number): Array<{ value: number; rule: string }> {
  const s = String(val);
  const swaps: Array<[string, string, string]> = [
    ['5', '6', '5↔6 digit confusion'],
    ['8', '3', '8↔3 digit confusion'],
    ['8', '0', '8↔0 digit confusion'],
    ['1', '7', '1↔7 digit confusion'],
    ['0', '9', '0↔9 digit confusion'],
  ];
  const out: Array<{ value: number; rule: string }> = [];
  for (const [a, b, rule] of swaps) {
    if (s.includes(a)) {
      const n = Number(s.replace(a, b));
      if (Number.isFinite(n) && n > 0) out.push({ value: n, rule });
    }
    if (s.includes(b)) {
      const n = Number(s.replace(b, a));
      if (Number.isFinite(n) && n > 0) out.push({ value: n, rule });
    }
  }
  return out;
}

/**
 * Normalizes raw OCR string tokens with letter-to-digit confusions (O->0, I/l->1, S->5, B->8)
 * ONLY when evaluating candidate numeric hypotheses, never mutating approved values silently.
 */
export function suggestNumericFromOcrString(rawText: string): number | null {
  const mapped = rawText
    .replace(/[Oo]/g, '0')
    .replace(/[Il|]/g, '1')
    .replace(/[Ss]/g, '5')
    .replace(/[Bb]/g, '8')
    .replace(/[^0-9.-]/g, '');
  if (!mapped) return null;
  const num = Number(mapped);
  return Number.isFinite(num) ? num : null;
}

/**
 * Deterministic Decimal.js financial reconciliation engine for purchase invoices.
 */
export function validateInvoiceFinancials(
  header: ExtractedInvoiceHeader,
  items: ExtractedInvoiceItem[],
  options: ValidateInvoiceOptions = {},
): InvoiceFinancialValidation {
  const taxInclusive = options.taxInclusive ?? false;
  const tolerance = new Decimal(options.toleranceRupees ?? 1.0);

  let subtotalAcc = new Decimal(0);
  let taxableAcc = new Decimal(0);
  let itemTaxAcc = new Decimal(0);
  const lineChecks: LineFinancialCheck[] = [];
  const discrepancies: string[] = [];
  const allCandidates: OcrCorrectionCandidate[] = [];

  for (const item of items) {
    const paidQty = new Decimal(item.paidQuantity ?? item.quantity ?? 0);
    const rate = new Decimal(item.purchaseRate ?? 0);
    const disc = new Decimal(item.discount ?? 0);
    const taxRate = new Decimal(item.taxRate ?? 0);

    const gross = paidQty.mul(rate);
    const netBeforeOrWithTax = Decimal.max(gross.minus(disc), 0);

    let computedTaxable: Decimal;
    let computedTax: Decimal;
    let computedLineTotal: Decimal;

    if (taxInclusive) {
      computedLineTotal = netBeforeOrWithTax.toDecimalPlaces(2);
      computedTaxable = computedLineTotal
        .div(new Decimal(1).plus(taxRate.div(100)))
        .toDecimalPlaces(2);
      computedTax = computedLineTotal.minus(computedTaxable).toDecimalPlaces(2);
    } else {
      computedTaxable = netBeforeOrWithTax.toDecimalPlaces(2);
      computedTax = computedTaxable.mul(taxRate.div(100)).toDecimalPlaces(2);
      computedLineTotal = computedTaxable.plus(computedTax).toDecimalPlaces(2);
    }

    subtotalAcc = subtotalAcc.plus(computedTaxable);
    taxableAcc = taxableAcc.plus(computedTaxable);
    itemTaxAcc = itemTaxAcc.plus(computedTax);

    const parsedTotal = item.lineTotal !== null ? new Decimal(item.lineTotal) : null;
    const targetCompare = parsedTotal ?? computedLineTotal;
    const lineDelta = parsedTotal
      ? parsedTotal.minus(computedLineTotal).toDecimalPlaces(2)
      : new Decimal(0);

    const isBalanced = parsedTotal !== null && lineDelta.abs().lte(tolerance);
    const rowCandidates: OcrCorrectionCandidate[] = [];
    let warning: string | null = null;

    if (parsedTotal !== null && !isBalanced && paidQty.gt(0) && rate.gt(0)) {
      warning = `Parsed total ₹${parsedTotal.toFixed(2)} differs from qty × rate (+tax) ₹${computedLineTotal.toFixed(2)} by ₹${lineDelta.toFixed(2)}.`;
      discrepancies.push(`Row ${item.rowIndex + 1} (${item.originalDescription}): ${warning}`);

      // Check decimal shift on rate
      for (const shiftedRate of generateDecimalShiftCandidates(rate.toNumber())) {
        const testTotal = new Decimal(paidQty)
          .mul(shiftedRate)
          .minus(disc)
          .mul(taxInclusive ? 1 : new Decimal(1).plus(taxRate.div(100)))
          .toDecimalPlaces(2);
        if (testTotal.minus(targetCompare).abs().lte(tolerance)) {
          rowCandidates.push({
            rowIndex: item.rowIndex,
            field: 'purchaseRate',
            parsedValue: rate.toNumber(),
            suggestedValue: shiftedRate,
            reason: `Possible missing decimal in rate (${rate.toNumber()} → ${shiftedRate}) matches line total ₹${targetCompare.toFixed(2)}.`,
          });
        }
      }

      // Check decimal shift on line total
      for (const shiftedTotal of generateDecimalShiftCandidates(parsedTotal.toNumber())) {
        if (new Decimal(shiftedTotal).minus(computedLineTotal).abs().lte(tolerance)) {
          rowCandidates.push({
            rowIndex: item.rowIndex,
            field: 'lineTotal',
            parsedValue: parsedTotal.toNumber(),
            suggestedValue: shiftedTotal,
            reason: `Possible missing decimal in line total (${parsedTotal.toNumber()} → ${shiftedTotal}).`,
          });
        }
      }

      // Check common digit confusion in quantity
      for (const cand of generateDigitConfusionCandidates(paidQty.toNumber())) {
        const testTotal = new Decimal(cand.value)
          .mul(rate)
          .minus(disc)
          .mul(taxInclusive ? 1 : new Decimal(1).plus(taxRate.div(100)))
          .toDecimalPlaces(2);
        if (testTotal.minus(targetCompare).abs().lte(tolerance)) {
          rowCandidates.push({
            rowIndex: item.rowIndex,
            field: 'quantity',
            parsedValue: paidQty.toNumber(),
            suggestedValue: cand.value,
            reason: `${cand.rule}: qty ${paidQty.toNumber()} → ${cand.value} reconciles row total.`,
          });
        }
      }
    }

    allCandidates.push(...rowCandidates);
    lineChecks.push({
      rowIndex: item.rowIndex,
      computedTaxable: computedTaxable.toNumber(),
      computedLineTotal: computedLineTotal.toNumber(),
      lineDelta: lineDelta.toNumber(),
      isBalanced,
      candidates: rowCandidates,
      warning,
    });
  }

  const headerTax = new Decimal(header.cgst ?? 0)
    .plus(header.sgst ?? 0)
    .plus(header.igst ?? 0)
    .plus(header.cess ?? 0);

  const effectiveTax = headerTax.gt(0) ? headerTax : itemTaxAcc;
  const invDiscount = new Decimal(header.discount ?? 0);
  const addCharges = new Decimal(header.additionalCharges ?? 0);
  const roundOff = new Decimal(header.roundOff ?? 0);

  const computedGrandTotal = taxableAcc
    .minus(invDiscount)
    .plus(effectiveTax)
    .plus(addCharges)
    .plus(roundOff)
    .toDecimalPlaces(2);

  const headerGrand = header.grandTotal !== null ? new Decimal(header.grandTotal) : null;
  const headerTotalDelta = headerGrand
    ? headerGrand.minus(computedGrandTotal).toDecimalPlaces(2)
    : new Decimal(0);
  const isGrandTotalBalanced = headerGrand === null || headerTotalDelta.abs().lte(tolerance);

  if (headerGrand !== null && !isGrandTotalBalanced) {
    discrepancies.push(
      `Invoice Grand Total ₹${headerGrand.toFixed(2)} differs from computed items + taxes ₹${computedGrandTotal.toFixed(2)} by ₹${headerTotalDelta.toFixed(2)}.`,
    );
  }

  return {
    computedSubtotal: subtotalAcc.toDecimalPlaces(2).toNumber(),
    computedTaxable: taxableAcc.toDecimalPlaces(2).toNumber(),
    computedTotalTax: effectiveTax.toDecimalPlaces(2).toNumber(),
    computedGrandTotal: computedGrandTotal.toNumber(),
    headerTotalDelta: headerTotalDelta.toNumber(),
    isGrandTotalBalanced,
    lineChecks,
    discrepancies,
    candidates: allCandidates,
  };
}

/**
 * Deterministic POS line and cart financial calculation using Decimal.js.
 */
export function calculatePosCartTotals(params: {
  items: Array<{
    quantity: number;
    unitPrice: number;
    discountAmount: number;
    taxRate: number;
  }>;
  billDiscountAmount: number;
  isTaxInclusive: boolean;
  autoRoundOff?: boolean;
}) {
  let subtotal = new Decimal(0);
  let itemDiscountTotal = new Decimal(0);
  let taxableAmount = new Decimal(0);
  let cgstAmount = new Decimal(0);
  let sgstAmount = new Decimal(0);

  const lineBreakdowns = params.items.map((item) => {
    const qty = new Decimal(item.quantity);
    const price = new Decimal(item.unitPrice);
    const disc = Decimal.max(new Decimal(item.discountAmount || 0), 0);
    const taxRate = new Decimal(item.taxRate || 0);

    const gross = qty.mul(price).toDecimalPlaces(2);
    let taxable: Decimal;
    let taxAmt: Decimal;
    let lineTotal: Decimal;

    if (params.isTaxInclusive) {
      lineTotal = Decimal.max(gross.minus(disc), 0).toDecimalPlaces(2);
      taxable = lineTotal.div(new Decimal(1).plus(taxRate.div(100))).toDecimalPlaces(2);
      taxAmt = lineTotal.minus(taxable).toDecimalPlaces(2);
    } else {
      taxable = Decimal.max(gross.minus(disc), 0).toDecimalPlaces(2);
      taxAmt = taxable.mul(taxRate.div(100)).toDecimalPlaces(2);
      lineTotal = taxable.plus(taxAmt).toDecimalPlaces(2);
    }

    const halfTax = taxAmt.div(2).toDecimalPlaces(2);
    const otherHalfTax = taxAmt.minus(halfTax).toDecimalPlaces(2);

    subtotal = subtotal.plus(gross);
    itemDiscountTotal = itemDiscountTotal.plus(disc);
    taxableAmount = taxableAmount.plus(taxable);
    cgstAmount = cgstAmount.plus(halfTax);
    sgstAmount = sgstAmount.plus(otherHalfTax);

    return {
      gross: gross.toNumber(),
      taxableValue: taxable.toNumber(),
      cgstAmount: halfTax.toNumber(),
      sgstAmount: otherHalfTax.toNumber(),
      lineTotal: lineTotal.toNumber(),
    };
  });

  const billDisc = Decimal.max(new Decimal(params.billDiscountAmount || 0), 0);
  const rawGrand = Decimal.max(
    taxableAmount.plus(cgstAmount).plus(sgstAmount).minus(billDisc),
    0,
  );
  const roundedGrand = params.autoRoundOff ? rawGrand.toDecimalPlaces(0) : rawGrand.toDecimalPlaces(2);
  const roundOff = roundedGrand.minus(rawGrand).toDecimalPlaces(2);

  return {
    lineBreakdowns,
    subtotal: subtotal.toDecimalPlaces(2).toNumber(),
    itemDiscountTotal: itemDiscountTotal.toDecimalPlaces(2).toNumber(),
    billDiscountAmount: billDisc.toDecimalPlaces(2).toNumber(),
    taxableAmount: taxableAmount.toDecimalPlaces(2).toNumber(),
    cgstAmount: cgstAmount.toDecimalPlaces(2).toNumber(),
    sgstAmount: sgstAmount.toDecimalPlaces(2).toNumber(),
    roundOff: roundOff.toNumber(),
    grandTotal: roundedGrand.toNumber(),
  };
}
