import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertLocalOperationPermitted,
  createDefaultLocalDeviceEntitlement,
  evaluateEntitlementAtTime,
} from '@/services/entitlementService';

const ROOT = path.resolve(__dirname, '../..');

describe('Entitlement real-time UTC expiry & suspension checks', () => {
  it('immediately expires active subscriptions when UTC expiry timestamp passes without waiting for cron', () => {
    const base = createDefaultLocalDeviceEntitlement('biz-1');
    const now = Date.parse('2026-12-10T12:00:00Z');
    const ent = {
      ...base,
      subscription_status: 'ACTIVE' as const,
      expires_at: '2026-12-10T11:59:59Z',
    };

    const evaluated = evaluateEntitlementAtTime(ent, now);
    expect(evaluated.subscription_status).toBe('EXPIRED');
    expect(evaluated.is_operational).toBe(false);
    expect(evaluated.features.invoice_scanning).toBe(false);
    expect(() => assertLocalOperationPermitted(evaluated, 'invoice_scanning')).toThrow(
      /subscription has expired/i,
    );
  });

  it('blocks all protected operations when user or business is suspended', () => {
    const base = createDefaultLocalDeviceEntitlement('biz-2');
    const suspendedBiz = {
      ...base,
      business_status: 'SUSPENDED' as const,
      business_suspension_reason: 'Policy review',
    };
    expect(() => assertLocalOperationPermitted(suspendedBiz)).toThrow(/suspended/i);

    const suspendedUser = {
      ...base,
      user_status: 'SUSPENDED' as const,
    };
    expect(() => assertLocalOperationPermitted(suspendedUser)).toThrow(/user account.*suspended/i);
  });
});

describe('Database & frontend security static audit', () => {
  const migrationsDir = path.join(ROOT, 'supabase', 'migrations');
  const migrationFiles = fs.readdirSync(migrationsDir).sort();
  const fullSql = migrationFiles
    .map((f) => fs.readFileSync(path.join(migrationsDir, f), 'utf8'))
    .join('\n');

  it('never creates invoice image storage columns or storage buckets', () => {
    expect(fullSql.toLowerCase()).not.toContain('storage.buckets');
    expect(fullSql.toLowerCase()).not.toContain('invoice_image');
    expect(fullSql.toLowerCase()).not.toContain('image_base64');
  });

  it('enables RLS on every required table and revokes admin_notes from authenticated/anon', () => {
    const requiredTables = [
      'profiles',
      'businesses',
      'business_members',
      'products',
      'purchase_invoices',
      'stock_movements',
      'sales',
      'platform_admins',
      'subscription_plans',
      'business_subscriptions',
      'subscription_history',
      'business_entitlements',
      'business_account_status',
      'user_account_status',
      'admin_audit_logs',
      'admin_notes',
      'business_usage_counters',
      'platform_settings',
    ];
    for (const t of requiredTables) {
      expect(fullSql).toContain(`'${t}'`);
    }
    expect(fullSql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(fullSql).toContain(
      'REVOKE SELECT (admin_notes, granted_by) ON public.business_subscriptions FROM authenticated, anon',
    );
  });

  it('locks bootstrap_initial_super_admin away from anon and authenticated clients', () => {
    expect(fullSql).toContain(
      'REVOKE ALL ON FUNCTION public.bootstrap_initial_super_admin(uuid) FROM PUBLIC, anon, authenticated',
    );
  });

  it('never references SUPABASE_SERVICE_ROLE_KEY inside src/', () => {
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
      });
    const srcFiles = walk(path.join(ROOT, 'src'));
    for (const file of srcFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
      expect(content).not.toContain('service_role');
    }
  });
});
