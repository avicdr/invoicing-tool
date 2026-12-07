import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Boxes,
  Camera,
  CheckCircle2,
  CloudOff,
  FileSpreadsheet,
  Home,
  Menu,
  PackageCheck,
  Receipt,
  RefreshCw,
  Settings,
  ShoppingCart,
  Truck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/stores/appStore';
import { isSupabaseConfigured } from '@/lib/supabase';
import { computeBannerSyncState, processSyncQueue } from '@/services/syncEngine';
import { resolveBusinessEntitlements } from '@/services/entitlementService';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

const DESKTOP_NAV = [
  { to: '/dashboard', label: 'Overview', icon: Home },
  { to: '/billing', label: 'Billing', icon: ShoppingCart },
  { to: '/scan-invoice', label: 'Scan Invoice', icon: Camera },
  { to: '/inventory', label: 'Inventory', icon: Boxes },
  { to: '/purchases', label: 'Purchases', icon: PackageCheck },
  { to: '/sales', label: 'Sales', icon: Receipt },
  { to: '/suppliers', label: 'Suppliers', icon: Truck },
  { to: '/customers', label: 'Customers', icon: Users },
  { to: '/expenses', label: 'Expenses', icon: Wallet },
  { to: '/reports', label: 'Reports', icon: BarChart3 },
  { to: '/settings', label: 'Settings', icon: Settings },
];

const MOBILE_NAV = [
  { to: '/dashboard', label: 'Home', icon: Home },
  { to: '/billing', label: 'Billing', icon: ShoppingCart },
  { to: '/scan-invoice', label: 'Scan', icon: Camera },
  { to: '/inventory', label: 'Inventory', icon: Boxes },
  { to: '/more', label: 'More', icon: Menu },
];

