-- 0002_core_business_inventory.sql
-- Multi-tenant business, inventory, purchase, POS sales, Khata, and offline sync tables.
-- ZERO invoice image storage columns or buckets by design.

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text NOT NULL DEFAULT '',
  email text,
  phone text,
  preferred_language text NOT NULL DEFAULT 'en' CHECK (preferred_language IN ('en', 'hi', 'en-hi')),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) >= 2),
  business_type text NOT NULL DEFAULT 'KIRANA_RETAIL'
    CHECK (business_type IN ('KIRANA_RETAIL', 'SUPERMARKET', 'WHOLESALE', 'PHARMACY', 'ELECTRONICS', 'GENERAL_STORE', 'OTHER')),
  owner_id uuid NOT NULL REFERENCES auth.users(id),
  phone text,
  email text,
  address text,
  city text,
  state text,
  pincode text,
  gstin text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$'),
  is_gst_registered boolean NOT NULL DEFAULT false,
  currency text NOT NULL DEFAULT 'INR',
  default_language text NOT NULL DEFAULT 'en',
  invoice_prefix text NOT NULL DEFAULT 'INV',
  next_invoice_number bigint NOT NULL DEFAULT 1 CHECK (next_invoice_number >= 1),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_businesses_owner ON public.businesses(owner_id);
DROP TRIGGER IF EXISTS trg_businesses_updated_at ON public.businesses;
CREATE TRIGGER trg_businesses_updated_at
  BEFORE UPDATE ON public.businesses
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.business_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('OWNER', 'MANAGER', 'CASHIER', 'INVENTORY_OPERATOR')),
  is_active boolean NOT NULL DEFAULT true,
  invited_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_business_members_user ON public.business_members(user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_business_members_business ON public.business_members(business_id, role);
DROP TRIGGER IF EXISTS trg_business_members_updated_at ON public.business_members;
CREATE TRIGGER trg_business_members_updated_at
  BEFORE UPDATE ON public.business_members
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.stores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name text NOT NULL,
  code text NOT NULL DEFAULT 'MAIN',
  address text,
  phone text,
  is_primary boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, code)
);

CREATE TABLE IF NOT EXISTS public.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name text NOT NULL,
  slug text NOT NULL,
  parent_id uuid REFERENCES public.categories(id) ON DELETE SET NULL,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, slug)
);

CREATE TABLE IF NOT EXISTS public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  category_id uuid REFERENCES public.categories(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (char_length(trim(name)) >= 1),
  normalized_name text NOT NULL,
  sku text,
  brand text,
  variant text,
  package_size text,
  hsn_code text,
  tax_rate numeric(5,2) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),
  is_tax_inclusive boolean NOT NULL DEFAULT true,
  purchase_price numeric(14,4) NOT NULL DEFAULT 0 CHECK (purchase_price >= 0),
  selling_price numeric(14,4) NOT NULL DEFAULT 0 CHECK (selling_price >= 0),
  mrp numeric(14,4) CHECK (mrp IS NULL OR mrp >= 0),
  base_unit text NOT NULL DEFAULT 'pcs',
  reorder_threshold numeric(14,4) NOT NULL DEFAULT 5 CHECK (reorder_threshold >= 0),
  track_batches boolean NOT NULL DEFAULT false,
  is_loose_item boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_products_business_sku
  ON public.products(business_id, sku) WHERE sku IS NOT NULL AND sku <> '';
CREATE INDEX IF NOT EXISTS idx_products_business_norm_trgm
  ON public.products USING gin (normalized_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_products_business_active
  ON public.products(business_id, is_active, category_id);
DROP TRIGGER IF EXISTS trg_products_updated_at ON public.products;
CREATE TRIGGER trg_products_updated_at
  BEFORE UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.product_barcodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  barcode text NOT NULL CHECK (char_length(trim(barcode)) >= 3),
  barcode_type text NOT NULL DEFAULT 'EAN_13',
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, barcode),
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_product_barcodes_lookup ON public.product_barcodes(business_id, barcode);

