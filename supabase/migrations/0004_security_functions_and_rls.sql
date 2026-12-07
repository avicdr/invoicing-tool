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