export function CustomerShell() {
  const location = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const {
    activeBusinessId,
    entitlement,
    syncState,
    pendingSyncCount,
    conflictCount,
    setEntitlement,
    setSyncIndicators,
  } = useAppStore();

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    let active = true;
    async function refreshIndicators() {
      const res = await computeBannerSyncState(activeBusinessId, isOnline, false);
      if (!active) return;
      setSyncIndicators(res.state, res.counts.PENDING + res.counts.FAILED, res.counts.CONFLICT);
    }
    void refreshIndicators();
    const timer = setInterval(refreshIndicators, 8000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [activeBusinessId, isOnline, setSyncIndicators]);

  useEffect(() => {
    if (activeBusinessId) {
      void resolveBusinessEntitlements(activeBusinessId).then(setEntitlement);
    }
  }, [activeBusinessId, setEntitlement]);

  async function handleManualSync() {
    if (!activeBusinessId || !isOnline) return;
    setSyncIndicators('SYNCHRONIZING', pendingSyncCount, conflictCount);
    await processSyncQueue(activeBusinessId);
    const res = await computeBannerSyncState(activeBusinessId, isOnline, false);
    setSyncIndicators(res.state, res.counts.PENDING + res.counts.FAILED, res.counts.CONFLICT);
    const nextEnt = await resolveBusinessEntitlements(activeBusinessId);
    setEntitlement(nextEnt);
  }

  const supabaseConnected = isSupabaseConfigured();

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-slate-50">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-64 md:flex-col md:fixed md:inset-y-0 border-r border-slate-200 bg-white z-30 no-print">
        <div className="flex items-center justify-between px-4 h-16 border-b border-slate-200">
          <Link to="/dashboard" className="flex items-center gap-2.5">
            <img src="/icons/icon.svg" alt="KhataScan" className="h-8 w-8 rounded-md" />
            <div>
              <div className="text-sm font-bold tracking-tight text-slate-900">KhataScan</div>
              <div className="text-[11px] font-medium text-teal-700">SCAN. VERIFY. SELL.</div>
            </div>
          </Link>
        </div>

        {/* Two most prominent actions */}
        <div className="p-3 grid grid-cols-1 gap-2 border-b border-slate-100">
          <Button asChild size="lg" className="w-full justify-start">
            <Link to="/scan-invoice">
              <Camera className="h-4 w-4" />
              Scan Invoice
            </Link>
          </Button>
          <Button asChild variant="amber" size="lg" className="w-full justify-start">
            <Link to="/billing">
              <ShoppingCart className="h-4 w-4" />
              New Sale
            </Link>
          </Button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-1" aria-label="Primary navigation">
          {DESKTOP_NAV.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                    isActive
                      ? 'bg-teal-50 text-teal-800 font-semibold'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                  )
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-200 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-slate-500">Sync Mode</span>
            {supabaseConnected ? (
              <Badge variant={syncState === 'ONLINE' ? 'success' : 'warning'}>{syncState}</Badge>
            ) : (
              <Badge variant="secondary">Local Device</Badge>
            )}
          </div>
          {entitlement && (
            <Link
              to="/settings/subscription"
              className="flex items-center justify-between rounded-md bg-slate-100 px-2.5 py-1.5 hover:bg-slate-200 transition-colors"
            >
              <span className="font-semibold text-slate-700">{entitlement.plan_name}</span>
              <Badge variant={entitlement.is_operational ? 'success' : 'destructive'}>
                {entitlement.subscription_status}
              </Badge>
            </Link>
          )}
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 md:pl-64 flex flex-col min-w-0 pb-20 md:pb-0">
        {/* Top Utility & Status Bar */}
        <header className="sticky top-0 z-20 h-14 bg-white/95 backdrop-blur border-b border-slate-200 px-3 sm:px-6 flex items-center justify-between gap-3 no-print">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="md:hidden p-2 rounded-md hover:bg-slate-100 text-slate-700"
              aria-label="Toggle navigation menu"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
            <span className="font-bold text-sm text-slate-900 truncate md:hidden">KhataScan</span>
            {!supabaseConnected && (
              <Badge variant="info" className="hidden sm:inline-flex">
                Local Device Mode (Supabase not configured)
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-2">
            {syncState === 'OFFLINE' && (
              <Badge variant="warning" className="gap-1">
                <CloudOff className="h-3 w-3" /> Offline
              </Badge>
            )}
            {syncState === 'CONFLICT_REVIEW' && (
              <Link to="/settings/sync">
                <Badge variant="destructive" className="gap-1">
                  <AlertTriangle className="h-3 w-3" /> {conflictCount} Conflict(s)
                </Badge>
              </Link>
            )}
            {(pendingSyncCount > 0 || syncState === 'PENDING_SYNC' || syncState === 'SYNC_FAILED') &&
              supabaseConnected && (
                <Button variant="outline" size="sm" onClick={handleManualSync}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  Sync ({pendingSyncCount})
                </Button>
              )}
            {syncState === 'ONLINE' && supabaseConnected && (
              <span className="hidden sm:inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" /> Synced
              </span>
            )}
            <Button asChild size="sm" variant="default" className="md:hidden">
              <Link to="/scan-invoice">
                <Camera className="h-3.5 w-3.5" />
                Scan
              </Link>
            </Button>
            <Button asChild size="sm" variant="amber" className="md:hidden">
              <Link to="/billing">
                <ShoppingCart className="h-3.5 w-3.5" />
                Bill
              </Link>
            </Button>
          </div>
        </header>

        {/* Subscription Expired / Suspended Banner */}
        {entitlement && !entitlement.is_operational && (
          <div className="bg-red-50 border-b border-red-200 px-4 py-2.5 text-xs sm:text-sm text-red-900 flex flex-wrap items-center justify-between gap-2 no-print">
            <div className="flex items-center gap-2 font-medium">
              <AlertTriangle className="h-4 w-4 text-red-700 shrink-0" />
              <span>
                {entitlement.business_status === 'SUSPENDED'
                  ? `Business suspended${entitlement.business_suspension_reason ? `: ${entitlement.business_suspension_reason}` : '.'}`
                  : entitlement.user_status === 'SUSPENDED'
                    ? 'Your user account is suspended.'
                    : 'Your subscription has expired. Contact the platform administrator to restore access.'}
              </span>
            </div>
            <Button asChild size="sm" variant="destructive">
              <Link to="/settings/subscription">View Subscription Status</Link>
            </Button>
          </div>
        )}

        {/* Mobile Drawer Menu */}
        {mobileMenuOpen && (
          <div className="md:hidden fixed inset-0 top-14 z-40 bg-white overflow-y-auto p-4 space-y-1">
            {DESKTOP_NAV.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setMobileMenuOpen(false)}
                  className={cn(
                    'flex items-center gap-3 rounded-md px-3 py-3 text-base font-medium',
                    location.pathname === item.to
                      ? 'bg-teal-50 text-teal-800 font-semibold'
                      : 'text-slate-700 hover:bg-slate-100',
                  )}
                >
                  <Icon className="h-5 w-5" />
                  {item.label}
                </Link>
              );
            })}
            <Link
              to="/settings/subscription"
              onClick={() => setMobileMenuOpen(false)}
              className="flex items-center gap-3 rounded-md px-3 py-3 text-base font-medium text-slate-700 hover:bg-slate-100"
            >
              <BookOpen className="h-5 w-5" />
              Subscription & Plan
            </Link>
            <Link
              to="/inventory?tab=import"
              onClick={() => setMobileMenuOpen(false)}
              className="flex items-center gap-3 rounded-md px-3 py-3 text-base font-medium text-slate-700 hover:bg-slate-100"
            >
              <FileSpreadsheet className="h-5 w-5" />
              Excel Import / Export
            </Link>
          </div>
        )}

        <main className="flex-1 p-3 sm:p-6 max-w-[1440px] w-full mx-auto">
          <Outlet />
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        className="md:hidden fixed bottom-0 inset-x-0 z-30 h-16 bg-white border-t border-slate-200 grid grid-cols-5 no-print"
        aria-label="Mobile bottom navigation"
      >
        {MOBILE_NAV.map((item) => {
          const Icon = item.icon;
          const isMore = item.to === '/more';
          if (isMore) {
            return (
              <button
                key={item.to}
                type="button"
                onClick={() => setMobileMenuOpen((v) => !v)}
                className="flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium text-slate-600"
              >
                <Icon className="h-5 w-5" />
                <span>{item.label}</span>
              </button>
            );
          }
          return (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                cn(
                  'flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium',
                  isActive ? 'text-teal-700 font-bold' : 'text-slate-600',
                )
              }
            >
              <Icon className="h-5 w-5" />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}
