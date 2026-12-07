import React, { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { db } from '@/db/dexie';
import { isSupabaseConfigured } from '@/lib/supabase';
import { useAppStore } from '@/stores/appStore';
import { CustomerShell } from '@/components/layout/CustomerShell';
import { AdminShell } from '@/components/layout/AdminShell';
import { AuthAndOnboardingPage } from '@/pages/AuthAndOnboardingPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { ScanInvoicePage } from '@/pages/ScanInvoicePage';
import { InventoryPage } from '@/pages/InventoryPage';
import { BillingPage } from '@/pages/BillingPage';
import { PurchasesPage } from '@/pages/PurchasesPage';
import { SalesPage } from '@/pages/SalesPage';
import { SuppliersPage } from '@/pages/SuppliersPage';
import { CustomersPage } from '@/pages/CustomersPage';
import { ExpensesPage, ReportsPage } from '@/pages/ExpensesAndReportsPages';
import {
  CustomerSubscriptionPage,
  SettingsPage,
  SyncQueuePage,
} from '@/pages/SettingsPage';
import { AdminDashboardPage } from '@/pages/admin/AdminDashboardPage';
import { AdminUserDetailPage, AdminUsersPage } from '@/pages/admin/AdminUsersPage';
import { AdminBusinessDetailPage, AdminBusinessesPage } from '@/pages/admin/AdminBusinessesPage';
import { AdminSubscriptionsPage } from '@/pages/admin/AdminSubscriptionsPage';
import {
  AdminAdministratorsPage,
  AdminAuditLogsPage,
  AdminPlansPage,
  AdminSettingsPage,
  AdminUsagePage,
} from '@/pages/admin/AdminPlansAndPlatformPages';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1 },
  },
});

function hasSupabaseAuthCallbackParams(search: string, hash: string): boolean {
  const searchParams = new URLSearchParams(search);
  const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const authKeys = [
    'code',
    'token_hash',
    'access_token',
    'refresh_token',
    'error',
    'error_description',
  ];
  return authKeys.some((key) => searchParams.has(key) || hashParams.has(key));
}

function BusinessGate({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const { activeBusinessId, setActiveBusiness } = useAppStore();
  const [checked, setChecked] = useState(false);

  const authCallbackRedirect =
    isSupabaseConfigured() && hasSupabaseAuthCallbackParams(location.search, location.hash);

  useEffect(() => {
    if (authCallbackRedirect) return;
    let active = true;
    async function resolve() {
      if (!activeBusinessId) {
        const firstBiz = await db.businesses.toCollection().first();
        if (firstBiz && active) {
          setActiveBusiness(firstBiz.id, `store-${firstBiz.id.slice(0, 8)}`);
        }
      }
      if (active) setChecked(true);
    }
    void resolve();
    return () => {
      active = false;
    };
  }, [activeBusinessId, setActiveBusiness, authCallbackRedirect]);

  // Preserve Supabase verification query/hash params even if Site URL fallback hits /
  if (authCallbackRedirect) {
    return <Navigate to={`/auth${location.search}${location.hash}`} replace />;
  }

  if (!checked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-600">
        Loading workspace...
      </div>
    );
  }

  if (!activeBusinessId) {
    return <Navigate to="/auth" replace />;
  }

  return <>{children}</>;
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/auth" element={<AuthAndOnboardingPage />} />
          <Route path="/onboarding" element={<AuthAndOnboardingPage />} />

          {/* CUSTOMER APPLICATION */}
          <Route
            element={
              <BusinessGate>
                <CustomerShell />
              </BusinessGate>
            }
          >
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/billing" element={<BillingPage />} />
            <Route path="/scan-invoice" element={<ScanInvoicePage />} />
            <Route path="/inventory" element={<InventoryPage />} />
            <Route path="/purchases" element={<PurchasesPage />} />
            <Route path="/sales" element={<SalesPage />} />
            <Route path="/suppliers" element={<SuppliersPage />} />
            <Route path="/customers" element={<CustomersPage />} />
            <Route path="/expenses" element={<ExpensesPage />} />
            <Route path="/reports" element={<ReportsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/settings/subscription" element={<CustomerSubscriptionPage />} />
            <Route path="/settings/sync" element={<SyncQueuePage />} />
          </Route>

          {/* PROTECTED SUPER ADMIN APPLICATION */}
          <Route path="/admin" element={<AdminShell />}>
            <Route index element={<AdminDashboardPage />} />
            <Route path="users" element={<AdminUsersPage />} />
            <Route path="users/:userId" element={<AdminUserDetailPage />} />
            <Route path="businesses" element={<AdminBusinessesPage />} />
            <Route path="businesses/:businessId" element={<AdminBusinessDetailPage />} />
            <Route path="subscriptions" element={<AdminSubscriptionsPage />} />
            <Route path="plans" element={<AdminPlansPage />} />
            <Route path="usage" element={<AdminUsagePage />} />
            <Route path="analytics" element={<AdminDashboardPage />} />
            <Route path="audit-logs" element={<AdminAuditLogsPage />} />
            <Route path="administrators" element={<AdminAdministratorsPage />} />
            <Route path="settings" element={<AdminSettingsPage />} />
          </Route>

          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </BrowserRouter>
      <Toaster position="top-right" richColors closeButton />
    </QueryClientProvider>
  );
}

export default App;
