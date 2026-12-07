import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/db/dexie';
import { createDefaultLocalDeviceEntitlement } from '@/services/entitlementService';
import {
  approvePurchaseInvoiceTransaction,
  createOrUpdateLocalProduct,
} from '@/services/inventoryService';
import {
  completePosSaleTransaction,
  processLocalSaleReturn,
} from '@/services/posService';
import {
  recordCustomerPaymentTransaction,
  upsertCustomer,
} from '@/services/operationsService';
import { enqueueSyncOperation } from '@/services/syncEngine';
import type { Business } from '@/types/domain';

const TEST_BIZ: Business = {
  id: 'biz-test-001',
  name: 'Ganesh Kirana Store',
  business_type: 'KIRANA_RETAIL',
  owner_id: 'owner-1',
  phone: '9876543210',
  email: 'owner@ganesh.in',
  address: 'MG Road, Pune',
  city: 'Pune',
  state: 'Maharashtra',
  pincode: '411001',
  gstin: '27ABCDE1234F1Z5',
  is_gst_registered: true,
  currency: 'INR',
  default_language: 'en-hi',
  invoice_prefix: 'INV',
  next_invoice_number: 1,
  upi_vpa: 'ganesh@upi',
  allow_negative_stock: false,
  created_at: new Date().toISOString(),
};

const STORE_ID = 'store-test-001';

