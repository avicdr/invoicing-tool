import Decimal from 'decimal.js';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import QRCode from 'qrcode';
import { db } from '@/db/dexie';
import { generateUuid } from '@/lib/utils';
import { calculatePosCartTotals } from '@/engines/finance/financialValidator';
import { enqueueSyncOperation } from '@/services/syncEngine';
import { assertLocalOperationPermitted } from '@/services/entitlementService';
import type {
  Business,
  BusinessEntitlement,
  PaymentMethod,
  Sale,
  SaleLineRecord,
  SalePaymentRecord,
} from '@/types/domain';

export interface CompletePosSaleInput {
  business: Business;
  storeId: string;
  entitlement: BusinessEntitlement | null;
  customerId: string | null;
  customerName?: string | null;
  isTaxInclusive: boolean;
  billDiscountAmount: number;
  allowNegativeStock?: boolean;
  autoRoundOff?: boolean;
  items: Array<{
    product_id: string | null;
    item_name: string;
    hsn_code: string | null;
    quantity: number;
    unit: string;
    unit_price: number;
    original_price: number;
    discount_amount: number;
    tax_rate: number;
  }>;
  payments: Array<{
    payment_method: PaymentMethod;
    amount: number;
    reference_no?: string;
    upi_confirmed_manually?: boolean;
  }>;
}

