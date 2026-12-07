import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';
import { generateUuid } from '@/lib/utils';
import type { SubscriptionPlan, SubscriptionSource } from '@/types/domain';

export interface PlatformAdminIdentity {
  user_id: string;
  role: 'SUPER_ADMIN' | 'SUPPORT_ADMIN';
  permissions: {
    can_extend_limited?: boolean;
    max_extension_days?: number;
  };
}

/**
 * Verifies platform administrator privileges strictly from PostgreSQL `platform_admins`
 * for the authenticated Supabase session. NEVER falls back to localStorage, email, or URL params.
 */
export async function verifyCurrentPlatformAdmin(): Promise<PlatformAdminIdentity | null> {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return null;

  const { data: userData } = await client.auth.getUser();
  if (!userData.user) return null;

  const { data, error } = await client
    .from('platform_admins')
    .select('user_id, role, permissions, revoked_at')
    .eq('user_id', userData.user.id)
    .is('revoked_at', null)
    .maybeSingle();

  if (error || !data) return null;
  return {
    user_id: data.user_id,
    role: data.role as 'SUPER_ADMIN' | 'SUPPORT_ADMIN',
    permissions: (data.permissions as PlatformAdminIdentity['permissions']) ?? {},
  };
}

export async function adminFetchDashboardStats(filters?: {
  from?: string;
  to?: string;
  businessType?: string;
}) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_get_dashboard_stats', {
    p_from: filters?.from || null,
    p_to: filters?.to || null,
    p_business_type: filters?.businessType || null,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminFetchUsers(params: {
  search?: string;
  status?: string;
  limit?: number;
  offset?: number;
}) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_list_users', {
    p_search: params.search || null,
    p_status: params.status || null,
    p_limit: params.limit ?? 50,
    p_offset: params.offset ?? 0,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminFetchUserDetail(userId: string) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_get_user_detail', {
    p_user_id: userId,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminFetchBusinesses(params: {
  search?: string;
  type?: string;
  limit?: number;
  offset?: number;
}) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_list_businesses', {
    p_search: params.search || null,
    p_type: params.type || null,
    p_limit: params.limit ?? 50,
    p_offset: params.offset ?? 0,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminFetchBusinessDetail(businessId: string) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_get_business_detail', {
    p_business_id: businessId,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminFetchSubscriptions(params: {
  statusTab: string;
  search?: string;
  limit?: number;
  offset?: number;
}) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_list_subscriptions', {
    p_status_tab: params.statusTab,
    p_search: params.search || null,
    p_limit: params.limit ?? 50,
    p_offset: params.offset ?? 0,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminGrantSubscription(payload: {
  business_id: string;
  plan_id: string;
  duration_days: number;
  start_date?: string;
  expiry_date?: string;
  source: SubscriptionSource;
  admin_notes?: string;
}) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_grant_subscription', {
    p_payload: {
      ...payload,
      idempotency_key: generateUuid(),
    },
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminExtendSubscription(payload: {
  subscription_id: string;
  add_days?: number;
  custom_expiry?: string;
  explicit_reactivate?: boolean;
  reason?: string;
}) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_extend_subscription', {
    p_payload: payload,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminRevokeSubscription(payload: {
  subscription_id: string;
  reason: string;
  admin_notes?: string;
}) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_revoke_subscription', {
    p_payload: payload,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminChangeSubscriptionPlan(payload: {
  subscription_id: string;
  new_plan_id: string;
  reason?: string;
}) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_change_subscription_plan', {
    p_payload: payload,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminSuspendOrReactivateUser(
  userId: string,
  action: 'SUSPEND' | 'REACTIVATE',
  reason: string,
) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const rpc = action === 'SUSPEND' ? 'admin_suspend_user' : 'admin_reactivate_user';
  const { data, error } = await client.rpc(rpc, {
    p_user_id: userId,
    p_reason: reason,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminSuspendOrReactivateBusiness(
  businessId: string,
  action: 'SUSPEND' | 'REACTIVATE',
  reason: string,
  readOnly = true,
) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  if (action === 'SUSPEND') {
    const { data, error } = await client.rpc('admin_suspend_business', {
      p_business_id: businessId,
      p_reason: reason,
      p_read_only: readOnly,
    });
    if (error) throw new Error(error.message);
    return data;
  }
  const { data, error } = await client.rpc('admin_reactivate_business', {
    p_business_id: businessId,
    p_reason: reason,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminFetchPlans(): Promise<SubscriptionPlan[]> {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client
    .from('subscription_plans')
    .select('*')
    .order('display_order', { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as SubscriptionPlan[];
}

export async function adminSavePlan(plan: Partial<SubscriptionPlan> & { id?: string }) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const rpc = plan.id ? 'admin_update_plan' : 'admin_create_plan';
  const { data, error } = await client.rpc(rpc, { p_payload: plan });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminAddInternalNote(params: {
  target_type: 'USER' | 'BUSINESS';
  target_id: string;
  business_id: string | null;
  note: string;
}) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_add_note', {
    p_target_type: params.target_type,
    p_target_id: params.target_id,
    p_business_id: params.business_id,
    p_note: params.note,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminFetchAuditLogs(params: {
  search?: string;
  action?: string;
  limit?: number;
}) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_list_audit_logs', {
    p_search: params.search || null,
    p_action: params.action || null,
    p_limit: params.limit ?? 100,
    p_offset: 0,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminFetchUsageAnalytics() {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_get_usage_analytics');
  if (error) throw new Error(error.message);
  return data;
}

export async function adminManageAdministrator(params: {
  action: 'GRANT' | 'REVOKE';
  targetUserId: string;
  role: 'SUPER_ADMIN' | 'SUPPORT_ADMIN';
  permissions: { can_extend_limited: boolean; max_extension_days: number };
  reason: string;
}) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_manage_platform_admin', {
    p_action: params.action,
    p_target_user_id: params.targetUserId,
    p_role: params.role,
    p_permissions: params.permissions,
    p_reason: params.reason,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function adminUpdatePlatformSettings(payload: Record<string, unknown>) {
  const client = getSupabaseClient();
  if (!client) throw new Error('Supabase not configured');
  const { data, error } = await client.rpc('admin_update_platform_settings', {
    p_payload: payload,
  });
  if (error) throw new Error(error.message);
  return data;
}
