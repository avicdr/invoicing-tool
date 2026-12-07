import Decimal from 'decimal.js';
import { db } from '@/db/dexie';
import { generateUuid } from '@/lib/utils';
import { enqueueSyncOperation } from '@/services/syncEngine';
import { assertLocalOperationPermitted } from '@/services/entitlementService';
import type {
  BusinessEntitlement,
  Customer,
  Expense,
  PurchaseOrder,
  Supplier,
} from '@/types/domain';

export async function upsertCustomer(params: {
  businessId: string;
  entitlement: BusinessEntitlement | null;
  customer: Partial<Customer> & { name: string };
}): Promise<Customer> {
  assertLocalOperationPermitted(params.entitlement);
  const now = new Date().toISOString();
  const existing = params.customer.id ? await db.customers.get(params.customer.id) : undefined;
  const record: Customer = {
    id: existing?.id ?? generateUuid(),
    business_id: params.businessId,
    name: params.customer.name.trim(),
    phone: params.customer.phone?.trim() || null,
    email: params.customer.email?.trim() || null,
    address: params.customer.address?.trim() || null,
    gstin: params.customer.gstin?.trim().toUpperCase() || null,
    credit_limit: Number(params.customer.credit_limit ?? existing?.credit_limit ?? 0),
    payment_due_days: Number(params.customer.payment_due_days ?? existing?.payment_due_days ?? 30),
    outstanding_balance: existing?.outstanding_balance ?? Number(params.customer.outstanding_balance ?? 0),
    is_active: true,
    created_at: existing?.created_at ?? now,
  };
  await db.customers.put(record);
  return record;
}

export async function recordCustomerPaymentTransaction(params: {
  businessId: string;
  customerId: string;
  entitlement: BusinessEntitlement | null;
  amount: number;
  paymentMethod: 'CASH' | 'UPI' | 'CARD';
  notes?: string;
}): Promise<Customer> {
  assertLocalOperationPermitted(params.entitlement, 'customer_khata');
  if (params.amount <= 0) throw new Error('Payment amount must be greater than zero.');
  const now = new Date().toISOString();

  return db.transaction('rw', [db.customers, db.ledger_entries, db.sync_queue], async () => {
    const cust = await db.customers.get(params.customerId);
    if (!cust || cust.business_id !== params.businessId) {
      throw new Error('Customer not found.');
    }
    const nextBal = new Decimal(cust.outstanding_balance).minus(params.amount).toDecimalPlaces(2).toNumber();
    const updated: Customer = { ...cust, outstanding_balance: nextBal };
    await db.customers.put(updated);

    await db.ledger_entries.put({
      id: generateUuid(),
      business_id: params.businessId,
      party_id: cust.id,
      party_type: 'CUSTOMER',
      entry_type: 'PAYMENT_RECEIVED',
      reference_id: null,
      debit_amount: 0,
      credit_amount: params.amount,
      balance_after: nextBal,
      payment_method: params.paymentMethod,
      notes: params.notes || 'Khata payment received',
      created_at: now,
    });

    await enqueueSyncOperation(params.businessId, 'RECORD_CUSTOMER_PAYMENT', {
      business_id: params.businessId,
      customer_id: cust.id,
      amount: params.amount,
      payment_method: params.paymentMethod,
      notes: params.notes || 'Khata payment received',
    });

    return updated;
  });
}

export async function upsertSupplier(params: {
  businessId: string;
  entitlement: BusinessEntitlement | null;
  supplier: Partial<Supplier> & { name: string };
}): Promise<Supplier> {
  assertLocalOperationPermitted(params.entitlement);
  const now = new Date().toISOString();
  const existing = params.supplier.id ? await db.suppliers.get(params.supplier.id) : undefined;
  const record: Supplier = {
    id: existing?.id ?? generateUuid(),
    business_id: params.businessId,
    name: params.supplier.name.trim(),
    normalized_name: params.supplier.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(),
    gstin: params.supplier.gstin?.trim().toUpperCase() || null,
    phone: params.supplier.phone?.trim() || null,
    email: params.supplier.email?.trim() || null,
    address: params.supplier.address?.trim() || null,
    payment_terms_days: Number(params.supplier.payment_terms_days ?? existing?.payment_terms_days ?? 0),
    outstanding_balance: existing?.outstanding_balance ?? Number(params.supplier.outstanding_balance ?? 0),
    is_active: true,
    created_at: existing?.created_at ?? now,
  };
  await db.suppliers.put(record);
  return record;
}

