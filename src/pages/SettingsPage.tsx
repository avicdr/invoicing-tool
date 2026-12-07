import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  Download,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { db } from '@/db/dexie';
import {
  ALLOWED_GEMINI_MODELS,
  type GeminiModelId,
} from '@/engines/ocr/geminiProtocol.mjs';
import {
  checkGeminiServerAvailability,
  getStoredGeminiDetailPreset,
  getStoredGeminiModel,
  getStoredOcrEngineMode,
  setStoredGeminiDetailPreset,
  setStoredGeminiModel,
  setStoredOcrEngineMode,
  type GeminiDetailPreset,
  type OcrEngineMode,
} from '@/engines/ocr/geminiEngine';
import { useAppStore } from '@/stores/appStore';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';
import { daysRemaining, formatDate } from '@/lib/utils';
import {
  resolveBusinessEntitlements,
  subscriptionSourceAdapter,
} from '@/services/entitlementService';
import { exportRowsToExcel } from '@/services/excelService';
import { processSyncQueue, resolveConflictOperation } from '@/services/syncEngine';
import type { Business, SyncQueueOperation } from '@/types/domain';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SelectNative } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';

export function SettingsPage() {
  const { activeBusinessId, entitlement } = useAppStore();
  const [business, setBusiness] = useState<Business | null>(null);
  const [saving, setSaving] = useState(false);

  // Gemini AI OCR preferences (server-side key managed on Vercel)
  const [ocrMode, setOcrMode] = useState<OcrEngineMode>(() => getStoredOcrEngineMode());
  const [geminiDetail, setGeminiDetail] = useState<GeminiDetailPreset>(() =>
    getStoredGeminiDetailPreset(),
  );
  const [geminiModel, setGeminiModel] = useState<GeminiModelId>(() => getStoredGeminiModel());
  const [serverGeminiReady, setServerGeminiReady] = useState(false);

  useEffect(() => {
    void checkGeminiServerAvailability().then(setServerGeminiReady);
  }, []);

  useEffect(() => {
    if (!activeBusinessId) return;
    void db.businesses.get(activeBusinessId).then((b) => b && setBusiness(b));
  }, [activeBusinessId]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!business) return;
    setSaving(true);
    try {
      await db.businesses.put(business);
      toast.success('Store settings saved locally.');
    } finally {
      setSaving(false);
    }
  }

  async function handleFullBackupExport() {
    if (!activeBusinessId) return;
    const [products, sales, purchases] = await Promise.all([
      db.products.where('business_id').equals(activeBusinessId).toArray(),
      db.sales.where('business_id').equals(activeBusinessId).toArray(),
      db.purchase_invoices.where('business_id').equals(activeBusinessId).toArray(),
    ]);
    exportRowsToExcel('KhataScan_Backup_Products.xlsx', 'Products', products as unknown as Array<Record<string, unknown>>);
    if (sales.length > 0) {
      exportRowsToExcel('KhataScan_Backup_Sales.xlsx', 'Sales', sales as unknown as Array<Record<string, unknown>>);
    }
    if (purchases.length > 0) {
      exportRowsToExcel('KhataScan_Backup_Purchases.xlsx', 'Purchases', purchases as unknown as Array<Record<string, unknown>>);
    }
    toast.success('Local backup Excel files exported.');
  }

  function handleSaveGeminiConfig(e: React.FormEvent) {
    e.preventDefault();
    setStoredOcrEngineMode(ocrMode);
    setStoredGeminiDetailPreset(geminiDetail);
    setStoredGeminiModel(geminiModel);
    toast.success('Gemini AI OCR settings saved on this device.');
  }

  return (
    <div className="space-y-4 max-w-3xl">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Store Settings & Data Export</h1>
          <p className="text-xs text-slate-500">
            Configure GST, receipt layout, UPI QR VPA, and offline data exports.
          </p>
        </div>
        <div className="flex gap-2">
          <Button asChild variant="outline">
            <Link to="/settings/subscription">
              <CreditCard className="h-4 w-4" /> Subscription
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link to="/settings/sync">Sync Queue</Link>
          </Button>
        </div>
      </div>

      {business && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{business.name}</CardTitle>
            <CardDescription>
              Active Plan: {entitlement?.plan_name ?? 'Local Workspace'}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSave} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Business Name</Label>
                  <Input
                    value={business.name}
                    onChange={(e) => setBusiness({ ...business, name: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Merchant UPI VPA (for POS QR)</Label>
                  <Input
                    value={business.upi_vpa ?? ''}
                    onChange={(e) => setBusiness({ ...business, upi_vpa: e.target.value })}
                    placeholder="merchant@upi"
                  />
                </div>
                <div className="space-y-1">
                  <Label>GSTIN</Label>
                  <Input
                    className="font-mono uppercase"
                    value={business.gstin ?? ''}
                    onChange={(e) =>
                      setBusiness({ ...business, gstin: e.target.value.toUpperCase() || null })
                    }
                  />
                </div>
                <div className="space-y-1">
                  <Label>Default Thermal / Print Width</Label>
                  <SelectNative
                    value={business.default_receipt_width ?? '80mm'}
                    onChange={(e) =>
                      setBusiness({
                        ...business,
                        default_receipt_width: e.target.value as '58mm' | '80mm' | 'A4',
                      })
                    }
                  >
                    <option value="58mm">58mm Thermal</option>
                    <option value="80mm">80mm Thermal</option>
                    <option value="A4">A4 Invoice</option>
                  </SelectNative>
                </div>
              </div>

              <div className="flex items-center justify-between rounded-md border p-3">
                <div>
                  <div className="text-sm font-semibold">Allow Negative Stock at POS</div>
                  <div className="text-xs text-slate-500">
                    Disabled by default to prevent accidental overselling.
                  </div>
                </div>
                <Switch
                  checked={Boolean(business.allow_negative_stock)}
                  onCheckedChange={(v) => setBusiness({ ...business, allow_negative_stock: v })}
                />
              </div>

              <div className="flex flex-wrap justify-between gap-2 pt-2">
                <Button type="button" variant="outline" onClick={handleFullBackupExport}>
                  <Download className="h-4 w-4" /> Export All Local Data (Excel)
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? 'Saving...' : 'Save Settings'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-teal-700" />
                Gemini AI Invoice OCR (Minimal Token)
              </CardTitle>
              <CardDescription>
                Use Google Gemini Vision to read seller details, GSTIN, items, quantities, rates, and taxes accurately at minimal token cost (~516 image tokens/page in Eco mode).
              </CardDescription>
            </div>
            <Badge variant={serverGeminiReady ? 'success' : 'secondary'}>
              {serverGeminiReady ? 'Server Gemini Ready' : 'Local Offline Default'}
            </Badge>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSaveGeminiConfig} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <Label>Default OCR Mode</Label>
                <SelectNative
                  value={ocrMode}
                  onChange={(e) => setOcrMode(e.target.value as OcrEngineMode)}
                >
                  <option value="auto">Auto (Gemini if ready, else Local)</option>
                  <option value="gemini">Gemini AI Vision</option>
                  <option value="local">Local Offline (Tesseract WASM)</option>
                </SelectNative>
              </div>
              <div className="space-y-1">
                <Label>Token Optimization Preset</Label>
                <SelectNative
                  value={geminiDetail}
                  onChange={(e) => setGeminiDetail(e.target.value as GeminiDetailPreset)}
                >
                  <option value="eco">Eco (768px max width · ~516 img tokens)</option>
                  <option value="high">High Detail (1536px · ~1,032 tokens)</option>
                </SelectNative>
              </div>
              <div className="space-y-1">
                <Label>Gemini Model</Label>
                <SelectNative
                  value={geminiModel}
                  onChange={(e) => setGeminiModel(e.target.value as GeminiModelId)}
                >
                  {ALLOWED_GEMINI_MODELS.map((m) => (
                    <option key={m} value={m}>
                      {m === 'gemini-3.5-flash-lite'
                        ? 'gemini-3.5-flash-lite (Lowest Cost · Recommended)'
                        : m === 'gemini-3.5-flash'
                          ? 'gemini-3.5-flash (Higher Accuracy)'
                          : `${m} (Newest Flash)`}
                    </option>
                  ))}
                </SelectNative>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <p className="text-[11px] text-slate-500 max-w-xl">
                Gemini AI runs securely via our server proxy using Vercel&apos;s{' '}
                <code className="font-mono">GEMINI_API_KEY</code> (no local API key required). Invoice images are processed ephemerally in memory and never stored in Supabase or browser databases.
              </p>
              <Button type="submit">Save OCR Settings</Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

export function CustomerSubscriptionPage() {
  const { activeBusinessId, entitlement, setEntitlement } = useAppStore();
  const [contact, setContact] = useState<{
    support_email?: string;
    support_phone?: string;
    support_whatsapp?: string;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const client = getSupabaseClient();
    if (client && isSupabaseConfigured()) {
      void client.rpc('get_public_platform_contact').then(({ data }) => {
        if (data) setContact(data as typeof contact);
      });
    }
  }, []);

  async function refreshEntitlement() {
    if (!activeBusinessId) return;
    setRefreshing(true);
    try {
      const next = await resolveBusinessEntitlements(activeBusinessId, { forceRemote: true });
      setEntitlement(next);
      toast.success('Subscription status refreshed.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to refresh subscription');
    } finally {
      setRefreshing(false);
    }
  }

  const remaining = daysRemaining(entitlement?.expires_at);
  const isExpiredOrInactive =
    entitlement && !entitlement.is_operational;

  return (
    <div className="space-y-4 max-w-3xl">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Subscription & Entitlements</h1>
          <p className="text-xs text-slate-500">
            View active plan limits, usage, and administrator-managed access status.
          </p>
        </div>
        {isSupabaseConfigured() && (
          <Button variant="outline" size="sm" onClick={refreshEntitlement} disabled={refreshing}>
            <RefreshCw className="h-3.5 w-3.5" /> Refresh Status
          </Button>
        )}
      </div>

      {entitlement && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>{entitlement.plan_name}</CardTitle>
                <CardDescription>
                  {subscriptionSourceAdapter.describeActivation(entitlement.source)}
                </CardDescription>
              </div>
              <Badge variant={entitlement.is_operational ? 'success' : 'destructive'}>
                {entitlement.subscription_status}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {isExpiredOrInactive && (
              <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900 space-y-1">
                <div className="font-bold flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4" />
                  Your subscription has expired. Contact the platform administrator to restore access.
                </div>
                {contact && (
                  <div className="text-xs text-red-800">
                    Support: {contact.support_email || '—'}{' '}
                    {contact.support_phone ? `• ${contact.support_phone}` : ''}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div className="rounded border p-2.5">
                <div className="text-slate-500">Activation Date</div>
                <div className="font-semibold mt-0.5">{formatDate(entitlement.starts_at)}</div>
              </div>
              <div className="rounded border p-2.5">
                <div className="text-slate-500">Expiry Date (UTC)</div>
                <div className="font-semibold mt-0.5">
                  {entitlement.expires_at ? formatDate(entitlement.expires_at) : 'No Expiry (Local)'}
                </div>
              </div>
              <div className="rounded border p-2.5">
                <div className="text-slate-500">Remaining Days</div>
                <div className="font-semibold mt-0.5 tabular-nums">
                  {remaining === null ? '—' : `${Math.max(0, remaining)} day(s)`}
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-bold text-slate-700">Usage & Limits</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs tabular-nums">
                <div className="rounded bg-slate-50 p-2.5 border">
                  <div className="text-slate-500">Invoice Scans (Month)</div>
                  <div className="font-mono font-bold mt-0.5">
                    {entitlement.usage.invoice_scans_count} / {entitlement.limits.monthly_invoice_scans}
                  </div>
                </div>
                <div className="rounded bg-slate-50 p-2.5 border">
                  <div className="text-slate-500">Products</div>
                  <div className="font-mono font-bold mt-0.5">
                    {entitlement.usage.products_count} / {entitlement.limits.max_products}
                  </div>
                </div>
                <div className="rounded bg-slate-50 p-2.5 border">
                  <div className="text-slate-500">Team Users</div>
                  <div className="font-mono font-bold mt-0.5">
                    {entitlement.usage.users_count} / {entitlement.limits.max_users}
                  </div>
                </div>
                <div className="rounded bg-slate-50 p-2.5 border">
                  <div className="text-slate-500">Stores</div>
                  <div className="font-mono font-bold mt-0.5">
                    {entitlement.usage.stores_count} / {entitlement.limits.max_stores}
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-bold text-slate-700">Enabled Features</div>
              <div className="flex flex-wrap gap-2">
                {Object.entries(entitlement.features).map(([key, enabled]) => (
                  <Badge key={key} variant={enabled ? 'success' : 'secondary'}>
                    {enabled ? <CheckCircle2 className="h-3 w-3 mr-1" /> : null}
                    {key.replace(/_/g, ' ')}
                  </Badge>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export function SyncQueuePage() {
  const { activeBusinessId } = useAppStore();
  const [ops, setOps] = useState<SyncQueueOperation[]>([]);

  const load = useCallback(async () => {
    if (!activeBusinessId) return;
    const list = await db.sync_queue
      .where('business_id')
      .equals(activeBusinessId)
      .reverse()
      .sortBy('created_at');
    setOps(list);
  }, [activeBusinessId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleRunSync() {
    if (!activeBusinessId) return;
    const res = await processSyncQueue(activeBusinessId);
    toast.info(`Sync complete: ${res.synced} synced, ${res.conflicts} conflicts, ${res.failed} failed.`);
    await load();
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Offline Synchronization & Conflicts</h1>
          <p className="text-xs text-slate-500">
            Idempotent UUID queue preventing duplicate sales and resolving stock conflicts safely.
          </p>
        </div>
        <Button onClick={handleRunSync} disabled={!isSupabaseConfigured()}>
          <RefreshCw className="h-4 w-4" /> Sync Now
        </Button>
      </div>

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          {ops.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500 flex flex-col items-center gap-2">
              <ShieldCheck className="h-6 w-6 text-teal-700" />
              <span>Sync queue is clean.</span>
            </div>
          ) : (
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-y text-slate-600">
                <tr>
                  <th className="p-2.5 text-left">Operation</th>
                  <th className="p-2.5 text-left">Timestamp</th>
                  <th className="p-2.5 text-center">Status</th>
                  <th className="p-2.5 text-left">Error / Conflict</th>
                  <th className="p-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {ops.map((op) => (
                  <tr key={op.operation_id} className="border-b border-slate-100">
                    <td className="p-2.5 font-mono font-semibold">{op.operation_type}</td>
                    <td className="p-2.5 text-slate-500">{formatDate(op.created_at)}</td>
                    <td className="p-2.5 text-center">
                      <Badge
                        variant={
                          op.sync_status === 'SYNCED'
                            ? 'success'
                            : op.sync_status === 'CONFLICT' || op.sync_status === 'FAILED'
                              ? 'destructive'
                              : 'warning'
                        }
                      >
                        {op.sync_status}
                      </Badge>
                    </td>
                    <td className="p-2.5 text-red-700">{op.conflict_reason || op.last_error || '—'}</td>
                    <td className="p-2.5 text-right space-x-1">
                      {op.sync_status === 'CONFLICT' && (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={async () => {
                              await resolveConflictOperation(op.operation_id, 'RETRY');
                              await load();
                            }}
                          >
                            Retry
                          </Button>
                          <Button
                            size="sm"
                            variant="destructive"
                            onClick={async () => {
                              await resolveConflictOperation(op.operation_id, 'DISCARD_AFTER_REVIEW');
                              await load();
                            }}
                          >
                            Dismiss
                          </Button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
