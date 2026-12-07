import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Search, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  adminAddInternalNote,
  adminFetchUserDetail,
  adminFetchUsers,
  adminSuspendOrReactivateUser,
} from '@/services/superAdminService';
import { formatDate, formatDateTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { SelectNative } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';

interface AdminUserRow {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  created_at: string;
  last_sign_in_at: string | null;
  account_status: 'ACTIVE' | 'SUSPENDED';
  business_count: number;
}

export function AdminUsersPage() {
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const load = useCallback(async () => {
    try {
      const res = (await adminFetchUsers({ search, status: statusFilter })) as {
        items: AdminUserRow[];
        total: number;
      };
      setUsers(res.items ?? []);
      setTotal(res.total ?? 0);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load users');
    }
  }, [search, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleSuspend(u: AdminUserRow) {
    const action = u.account_status === 'SUSPENDED' ? 'REACTIVATE' : 'SUSPEND';
    const reason = window.prompt(
      action === 'SUSPEND' ? 'Enter mandatory suspension reason:' : 'Enter reactivation note:',
    );
    if (!reason || !reason.trim()) return;
    try {
      await adminSuspendOrReactivateUser(u.id, action, reason.trim());
      toast.success(`User ${action === 'SUSPEND' ? 'suspended' : 'reactivated'}.`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed');
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Registered Users ({total})</h1>
        <p className="text-xs text-slate-500">
          Inspect user profiles, business memberships, and enforce account suspension safely.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-4 w-4 absolute left-3 top-3 text-slate-400" />
          <Input
            className="pl-9"
            placeholder="Search by name, email, or UUID..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <SelectNative
          className="w-44"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="">All Statuses</option>
          <option value="ACTIVE">Active</option>
          <option value="SUSPENDED">Suspended</option>
        </SelectNative>
      </div>

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-y text-slate-600">
              <tr>
                <th className="p-2.5 text-left">User</th>
                <th className="p-2.5 text-left">Registered</th>
                <th className="p-2.5 text-left">Last Login</th>
                <th className="p-2.5 text-center">Businesses</th>
                <th className="p-2.5 text-center">Status</th>
                <th className="p-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="border-b border-slate-100">
                  <td className="p-2.5">
                    <Link to={`/admin/users/${u.id}`} className="font-semibold text-teal-800 hover:underline">
                      {u.full_name || u.email}
                    </Link>
                    <div className="text-[11px] text-slate-500 font-mono">{u.email}</div>
                  </td>
                  <td className="p-2.5">{formatDate(u.created_at)}</td>
                  <td className="p-2.5 text-slate-500">{formatDateTime(u.last_sign_in_at)}</td>
                  <td className="p-2.5 text-center font-mono">{u.business_count}</td>
                  <td className="p-2.5 text-center">
                    <Badge variant={u.account_status === 'ACTIVE' ? 'success' : 'destructive'}>
                      {u.account_status}
                    </Badge>
                  </td>
                  <td className="p-2.5 text-right space-x-1">
                    <Button asChild size="sm" variant="outline">
                      <Link to={`/admin/users/${u.id}`}>View</Link>
                    </Button>
                    <Button
                      size="sm"
                      variant={u.account_status === 'ACTIVE' ? 'destructive' : 'default'}
                      onClick={() => toggleSuspend(u)}
                    >
                      {u.account_status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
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

export function AdminUserDetailPage() {
  const { userId } = useParams<{ userId: string }>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [detail, setDetail] = useState<any>(null);
  const [noteText, setNoteText] = useState('');

  const load = useCallback(async () => {
    if (!userId) return;
    const data = await adminFetchUserDetail(userId);
    setDetail(data);
  }, [userId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleAddNote(e: React.FormEvent) {
    e.preventDefault();
    if (!userId || !noteText.trim()) return;
    await adminAddInternalNote({
      target_type: 'USER',
      target_id: userId,
      business_id: null,
      note: noteText.trim(),
    });
    setNoteText('');
    toast.success('Internal admin note saved.');
    await load();
  }

  if (!detail?.user) {
    return <div className="text-sm text-slate-500">Loading user profile...</div>;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            {detail.user.full_name || detail.user.email}
          </h1>
          <p className="text-xs font-mono text-slate-500">
            ID: {detail.user.id} • {detail.user.email}
          </p>
        </div>
        <Badge variant={detail.user.account_status === 'ACTIVE' ? 'success' : 'destructive'}>
          {detail.user.account_status === 'ACTIVE' ? (
            <ShieldCheck className="h-3.5 w-3.5 mr-1" />
          ) : (
            <ShieldAlert className="h-3.5 w-3.5 mr-1" />
          )}
          {detail.user.account_status}
        </Badge>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Associated Businesses</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
            {(detail.businesses ?? []).map((b: any) => (
              <div key={b.business_id} className="border rounded p-2.5 flex items-center justify-between">
                <div>
                  <Link
                    to={`/admin/businesses/${b.business_id}`}
                    className="font-bold text-teal-800 hover:underline"
                  >
                    {b.name}
                  </Link>
                  <div className="text-slate-500">
                    Role: {b.role} • Plan: {b.entitlements?.plan_name}
                  </div>
                </div>
                <Badge variant={b.entitlements?.is_operational ? 'success' : 'destructive'}>
                  {b.entitlements?.subscription_status}
                </Badge>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Internal Administrative Notes</CardTitle>
            <CardDescription>Visible strictly to platform administrators.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <form onSubmit={handleAddNote} className="flex gap-2">
              <Input
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder="Add internal note..."
              />
              <Button type="submit" size="sm">Add</Button>
            </form>
            <div className="space-y-2 text-xs max-h-48 overflow-y-auto">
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