export async function recordSupplierPaymentTransaction(params: {
  businessId: string;
  supplierId: string;
  entitlement: BusinessEntitlement | null;
  amount: number;
  paymentMethod: 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'CARD';
  notes?: string;
}): Promise<Supplier> {
  assertLocalOperationPermitted(params.entitlement);
  if (params.amount <= 0) throw new Error('Payment amount must be greater than zero.');
  const now = new Date().toISOString();

  return db.transaction('rw', [db.suppliers, db.ledger_entries, db.sync_queue], async () => {
    const sup = await db.suppliers.get(params.supplierId);
    if (!sup || sup.business_id !== params.businessId) throw new Error('Supplier not found.');
    const nextBal = new Decimal(sup.outstanding_balance).minus(params.amount).toDecimalPlaces(2).toNumber();
    const updated: Supplier = { ...sup, outstanding_balance: nextBal };
    await db.suppliers.put(updated);

    await db.ledger_entries.put({
      id: generateUuid(),
      business_id: params.businessId,
      party_id: sup.id,
      party_type: 'SUPPLIER',
      entry_type: 'PAYMENT_MADE',
      reference_id: null,
      debit_amount: params.amount,
      credit_amount: 0,
      balance_after: nextBal,
      payment_method: params.paymentMethod,
      notes: params.notes || 'Supplier payment made',
      created_at: now,
    });

    await enqueueSyncOperation(params.businessId, 'RECORD_SUPPLIER_PAYMENT', {
      business_id: params.businessId,
      supplier_id: sup.id,
      amount: params.amount,
      payment_method: params.paymentMethod,
      notes: params.notes || 'Supplier payment made',
    });

    return updated;
  });
}

export async function addExpenseRecord(params: {
  businessId: string;
  storeId: string;
  entitlement: BusinessEntitlement | null;
  category: string;
  description: string;
  amount: number;
  expenseDate: string;
  paymentMethod: Expense['payment_method'];
}): Promise<Expense> {
  assertLocalOperationPermitted(params.entitlement);
  const now = new Date().toISOString();
  const expense: Expense = {
    id: generateUuid(),
    business_id: params.businessId,
    store_id: params.storeId,
    category: params.category.trim(),
    description: params.description.trim(),
    amount: new Decimal(params.amount).toDecimalPlaces(2).toNumber(),
    expense_date: params.expenseDate,
    payment_method: params.paymentMethod,
    reference_no: null,
    created_at: now,
  };
  await db.expenses.put(expense);
  await enqueueSyncOperation(params.businessId, 'CREATE_EXPENSE', { ...expense });
  return expense;
}

