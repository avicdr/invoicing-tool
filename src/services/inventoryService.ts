import Decimal from 'decimal.js';
import { db } from '@/db/dexie';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';
import { generateUuid } from '@/lib/utils';
import { normalizeProductNameText } from '@/engines/parser/invoiceFieldExtractor';
import { saveLearnedSupplierTemplate } from '@/engines/parser/supplierTemplateEngine';
import { enqueueSyncOperation } from '@/services/syncEngine';
import { assertLocalOperationPermitted } from '@/services/entitlementService';
import type { ReconstructedDocumentLayout } from '@/engines/parser/layoutReconstructor';
import type { ValidatedInventoryImportRow } from '@/services/excelService';
import type {
  BusinessEntitlement,
  InventoryBalance,
  Product,
  PurchaseInvoice,
  StockMovementType,
  Supplier,
} from '@/types/domain';

export interface ApprovedInvoiceItemInput {
  product_id: string | null;
  original_description: string;
  normalized_name: string;
  supplier_sku: string | null;
  barcode: string | null;
  hsn_code: string | null;
  brand: string | null;
  variant: string | null;
  package_size: string | null;
  paid_quantity: number;
  free_quantity: number;
  purchase_unit: string;
  conversion_factor: number;
  base_unit: string;
  purchase_rate: number;
  selling_price?: number | null;
  mrp: number | null;
  discount_amount: number;
  tax_rate: number;
  taxable_value: number;
  line_total: number;
  batch_number: string | null;
  expiry_date: string | null;
  extraction_confidence: number;
}

export interface ApprovePurchaseInvoicePayload {
  businessId: string;
  storeId: string;
  entitlement: BusinessEntitlement | null;
  supplier: {
    id: string | null;
    name: string;
    gstin: string | null;
    phone?: string | null;
    address?: string | null;
  };
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string | null;
  subtotal: number;
  discountAmount: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  cessAmount: number;
  additionalCharges: number;
  roundOff: number;
  grandTotal: number;
  amountPaid: number;
  isCreditNote: boolean;
  ocrEngineUsed: string;
  taxConvention: 'EXCLUSIVE' | 'INCLUSIVE';
  layout?: ReconstructedDocumentLayout;
  items: ApprovedInvoiceItemInput[];
}

export async function createOrUpdateLocalProduct(params: {
  businessId: string;
  storeId: string;
  entitlement: BusinessEntitlement | null;
  product: Partial<Product> & { name: string };
  barcode?: string | null;
  openingStock?: number;
}): Promise<Product> {
  assertLocalOperationPermitted(params.entitlement);
  const now = new Date().toISOString();
  const id = params.product.id ?? generateUuid();
  const normalized = normalizeProductNameText(params.product.name).toLowerCase();

  const record: Product = {
    id,
    business_id: params.businessId,
    category_id: params.product.category_id ?? null,
    name: params.product.name.trim(),
    normalized_name: normalized,
    sku: params.product.sku ?? null,
    brand: params.product.brand ?? null,
    variant: params.product.variant ?? null,
    package_size: params.product.package_size ?? null,
    hsn_code: params.product.hsn_code ?? null,
    tax_rate: Number(params.product.tax_rate ?? 0),
    is_tax_inclusive: params.product.is_tax_inclusive ?? true,
    purchase_price: Number(params.product.purchase_price ?? 0),
    selling_price: Number(params.product.selling_price ?? 0),
    mrp: params.product.mrp ?? null,
    base_unit: params.product.base_unit ?? 'pcs',
    reorder_threshold: Number(params.product.reorder_threshold ?? 5),
    track_batches: params.product.track_batches ?? false,
    is_loose_item: params.product.is_loose_item ?? false,
    is_active: params.product.is_active ?? true,
    created_at: params.product.created_at ?? now,
    updated_at: now,
  };

  await db.transaction(
    'rw',
    [db.products, db.product_barcodes, db.inventory_balances, db.stock_movements, db.sync_queue],
    async () => {
      await db.products.put(record);
      if (params.barcode && params.barcode.trim().length >= 3) {
        const cleanBc = params.barcode.trim();
        const existingBc = await db.product_barcodes
          .where('[business_id+barcode]')
          .equals([params.businessId, cleanBc])
          .first();
        if (!existingBc) {
          await db.product_barcodes.put({
            id: generateUuid(),
            business_id: params.businessId,
            product_id: id,
            barcode: cleanBc,
            barcode_type: cleanBc.length === 13 ? 'EAN_13' : 'CODE_128',
            is_primary: true,
          });
        }
      }

      const existingBal = await db.inventory_balances
        .where('[business_id+store_id+product_id]')
        .equals([params.businessId, params.storeId, id])
        .first();

      if (!existingBal) {
        const openQty = Number(params.openingStock ?? 0);
        await db.inventory_balances.put({
          id: generateUuid(),
          business_id: params.businessId,
          store_id: params.storeId,
          product_id: id,
          current_stock: openQty,
          weighted_avg_cost: record.purchase_price,
          reserved_stock: 0,
          last_movement_at: now,
          updated_at: now,
        });
        if (openQty > 0) {
          await db.stock_movements.put({
            id: generateUuid(),
            business_id: params.businessId,
            store_id: params.storeId,
            product_id: id,
            batch_id: null,
            movement_type: 'OPENING_STOCK',
            quantity_delta: openQty,
            unit_cost: record.purchase_price,
            balance_after: openQty,
            reference_type: 'OPENING_STOCK',
            reference_id: id,
            notes: 'Initial opening stock',
            reversal_of_id: null,
            created_at: now,
          });
        }
      }

      await enqueueSyncOperation(params.businessId, 'UPSERT_PRODUCT', { ...record });
    },
  );

  return record;
}

