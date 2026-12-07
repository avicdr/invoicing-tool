import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, Download, Plus, Wallet } from 'lucide-react';
import { db } from '@/db/dexie';
import { useAppStore } from '@/stores/appStore';
import { formatCurrency, formatDate } from '@/lib/utils';
import { exportRowsToExcel } from '@/services/excelService';
import {
  addExpenseRecord,
  computeBusinessAnalytics,
  type BusinessAnalyticsSnapshot,
} from '@/services/operationsService';
import type { Expense, Sale } from '@/types/domain';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SelectNative } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';

export function ExpensesPage() {
  const { activeBusinessId, activeStoreId, entitlement } = useAppStore();
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [category, setCategory] = useState('Shop Rent');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState(0);
  const [expenseDate, setExpenseDate] = useState(new Date().toISOString().slice(0, 10));
  const [paymentMethod, setPaymentMethod] = useState<Expense['payment_method']>('CASH');

  const load = useCallback(async () => {
    if (!activeBusinessId) return;
    const list = await db.expenses
      .where('business_id')
      .equals(activeBusinessId)
      .reverse()
      .sortBy('expense_date');
    setExpenses(list);
  }, [activeBusinessId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBusinessId || !activeStoreId || amount <= 0) return;
    try {
      await addExpenseRecord({
        businessId: activeBusinessId,
        storeId: activeStoreId,
        entitlement,
        category,
        description: description || category,
        amount,
        expenseDate,
        paymentMethod,
      });
      toast.success('Expense recorded.');
      setDescription('');
      setAmount(0);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to record expense');
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Operating Expenses</h1>
        <p className="text-xs text-slate-500">
          Track rent, electricity, staff wages, and transport to calculate true operating profit.
        </p>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <Wallet className="h-4 w-4 text-teal-700" /> Record Expense
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleAdd} className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end">
            <div className="space-y-1">
              <Label>Category</Label>
              <SelectNative value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="Shop Rent">Shop Rent</option>
                <option value="Electricity & Utilities">Electricity & Utilities</option>
                <option value="Staff Salary">Staff Salary</option>
                <option value="Transport & Freight">Transport & Freight</option>
                <option value="Packaging">Packaging</option>
                <option value="Misc">Miscellaneous</option>
              </SelectNative>
            </div>
            <div className="space-y-1">
              <Label>Description</Label>
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Notes"
              />
            </div>
            <div className="space-y-1">
              <Label>Amount (₹)</Label>
              <Input
                type="number"
                step="0.01"
                min="1"
                required
                value={amount || ''}
                onChange={(e) => setAmount(Number(e.target.value))}
              />
            </div>
            <div className="space-y-1">
              <Label>Date</Label>
              <Input
                type="date"
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
              />
            </div>
            <div className="flex gap-2">
              <SelectNative
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as Expense['payment_method'])}
              >
                <option value="CASH">Cash</option>
                <option value="UPI">UPI</option>
                <option value="BANK_TRANSFER">Bank</option>
                <option value="CARD">Card</option>
              </SelectNative>
              <Button type="submit">
                <Plus className="h-4 w-4" />
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-y text-slate-600">
              <tr>
                <th className="p-2.5 text-left">Date</th>
                <th className="p-2.5 text-left">Category</th>
                <th className="p-2.5 text-left">Description</th>
                <th className="p-2.5 text-left">Method</th>
                <th className="p-2.5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {expenses.map((exp) => (
                <tr key={exp.id} className="border-b border-slate-100">
                  <td className="p-2.5">{formatDate(exp.expense_date)}</td>
                  <td className="p-2.5 font-semibold">{exp.category}</td>
                  <td className="p-2.5 text-slate-600">{exp.description}</td>
                  <td className="p-2.5">
                    <Badge variant="secondary">{exp.payment_method}</Badge>
                  </td>
                  <td className="p-2.5 text-right font-mono font-bold">
                    {formatCurrency(exp.amount)}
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