export async function completePosSaleTransaction(input: CompletePosSaleInput): Promise<Sale> {
  assertLocalOperationPermitted(input.entitlement);
  if (input.items.length === 0) {
    throw new Error('Cannot complete an empty bill. Add at least one item.');
  }

  // Verify manual UPI confirmation rule
  for (const p of input.payments) {
    if (p.payment_method === 'UPI' && p.amount > 0 && !p.upi_confirmed_manually) {
      throw new Error('Confirm UPI payment receipt manually before completing the bill.');
    }
  }

  const calc = calculatePosCartTotals({
    items: input.items.map((i) => ({
      quantity: i.quantity,
      unitPrice: i.unit_price,
      discountAmount: i.discount_amount,
      taxRate: i.tax_rate,
    })),
    billDiscountAmount: input.billDiscountAmount,
    isTaxInclusive: input.isTaxInclusive,
    autoRoundOff: input.autoRoundOff ?? true,
  });

  const paidSum = input.payments
    .filter((p) => p.payment_method !== 'CREDIT')
    .reduce((acc, p) => acc.plus(p.amount), new Decimal(0))
    .toDecimalPlaces(2);
  const creditSum = input.payments
    .filter((p) => p.payment_method === 'CREDIT')
    .reduce((acc, p) => acc.plus(p.amount), new Decimal(0))
    .toDecimalPlaces(2);

  if (paidSum.plus(creditSum).minus(calc.grandTotal).abs().gt(0.05)) {
    throw new Error(
      `Payment total (₹${paidSum.plus(creditSum).toFixed(2)}) must equal Grand Total (₹${calc.grandTotal.toFixed(2)}).`,
    );
  }

  if (creditSum.gt(0) && !input.customerId) {
    throw new Error('Please select a customer before billing on Khata (Credit).');
  }

  const now = new Date().toISOString();
  const saleId = generateUuid();
  const idempotencyKey = generateUuid();
  const provisionalId = `OFF-${now.slice(2, 10).replace(/-/g, '')}-${saleId.slice(0, 5).toUpperCase()}`;

  const saleRecord = await db.transaction(
    'rw',
    [db.sales, db.inventory_balances, db.stock_movements, db.customers, db.ledger_entries, db.sync_queue],
    async () => {
      const saleLines: SaleLineRecord[] = [];

      for (let i = 0; i < input.items.length; i++) {
        const item = input.items[i];
        const lineCalc = calc.lineBreakdowns[i];
        let wac = 0;

        if (item.product_id) {
          const bal = await db.inventory_balances
            .where('[business_id+store_id+product_id]')
            .equals([input.business.id, input.storeId, item.product_id])
            .first();

          const currentStock = new Decimal(bal?.current_stock ?? 0);
          wac = bal?.weighted_avg_cost ?? 0;
          const nextStock = currentStock.minus(item.quantity).toDecimalPlaces(4);

          if (nextStock.lt(0) && !input.allowNegativeStock) {
            throw new Error(
              `Insufficient stock for ${item.item_name}: available ${currentStock.toNumber()} ${item.unit}.`,
            );
          }

          await db.inventory_balances.put({
            id: bal?.id ?? generateUuid(),
            business_id: input.business.id,
            store_id: input.storeId,
            product_id: item.product_id,
            current_stock: nextStock.toNumber(),
            weighted_avg_cost: wac,
            reserved_stock: bal?.reserved_stock ?? 0,
            last_movement_at: now,
            updated_at: now,
          });

          await db.stock_movements.put({
            id: generateUuid(),
            business_id: input.business.id,
            store_id: input.storeId,
            product_id: item.product_id,
            batch_id: null,
            movement_type: 'SALE_DEDUCTION',
            quantity_delta: -item.quantity,
            unit_cost: wac,
            balance_after: nextStock.toNumber(),
            reference_type: 'SALE',
            reference_id: saleId,
            notes: `Sale ${provisionalId}`,
            reversal_of_id: null,
            created_at: now,
          });
        }

        saleLines.push({
          id: generateUuid(),
          product_id: item.product_id,
          item_name: item.item_name,
          hsn_code: item.hsn_code,
          quantity: item.quantity,
          unit: item.unit,
          unit_price: item.unit_price,
          original_price: item.original_price,
          price_overridden: item.unit_price !== item.original_price,
          discount_amount: item.discount_amount,
          tax_rate: item.tax_rate,
          taxable_value: lineCalc.taxableValue,
          cgst_amount: lineCalc.cgstAmount,
          sgst_amount: lineCalc.sgstAmount,
          line_total: lineCalc.lineTotal,
          cost_price_at_sale: wac,
        });
      }

      if (creditSum.gt(0) && input.customerId) {
        const cust = await db.customers.get(input.customerId);
        if (!cust) throw new Error('Selected customer not found.');
        const nextBal = new Decimal(cust.outstanding_balance).plus(creditSum).toDecimalPlaces(2).toNumber();
        if (cust.credit_limit > 0 && nextBal > cust.credit_limit) {
          throw new Error(
            `Customer credit limit (₹${cust.credit_limit}) would be exceeded (new balance ₹${nextBal}).`,
          );
        }
        await db.customers.update(cust.id, { outstanding_balance: nextBal });
        await db.ledger_entries.put({
          id: generateUuid(),
          business_id: input.business.id,
          party_id: cust.id,
          party_type: 'CUSTOMER',
          entry_type: 'CREDIT_SALE',
          reference_id: saleId,
          debit_amount: creditSum.toNumber(),
          credit_amount: 0,
          balance_after: nextBal,
          payment_method: 'CREDIT',
          notes: `Bill ${provisionalId}`,
          created_at: now,
        });
      }

      const payments: SalePaymentRecord[] = input.payments.map((p) => ({
        payment_method: p.payment_method,
        amount: p.amount,
        reference_no: p.reference_no,
        upi_confirmed_manually: p.upi_confirmed_manually,
      }));

      const sale: Sale = {
        id: saleId,
        business_id: input.business.id,
        store_id: input.storeId,
        customer_id: input.customerId,
        customer_name: input.customerName ?? undefined,
        invoice_number: provisionalId,
        provisional_offline_id: provisionalId,
        is_synced_to_server: false,
        sale_date: now,
        subtotal: calc.subtotal,
        item_discount_total: calc.itemDiscountTotal,
        bill_discount_amount: calc.billDiscountAmount,
        taxable_amount: calc.taxableAmount,
        cgst_amount: calc.cgstAmount,
        sgst_amount: calc.sgstAmount,
        igst_amount: 0,
        round_off: calc.roundOff,
        grand_total: calc.grandTotal,
        paid_amount: paidSum.toNumber(),
        credit_amount: creditSum.toNumber(),
        payment_status: creditSum.eq(0) ? 'PAID' : paidSum.gt(0) ? 'PARTIAL' : 'CREDIT',
        is_tax_inclusive: input.isTaxInclusive,
        status: 'COMPLETED',
        items: saleLines,
        payments,
        created_at: now,
      };

      await db.sales.put(sale);

      await enqueueSyncOperation(
        input.business.id,
        'COMPLETE_SALE',
        {
          local_sale_id: saleId,
          business_id: input.business.id,
          store_id: input.storeId,
          customer_id: input.customerId,
          provisional_offline_id: provisionalId,
          sale_date: now,
          is_tax_inclusive: input.isTaxInclusive,
          bill_discount_amount: calc.billDiscountAmount,
          items: input.items,
          payments,
        },
        idempotencyKey,
      );

      return sale;
    },
  );

  return saleRecord;
}

