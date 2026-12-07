import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CalendarPlus, CheckCircle2, Layers, Plus, Search, XCircle } from 'lucide-react';
import {
  adminChangeSubscriptionPlan,
  adminExtendSubscription,
  adminFetchBusinesses,
  adminFetchPlans,
  adminFetchSubscriptions,
  adminGrantSubscription,
  adminRevokeSubscription,
} from '@/services/superAdminService';
import { formatDate } from '@/lib/utils';
import type { SubscriptionPlan, SubscriptionSource } from '@/types/domain';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SelectNative, Textarea } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from 'sonner';

interface AdminSubscriptionRow {
  id: string;
  business_id: string;
  business_name: string;
  owner_name: string | null;
  owner_email: string | null;
  plan_name: string;
  plan_slug: string;
  effective_status: string;
  source: SubscriptionSource;
  start_date: string;
  expiry_date: string;
  remaining_days: number;
  granted_by_email: string | null;
  admin_notes: string | null;
}

const TABS = [
  'ALL',
  'ACTIVE',
  'TRIAL',
  'EXPIRED',
  'SUSPENDED',
  'CANCELLED',
  'COMPLIMENTARY',
  'PENDING',
];

export function AdminSubscriptionsPage() {
  const [searchParams] = useSearchParams();
  const [statusTab, setStatusTab] = useState('ALL');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<AdminSubscriptionRow[]>([]);
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [businesses, setBusinesses] = useState<Array<{ id: string; name: string }>>([]);

  // Grant Subscription Wizard
  const [grantOpen, setGrantOpen] = useState(Boolean(searchParams.get('grantBusiness')));
  const [grantBizId, setGrantBizId] = useState(searchParams.get('grantBusiness') ?? '');
  const [grantPlanId, setGrantPlanId] = useState('');
  const [grantDays, setGrantDays] = useState(30);
  const [grantStart, setGrantStart] = useState(new Date().toISOString().slice(0, 10));
  const [grantSource, setGrantSource] = useState<SubscriptionSource>('MANUAL');
  const [grantNotes, setGrantNotes] = useState('');
  const [grantConfirmStep, setGrantConfirmStep] = useState(false);

  // Extend / Revoke / Replace Plan Modals
  const [extendTarget, setExtendTarget] = useState<AdminSubscriptionRow | null>(null);
  const [extendDays, setExtendDays] = useState(30);
  const [extendReason, setExtendReason] = useState('');

  const [revokeTarget, setRevokeTarget] = useState<AdminSubscriptionRow | null>(null);
  const [revokeReason, setRevokeReason] = useState('');

  const [planTarget, setPlanTarget] = useState<AdminSubscriptionRow | null>(null);
  const [newPlanId, setNewPlanId] = useState('');
  const [planChangeReason, setPlanChangeReason] = useState('');

  const load = useCallback(async () => {
    try {
      const [subRes, planList, bizRes] = await Promise.all([
        adminFetchSubscriptions({ statusTab, search }) as Promise<{ items: AdminSubscriptionRow[] }>,
        adminFetchPlans(),
        adminFetchBusinesses({ limit: 200 }) as Promise<{ items: Array<{ id: string; name: string }> }>,
      ]);
      setRows(subRes.items ?? []);
      setPlans(planList);
      setBusinesses(bizRes.items ?? []);
      if (!grantPlanId && planList.length > 0) {
        const bizPlan = planList.find((p) => p.slug === 'BUSINESS') ?? planList[0];
        setGrantPlanId(bizPlan.id);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load subscriptions');
    }
  }, [statusTab, search, grantPlanId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleConfirmGrant() {
    if (!grantBizId || !grantPlanId) {
      toast.error('Select both a business and a plan.');
      return;
    }
    try {
      await adminGrantSubscription({
        business_id: grantBizId,
        plan_id: grantPlanId,
        duration_days: grantDays,
        start_date: new Date(`${grantStart}T00:00:00Z`).toISOString(),
        source: grantSource,
        admin_notes: grantNotes || undefined,
      });
      toast.success('Subscription manually granted and entitlements updated.');
      setGrantOpen(false);
      setGrantConfirmStep(false);
      setGrantNotes('');
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Grant failed');
    }
  }

  async function handleExtend(e: React.FormEvent) {
    e.preventDefault();
    if (!extendTarget) return;
    try {
      await adminExtendSubscription({
        subscription_id: extendTarget.id,
        add_days: extendDays,
        explicit_reactivate: extendTarget.effective_status === 'EXPIRED',
        reason: extendReason || `Extended by ${extendDays} days`,
      });
      toast.success(`Extended subscription by ${extendDays} days.`);
      setExtendTarget(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Extension failed');
    }
  }

  async function handleRevoke(e: React.FormEvent) {
    e.preventDefault();
    if (!revokeTarget || !revokeReason.trim()) return;
    try {
      await adminRevokeSubscription({
        subscription_id: revokeTarget.id,
        reason: revokeReason.trim(),
      });
      toast.success('Subscription revoked immediately.');
      setRevokeTarget(null);
      setRevokeReason('');
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Revocation failed');
    }
  }

  async function handleReplacePlan(e: React.FormEvent) {
    e.preventDefault();
    if (!planTarget || !newPlanId) return;
    try {
      await adminChangeSubscriptionPlan({
        subscription_id: planTarget.id,
        new_plan_id: newPlanId,
        reason: planChangeReason || 'Admin plan change',
      });
      toast.success('Subscription plan updated.');
      setPlanTarget(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Plan change failed');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Subscription Control Center</h1>
          <p className="text-xs text-slate-500">
            Manually grant, extend, revoke, or replace plans without a payment gateway.
          </p>
        </div>
        <Button
          onClick={() => {
            setGrantConfirmStep(false);
            setGrantOpen(true);
          }}
        >
          <Plus className="h-4 w-4" /> Grant Subscription
        </Button>
      </div>

      <Tabs value={statusTab} onValueChange={setStatusTab}>
        <TabsList>
          {TABS.map((t) => (
            <TabsTrigger key={t} value={t}>
              {t}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <div className="relative max-w-md">
        <Search className="h-4 w-4 absolute left-3 top-3 text-slate-400" />
        <Input
          className="pl-9"
          placeholder="Search business or owner email..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-y text-slate-600">
              <tr>
                <th className="p-2.5 text-left">Business & Owner</th>
                <th className="p-2.5 text-left">Plan & Source</th>
                <th className="p-2.5 text-center">Status</th>
                <th className="p-2.5 text-left">Start → Expiry</th>
                <th className="p-2.5 text-right">Remaining</th>
                <th className="p-2.5 text-left">Granted By</th>
                <th className="p-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-slate-100">
                  <td className="p-2.5">
                    <div className="font-semibold text-slate-900">{r.business_name}</div>
                    <div className="text-[11px] text-slate-500">{r.owner_email}</div>
                  </td>
                  <td className="p-2.5">
                    <div className="font-semibold">{r.plan_name}</div>
                    <Badge variant="secondary" className="text-[10px]">
                      {r.source}
                    </Badge>
                  </td>
                  <td className="p-2.5 text-center">
                    <Badge
                      variant={
                        r.effective_status === 'ACTIVE' || r.effective_status === 'TRIAL'
                          ? 'success'
                          : r.effective_status === 'PENDING'
                            ? 'info'
                            : 'destructive'
                      }
                    >
                      {r.effective_status}
                    </Badge>
                  </td>
                  <td className="p-2.5 text-slate-600">
                    {formatDate(r.start_date)} → {formatDate(r.expiry_date)}
                  </td>
                  <td className="p-2.5 text-right font-mono tabular-nums">
                    {Math.max(0, r.remaining_days)}d
                  </td>
                  <td className="p-2.5 text-[11px] text-slate-500">
                    {r.granted_by_email ?? 'Self-serve'}
                  </td>
                  <td className="p-2.5 text-right space-x-1 whitespace-nowrap">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setExtendTarget(r);
                        setExtendDays(30);
                        setExtendReason('');
                      }}
                    >
                      <CalendarPlus className="h-3.5 w-3.5" /> Extend
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setPlanTarget(r);
                        setNewPlanId(plans[0]?.id ?? '');
                      }}
                    >
                      <Layers className="h-3.5 w-3.5" /> Plan
                    </Button>
                    {r.effective_status !== 'CANCELLED' && (
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={() => setRevokeTarget(r)}
                      >
                        <XCircle className="h-3.5 w-3.5" /> Revoke
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {/* Grant Subscription Dialog */}
      <Dialog open={grantOpen} onOpenChange={setGrantOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Grant Manual Subscription</DialogTitle>
            <DialogDescription>
              Activate immediately or schedule future access. Explicitly logged as administrator-granted.
            </DialogDescription>
          </DialogHeader>

          {!grantConfirmStep ? (
            <div className="space-y-3">
              <div className="space-y-1">
                <Label>Business *</Label>
                <SelectNative value={grantBizId} onChange={(e) => setGrantBizId(e.target.value)}>
                  <option value="">Select business...</option>
                  {businesses.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </SelectNative>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Plan *</Label>
                  <SelectNative value={grantPlanId} onChange={(e) => setGrantPlanId(e.target.value)}>
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.slug})
                      </option>
                    ))}
                  </SelectNative>
                </div>
                <div className="space-y-1">
                  <Label>Origin / Source</Label>
                  <SelectNative
                    value={grantSource}
                    onChange={(e) => setGrantSource(e.target.value as SubscriptionSource)}
                  >
                    <option value="MANUAL">MANUAL</option>
                    <option value="COMPLIMENTARY">COMPLIMENTARY</option>
                    <option value="TRIAL">TRIAL</option>
                    <option value="PROMOTIONAL">PROMOTIONAL</option>
                  </SelectNative>
                </div>
              </div>
              <div className="space-y-1">
                <Label>Duration Preset</Label>
                <div className="flex flex-wrap gap-1.5">
                  {[7, 14, 30, 60, 90, 180, 365].map((d) => (
                    <Button
                      key={d}
                      type="button"
                      size="sm"
                      variant={grantDays === d ? 'default' : 'outline'}
                      onClick={() => setGrantDays(d)}
                    >
                      {d}d
                    </Button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Custom Days</Label>
                  <Input
                    type="number"
                    min="1"
                    value={grantDays}
                    onChange={(e) => setGrantDays(Number(e.target.value || 1))}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Start Date (UTC)</Label>
                  <Input
                    type="date"
                    value={grantStart}
                    onChange={(e) => setGrantStart(e.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label>Administrative Notes</Label>
                <Textarea
                  value={grantNotes}
                  onChange={(e) => setGrantNotes(e.target.value)}
                  placeholder="e.g., Manual bank transfer confirmed, ref #..."
                />
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setGrantOpen(false)}>
                  Cancel
                </Button>
                <Button onClick={() => setGrantConfirmStep(true)}>Review Summary</Button>
              </DialogFooter>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-md border bg-slate-50 p-3 text-xs space-y-1.5">
                <div className="font-bold text-slate-900">Confirm Activation Summary</div>
                <div>
                  Business:{' '}
                  <span className="font-semibold">
                    {businesses.find((b) => b.id === grantBizId)?.name}
                  </span>
                </div>
                <div>
                  Plan:{' '}
                  <span className="font-semibold">
                    {plans.find((p) => p.id === grantPlanId)?.name}
                  </span>
                </div>
                <div>
                  Source: <Badge variant="secondary">{grantSource}</Badge>
                </div>
                <div>
                  Duration: <span className="font-mono font-bold">{grantDays} days</span> starting{' '}
                  {grantStart}
                </div>
                {grantNotes && <div>Note: {grantNotes}</div>}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setGrantConfirmStep(false)}>
                  Back
                </Button>
                <Button onClick={handleConfirmGrant}>
                  <CheckCircle2 className="h-4 w-4" /> Confirm & Activate
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Extend Subscription Dialog */}
      <Dialog open={Boolean(extendTarget)} onOpenChange={(o) => !o && setExtendTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Extend Subscription — {extendTarget?.business_name}</DialogTitle>
            <DialogDescription>
              Active subscriptions extend from existing expiry ({formatDate(extendTarget?.expiry_date)}).
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleExtend} className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {[7, 30, 90, 180, 365].map((d) => (
                <Button
                  key={d}
                  type="button"
                  size="sm"
                  variant={extendDays === d ? 'default' : 'outline'}
                  onClick={() => setExtendDays(d)}
                >
                  +{d}d
                </Button>
              ))}
            </div>
            <div className="space-y-1">
              <Label>Custom Days to Add</Label>
              <Input
                type="number"
                min="1"
                value={extendDays}
                onChange={(e) => setExtendDays(Number(e.target.value || 1))}
              />
            </div>
            <div className="space-y-1">
              <Label>Reason</Label>
              <Input
                value={extendReason}
                onChange={(e) => setExtendReason(e.target.value)}
                placeholder="Optional extension reason"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setExtendTarget(null)}>
                Cancel
              </Button>
              <Button type="submit">Extend Access</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Revoke Subscription Dialog */}
      <Dialog open={Boolean(revokeTarget)} onOpenChange={(o) => !o && setRevokeTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke Subscription — {revokeTarget?.business_name}</DialogTitle>
            <DialogDescription>
              Immediately blocks operational writes via database authorization while preserving all history.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRevoke} className="space-y-3">
            <div className="space-y-1">
              <Label>Mandatory Revocation Reason *</Label>
              <Textarea
                required
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
                placeholder="State why access is being revoked..."
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRevokeTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive">
                Confirm Revocation
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Replace Plan Dialog */}
      <Dialog open={Boolean(planTarget)} onOpenChange={(o) => !o && setPlanTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change Plan — {planTarget?.business_name}</DialogTitle>
            <DialogDescription>
              Current plan: {planTarget?.plan_name}. Preserves full subscription history.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleReplacePlan} className="space-y-3">
            <div className="space-y-1">
              <Label>New Plan</Label>
              <SelectNative value={newPlanId} onChange={(e) => setNewPlanId(e.target.value)}>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.slug})
                  </option>
                ))}
              </SelectNative>
            </div>
            <div className="space-y-1">
              <Label>Reason</Label>
              <Input
                value={planChangeReason}
                onChange={(e) => setPlanChangeReason(e.target.value)}
                placeholder="Upgrade / trial conversion / adjustment"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPlanTarget(null)}>
                Cancel
              </Button>
              <Button type="submit">Confirm Plan Change</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
