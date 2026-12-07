import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import {
  adminAddInternalNote,
  adminFetchBusinessDetail,
  adminFetchBusinesses,
  adminSuspendOrReactivateBusiness,
} from '@/services/superAdminService';
import { formatDate, formatDateTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';

interface AdminBusinessRow {
  id: string;
  name: string;
  business_type: string;
  owner_name: string | null;
  owner_email: string | null;
  created_at: string;
  account_status: 'ACTIVE' | 'SUSPENDED';
  users_count: number;
  plan_name: string | null;
  subscription_status: string;
  expiry_date: string | null;
}

export function AdminBusinessesPage() {
  const [businesses, setBusinesses] = useState<AdminBusinessRow[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    try {
      const res = (await adminFetchBusinesses({ search })) as {
        items: AdminBusinessRow[];
        total: number;
      };
      setBusinesses(res.items ?? []);
      setTotal(res.total ?? 0);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load businesses');
    }
  }, [search]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleBusinessSuspend(b: AdminBusinessRow) {
    const action = b.account_status === 'SUSPENDED' ? 'REACTIVATE' : 'SUSPEND';
    const reason = window.prompt(
      action === 'SUSPEND' ? 'Mandatory business suspension reason:' : 'Reactivation note:',
    );
    if (!reason || !reason.trim()) return;
    try {
      await adminSuspendOrReactivateBusiness(b.id, action, reason.trim());
      toast.success(`Business ${action === 'SUSPEND' ? 'suspended' : 'reactivated'}.`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed');
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Businesses ({total})</h1>
        <p className="text-xs text-slate-500">
          Manage store tenants, memberships, subscriptions, and account suspensions.
        </p>
      </div>

      <div className="relative max-w-md">
        <Search className="h-4 w-4 absolute left-3 top-3 text-slate-400" />
        <Input
          className="pl-9"
          placeholder="Search business name or ID..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-y text-slate-600">
              <tr>
                <th className="p-2.5 text-left">Business</th>
                <th className="p-2.5 text-left">Owner</th>
                <th className="p-2.5 text-left">Plan & Sub</th>
                <th className="p-2.5 text-left">Expiry</th>
                <th className="p-2.5 text-center">Users</th>
                <th className="p-2.5 text-center">Account</th>
                <th className="p-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {businesses.map((b) => (
                <tr key={b.id} className="border-b border-slate-100">
                  <td className="p-2.5">
                    <Link
                      to={`/admin/businesses/${b.id}`}
                      className="font-semibold text-teal-800 hover:underline"
                    >
                      {b.name}
                    </Link>
                    <div className="text-[11px] text-slate-500">{b.business_type}</div>
                  </td>
                  <td className="p-2.5">
                    <div>{b.owner_name || 'Owner'}</div>
                    <div className="text-[11px] text-slate-500 font-mono">{b.owner_email}</div>
                  </td>
                  <td className="p-2.5">
                    <div className="font-semibold">{b.plan_name ?? 'None'}</div>
                    <Badge
                      variant={
                        b.subscription_status === 'ACTIVE' || b.subscription_status === 'TRIAL'
                          ? 'success'
                          : 'destructive'
                      }
                    >
                      {b.subscription_status}
                    </Badge>
                  </td>
                  <td className="p-2.5">{formatDate(b.expiry_date)}</td>
                  <td className="p-2.5 text-center font-mono">{b.users_count}</td>
                  <td className="p-2.5 text-center">
                    <Badge variant={b.account_status === 'ACTIVE' ? 'success' : 'destructive'}>
                      {b.account_status}
                    </Badge>
                  </td>
                  <td className="p-2.5 text-right space-x-1">
                    <Button asChild size="sm" variant="outline">
                      <Link to={`/admin/businesses/${b.id}`}>Manage</Link>
                    </Button>
                    <Button
                      size="sm"
                      variant={b.account_status === 'ACTIVE' ? 'destructive' : 'default'}
                      onClick={() => toggleBusinessSuspend(b)}
                    >
                      {b.account_status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
                    </Button>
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

export function AdminBusinessDetailPage() {
  const { businessId } = useParams<{ businessId: string }>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [detail, setDetail] = useState<any>(null);
  const [noteText, setNoteText] = useState('');

  const load = useCallback(async () => {
    if (!businessId) return;
    const d = await adminFetchBusinessDetail(businessId);
    setDetail(d);
  }, [businessId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleAddNote(e: React.FormEvent) {
    e.preventDefault();
    if (!businessId || !noteText.trim()) return;
    await adminAddInternalNote({
      target_type: 'BUSINESS',
      target_id: businessId,
      business_id: businessId,
      note: noteText.trim(),
    });
    setNoteText('');
    toast.success('Business note saved.');
    await load();
  }

  if (!detail?.business) {
    return <div className="text-sm text-slate-500">Loading business details...</div>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-900">{detail.business.name}</h1>
          <p className="text-xs font-mono text-slate-500">
            ID: {detail.business.id} • Owner: {detail.owner?.email}
          </p>
        </div>
        <Button asChild>
          <Link to={`/admin/subscriptions?grantBusiness=${detail.business.id}`}>
            Manage / Grant Subscription
          </Link>
        </Button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Subscription History</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs max-h-72 overflow-y-auto">
            {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
            {(detail.subscription_history ?? []).map((h: any) => (
              <div key={h.id} className="border rounded p-2 flex justify-between">
                <div>
                  <span className="font-bold">{h.action}</span> ({h.source})
                  <div className="text-slate-500">
                    {h.previous_status ?? 'NONE'} → {h.new_status}
                  </div>
                  {h.reason && <div className="text-slate-600">{h.reason}</div>}
                </div>
                <div className="text-right text-[11px] text-slate-500">
                  <div>{formatDateTime(h.created_at)}</div>
                  <div>Exp: {formatDate(h.expiry_date)}</div>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Internal Administrative Notes</CardTitle>
            <CardDescription>Never visible to business owners or staff.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <form onSubmit={handleAddNote} className="flex gap-2">
              <Input
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder="e.g., Early launch partner — 90d promo..."
              />
              <Button type="submit" size="sm">Save</Button>
            </form>
            <div className="space-y-2 text-xs max-h-52 overflow-y-auto">
              {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
              {(detail.notes ?? []).map((n: any) => (
                <div key={n.id} className="rounded bg-slate-50 border p-2">
                  <div>{n.note}</div>
                  <div className="text-[10px] text-slate-400 mt-1">{formatDateTime(n.created_at)}</div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
