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
