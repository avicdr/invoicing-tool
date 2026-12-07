export type BusinessType =
  | 'KIRANA_RETAIL'
  | 'SUPERMARKET'
  | 'WHOLESALE'
  | 'PHARMACY'
  | 'ELECTRONICS'
  | 'GENERAL_STORE'
  | 'OTHER';

export type MemberRole = 'OWNER' | 'MANAGER' | 'CASHIER' | 'INVENTORY_OPERATOR';

export type SubscriptionStatus =
  | 'ACTIVE'
  | 'TRIAL'
  | 'EXPIRED'
  | 'SUSPENDED'
  | 'CANCELLED'
  | 'PENDING';

export type SubscriptionSource =
  | 'MANUAL'
  | 'COMPLIMENTARY'
  | 'TRIAL'
  | 'PROMOTIONAL'
  | 'RAZORPAY'
  | 'OTHER';

export type AccountStatus = 'ACTIVE' | 'SUSPENDED';

export interface FeatureFlags {
  invoice_scanning: boolean;
  barcode_billing: boolean;
  excel_import: boolean;
  gst_reports: boolean;
  customer_khata: boolean;
  advanced_analytics: boolean;
  multi_store: boolean;
  supplier_management: boolean;
}

export interface EntitlementLimits {
  max_products: number;
  max_users: number;
  max_stores: number;
  monthly_invoice_scans: number;
}

export interface BusinessEntitlement {
  business_id: string;
  plan: string;
  plan_name: string;
  plan_id: string | null;
  subscription_id: string | null;
  subscription_status: SubscriptionStatus;
  source: SubscriptionSource;
  starts_at: string | null;
  expires_at: string | null;
  user_status: AccountStatus;
  user_suspension_reason: string | null;
  business_status: AccountStatus;
  business_suspension_reason: string | null;
  read_only_when_suspended: boolean;
  is_operational: boolean;
  features: FeatureFlags;
  limits: EntitlementLimits;
  usage: {
    period_key: string;
    invoice_scans_count: number;
    products_count: number;
    users_count: number;
    stores_count: number;
    sales_count: number;
  };
  checked_at_utc: string;
}

export interface Business {
  id: string;
  name: string;
  business_type: BusinessType;
  owner_id: string;
  owner_name?: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  gstin: string | null;
  is_gst_registered: boolean;
  currency: string;
  default_language: 'en' | 'hi' | 'en-hi';
  invoice_prefix: string;
  next_invoice_number: number;
  upi_vpa?: string | null;
  default_receipt_width?: '58mm' | '80mm' | 'A4';
  allow_negative_stock?: boolean;
  default_tax_inclusive?: boolean;
  created_at: string;
}

export interface Store {
  id: string;
  business_id: string;
  name: string;
  code: string;
  address: string | null;
  phone: string | null;
  is_primary: boolean;
  is_active: boolean;
}

export interface Category {
  id: string;
  business_id: string;
  name: string;
  slug: string;
  sort_order: number;
}