CREATE TABLE IF NOT EXISTS public.product_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  alias_name text NOT NULL,
  normalized_alias text NOT NULL,
  source text NOT NULL DEFAULT 'INVOICE_VERIFICATION',
  confirmed_count integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, normalized_alias),
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.product_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  unit_name text NOT NULL,
  unit_symbol text NOT NULL,
  conversion_factor numeric(14,4) NOT NULL CHECK (conversion_factor > 0),
  is_purchase_unit boolean NOT NULL DEFAULT true,
  is_sale_unit boolean NOT NULL DEFAULT false,
  barcode text,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, product_id, unit_name),
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) >= 1),
  normalized_name text NOT NULL,
  gstin text,
  phone text,
  email text,
  address text,
  payment_terms_days integer NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0),
  outstanding_balance numeric(14,2) NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_suppliers_business_norm ON public.suppliers(business_id, normalized_name);
DROP TRIGGER IF EXISTS trg_suppliers_updated_at ON public.suppliers;
CREATE TRIGGER trg_suppliers_updated_at
  BEFORE UPDATE ON public.suppliers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.product_price_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  supplier_id uuid,
  purchase_price numeric(14,4) NOT NULL CHECK (purchase_price >= 0),
  selling_price numeric(14,4) CHECK (selling_price IS NULL OR selling_price >= 0),
  mrp numeric(14,4) CHECK (mrp IS NULL OR mrp >= 0),
  effective_date timestamptz NOT NULL DEFAULT timezone('utc', now()),
  source_type text NOT NULL DEFAULT 'PURCHASE_INVOICE',
  source_id uuid,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_price_history_prod_sup
  ON public.product_price_history(business_id, product_id, supplier_id, effective_date DESC);

CREATE TABLE IF NOT EXISTS public.supplier_product_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  supplier_id uuid NOT NULL,
  product_id uuid NOT NULL,
  supplier_sku text,
  supplier_product_name text NOT NULL,
  normalized_supplier_name text NOT NULL,
  default_purchase_unit text,
  conversion_factor numeric(14,4) NOT NULL DEFAULT 1 CHECK (conversion_factor > 0),
  last_purchase_rate numeric(14,4),
  last_purchased_at timestamptz,
  confirmed_count integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, supplier_id, normalized_supplier_name),
  FOREIGN KEY (business_id, supplier_id) REFERENCES public.suppliers(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.supplier_invoice_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  supplier_id uuid NOT NULL,
  template_name text NOT NULL,
  layout_version integer NOT NULL DEFAULT 1,
  header_aliases jsonb NOT NULL DEFAULT '{}'::jsonb,
  column_positions jsonb NOT NULL DEFAULT '{}'::jsonb,
  tax_convention text NOT NULL DEFAULT 'EXCLUSIVE',
  unit_conventions jsonb NOT NULL DEFAULT '{}'::jsonb,
  match_identifiers jsonb NOT NULL DEFAULT '{}'::jsonb,
  usage_count integer NOT NULL DEFAULT 1,
  last_used_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, supplier_id),
  FOREIGN KEY (business_id, supplier_id) REFERENCES public.suppliers(business_id, id) ON DELETE CASCADE
);

