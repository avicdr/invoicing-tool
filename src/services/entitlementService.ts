import { db } from '@/db/dexie';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';
import type {
  BusinessEntitlement,
  FeatureFlags,
  SubscriptionSource,
  SubscriptionStatus,
} from '@/types/domain';

export interface PaymentProviderAdapter {
  readonly providerId: SubscriptionSource;
  readonly supportsAutomatedCheckouts: boolean;
  describeActivation(source: SubscriptionSource): string;
}

/**
 * Payment-provider abstraction prepared for future Razorpay integration
 * without replacing manual Super Admin activation or client entitlement checks.
 */
export const subscriptionSourceAdapter: PaymentProviderAdapter = {
  providerId: 'MANUAL',
  supportsAutomatedCheckouts: false,
  describeActivation(source: SubscriptionSource): string {
    switch (source) {
      case 'MANUAL':
        return 'Access manually activated by the platform administrator.';
      case 'COMPLIMENTARY':
        return 'Complimentary access.';
      case 'TRIAL':
        return 'Free trial.';
      case 'PROMOTIONAL':
        return 'Promotional access activated by platform administrator.';
      case 'RAZORPAY':
        return 'Subscription verified via Razorpay.';
      default:
        return 'Subscription active.';
    }
  },
};

export function createDefaultLocalDeviceEntitlement(businessId: string): BusinessEntitlement {
  const now = new Date();
  const periodKey = now.toISOString().slice(0, 7);
  return {
    business_id: businessId,
    plan: 'LOCAL_OFFLINE',
    plan_name: 'Local Device Workspace',
    plan_id: null,
    subscription_id: null,
    subscription_status: 'ACTIVE',
    source: 'MANUAL',
    starts_at: now.toISOString(),
    expires_at: null,
    user_status: 'ACTIVE',
    user_suspension_reason: null,
    business_status: 'ACTIVE',
    business_suspension_reason: null,
    read_only_when_suspended: true,
    is_operational: true,
    features: {
      invoice_scanning: true,
      barcode_billing: true,
      excel_import: true,
      gst_reports: true,
      customer_khata: true,
      advanced_analytics: true,
      multi_store: true,
      supplier_management: true,
    },
    limits: {
      max_products: 10000,
      max_users: 5,
      max_stores: 5,
      monthly_invoice_scans: 1000,
    },
    usage: {
      period_key: periodKey,
      invoice_scans_count: 0,
      products_count: 0,
      users_count: 1,
      stores_count: 1,
      sales_count: 0,
    },
    checked_at_utc: now.toISOString(),
  };
}

/**
 * Real-time UTC expiry & suspension evaluation (does not rely on cron jobs).
 * Evaluates cached or live entitlement against the current UTC clock.
 */
export function evaluateEntitlementAtTime(
  entitlement: BusinessEntitlement,
  nowMs = Date.now(),
): BusinessEntitlement {
  if (entitlement.user_status === 'SUSPENDED' || entitlement.business_status === 'SUSPENDED') {
    return {
      ...entitlement,
      is_operational: false,
      features: disableAllFeatures(),
    };
  }

  let effectiveStatus: SubscriptionStatus = entitlement.subscription_status;
  if (
    (effectiveStatus === 'ACTIVE' || effectiveStatus === 'TRIAL') &&
    entitlement.expires_at
  ) {
    const expiryMs = Date.parse(entitlement.expires_at);
    if (!Number.isNaN(expiryMs) && expiryMs <= nowMs) {
      effectiveStatus = 'EXPIRED';
    }
  }

  if (effectiveStatus !== 'ACTIVE' && effectiveStatus !== 'TRIAL') {
    return {
      ...entitlement,
      subscription_status: effectiveStatus,
      is_operational: false,
      features: disableAllFeatures(),
    };
  }

  return {
    ...entitlement,
    subscription_status: effectiveStatus,
    is_operational: true,
  };
}

function disableAllFeatures(): FeatureFlags {
  return {
    invoice_scanning: false,
    barcode_billing: false,
    excel_import: false,
    gst_reports: false,
    customer_khata: false,
    advanced_analytics: false,
    multi_store: false,
    supplier_management: false,
  };
}

export async function resolveBusinessEntitlements(
  businessId: string,
  options?: { forceRemote?: boolean },
): Promise<BusinessEntitlement> {
  const client = getSupabaseClient();
  if (client && isSupabaseConfigured() && (typeof navigator === 'undefined' || navigator.onLine)) {
    try {
      const { data, error } = await client.rpc('get_business_entitlements', {
        p_business_id: businessId,
      });
      if (!error && data) {
        const resolved = evaluateEntitlementAtTime(data as BusinessEntitlement);
        await db.entitlements_cache.put(resolved);
        return resolved;
      }
      if (error && options?.forceRemote) {
        throw new Error(error.message);
      }
    } catch (err) {
      if (options?.forceRemote) throw err;
    }
  }

  const cached = await db.entitlements_cache.get(businessId);
  if (cached) {
    return evaluateEntitlementAtTime(cached);
  }

  // Only when Supabase is not configured (pure local device setup), allow local device workspace
  if (!isSupabaseConfigured()) {
    const localEnt = createDefaultLocalDeviceEntitlement(businessId);
    await db.entitlements_cache.put(localEnt);
    return localEnt;
  }

  // If Supabase IS configured but no cached entitlement exists, deny operational writes until fetched
  return {
    ...createDefaultLocalDeviceEntitlement(businessId),
    plan: 'UNKNOWN',
    plan_name: 'Unverified',
    subscription_status: 'EXPIRED',
    is_operational: false,
    features: disableAllFeatures(),
  };
}

export function assertLocalOperationPermitted(
  entitlement: BusinessEntitlement | null,
  requiredFeature?: keyof FeatureFlags,
): void {
  if (!entitlement) {
    throw new Error('Entitlement not resolved. Refresh business subscription state.');
  }
  const fresh = evaluateEntitlementAtTime(entitlement);
  if (fresh.user_status === 'SUSPENDED') {
    throw new Error('Your user account has been suspended by the platform administrator.');
  }
  if (fresh.business_status === 'SUSPENDED') {
    throw new Error('This business account is suspended. Financial and stock mutations are disabled.');
  }
  if (!fresh.is_operational) {
    throw new Error(
      'Your subscription has expired. Contact the platform administrator to restore access.',
    );
  }
  if (requiredFeature && !fresh.features[requiredFeature]) {
    throw new Error(
      `Your current plan (${fresh.plan_name}) does not include ${requiredFeature.replace('_', ' ')}.`,
    );
  }
}