describe('Inventory, unit conversions, POS billing, Khata, and Offline Sync', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    await db.businesses.put(TEST_BIZ);
  });

  it('approves purchase invoice atomically with carton-to-packet conversion, weighted avg cost, and duplicate guard', async () => {
    const ent = createDefaultLocalDeviceEntitlement(TEST_BIZ.id);

    // Pre-existing SKU with 10 packets @ Rs 10
    const existing = await createOrUpdateLocalProduct({
      businessId: TEST_BIZ.id,
      storeId: STORE_ID,
      entitlement: ent,
      product: {
        name: 'Parle-G Gold 100g',
        purchase_price: 10,
        selling_price: 12,
        tax_rate: 5,
        base_unit: 'pkt',
      },
      barcode: '8901719101014',
      openingStock: 10,
    });

    // Purchase 2 cartons x 24 packets = 48 packets @ Rs 216/carton (Rs 9/pkt)
    const { purchaseInvoice } = await approvePurchaseInvoiceTransaction({
      businessId: TEST_BIZ.id,
      storeId: STORE_ID,
      entitlement: ent,
      supplier: { id: null, name: 'Biscuit Agency', gstin: '27AAACB1234F1Z2' },
      invoiceNumber: 'BA-2026-01',
      invoiceDate: '2026-12-01',
      dueDate: null,
      subtotal: 432,
      discountAmount: 0,
      taxableAmount: 432,
      cgstAmount: 10.8,
      sgstAmount: 10.8,
      igstAmount: 0,
      cessAmount: 0,
      additionalCharges: 0,
      roundOff: 0,
      grandTotal: 453.6,
      amountPaid: 200,
      isCreditNote: false,
      ocrEngineUsed: 'tesseract-wasm',
      taxConvention: 'EXCLUSIVE',
      items: [
        {
          product_id: existing.id,
          original_description: 'PARLE G GOLD 100G CTN',
          normalized_name: 'Parle-G Gold 100g',
          supplier_sku: 'PG100',
          barcode: '8901719101014',
          hsn_code: '1905',
          brand: 'Parle',
          variant: 'Gold',
          package_size: '100g',
          paid_quantity: 2,
          free_quantity: 0,
          purchase_unit: 'carton',
          conversion_factor: 24,
          base_unit: 'pkt',
          purchase_rate: 216,
          mrp: 12,
          discount_amount: 0,
          tax_rate: 5,
          taxable_value: 432,
          line_total: 453.6,
          batch_number: 'B-NOV26',
          expiry_date: '2027-06-30',
          extraction_confidence: 0.96,
        },
      ],
    });

    expect(purchaseInvoice.payment_status).toBe('PARTIAL');

    const bal = await db.inventory_balances
      .where('[business_id+store_id+product_id]')
      .equals([TEST_BIZ.id, STORE_ID, existing.id])
      .first();

    // 10 + (2 * 24) = 58 packets; WAC = (10*10 + 2*216)/58 = 532/58 = 9.1724
    expect(bal?.current_stock).toBe(58);
    expect(bal?.weighted_avg_cost).toBeCloseTo(9.1724, 3);

    // Supplier outstanding = 453.60 - 200 = 253.60
    const sups = await db.suppliers.where('business_id').equals(TEST_BIZ.id).toArray();
    expect(sups[0].outstanding_balance).toBe(253.6);

    // Duplicate invoice must be rejected
    await expect(
      approvePurchaseInvoiceTransaction({
        businessId: TEST_BIZ.id,
        storeId: STORE_ID,
        entitlement: ent,
        supplier: { id: sups[0].id, name: sups[0].name, gstin: sups[0].gstin },
        invoiceNumber: 'ba-2026-01', // case-insensitive duplicate!
        invoiceDate: '2026-12-01',
        dueDate: null,
        subtotal: 432,
        discountAmount: 0,
        taxableAmount: 432,
        cgstAmount: 10.8,
        sgstAmount: 10.8,
        igstAmount: 0,
        cessAmount: 0,
        additionalCharges: 0,
        roundOff: 0,
        grandTotal: 453.6,
        amountPaid: 0,
        isCreditNote: false,
        ocrEngineUsed: 'tesseract-wasm',
        taxConvention: 'EXCLUSIVE',
        items: [
          {
            product_id: existing.id,
            original_description: 'PARLE G GOLD 100G',
            normalized_name: 'Parle-G Gold 100g',
            supplier_sku: null,
            barcode: null,
            hsn_code: null,
            brand: null,
            variant: null,
            package_size: '100g',
            paid_quantity: 1,
            free_quantity: 0,
            purchase_unit: 'pkt',
            conversion_factor: 1,
            base_unit: 'pkt',
            purchase_rate: 10,
            mrp: 12,
            discount_amount: 0,
            tax_rate: 5,
            taxable_value: 10,
            line_total: 10.5,
            batch_number: null,
            expiry_date: null,
            extraction_confidence: 0.9,
          },
        ],
      }),
    ).rejects.toThrow(/Duplicate invoice/i);
  });

  it('enforces POS stock deductions, UPI manual confirmation, Khata credit + repayments, and sale returns', async () => {
    const ent = createDefaultLocalDeviceEntitlement(TEST_BIZ.id);
    const prod = await createOrUpdateLocalProduct({
      businessId: TEST_BIZ.id,
      storeId: STORE_ID,
      entitlement: ent,
      product: {
        name: 'Aashirvaad Atta 5kg',
        purchase_price: 210,
        selling_price: 250,
        tax_rate: 0,
        base_unit: 'pkt',
      },
      openingStock: 5,
    });

    const customer = await upsertCustomer({
      businessId: TEST_BIZ.id,
      entitlement: ent,
      customer: { name: 'Ramesh Verma', phone: '9988776655', credit_limit: 1000 },
    });

    // Reject unconfirmed UPI payment
    await expect(
      completePosSaleTransaction({
        business: TEST_BIZ,
        storeId: STORE_ID,
        entitlement: ent,
        customerId: customer.id,
        isTaxInclusive: true,
        billDiscountAmount: 0,
        items: [
          {
            product_id: prod.id,
            item_name: prod.name,
            hsn_code: null,
            quantity: 2,
            unit: 'pkt',
            unit_price: 250,
            original_price: 250,
            discount_amount: 0,
            tax_rate: 0,
          },
        ],
        payments: [{ payment_method: 'UPI', amount: 500, upi_confirmed_manually: false }],
      }),
    ).rejects.toThrow(/Confirm UPI payment receipt manually/i);

    // Split payment: 200 Cash + 300 Khata Credit
    const sale = await completePosSaleTransaction({
      business: TEST_BIZ,
      storeId: STORE_ID,
      entitlement: ent,
      customerId: customer.id,
      customerName: customer.name,
      isTaxInclusive: true,
      billDiscountAmount: 0,
      items: [
        {
          product_id: prod.id,
          item_name: prod.name,
          hsn_code: null,
          quantity: 2,
          unit: 'pkt',
          unit_price: 250,
          original_price: 250,
          discount_amount: 0,
          tax_rate: 0,
        },
      ],
      payments: [
        { payment_method: 'CASH', amount: 200 },
        { payment_method: 'CREDIT', amount: 300 },
      ],
    });

    expect(sale.grand_total).toBe(500);
    expect(sale.payment_status).toBe('PARTIAL');

    const balAfterSale = await db.inventory_balances
      .where('[business_id+store_id+product_id]')
      .equals([TEST_BIZ.id, STORE_ID, prod.id])
      .first();
    expect(balAfterSale?.current_stock).toBe(3);

    // Reject overselling when allow_negative_stock = false
    await expect(
      completePosSaleTransaction({
        business: TEST_BIZ,
        storeId: STORE_ID,
        entitlement: ent,
        customerId: null,
        isTaxInclusive: true,
        billDiscountAmount: 0,
        allowNegativeStock: false,
        items: [
          {
            product_id: prod.id,
            item_name: prod.name,
            hsn_code: null,
            quantity: 4,
            unit: 'pkt',
            unit_price: 250,
            original_price: 250,
            discount_amount: 0,
            tax_rate: 0,
          },
        ],
        payments: [{ payment_method: 'CASH', amount: 1000 }],
      }),
    ).rejects.toThrow(/Insufficient stock/i);

    // Return 1 unit -> stock goes 3 -> 4
    await processLocalSaleReturn({
      businessId: TEST_BIZ.id,
      storeId: STORE_ID,
      saleId: sale.id,
      entitlement: ent,
      reason: 'Damaged outer bag',
      refundMethod: 'CASH',
      returnItems: [{ saleItemId: sale.items[0].id, quantity: 1, restock: true }],
    });

    const balAfterReturn = await db.inventory_balances
      .where('[business_id+store_id+product_id]')
      .equals([TEST_BIZ.id, STORE_ID, prod.id])
      .first();
    expect(balAfterReturn?.current_stock).toBe(4);

    // Customer repays 150 out of 300 Khata credit
    const updatedCust = await recordCustomerPaymentTransaction({
      businessId: TEST_BIZ.id,
      customerId: customer.id,
      entitlement: ent,
      amount: 150,
      paymentMethod: 'UPI',
    });
    expect(updatedCust.outstanding_balance).toBe(150);
  });

  it('queues idempotent operations in IndexedDB sync queue', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    await enqueueSyncOperation(TEST_BIZ.id, 'COMPLETE_SALE', { grand_total: 100 }, id);
    await enqueueSyncOperation(TEST_BIZ.id, 'COMPLETE_SALE', { grand_total: 100 }, id);
    const ops = await db.sync_queue.where('business_id').equals(TEST_BIZ.id).toArray();
    expect(ops).toHaveLength(1); // UUID primary key guarantees no duplicates
    expect(ops[0].payload.idempotency_key).toBe(id);
  });
});