DROP TRIGGER IF EXISTS trg_supplier_templates_updated_at ON public.supplier_invoice_templates;
CREATE TRIGGER trg_supplier_templates_updated_at
  BEFORE UPDATE ON public.supplier_invoice_templates
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.purchase_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id),
  supplier_id uuid NOT NULL,
  invoice_number text NOT NULL,
  invoice_date date NOT NULL,
  due_date date,
  currency text NOT NULL DEFAULT 'INR',
  subtotal numeric(14,2) NOT NULL DEFAULT 0,
  discount_amount numeric(14,2) NOT NULL DEFAULT 0,
  taxable_amount numeric(14,2) NOT NULL DEFAULT 0,
  cgst_amount numeric(14,2) NOT NULL DEFAULT 0,
  sgst_amount numeric(14,2) NOT NULL DEFAULT 0,
  igst_amount numeric(14,2) NOT NULL DEFAULT 0,
  cess_amount numeric(14,2) NOT NULL DEFAULT 0,
  additional_charges numeric(14,2) NOT NULL DEFAULT 0,
  round_off numeric(10,2) NOT NULL DEFAULT 0,
  grand_total numeric(14,2) NOT NULL DEFAULT 0,
  amount_paid numeric(14,2) NOT NULL DEFAULT 0,
  payment_status text NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('UNPAID', 'PARTIAL', 'PAID')),
  status text NOT NULL DEFAULT 'APPROVED' CHECK (status IN ('DRAFT', 'APPROVED', 'CANCELLED', 'RETURNED')),
  is_credit_note boolean NOT NULL DEFAULT false,
  ocr_engine_used text,
  verification_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key text,
  created_by uuid NOT NULL REFERENCES auth.users(id),
  approved_by uuid REFERENCES auth.users(id),
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  FOREIGN KEY (business_id, supplier_id) REFERENCES public.suppliers(business_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_purchase_invoice_number
  ON public.purchase_invoices(business_id, supplier_id, lower(invoice_number))
  WHERE status <> 'CANCELLED';
CREATE INDEX IF NOT EXISTS idx_purchase_invoices_business_date
  ON public.purchase_invoices(business_id, invoice_date DESC);

CREATE TABLE IF NOT EXISTS public.purchase_invoice_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  purchase_invoice_id uuid NOT NULL REFERENCES public.purchase_invoices(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  original_description text NOT NULL,
  normalized_name text NOT NULL,
  supplier_sku text,
  barcode text,
  hsn_code text,
  brand text,
  variant text,
  package_size text,
  quantity numeric(14,4) NOT NULL,
  purchase_unit text NOT NULL DEFAULT 'pcs',
  base_quantity numeric(14,4) NOT NULL,
  paid_quantity numeric(14,4) NOT NULL,
  free_quantity numeric(14,4) NOT NULL DEFAULT 0,
  pack_size numeric(14,4) NOT NULL DEFAULT 1,
  purchase_rate numeric(14,4) NOT NULL,
  mrp numeric(14,4),
  discount_amount numeric(14,2) NOT NULL DEFAULT 0,
  tax_rate numeric(5,2) NOT NULL DEFAULT 0,
  taxable_value numeric(14,2) NOT NULL DEFAULT 0,
  line_total numeric(14,2) NOT NULL DEFAULT 0,
  batch_number text,
  manufacturing_date date,
  expiry_date date,
  extraction_confidence numeric(5,4),
  validation_status text NOT NULL DEFAULT 'VERIFIED',
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id)
);

CREATE TABLE IF NOT EXISTS public.inventory_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  purchase_invoice_item_id uuid REFERENCES public.purchase_invoice_items(id) ON DELETE SET NULL,
  batch_number text NOT NULL,
  manufacturing_date date,
  expiry_date date,
  purchase_rate numeric(14,4) NOT NULL DEFAULT 0,
  mrp numeric(14,4),
  initial_qty numeric(14,4) NOT NULL,
  remaining_qty numeric(14,4) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_inventory_batches_expiry
  ON public.inventory_batches(business_id, expiry_date) WHERE remaining_qty > 0;
DROP TRIGGER IF EXISTS trg_inventory_batches_updated_at ON public.inventory_batches;
CREATE TRIGGER trg_inventory_batches_updated_at
  BEFORE UPDATE ON public.inventory_batches
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.inventory_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  current_stock numeric(14,4) NOT NULL DEFAULT 0,
  weighted_avg_cost numeric(14,4) NOT NULL DEFAULT 0,
  reserved_stock numeric(14,4) NOT NULL DEFAULT 0,
  last_movement_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, store_id, product_id),
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_inventory_balances_stock
  ON public.inventory_balances(business_id, store_id, current_stock);