export async function importValidatedInventoryRows(params: {
  businessId: string;
  storeId: string;
  entitlement: BusinessEntitlement | null;
  rows: ValidatedInventoryImportRow[];
}): Promise<{ importedCount: number }> {
  assertLocalOperationPermitted(params.entitlement, 'excel_import');
  let importedCount = 0;

  for (const row of params.rows) {
    await createOrUpdateLocalProduct({
      businessId: params.businessId,
      storeId: params.storeId,
      entitlement: params.entitlement,
      product: {
        name: row.name,
        sku: row.sku,
        brand: row.brand,
        variant: row.variant,
        package_size: row.package_size,
        hsn_code: row.hsn_code,
        tax_rate: row.tax_rate,
        purchase_price: row.purchase_price,
        selling_price: row.selling_price,
        mrp: row.mrp,
        base_unit: row.base_unit,
        reorder_threshold: row.reorder_threshold,
      },
      barcode: row.barcode,
      openingStock: row.opening_stock,
    });
    importedCount += 1;
  }

  return { importedCount };
}

export async function recordManualStockAdjustment(params: {
  businessId: string;
  storeId: string;
  productId: string;
  entitlement: BusinessEntitlement | null;
  movementType: StockMovementType;
  quantityDelta: number;
  notes: string;
  allowNegativeStock?: boolean;
}): Promise<InventoryBalance> {
  assertLocalOperationPermitted(params.entitlement);
  const now = new Date().toISOString();

  const updated = await db.transaction(
    'rw',
    [db.inventory_balances, db.stock_movements, db.sync_queue],
    async () => {
      let bal = await db.inventory_balances
        .where('[business_id+store_id+product_id]')
        .equals([params.businessId, params.storeId, params.productId])
        .first();

      if (!bal) {
        bal = {
          id: generateUuid(),
          business_id: params.businessId,
          store_id: params.storeId,
          product_id: params.productId,
          current_stock: 0,
          weighted_avg_cost: 0,
          reserved_stock: 0,
          last_movement_at: null,
          updated_at: now,
        };
      }

      const nextStock = new Decimal(bal.current_stock).plus(params.quantityDelta).toDecimalPlaces(4).toNumber();
      if (nextStock < 0 && !params.allowNegativeStock) {
        throw new Error('Adjustment blocked: negative stock is not permitted in store settings.');
      }

      const nextBal: InventoryBalance = {
        ...bal,
        current_stock: nextStock,
        last_movement_at: now,
        updated_at: now,
      };
      await db.inventory_balances.put(nextBal);

      await db.stock_movements.put({
        id: generateUuid(),
        business_id: params.businessId,
        store_id: params.storeId,
        product_id: params.productId,
        batch_id: null,
        movement_type: params.movementType,
        quantity_delta: params.quantityDelta,
        unit_cost: bal.weighted_avg_cost,
        balance_after: nextStock,
        reference_type: 'MANUAL_ADJUSTMENT',
        reference_id: null,
        notes: params.notes,
        reversal_of_id: null,
        created_at: now,
      });

      await enqueueSyncOperation(params.businessId, 'ADJUST_STOCK', {
        business_id: params.businessId,
        store_id: params.storeId,
        product_id: params.productId,
        movement_type: params.movementType,
        quantity_delta: params.quantityDelta,
        notes: params.notes,
      });

      return nextBal;
    },
  );

  return updated;
}