export async function processLocalSaleReturn(params: {
  businessId: string;
  storeId: string;
  saleId: string;
  entitlement: BusinessEntitlement | null;
  reason: string;
  refundMethod: 'CASH' | 'UPI' | 'CARD' | 'CREDIT_ADJUSTMENT';
  returnItems: Array<{ saleItemId: string; quantity: number; restock: boolean }>;
}): Promise<{ totalRefund: number }> {
  assertLocalOperationPermitted(params.entitlement);
  const sale = await db.sales.get(params.saleId);
  if (!sale || sale.business_id !== params.businessId) {
    throw new Error('Sale invoice not found.');
  }
  if (sale.status === 'REVERSED') {
    throw new Error('This bill has already been reversed.');
  }

  const now = new Date().toISOString();
  let totalRefund = new Decimal(0);

  await db.transaction(
    'rw',
    [db.sales, db.inventory_balances, db.stock_movements, db.customers, db.ledger_entries],
    async () => {
      for (const req of params.returnItems) {
        if (req.quantity <= 0) continue;
        const line = sale.items.find((i) => i.id === req.saleItemId);
        if (!line) continue;
        const qty = Math.min(req.quantity, line.quantity);
        const lineRefund = new Decimal(line.line_total).div(line.quantity).mul(qty).toDecimalPlaces(2);
        totalRefund = totalRefund.plus(lineRefund);

        if (req.restock && line.product_id) {
          const bal = await db.inventory_balances
            .where('[business_id+store_id+product_id]')
            .equals([params.businessId, params.storeId, line.product_id])
            .first();
          const nextStock = new Decimal(bal?.current_stock ?? 0).plus(qty).toDecimalPlaces(4).toNumber();
          await db.inventory_balances.put({
            id: bal?.id ?? generateUuid(),
            business_id: params.businessId,
            store_id: params.storeId,
            product_id: line.product_id,
            current_stock: nextStock,
            weighted_avg_cost: bal?.weighted_avg_cost ?? line.cost_price_at_sale,
            reserved_stock: bal?.reserved_stock ?? 0,
            last_movement_at: now,
            updated_at: now,
          });
          await db.stock_movements.put({
            id: generateUuid(),
            business_id: params.businessId,
            store_id: params.storeId,
            product_id: line.product_id,
            batch_id: null,
            movement_type: 'SALE_RETURN',
            quantity_delta: qty,
            unit_cost: line.cost_price_at_sale,
            balance_after: nextStock,
            reference_type: 'SALE_RETURN',
            reference_id: sale.id,
            notes: `Return on ${sale.invoice_number}: ${params.reason}`,
            reversal_of_id: null,
            created_at: now,
          });
        }
      }

      if (params.refundMethod === 'CREDIT_ADJUSTMENT' && sale.customer_id && totalRefund.gt(0)) {
        const cust = await db.customers.get(sale.customer_id);
        if (cust) {
          const nextBal = new Decimal(cust.outstanding_balance).minus(totalRefund).toDecimalPlaces(2).toNumber();
          await db.customers.update(cust.id, { outstanding_balance: nextBal });
          await db.ledger_entries.put({
            id: generateUuid(),
            business_id: params.businessId,
            party_id: cust.id,
            party_type: 'CUSTOMER',
            entry_type: 'RETURN_CREDIT',
            reference_id: sale.id,
            debit_amount: 0,
            credit_amount: totalRefund.toNumber(),
            balance_after: nextBal,
            payment_method: 'CREDIT_ADJUSTMENT',
            notes: `Return on ${sale.invoice_number}`,
            created_at: now,
          });
        }
      }

      await db.sales.update(sale.id, {
        status: 'PARTIALLY_RETURNED',
      });
    },
  );

  return { totalRefund: totalRefund.toDecimalPlaces(2).toNumber() };
}

export async function generateUpiQrDataUrl(params: {
  upiVpa: string;
  merchantName: string;
  amount: number;
  note: string;
}): Promise<string> {
  const uri = `upi://pay?pa=${encodeURIComponent(params.upiVpa)}&pn=${encodeURIComponent(params.merchantName)}&am=${params.amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent(params.note)}`;
  return QRCode.toDataURL(uri, { width: 220, margin: 1 });
}

export function downloadSaleA4Pdf(sale: Sale, business: Business): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  doc.setFontSize(16);
  doc.text(business.name, 14, 18);
  doc.setFontSize(9);
  const subLines = [
    business.address ?? '',
    [business.city, business.state, business.pincode].filter(Boolean).join(', '),
    business.phone ? `Phone: ${business.phone}` : '',
    business.gstin ? `GSTIN: ${business.gstin}` : 'Composition / Non-GST Retail Bill',
  ].filter(Boolean);
  doc.text(subLines, 14, 24);

  doc.setFontSize(11);
  doc.text(`Invoice: ${sale.invoice_number}`, 140, 18);
  doc.setFontSize(9);
  doc.text(`Date: ${new Date(sale.sale_date).toLocaleString('en-IN')}`, 140, 24);
  if (sale.customer_name) {
    doc.text(`Customer: ${sale.customer_name}`, 140, 30);
  }

  autoTable(doc, {
    startY: 44,
    head: [['#', 'Item', 'HSN', 'Qty', 'Rate', 'Tax%', 'Amount']],
    body: sale.items.map((item, idx) => [
      idx + 1,
      item.item_name,
      item.hsn_code ?? '-',
      `${item.quantity} ${item.unit}`,
      item.unit_price.toFixed(2),
      `${item.tax_rate}%`,
      item.line_total.toFixed(2),
    ]),
    styles: { fontSize: 8.5 },
    headStyles: { fillColor: [15, 118, 110] },
  });

  const finalY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 120;
  doc.setFontSize(9.5);
  doc.text(`Taxable Value: INR ${sale.taxable_amount.toFixed(2)}`, 135, finalY + 10);
  doc.text(`CGST: INR ${sale.cgst_amount.toFixed(2)}`, 135, finalY + 16);
  doc.text(`SGST: INR ${sale.sgst_amount.toFixed(2)}`, 135, finalY + 22);
  doc.setFontSize(11);
  doc.text(`Grand Total: INR ${sale.grand_total.toFixed(2)}`, 135, finalY + 30);

  doc.save(`${sale.invoice_number}.pdf`);
}
