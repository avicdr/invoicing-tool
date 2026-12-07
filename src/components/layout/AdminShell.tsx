import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  Building2,
  CreditCard,
  FileText,
  KeyRound,
  LayoutDashboard,
  Layers,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { isSupabaseConfigured, getSupabaseClient } from '@/lib/supabase';
import {
  verifyCurrentPlatformAdmin,
  type PlatformAdminIdentity,
} from '@/services/superAdminService';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

const ADMIN_SECTIONS = [
  {
    heading: 'OVERVIEW',
    items: [{ to: '/admin', label: 'Dashboard', icon: LayoutDashboard, end: true }],
  },
  {
    heading: 'CUSTOMERS',
    items: [
      { to: '/admin/users', label: 'Users', icon: Users, end: false },
      { to: '/admin/businesses', label: 'Businesses', icon: Building2, end: false },
    ],
  },
  {
    heading: 'REVENUE & ACCESS',
    items: [
      { to: '/admin/subscriptions', label: 'Subscriptions', icon: CreditCard, end: false },
      { to: '/admin/plans', label: 'Plans', icon: Layers, end: false },
      { to: '/admin/usage', label: 'Usage', icon: Activity, end: false },
    ],
  },
  {
    heading: 'PLATFORM',
    items: [
      { to: '/admin/analytics', label: 'Analytics', icon: BarChart3, end: false },
      { to: '/admin/audit-logs', label: 'Audit Logs', icon: FileText, end: false },
      { to: '/admin/administrators', label: 'Administrators', icon: KeyRound, end: false },
      { to: '/admin/settings', label: 'Settings', icon: Settings, end: false },
    ],
  },
];

export function AdminShell() {
  const [loading, setLoading] = useState(true);
  const [adminIdentity, setAdminIdentity] = useState<PlatformAdminIdentity | null>(null);

  useEffect(() => {
    let mounted = true;
    async function checkAuth() {
      setLoading(true);
      const id = await verifyCurrentPlatformAdmin();
      if (mounted) {
        setAdminIdentity(id);
        setLoading(false);
      }
    }
    void checkAuth();
    return () => {
      mounted = false;
    };
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100 text-slate-700 text-sm">
        Verifying platform administrator authorization...
      </div>
    );
  }

  if (!isSupabaseConfigured() || !adminIdentity) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100 p-4">
        <div className="max-w-md w-full rounded-lg border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex items-center gap-2.5 text-red-700">
            <ShieldAlert className="h-6 w-6 shrink-0" />
            <h1 className="text-lg font-bold text-slate-900">Super Admin Access Denied</h1>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed">
            {!isSupabaseConfigured()
              ? 'Supabase is not configured in this environment. The Super Admin console requires a live authenticated Supabase connection and a verified record in the platform_admins table.'
              : 'Your authenticated account does not hold an active SUPER_ADMIN or SUPPORT_ADMIN grant in platform_admins. Client-side role elevation is strictly disabled.'}
          </p>
          <div className="rounded-md bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600 font-mono">
            Setup command: node scripts/bootstrap-super-admin.mjs
          </div>
          <div className="flex gap-2">
            <Button asChild variant="default">
              <Link to="/auth">Sign In</Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/dashboard">Return to Customer App</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  async function handleSignOut() {
    const client = getSupabaseClient();
    await client?.auth.signOut();
    window.location.href = '/auth';
  }

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-slate-100">
      <aside className="md:w-64 md:fixed md:inset-y-0 bg-slate-900 text-slate-100 flex flex-col z-30">
        <div className="h-14 px-4 flex items-center justify-between border-b border-slate-800">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-teal-400" />
            <span className="font-bold text-sm tracking-tight">KhataScan Console</span>
          </div>
          <Badge variant="info" className="bg-teal-950 text-teal-300 border-teal-800 text-[10px]">
            {adminIdentity.role}
          </Badge>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-5" aria-label="Admin navigation">
          {ADMIN_SECTIONS.map((sec) => (
            <div key={sec.heading}>
              <div className="px-3 mb-1.5 text-[11px] font-semibold tracking-wider text-slate-400">
                {sec.heading}
              </div>
              <div className="space-y-0.5">
                {sec.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.end}
                      className={({ isActive }) =>
                        cn(
                          'flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                          isActive
                            ? 'bg-slate-800 text-white font-semibold'
                            : 'text-slate-300 hover:bg-slate-800/60 hover:text-white',
                        )
                      }
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span>{item.label}</span>
                    </NavLink>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="p-3 border-t border-slate-800 flex items-center justify-between gap-2">
          <Button asChild size="sm" variant="secondary" className="w-full">
            <Link to="/dashboard">Customer App</Link>
          </Button>
          <Button size="sm" variant="outline" className="text-slate-900" onClick={handleSignOut}>
            Sign Out
          </Button>
        </div>
      </aside>

      <div className="flex-1 md:pl-64 min-w-0">
        <main className="p-4 sm:p-6 max-w-[1440px] mx-auto">
          <Outlet context={{ adminIdentity }} />
        </main>
      </div>
    </div>
  );
}
