import { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { adminFetchDashboardStats } from '@/services/superAdminService';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SelectNative } from '@/components/ui/select';
import { Button } from '@/components/ui/button';

interface DashboardStats {
  total_users: number;
  total_businesses: number;
  active_subscriptions: number;
  trial_accounts: number;
  expired_subscriptions: number;
  suspended_accounts: number;
  complimentary_subscriptions: number;
  businesses_today: number;
  businesses_this_month: number;
  plan_distribution: Array<{ plan_name: string; slug: string; count: number }>;
  daily_registrations: Array<{ day: string; count: number }>;
}

export function AdminDashboardPage() {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [businessType, setBusinessType] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const data = await adminFetchDashboardStats({
        businessType: businessType || undefined,
        from: fromDate ? new Date(fromDate).toISOString() : undefined,
        to: toDate ? new Date(`${toDate}T23:59:59Z`).toISOString() : undefined,
      });
      setStats(data as DashboardStats);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load admin dashboard stats');
    }
  }, [businessType, fromDate, toDate]);

  useEffect(() => {
    void load();
  }, [load]);

  const metrics = [
    { label: 'Total Registered Users', value: stats?.total_users ?? 0 },
    { label: 'Total Businesses', value: stats?.total_businesses ?? 0 },
    { label: 'Active Subscriptions', value: stats?.active_subscriptions ?? 0, tone: 'text-emerald-700' },
    { label: 'Free Trial Accounts', value: stats?.trial_accounts ?? 0, tone: 'text-sky-700' },
    { label: 'Expired Subscriptions', value: stats?.expired_subscriptions ?? 0, tone: 'text-amber-700' },
    { label: 'Suspended Accounts', value: stats?.suspended_accounts ?? 0, tone: 'text-red-700' },
    { label: 'Complimentary Access', value: stats?.complimentary_subscriptions ?? 0 },
    { label: 'Businesses Today', value: stats?.businesses_today ?? 0 },
    { label: 'New This Month', value: stats?.businesses_this_month ?? 0 },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Platform Overview</h1>
          <p className="text-xs text-slate-500">
            Live database metrics across users, businesses, and manual subscriptions.
          </p>
        </div>

        <div className="flex flex-wrap gap-2 items-end">
          <div className="space-y-1">
            <Label className="text-[11px]">Business Type</Label>
            <SelectNative
              className="h-9 text-xs w-40"
              value={businessType}
              onChange={(e) => setBusinessType(e.target.value)}
            >
              <option value="">All Types</option>
              <option value="KIRANA_RETAIL">Kirana Retail</option>
              <option value="SUPERMARKET">Supermarket</option>
              <option value="WHOLESALE">Wholesale</option>
              <option value="PHARMACY">Pharmacy</option>
            </SelectNative>
          </div>
          <div className="space-y-1">
            <Label className="text-[11px]">From</Label>
            <Input
              type="date"
              className="h-9 text-xs w-36"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-[11px]">To</Label>
            <Input
              type="date"
              className="h-9 text-xs w-36"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
            />
          </div>
          <Button size="sm" variant="outline" onClick={load}>
            Apply
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800">
          {error}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {metrics.map((m) => (
          <Card key={m.label}>
            <CardHeader className="p-3.5 pb-1">
              <CardDescription className="text-[11px]">{m.label}</CardDescription>
              <CardTitle className={`text-xl font-mono tabular-nums ${m.tone ?? 'text-slate-900'}`}>
                {m.value}
              </CardTitle>
            </CardHeader>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Daily Business Registrations (Last 30 Days)</CardTitle>
          </CardHeader>
          <CardContent className="h-64">
            {stats && stats.daily_registrations.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={stats.daily_registrations}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="day" tick={{ fontSize: 10 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 10 }} />
                  <RechartsTooltip />
                  <Bar dataKey="count" fill="#0F172A" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-slate-500">
                No registration activity in the selected window.
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Active Plan Distribution</CardTitle>
          </CardHeader>
          <CardContent className="h-64">
            {stats && stats.plan_distribution.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={stats.plan_distribution}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis dataKey="plan_name" tick={{ fontSize: 11 }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                  <RechartsTooltip />
                  <Bar dataKey="count" fill="#0F766E" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-slate-500">
                No active subscriptions found.
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