CREATE TABLE IF NOT EXISTS public.stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  batch_id uuid REFERENCES public.inventory_batches(id),
  movement_type text NOT NULL CHECK (movement_type IN (
    'OPENING_STOCK', 'PURCHASE_RECEIPT', 'SALE_DEDUCTION', 'SALE_RETURN',
    'PURCHASE_RETURN', 'DAMAGED', 'EXPIRED', 'WASTAGE', 'PHYSICAL_COUNT',
    'MANUAL_ADJUSTMENT', 'REVERSAL'
  )),
  quantity_delta numeric(14,4) NOT NULL,
  unit_cost numeric(14,4) NOT NULL DEFAULT 0,
  balance_after numeric(14,4) NOT NULL,
  reference_type text,
  reference_id uuid,
  notes text,
  reversal_of_id uuid REFERENCES public.stock_movements(id),
  idempotency_key text,
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_prod_time
  ON public.stock_movements(business_id, product_id, created_at DESC);
DROP TRIGGER IF EXISTS trg_stock_movements_immutable ON public.stock_movements;
CREATE TRIGGER trg_stock_movements_immutable
  BEFORE UPDATE OR DELETE ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.prevent_ledger_mutation();

CREATE TABLE IF NOT EXISTS public.customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) >= 1),
  phone text,
  email text,
  address text,
  gstin text,
  credit_limit numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  payment_due_days integer NOT NULL DEFAULT 30 CHECK (payment_due_days >= 0),
  outstanding_balance numeric(14,2) NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_customers_business_phone ON public.customers(business_id, phone);
DROP TRIGGER IF EXISTS trg_customers_updated_at ON public.customers;
CREATE TRIGGER trg_customers_updated_at
  BEFORE UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id),
  customer_id uuid,
  invoice_number text NOT NULL,
  provisional_offline_id text,
  sale_date timestamptz NOT NULL DEFAULT timezone('utc', now()),
  subtotal numeric(14,2) NOT NULL DEFAULT 0,
  item_discount_total numeric(14,2) NOT NULL DEFAULT 0,
  bill_discount_amount numeric(14,2) NOT NULL DEFAULT 0,
  taxable_amount numeric(14,2) NOT NULL DEFAULT 0,
  cgst_amount numeric(14,2) NOT NULL DEFAULT 0,
  sgst_amount numeric(14,2) NOT NULL DEFAULT 0,
  igst_amount numeric(14,2) NOT NULL DEFAULT 0,
  round_off numeric(10,2) NOT NULL DEFAULT 0,
  grand_total numeric(14,2) NOT NULL DEFAULT 0,
  paid_amount numeric(14,2) NOT NULL DEFAULT 0,
  credit_amount numeric(14,2) NOT NULL DEFAULT 0,
  payment_status text NOT NULL DEFAULT 'PAID' CHECK (payment_status IN ('PAID', 'PARTIAL', 'CREDIT', 'REFUNDED', 'REVERSED')),
  is_tax_inclusive boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'REVERSED', 'PARTIALLY_RETURNED', 'RETURNED')),
  idempotency_key text,
  device_id text,
  created_by uuid NOT NULL REFERENCES auth.users(id),
  synced_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, invoice_number),
  FOREIGN KEY (business_id, customer_id) REFERENCES public.customers(business_id, id)
);

CREATE INDEX IF NOT EXISTS idx_sales_business_date ON public.sales(business_id, sale_date DESC);

CREATE TABLE IF NOT EXISTS public.sale_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  sale_id uuid NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  product_id uuid,
  batch_id uuid REFERENCES public.inventory_batches(id),
  item_name text NOT NULL,
  hsn_code text,
  quantity numeric(14,4) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL DEFAULT 'pcs',
  unit_price numeric(14,4) NOT NULL CHECK (unit_price >= 0),
  original_price numeric(14,4) NOT NULL CHECK (original_price >= 0),
  price_overridden boolean NOT NULL DEFAULT false,
  discount_amount numeric(14,2) NOT NULL DEFAULT 0,
  tax_rate numeric(5,2) NOT NULL DEFAULT 0,
  taxable_value numeric(14,2) NOT NULL DEFAULT 0,
  cgst_amount numeric(14,2) NOT NULL DEFAULT 0,
  sgst_amount numeric(14,2) NOT NULL DEFAULT 0,
  igst_amount numeric(14,2) NOT NULL DEFAULT 0,
  line_total numeric(14,2) NOT NULL DEFAULT 0,
  cost_price_at_sale numeric(14,4) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id)
);

