-- KhataScan Full Database Setup (auto-generated from supabase/migrations/*.sql)
-- Paste this entire file into Supabase Dashboard -> SQL Editor and click Run.

-- ============================================================================
-- Migration: 0001_extensions_and_enums.sql
-- ============================================================================
-- 0001_extensions_and_enums.sql
-- Core extensions and shared helper trigger functions for KhataScan.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Updated_at automatic timestamp trigger
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = timezone('utc', now());
  RETURN NEW;
END;
$$;

-- Append-only ledger guard (prevents UPDATE or DELETE on immutable ledger/audit tables)
CREATE OR REPLACE FUNCTION public.prevent_ledger_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_LEDGER_VIOLATION: Table % is append-only and cannot be %d.', TG_TABLE_NAME, TG_OP;
END;
$$;

-- Safe name normalization helper matching client normalization conventions
CREATE OR REPLACE FUNCTION public.normalize_catalog_text(input_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT regexp_replace(
    lower(trim(coalesce(input_text, ''))),
    '[^a-z0-9\u0900-\u097f]+',
    ' ',
    'g'
  );
$$;
-- ============================================================================
-- Migration: 0002_core_business_inventory.sql
-- ============================================================================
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
-- ============================================================================
-- Migration: 0003_super_admin_and_subscriptions.sql
-- ============================================================================
-- 0003_super_admin_and_subscriptions.sql
-- Super Admin authorization, subscription plans, manual subscriptions,
-- entitlements, suspension controls, usage counters, notes, and immutable audit logs.

CREATE TABLE IF NOT EXISTS public.platform_admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('SUPER_ADMIN', 'SUPPORT_ADMIN')),
  permissions jsonb NOT NULL DEFAULT '{"can_extend_limited": false, "max_extension_days": 14}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  created_by uuid REFERENCES auth.users(id),
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_platform_admins_active ON public.platform_admins(user_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.subscription_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  description text NOT NULL DEFAULT '',
  monthly_price numeric(12,2) NOT NULL DEFAULT 0 CHECK (monthly_price >= 0),
  yearly_price numeric(12,2) NOT NULL DEFAULT 0 CHECK (yearly_price >= 0),
  max_products integer NOT NULL DEFAULT 250 CHECK (max_products > 0),
  max_users integer NOT NULL DEFAULT 1 CHECK (max_users > 0),
  max_stores integer NOT NULL DEFAULT 1 CHECK (max_stores > 0),
  monthly_invoice_scans integer NOT NULL DEFAULT 25 CHECK (monthly_invoice_scans >= 0),
  feature_flags jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  display_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

DROP TRIGGER IF EXISTS trg_subscription_plans_updated_at ON public.subscription_plans;
CREATE TRIGGER trg_subscription_plans_updated_at
  BEFORE UPDATE ON public.subscription_plans
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Seed configurable default plans
INSERT INTO public.subscription_plans (
  name, slug, description, monthly_price, yearly_price,
  max_products, max_users, max_stores, monthly_invoice_scans,
  feature_flags, is_active, display_order
)
VALUES
  (
    'Free', 'FREE',
    'Basic product catalogue, manual billing, limited inventory, and Excel import/export.',
    0, 0, 150, 1, 1, 10,
    '{"invoice_scanning": false, "barcode_billing": false, "excel_import": true, "gst_reports": false, "customer_khata": false, "advanced_analytics": false, "multi_store": false, "supplier_management": false}'::jsonb,
    true, 1
  ),
  (
    'Starter', 'STARTER',
    'Local OCR invoice scanning allowance, full inventory ledger, barcode billing, and supplier management.',
    299, 2990, 1500, 3, 1, 120,
    '{"invoice_scanning": true, "barcode_billing": true, "excel_import": true, "gst_reports": true, "customer_khata": false, "advanced_analytics": false, "multi_store": false, "supplier_management": true}'::jsonb,
    true, 2
  ),
  (
    'Business', 'BUSINESS',
    'Higher OCR scan allowance, GST summaries, Digital Khata, and business intelligence reports.',
    699, 6990, 10000, 8, 1, 600,
    '{"invoice_scanning": true, "barcode_billing": true, "excel_import": true, "gst_reports": true, "customer_khata": true, "advanced_analytics": true, "multi_store": false, "supplier_management": true}'::jsonb,
    true, 3
  ),
  (
    'Pro', 'PRO',
    'High-volume supermarkets and wholesalers with multi-store operations and priority limits.',
    1499, 14990, 50000, 25, 10, 2500,
    '{"invoice_scanning": true, "barcode_billing": true, "excel_import": true, "gst_reports": true, "customer_khata": true, "advanced_analytics": true, "multi_store": true, "supplier_management": true}'::jsonb,
    true, 4
  )
ON CONFLICT (slug) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.business_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES public.subscription_plans(id),
  status text NOT NULL CHECK (status IN ('ACTIVE', 'TRIAL', 'EXPIRED', 'SUSPENDED', 'CANCELLED', 'PENDING')),
  source text NOT NULL CHECK (source IN ('MANUAL', 'COMPLIMENTARY', 'TRIAL', 'PROMOTIONAL', 'RAZORPAY', 'OTHER')),
  start_date timestamptz NOT NULL DEFAULT timezone('utc', now()),
  expiry_date timestamptz NOT NULL,
  granted_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  admin_notes text,
  revocation_reason text,
  external_provider text,
  external_subscription_id text,
  idempotency_key text,
  CHECK (expiry_date >= start_date)
);

-- At most one active/trial subscription per business
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_active_subscription
  ON public.business_subscriptions(business_id)
  WHERE status IN ('ACTIVE', 'TRIAL');
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_sub_idempotency
  ON public.business_subscriptions(business_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_business_subscriptions_status_expiry
  ON public.business_subscriptions(status, expiry_date);
DROP TRIGGER IF EXISTS trg_business_subscriptions_updated_at ON public.business_subscriptions;
CREATE TRIGGER trg_business_subscriptions_updated_at
  BEFORE UPDATE ON public.business_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.subscription_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES public.business_subscriptions(id) ON DELETE SET NULL,
  plan_id uuid NOT NULL REFERENCES public.subscription_plans(id),
  action text NOT NULL CHECK (action IN ('GRANTED', 'EXTENDED', 'REVOKED', 'PLAN_CHANGED', 'EXPIRED', 'TRIAL_CONVERTED', 'SUSPENDED', 'REACTIVATED', 'SCHEDULED')),
  previous_status text,
  new_status text NOT NULL,
  previous_plan_id uuid REFERENCES public.subscription_plans(id),
  new_plan_id uuid REFERENCES public.subscription_plans(id),
  source text NOT NULL,
  start_date timestamptz,
  expiry_date timestamptz,
  performed_by uuid REFERENCES auth.users(id),
  reason text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_subscription_history_business ON public.subscription_history(business_id, created_at DESC);
DROP TRIGGER IF EXISTS trg_subscription_history_immutable ON public.subscription_history;
CREATE TRIGGER trg_subscription_history_immutable
  BEFORE UPDATE OR DELETE ON public.subscription_history
  FOR EACH ROW EXECUTE FUNCTION public.prevent_ledger_mutation();

CREATE TABLE IF NOT EXISTS public.business_entitlements (
  business_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  plan_id uuid REFERENCES public.subscription_plans(id),
  plan_slug text NOT NULL DEFAULT 'FREE',
  subscription_id uuid REFERENCES public.business_subscriptions(id) ON DELETE SET NULL,
  subscription_status text NOT NULL DEFAULT 'EXPIRED',
  source text NOT NULL DEFAULT 'MANUAL',
  starts_at timestamptz,
  expires_at timestamptz,
  features jsonb NOT NULL DEFAULT '{}'::jsonb,
  limits jsonb NOT NULL DEFAULT '{}'::jsonb,
  feature_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  resolved_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.business_account_status (
  business_id uuid PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  suspension_reason text,
  read_only_when_suspended boolean NOT NULL DEFAULT true,
  suspended_at timestamptz,
  suspended_by uuid REFERENCES auth.users(id),
  reactivated_at timestamptz,
  reactivated_by uuid REFERENCES auth.users(id),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.user_account_status (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  suspension_reason text,
  suspended_at timestamptz,
  suspended_by uuid REFERENCES auth.users(id),
  reactivated_at timestamptz,
  reactivated_by uuid REFERENCES auth.users(id),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid REFERENCES auth.users(id),
  action text NOT NULL,
  target_type text NOT NULL,
  target_id uuid,
  business_id uuid REFERENCES public.businesses(id) ON DELETE SET NULL,
  previous_values jsonb,
  new_values jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  request_id uuid NOT NULL DEFAULT gen_random_uuid()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_time ON public.admin_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_business ON public.admin_audit_logs(business_id, created_at DESC);
DROP TRIGGER IF EXISTS trg_admin_audit_logs_immutable ON public.admin_audit_logs;
CREATE TRIGGER trg_admin_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.admin_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_ledger_mutation();

CREATE TABLE IF NOT EXISTS public.admin_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_type text NOT NULL CHECK (target_type IN ('USER', 'BUSINESS')),
  target_id uuid NOT NULL,
  business_id uuid REFERENCES public.businesses(id) ON DELETE CASCADE,
  author_admin_id uuid NOT NULL REFERENCES auth.users(id),
  note text NOT NULL CHECK (char_length(trim(note)) >= 1),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_admin_notes_target ON public.admin_notes(target_type, target_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.business_usage_counters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  period_key text NOT NULL, -- e.g. '2026-12' UTC month
  invoice_scans_count integer NOT NULL DEFAULT 0 CHECK (invoice_scans_count >= 0),
  products_count integer NOT NULL DEFAULT 0 CHECK (products_count >= 0),
  users_count integer NOT NULL DEFAULT 0 CHECK (users_count >= 0),
  stores_count integer NOT NULL DEFAULT 0 CHECK (stores_count >= 0),
  sales_count integer NOT NULL DEFAULT 0 CHECK (sales_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  UNIQUE (business_id, period_key)
);

CREATE TABLE IF NOT EXISTS public.platform_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  support_email text NOT NULL DEFAULT 'support@khatascan.local',
  support_phone text NOT NULL DEFAULT '',
  support_whatsapp text NOT NULL DEFAULT '',
  default_trial_days integer NOT NULL DEFAULT 14 CHECK (default_trial_days >= 0),
  default_trial_plan_slug text NOT NULL DEFAULT 'BUSINESS',
  allow_self_serve_trial boolean NOT NULL DEFAULT true,
  maintenance_mode boolean NOT NULL DEFAULT false,
  bootstrap_completed boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_by uuid REFERENCES auth.users(id)
);

INSERT INTO public.platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
-- ============================================================================
-- Migration: 0004_security_functions_and_rls.sql
-- ============================================================================
-- 0004_security_functions_and_rls.sql
-- Security functions, strict multi-tenant RLS policies, entitlement resolution,
-- and immediate UTC timestamp expiry checks.

CREATE OR REPLACE FUNCTION public.is_platform_admin(p_uid uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.platform_admins pa
    WHERE pa.user_id = p_uid
      AND pa.revoked_at IS NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin(p_uid uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.platform_admins pa
    WHERE pa.user_id = p_uid
      AND pa.role = 'SUPER_ADMIN'
      AND pa.revoked_at IS NULL
  );
$$;

CREATE OR REPLACE FUNCTION public.is_user_active(p_uid uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT p_uid IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.user_account_status uas
    WHERE uas.user_id = p_uid
      AND uas.status = 'SUSPENDED'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_business_active(p_business_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1
    FROM public.business_account_status bas
    WHERE bas.business_id = p_business_id
      AND bas.status = 'SUSPENDED'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_business_member(
  p_business_id uuid,
  p_allowed_roles text[] DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT public.is_user_active(auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.business_members bm
      WHERE bm.business_id = p_business_id
        AND bm.user_id = auth.uid()
        AND bm.is_active = true
        AND (p_allowed_roles IS NULL OR bm.role = ANY(p_allowed_roles))
    );
$$;

-- Safe public contact info for expired subscription screen (never exposes internal settings)
CREATE OR REPLACE FUNCTION public.get_public_platform_contact()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT jsonb_build_object(
    'support_email', ps.support_email,
    'support_phone', ps.support_phone,
    'support_whatsapp', ps.support_whatsapp,
    'maintenance_mode', ps.maintenance_mode
  )
  FROM public.platform_settings ps
  WHERE ps.id = 1;
$$;

-- Single canonical entitlement resolution service (real-time UTC checks)
CREATE OR REPLACE FUNCTION public.get_business_entitlements(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_period text := to_char(v_now, 'YYYY-MM');
  v_is_admin boolean := public.is_platform_admin(v_uid);
  v_user_status text := 'ACTIVE';
  v_user_reason text := NULL;
  v_biz_status text := 'ACTIVE';
  v_biz_reason text := NULL;
  v_biz_read_only boolean := true;
  v_sub public.business_subscriptions%ROWTYPE;
  v_plan public.subscription_plans%ROWTYPE;
  v_ent public.business_entitlements%ROWTYPE;
  v_usage public.business_usage_counters%ROWTYPE;
  v_effective_status text := 'EXPIRED';
  v_effective_features jsonb := '{}'::jsonb;
  v_effective_limits jsonb := '{}'::jsonb;
  v_is_operational boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;

  IF NOT v_is_admin AND NOT EXISTS (
    SELECT 1 FROM public.business_members bm
    WHERE bm.business_id = p_business_id AND bm.user_id = v_uid AND bm.is_active = true
  ) THEN
    RAISE EXCEPTION 'ACCESS_DENIED: Not a member of business %', p_business_id;
  END IF;

  SELECT status, suspension_reason INTO v_user_status, v_user_reason
  FROM public.user_account_status WHERE user_id = v_uid;
  v_user_status := coalesce(v_user_status, 'ACTIVE');

  SELECT status, suspension_reason, read_only_when_suspended
  INTO v_biz_status, v_biz_reason, v_biz_read_only
  FROM public.business_account_status WHERE business_id = p_business_id;
  v_biz_status := coalesce(v_biz_status, 'ACTIVE');
  v_biz_read_only := coalesce(v_biz_read_only, true);

  -- Latest active/trial OR most recent subscription
  SELECT * INTO v_sub
  FROM public.business_subscriptions bs
  WHERE bs.business_id = p_business_id
    AND (
      bs.status IN ('ACTIVE', 'TRIAL')
      OR (bs.status = 'PENDING' AND bs.start_date <= v_now AND bs.expiry_date > v_now)
    )
  ORDER BY
    CASE WHEN bs.status IN ('ACTIVE', 'TRIAL') THEN 0 ELSE 1 END,
    bs.expiry_date DESC
  LIMIT 1;

  IF NOT FOUND THEN
    SELECT * INTO v_sub
    FROM public.business_subscriptions bs
    WHERE bs.business_id = p_business_id
    ORDER BY bs.created_at DESC
    LIMIT 1;
  END IF;

  IF v_sub.id IS NOT NULL THEN
    SELECT * INTO v_plan FROM public.subscription_plans WHERE id = v_sub.plan_id;
    IF v_sub.status IN ('ACTIVE', 'TRIAL') THEN
      IF v_sub.expiry_date <= v_now THEN
        v_effective_status := 'EXPIRED';
      ELSIF v_sub.start_date > v_now THEN
        v_effective_status := 'PENDING';
      ELSE
        v_effective_status := v_sub.status;
      END IF;
    ELSIF v_sub.status = 'PENDING' AND v_sub.start_date <= v_now AND v_sub.expiry_date > v_now THEN
      v_effective_status := 'ACTIVE';
    ELSE
      v_effective_status := v_sub.status;
    END IF;
  ELSE
    -- Unsubscribed businesses default to EXPIRED unless assigned a plan
    SELECT * INTO v_plan FROM public.subscription_plans WHERE slug = 'FREE' LIMIT 1;
    v_effective_status := 'EXPIRED';
  END IF;

  SELECT * INTO v_ent FROM public.business_entitlements WHERE business_id = p_business_id;
  SELECT * INTO v_usage FROM public.business_usage_counters WHERE business_id = p_business_id AND period_key = v_period;

  IF v_effective_status IN ('ACTIVE', 'TRIAL') AND v_user_status = 'ACTIVE' AND v_biz_status = 'ACTIVE' THEN
    v_is_operational := true;
    v_effective_features := coalesce(v_plan.feature_flags, '{}'::jsonb) || coalesce(v_ent.feature_overrides, '{}'::jsonb);
  ELSE
    v_is_operational := false;
    v_effective_features := jsonb_build_object(
      'invoice_scanning', false,
      'barcode_billing', false,
      'excel_import', false,
      'gst_reports', false,
      'customer_khata', false,
      'advanced_analytics', false,
      'multi_store', false,
      'supplier_management', false
    );
  END IF;

  v_effective_limits := jsonb_build_object(
    'max_products', coalesce(v_plan.max_products, 0),
    'max_users', coalesce(v_plan.max_users, 0),
    'max_stores', coalesce(v_plan.max_stores, 0),
    'monthly_invoice_scans', coalesce(v_plan.monthly_invoice_scans, 0)
  );

  RETURN jsonb_build_object(
    'business_id', p_business_id,
    'plan', coalesce(v_plan.slug, 'FREE'),
    'plan_name', coalesce(v_plan.name, 'Free'),
    'plan_id', v_plan.id,
    'subscription_id', v_sub.id,
    'subscription_status', v_effective_status,
    'source', coalesce(v_sub.source, 'MANUAL'),
    'starts_at', v_sub.start_date,
    'expires_at', v_sub.expiry_date,
    'user_status', v_user_status,
    'user_suspension_reason', v_user_reason,
    'business_status', v_biz_status,
    'business_suspension_reason', v_biz_reason,
    'read_only_when_suspended', v_biz_read_only,
    'is_operational', v_is_operational,
    'features', v_effective_features,
    'limits', v_effective_limits,
    'usage', jsonb_build_object(
      'period_key', v_period,
      'invoice_scans_count', coalesce(v_usage.invoice_scans_count, 0),
      'products_count', (SELECT count(*) FROM public.products p WHERE p.business_id = p_business_id AND p.is_active = true),
      'users_count', (SELECT count(*) FROM public.business_members bm WHERE bm.business_id = p_business_id AND bm.is_active = true),
      'stores_count', (SELECT count(*) FROM public.stores s WHERE s.business_id = p_business_id AND s.is_active = true),
      'sales_count', coalesce(v_usage.sales_count, 0)
    ),
    'checked_at_utc', v_now
  );
END;
$$;

-- Hard database guard called by all transactional business RPCs
CREATE OR REPLACE FUNCTION public.assert_business_operational(
  p_business_id uuid,
  p_allowed_roles text[],
  p_required_feature text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_ent jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.business_members bm
    WHERE bm.business_id = p_business_id
      AND bm.user_id = v_uid
      AND bm.is_active = true
      AND (p_allowed_roles IS NULL OR bm.role = ANY(p_allowed_roles))
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN_ROLE: Insufficient business permissions.';
  END IF;

  v_ent := public.get_business_entitlements(p_business_id);

  IF (v_ent ->> 'user_status') = 'SUSPENDED' THEN
    RAISE EXCEPTION 'USER_SUSPENDED: Your user account is suspended.';
  END IF;

  IF (v_ent ->> 'business_status') = 'SUSPENDED' THEN
    RAISE EXCEPTION 'BUSINESS_SUSPENDED: This business account is suspended.';
  END IF;

  IF (v_ent ->> 'subscription_status') NOT IN ('ACTIVE', 'TRIAL') THEN
    RAISE EXCEPTION 'SUBSCRIPTION_%: Active subscription required to perform this action.', v_ent ->> 'subscription_status';
  END IF;

  IF p_required_feature IS NOT NULL AND coalesce((v_ent -> 'features' ->> p_required_feature)::boolean, false) = false THEN
    RAISE EXCEPTION 'FEATURE_RESTRICTED: Plan does not include %.', p_required_feature;
  END IF;

  RETURN v_ent;
END;
$$;

-- Enable RLS across ALL tables
DO $$
DECLARE
  tbl text;
  all_tables text[] := ARRAY[
    'profiles','businesses','business_members','stores','categories','products',
    'product_barcodes','product_aliases','product_units','product_price_history',
    'suppliers','supplier_product_mappings','supplier_invoice_templates',
    'purchase_invoices','purchase_invoice_items','inventory_batches','inventory_balances',
    'stock_movements','customers','sales','sale_items','sale_payments','sale_returns',
    'sale_return_items','purchase_returns','customer_ledger','supplier_ledger',
    'expenses','purchase_orders','purchase_order_items','devices','idempotency_records',
    'audit_logs','business_settings','platform_admins','subscription_plans',
    'business_subscriptions','subscription_history','business_entitlements',
    'business_account_status','user_account_status','admin_audit_logs','admin_notes',
    'business_usage_counters','platform_settings'
  ];
BEGIN
  FOREACH tbl IN ARRAY all_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
  END LOOP;
END $$;

-- Column-level restriction: customers must never read internal admin_notes or granted_by
REVOKE SELECT (admin_notes, granted_by) ON public.business_subscriptions FROM authenticated, anon;

-- Profiles policies
DROP POLICY IF EXISTS profiles_select ON public.profiles;
CREATE POLICY profiles_select ON public.profiles FOR SELECT USING (
  id = auth.uid() OR public.is_platform_admin()
);
DROP POLICY IF EXISTS profiles_update ON public.profiles;
CREATE POLICY profiles_update ON public.profiles FOR UPDATE USING (
  id = auth.uid() AND public.is_user_active(auth.uid())
) WITH CHECK (id = auth.uid());

-- Businesses policies
DROP POLICY IF EXISTS businesses_select ON public.businesses;
CREATE POLICY businesses_select ON public.businesses FOR SELECT USING (
  public.is_business_member(id) OR public.is_platform_admin()
);
DROP POLICY IF EXISTS businesses_update ON public.businesses;
CREATE POLICY businesses_update ON public.businesses FOR UPDATE USING (
  public.is_business_member(id, ARRAY['OWNER', 'MANAGER']) AND public.is_business_active(id)
) WITH CHECK (
  public.is_business_member(id, ARRAY['OWNER', 'MANAGER']) AND public.is_business_active(id)
);

-- Business members policies
DROP POLICY IF EXISTS business_members_select ON public.business_members;
CREATE POLICY business_members_select ON public.business_members FOR SELECT USING (
  user_id = auth.uid() OR public.is_business_member(business_id) OR public.is_platform_admin()
);
DROP POLICY IF EXISTS business_members_manage ON public.business_members;
CREATE POLICY business_members_manage ON public.business_members FOR ALL USING (
  public.is_business_member(business_id, ARRAY['OWNER']) AND public.is_business_active(business_id)
) WITH CHECK (
  public.is_business_member(business_id, ARRAY['OWNER']) AND public.is_business_active(business_id)
);

-- Generic tenant-scoped read/write policies for catalogue & operational tables
DO $$
DECLARE
  t text;
  tenant_rw_tables text[] := ARRAY[
    'stores','categories','products','product_barcodes','product_aliases','product_units',
    'suppliers','supplier_product_mappings','supplier_invoice_templates',
    'customers','expenses','purchase_orders','purchase_order_items','devices','business_settings'
  ];
  tenant_ro_ledger_tables text[] := ARRAY[
    'product_price_history','purchase_invoices','purchase_invoice_items',
    'inventory_batches','inventory_balances','stock_movements','sales','sale_items',
    'sale_payments','sale_returns','sale_return_items','purchase_returns',
    'customer_ledger','supplier_ledger','idempotency_records','audit_logs'
  ];
BEGIN
  FOREACH t IN ARRAY tenant_rw_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', t || '_select', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', t || '_insert', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', t || '_update', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', t || '_delete', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (public.is_business_member(business_id) OR public.is_platform_admin());', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (public.is_business_member(business_id, ARRAY[''OWNER'',''MANAGER'',''INVENTORY_OPERATOR'',''CASHIER'']) AND public.is_business_active(business_id));', t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE USING (public.is_business_member(business_id, ARRAY[''OWNER'',''MANAGER'',''INVENTORY_OPERATOR'']) AND public.is_business_active(business_id)) WITH CHECK (public.is_business_member(business_id, ARRAY[''OWNER'',''MANAGER'',''INVENTORY_OPERATOR'']) AND public.is_business_active(business_id));', t || '_update', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE USING (public.is_business_member(business_id, ARRAY[''OWNER'',''MANAGER'']) AND public.is_business_active(business_id));', t || '_delete', t);
  END LOOP;

  -- Ledger & financial transaction tables: SELECT only by members/admins; writes MUST go through transactional RPCs!
  FOREACH t IN ARRAY tenant_ro_ledger_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (public.is_business_member(business_id) OR public.is_platform_admin());', t || '_select', t);
  END LOOP;
END $$;

-- Super Admin & Subscription tables RLS
DROP POLICY IF EXISTS platform_admins_select ON public.platform_admins;
CREATE POLICY platform_admins_select ON public.platform_admins FOR SELECT USING (
  user_id = auth.uid() OR public.is_platform_admin()
);

DROP POLICY IF EXISTS subscription_plans_select ON public.subscription_plans;
CREATE POLICY subscription_plans_select ON public.subscription_plans FOR SELECT USING (
  is_active = true OR public.is_platform_admin()
);

DROP POLICY IF EXISTS business_subscriptions_select ON public.business_subscriptions;
CREATE POLICY business_subscriptions_select ON public.business_subscriptions FOR SELECT USING (
  public.is_business_member(business_id) OR public.is_platform_admin()
);

DROP POLICY IF EXISTS subscription_history_select ON public.subscription_history;
CREATE POLICY subscription_history_select ON public.subscription_history FOR SELECT USING (
  public.is_business_member(business_id) OR public.is_platform_admin()
);

DROP POLICY IF EXISTS business_entitlements_select ON public.business_entitlements;
CREATE POLICY business_entitlements_select ON public.business_entitlements FOR SELECT USING (
  public.is_business_member(business_id) OR public.is_platform_admin()
);

DROP POLICY IF EXISTS business_account_status_select ON public.business_account_status;
CREATE POLICY business_account_status_select ON public.business_account_status FOR SELECT USING (
  public.is_business_member(business_id) OR public.is_platform_admin()
);

DROP POLICY IF EXISTS user_account_status_select ON public.user_account_status;
CREATE POLICY user_account_status_select ON public.user_account_status FOR SELECT USING (
  user_id = auth.uid() OR public.is_platform_admin()
);

DROP POLICY IF EXISTS admin_audit_logs_select ON public.admin_audit_logs;
CREATE POLICY admin_audit_logs_select ON public.admin_audit_logs FOR SELECT USING (
  public.is_platform_admin()
);

DROP POLICY IF EXISTS admin_notes_select ON public.admin_notes;
CREATE POLICY admin_notes_select ON public.admin_notes FOR SELECT USING (
  public.is_platform_admin()
);

DROP POLICY IF EXISTS business_usage_counters_select ON public.business_usage_counters;
CREATE POLICY business_usage_counters_select ON public.business_usage_counters FOR SELECT USING (
  public.is_business_member(business_id) OR public.is_platform_admin()
);

DROP POLICY IF EXISTS platform_settings_select ON public.platform_settings;
CREATE POLICY platform_settings_select ON public.platform_settings FOR SELECT USING (
  public.is_platform_admin()
);
-- ============================================================================
-- Migration: 0005_transactional_business_rpcs.sql
-- ============================================================================
-- 0005_transactional_business_rpcs.sql
-- Atomic PostgreSQL RPC functions for onboarding, purchase invoice approval,
-- POS billing, returns, stock adjustments, Khata payments, and scan usage counters.

CREATE OR REPLACE FUNCTION public.create_business_with_owner(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_business_id uuid;
  v_store_id uuid;
  v_settings public.platform_settings%ROWTYPE;
  v_plan public.subscription_plans%ROWTYPE;
  v_sub_id uuid;
  v_sub_status text := 'ACTIVE';
  v_sub_source text := 'FREE';
  v_expiry timestamptz;
  v_ent jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public.is_user_active(v_uid) THEN
    RAISE EXCEPTION 'AUTH_OR_ACCOUNT_INVALID';
  END IF;

  INSERT INTO public.businesses (
    name, business_type, owner_id, phone, email, address, city, state, pincode,
    gstin, is_gst_registered, currency, default_language
  ) VALUES (
    trim(p_payload ->> 'name'),
    coalesce(p_payload ->> 'business_type', 'KIRANA_RETAIL'),
    v_uid,
    NULLIF(trim(coalesce(p_payload ->> 'phone', '')), ''),
    NULLIF(trim(coalesce(p_payload ->> 'email', '')), ''),
    NULLIF(trim(coalesce(p_payload ->> 'address', '')), ''),
    NULLIF(trim(coalesce(p_payload ->> 'city', '')), ''),
    NULLIF(trim(coalesce(p_payload ->> 'state', '')), ''),
    NULLIF(trim(coalesce(p_payload ->> 'pincode', '')), ''),
    NULLIF(upper(trim(coalesce(p_payload ->> 'gstin', ''))), ''),
    coalesce((p_payload ->> 'is_gst_registered')::boolean, false),
    coalesce(p_payload ->> 'currency', 'INR'),
    coalesce(p_payload ->> 'default_language', 'en')
  )
  RETURNING id INTO v_business_id;

  INSERT INTO public.business_members (business_id, user_id, role, is_active, invited_by)
  VALUES (v_business_id, v_uid, 'OWNER', true, v_uid);

  INSERT INTO public.stores (business_id, name, code, address, phone, is_primary)
  VALUES (
    v_business_id,
    coalesce(NULLIF(trim(coalesce(p_payload ->> 'store_name', '')), ''), 'Main Store'),
    'MAIN',
    NULLIF(trim(coalesce(p_payload ->> 'address', '')), ''),
    NULLIF(trim(coalesce(p_payload ->> 'phone', '')), ''),
    true
  )
  RETURNING id INTO v_store_id;

  INSERT INTO public.business_settings (business_id, upi_vpa)
  VALUES (v_business_id, NULLIF(trim(coalesce(p_payload ->> 'upi_vpa', '')), ''));

  INSERT INTO public.business_account_status (business_id, status)
  VALUES (v_business_id, 'ACTIVE');

  -- Ensure profile row exists and update name/phone/language if provided
  INSERT INTO public.profiles (id, full_name, email, phone, preferred_language)
  VALUES (
    v_uid,
    coalesce(NULLIF(trim(coalesce(p_payload ->> 'owner_name', '')), ''), 'Store Owner'),
    NULLIF(trim(coalesce(p_payload ->> 'email', '')), ''),
    NULLIF(trim(coalesce(p_payload ->> 'phone', '')), ''),
    coalesce(NULLIF(trim(coalesce(p_payload ->> 'default_language', '')), ''), 'en')
  )
  ON CONFLICT (id) DO UPDATE SET
    full_name = coalesce(NULLIF(trim(coalesce(p_payload ->> 'owner_name', '')), ''), public.profiles.full_name),
    phone = coalesce(NULLIF(trim(coalesce(p_payload ->> 'phone', '')), ''), public.profiles.phone),
    email = coalesce(NULLIF(trim(coalesce(p_payload ->> 'email', '')), ''), public.profiles.email),
    preferred_language = coalesce(NULLIF(trim(coalesce(p_payload ->> 'default_language', '')), ''), public.profiles.preferred_language);

  SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;

  IF coalesce(v_settings.allow_self_serve_trial, true) AND coalesce(v_settings.default_trial_days, 0) > 0 THEN
    SELECT * INTO v_plan FROM public.subscription_plans
    WHERE slug = coalesce(v_settings.default_trial_plan_slug, 'BUSINESS') AND is_active = true LIMIT 1;
    IF NOT FOUND THEN
      SELECT * INTO v_plan FROM public.subscription_plans WHERE slug = 'FREE' LIMIT 1;
    END IF;
    v_sub_status := 'TRIAL';
    v_sub_source := 'TRIAL';
    v_expiry := v_now + make_interval(days => v_settings.default_trial_days);
  ELSE
    SELECT * INTO v_plan FROM public.subscription_plans WHERE slug = 'FREE' LIMIT 1;
    v_sub_status := 'ACTIVE';
    v_sub_source := 'MANUAL';
    v_expiry := v_now + interval '3650 days';
  END IF;

  INSERT INTO public.business_subscriptions (
    business_id, plan_id, status, source, start_date, expiry_date
  ) VALUES (
    v_business_id, v_plan.id, v_sub_status, v_sub_source, v_now, v_expiry
  ) RETURNING id INTO v_sub_id;

  INSERT INTO public.subscription_history (
    business_id, subscription_id, plan_id, action, previous_status, new_status,
    new_plan_id, source, start_date, expiry_date, performed_by, reason
  ) VALUES (
    v_business_id, v_sub_id, v_plan.id, 'GRANTED', NULL, v_sub_status,
    v_plan.id, v_sub_source, v_now, v_expiry, v_uid, 'Initial business onboarding entitlement'
  );

  v_ent := public.get_business_entitlements(v_business_id);

  INSERT INTO public.business_entitlements (
    business_id, plan_id, plan_slug, subscription_id, subscription_status,
    source, starts_at, expires_at, features, limits, resolved_at
  ) VALUES (
    v_business_id, v_plan.id, v_plan.slug, v_sub_id, v_sub_status,
    v_sub_source, v_now, v_expiry, v_ent -> 'features', v_ent -> 'limits', v_now
  )
  ON CONFLICT (business_id) DO UPDATE SET
    plan_id = EXCLUDED.plan_id,
    plan_slug = EXCLUDED.plan_slug,
    subscription_id = EXCLUDED.subscription_id,
    subscription_status = EXCLUDED.subscription_status,
    source = EXCLUDED.source,
    starts_at = EXCLUDED.starts_at,
    expires_at = EXCLUDED.expires_at,
    features = EXCLUDED.features,
    limits = EXCLUDED.limits,
    resolved_at = EXCLUDED.resolved_at;

  RETURN jsonb_build_object(
    'business_id', v_business_id,
    'store_id', v_store_id,
    'entitlements', v_ent
  );
END;
$$;

-- Idempotent scan quota check & increment
CREATE OR REPLACE FUNCTION public.record_invoice_scan_usage(
  p_business_id uuid,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_ent jsonb;
  v_existing jsonb;
  v_now timestamptz := timezone('utc', now());
  v_period text := to_char(v_now, 'YYYY-MM');
  v_limit integer;
  v_current integer;
  v_resp jsonb;
BEGIN
  v_ent := public.assert_business_operational(p_business_id, ARRAY['OWNER','MANAGER','INVENTORY_OPERATOR'], 'invoice_scanning');

  SELECT response_payload INTO v_existing
  FROM public.idempotency_records
  WHERE business_id = p_business_id
    AND idempotency_key = p_idempotency_key
    AND operation_type = 'INVOICE_SCAN_USAGE';

  IF FOUND THEN
    RETURN v_existing;
  END IF;

  INSERT INTO public.business_usage_counters (business_id, period_key)
  VALUES (p_business_id, v_period)
  ON CONFLICT (business_id, period_key) DO NOTHING;

  SELECT invoice_scans_count INTO v_current
  FROM public.business_usage_counters
  WHERE business_id = p_business_id AND period_key = v_period
  FOR UPDATE;

  v_limit := coalesce((v_ent -> 'limits' ->> 'monthly_invoice_scans')::integer, 0);

  IF v_limit > 0 AND v_current >= v_limit THEN
    RAISE EXCEPTION 'SCAN_QUOTA_EXCEEDED: Monthly invoice scan limit (%) reached for your plan.', v_limit;
  END IF;

  UPDATE public.business_usage_counters
  SET invoice_scans_count = invoice_scans_count + 1, updated_at = v_now
  WHERE business_id = p_business_id AND period_key = v_period
  RETURNING invoice_scans_count INTO v_current;

  v_resp := jsonb_build_object(
    'period_key', v_period,
    'invoice_scans_count', v_current,
    'monthly_invoice_scans', v_limit
  );

  INSERT INTO public.idempotency_records (business_id, idempotency_key, operation_type, response_payload)
  VALUES (p_business_id, p_idempotency_key, 'INVOICE_SCAN_USAGE', v_resp);

  RETURN v_resp;
END;
$$;

-- Atomic 11-step purchase invoice approval
CREATE OR REPLACE FUNCTION public.approve_purchase_invoice(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_business_id uuid := (p_payload ->> 'business_id')::uuid;
  v_store_id uuid := (p_payload ->> 'store_id')::uuid;
  v_idem_key text := p_payload ->> 'idempotency_key';
  v_existing jsonb;
  v_supplier_id uuid;
  v_supplier_name text := trim(coalesce(p_payload -> 'supplier' ->> 'name', ''));
  v_supplier_gstin text := NULLIF(upper(trim(coalesce(p_payload -> 'supplier' ->> 'gstin', ''))), '');
  v_invoice_number text := trim(p_payload ->> 'invoice_number');
  v_invoice_date date := coalesce((p_payload ->> 'invoice_date')::date, CURRENT_DATE);
  v_due_date date := NULLIF(p_payload ->> 'due_date', '')::date;
  v_invoice_id uuid;
  v_item jsonb;
  v_product_id uuid;
  v_item_id uuid;
  v_batch_id uuid;
  v_qty numeric(14,4);
  v_paid_qty numeric(14,4);
  v_free_qty numeric(14,4);
  v_conv numeric(14,4);
  v_base_qty numeric(14,4);
  v_rate numeric(14,4);
  v_line_total numeric(14,2);
  v_taxable numeric(14,2);
  v_old_stock numeric(14,4);
  v_old_wac numeric(14,4);
  v_new_stock numeric(14,4);
  v_new_wac numeric(14,4);
  v_grand_total numeric(14,2) := 0;
  v_subtotal numeric(14,2) := 0;
  v_cgst numeric(14,2) := coalesce((p_payload ->> 'cgst_amount')::numeric, 0);
  v_sgst numeric(14,2) := coalesce((p_payload ->> 'sgst_amount')::numeric, 0);
  v_igst numeric(14,2) := coalesce((p_payload ->> 'igst_amount')::numeric, 0);
  v_cess numeric(14,2) := coalesce((p_payload ->> 'cess_amount')::numeric, 0);
  v_discount numeric(14,2) := coalesce((p_payload ->> 'discount_amount')::numeric, 0);
  v_add_charges numeric(14,2) := coalesce((p_payload ->> 'additional_charges')::numeric, 0);
  v_round_off numeric(10,2) := coalesce((p_payload ->> 'round_off')::numeric, 0);
  v_amount_paid numeric(14,2) := coalesce((p_payload ->> 'amount_paid')::numeric, 0);
  v_is_credit_note boolean := coalesce((p_payload ->> 'is_credit_note')::boolean, false);
  v_sup_bal numeric(14,2);
  v_resp jsonb;
BEGIN
  -- 1. Validate permissions & subscription entitlement
  PERFORM public.assert_business_operational(v_business_id, ARRAY['OWNER','MANAGER','INVENTORY_OPERATOR'], NULL);

  IF v_idem_key IS NOT NULL THEN
    SELECT response_payload INTO v_existing
    FROM public.idempotency_records
    WHERE business_id = v_business_id
      AND idempotency_key = v_idem_key
      AND operation_type = 'APPROVE_PURCHASE_INVOICE';
    IF FOUND THEN
      RETURN v_existing;
    END IF;
  END IF;

  -- 3. Create or update supplier
  v_supplier_id := NULLIF(p_payload -> 'supplier' ->> 'id', '')::uuid;
  IF v_supplier_id IS NULL THEN
    SELECT id INTO v_supplier_id
    FROM public.suppliers
    WHERE business_id = v_business_id
      AND (
        (v_supplier_gstin IS NOT NULL AND gstin = v_supplier_gstin)
        OR normalized_name = public.normalize_catalog_text(v_supplier_name)
      )
    LIMIT 1;
  END IF;

  IF v_supplier_id IS NULL THEN
    IF v_supplier_name = '' THEN
      RAISE EXCEPTION 'SUPPLIER_REQUIRED';
    END IF;
    INSERT INTO public.suppliers (business_id, name, normalized_name, gstin, phone, address)
    VALUES (
      v_business_id,
      v_supplier_name,
      public.normalize_catalog_text(v_supplier_name),
      v_supplier_gstin,
      NULLIF(p_payload -> 'supplier' ->> 'phone', ''),
      NULLIF(p_payload -> 'supplier' ->> 'address', '')
    )
    RETURNING id INTO v_supplier_id;
  ELSE
    UPDATE public.suppliers SET
      gstin = coalesce(v_supplier_gstin, gstin),
      phone = coalesce(NULLIF(p_payload -> 'supplier' ->> 'phone', ''), phone),
      address = coalesce(NULLIF(p_payload -> 'supplier' ->> 'address', ''), address)
    WHERE id = v_supplier_id AND business_id = v_business_id;
  END IF;

  -- 2. Check duplicate invoice for supplier
  IF EXISTS (
    SELECT 1 FROM public.purchase_invoices
    WHERE business_id = v_business_id
      AND supplier_id = v_supplier_id
      AND lower(invoice_number) = lower(v_invoice_number)
      AND status <> 'CANCELLED'
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_INVOICE: Invoice % already approved for this supplier.', v_invoice_number;
  END IF;

  -- Verify store belongs to business
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = v_store_id AND business_id = v_business_id) THEN
    SELECT id INTO v_store_id FROM public.stores WHERE business_id = v_business_id AND is_primary = true LIMIT 1;
  END IF;

  -- 5. Create purchase invoice header (totals verified from items below)
  INSERT INTO public.purchase_invoices (
    business_id, store_id, supplier_id, invoice_number, invoice_date, due_date,
    currency, subtotal, discount_amount, taxable_amount, cgst_amount, sgst_amount,
    igst_amount, cess_amount, additional_charges, round_off, grand_total,
    amount_paid, payment_status, status, is_credit_note, ocr_engine_used,
    verification_summary, idempotency_key, created_by, approved_by, approved_at
  ) VALUES (
    v_business_id, v_store_id, v_supplier_id, v_invoice_number, v_invoice_date, v_due_date,
    coalesce(p_payload ->> 'currency', 'INR'),
    coalesce((p_payload ->> 'subtotal')::numeric, 0),
    v_discount,
    coalesce((p_payload ->> 'taxable_amount')::numeric, 0),
    v_cgst, v_sgst, v_igst, v_cess, v_add_charges, v_round_off,
    coalesce((p_payload ->> 'grand_total')::numeric, 0),
    v_amount_paid,
    CASE
      WHEN v_amount_paid <= 0 THEN 'UNPAID'
      WHEN v_amount_paid < coalesce((p_payload ->> 'grand_total')::numeric, 0) THEN 'PARTIAL'
      ELSE 'PAID'
    END,
    'APPROVED',
    v_is_credit_note,
    p_payload ->> 'ocr_engine_used',
    coalesce(p_payload -> 'verification_summary', '{}'::jsonb),
    v_idem_key,
    v_uid, v_uid, v_now
  )
  RETURNING id INTO v_invoice_id;

  -- Process each verified item row
  FOR v_item IN SELECT * FROM jsonb_array_elements(coalesce(p_payload -> 'items', '[]'::jsonb)) LOOP
    v_product_id := NULLIF(v_item ->> 'product_id', '')::uuid;
    v_paid_qty := coalesce((v_item ->> 'paid_quantity')::numeric, (v_item ->> 'quantity')::numeric, 0);
    v_free_qty := coalesce((v_item ->> 'free_quantity')::numeric, 0);
    v_qty := v_paid_qty + v_free_qty;
    v_conv := greatest(coalesce((v_item ->> 'conversion_factor')::numeric, 1), 0.0001);
    v_base_qty := v_qty * v_conv;
    v_rate := coalesce((v_item ->> 'purchase_rate')::numeric, 0);
    v_taxable := coalesce((v_item ->> 'taxable_value')::numeric, round((v_paid_qty * v_rate - coalesce((v_item ->> 'discount_amount')::numeric, 0))::numeric, 2));
    v_line_total := coalesce((v_item ->> 'line_total')::numeric, round((v_taxable * (1 + coalesce((v_item ->> 'tax_rate')::numeric, 0) / 100.0))::numeric, 2));
    v_subtotal := v_subtotal + v_taxable;

    -- 4. Register approved new product if not mapped to existing
    IF v_product_id IS NULL THEN
      INSERT INTO public.products (
        business_id, name, normalized_name, sku, brand, variant, package_size,
        hsn_code, tax_rate, purchase_price, selling_price, mrp, base_unit, track_batches
      ) VALUES (
        v_business_id,
        coalesce(NULLIF(trim(coalesce(v_item ->> 'normalized_name', '')), ''), trim(v_item ->> 'original_description')),
        public.normalize_catalog_text(coalesce(NULLIF(trim(coalesce(v_item ->> 'normalized_name', '')), ''), trim(v_item ->> 'original_description'))),
        NULLIF(trim(coalesce(v_item ->> 'internal_sku', '')), ''),
        NULLIF(trim(coalesce(v_item ->> 'brand', '')), ''),
        NULLIF(trim(coalesce(v_item ->> 'variant', '')), ''),
        NULLIF(trim(coalesce(v_item ->> 'package_size', '')), ''),
        NULLIF(trim(coalesce(v_item ->> 'hsn_code', '')), ''),
        coalesce((v_item ->> 'tax_rate')::numeric, 0),
        round(v_rate / v_conv, 4),
        coalesce((v_item ->> 'selling_price')::numeric, (v_item ->> 'mrp')::numeric, round((v_rate / v_conv) * 1.15, 2)),
        NULLIF((v_item ->> 'mrp')::numeric, 0),
        coalesce(NULLIF(v_item ->> 'base_unit', ''), 'pcs'),
        NULLIF(trim(coalesce(v_item ->> 'batch_number', '')), '') IS NOT NULL
          OR NULLIF(trim(coalesce(v_item ->> 'expiry_date', '')), '') IS NOT NULL
      )
      RETURNING id INTO v_product_id;

      IF NULLIF(trim(coalesce(v_item ->> 'barcode', '')), '') IS NOT NULL THEN
        INSERT INTO public.product_barcodes (business_id, product_id, barcode, is_primary)
        VALUES (v_business_id, v_product_id, trim(v_item ->> 'barcode'), true)
        ON CONFLICT (business_id, barcode) DO NOTHING;
      END IF;
    ELSE
      -- Verify product belongs to tenant
      IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product_id AND business_id = v_business_id) THEN
        RAISE EXCEPTION 'CROSS_TENANT_PRODUCT_REJECTED';
      END IF;
    END IF;

    -- Persist supplier mapping & alias for future invoice intelligence
    INSERT INTO public.product_aliases (business_id, product_id, alias_name, normalized_alias)
    VALUES (
      v_business_id, v_product_id,
      v_item ->> 'original_description',
      public.normalize_catalog_text(v_item ->> 'original_description')
    )
    ON CONFLICT (business_id, normalized_alias) DO UPDATE SET
      confirmed_count = public.product_aliases.confirmed_count + 1;

    INSERT INTO public.supplier_product_mappings (
      business_id, supplier_id, product_id, supplier_sku, supplier_product_name,
      normalized_supplier_name, default_purchase_unit, conversion_factor,
      last_purchase_rate, last_purchased_at
    ) VALUES (
      v_business_id, v_supplier_id, v_product_id,
      NULLIF(v_item ->> 'supplier_sku', ''),
      v_item ->> 'original_description',
      public.normalize_catalog_text(v_item ->> 'original_description'),
      coalesce(v_item ->> 'purchase_unit', 'pcs'),
      v_conv, v_rate, v_now
    )
    ON CONFLICT (business_id, supplier_id, normalized_supplier_name) DO UPDATE SET
      product_id = EXCLUDED.product_id,
      conversion_factor = EXCLUDED.conversion_factor,
      last_purchase_rate = EXCLUDED.last_purchase_rate,
      last_purchased_at = v_now,
      confirmed_count = public.supplier_product_mappings.confirmed_count + 1;

    -- 6. Purchase invoice item
    INSERT INTO public.purchase_invoice_items (
      business_id, purchase_invoice_id, product_id, original_description, normalized_name,
      supplier_sku, barcode, hsn_code, brand, variant, package_size, quantity,
      purchase_unit, base_quantity, paid_quantity, free_quantity, pack_size,
      purchase_rate, mrp, discount_amount, tax_rate, taxable_value, line_total,
      batch_number, manufacturing_date, expiry_date, extraction_confidence, validation_status
    ) VALUES (
      v_business_id, v_invoice_id, v_product_id,
      v_item ->> 'original_description',
      coalesce(v_item ->> 'normalized_name', v_item ->> 'original_description'),
      NULLIF(v_item ->> 'supplier_sku', ''),
      NULLIF(v_item ->> 'barcode', ''),
      NULLIF(v_item ->> 'hsn_code', ''),
      NULLIF(v_item ->> 'brand', ''),
      NULLIF(v_item ->> 'variant', ''),
      NULLIF(v_item ->> 'package_size', ''),
      v_qty,
      coalesce(v_item ->> 'purchase_unit', 'pcs'),
      v_base_qty, v_paid_qty, v_free_qty,
      coalesce((v_item ->> 'pack_size')::numeric, 1),
      v_rate,
      NULLIF((v_item ->> 'mrp')::numeric, 0),
      coalesce((v_item ->> 'discount_amount')::numeric, 0),
      coalesce((v_item ->> 'tax_rate')::numeric, 0),
      v_taxable, v_line_total,
      NULLIF(v_item ->> 'batch_number', ''),
      NULLIF(v_item ->> 'manufacturing_date', '')::date,
      NULLIF(v_item ->> 'expiry_date', '')::date,
      (v_item ->> 'extraction_confidence')::numeric,
      coalesce(v_item ->> 'validation_status', 'VERIFIED')
    )
    RETURNING id INTO v_item_id;

    -- 7. Batch tracking when batch_number or expiry_date provided
    v_batch_id := NULL;
    IF NULLIF(trim(coalesce(v_item ->> 'batch_number', '')), '') IS NOT NULL
       OR NULLIF(trim(coalesce(v_item ->> 'expiry_date', '')), '') IS NOT NULL THEN
      INSERT INTO public.inventory_batches (
        business_id, store_id, product_id, purchase_invoice_item_id,
        batch_number, manufacturing_date, expiry_date, purchase_rate, mrp,
        initial_qty, remaining_qty
      ) VALUES (
        v_business_id, v_store_id, v_product_id, v_item_id,
        coalesce(NULLIF(trim(coalesce(v_item ->> 'batch_number', '')), ''), 'BATCH-' || to_char(v_now, 'YYYYMMDD')),
        NULLIF(v_item ->> 'manufacturing_date', '')::date,
        NULLIF(v_item ->> 'expiry_date', '')::date,
        round(v_rate / v_conv, 4),
        NULLIF((v_item ->> 'mrp')::numeric, 0),
        CASE WHEN v_is_credit_note THEN -abs(v_base_qty) ELSE v_base_qty END,
        CASE WHEN v_is_credit_note THEN 0 ELSE v_base_qty END
      )
      RETURNING id INTO v_batch_id;
    END IF;

    -- 8 & 9. Lock inventory balance, update weighted average cost, append stock movement
    INSERT INTO public.inventory_balances (business_id, store_id, product_id, current_stock, weighted_avg_cost)
    VALUES (v_business_id, v_store_id, v_product_id, 0, round(v_rate / v_conv, 4))
    ON CONFLICT (business_id, store_id, product_id) DO NOTHING;

    SELECT current_stock, weighted_avg_cost
    INTO v_old_stock, v_old_wac
    FROM public.inventory_balances
    WHERE business_id = v_business_id AND store_id = v_store_id AND product_id = v_product_id
    FOR UPDATE;

    IF v_is_credit_note THEN
      v_new_stock := v_old_stock - abs(v_base_qty);
      v_new_wac := v_old_wac;
    ELSE
      v_new_stock := v_old_stock + v_base_qty;
      IF v_new_stock > 0 THEN
        v_new_wac := round(
          ((greatest(v_old_stock, 0) * v_old_wac) + (v_paid_qty * v_rate)) / NULLIF(greatest(v_old_stock, 0) + v_base_qty, 0),
          4
        );
      ELSE
        v_new_wac := round(v_rate / v_conv, 4);
      END IF;
    END IF;

    UPDATE public.inventory_balances SET
      current_stock = v_new_stock,
      weighted_avg_cost = coalesce(v_new_wac, weighted_avg_cost),
      last_movement_at = v_now,
      updated_at = v_now
    WHERE business_id = v_business_id AND store_id = v_store_id AND product_id = v_product_id;

    UPDATE public.products SET
      purchase_price = round(v_rate / v_conv, 4),
      mrp = coalesce(NULLIF((v_item ->> 'mrp')::numeric, 0), mrp)
    WHERE id = v_product_id AND business_id = v_business_id;

    INSERT INTO public.product_price_history (
      business_id, product_id, supplier_id, purchase_price, mrp, effective_date, source_type, source_id
    ) VALUES (
      v_business_id, v_product_id, v_supplier_id, round(v_rate / v_conv, 4),
      NULLIF((v_item ->> 'mrp')::numeric, 0), v_now, 'PURCHASE_INVOICE', v_invoice_id
    );

    INSERT INTO public.stock_movements (
      business_id, store_id, product_id, batch_id, movement_type,
      quantity_delta, unit_cost, balance_after, reference_type, reference_id,
      notes, created_by
    ) VALUES (
      v_business_id, v_store_id, v_product_id, v_batch_id,
      CASE WHEN v_is_credit_note THEN 'PURCHASE_RETURN' ELSE 'PURCHASE_RECEIPT' END,
      CASE WHEN v_is_credit_note THEN -abs(v_base_qty) ELSE v_base_qty END,
      round(v_rate / v_conv, 4),
      v_new_stock,
      'PURCHASE_INVOICE', v_invoice_id,
      'Invoice #' || v_invoice_number,
      v_uid
    );
  END LOOP;

  -- Save non-image supplier template if provided
  IF p_payload ? 'template_metadata' THEN
    INSERT INTO public.supplier_invoice_templates (
      business_id, supplier_id, template_name, header_aliases, column_positions, tax_convention, unit_conventions
    ) VALUES (
      v_business_id, v_supplier_id, v_supplier_name || ' Layout',
      coalesce(p_payload -> 'template_metadata' -> 'header_aliases', '{}'::jsonb),
      coalesce(p_payload -> 'template_metadata' -> 'column_positions', '{}'::jsonb),
      coalesce(p_payload -> 'template_metadata' ->> 'tax_convention', 'EXCLUSIVE'),
      coalesce(p_payload -> 'template_metadata' -> 'unit_conventions', '{}'::jsonb)
    )
    ON CONFLICT (business_id, supplier_id) DO UPDATE SET
      header_aliases = EXCLUDED.header_aliases,
      column_positions = EXCLUDED.column_positions,
      usage_count = public.supplier_invoice_templates.usage_count + 1,
      last_used_at = v_now;
  END IF;

  v_grand_total := coalesce(NULLIF((p_payload ->> 'grand_total')::numeric, 0), v_subtotal - v_discount + v_cgst + v_sgst + v_igst + v_cess + v_add_charges + v_round_off);

  -- 10. Update supplier outstanding balance & ledger
  SELECT outstanding_balance INTO v_sup_bal
  FROM public.suppliers WHERE id = v_supplier_id FOR UPDATE;

  IF v_is_credit_note THEN
    v_sup_bal := v_sup_bal - abs(v_grand_total);
  ELSE
    v_sup_bal := v_sup_bal + (v_grand_total - v_amount_paid);
  END IF;

  UPDATE public.suppliers SET outstanding_balance = v_sup_bal WHERE id = v_supplier_id;

  INSERT INTO public.supplier_ledger (
    business_id, supplier_id, entry_type, reference_type, reference_id,
    debit_amount, credit_amount, balance_after, notes, due_date, created_by
  ) VALUES (
    v_business_id, v_supplier_id,
    CASE WHEN v_is_credit_note THEN 'PURCHASE_RETURN' ELSE 'PURCHASE_INVOICE' END,
    'PURCHASE_INVOICE', v_invoice_id,
    CASE WHEN v_is_credit_note THEN abs(v_grand_total) ELSE v_amount_paid END,
    CASE WHEN v_is_credit_note THEN 0 ELSE v_grand_total END,
    v_sup_bal,
    'Purchase invoice ' || v_invoice_number,
    v_due_date, v_uid
  );

  -- 11. Audit log
  INSERT INTO public.audit_logs (
    business_id, actor_user_id, action, entity_type, entity_id, new_values
  ) VALUES (
    v_business_id, v_uid, 'PURCHASE_INVOICE_APPROVED', 'purchase_invoices', v_invoice_id,
    jsonb_build_object('invoice_number', v_invoice_number, 'supplier_id', v_supplier_id, 'grand_total', v_grand_total)
  );

  v_resp := jsonb_build_object(
    'purchase_invoice_id', v_invoice_id,
    'supplier_id', v_supplier_id,
    'grand_total', v_grand_total,
    'status', 'APPROVED'
  );

  IF v_idem_key IS NOT NULL THEN
    INSERT INTO public.idempotency_records (business_id, idempotency_key, operation_type, response_payload)
    VALUES (v_business_id, v_idem_key, 'APPROVE_PURCHASE_INVOICE', v_resp);
  END IF;

  RETURN v_resp;
END;
$$;

-- Atomic POS sale completion with idempotency, stock locking, and offline receipt reconciliation
CREATE OR REPLACE FUNCTION public.complete_sale(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_business_id uuid := (p_payload ->> 'business_id')::uuid;
  v_store_id uuid := (p_payload ->> 'store_id')::uuid;
  v_customer_id uuid := NULLIF(p_payload ->> 'customer_id', '')::uuid;
  v_idem_key text := p_payload ->> 'idempotency_key';
  v_existing jsonb;
  v_biz public.businesses%ROWTYPE;
  v_settings public.business_settings%ROWTYPE;
  v_seq_num bigint;
  v_invoice_no text;
  v_sale_id uuid;
  v_is_inclusive boolean := coalesce((p_payload ->> 'is_tax_inclusive')::boolean, true);
  v_bill_discount numeric(14,2) := greatest(coalesce((p_payload ->> 'bill_discount_amount')::numeric, 0), 0);
  v_item jsonb;
  v_prod public.products%ROWTYPE;
  v_prod_id uuid;
  v_qty numeric(14,4);
  v_unit_price numeric(14,4);
  v_item_disc numeric(14,2);
  v_tax_rate numeric(5,2);
  v_gross numeric(14,2);
  v_taxable numeric(14,2);
  v_tax_amt numeric(14,2);
  v_line_total numeric(14,2);
  v_subtotal numeric(14,2) := 0;
  v_item_disc_sum numeric(14,2) := 0;
  v_taxable_sum numeric(14,2) := 0;
  v_cgst_sum numeric(14,2) := 0;
  v_sgst_sum numeric(14,2) := 0;
  v_grand_total numeric(14,2) := 0;
  v_round_off numeric(10,2) := 0;
  v_paid_sum numeric(14,2) := 0;
  v_credit_sum numeric(14,2) := 0;
  v_payment jsonb;
  v_bal numeric(14,4);
  v_wac numeric(14,4);
  v_cust_bal numeric(14,2);
  v_resp jsonb;
BEGIN
  PERFORM public.assert_business_operational(v_business_id, ARRAY['OWNER','MANAGER','CASHIER'], NULL);

  IF v_idem_key IS NOT NULL THEN
    SELECT response_payload INTO v_existing
    FROM public.idempotency_records
    WHERE business_id = v_business_id
      AND idempotency_key = v_idem_key
      AND operation_type = 'COMPLETE_SALE';
    IF FOUND THEN
      RETURN v_existing;
    END IF;
  END IF;

  SELECT * INTO v_biz FROM public.businesses WHERE id = v_business_id FOR UPDATE;
  SELECT * INTO v_settings FROM public.business_settings WHERE business_id = v_business_id;

  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = v_store_id AND business_id = v_business_id) THEN
    SELECT id INTO v_store_id FROM public.stores WHERE business_id = v_business_id AND is_primary = true LIMIT 1;
  END IF;

  v_seq_num := v_biz.next_invoice_number;
  v_invoice_no := v_biz.invoice_prefix || '-' || to_char(v_now, 'YYYYMM') || '-' || lpad(v_seq_num::text, 5, '0');
  UPDATE public.businesses SET next_invoice_number = v_seq_num + 1 WHERE id = v_business_id;

  INSERT INTO public.sales (
    business_id, store_id, customer_id, invoice_number, provisional_offline_id,
    sale_date, is_tax_inclusive, idempotency_key, device_id, created_by
  ) VALUES (
    v_business_id, v_store_id, v_customer_id, v_invoice_no, p_payload ->> 'provisional_offline_id',
    coalesce((p_payload ->> 'sale_date')::timestamptz, v_now), v_is_inclusive,
    v_idem_key, p_payload ->> 'device_id', v_uid
  )
  RETURNING id INTO v_sale_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(coalesce(p_payload -> 'items', '[]'::jsonb)) LOOP
    v_prod_id := NULLIF(v_item ->> 'product_id', '')::uuid;
    v_qty := (v_item ->> 'quantity')::numeric;
    v_item_disc := greatest(coalesce((v_item ->> 'discount_amount')::numeric, 0), 0);

    IF v_qty <= 0 THEN
      RAISE EXCEPTION 'INVALID_SALE_QUANTITY';
    END IF;

    IF v_prod_id IS NOT NULL THEN
      SELECT * INTO v_prod FROM public.products WHERE id = v_prod_id AND business_id = v_business_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'PRODUCT_NOT_FOUND';
      END IF;
      v_unit_price := coalesce((v_item ->> 'unit_price')::numeric, v_prod.selling_price);
      -- Check price override permission for cashiers
      IF v_unit_price <> v_prod.selling_price AND NOT public.is_business_member(v_business_id, ARRAY['OWNER','MANAGER']) THEN
        RAISE EXCEPTION 'PRICE_OVERRIDE_FORBIDDEN: Manager or Owner permission required to override selling price.';
      END IF;
      v_tax_rate := coalesce((v_item ->> 'tax_rate')::numeric, v_prod.tax_rate);
    ELSE
      v_unit_price := coalesce((v_item ->> 'unit_price')::numeric, 0);
      v_tax_rate := coalesce((v_item ->> 'tax_rate')::numeric, 0);
    END IF;

    v_gross := round((v_qty * v_unit_price)::numeric, 2);
    IF v_is_inclusive THEN
      v_line_total := greatest(v_gross - v_item_disc, 0);
      v_taxable := round((v_line_total / (1 + v_tax_rate / 100.0))::numeric, 2);
      v_tax_amt := round((v_line_total - v_taxable)::numeric, 2);
    ELSE
      v_taxable := greatest(v_gross - v_item_disc, 0);
      v_tax_amt := round((v_taxable * (v_tax_rate / 100.0))::numeric, 2);
      v_line_total := v_taxable + v_tax_amt;
    END IF;

    v_subtotal := v_subtotal + v_gross;
    v_item_disc_sum := v_item_disc_sum + v_item_disc;
    v_taxable_sum := v_taxable_sum + v_taxable;
    v_cgst_sum := v_cgst_sum + round((v_tax_amt / 2.0)::numeric, 2);
    v_sgst_sum := v_sgst_sum + (v_tax_amt - round((v_tax_amt / 2.0)::numeric, 2));

    v_wac := 0;
    IF v_prod_id IS NOT NULL THEN
      INSERT INTO public.inventory_balances (business_id, store_id, product_id, current_stock, weighted_avg_cost)
      VALUES (v_business_id, v_store_id, v_prod_id, 0, coalesce(v_prod.purchase_price, 0))
      ON CONFLICT (business_id, store_id, product_id) DO NOTHING;

      SELECT current_stock, weighted_avg_cost INTO v_bal, v_wac
      FROM public.inventory_balances
      WHERE business_id = v_business_id AND store_id = v_store_id AND product_id = v_prod_id
      FOR UPDATE;

      IF (v_bal - v_qty) < 0 AND NOT coalesce(v_settings.allow_negative_stock, false) THEN
        RAISE EXCEPTION 'INSUFFICIENT_STOCK: Product % has only % remaining.', coalesce(v_prod.name, v_item ->> 'item_name'), v_bal;
      END IF;

      UPDATE public.inventory_balances SET
        current_stock = v_bal - v_qty,
        last_movement_at = v_now,
        updated_at = v_now
      WHERE business_id = v_business_id AND store_id = v_store_id AND product_id = v_prod_id;

      INSERT INTO public.stock_movements (
        business_id, store_id, product_id, movement_type, quantity_delta,
        unit_cost, balance_after, reference_type, reference_id, notes, created_by
      ) VALUES (
        v_business_id, v_store_id, v_prod_id, 'SALE_DEDUCTION', -v_qty,
        v_wac, v_bal - v_qty, 'SALE', v_sale_id, 'Sale ' || v_invoice_no, v_uid
      );
    END IF;

    INSERT INTO public.sale_items (
      business_id, sale_id, product_id, item_name, hsn_code, quantity, unit,
      unit_price, original_price, price_overridden, discount_amount, tax_rate,
      taxable_value, cgst_amount, sgst_amount, line_total, cost_price_at_sale
    ) VALUES (
      v_business_id, v_sale_id, v_prod_id,
      coalesce(v_item ->> 'item_name', v_prod.name, 'Custom Item'),
      coalesce(v_item ->> 'hsn_code', v_prod.hsn_code),
      v_qty, coalesce(v_item ->> 'unit', v_prod.base_unit, 'pcs'),
      v_unit_price, coalesce(v_prod.selling_price, v_unit_price),
      (v_prod_id IS NOT NULL AND v_unit_price <> v_prod.selling_price),
      v_item_disc, v_tax_rate, v_taxable,
      round((v_tax_amt / 2.0)::numeric, 2),
      v_tax_amt - round((v_tax_amt / 2.0)::numeric, 2),
      v_line_total, v_wac
    );
  END LOOP;

  v_grand_total := greatest((v_taxable_sum + v_cgst_sum + v_sgst_sum) - v_bill_discount, 0);
  IF coalesce(v_settings.auto_round_off, true) THEN
    v_round_off := round(v_grand_total) - v_grand_total;
    v_grand_total := round(v_grand_total);
  END IF;

  FOR v_payment IN SELECT * FROM jsonb_array_elements(coalesce(p_payload -> 'payments', '[]'::jsonb)) LOOP
    INSERT INTO public.sale_payments (
      business_id, sale_id, payment_method, amount, reference_no, upi_confirmed_manually, created_by
    ) VALUES (
      v_business_id, v_sale_id,
      v_payment ->> 'payment_method',
      (v_payment ->> 'amount')::numeric,
      NULLIF(v_payment ->> 'reference_no', ''),
      coalesce((v_payment ->> 'upi_confirmed_manually')::boolean, false),
      v_uid
    );
    IF (v_payment ->> 'payment_method') = 'CREDIT' THEN
      v_credit_sum := v_credit_sum + (v_payment ->> 'amount')::numeric;
    ELSE
      v_paid_sum := v_paid_sum + (v_payment ->> 'amount')::numeric;
    END IF;
  END LOOP;

  IF abs((v_paid_sum + v_credit_sum) - v_grand_total) > 0.05 THEN
    RAISE EXCEPTION 'PAYMENT_MISMATCH: Payments (%) do not equal grand total (%).', v_paid_sum + v_credit_sum, v_grand_total;
  END IF;

  IF v_credit_sum > 0 THEN
    IF v_customer_id IS NULL THEN
      RAISE EXCEPTION 'CUSTOMER_REQUIRED_FOR_CREDIT';
    END IF;
    SELECT outstanding_balance INTO v_cust_bal FROM public.customers
    WHERE id = v_customer_id AND business_id = v_business_id FOR UPDATE;
    v_cust_bal := v_cust_bal + v_credit_sum;
    UPDATE public.customers SET outstanding_balance = v_cust_bal WHERE id = v_customer_id;

    INSERT INTO public.customer_ledger (
      business_id, customer_id, entry_type, reference_type, reference_id,
      debit_amount, credit_amount, balance_after, notes, created_by
    ) VALUES (
      v_business_id, v_customer_id, 'CREDIT_SALE', 'SALE', v_sale_id,
      v_credit_sum, 0, v_cust_bal, 'Invoice ' || v_invoice_no, v_uid
    );
  END IF;

  UPDATE public.sales SET
    subtotal = v_subtotal,
    item_discount_total = v_item_disc_sum,
    bill_discount_amount = v_bill_discount,
    taxable_amount = v_taxable_sum,
    cgst_amount = v_cgst_sum,
    sgst_amount = v_sgst_sum,
    round_off = v_round_off,
    grand_total = v_grand_total,
    paid_amount = v_paid_sum,
    credit_amount = v_credit_sum,
    payment_status = CASE
      WHEN v_credit_sum = 0 THEN 'PAID'
      WHEN v_paid_sum > 0 THEN 'PARTIAL'
      ELSE 'CREDIT'
    END
  WHERE id = v_sale_id;

  -- Increment usage counter
  INSERT INTO public.business_usage_counters (business_id, period_key, sales_count)
  VALUES (v_business_id, to_char(v_now, 'YYYY-MM'), 1)
  ON CONFLICT (business_id, period_key) DO UPDATE SET
    sales_count = public.business_usage_counters.sales_count + 1,
    updated_at = v_now;

  v_resp := jsonb_build_object(
    'sale_id', v_sale_id,
    'invoice_number', v_invoice_no,
    'grand_total', v_grand_total,
    'paid_amount', v_paid_sum,
    'credit_amount', v_credit_sum,
    'status', 'COMPLETED'
  );

  IF v_idem_key IS NOT NULL THEN
    INSERT INTO public.idempotency_records (business_id, idempotency_key, operation_type, response_payload)
    VALUES (v_business_id, v_idem_key, 'COMPLETE_SALE', v_resp);
  END IF;

  RETURN v_resp;
END;
$$;

-- Reverse entire sale via compensating entries (append-only!)
CREATE OR REPLACE FUNCTION public.reverse_sale(
  p_business_id uuid,
  p_sale_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_sale public.sales%ROWTYPE;
  v_si RECORD;
  v_bal numeric(14,4);
  v_cust_bal numeric(14,2);
BEGIN
  PERFORM public.assert_business_operational(p_business_id, ARRAY['OWNER','MANAGER'], NULL);

  SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id AND business_id = p_business_id FOR UPDATE;
  IF NOT FOUND OR v_sale.status = 'REVERSED' THEN
    RAISE EXCEPTION 'SALE_CANNOT_BE_REVERSED';
  END IF;

  FOR v_si IN SELECT * FROM public.sale_items WHERE sale_id = p_sale_id LOOP
    IF v_si.product_id IS NOT NULL THEN
      SELECT current_stock INTO v_bal FROM public.inventory_balances
      WHERE business_id = p_business_id AND store_id = v_sale.store_id AND product_id = v_si.product_id FOR UPDATE;
      UPDATE public.inventory_balances SET current_stock = v_bal + v_si.quantity, last_movement_at = v_now
      WHERE business_id = p_business_id AND store_id = v_sale.store_id AND product_id = v_si.product_id;

      INSERT INTO public.stock_movements (
        business_id, store_id, product_id, movement_type, quantity_delta, unit_cost,
        balance_after, reference_type, reference_id, notes, created_by
      ) VALUES (
        p_business_id, v_sale.store_id, v_si.product_id, 'REVERSAL', v_si.quantity,
        v_si.cost_price_at_sale, v_bal + v_si.quantity, 'SALE_REVERSAL', p_sale_id, p_reason, v_uid
      );
    END IF;
  END LOOP;

  IF v_sale.credit_amount > 0 AND v_sale.customer_id IS NOT NULL THEN
    SELECT outstanding_balance INTO v_cust_bal FROM public.customers WHERE id = v_sale.customer_id FOR UPDATE;
    v_cust_bal := v_cust_bal - v_sale.credit_amount;
    UPDATE public.customers SET outstanding_balance = v_cust_bal WHERE id = v_sale.customer_id;

    INSERT INTO public.customer_ledger (
      business_id, customer_id, entry_type, reference_type, reference_id,
      debit_amount, credit_amount, balance_after, notes, created_by
    ) VALUES (
      p_business_id, v_sale.customer_id, 'ADJUSTMENT', 'SALE_REVERSAL', p_sale_id,
      0, v_sale.credit_amount, v_cust_bal, 'Reversal: ' || p_reason, v_uid
    );
  END IF;

  UPDATE public.sales SET status = 'REVERSED', payment_status = 'REVERSED' WHERE id = p_sale_id;
  INSERT INTO public.audit_logs (business_id, actor_user_id, action, entity_type, entity_id, new_values)
  VALUES (p_business_id, v_uid, 'SALE_REVERSED', 'sales', p_sale_id, jsonb_build_object('reason', p_reason));

  RETURN jsonb_build_object('sale_id', p_sale_id, 'status', 'REVERSED');
END;
$$;

-- Partial or full sale return
CREATE OR REPLACE FUNCTION public.process_sale_return(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_business_id uuid := (p_payload ->> 'business_id')::uuid;
  v_sale_id uuid := (p_payload ->> 'sale_id')::uuid;
  v_sale public.sales%ROWTYPE;
  v_ret_id uuid;
  v_ret_no text;
  v_item jsonb;
  v_si public.sale_items%ROWTYPE;
  v_qty numeric(14,4);
  v_line_refund numeric(14,2);
  v_total_refund numeric(14,2) := 0;
  v_bal numeric(14,4);
  v_cust_bal numeric(14,2);
BEGIN
  PERFORM public.assert_business_operational(v_business_id, ARRAY['OWNER','MANAGER','CASHIER'], NULL);
  SELECT * INTO v_sale FROM public.sales WHERE id = v_sale_id AND business_id = v_business_id FOR UPDATE;
  IF NOT FOUND OR v_sale.status = 'REVERSED' THEN
    RAISE EXCEPTION 'SALE_NOT_ELIGIBLE_FOR_RETURN';
  END IF;

  v_ret_no := 'SR-' || to_char(v_now, 'YYYYMMDDHH24MISS');
  INSERT INTO public.sale_returns (
    business_id, store_id, sale_id, customer_id, return_number, reason, refund_method, idempotency_key, created_by
  ) VALUES (
    v_business_id, v_sale.store_id, v_sale_id, v_sale.customer_id, v_ret_no,
    coalesce(p_payload ->> 'reason', 'Customer return'),
    coalesce(p_payload ->> 'refund_method', 'CASH'),
    p_payload ->> 'idempotency_key', v_uid
  ) RETURNING id INTO v_ret_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(coalesce(p_payload -> 'items', '[]'::jsonb)) LOOP
    SELECT * INTO v_si FROM public.sale_items WHERE id = (v_item ->> 'sale_item_id')::uuid AND sale_id = v_sale_id;
    v_qty := (v_item ->> 'quantity')::numeric;
    v_line_refund := round(((v_si.line_total / v_si.quantity) * v_qty)::numeric, 2);
    v_total_refund := v_total_refund + v_line_refund;

    INSERT INTO public.sale_return_items (
      business_id, sale_return_id, sale_item_id, product_id, quantity, unit_price, line_total, restocked
    ) VALUES (
      v_business_id, v_ret_id, v_si.id, v_si.product_id, v_qty, v_si.unit_price, v_line_refund,
      coalesce((v_item ->> 'restock')::boolean, true)
    );

    IF v_si.product_id IS NOT NULL AND coalesce((v_item ->> 'restock')::boolean, true) THEN
      SELECT current_stock INTO v_bal FROM public.inventory_balances
      WHERE business_id = v_business_id AND store_id = v_sale.store_id AND product_id = v_si.product_id FOR UPDATE;
      UPDATE public.inventory_balances SET current_stock = v_bal + v_qty, last_movement_at = v_now
      WHERE business_id = v_business_id AND store_id = v_sale.store_id AND product_id = v_si.product_id;

      INSERT INTO public.stock_movements (
        business_id, store_id, product_id, movement_type, quantity_delta, unit_cost,
        balance_after, reference_type, reference_id, notes, created_by
      ) VALUES (
        v_business_id, v_sale.store_id, v_si.product_id, 'SALE_RETURN', v_qty,
        v_si.cost_price_at_sale, v_bal + v_qty, 'SALE_RETURN', v_ret_id, 'Return ' || v_ret_no, v_uid
      );
    END IF;
  END LOOP;

  UPDATE public.sale_returns SET total_refund = v_total_refund WHERE id = v_ret_id;
  UPDATE public.sales SET status = 'PARTIALLY_RETURNED' WHERE id = v_sale_id;

  IF (p_payload ->> 'refund_method') = 'CREDIT_ADJUSTMENT' AND v_sale.customer_id IS NOT NULL THEN
    SELECT outstanding_balance INTO v_cust_bal FROM public.customers WHERE id = v_sale.customer_id FOR UPDATE;
    v_cust_bal := v_cust_bal - v_total_refund;
    UPDATE public.customers SET outstanding_balance = v_cust_bal WHERE id = v_sale.customer_id;
    INSERT INTO public.customer_ledger (
      business_id, customer_id, entry_type, reference_type, reference_id,
      debit_amount, credit_amount, balance_after, notes, created_by
    ) VALUES (
      v_business_id, v_sale.customer_id, 'RETURN_CREDIT', 'SALE_RETURN', v_ret_id,
      0, v_total_refund, v_cust_bal, 'Return ' || v_ret_no, v_uid
    );
  END IF;

  RETURN jsonb_build_object('sale_return_id', v_ret_id, 'return_number', v_ret_no, 'total_refund', v_total_refund);
END;
$$;

-- Manual stock adjustment (damaged, expired, wastage, physical count, opening stock)
CREATE OR REPLACE FUNCTION public.adjust_stock(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_business_id uuid := (p_payload ->> 'business_id')::uuid;
  v_store_id uuid := (p_payload ->> 'store_id')::uuid;
  v_product_id uuid := (p_payload ->> 'product_id')::uuid;
  v_delta numeric(14,4) := (p_payload ->> 'quantity_delta')::numeric;
  v_type text := p_payload ->> 'movement_type';
  v_bal numeric(14,4);
  v_wac numeric(14,4);
  v_settings public.business_settings%ROWTYPE;
BEGIN
  PERFORM public.assert_business_operational(v_business_id, ARRAY['OWNER','MANAGER','INVENTORY_OPERATOR'], NULL);
  SELECT * INTO v_settings FROM public.business_settings WHERE business_id = v_business_id;

  INSERT INTO public.inventory_balances (business_id, store_id, product_id, current_stock, weighted_avg_cost)
  VALUES (v_business_id, v_store_id, v_product_id, 0, 0)
  ON CONFLICT (business_id, store_id, product_id) DO NOTHING;

  SELECT current_stock, weighted_avg_cost INTO v_bal, v_wac
  FROM public.inventory_balances
  WHERE business_id = v_business_id AND store_id = v_store_id AND product_id = v_product_id FOR UPDATE;

  IF (v_bal + v_delta) < 0 AND NOT coalesce(v_settings.allow_negative_stock, false) THEN
    RAISE EXCEPTION 'NEGATIVE_STOCK_NOT_ALLOWED';
  END IF;

  UPDATE public.inventory_balances SET
    current_stock = v_bal + v_delta,
    last_movement_at = v_now,
    updated_at = v_now
  WHERE business_id = v_business_id AND store_id = v_store_id AND product_id = v_product_id;

  INSERT INTO public.stock_movements (
    business_id, store_id, product_id, movement_type, quantity_delta, unit_cost,
    balance_after, reference_type, notes, idempotency_key, created_by
  ) VALUES (
    v_business_id, v_store_id, v_product_id, v_type, v_delta, v_wac,
    v_bal + v_delta, 'MANUAL_ADJUSTMENT', p_payload ->> 'notes', p_payload ->> 'idempotency_key', v_uid
  );

  RETURN jsonb_build_object('product_id', v_product_id, 'new_balance', v_bal + v_delta);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_supplier_payment(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_business_id uuid := (p_payload ->> 'business_id')::uuid;
  v_supplier_id uuid := (p_payload ->> 'supplier_id')::uuid;
  v_amount numeric(14,2) := (p_payload ->> 'amount')::numeric;
  v_bal numeric(14,2);
BEGIN
  PERFORM public.assert_business_operational(v_business_id, ARRAY['OWNER','MANAGER'], NULL);
  IF v_amount <= 0 THEN RAISE EXCEPTION 'INVALID_PAYMENT_AMOUNT'; END IF;

  SELECT outstanding_balance INTO v_bal FROM public.suppliers
  WHERE id = v_supplier_id AND business_id = v_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SUPPLIER_NOT_FOUND'; END IF;

  v_bal := v_bal - v_amount;
  UPDATE public.suppliers SET outstanding_balance = v_bal WHERE id = v_supplier_id;

  INSERT INTO public.supplier_ledger (
    business_id, supplier_id, entry_type, debit_amount, credit_amount,
    balance_after, payment_method, notes, idempotency_key, created_by
  ) VALUES (
    v_business_id, v_supplier_id, 'PAYMENT_MADE', v_amount, 0,
    v_bal, p_payload ->> 'payment_method', p_payload ->> 'notes', p_payload ->> 'idempotency_key', v_uid
  );

  RETURN jsonb_build_object('supplier_id', v_supplier_id, 'outstanding_balance', v_bal);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_customer_payment(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_business_id uuid := (p_payload ->> 'business_id')::uuid;
  v_customer_id uuid := (p_payload ->> 'customer_id')::uuid;
  v_amount numeric(14,2) := (p_payload ->> 'amount')::numeric;
  v_bal numeric(14,2);
BEGIN
  PERFORM public.assert_business_operational(v_business_id, ARRAY['OWNER','MANAGER','CASHIER'], 'customer_khata');
  IF v_amount <= 0 THEN RAISE EXCEPTION 'INVALID_PAYMENT_AMOUNT'; END IF;

  SELECT outstanding_balance INTO v_bal FROM public.customers
  WHERE id = v_customer_id AND business_id = v_business_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CUSTOMER_NOT_FOUND'; END IF;

  v_bal := v_bal - v_amount;
  UPDATE public.customers SET outstanding_balance = v_bal WHERE id = v_customer_id;

  INSERT INTO public.customer_ledger (
    business_id, customer_id, entry_type, debit_amount, credit_amount,
    balance_after, payment_method, notes, idempotency_key, created_by
  ) VALUES (
    v_business_id, v_customer_id, 'PAYMENT_RECEIVED', 0, v_amount,
    v_bal, p_payload ->> 'payment_method', p_payload ->> 'notes', p_payload ->> 'idempotency_key', v_uid
  );

  RETURN jsonb_build_object('customer_id', v_customer_id, 'outstanding_balance', v_bal);
END;
$$;

CREATE OR REPLACE FUNCTION public.process_purchase_return(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_business_id uuid := (p_payload ->> 'business_id')::uuid;
  v_store_id uuid := (p_payload ->> 'store_id')::uuid;
  v_supplier_id uuid := (p_payload ->> 'supplier_id')::uuid;
  v_item jsonb;
  v_prod_id uuid;
  v_qty numeric(14,4);
  v_rate numeric(14,4);
  v_total numeric(14,2) := 0;
  v_bal numeric(14,4);
  v_sup_bal numeric(14,2);
  v_ret_id uuid;
  v_ret_no text := 'PR-' || to_char(v_now, 'YYYYMMDDHH24MISS');
BEGIN
  PERFORM public.assert_business_operational(v_business_id, ARRAY['OWNER','MANAGER','INVENTORY_OPERATOR'], NULL);

  FOR v_item IN SELECT * FROM jsonb_array_elements(coalesce(p_payload -> 'items', '[]'::jsonb)) LOOP
    v_prod_id := (v_item ->> 'product_id')::uuid;
    v_qty := (v_item ->> 'quantity')::numeric;
    v_rate := (v_item ->> 'rate')::numeric;
    v_total := v_total + round((v_qty * v_rate)::numeric, 2);

    SELECT current_stock INTO v_bal FROM public.inventory_balances
    WHERE business_id = v_business_id AND store_id = v_store_id AND product_id = v_prod_id FOR UPDATE;
    IF v_bal < v_qty THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK_FOR_PURCHASE_RETURN'; END IF;

    UPDATE public.inventory_balances SET current_stock = v_bal - v_qty, last_movement_at = v_now
    WHERE business_id = v_business_id AND store_id = v_store_id AND product_id = v_prod_id;

    INSERT INTO public.stock_movements (
      business_id, store_id, product_id, movement_type, quantity_delta, unit_cost,
      balance_after, reference_type, notes, created_by
    ) VALUES (
      v_business_id, v_store_id, v_prod_id, 'PURCHASE_RETURN', -v_qty, v_rate,
      v_bal - v_qty, 'PURCHASE_RETURN', p_payload ->> 'reason', v_uid
    );
  END LOOP;

  INSERT INTO public.purchase_returns (
    business_id, store_id, purchase_invoice_id, supplier_id, return_number, reason, total_amount, items_summary, created_by
  ) VALUES (
    v_business_id, v_store_id, NULLIF(p_payload ->> 'purchase_invoice_id', '')::uuid,
    v_supplier_id, v_ret_no, coalesce(p_payload ->> 'reason', 'Supplier return'),
    v_total, coalesce(p_payload -> 'items', '[]'::jsonb), v_uid
  ) RETURNING id INTO v_ret_id;

  SELECT outstanding_balance INTO v_sup_bal FROM public.suppliers WHERE id = v_supplier_id FOR UPDATE;
  v_sup_bal := v_sup_bal - v_total;
  UPDATE public.suppliers SET outstanding_balance = v_sup_bal WHERE id = v_supplier_id;

  INSERT INTO public.supplier_ledger (
    business_id, supplier_id, entry_type, reference_type, reference_id,
    debit_amount, credit_amount, balance_after, notes, created_by
  ) VALUES (
    v_business_id, v_supplier_id, 'PURCHASE_RETURN', 'PURCHASE_RETURN', v_ret_id,
    v_total, 0, v_sup_bal, 'Purchase return ' || v_ret_no, v_uid
  );

  RETURN jsonb_build_object('purchase_return_id', v_ret_id, 'return_number', v_ret_no, 'total_amount', v_total);
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_business_with_owner(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_invoice_scan_usage(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.approve_purchase_invoice(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_sale(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_sale(uuid, uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.process_sale_return(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_stock(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_supplier_payment(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_customer_payment(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.process_purchase_return(jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
-- ============================================================================
-- Migration: 0006_super_admin_rpcs.sql
-- ============================================================================
-- 0006_super_admin_rpcs.sql
-- One-time locked bootstrap and complete Super Admin RPC layer.

-- ONE-TIME SERVER/OWNER BOOTSTRAP FUNCTION (revoked from anon & authenticated!)
CREATE OR REPLACE FUNCTION public.bootstrap_initial_super_admin(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_completed boolean;
  v_admin_count integer;
BEGIN
  SELECT bootstrap_completed INTO v_completed FROM public.platform_settings WHERE id = 1 FOR UPDATE;
  SELECT count(*) INTO v_admin_count FROM public.platform_admins;

  IF v_completed = true OR v_admin_count > 0 THEN
    RAISE EXCEPTION 'BOOTSTRAP_ALREADY_COMPLETED: Initial Super Admin bootstrap is permanently disabled.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'USER_NOT_FOUND_IN_AUTH';
  END IF;

  INSERT INTO public.platform_admins (user_id, role, permissions, created_by)
  VALUES (
    p_user_id,
    'SUPER_ADMIN',
    '{"can_extend_limited": true, "max_extension_days": 3650}'::jsonb,
    p_user_id
  );

  UPDATE public.platform_settings SET bootstrap_completed = true, updated_at = timezone('utc', now()), updated_by = p_user_id WHERE id = 1;

  INSERT INTO public.admin_audit_logs (admin_user_id, action, target_type, target_id, new_values, reason)
  VALUES (p_user_id, 'SUPER_ADMIN_BOOTSTRAPPED', 'USER', p_user_id, jsonb_build_object('role', 'SUPER_ADMIN'), 'One-time initial platform setup');

  RETURN jsonb_build_object('status', 'BOOTSTRAPPED', 'user_id', p_user_id, 'role', 'SUPER_ADMIN');
END;
$$;

REVOKE ALL ON FUNCTION public.bootstrap_initial_super_admin(uuid) FROM PUBLIC, anon, authenticated;

-- Sync cached entitlements table after any subscription/plan mutation
CREATE OR REPLACE FUNCTION public._sync_business_entitlement_cache(p_business_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_sub public.business_subscriptions%ROWTYPE;
  v_plan public.subscription_plans%ROWTYPE;
  v_now timestamptz := timezone('utc', now());
BEGIN
  SELECT * INTO v_sub FROM public.business_subscriptions
  WHERE business_id = p_business_id
  ORDER BY CASE WHEN status IN ('ACTIVE', 'TRIAL') THEN 0 ELSE 1 END, created_at DESC
  LIMIT 1;

  IF v_sub.id IS NOT NULL THEN
    SELECT * INTO v_plan FROM public.subscription_plans WHERE id = v_sub.plan_id;
    INSERT INTO public.business_entitlements (
      business_id, plan_id, plan_slug, subscription_id, subscription_status,
      source, starts_at, expires_at, features, limits, resolved_at
    ) VALUES (
      p_business_id, v_plan.id, v_plan.slug, v_sub.id,
      CASE WHEN v_sub.status IN ('ACTIVE', 'TRIAL') AND v_sub.expiry_date <= v_now THEN 'EXPIRED' ELSE v_sub.status END,
      v_sub.source, v_sub.start_date, v_sub.expiry_date,
      v_plan.feature_flags,
      jsonb_build_object(
        'max_products', v_plan.max_products,
        'max_users', v_plan.max_users,
        'max_stores', v_plan.max_stores,
        'monthly_invoice_scans', v_plan.monthly_invoice_scans
      ),
      v_now
    )
    ON CONFLICT (business_id) DO UPDATE SET
      plan_id = EXCLUDED.plan_id,
      plan_slug = EXCLUDED.plan_slug,
      subscription_id = EXCLUDED.subscription_id,
      subscription_status = EXCLUDED.subscription_status,
      source = EXCLUDED.source,
      starts_at = EXCLUDED.starts_at,
      expires_at = EXCLUDED.expires_at,
      features = EXCLUDED.features,
      limits = EXCLUDED.limits,
      resolved_at = EXCLUDED.resolved_at;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_dashboard_stats(
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_business_type text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_today_start timestamptz := date_trunc('day', v_now);
  v_month_start timestamptz := date_trunc('month', v_now);
BEGIN
  IF NOT public.is_platform_admin(auth.uid()) THEN
    RAISE EXCEPTION 'ADMIN_FORBIDDEN';
  END IF;

  RETURN jsonb_build_object(
    'total_users', (SELECT count(*) FROM auth.users),
    'total_businesses', (
      SELECT count(*) FROM public.businesses b
      WHERE (p_business_type IS NULL OR b.business_type = p_business_type)
        AND (p_from IS NULL OR b.created_at >= p_from)
        AND (p_to IS NULL OR b.created_at <= p_to)
    ),
    'active_subscriptions', (
      SELECT count(*) FROM public.business_subscriptions bs
      JOIN public.businesses b ON b.id = bs.business_id
      WHERE bs.status = 'ACTIVE' AND bs.expiry_date > v_now
        AND (p_business_type IS NULL OR b.business_type = p_business_type)
    ),
    'trial_accounts', (
      SELECT count(*) FROM public.business_subscriptions bs
      JOIN public.businesses b ON b.id = bs.business_id
      WHERE bs.status = 'TRIAL' AND bs.expiry_date > v_now
        AND (p_business_type IS NULL OR b.business_type = p_business_type)
    ),
    'expired_subscriptions', (
      SELECT count(*) FROM public.business_subscriptions bs
      JOIN public.businesses b ON b.id = bs.business_id
      WHERE (bs.status = 'EXPIRED' OR (bs.status IN ('ACTIVE','TRIAL') AND bs.expiry_date <= v_now))
        AND (p_business_type IS NULL OR b.business_type = p_business_type)
    ),
    'suspended_accounts', (
      SELECT count(*) FROM public.business_account_status WHERE status = 'SUSPENDED'
    ),
    'complimentary_subscriptions', (
      SELECT count(*) FROM public.business_subscriptions bs
      WHERE bs.source = 'COMPLIMENTARY' AND bs.status = 'ACTIVE' AND bs.expiry_date > v_now
    ),
    'businesses_today', (
      SELECT count(*) FROM public.businesses WHERE created_at >= v_today_start
    ),
    'businesses_this_month', (
      SELECT count(*) FROM public.businesses WHERE created_at >= v_month_start
    ),
    'plan_distribution', (
      SELECT coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) FROM (
        SELECT sp.name AS plan_name, sp.slug, count(bs.id) AS count
        FROM public.subscription_plans sp
        LEFT JOIN public.business_subscriptions bs
          ON bs.plan_id = sp.id AND bs.status IN ('ACTIVE', 'TRIAL') AND bs.expiry_date > v_now
        GROUP BY sp.id, sp.name, sp.slug, sp.display_order
        ORDER BY sp.display_order
      ) t
    ),
    'daily_registrations', (
      SELECT coalesce(jsonb_agg(row_to_json(d)), '[]'::jsonb) FROM (
        SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(*) AS count
        FROM public.businesses
        WHERE created_at >= v_now - interval '30 days'
        GROUP BY 1 ORDER BY 1
      ) d
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_users(
  p_search text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF NOT public.is_platform_admin(auth.uid()) THEN RAISE EXCEPTION 'ADMIN_FORBIDDEN'; END IF;

  RETURN (
    SELECT jsonb_build_object(
      'items', coalesce(jsonb_agg(row_to_json(u)), '[]'::jsonb),
      'total', (
        SELECT count(*) FROM auth.users au
        LEFT JOIN public.profiles pr ON pr.id = au.id
        LEFT JOIN public.user_account_status uas ON uas.user_id = au.id
        WHERE (p_search IS NULL OR p_search = '' OR au.email ILIKE '%' || p_search || '%' OR pr.full_name ILIKE '%' || p_search || '%' OR au.id::text ILIKE '%' || p_search || '%')
          AND (p_status IS NULL OR p_status = '' OR coalesce(uas.status, 'ACTIVE') = p_status)
      )
    )
    FROM (
      SELECT
        au.id,
        coalesce(pr.full_name, '') AS full_name,
        au.email,
        pr.phone,
        au.created_at,
        au.last_sign_in_at,
        coalesce(uas.status, 'ACTIVE') AS account_status,
        uas.suspension_reason,
        (
          SELECT count(*) FROM public.business_members bm
          WHERE bm.user_id = au.id AND bm.is_active = true
        ) AS business_count
      FROM auth.users au
      LEFT JOIN public.profiles pr ON pr.id = au.id
      LEFT JOIN public.user_account_status uas ON uas.user_id = au.id
      WHERE (p_search IS NULL OR p_search = '' OR au.email ILIKE '%' || p_search || '%' OR pr.full_name ILIKE '%' || p_search || '%' OR au.id::text ILIKE '%' || p_search || '%')
        AND (p_status IS NULL OR p_status = '' OR coalesce(uas.status, 'ACTIVE') = p_status)
      ORDER BY au.created_at DESC
      LIMIT p_limit OFFSET p_offset
    ) u
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_user_detail(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF NOT public.is_platform_admin(auth.uid()) THEN RAISE EXCEPTION 'ADMIN_FORBIDDEN'; END IF;
  RETURN (
    SELECT jsonb_build_object(
      'user', (
        SELECT jsonb_build_object(
          'id', au.id,
          'email', au.email,
          'full_name', pr.full_name,
          'phone', pr.phone,
          'created_at', au.created_at,
          'last_sign_in_at', au.last_sign_in_at,
          'account_status', coalesce(uas.status, 'ACTIVE'),
          'suspension_reason', uas.suspension_reason
        )
        FROM auth.users au
        LEFT JOIN public.profiles pr ON pr.id = au.id
        LEFT JOIN public.user_account_status uas ON uas.user_id = au.id
        WHERE au.id = p_user_id
      ),
      'businesses', (
        SELECT coalesce(jsonb_agg(jsonb_build_object(
          'business_id', b.id,
          'name', b.name,
          'role', bm.role,
          'business_type', b.business_type,
          'entitlements', public.get_business_entitlements(b.id)
        )), '[]'::jsonb)
        FROM public.business_members bm
        JOIN public.businesses b ON b.id = bm.business_id
        WHERE bm.user_id = p_user_id
      ),
      'notes', (
        SELECT coalesce(jsonb_agg(row_to_json(n) ORDER BY n.created_at DESC), '[]'::jsonb)
        FROM public.admin_notes n WHERE n.target_type = 'USER' AND n.target_id = p_user_id
      ),
      'audit_events', (
        SELECT coalesce(jsonb_agg(row_to_json(a) ORDER BY a.created_at DESC), '[]'::jsonb)
        FROM public.admin_audit_logs a WHERE a.target_id = p_user_id LIMIT 30
      )
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_businesses(
  p_search text DEFAULT NULL,
  p_type text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
BEGIN
  IF NOT public.is_platform_admin(auth.uid()) THEN RAISE EXCEPTION 'ADMIN_FORBIDDEN'; END IF;

  RETURN (
    SELECT jsonb_build_object(
      'items', coalesce(jsonb_agg(row_to_json(r)), '[]'::jsonb),
      'total', (
        SELECT count(*) FROM public.businesses b
        WHERE (p_search IS NULL OR p_search = '' OR b.name ILIKE '%' || p_search || '%' OR b.id::text ILIKE '%' || p_search || '%')
          AND (p_type IS NULL OR p_type = '' OR b.business_type = p_type)
      )
    )
    FROM (
      SELECT
        b.id, b.name, b.business_type, b.owner_id, b.created_at, b.gstin,
        pr.full_name AS owner_name,
        au.email AS owner_email,
        coalesce(bas.status, 'ACTIVE') AS account_status,
        (SELECT count(*) FROM public.business_members bm WHERE bm.business_id = b.id AND bm.is_active = true) AS users_count,
        sp.name AS plan_name,
        sp.slug AS plan_slug,
        CASE
          WHEN bs.id IS NULL THEN 'EXPIRED'
          WHEN bs.status IN ('ACTIVE','TRIAL') AND bs.expiry_date <= v_now THEN 'EXPIRED'
          ELSE bs.status
        END AS subscription_status,
        bs.source AS subscription_source,
        bs.expiry_date
      FROM public.businesses b
      LEFT JOIN public.profiles pr ON pr.id = b.owner_id
      LEFT JOIN auth.users au ON au.id = b.owner_id
      LEFT JOIN public.business_account_status bas ON bas.business_id = b.id
      LEFT JOIN LATERAL (
        SELECT * FROM public.business_subscriptions sub
        WHERE sub.business_id = b.id
        ORDER BY CASE WHEN sub.status IN ('ACTIVE','TRIAL') THEN 0 ELSE 1 END, sub.created_at DESC
        LIMIT 1
      ) bs ON true
      LEFT JOIN public.subscription_plans sp ON sp.id = bs.plan_id
      WHERE (p_search IS NULL OR p_search = '' OR b.name ILIKE '%' || p_search || '%' OR b.id::text ILIKE '%' || p_search || '%')
        AND (p_type IS NULL OR p_type = '' OR b.business_type = p_type)
      ORDER BY b.created_at DESC
      LIMIT p_limit OFFSET p_offset
    ) r
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_business_detail(p_business_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF NOT public.is_platform_admin(auth.uid()) THEN RAISE EXCEPTION 'ADMIN_FORBIDDEN'; END IF;
  RETURN jsonb_build_object(
    'business', (SELECT row_to_json(b) FROM public.businesses b WHERE b.id = p_business_id),
    'owner', (
      SELECT jsonb_build_object('id', au.id, 'email', au.email, 'full_name', pr.full_name, 'phone', pr.phone)
      FROM public.businesses b
      JOIN auth.users au ON au.id = b.owner_id
      LEFT JOIN public.profiles pr ON pr.id = au.id
      WHERE b.id = p_business_id
    ),
    'members', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'user_id', bm.user_id, 'role', bm.role, 'is_active', bm.is_active,
        'email', au.email, 'full_name', pr.full_name
      )), '[]'::jsonb)
      FROM public.business_members bm
      JOIN auth.users au ON au.id = bm.user_id
      LEFT JOIN public.profiles pr ON pr.id = bm.user_id
      WHERE bm.business_id = p_business_id
    ),
    'entitlements', public.get_business_entitlements(p_business_id),
    'subscription_history', (
      SELECT coalesce(jsonb_agg(row_to_json(sh) ORDER BY sh.created_at DESC), '[]'::jsonb)
      FROM public.subscription_history sh WHERE sh.business_id = p_business_id
    ),
    'notes', (
      SELECT coalesce(jsonb_agg(row_to_json(n) ORDER BY n.created_at DESC), '[]'::jsonb)
      FROM public.admin_notes n WHERE n.business_id = p_business_id
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_subscriptions(
  p_status_tab text DEFAULT 'ALL',
  p_search text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
BEGIN
  IF NOT public.is_platform_admin(auth.uid()) THEN RAISE EXCEPTION 'ADMIN_FORBIDDEN'; END IF;

  RETURN (
    SELECT jsonb_build_object(
      'items', coalesce(jsonb_agg(row_to_json(s)), '[]'::jsonb)
    )
    FROM (
      SELECT
        bs.id, bs.business_id, b.name AS business_name, pr.full_name AS owner_name,
        au.email AS owner_email, sp.name AS plan_name, sp.slug AS plan_slug,
        CASE WHEN bs.status IN ('ACTIVE','TRIAL') AND bs.expiry_date <= v_now THEN 'EXPIRED' ELSE bs.status END AS effective_status,
        bs.status AS raw_status, bs.source, bs.start_date, bs.expiry_date,
        ceil(extract(epoch FROM (bs.expiry_date - v_now)) / 86400.0)::integer AS remaining_days,
        ga.email AS granted_by_email, bs.admin_notes, bs.created_at
      FROM public.business_subscriptions bs
      JOIN public.businesses b ON b.id = bs.business_id
      JOIN public.subscription_plans sp ON sp.id = bs.plan_id
      LEFT JOIN public.profiles pr ON pr.id = b.owner_id
      LEFT JOIN auth.users au ON au.id = b.owner_id
      LEFT JOIN auth.users ga ON ga.id = bs.granted_by
      WHERE (p_search IS NULL OR p_search = '' OR b.name ILIKE '%' || p_search || '%' OR au.email ILIKE '%' || p_search || '%')
        AND (
          p_status_tab = 'ALL'
          OR (p_status_tab = 'ACTIVE' AND bs.status = 'ACTIVE' AND bs.expiry_date > v_now)
          OR (p_status_tab = 'TRIAL' AND bs.status = 'TRIAL' AND bs.expiry_date > v_now)
          OR (p_status_tab = 'EXPIRED' AND (bs.status = 'EXPIRED' OR (bs.status IN ('ACTIVE','TRIAL') AND bs.expiry_date <= v_now)))
          OR (p_status_tab = 'SUSPENDED' AND bs.status = 'SUSPENDED')
          OR (p_status_tab = 'CANCELLED' AND bs.status = 'CANCELLED')
          OR (p_status_tab = 'COMPLIMENTARY' AND bs.source = 'COMPLIMENTARY')
          OR (p_status_tab = 'PENDING' AND bs.status = 'PENDING')
        )
      ORDER BY bs.created_at DESC
      LIMIT p_limit OFFSET p_offset
    ) s
  );
END;
$$;

-- Manual Grant Subscription RPC
CREATE OR REPLACE FUNCTION public.admin_grant_subscription(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_business_id uuid := (p_payload ->> 'business_id')::uuid;
  v_plan_id uuid := (p_payload ->> 'plan_id')::uuid;
  v_source text := coalesce(p_payload ->> 'source', 'MANUAL');
  v_start timestamptz := coalesce((p_payload ->> 'start_date')::timestamptz, v_now);
  v_duration_days integer := coalesce((p_payload ->> 'duration_days')::integer, 30);
  v_expiry timestamptz := coalesce((p_payload ->> 'expiry_date')::timestamptz, v_start + make_interval(days => v_duration_days));
  v_notes text := p_payload ->> 'admin_notes';
  v_idem text := p_payload ->> 'idempotency_key';
  v_new_status text;
  v_sub_id uuid;
  v_plan public.subscription_plans%ROWTYPE;
BEGIN
  IF NOT public.is_super_admin(v_admin) THEN
    RAISE EXCEPTION 'SUPER_ADMIN_REQUIRED';
  END IF;

  IF v_idem IS NOT NULL THEN
    SELECT id INTO v_sub_id FROM public.business_subscriptions
    WHERE business_id = v_business_id AND idempotency_key = v_idem;
    IF FOUND THEN
      RETURN jsonb_build_object('subscription_id', v_sub_id, 'idempotent', true);
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.businesses WHERE id = v_business_id) THEN
    RAISE EXCEPTION 'BUSINESS_NOT_FOUND';
  END IF;

  SELECT * INTO v_plan FROM public.subscription_plans WHERE id = v_plan_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLAN_NOT_FOUND'; END IF;

  IF v_source = 'TRIAL' THEN
    v_new_status := CASE WHEN v_start > v_now THEN 'PENDING' ELSE 'TRIAL' END;
  ELSE
    v_new_status := CASE WHEN v_start > v_now THEN 'PENDING' ELSE 'ACTIVE' END;
  END IF;

  -- Supersede existing active/trial subscription cleanly while preserving history
  IF v_new_status IN ('ACTIVE', 'TRIAL') THEN
    UPDATE public.business_subscriptions
    SET status = 'CANCELLED', updated_at = v_now,
        revocation_reason = coalesce(revocation_reason, 'Replaced by manual grant')
    WHERE business_id = v_business_id AND status IN ('ACTIVE', 'TRIAL');
  END IF;

  INSERT INTO public.business_subscriptions (
    business_id, plan_id, status, source, start_date, expiry_date,
    granted_by, admin_notes, idempotency_key
  ) VALUES (
    v_business_id, v_plan_id, v_new_status, v_source, v_start, v_expiry,
    v_admin, v_notes, v_idem
  ) RETURNING id INTO v_sub_id;

  INSERT INTO public.subscription_history (
    business_id, subscription_id, plan_id, action, new_status, new_plan_id,
    source, start_date, expiry_date, performed_by, notes
  ) VALUES (
    v_business_id, v_sub_id, v_plan_id,
    CASE WHEN v_new_status = 'PENDING' THEN 'SCHEDULED' ELSE 'GRANTED' END,
    v_new_status, v_plan_id, v_source, v_start, v_expiry, v_admin, v_notes
  );

  PERFORM public._sync_business_entitlement_cache(v_business_id);

  INSERT INTO public.admin_audit_logs (
    admin_user_id, action, target_type, target_id, business_id, new_values, reason
  ) VALUES (
    v_admin, 'SUBSCRIPTION_GRANTED', 'SUBSCRIPTION', v_sub_id, v_business_id,
    jsonb_build_object('plan', v_plan.slug, 'source', v_source, 'status', v_new_status, 'expiry_date', v_expiry),
    v_notes
  );

  RETURN jsonb_build_object('subscription_id', v_sub_id, 'status', v_new_status, 'expiry_date', v_expiry);
END;
$$;

-- Extend subscription RPC (Super Admin OR explicitly permitted Support Admin)
CREATE OR REPLACE FUNCTION public.admin_extend_subscription(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_sub_id uuid := (p_payload ->> 'subscription_id')::uuid;
  v_add_days integer := (p_payload ->> 'add_days')::integer;
  v_custom_expiry timestamptz := (p_payload ->> 'custom_expiry')::timestamptz;
  v_sub public.business_subscriptions%ROWTYPE;
  v_pa public.platform_admins%ROWTYPE;
  v_new_expiry timestamptz;
BEGIN
  SELECT * INTO v_pa FROM public.platform_admins WHERE user_id = v_admin AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'ADMIN_FORBIDDEN'; END IF;

  SELECT * INTO v_sub FROM public.business_subscriptions WHERE id = v_sub_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SUBSCRIPTION_NOT_FOUND'; END IF;

  IF v_sub.status NOT IN ('ACTIVE', 'TRIAL') OR v_sub.expiry_date <= v_now THEN
    IF NOT coalesce((p_payload ->> 'explicit_reactivate')::boolean, false) THEN
      RAISE EXCEPTION 'EXPIRED_SUBSCRIPTION_REQUIRES_ACTIVATION';
    END IF;
  END IF;

  IF v_pa.role = 'SUPPORT_ADMIN' THEN
    IF NOT coalesce((v_pa.permissions ->> 'can_extend_limited')::boolean, false) THEN
      RAISE EXCEPTION 'SUPPORT_ADMIN_NOT_AUTHORIZED_TO_EXTEND';
    END IF;
    IF coalesce(v_add_days, 999) > coalesce((v_pa.permissions ->> 'max_extension_days')::integer, 14) THEN
      RAISE EXCEPTION 'EXTENSION_EXCEEDS_SUPPORT_LIMIT';
    END IF;
  END IF;

  IF v_custom_expiry IS NOT NULL THEN
    v_new_expiry := v_custom_expiry;
  ELSE
    -- Extend from existing expiry_date when active so remaining days are never lost
    v_new_expiry := greatest(v_sub.expiry_date, v_now) + make_interval(days => v_add_days);
  END IF;

  UPDATE public.business_subscriptions SET
    expiry_date = v_new_expiry,
    status = CASE WHEN status = 'EXPIRED' THEN 'ACTIVE' ELSE status END,
    updated_at = v_now
  WHERE id = v_sub_id;

  INSERT INTO public.subscription_history (
    business_id, subscription_id, plan_id, action, previous_status, new_status,
    source, start_date, expiry_date, performed_by, reason
  ) VALUES (
    v_sub.business_id, v_sub_id, v_sub.plan_id, 'EXTENDED', v_sub.status,
    CASE WHEN v_sub.status = 'EXPIRED' THEN 'ACTIVE' ELSE v_sub.status END,
    v_sub.source, v_sub.start_date, v_new_expiry, v_admin, p_payload ->> 'reason'
  );

  PERFORM public._sync_business_entitlement_cache(v_sub.business_id);

  INSERT INTO public.admin_audit_logs (
    admin_user_id, action, target_type, target_id, business_id, previous_values, new_values, reason
  ) VALUES (
    v_admin, 'SUBSCRIPTION_EXTENDED', 'SUBSCRIPTION', v_sub_id, v_sub.business_id,
    jsonb_build_object('expiry_date', v_sub.expiry_date),
    jsonb_build_object('expiry_date', v_new_expiry),
    p_payload ->> 'reason'
  );

  RETURN jsonb_build_object('subscription_id', v_sub_id, 'expiry_date', v_new_expiry);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_revoke_subscription(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_sub_id uuid := (p_payload ->> 'subscription_id')::uuid;
  v_reason text := trim(coalesce(p_payload ->> 'reason', ''));
  v_sub public.business_subscriptions%ROWTYPE;
BEGIN
  IF NOT public.is_super_admin(v_admin) THEN RAISE EXCEPTION 'SUPER_ADMIN_REQUIRED'; END IF;
  IF v_reason = '' THEN RAISE EXCEPTION 'REVOCATION_REASON_REQUIRED'; END IF;

  SELECT * INTO v_sub FROM public.business_subscriptions WHERE id = v_sub_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SUBSCRIPTION_NOT_FOUND'; END IF;

  UPDATE public.business_subscriptions SET
    status = 'CANCELLED',
    revocation_reason = v_reason,
    admin_notes = coalesce(p_payload ->> 'admin_notes', admin_notes),
    updated_at = v_now
  WHERE id = v_sub_id;

  INSERT INTO public.subscription_history (
    business_id, subscription_id, plan_id, action, previous_status, new_status,
    source, start_date, expiry_date, performed_by, reason, notes
  ) VALUES (
    v_sub.business_id, v_sub_id, v_sub.plan_id, 'REVOKED', v_sub.status, 'CANCELLED',
    v_sub.source, v_sub.start_date, v_sub.expiry_date, v_admin, v_reason, p_payload ->> 'admin_notes'
  );

  PERFORM public._sync_business_entitlement_cache(v_sub.business_id);

  INSERT INTO public.admin_audit_logs (
    admin_user_id, action, target_type, target_id, business_id, previous_values, new_values, reason
  ) VALUES (
    v_admin, 'SUBSCRIPTION_REVOKED', 'SUBSCRIPTION', v_sub_id, v_sub.business_id,
    jsonb_build_object('status', v_sub.status),
    jsonb_build_object('status', 'CANCELLED'),
    v_reason
  );

  RETURN jsonb_build_object('subscription_id', v_sub_id, 'status', 'CANCELLED');
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_change_subscription_plan(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_sub_id uuid := (p_payload ->> 'subscription_id')::uuid;
  v_new_plan_id uuid := (p_payload ->> 'new_plan_id')::uuid;
  v_sub public.business_subscriptions%ROWTYPE;
BEGIN
  IF NOT public.is_super_admin(v_admin) THEN RAISE EXCEPTION 'SUPER_ADMIN_REQUIRED'; END IF;
  SELECT * INTO v_sub FROM public.business_subscriptions WHERE id = v_sub_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SUBSCRIPTION_NOT_FOUND'; END IF;

  UPDATE public.business_subscriptions SET plan_id = v_new_plan_id, updated_at = v_now WHERE id = v_sub_id;

  INSERT INTO public.subscription_history (
    business_id, subscription_id, plan_id, action, previous_status, new_status,
    previous_plan_id, new_plan_id, source, start_date, expiry_date, performed_by, reason
  ) VALUES (
    v_sub.business_id, v_sub_id, v_new_plan_id,
    CASE WHEN v_sub.status = 'TRIAL' THEN 'TRIAL_CONVERTED' ELSE 'PLAN_CHANGED' END,
    v_sub.status, v_sub.status, v_sub.plan_id, v_new_plan_id,
    v_sub.source, v_sub.start_date, v_sub.expiry_date, v_admin, p_payload ->> 'reason'
  );

  PERFORM public._sync_business_entitlement_cache(v_sub.business_id);

  INSERT INTO public.admin_audit_logs (
    admin_user_id, action, target_type, target_id, business_id, previous_values, new_values, reason
  ) VALUES (
    v_admin, 'SUBSCRIPTION_PLAN_CHANGED', 'SUBSCRIPTION', v_sub_id, v_sub.business_id,
    jsonb_build_object('plan_id', v_sub.plan_id),
    jsonb_build_object('plan_id', v_new_plan_id),
    p_payload ->> 'reason'
  );

  RETURN jsonb_build_object('subscription_id', v_sub_id, 'plan_id', v_new_plan_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_suspend_user(p_user_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
BEGIN
  IF NOT public.is_super_admin(v_admin) THEN RAISE EXCEPTION 'SUPER_ADMIN_REQUIRED'; END IF;
  IF p_user_id = v_admin THEN RAISE EXCEPTION 'CANNOT_SUSPEND_SELF'; END IF;
  IF trim(coalesce(p_reason, '')) = '' THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;

  INSERT INTO public.user_account_status (user_id, status, suspension_reason, suspended_at, suspended_by)
  VALUES (p_user_id, 'SUSPENDED', p_reason, v_now, v_admin)
  ON CONFLICT (user_id) DO UPDATE SET
    status = 'SUSPENDED', suspension_reason = p_reason, suspended_at = v_now, suspended_by = v_admin, updated_at = v_now;

  INSERT INTO public.admin_audit_logs (admin_user_id, action, target_type, target_id, new_values, reason)
  VALUES (v_admin, 'USER_SUSPENDED', 'USER', p_user_id, jsonb_build_object('status', 'SUSPENDED'), p_reason);

  RETURN jsonb_build_object('user_id', p_user_id, 'status', 'SUSPENDED');
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reactivate_user(p_user_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
BEGIN
  IF NOT public.is_super_admin(v_admin) THEN RAISE EXCEPTION 'SUPER_ADMIN_REQUIRED'; END IF;

  INSERT INTO public.user_account_status (user_id, status, reactivated_at, reactivated_by)
  VALUES (p_user_id, 'ACTIVE', v_now, v_admin)
  ON CONFLICT (user_id) DO UPDATE SET
    status = 'ACTIVE', reactivated_at = v_now, reactivated_by = v_admin, updated_at = v_now;

  INSERT INTO public.admin_audit_logs (admin_user_id, action, target_type, target_id, new_values, reason)
  VALUES (v_admin, 'USER_REACTIVATED', 'USER', p_user_id, jsonb_build_object('status', 'ACTIVE'), p_reason);

  RETURN jsonb_build_object('user_id', p_user_id, 'status', 'ACTIVE');
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_suspend_business(
  p_business_id uuid,
  p_reason text,
  p_read_only boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
BEGIN
  IF NOT public.is_super_admin(v_admin) THEN RAISE EXCEPTION 'SUPER_ADMIN_REQUIRED'; END IF;
  IF trim(coalesce(p_reason, '')) = '' THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;

  INSERT INTO public.business_account_status (
    business_id, status, suspension_reason, read_only_when_suspended, suspended_at, suspended_by
  ) VALUES (
    p_business_id, 'SUSPENDED', p_reason, p_read_only, v_now, v_admin
  )
  ON CONFLICT (business_id) DO UPDATE SET
    status = 'SUSPENDED', suspension_reason = p_reason,
    read_only_when_suspended = p_read_only, suspended_at = v_now, suspended_by = v_admin, updated_at = v_now;

  INSERT INTO public.admin_audit_logs (admin_user_id, action, target_type, target_id, business_id, new_values, reason)
  VALUES (v_admin, 'BUSINESS_SUSPENDED', 'BUSINESS', p_business_id, p_business_id, jsonb_build_object('status', 'SUSPENDED', 'read_only', p_read_only), p_reason);

  RETURN jsonb_build_object('business_id', p_business_id, 'status', 'SUSPENDED');
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reactivate_business(p_business_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
BEGIN
  IF NOT public.is_super_admin(v_admin) THEN RAISE EXCEPTION 'SUPER_ADMIN_REQUIRED'; END IF;

  INSERT INTO public.business_account_status (business_id, status, reactivated_at, reactivated_by)
  VALUES (p_business_id, 'ACTIVE', v_now, v_admin)
  ON CONFLICT (business_id) DO UPDATE SET
    status = 'ACTIVE', reactivated_at = v_now, reactivated_by = v_admin, updated_at = v_now;

  INSERT INTO public.admin_audit_logs (admin_user_id, action, target_type, target_id, business_id, new_values, reason)
  VALUES (v_admin, 'BUSINESS_REACTIVATED', 'BUSINESS', p_business_id, p_business_id, jsonb_build_object('status', 'ACTIVE'), p_reason);

  RETURN jsonb_build_object('business_id', p_business_id, 'status', 'ACTIVE');
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_create_plan(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_plan_id uuid;
BEGIN
  IF NOT public.is_super_admin(v_admin) THEN RAISE EXCEPTION 'SUPER_ADMIN_REQUIRED'; END IF;

  INSERT INTO public.subscription_plans (
    name, slug, description, monthly_price, yearly_price,
    max_products, max_users, max_stores, monthly_invoice_scans,
    feature_flags, is_active, display_order
  ) VALUES (
    p_payload ->> 'name',
    upper(trim(p_payload ->> 'slug')),
    coalesce(p_payload ->> 'description', ''),
    coalesce((p_payload ->> 'monthly_price')::numeric, 0),
    coalesce((p_payload ->> 'yearly_price')::numeric, 0),
    coalesce((p_payload ->> 'max_products')::integer, 250),
    coalesce((p_payload ->> 'max_users')::integer, 1),
    coalesce((p_payload ->> 'max_stores')::integer, 1),
    coalesce((p_payload ->> 'monthly_invoice_scans')::integer, 25),
    coalesce(p_payload -> 'feature_flags', '{}'::jsonb),
    coalesce((p_payload ->> 'is_active')::boolean, true),
    coalesce((p_payload ->> 'display_order')::integer, 10)
  ) RETURNING id INTO v_plan_id;

  INSERT INTO public.admin_audit_logs (admin_user_id, action, target_type, target_id, new_values)
  VALUES (v_admin, 'PLAN_CREATED', 'PLAN', v_plan_id, p_payload);

  RETURN jsonb_build_object('plan_id', v_plan_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_plan(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_plan_id uuid := (p_payload ->> 'id')::uuid;
  v_prev public.subscription_plans%ROWTYPE;
BEGIN
  IF NOT public.is_super_admin(v_admin) THEN RAISE EXCEPTION 'SUPER_ADMIN_REQUIRED'; END IF;
  SELECT * INTO v_prev FROM public.subscription_plans WHERE id = v_plan_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLAN_NOT_FOUND'; END IF;

  UPDATE public.subscription_plans SET
    name = coalesce(p_payload ->> 'name', name),
    description = coalesce(p_payload ->> 'description', description),
    monthly_price = coalesce((p_payload ->> 'monthly_price')::numeric, monthly_price),
    yearly_price = coalesce((p_payload ->> 'yearly_price')::numeric, yearly_price),
    max_products = coalesce((p_payload ->> 'max_products')::integer, max_products),
    max_users = coalesce((p_payload ->> 'max_users')::integer, max_users),
    max_stores = coalesce((p_payload ->> 'max_stores')::integer, max_stores),
    monthly_invoice_scans = coalesce((p_payload ->> 'monthly_invoice_scans')::integer, monthly_invoice_scans),
    feature_flags = coalesce(p_payload -> 'feature_flags', feature_flags),
    is_active = coalesce((p_payload ->> 'is_active')::boolean, is_active),
    display_order = coalesce((p_payload ->> 'display_order')::integer, display_order)
  WHERE id = v_plan_id;

  INSERT INTO public.admin_audit_logs (admin_user_id, action, target_type, target_id, previous_values, new_values)
  VALUES (v_admin, 'PLAN_UPDATED', 'PLAN', v_plan_id, to_jsonb(v_prev), p_payload);

  RETURN jsonb_build_object('plan_id', v_plan_id, 'updated', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_add_note(
  p_target_type text,
  p_target_id uuid,
  p_business_id uuid,
  p_note text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
  v_note_id uuid;
BEGIN
  IF NOT public.is_platform_admin(v_admin) THEN RAISE EXCEPTION 'ADMIN_FORBIDDEN'; END IF;

  INSERT INTO public.admin_notes (target_type, target_id, business_id, author_admin_id, note)
  VALUES (p_target_type, p_target_id, p_business_id, v_admin, trim(p_note))
  RETURNING id INTO v_note_id;

  INSERT INTO public.admin_audit_logs (admin_user_id, action, target_type, target_id, business_id, new_values)
  VALUES (v_admin, 'ADMIN_NOTE_ADDED', p_target_type, p_target_id, p_business_id, jsonb_build_object('note_id', v_note_id));

  RETURN jsonb_build_object('note_id', v_note_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_manage_platform_admin(
  p_action text,
  p_target_user_id uuid,
  p_role text DEFAULT 'SUPPORT_ADMIN',
  p_permissions jsonb DEFAULT '{"can_extend_limited": false, "max_extension_days": 14}'::jsonb,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
BEGIN
  IF NOT public.is_super_admin(v_admin) THEN RAISE EXCEPTION 'SUPER_ADMIN_REQUIRED'; END IF;

  IF p_action = 'GRANT' THEN
    INSERT INTO public.platform_admins (user_id, role, permissions, created_by, revoked_at)
    VALUES (p_target_user_id, p_role, p_permissions, v_admin, NULL)
    ON CONFLICT (user_id) DO UPDATE SET
      role = EXCLUDED.role, permissions = EXCLUDED.permissions, revoked_at = NULL;
  ELSIF p_action = 'REVOKE' THEN
    IF p_target_user_id = v_admin THEN RAISE EXCEPTION 'CANNOT_REVOKE_SELF'; END IF;
    UPDATE public.platform_admins SET revoked_at = timezone('utc', now()) WHERE user_id = p_target_user_id;
  ELSE
    RAISE EXCEPTION 'INVALID_ADMIN_ACTION';
  END IF;

  INSERT INTO public.admin_audit_logs (admin_user_id, action, target_type, target_id, new_values, reason)
  VALUES (v_admin, 'PLATFORM_ADMIN_' || p_action, 'USER', p_target_user_id, jsonb_build_object('role', p_role), p_reason);

  RETURN jsonb_build_object('user_id', p_target_user_id, 'action', p_action);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_platform_settings(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_admin uuid := auth.uid();
BEGIN
  IF NOT public.is_super_admin(v_admin) THEN RAISE EXCEPTION 'SUPER_ADMIN_REQUIRED'; END IF;

  UPDATE public.platform_settings SET
    support_email = coalesce(p_payload ->> 'support_email', support_email),
    support_phone = coalesce(p_payload ->> 'support_phone', support_phone),
    support_whatsapp = coalesce(p_payload ->> 'support_whatsapp', support_whatsapp),
    default_trial_days = coalesce((p_payload ->> 'default_trial_days')::integer, default_trial_days),
    default_trial_plan_slug = coalesce(p_payload ->> 'default_trial_plan_slug', default_trial_plan_slug),
    allow_self_serve_trial = coalesce((p_payload ->> 'allow_self_serve_trial')::boolean, allow_self_serve_trial),
    maintenance_mode = coalesce((p_payload ->> 'maintenance_mode')::boolean, maintenance_mode),
    updated_at = timezone('utc', now()),
    updated_by = v_admin
  WHERE id = 1;

  INSERT INTO public.admin_audit_logs (admin_user_id, action, target_type, new_values)
  VALUES (v_admin, 'PLATFORM_SETTINGS_UPDATED', 'PLATFORM', p_payload);

  RETURN jsonb_build_object('updated', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_audit_logs(
  p_search text DEFAULT NULL,
  p_action text DEFAULT NULL,
  p_limit integer DEFAULT 100,
  p_offset integer DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF NOT public.is_platform_admin(auth.uid()) THEN RAISE EXCEPTION 'ADMIN_FORBIDDEN'; END IF;

  RETURN (
    SELECT jsonb_build_object('items', coalesce(jsonb_agg(row_to_json(l)), '[]'::jsonb))
    FROM (
      SELECT
        al.id, al.admin_user_id, au.email AS admin_email,
        al.action, al.target_type, al.target_id, al.business_id,
        b.name AS business_name, al.previous_values, al.new_values,
        al.reason, al.created_at, al.request_id
      FROM public.admin_audit_logs al
      LEFT JOIN auth.users au ON au.id = al.admin_user_id
      LEFT JOIN public.businesses b ON b.id = al.business_id
      WHERE (p_action IS NULL OR p_action = '' OR al.action = p_action)
        AND (p_search IS NULL OR p_search = '' OR al.action ILIKE '%' || p_search || '%' OR coalesce(al.reason, '') ILIKE '%' || p_search || '%' OR coalesce(b.name, '') ILIKE '%' || p_search || '%')
      ORDER BY al.created_at DESC
      LIMIT p_limit OFFSET p_offset
    ) l
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_usage_analytics()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_period text := to_char(timezone('utc', now()), 'YYYY-MM');
BEGIN
  IF NOT public.is_platform_admin(auth.uid()) THEN RAISE EXCEPTION 'ADMIN_FORBIDDEN'; END IF;

  RETURN (
    SELECT jsonb_build_object(
      'period_key', v_period,
      'businesses', coalesce(jsonb_agg(row_to_json(u)), '[]'::jsonb)
    )
    FROM (
      SELECT
        b.id AS business_id, b.name AS business_name,
        coalesce(buc.invoice_scans_count, 0) AS invoice_scans_count,
        coalesce(buc.sales_count, 0) AS sales_count,
        (SELECT count(*) FROM public.products p WHERE p.business_id = b.id AND p.is_active = true) AS products_count,
        (SELECT count(*) FROM public.business_members bm WHERE bm.business_id = b.id AND bm.is_active = true) AS users_count,
        sp.slug AS plan_slug, sp.monthly_invoice_scans, sp.max_products
      FROM public.businesses b
      LEFT JOIN public.business_usage_counters buc ON buc.business_id = b.id AND buc.period_key = v_period
      LEFT JOIN public.business_entitlements be ON be.business_id = b.id
      LEFT JOIN public.subscription_plans sp ON sp.id = be.plan_id
      ORDER BY coalesce(buc.invoice_scans_count, 0) DESC, coalesce(buc.sales_count, 0) DESC
      LIMIT 100
    ) u
  );
END;
$$;

NOTIFY pgrst, 'reload schema';

NOTIFY pgrst, 'reload schema';
