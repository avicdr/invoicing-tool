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
