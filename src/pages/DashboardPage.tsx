import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  Boxes,
  Camera,
  FileSpreadsheet,
  IndianRupee,
  PackageX,
  ShoppingCart,
  TrendingUp,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useAppStore } from '@/stores/appStore';
import { db } from '@/db/dexie';
import { formatCurrency } from '@/lib/utils';
import {
  computeBusinessAnalytics,
  type BusinessAnalyticsSnapshot,
} from '@/services/operationsService';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';

export function DashboardPage() {
  const { activeBusinessId } = useAppStore();
  const [businessName, setBusinessName] = useState('Store Overview');
  const [snapshot, setSnapshot] = useState<BusinessAnalyticsSnapshot | null>(null);

  useEffect(() => {
    if (!activeBusinessId) return;
    let active = true;
    async function load() {
      const biz = await db.businesses.get(activeBusinessId!);
      const stats = await computeBusinessAnalytics(activeBusinessId!);
      if (active) {
        if (biz) setBusinessName(biz.name);
        setSnapshot(stats);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [activeBusinessId]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
            {businessName}
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Verified real-time metrics from local ledger & synchronized records.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="lg">
            <Link to="/scan-invoice">
              <Camera className="h-4 w-4" />
              Scan Invoice
            </Link>
          </Button>
          <Button asChild size="lg" variant="amber">
            <Link to="/billing">
              <ShoppingCart className="h-4 w-4" />
              New Sale
            </Link>
          </Button>
          <Button asChild size="lg" variant="outline">
            <Link to="/inventory?tab=import">
              <FileSpreadsheet className="h-4 w-4" />
              Import Excel
            </Link>
          </Button>
        </div>
      </div>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Today&apos;s Sales</CardDescription>
            <CardTitle className="text-xl sm:text-2xl tabular-nums">
              {formatCurrency(snapshot?.todaySales ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-slate-500 tabular-nums">
            Cash/Digital collected today: {formatCurrency(snapshot?.cashCollectedToday ?? 0)}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Monthly Sales</CardDescription>
            <CardTitle className="text-xl sm:text-2xl tabular-nums">
              {formatCurrency(snapshot?.monthlySales ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-slate-500 tabular-nums">
            7-day sales: {formatCurrency(snapshot?.weeklySales ?? 0)}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Monthly Gross vs Operating Profit</CardDescription>
            <CardTitle className="text-xl sm:text-2xl tabular-nums text-emerald-700">
              {formatCurrency(snapshot?.monthlyGrossProfit ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-slate-500 tabular-nums">
            Operating profit (after ₹{(snapshot?.monthlyExpenses ?? 0).toFixed(0)} expenses):{' '}
            <span className="font-semibold text-slate-800">
              {formatCurrency(snapshot?.monthlyOperatingProfit ?? 0)}
            </span>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Inventory Valuation (Weighted Avg)</CardDescription>
            <CardTitle className="text-xl sm:text-2xl tabular-nums">
              {formatCurrency(snapshot?.inventoryValuation ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-slate-500">
            {snapshot?.totalProducts ?? 0} active SKUs in catalog
          </CardContent>
        </Card>
      </div>

      {/* Operational Health Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <Link to="/inventory?filter=low_stock" className="block">
          <Card className="hover:border-amber-300 transition-colors h-full">
            <CardContent className="pt-4 flex items-center justify-between">
              <div>
                <div className="text-xs text-slate-500 font-medium">Low Stock SKUs</div>
                <div className="text-xl font-bold tabular-nums text-amber-700">
                  {snapshot?.lowStockProducts ?? 0}
                </div>
              </div>
              <Boxes className="h-5 w-5 text-amber-600" />
            </CardContent>
          </Card>
        </Link>

        <Link to="/inventory?filter=out_of_stock" className="block">
          <Card className="hover:border-red-300 transition-colors h-full">
            <CardContent className="pt-4 flex items-center justify-between">
              <div>
                <div className="text-xs text-slate-500 font-medium">Out of Stock</div>
                <div className="text-xl font-bold tabular-nums text-red-700">
                  {snapshot?.outOfStockProducts ?? 0}
                </div>
              </div>
              <PackageX className="h-5 w-5 text-red-600" />
            </CardContent>
          </Card>
        </Link>

        <Link to="/customers" className="block">
          <Card className="hover:border-teal-300 transition-colors h-full">
            <CardContent className="pt-4 flex items-center justify-between">
              <div>
                <div className="text-xs text-slate-500 font-medium">Customer Khata Due</div>
                <div className="text-xl font-bold tabular-nums text-slate-900">
                  {formatCurrency(snapshot?.customerOutstanding ?? 0)}
                </div>
              </div>
              <IndianRupee className="h-5 w-5 text-teal-700" />
            </CardContent>
          </Card>
        </Link>

        <Link to="/suppliers" className="block">
          <Card className="hover:border-slate-300 transition-colors h-full">
            <CardContent className="pt-4 flex items-center justify-between">
              <div>
                <div className="text-xs text-slate-500 font-medium">Supplier Payables</div>
                <div className="text-xl font-bold tabular-nums text-slate-900">
                  {formatCurrency(snapshot?.supplierOutstanding ?? 0)}
                </div>
              </div>
              <ArrowUpRight className="h-5 w-5 text-slate-600" />
            </CardContent>
          </Card>
        </Link>
      </div>

      {/* Real Data Charts & Rule-Based Intelligence */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-teal-700" />
              Top Selling Products (Verified Sales)
            </CardTitle>
            <CardDescription>
              Revenue and units sold across completed bills
            </CardDescription>
          </CardHeader>
          <CardContent>
            {snapshot && snapshot.bestSellingProducts.length > 0 ? (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={snapshot.bestSellingProducts}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <RechartsTooltip />
                    <Bar dataKey="revenue" fill="#0F766E" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="h-48 flex flex-col items-center justify-center text-center border border-dashed border-slate-200 rounded-md p-6">
                <p className="text-sm font-semibold text-slate-700">No completed sales recorded yet</p>
                <p className="text-xs text-slate-500 mt-1 mb-3">
                  Scan a purchase invoice or import your Excel catalogue, then record your first bill.
                </p>
                <Button asChild size="sm" variant="amber">
                  <Link to="/billing">Open POS Billing</Link>
                </Button>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600" />
              Rule-Based Stock Alerts
            </CardTitle>
            <CardDescription>
              Estimated runway based on historical sales velocity (not guaranteed forecasts)
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            {snapshot && snapshot.expiringSoonBatches > 0 && (
              <div className="rounded-md border border-red-200 bg-red-50 p-2.5 text-red-900 font-medium">
                {snapshot.expiringSoonBatches} batch(es) expiring within 30 days.
              </div>
            )}

            {snapshot && snapshot.stockRunwayInsights.length > 0 ? (
              <div className="space-y-2">
                {snapshot.stockRunwayInsights.map((item) => (
                  <div
                    key={item.name}
                    className="flex items-center justify-between border-b border-slate-100 pb-1.5"
                  >
                    <span className="font-medium text-slate-800 truncate pr-2">{item.name}</span>
                    <Badge variant="warning">~{item.estimatedDaysLeft}d left</Badge>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-slate-500">
                No urgent stock depletion alerts yet. Runway estimates appear once daily sales accumulate.
              </p>
            )}

            {snapshot && snapshot.lowMarginWarnings.length > 0 && (
              <div className="pt-2 border-t border-slate-200 space-y-1">
                <div className="font-semibold text-slate-700">Low Margin Items (&lt; 5%)</div>
                {snapshot.lowMarginWarnings.map((m) => (
                  <div key={m.name} className="flex justify-between text-amber-800">
                    <span className="truncate">{m.name}</span>
                    <span className="tabular-nums font-mono">{m.marginPct}%</span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