export function ReportsPage() {
  const { activeBusinessId } = useAppStore();
  const [snapshot, setSnapshot] = useState<BusinessAnalyticsSnapshot | null>(null);
  const [sales, setSales] = useState<Sale[]>([]);

  useEffect(() => {
    if (!activeBusinessId) return;
    void Promise.all([
      computeBusinessAnalytics(activeBusinessId),
      db.sales.where('business_id').equals(activeBusinessId).filter((s) => s.status !== 'REVERSED').toArray(),
    ]).then(([snap, sList]) => {
      setSnapshot(snap);
      setSales(sList);
    });
  }, [activeBusinessId]);

  function exportGstSummary() {
    exportRowsToExcel(
      `KhataScan_GST_Summary_${new Date().toISOString().slice(0, 10)}.xlsx`,
      'GST Summary',
      sales.map((s) => ({
        Invoice: s.invoice_number,
        Date: s.sale_date.slice(0, 10),
        Taxable: s.taxable_amount,
        CGST: s.cgst_amount,
        SGST: s.sgst_amount,
        IGST: s.igst_amount,
        Total: s.grand_total,
      })),
    );
  }

  function exportProfitReport() {
    if (!snapshot) return;
    exportRowsToExcel('KhataScan_Profit_Report.xlsx', 'Profit Report', [
      { Metric: 'Monthly Sales Revenue', Amount: snapshot.monthlySales },
      { Metric: 'Monthly Gross Profit (Sales Taxable - Weighted Avg COGS)', Amount: snapshot.monthlyGrossProfit },
      { Metric: 'Monthly Recorded Expenses', Amount: snapshot.monthlyExpenses },
      { Metric: 'Monthly Operating Profit', Amount: snapshot.monthlyOperatingProfit },
      { Metric: 'Cash/Digital Collected Today', Amount: snapshot.cashCollectedToday },
      { Metric: 'Current Inventory Valuation', Amount: snapshot.inventoryValuation },
    ]);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Business & GST Reports</h1>
          <p className="text-xs text-slate-500">
            Financial metrics strictly separate revenue, gross profit, cash flow, and operating profit.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={exportGstSummary}>
            <Download className="h-4 w-4" /> GST Summary Excel
          </Button>
          <Button onClick={exportProfitReport}>
            <Download className="h-4 w-4" /> Profit Report Excel
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-teal-700" /> Profit & Cash Flow Breakdown
            </CardTitle>
            <CardDescription>Weighted-average inventory costing</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs tabular-nums">
            <div className="flex justify-between">
              <span>Monthly Sales Revenue</span>
              <span className="font-mono font-bold">{formatCurrency(snapshot?.monthlySales)}</span>
            </div>
            <div className="flex justify-between">
              <span>Gross Profit (after COGS)</span>
              <span className="font-mono font-bold text-emerald-700">
                {formatCurrency(snapshot?.monthlyGrossProfit)}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Recorded Operating Expenses</span>
              <span className="font-mono text-red-700">-{formatCurrency(snapshot?.monthlyExpenses)}</span>
            </div>
            <div className="flex justify-between pt-2 border-t font-bold text-sm">
              <span>Estimated Operating Profit</span>
              <span className="font-mono">{formatCurrency(snapshot?.monthlyOperatingProfit)}</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Payment Method Breakdown</CardTitle>
            <CardDescription>Collections across Cash, UPI, Card & Khata Credit</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {snapshot && snapshot.paymentBreakdown.length > 0 ? (
              snapshot.paymentBreakdown.map((p) => (
                <div key={p.method} className="flex justify-between">
                  <Badge variant="secondary">{p.method}</Badge>
                  <span className="font-mono font-bold tabular-nums">{formatCurrency(p.amount)}</span>
                </div>
              ))
            ) : (
              <p className="text-slate-500">No completed sales recorded yet.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Slow-Moving Inventory</CardTitle>
            <CardDescription>Stocked items with no recent sales</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {snapshot && snapshot.slowMovingProducts.length > 0 ? (
              snapshot.slowMovingProducts.map((p) => (
                <div key={p.name} className="flex justify-between">
                  <span className="truncate pr-2">{p.name}</span>
                  <span className="font-mono text-slate-600">{p.currentStock} in stock</span>
                </div>
              ))
            ) : (
              <p className="text-slate-500">No slow-moving alerts detected.</p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