export interface Product {
  id: string;
  business_id: string;
  category_id: string | null;
  name: string;
  normalized_name: string;
  sku: string | null;
  brand: string | null;
  variant: string | null;
  package_size: string | null;
  hsn_code: string | null;
  tax_rate: number;
  is_tax_inclusive: boolean;
  purchase_price: number;
  selling_price: number;
  mrp: number | null;
  base_unit: string;
  reorder_threshold: number;
  track_batches: boolean;
  is_loose_item: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProductBarcode {
  id: string;
  business_id: string;
  product_id: string;
  barcode: string;
  barcode_type: string;
  is_primary: boolean;
}

export interface ProductAlias {
  id: string;
  business_id: string;
  product_id: string;
  alias_name: string;
  normalized_alias: string;
  confirmed_count: number;
}

export interface ProductUnit {
  id: string;
  business_id: string;
  product_id: string;
  unit_name: string;
  unit_symbol: string;
  conversion_factor: number;
  is_purchase_unit: boolean;
  is_sale_unit: boolean;
}

export interface InventoryBalance {
  id: string;
  business_id: string;
  store_id: string;
  product_id: string;
  current_stock: number;
  weighted_avg_cost: number;
  reserved_stock: number;
  last_movement_at: string | null;
  updated_at: string;
}

export interface InventoryBatch {
  id: string;
  business_id: string;
  store_id: string;
  product_id: string;
  batch_number: string;
  manufacturing_date: string | null;
  expiry_date: string | null;
  purchase_rate: number;
  mrp: number | null;
  initial_qty: number;
  remaining_qty: number;
  created_at: string;
}

export type StockMovementType =
  | 'OPENING_STOCK'
  | 'PURCHASE_RECEIPT'
  | 'SALE_DEDUCTION'
  | 'SALE_RETURN'
  | 'PURCHASE_RETURN'
  | 'DAMAGED'
  | 'EXPIRED'
  | 'WASTAGE'
  | 'PHYSICAL_COUNT'
  | 'MANUAL_ADJUSTMENT'
  | 'REVERSAL';

export interface StockMovement {
  id: string;
  business_id: string;
  store_id: string;
  product_id: string;
  batch_id: string | null;
  movement_type: StockMovementType;
  quantity_delta: number;
  unit_cost: number;
  balance_after: number;
  reference_type: string | null;
  reference_id: string | null;
  notes: string | null;
  reversal_of_id: string | null;
  created_at: string;
}

export interface Supplier {
  id: string;
  business_id: string;
  name: string;
  normalized_name: string;
  gstin: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  payment_terms_days: number;
  outstanding_balance: number;
  is_active: boolean;
  created_at: string;
}

export interface SupplierProductMapping {
  id: string;
  business_id: string;
  supplier_id: string;
  product_id: string;
  supplier_sku: string | null;
  supplier_product_name: string;
  normalized_supplier_name: string;
  default_purchase_unit: string | null;
  conversion_factor: number;
  last_purchase_rate: number | null;
  last_purchased_at: string | null;
  confirmed_count: number;
}

export interface SupplierInvoiceTemplate {
  id: string;
  business_id: string;
  supplier_id: string;
  template_name: string;
  layout_version: number;
  header_aliases: Record<string, string[]>;
  column_positions: Record<string, { xMin: number; xMax: number }>;
  tax_convention: 'EXCLUSIVE' | 'INCLUSIVE';
  unit_conventions: Record<string, number>;
  usage_count: number;
  last_used_at: string;
}

export interface PurchaseInvoice {
  id: string;
  business_id: string;
  store_id: string;
  supplier_id: string;
  supplier_name?: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string | null;
  currency: string;
  subtotal: number;
  discount_amount: number;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  cess_amount: number;
  additional_charges: number;
  round_off: number;
  grand_total: number;
  amount_paid: number;
  payment_status: 'UNPAID' | 'PARTIAL' | 'PAID';
  status: 'DRAFT' | 'APPROVED' | 'CANCELLED' | 'RETURNED';
  is_credit_note: boolean;
  ocr_engine_used: string | null;
  created_at: string;
}

export interface Customer {
  id: string;
  business_id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  gstin: string | null;
  credit_limit: number;
  payment_due_days: number;
  outstanding_balance: number;
  is_active: boolean;
  created_at: string;
}

export type PaymentMethod = 'CASH' | 'UPI' | 'CARD' | 'CREDIT';

export interface Sale {
  id: string;
  business_id: string;
  store_id: string;
  customer_id: string | null;
  customer_name?: string;
  invoice_number: string;
  provisional_offline_id: string | null;
  is_synced_to_server: boolean;
  sale_date: string;
  subtotal: number;
  item_discount_total: number;
  bill_discount_amount: number;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  round_off: number;
  grand_total: number;
  paid_amount: number;
  credit_amount: number;
  payment_status: 'PAID' | 'PARTIAL' | 'CREDIT' | 'REFUNDED' | 'REVERSED';
  is_tax_inclusive: boolean;
  status: 'COMPLETED' | 'REVERSED' | 'PARTIALLY_RETURNED' | 'RETURNED';
  items: SaleLineRecord[];
  payments: SalePaymentRecord[];
  created_at: string;
}

export interface SaleLineRecord {
  id: string;
  product_id: string | null;
  item_name: string;
  hsn_code: string | null;
  quantity: number;
  unit: string;
  unit_price: number;
  original_price: number;
  price_overridden: boolean;
  discount_amount: number;
  tax_rate: number;
  taxable_value: number;
  cgst_amount: number;
  sgst_amount: number;
  line_total: number;
  cost_price_at_sale: number;
}

export interface SalePaymentRecord {
  payment_method: PaymentMethod;
  amount: number;
  reference_no?: string;
  upi_confirmed_manually?: boolean;
}

export interface LedgerEntry {
  id: string;
  business_id: string;
  party_id: string;
  party_type: 'CUSTOMER' | 'SUPPLIER';
  entry_type: string;
  reference_id: string | null;
  debit_amount: number;
  credit_amount: number;
  balance_after: number;
  payment_method: string | null;
  notes: string | null;
  created_at: string;
}

export interface Expense {
  id: string;
  business_id: string;
  store_id: string;
  category: string;
  description: string;
  amount: number;
  expense_date: string;
  payment_method: 'CASH' | 'UPI' | 'CARD' | 'BANK_TRANSFER';
  reference_no: string | null;
  created_at: string;
}

export interface PurchaseOrder {
  id: string;
  business_id: string;
  store_id: string;
  supplier_id: string;
  supplier_name?: string;
  po_number: string;
  status: 'DRAFT' | 'SENT' | 'RECEIVED' | 'CANCELLED';
  expected_date: string | null;
  notes: string | null;
  total_estimated: number;
  items: Array<{
    product_id: string | null;
    item_name: string;
    quantity: number;
    unit: string;
    estimated_rate: number;
    estimated_total: number;
  }>;
  created_at: string;
}

export type SyncOperationType =
  | 'APPROVE_PURCHASE_INVOICE'
  | 'COMPLETE_SALE'
  | 'ADJUST_STOCK'
  | 'RECORD_SUPPLIER_PAYMENT'
  | 'RECORD_CUSTOMER_PAYMENT'
  | 'UPSERT_PRODUCT'
  | 'CREATE_EXPENSE';

export type SyncStatus = 'PENDING' | 'SYNCHRONIZING' | 'SYNCED' | 'FAILED' | 'CONFLICT';

export interface SyncQueueOperation {
  operation_id: string; // UUID idempotency key
  business_id: string;
  device_id: string;
  operation_type: SyncOperationType;
  payload: Record<string, unknown>;
  created_at: string;
  retry_count: number;
  last_error: string | null;
  conflict_reason: string | null;
  sync_status: SyncStatus;
}

export interface SubscriptionPlan {
  id: string;
  name: string;
  slug: string;
  description: string;
  monthly_price: number;
  yearly_price: number;
  max_products: number;
  max_users: number;
  max_stores: number;
  monthly_invoice_scans: number;
  feature_flags: FeatureFlags;
  is_active: boolean;
  display_order: number;
}
