import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Search, ShieldCheck } from 'lucide-react';
import {
  adminFetchAuditLogs,
  adminFetchPlans,
  adminFetchUsageAnalytics,
  adminManageAdministrator,
  adminSavePlan,
  adminUpdatePlatformSettings,
} from '@/services/superAdminService';
import { getSupabaseClient } from '@/lib/supabase';
import { formatDateTime } from '@/lib/utils';
import type { SubscriptionPlan } from '@/types/domain';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SelectNative } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from 'sonner';

export function AdminPlansPage() {
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [editing, setEditing] = useState<Partial<SubscriptionPlan> | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await adminFetchPlans();
      setPlans(list);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load plans');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    try {
      await adminSavePlan(editing);
      toast.success('Plan configuration saved.');
      setEditing(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Configurable Subscription Plans</h1>
          <p className="text-xs text-slate-500">
            Configure limits, feature flags, and informational pricing without altering active subscriptions automatically.
          </p>
        </div>
        <Button
          onClick={() =>
            setEditing({
              name: '',
              slug: '',
              description: '',
              monthly_price: 0,
              yearly_price: 0,
              max_products: 500,
              max_users: 2,
              max_stores: 1,
              monthly_invoice_scans: 50,
              is_active: true,
              display_order: 10,
              feature_flags: {
                invoice_scanning: true,
                barcode_billing: true,
                excel_import: true,
                gst_reports: true,
                customer_khata: false,
                advanced_analytics: false,
                multi_store: false,
                supplier_management: true,
              },
            })
          }
        >
          <Plus className="h-4 w-4" /> Create Plan
        </Button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {plans.map((p) => (
          <Card key={p.id}>
            <CardHeader className="pb-2 flex flex-row items-start justify-between">
              <div>
                <CardTitle className="text-base">
                  {p.name} <span className="font-mono text-xs text-slate-500">({p.slug})</span>
                </CardTitle>
                <CardDescription>{p.description}</CardDescription>
              </div>
              <Badge variant={p.is_active ? 'success' : 'secondary'}>
                {p.is_active ? 'Active' : 'Disabled'}
              </Badge>
            </CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2 font-mono">
                <div>Monthly: ₹{p.monthly_price}</div>
                <div>Yearly: ₹{p.yearly_price}</div>
                <div>Max Products: {p.max_products}</div>
                <div>Monthly Scans: {p.monthly_invoice_scans}</div>
                <div>Max Users: {p.max_users}</div>
                <div>Max Stores: {p.max_stores}</div>
              </div>
              <div className="flex flex-wrap gap-1">
                {Object.entries(p.feature_flags ?? {}).map(([k, v]) => (
                  <Badge key={k} variant={v ? 'info' : 'outline'} className="text-[10px]">
                    {k}: {v ? 'ON' : 'OFF'}
                  </Badge>
                ))}
              </div>
              <Button size="sm" variant="outline" onClick={() => setEditing(p)}>
                Edit Plan Configuration
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>

      <Dialog open={Boolean(editing)} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing?.id ? `Edit ${editing.name}` : 'Create Plan'}</DialogTitle>
          </DialogHeader>
          {editing && (
            <form onSubmit={handleSave} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Plan Name</Label>
                  <Input
                    required
                    value={editing.name ?? ''}
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Slug</Label>
                  <Input
                    required
                    disabled={Boolean(editing.id)}
                    value={editing.slug ?? ''}
                    onChange={(e) => setEditing({ ...editing, slug: e.target.value.toUpperCase() })}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Monthly Price (Informational ₹)</Label>
                  <Input
                    type="number"
                    value={editing.monthly_price ?? 0}
                    onChange={(e) => setEditing({ ...editing, monthly_price: Number(e.target.value) })}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Monthly Invoice Scans Limit</Label>
                  <Input
                    type="number"
                    value={editing.monthly_invoice_scans ?? 0}
                    onChange={(e) =>
                      setEditing({ ...editing, monthly_invoice_scans: Number(e.target.value) })
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label>Max Products</Label>
                  <Input
                    type="number"
                    value={editing.max_products ?? 250}
                    onChange={(e) => setEditing({ ...editing, max_products: Number(e.target.value) })}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Max Users</Label>
                  <Input
                    type="number"
                    value={editing.max_users ?? 1}
                    onChange={(e) => setEditing({ ...editing, max_users: Number(e.target.value) })}
                  />
                </div>
              </div>
              <div className="flex items-center justify-between border rounded p-2.5">
                <span className="font-semibold">Plan Enabled</span>
                <Switch
                  checked={Boolean(editing.is_active)}
                  onCheckedChange={(v) => setEditing({ ...editing, is_active: v })}
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
                <Button type="submit">Save Plan</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AdminUsagePage() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [usageData, setUsageData] = useState<{ period_key: string; businesses: any[] } | null>(null);

  useEffect(() => {
    void adminFetchUsageAnalytics()
      .then((d) => setUsageData(d as typeof usageData))
      .catch((e) => toast.error(e instanceof Error ? e.message : 'Failed to load usage'));
  }, []);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-900">
          Platform Usage & Quotas ({usageData?.period_key ?? 'Current Month'})
        </h1>
        <p className="text-xs text-slate-500">
          Idempotency-protected monthly scan counters and active SKU totals per business.
        </p>
      </div>
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-y text-slate-600">
              <tr>
                <th className="p-2.5 text-left">Business</th>
                <th className="p-2.5 text-left">Plan</th>
                <th className="p-2.5 text-right">Scans Used / Limit</th>
                <th className="p-2.5 text-right">Products / Limit</th>
                <th className="p-2.5 text-right">Users</th>
                <th className="p-2.5 text-right">Sales</th>
              </tr>
            </thead>
            <tbody>
              {(usageData?.businesses ?? []).map((b) => (
                <tr key={b.business_id} className="border-b border-slate-100">
                  <td className="p-2.5 font-semibold">{b.business_name}</td>
                  <td className="p-2.5">
                    <Badge variant="secondary">{b.plan_slug ?? 'FREE'}</Badge>
                  </td>
                  <td className="p-2.5 text-right font-mono">
                    {b.invoice_scans_count} / {b.monthly_invoice_scans ?? 0}
                  </td>
                  <td className="p-2.5 text-right font-mono">
                    {b.products_count} / {b.max_products ?? 0}
                  </td>
                  <td className="p-2.5 text-right font-mono">{b.users_count}</td>
                  <td className="p-2.5 text-right font-mono">{b.sales_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

export function AdminAuditLogsPage() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [logs, setLogs] = useState<any[]>([]);
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    try {
      const res = (await adminFetchAuditLogs({ search })) as { items: unknown[] };
      setLogs(res.items ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load audit logs');
    }
  }, [search]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Immutable Admin Audit Trail</h1>
        <p className="text-xs text-slate-500">
          Append-only log of subscription grants, extensions, revocations, suspensions, and plan edits.
        </p>
      </div>
      <div className="relative max-w-md">
        <Search className="h-4 w-4 absolute left-3 top-3 text-slate-400" />
        <Input
          className="pl-9"
          placeholder="Search action, business, or reason..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-y text-slate-600">
              <tr>
                <th className="p-2.5 text-left">Timestamp (UTC)</th>
                <th className="p-2.5 text-left">Admin</th>
                <th className="p-2.5 text-left">Action</th>
                <th className="p-2.5 text-left">Target</th>
                <th className="p-2.5 text-left">Reason</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((l) => (
                <tr key={l.id} className="border-b border-slate-100">
                  <td className="p-2.5 text-slate-500 whitespace-nowrap">{formatDateTime(l.created_at)}</td>
                  <td className="p-2.5 font-mono text-[11px]">{l.admin_email ?? l.admin_user_id}</td>
                  <td className="p-2.5">
                    <Badge variant="secondary">{l.action}</Badge>
                  </td>
                  <td className="p-2.5">{l.business_name || l.target_type}</td>
                  <td className="p-2.5 text-slate-600">{l.reason ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

export function AdminAdministratorsPage() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [admins, setAdmins] = useState<any[]>([]);
  const [targetUserId, setTargetUserId] = useState('');
  const [role, setRole] = useState<'SUPPORT_ADMIN' | 'SUPER_ADMIN'>('SUPPORT_ADMIN');
  const [canExtend, setCanExtend] = useState(true);
  const [maxDays, setMaxDays] = useState(14);
  const [reason, setReason] = useState('');

  async function load() {
    const client = getSupabaseClient();
    if (!client) return;
    const { data } = await client.from('platform_admins').select('*').order('created_at');
    setAdmins(data ?? []);
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleGrant(e: React.FormEvent) {
    e.preventDefault();
    try {
      await adminManageAdministrator({
        action: 'GRANT',
        targetUserId,
        role,
        permissions: { can_extend_limited: canExtend, max_extension_days: maxDays },
        reason: reason || 'Appointed by Super Admin',
      });
      toast.success('Administrator role granted.');
      setTargetUserId('');
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed');
    }
  }

  return (
    <div className="space-y-4 max-w-4xl">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Platform Administrators</h1>
        <p className="text-xs text-slate-500">
          Only SUPER_ADMIN may appoint or revoke SUPPORT_ADMIN or SUPER_ADMIN privileges.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-teal-700" /> Appoint Administrator
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleGrant} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            <div className="space-y-1 sm:col-span-2">
              <Label>Auth User UUID *</Label>
              <Input
                required
                className="font-mono text-xs"
                value={targetUserId}
                onChange={(e) => setTargetUserId(e.target.value)}
                placeholder="uuid from Users directory"
              />
            </div>
            <div className="space-y-1">
              <Label>Role</Label>
              <SelectNative
                value={role}
                onChange={(e) => setRole(e.target.value as 'SUPPORT_ADMIN' | 'SUPER_ADMIN')}
              >
                <option value="SUPPORT_ADMIN">SUPPORT_ADMIN</option>
                <option value="SUPER_ADMIN">SUPER_ADMIN</option>
              </SelectNative>
            </div>
            <Button type="submit">Grant Role</Button>
            <div className="sm:col-span-4 flex flex-wrap items-center gap-4 text-xs">
              <label className="flex items-center gap-2">
                <Switch checked={canExtend} onCheckedChange={setCanExtend} />
                Support Admin limited extensions
              </label>
              <div className="flex items-center gap-2">
                <span>Max extension days:</span>
                <Input
                  type="number"
                  className="w-20 h-8"
                  value={maxDays}
                  onChange={(e) => setMaxDays(Number(e.target.value))}
                />
              </div>
              <Input
                className="flex-1 h-8"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Audit reason"
              />
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-y text-slate-600">
              <tr>
                <th className="p-2.5 text-left">User UUID</th>
                <th className="p-2.5 text-left">Role</th>
                <th className="p-2.5 text-left">Status</th>
                <th className="p-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {admins.map((a) => (
                <tr key={a.id} className="border-b border-slate-100">
                  <td className="p-2.5 font-mono">{a.user_id}</td>
                  <td className="p-2.5">
                    <Badge variant="info">{a.role}</Badge>
                  </td>
                  <td className="p-2.5">
                    <Badge variant={a.revoked_at ? 'destructive' : 'success'}>
                      {a.revoked_at ? 'Revoked' : 'Active'}
                    </Badge>
                  </td>
                  <td className="p-2.5 text-right">
                    {!a.revoked_at && (
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={async () => {
                          await adminManageAdministrator({
                            action: 'REVOKE',
                            targetUserId: a.user_id,
                            role: a.role,
                            permissions: a.permissions,
                            reason: 'Revoked by Super Admin',
                          });
                          await load();
                        }}
                      >
                        Revoke
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}

export function AdminSettingsPage() {
  const [supportEmail, setSupportEmail] = useState('support@khatascan.local');
  const [supportPhone, setSupportPhone] = useState('');
  const [supportWhatsapp, setSupportWhatsapp] = useState('');
  const [trialDays, setTrialDays] = useState(14);
  const [trialPlanSlug, setTrialPlanSlug] = useState('BUSINESS');
  const [selfServeTrial, setSelfServeTrial] = useState(true);

  useEffect(() => {
    const client = getSupabaseClient();
    if (!client) return;
    void client
      .from('platform_settings')
      .select('*')
      .eq('id', 1)
      .maybeSingle()
      .then(({ data }) => {
        if (data) {
          setSupportEmail(data.support_email ?? '');
          setSupportPhone(data.support_phone ?? '');
          setSupportWhatsapp(data.support_whatsapp ?? '');
          setTrialDays(data.default_trial_days ?? 14);
          setTrialPlanSlug(data.default_trial_plan_slug ?? 'BUSINESS');
          setSelfServeTrial(Boolean(data.allow_self_serve_trial));
        }
      });
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    try {
      await adminUpdatePlatformSettings({
        support_email: supportEmail,
        support_phone: supportPhone,
        support_whatsapp: supportWhatsapp,
        default_trial_days: trialDays,
        default_trial_plan_slug: trialPlanSlug,
        allow_self_serve_trial: selfServeTrial,
      });
      toast.success('Platform settings updated.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Save failed');
    }
  }

  return (
    <div className="space-y-4 max-w-2xl">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Platform Settings & Trial Policy</h1>
        <p className="text-xs text-slate-500">
          Configure customer support contact details and default onboarding trial behavior.
        </p>
      </div>
      <Card>
        <CardContent className="pt-5">
          <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Support Email</Label>
                <Input value={supportEmail} onChange={(e) => setSupportEmail(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>Support Phone</Label>
                <Input value={supportPhone} onChange={(e) => setSupportPhone(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>Support WhatsApp</Label>
                <Input value={supportWhatsapp} onChange={(e) => setSupportWhatsapp(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>Default Free Trial Days</Label>
                <Input
                  type="number"
                  min="0"
                  value={trialDays}
                  onChange={(e) => setTrialDays(Number(e.target.value))}
                />
              </div>
              <div className="space-y-1">
                <Label>Default Trial Plan Slug</Label>
                <SelectNative value={trialPlanSlug} onChange={(e) => setTrialPlanSlug(e.target.value)}>
                  <option value="FREE">FREE</option>
                  <option value="STARTER">STARTER</option>
                  <option value="BUSINESS">BUSINESS</option>
                  <option value="PRO">PRO</option>
                </SelectNative>
              </div>
            </div>
            <div className="flex items-center justify-between border rounded p-3">
              <div>
                <div className="text-sm font-semibold">Allow Self-Serve Trial on Signup</div>
                <div className="text-xs text-slate-500">
                  When disabled, new businesses start on FREE until manually upgraded by Admin.
                </div>
              </div>
              <Switch checked={selfServeTrial} onCheckedChange={setSelfServeTrial} />
            </div>
            <Button type="submit">Save Platform Settings</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