/**
 * Atomically commits an approved purchase invoice locally to IndexedDB
 * (checking duplicate invoices, updating supplier, creating new SKUs, batches,
 * weighted-average inventory balances, append-only stock movements, supplier ledger,
 * and non-image supplier template) AND queues idempotent Supabase RPC execution.
 */
export async function approvePurchaseInvoiceTransaction(
  payload: ApprovePurchaseInvoicePayload,
): Promise<{ purchaseInvoice: PurchaseInvoice }> {
  assertLocalOperationPermitted(payload.entitlement);
  const now = new Date().toISOString();
  const idempotencyKey = generateUuid();

  if (!payload.supplier.name.trim()) {
    throw new Error('Supplier name is required before approving the invoice.');
  }
  if (!payload.invoiceNumber.trim()) {
    throw new Error('Invoice number is required.');
  }
  if (payload.items.length === 0) {
    throw new Error('At least one product row is required to approve an invoice.');
  }

  let resolvedSupplierId = payload.supplier.id;
  const normSupName = payload.supplier.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  const result = await db.transaction(
    'rw',
    [
      db.suppliers,
      db.purchase_invoices,
      db.products,
      db.product_barcodes,
      db.product_aliases,
      db.supplier_product_mappings,
      db.inventory_balances,
      db.inventory_batches,
      db.stock_movements,
      db.ledger_entries,
      db.sync_queue,
    ],
    async () => {
      let supplier: Supplier | undefined;
      if (resolvedSupplierId) {
        supplier = await db.suppliers.get(resolvedSupplierId);
      }
      if (!supplier) {
        const bizSuppliers = await db.suppliers.where('business_id').equals(payload.businessId).toArray();
        supplier = bizSuppliers.find(
          (s) =>
            (payload.supplier.gstin && s.gstin?.toUpperCase() === payload.supplier.gstin.toUpperCase()) ||
            s.normalized_name === normSupName,
        );
      }

      if (!supplier) {
        supplier = {
          id: generateUuid(),
          business_id: payload.businessId,
          name: payload.supplier.name.trim(),
          normalized_name: normSupName,
          gstin: payload.supplier.gstin,
          phone: payload.supplier.phone ?? null,
          email: null,
          address: payload.supplier.address ?? null,
          payment_terms_days: 0,
          outstanding_balance: 0,
          is_active: true,
          created_at: now,
        };
      } else {
        supplier = {
          ...supplier,
          gstin: payload.supplier.gstin ?? supplier.gstin,
          phone: payload.supplier.phone ?? supplier.phone,
          address: payload.supplier.address ?? supplier.address,
        };
      }
      resolvedSupplierId = supplier.id;

      // Duplicate invoice check for supplier
      const existingInvoices = await db.purchase_invoices
        .where('business_id')
        .equals(payload.businessId)
        .filter(
          (inv) =>
            inv.supplier_id === resolvedSupplierId &&
            inv.invoice_number.trim().toLowerCase() === payload.invoiceNumber.trim().toLowerCase() &&
            inv.status !== 'CANCELLED',
        )
        .toArray();

      if (existingInvoices.length > 0) {
        throw new Error(
          `Duplicate invoice detected: #${payload.invoiceNumber} is already approved for ${supplier.name}.`,
        );
      }

      const invoiceId = generateUuid();
      const rpcItems: Array<Record<string, unknown>> = [];

      for (const item of payload.items) {
        let prodId = item.product_id;
        const paidQty = new Decimal(item.paid_quantity);
        const freeQty = new Decimal(item.free_quantity || 0);
        const conv = Decimal.max(new Decimal(item.conversion_factor || 1), 0.0001);
        const baseQty = paidQty.plus(freeQty).mul(conv);
        const unitCost = new Decimal(item.purchase_rate).div(conv).toDecimalPlaces(4);

        if (!prodId) {
          prodId = generateUuid();
          const newProd: Product = {
            id: prodId,
            business_id: payload.businessId,
            category_id: null,
            name: (item.normalized_name || item.original_description).trim(),
            normalized_name: normalizeProductNameText(item.normalized_name || item.original_description).toLowerCase(),
            sku: null,
            brand: item.brand,
            variant: item.variant,
            package_size: item.package_size,
            hsn_code: item.hsn_code,
            tax_rate: item.tax_rate,
            is_tax_inclusive: true,
            purchase_price: unitCost.toNumber(),
            selling_price: item.selling_price ?? item.mrp ?? unitCost.mul(1.15).toDecimalPlaces(2).toNumber(),
            mrp: item.mrp,
            base_unit: item.base_unit || 'pcs',
            reorder_threshold: 5,
            track_batches: Boolean(item.batch_number || item.expiry_date),
            is_loose_item: false,
            is_active: true,
            created_at: now,
            updated_at: now,
          };
          await db.products.put(newProd);

          if (item.barcode) {
            await db.product_barcodes.put({
              id: generateUuid(),
              business_id: payload.businessId,
              product_id: prodId,
              barcode: item.barcode,
              barcode_type: item.barcode.length === 13 ? 'EAN_13' : 'CODE_128',
              is_primary: true,
            });
          }
        } else {
          const existingProd = await db.products.get(prodId);
          if (existingProd) {
            await db.products.update(prodId, {
              purchase_price: unitCost.toNumber(),
              mrp: item.mrp ?? existingProd.mrp,
              updated_at: now,
            });
          }
        }

        const normAlias = normalizeProductNameText(item.original_description).toLowerCase();
        await db.product_aliases.put({
          id: generateUuid(),
          business_id: payload.businessId,
          product_id: prodId,
          alias_name: item.original_description,
          normalized_alias: normAlias,
          confirmed_count: 1,
        });

        await db.supplier_product_mappings.put({
          id: generateUuid(),
          business_id: payload.businessId,
          supplier_id: resolvedSupplierId,
          product_id: prodId,
          supplier_sku: item.supplier_sku,
          supplier_product_name: item.original_description,
          normalized_supplier_name: normAlias,
          default_purchase_unit: item.purchase_unit,
          conversion_factor: conv.toNumber(),
          last_purchase_rate: item.purchase_rate,
          last_purchased_at: now,
          confirmed_count: 1,
        });

        let batchId: string | null = null;
        if (item.batch_number || item.expiry_date) {
          batchId = generateUuid();
          await db.inventory_batches.put({
            id: batchId,
            business_id: payload.businessId,
            store_id: payload.storeId,
            product_id: prodId,
            batch_number: item.batch_number ?? `B-${now.slice(0, 10)}`,
            manufacturing_date: null,
            expiry_date: item.expiry_date,
            purchase_rate: unitCost.toNumber(),
            mrp: item.mrp,
            initial_qty: payload.isCreditNote ? -baseQty.abs().toNumber() : baseQty.toNumber(),
            remaining_qty: payload.isCreditNote ? 0 : baseQty.toNumber(),
            created_at: now,
          });
        }

        const curBal = await db.inventory_balances
          .where('[business_id+store_id+product_id]')
          .equals([payload.businessId, payload.storeId, prodId])
          .first();

        const oldStock = new Decimal(curBal?.current_stock ?? 0);
        const oldWac = new Decimal(curBal?.weighted_avg_cost ?? 0);
        const delta = payload.isCreditNote ? baseQty.abs().negated() : baseQty;
        const newStock = oldStock.plus(delta).toDecimalPlaces(4);

        let newWac = oldWac;
        if (!payload.isCreditNote && newStock.gt(0)) {
          const totalCost = Decimal.max(oldStock, 0)
            .mul(oldWac)
            .plus(paidQty.mul(item.purchase_rate));
          const totalQty = Decimal.max(oldStock, 0).plus(baseQty);
          newWac = totalQty.gt(0) ? totalCost.div(totalQty).toDecimalPlaces(4) : unitCost;
        } else if (newWac.eq(0)) {
          newWac = unitCost;
        }

        await db.inventory_balances.put({
          id: curBal?.id ?? generateUuid(),
          business_id: payload.businessId,
          store_id: payload.storeId,
          product_id: prodId,
          current_stock: newStock.toNumber(),
          weighted_avg_cost: newWac.toNumber(),
          reserved_stock: curBal?.reserved_stock ?? 0,
          last_movement_at: now,
          updated_at: now,
        });

        await db.stock_movements.put({
          id: generateUuid(),
          business_id: payload.businessId,
          store_id: payload.storeId,
          product_id: prodId,
          batch_id: batchId,
          movement_type: payload.isCreditNote ? 'PURCHASE_RETURN' : 'PURCHASE_RECEIPT',
          quantity_delta: delta.toNumber(),
          unit_cost: unitCost.toNumber(),
          balance_after: newStock.toNumber(),
          reference_type: 'PURCHASE_INVOICE',
          reference_id: invoiceId,
          notes: `Purchase Invoice #${payload.invoiceNumber}`,
          reversal_of_id: null,
          created_at: now,
        });

        rpcItems.push({
          ...item,
          product_id: prodId,
        });
      }

      const nextSupBal = payload.isCreditNote
        ? new Decimal(supplier.outstanding_balance).minus(Math.abs(payload.grandTotal)).toDecimalPlaces(2).toNumber()
        : new Decimal(supplier.outstanding_balance)
            .plus(new Decimal(payload.grandTotal).minus(payload.amountPaid))
            .toDecimalPlaces(2)
            .toNumber();

      await db.suppliers.put({ ...supplier, outstanding_balance: nextSupBal });

      const purchaseInvoice: PurchaseInvoice = {
        id: invoiceId,
        business_id: payload.businessId,
        store_id: payload.storeId,
        supplier_id: resolvedSupplierId,
        supplier_name: supplier.name,
        invoice_number: payload.invoiceNumber.trim(),
        invoice_date: payload.invoiceDate,
        due_date: payload.dueDate,
        currency: 'INR',
        subtotal: payload.subtotal,
        discount_amount: payload.discountAmount,
        taxable_amount: payload.taxableAmount,
        cgst_amount: payload.cgstAmount,
        sgst_amount: payload.sgstAmount,
        igst_amount: payload.igstAmount,
        cess_amount: payload.cessAmount,
        additional_charges: payload.additionalCharges,
        round_off: payload.roundOff,
        grand_total: payload.grandTotal,
        amount_paid: payload.amountPaid,
        payment_status:
          payload.amountPaid <= 0
            ? 'UNPAID'
            : payload.amountPaid < payload.grandTotal
              ? 'PARTIAL'
              : 'PAID',
        status: 'APPROVED',
        is_credit_note: payload.isCreditNote,
        ocr_engine_used: payload.ocrEngineUsed,
        created_at: now,
      };
      await db.purchase_invoices.put(purchaseInvoice);

      await db.ledger_entries.put({
        id: generateUuid(),
        business_id: payload.businessId,
        party_id: resolvedSupplierId,
        party_type: 'SUPPLIER',
        entry_type: payload.isCreditNote ? 'PURCHASE_RETURN' : 'PURCHASE_INVOICE',
        reference_id: invoiceId,
        debit_amount: payload.isCreditNote ? Math.abs(payload.grandTotal) : payload.amountPaid,
        credit_amount: payload.isCreditNote ? 0 : payload.grandTotal,
        balance_after: nextSupBal,
        payment_method: payload.amountPaid > 0 ? 'CASH' : null,
        notes: `Invoice #${payload.invoiceNumber}`,
        created_at: now,
      });

      const rpcPayload = {
        business_id: payload.businessId,
        store_id: payload.storeId,
        supplier: {
          id: resolvedSupplierId,
          name: supplier.name,
          gstin: supplier.gstin,
          phone: supplier.phone,
          address: supplier.address,
        },
        invoice_number: payload.invoiceNumber.trim(),
        invoice_date: payload.invoiceDate,
        due_date: payload.dueDate,
        subtotal: payload.subtotal,
        discount_amount: payload.discountAmount,
        taxable_amount: payload.taxableAmount,
        cgst_amount: payload.cgstAmount,
        sgst_amount: payload.sgstAmount,
        igst_amount: payload.igstAmount,
        cess_amount: payload.cessAmount,
        additional_charges: payload.additionalCharges,
        round_off: payload.roundOff,
        grand_total: payload.grandTotal,
        amount_paid: payload.amountPaid,
        is_credit_note: payload.isCreditNote,
        ocr_engine_used: payload.ocrEngineUsed,
        items: rpcItems,
      };

      await enqueueSyncOperation(
        payload.businessId,
        'APPROVE_PURCHASE_INVOICE',
        rpcPayload,
        idempotencyKey,
      );

      return { purchaseInvoice, supplierName: supplier.name };
    },
  );

  // Learn structural non-image supplier template outside transaction
  if (payload.layout && resolvedSupplierId) {
    await saveLearnedSupplierTemplate({
      businessId: payload.businessId,
      supplierId: resolvedSupplierId,
      supplierName: result.supplierName,
      layout: payload.layout,
      taxConvention: payload.taxConvention,
    });
  }

  // Trigger background scan usage increment when Supabase is connected
  const client = getSupabaseClient();
  if (client && isSupabaseConfigured() && navigator.onLine) {
    void client.rpc('record_invoice_scan_usage', {
      p_business_id: payload.businessId,
      p_idempotency_key: idempotencyKey,
    });
  }

  return { purchaseInvoice: result.purchaseInvoice };
}
