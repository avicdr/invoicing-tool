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
