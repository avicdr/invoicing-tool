import Dexie, { type Table } from 'dexie';
import type {
  Business,
  BusinessEntitlement,
  Category,
  Customer,
  Expense,
  InventoryBalance,
  InventoryBatch,
  LedgerEntry,
  Product,
  ProductAlias,
  ProductBarcode,
  ProductUnit,
  PurchaseInvoice,
  PurchaseOrder,
  Sale,
  StockMovement,
  Supplier,
  SupplierInvoiceTemplate,
  SupplierProductMapping,
  SyncQueueOperation,
} from '@/types/domain';

export type PublicBarcodeSource =
  | 'OPEN_FOOD_FACTS'
  | 'OPEN_BEAUTY_FACTS'
  | 'OPEN_PRODUCTS_FACTS'
  | 'OPEN_PET_FOOD_FACTS'
  | 'UPCITEMDB'
  | 'LOCAL_VERIFIED';

export interface CachedPublicProductMeta {
  barcode: string;
  name: string;
  brand: string | null;
  package_size: string | null;
  category: string | null;
  source: PublicBarcodeSource;
  cached_at: string;
}

/**
 * Local-first IndexedDB database via Dexie.
 * STRICT PRIVACY INVARIANT: Never stores raw invoice images, File/Blob images,
 * data URLs, base64 strings, or binary scans. Only verified structured records.
 */
export class KhataScanDB extends Dexie {
  businesses!: Table<Business, string>;
  categories!: Table<Category, string>;
  products!: Table<Product, string>;
  product_barcodes!: Table<ProductBarcode, string>;
  product_aliases!: Table<ProductAlias, string>;
  product_units!: Table<ProductUnit, string>;
  inventory_balances!: Table<InventoryBalance, string>;
  inventory_batches!: Table<InventoryBatch, string>;
  stock_movements!: Table<StockMovement, string>;
  suppliers!: Table<Supplier, string>;
  supplier_product_mappings!: Table<SupplierProductMapping, string>;
  supplier_invoice_templates!: Table<SupplierInvoiceTemplate, string>;
  purchase_invoices!: Table<PurchaseInvoice, string>;
  customers!: Table<Customer, string>;
  sales!: Table<Sale, string>;
  ledger_entries!: Table<LedgerEntry, string>;
  expenses!: Table<Expense, string>;
  purchase_orders!: Table<PurchaseOrder, string>;
  sync_queue!: Table<SyncQueueOperation, string>;
  entitlements_cache!: Table<BusinessEntitlement, string>;
  public_barcode_cache!: Table<CachedPublicProductMeta, string>;

  constructor(name = 'KhataScanLocalDB') {
    super(name);
    this.version(1).stores({
      businesses: 'id, owner_id, name',
      categories: 'id, business_id, slug',
      products: 'id, business_id, normalized_name, sku, category_id, is_active',
      product_barcodes: 'id, business_id, product_id, [business_id+barcode], barcode',
      product_aliases: 'id, business_id, product_id, [business_id+normalized_alias]',
      product_units: 'id, business_id, product_id',
      inventory_balances: 'id, business_id, store_id, product_id, [business_id+store_id+product_id]',
      inventory_batches: 'id, business_id, store_id, product_id, expiry_date',
      stock_movements: 'id, business_id, product_id, created_at',
      suppliers: 'id, business_id, normalized_name, gstin',
      supplier_product_mappings:
        'id, business_id, supplier_id, product_id, [business_id+supplier_id+normalized_supplier_name]',
      supplier_invoice_templates: 'id, business_id, [business_id+supplier_id]',
      purchase_invoices: 'id, business_id, supplier_id, invoice_number, invoice_date',
      customers: 'id, business_id, phone, name',
      sales: 'id, business_id, invoice_number, provisional_offline_id, sale_date, customer_id',
      ledger_entries: 'id, business_id, party_id, party_type, created_at',
      expenses: 'id, business_id, expense_date, category',
      purchase_orders: 'id, business_id, supplier_id, status',
      sync_queue: 'operation_id, business_id, sync_status, created_at',
      entitlements_cache: 'business_id, subscription_status',
      public_barcode_cache: 'barcode, cached_at',
    });
  }
}

export const db = new KhataScanDB();

export function getDeviceId(): string {
  const key = 'khatascan_device_id';
  if (
    typeof window === 'undefined' ||
    !window.localStorage ||
    typeof window.localStorage.getItem !== 'function'
  ) {
    return 'node-test-device';
  }
  let id = window.localStorage.getItem(key);
  if (!id) {
    id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `dev-${crypto.randomUUID()}`
        : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    window.localStorage.setItem(key, id);
  }
  return id;
}