export async function createPurchaseOrder(params: {
  businessId: string;
  storeId: string;
  supplierId: string;
  supplierName: string;
  expectedDate: string | null;
  notes: string | null;
  items: PurchaseOrder['items'];
}): Promise<PurchaseOrder> {
  const now = new Date().toISOString();
  const po: PurchaseOrder = {
    id: generateUuid(),
    business_id: params.businessId,
    store_id: params.storeId,
    supplier_id: params.supplierId,
    supplier_name: params.supplierName,
    po_number: `PO-${now.slice(2, 10).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
    status: 'DRAFT',
    expected_date: params.expectedDate,
    notes: params.notes,
    total_estimated: params.items
      .reduce((acc, i) => acc.plus(i.estimated_total), new Decimal(0))
      .toDecimalPlaces(2)
      .toNumber(),
    items: params.items,
    created_at: now,
  };
  await db.purchase_orders.put(po);
  return po;
}

/**
 * Generates a manually initiated WhatsApp share link (zero paid APIs, no automated spam).
 */
export function buildWhatsAppKhataShareUrl(params: {
  phone: string | null;
  customerName: string;
  businessName: string;
  outstandingBalance: number;
}): string {
  const digits = (params.phone ?? '').replace(/\D/g, '');
  const formattedPhone = digits.length === 10 ? `91${digits}` : digits;
  const msg = `Namaste ${params.customerName}, your current Khata balance at ${params.businessName} is INR ${params.outstandingBalance.toFixed(2)}. Thank you!`;
  return formattedPhone
    ? `https://wa.me/${formattedPhone}?text=${encodeURIComponent(msg)}`
    : `https://wa.me/?text=${encodeURIComponent(msg)}`;
}

export interface BusinessAnalyticsSnapshot {
  todaySales: number;
  weeklySales: number;
  monthlySales: number;
  monthlyGrossProfit: number;
  monthlyExpenses: number;
  monthlyOperatingProfit: number;
  cashCollectedToday: number;
  inventoryValuation: number;
  totalProducts: number;
  lowStockProducts: number;
  outOfStockProducts: number;
  expiringSoonBatches: number;
  customerOutstanding: number;
  supplierOutstanding: number;
  bestSellingProducts: Array<{ name: string; qtySold: number; revenue: number }>;
  slowMovingProducts: Array<{ name: string; currentStock: number; daysSinceLastSale: number | null }>;
  paymentBreakdown: Array<{ method: string; amount: number }>;
  lowMarginWarnings: Array<{ name: string; marginPct: number }>;
  stockRunwayInsights: Array<{ name: string; stock: number; estimatedDaysLeft: number | null }>;
}

/**
 * Computes deterministic, verified analytics directly from IndexedDB records.
 * Clearly distinguishes Revenue, Gross Profit, Cash Collected, and Operating Profit.
 */
export async function computeBusinessAnalytics(
  businessId: string,
  slowMovingDays = 30,
  expiryAlertDays = 30,
): Promise<BusinessAnalyticsSnapshot> {
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const weekAgoMs = now.getTime() - 7 * 86400000;
  const monthStartStr = `${now.toISOString().slice(0, 7)}-01`;
  const slowCutoffMs = now.getTime() - slowMovingDays * 86400000;
  const expiryCutoffIso = new Date(now.getTime() + expiryAlertDays * 86400000)
    .toISOString()
    .slice(0, 10);

  const [products, balances, batches, sales, customers, suppliers, expenses] = await Promise.all([
    db.products.where('business_id').equals(businessId).filter((p) => p.is_active).toArray(),
    db.inventory_balances.where('business_id').equals(businessId).toArray(),
    db.inventory_batches.where('business_id').equals(businessId).toArray(),
    db.sales.where('business_id').equals(businessId).filter((s) => s.status !== 'REVERSED').toArray(),
    db.customers.where('business_id').equals(businessId).toArray(),
    db.suppliers.where('business_id').equals(businessId).toArray(),
    db.expenses.where('business_id').equals(businessId).toArray(),
  ]);

  const balByProduct = new Map(balances.map((b) => [b.product_id, b]));
  let inventoryValuation = new Decimal(0);
  let lowStockProducts = 0;
  let outOfStockProducts = 0;
  const lowMarginWarnings: Array<{ name: string; marginPct: number }> = [];

  for (const p of products) {
    const bal = balByProduct.get(p.id);
    const stock = bal?.current_stock ?? 0;
    const cost = bal?.weighted_avg_cost ?? p.purchase_price;
    if (stock > 0) {
      inventoryValuation = inventoryValuation.plus(new Decimal(stock).mul(cost));
    }
    if (stock <= 0) outOfStockProducts += 1;
    else if (stock <= p.reorder_threshold) lowStockProducts += 1;

    if (p.selling_price > 0 && p.purchase_price > 0) {
      const marginPct = ((p.selling_price - p.purchase_price) / p.selling_price) * 100;
      if (marginPct < 5) {
        lowMarginWarnings.push({ name: p.name, marginPct: Number(marginPct.toFixed(1)) });
      }
    }
  }

  let todaySales = new Decimal(0);
  let weeklySales = new Decimal(0);
  let monthlySales = new Decimal(0);
  let monthlyGrossProfit = new Decimal(0);
  let cashCollectedToday = new Decimal(0);

  const productSaleQty = new Map<string, { name: string; qty: number; rev: number; lastSaleMs: number }>();
  const paymentTotals = new Map<string, Decimal>();

  for (const s of sales) {
    const sDate = s.sale_date.slice(0, 10);
    const sMs = Date.parse(s.sale_date);
    if (sDate === todayStr) {
      todaySales = todaySales.plus(s.grand_total);
      cashCollectedToday = cashCollectedToday.plus(s.paid_amount);
    }
    if (sMs >= weekAgoMs) {
      weeklySales = weeklySales.plus(s.grand_total);
    }
    if (sDate >= monthStartStr) {
      monthlySales = monthlySales.plus(s.grand_total);
      for (const item of s.items) {
        const cogs = new Decimal(item.cost_price_at_sale).mul(item.quantity);
        monthlyGrossProfit = monthlyGrossProfit.plus(new Decimal(item.taxable_value).minus(cogs));
      }
    }

    for (const p of s.payments) {
      paymentTotals.set(
        p.payment_method,
        (paymentTotals.get(p.payment_method) ?? new Decimal(0)).plus(p.amount),
      );
    }

    for (const item of s.items) {
      const key = item.product_id ?? item.item_name;
      const prev = productSaleQty.get(key) ?? { name: item.item_name, qty: 0, rev: 0, lastSaleMs: 0 };
      productSaleQty.set(key, {
        name: item.item_name,
        qty: prev.qty + item.quantity,
        rev: prev.rev + item.line_total,
        lastSaleMs: Math.max(prev.lastSaleMs, sMs),
      });
    }
  }

  const monthlyExpenses = expenses
    .filter((e) => e.expense_date >= monthStartStr)
    .reduce((acc, e) => acc.plus(e.amount), new Decimal(0));

  const monthlyOperatingProfit = monthlyGrossProfit.minus(monthlyExpenses);

  const expiringSoonBatches = batches.filter(
    (b) => b.remaining_qty > 0 && b.expiry_date && b.expiry_date <= expiryCutoffIso,
  ).length;

  const customerOutstanding = customers.reduce(
    (acc, c) => acc.plus(Math.max(0, c.outstanding_balance)),
    new Decimal(0),
  );
  const supplierOutstanding = suppliers.reduce(
    (acc, s) => acc.plus(Math.max(0, s.outstanding_balance)),
    new Decimal(0),
  );

  const bestSellingProducts = [...productSaleQty.values()]
    .sort((a, b) => b.rev - a.rev)
    .slice(0, 6)
    .map((p) => ({ name: p.name, qtySold: p.qty, revenue: Number(p.rev.toFixed(2)) }));

  const slowMovingProducts = products
    .filter((p) => {
      const bal = balByProduct.get(p.id);
      if (!bal || bal.current_stock <= 0) return false;
      const stat = productSaleQty.get(p.id);
      return !stat || stat.lastSaleMs < slowCutoffMs;
    })
    .slice(0, 6)
    .map((p) => {
      const stat = productSaleQty.get(p.id);
      const daysSinceLastSale = stat
        ? Math.floor((now.getTime() - stat.lastSaleMs) / 86400000)
        : null;
      return {
        name: p.name,
        currentStock: balByProduct.get(p.id)?.current_stock ?? 0,
        daysSinceLastSale,
      };
    });

  const stockRunwayInsights = products
    .map((p) => {
      const stock = balByProduct.get(p.id)?.current_stock ?? 0;
      const recentStat = productSaleQty.get(p.id);
      const avgDaily = recentStat ? recentStat.qty / 30 : 0;
      return {
        name: p.name,
        stock,
        estimatedDaysLeft: avgDaily > 0 ? Math.round(stock / avgDaily) : null,
      };
    })
    .filter((r) => r.estimatedDaysLeft !== null && r.estimatedDaysLeft <= 14)
    .sort((a, b) => (a.estimatedDaysLeft ?? 999) - (b.estimatedDaysLeft ?? 999))
    .slice(0, 6);

  return {
    todaySales: todaySales.toDecimalPlaces(2).toNumber(),
    weeklySales: weeklySales.toDecimalPlaces(2).toNumber(),
    monthlySales: monthlySales.toDecimalPlaces(2).toNumber(),
    monthlyGrossProfit: monthlyGrossProfit.toDecimalPlaces(2).toNumber(),
    monthlyExpenses: monthlyExpenses.toDecimalPlaces(2).toNumber(),
    monthlyOperatingProfit: monthlyOperatingProfit.toDecimalPlaces(2).toNumber(),
    cashCollectedToday: cashCollectedToday.toDecimalPlaces(2).toNumber(),
    inventoryValuation: inventoryValuation.toDecimalPlaces(2).toNumber(),
    totalProducts: products.length,
    lowStockProducts,
    outOfStockProducts,
    expiringSoonBatches,
    customerOutstanding: customerOutstanding.toDecimalPlaces(2).toNumber(),
    supplierOutstanding: supplierOutstanding.toDecimalPlaces(2).toNumber(),
    bestSellingProducts,
    slowMovingProducts,
    paymentBreakdown: [...paymentTotals.entries()].map(([method, amt]) => ({
      method,
      amount: amt.toDecimalPlaces(2).toNumber(),
    })),
    lowMarginWarnings: lowMarginWarnings.slice(0, 5),
    stockRunwayInsights,
  };
}