CREATE TABLE IF NOT EXISTS public.sale_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  sale_id uuid NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  payment_method text NOT NULL CHECK (payment_method IN ('CASH', 'UPI', 'CARD', 'CREDIT')),
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  reference_no text,
  upi_confirmed_manually boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.sale_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id),
  sale_id uuid NOT NULL REFERENCES public.sales(id),
  customer_id uuid,
  return_number text NOT NULL,
  reason text NOT NULL,
  subtotal numeric(14,2) NOT NULL DEFAULT 0,
  tax_amount numeric(14,2) NOT NULL DEFAULT 0,
  total_refund numeric(14,2) NOT NULL DEFAULT 0,
  refund_method text NOT NULL CHECK (refund_method IN ('CASH', 'UPI', 'CARD', 'CREDIT_ADJUSTMENT')),
  idempotency_key text,
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, return_number)
);

CREATE TABLE IF NOT EXISTS public.sale_return_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  sale_return_id uuid NOT NULL REFERENCES public.sale_returns(id) ON DELETE CASCADE,
  sale_item_id uuid NOT NULL REFERENCES public.sale_items(id),
  product_id uuid,
  batch_id uuid REFERENCES public.inventory_batches(id),
  quantity numeric(14,4) NOT NULL CHECK (quantity > 0),
  unit_price numeric(14,4) NOT NULL,
  tax_amount numeric(14,2) NOT NULL DEFAULT 0,
  line_total numeric(14,2) NOT NULL DEFAULT 0,
  restocked boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.purchase_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id),
  purchase_invoice_id uuid REFERENCES public.purchase_invoices(id),
  supplier_id uuid NOT NULL,
  return_number text NOT NULL,
  reason text NOT NULL,
  total_amount numeric(14,2) NOT NULL DEFAULT 0,
  items_summary jsonb NOT NULL DEFAULT '[]'::jsonb,
  idempotency_key text,
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, return_number),
  FOREIGN KEY (business_id, supplier_id) REFERENCES public.suppliers(business_id, id)
);

CREATE TABLE IF NOT EXISTS public.customer_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  entry_type text NOT NULL CHECK (entry_type IN ('CREDIT_SALE', 'PAYMENT_RECEIVED', 'RETURN_CREDIT', 'OPENING_BALANCE', 'ADJUSTMENT')),
  reference_type text,
  reference_id uuid,
  debit_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (debit_amount >= 0),
  credit_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  balance_after numeric(14,2) NOT NULL,
  payment_method text,
  notes text,
  due_date date,
  idempotency_key text,
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  FOREIGN KEY (business_id, customer_id) REFERENCES public.customers(business_id, id) ON DELETE CASCADE
);

DROP TRIGGER IF EXISTS trg_customer_ledger_immutable ON public.customer_ledger;
CREATE TRIGGER trg_customer_ledger_immutable
  BEFORE UPDATE OR DELETE ON public.customer_ledger
  FOR EACH ROW EXECUTE FUNCTION public.prevent_ledger_mutation();

CREATE TABLE IF NOT EXISTS public.supplier_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  supplier_id uuid NOT NULL,
  entry_type text NOT NULL CHECK (entry_type IN ('PURCHASE_INVOICE', 'PAYMENT_MADE', 'PURCHASE_RETURN', 'OPENING_BALANCE', 'ADJUSTMENT')),
  reference_type text,
  reference_id uuid,
  debit_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (debit_amount >= 0),
  credit_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  balance_after numeric(14,2) NOT NULL,
  payment_method text,
  notes text,
  due_date date,
  idempotency_key text,
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  FOREIGN KEY (business_id, supplier_id) REFERENCES public.suppliers(business_id, id) ON DELETE CASCADE
);

DROP TRIGGER IF EXISTS trg_supplier_ledger_immutable ON public.supplier_ledger;
CREATE TRIGGER trg_supplier_ledger_immutable
  BEFORE UPDATE OR DELETE ON public.supplier_ledger
  FOR EACH ROW EXECUTE FUNCTION public.prevent_ledger_mutation();

