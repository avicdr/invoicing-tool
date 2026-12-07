import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, FileDown, RotateCcw, ShoppingCart } from 'lucide-react';
import { db } from '@/db/dexie';
import { useAppStore } from '@/stores/appStore';
import { formatCurrency, formatDateTime } from '@/lib/utils';
import { exportRowsToExcel } from '@/services/excelService';
import { downloadSaleA4Pdf, processLocalSaleReturn } from '@/services/posService';
import type { Business, Sale } from '@/types/domain';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SelectNative } from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from 'sonner';

export function SalesPage() {
  const { activeBusinessId, activeStoreId, entitlement } = useAppStore();
  const [sales, setSales] = useState<Sale[]>([]);
  const [business, setBusiness] = useState<Business | null>(null);
  const [returnTarget, setReturnTarget] = useState<Sale | null>(null);
  const [returnReason, setReturnReason] = useState('Customer returned item');
  const [refundMethod, setRefundMethod] = useState<'CASH' | 'UPI' | 'CARD' | 'CREDIT_ADJUSTMENT'>('CASH');
  const [returnQtys, setReturnQtys] = useState<Record<string, number>>({});

  const load = useCallback(async () => {
    if (!activeBusinessId) return;
    const [biz, list] = await Promise.all([
      db.businesses.get(activeBusinessId),
      db.sales.where('business_id').equals(activeBusinessId).reverse().sortBy('sale_date'),
    ]);
    if (biz) setBusiness(biz);
    setSales(list);
  }, [activeBusinessId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSubmitReturn(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBusinessId || !activeStoreId || !returnTarget) return;
    try {
      const returnItems = Object.entries(returnQtys)
        .filter(([, q]) => q > 0)
        .map(([saleItemId, quantity]) => ({ saleItemId, quantity, restock: true }));

      const res = await processLocalSaleReturn({
        businessId: activeBusinessId,
        storeId: activeStoreId,
        saleId: returnTarget.id,
        entitlement,
        reason: returnReason,
        refundMethod,
        returnItems,
      });
      toast.success(`Sale return recorded. Refund: ${formatCurrency(res.totalRefund)}`);
      setReturnTarget(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Return failed');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Sales & Receipts</h1>
          <p className="text-xs text-slate-500">
            Distinguishes locally provisional offline bills from server-confirmed invoices.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() =>
              exportRowsToExcel(
                'KhataScan_Sales.xlsx',
                'Sales',
                sales.map((s) => ({
                  'Bill #': s.invoice_number,
                  Date: s.sale_date,
                  Customer: s.customer_name ?? 'Walk-in',
                  Taxable: s.taxable_amount,
                  CGST: s.cgst_amount,
                  SGST: s.sgst_amount,
                  'Grand Total': s.grand_total,
                  Paid: s.paid_amount,
                  Credit: s.credit_amount,
                  Status: s.status,
                })),
              )
            }
          >
            <Download className="h-4 w-4" /> Export Excel
          </Button>
          <Button asChild variant="amber">
            <Link to="/billing">
              <ShoppingCart className="h-4 w-4" /> New Sale
            </Link>
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Completed Bills ({sales.length})</CardTitle>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          {sales.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No sales recorded yet.</div>
          ) : (
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-y text-slate-600">
                <tr>
                  <th className="p-2.5 text-left">Invoice #</th>
                  <th className="p-2.5 text-left">Date</th>
                  <th className="p-2.5 text-left">Customer</th>
                  <th className="p-2.5 text-right">Total</th>
                  <th className="p-2.5 text-center">Payment</th>
                  <th className="p-2.5 text-center">Sync</th>
                  <th className="p-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {sales.map((sale) => (
                  <tr key={sale.id} className="border-b border-slate-100">
                    <td className="p-2.5 font-mono font-semibold">{sale.invoice_number}</td>
                    <td className="p-2.5 text-slate-600">{formatDateTime(sale.sale_date)}</td>
                    <td className="p-2.5">{sale.customer_name ?? 'Walk-in'}</td>
                    <td className="p-2.5 text-right font-mono tabular-nums font-bold">
                      {formatCurrency(sale.grand_total)}
                    </td>
                    <td className="p-2.5 text-center">
                      <Badge
                        variant={
                          sale.payment_status === 'PAID'
                            ? 'success'
                            : sale.payment_status === 'PARTIAL'
                              ? 'warning'
                              : 'destructive'
                        }
                      >
                        {sale.payment_status}
                      </Badge>
                    </td>
                    <td className="p-2.5 text-center">
                      <Badge variant={sale.is_synced_to_server ? 'success' : 'secondary'}>
                        {sale.is_synced_to_server ? 'Confirmed' : 'Local'}
                      </Badge>
                    </td>
                    <td className="p-2.5 text-right space-x-1">
                      {business && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => downloadSaleA4Pdf(sale, business)}
                          aria-label={`Download PDF ${sale.invoice_number}`}
                        >
                          <FileDown className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {sale.status !== 'REVERSED' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setReturnTarget(sale);
                            setReturnQtys({});
                          }}
                          aria-label={`Return ${sale.invoice_number}`}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      <Dialog open={Boolean(returnTarget)} onOpenChange={(o) => !o && setReturnTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Process Sale Return — {returnTarget?.invoice_number}</DialogTitle>
            <DialogDescription>
              Restocks returned items via append-only SALE_RETURN movements.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmitReturn} className="space-y-3">
            <div className="space-y-2 max-h-48 overflow-y-auto">
              {returnTarget?.items.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-2 border-b pb-2 text-xs">
                  <span>
                    {item.item_name} (Sold: {item.quantity})
                  </span>
                  <Input
                    type="number"
                    min="0"
                    max={item.quantity}
                    step="0.01"
                    className="w-24 h-8 text-right font-mono"
                    value={returnQtys[item.id] ?? 0}
                    onChange={(e) =>
                      setReturnQtys((prev) => ({
                        ...prev,
                        [item.id]: Number(e.target.value || 0),
                      }))
                    }
                  />
                </div>
              ))}
            </div>
            <div className="space-y-1">
              <Label>Refund Method</Label>
              <SelectNative
                value={refundMethod}
                onChange={(e) => setRefundMethod(e.target.value as typeof refundMethod)}
              >
                <option value="CASH">Cash Refund</option>
                <option value="UPI">UPI Refund</option>
                <option value="CARD">Card Refund</option>
                <option value="CREDIT_ADJUSTMENT">Adjust Customer Khata</option>
              </SelectNative>
            </div>
            <div className="space-y-1">
              <Label>Return Reason</Label>
              <Input value={returnReason} onChange={(e) => setReturnReason(e.target.value)} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setReturnTarget(null)}>
                Cancel
              </Button>
              <Button type="submit">Confirm Return</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