CREATE TABLE IF NOT EXISTS public.expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id),
  category text NOT NULL,
  description text NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  expense_date date NOT NULL DEFAULT CURRENT_DATE,
  payment_method text NOT NULL DEFAULT 'CASH' CHECK (payment_method IN ('CASH', 'UPI', 'CARD', 'BANK_TRANSFER')),
  reference_no text,
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_expenses_business_date ON public.expenses(business_id, expense_date DESC);

CREATE TABLE IF NOT EXISTS public.purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id),
  supplier_id uuid NOT NULL,
  po_number text NOT NULL,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SENT', 'RECEIVED', 'CANCELLED')),
  expected_date date,
  notes text,
  total_estimated numeric(14,2) NOT NULL DEFAULT 0,
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, po_number),
  FOREIGN KEY (business_id, supplier_id) REFERENCES public.suppliers(business_id, id)
);

DROP TRIGGER IF EXISTS trg_purchase_orders_updated_at ON public.purchase_orders;
CREATE TRIGGER trg_purchase_orders_updated_at
  BEFORE UPDATE ON public.purchase_orders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.purchase_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  purchase_order_id uuid NOT NULL REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
  product_id uuid,
  item_name text NOT NULL,
  quantity numeric(14,4) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL DEFAULT 'pcs',
  estimated_rate numeric(14,4) NOT NULL DEFAULT 0,
  estimated_total numeric(14,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  FOREIGN KEY (business_id, product_id) REFERENCES public.products(business_id, id)
);

CREATE TABLE IF NOT EXISTS public.devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_fingerprint text NOT NULL,
  device_name text NOT NULL,
  platform text,
  last_seen_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, device_fingerprint)
);

CREATE TABLE IF NOT EXISTS public.idempotency_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  operation_type text NOT NULL,
  response_payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'COMPLETED',
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, idempotency_key, operation_type)
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES auth.users(id),
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  old_values jsonb,
  new_values jsonb,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_business_time ON public.audit_logs(business_id, created_at DESC);
DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_ledger_mutation();

CREATE TABLE IF NOT EXISTS public.business_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL UNIQUE REFERENCES public.businesses(id) ON DELETE CASCADE,
  allow_negative_stock boolean NOT NULL DEFAULT false,
  auto_round_off boolean NOT NULL DEFAULT true,
  default_tax_inclusive boolean NOT NULL DEFAULT true,
  default_receipt_width text NOT NULL DEFAULT '80mm' CHECK (default_receipt_width IN ('58mm', '80mm', 'A4')),
  low_stock_alert_days integer NOT NULL DEFAULT 7,
  expiry_alert_days integer NOT NULL DEFAULT 30,
  slow_moving_days integer NOT NULL DEFAULT 30,
  enable_batch_tracking boolean NOT NULL DEFAULT true,
  upi_vpa text,
  invoice_footer_note text DEFAULT 'Thank you for shopping with us!',
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

DROP TRIGGER IF EXISTS trg_business_settings_updated_at ON public.business_settings;
CREATE TRIGGER trg_business_settings_updated_at
  BEFORE UPDATE ON public.business_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Auto-create profile row on auth.users signup
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, email, phone)
  VALUES (
    NEW.id,
    coalesce(NEW.raw_user_meta_data ->> 'full_name', split_part(coalesce(NEW.email, ''), '@', 1)),
    NEW.email,
    NEW.phone
  )
  ON CONFLICT (id) DO UPDATE SET
    email = COALESCE(EXCLUDED.email, public.profiles.email);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- Backfill profiles for users registered before migrations were applied
INSERT INTO public.profiles (id, full_name, email, phone)
SELECT
  au.id,
  coalesce(au.raw_user_meta_data ->> 'full_name', split_part(coalesce(au.email, ''), '@', 1)),
  au.email,
  au.phone
FROM auth.users au
ON CONFLICT (id) DO NOTHING;
