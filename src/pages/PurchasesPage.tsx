import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Camera, Download, FilePlus } from 'lucide-react';
import { db } from '@/db/dexie';
import { useAppStore } from '@/stores/appStore';
import { formatCurrency, formatDate } from '@/lib/utils';
import { exportRowsToExcel } from '@/services/excelService';
import { createPurchaseOrder } from '@/services/operationsService';
import type { Product, PurchaseInvoice, PurchaseOrder, Supplier } from '@/types/domain';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SelectNative } from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from 'sonner';

export function PurchasesPage() {
  const { activeBusinessId, activeStoreId } = useAppStore();
  const [invoices, setInvoices] = useState<PurchaseInvoice[]>([]);
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [poOpen, setPoOpen] = useState(false);
  const [poSupplierId, setPoSupplierId] = useState('');
  const [poProductId, setPoProductId] = useState('');
  const [poQty, setPoQty] = useState(10);

  const load = useCallback(async () => {
    if (!activeBusinessId) return;
    const [invs, pos, sups, prods] = await Promise.all([
      db.purchase_invoices.where('business_id').equals(activeBusinessId).reverse().sortBy('invoice_date'),
      db.purchase_orders.where('business_id').equals(activeBusinessId).reverse().sortBy('created_at'),
      db.suppliers.where('business_id').equals(activeBusinessId).toArray(),
      db.products.where('business_id').equals(activeBusinessId).toArray(),
    ]);
    setInvoices(invs);
    setOrders(pos);
    setSuppliers(sups);
    setProducts(prods);
  }, [activeBusinessId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreatePo(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBusinessId || !activeStoreId || !poSupplierId || !poProductId) return;
    const sup = suppliers.find((s) => s.id === poSupplierId);
    const prod = products.find((p) => p.id === poProductId);
    if (!sup || !prod) return;

    await createPurchaseOrder({
      businessId: activeBusinessId,
      storeId: activeStoreId,
      supplierId: sup.id,
      supplierName: sup.name,
      expectedDate: null,
      notes: 'Draft reorder PO',
      items: [
        {
          product_id: prod.id,
          item_name: prod.name,
          quantity: poQty,
          unit: prod.base_unit,
          estimated_rate: prod.purchase_price,
          estimated_total: Number((poQty * prod.purchase_price).toFixed(2)),
        },
      ],
    });
    toast.success('Draft purchase order created.');
    setPoOpen(false);
    await load();
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Purchase Invoices & Orders</h1>
          <p className="text-xs text-slate-500">
            Verified purchase entries (zero raw invoice images stored).
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() =>
              exportRowsToExcel(
                'KhataScan_Purchases.xlsx',
                'Purchases',
                invoices.map((i) => ({
                  'Invoice #': i.invoice_number,
                  Date: i.invoice_date,
                  Supplier: i.supplier_name ?? i.supplier_id,
                  Taxable: i.taxable_amount,
                  GST: i.cgst_amount + i.sgst_amount + i.igst_amount,
                  'Grand Total': i.grand_total,
                  Status: i.payment_status,
                })),
              )
            }
          >
            <Download className="h-4 w-4" /> Export Excel
          </Button>
          <Button variant="outline" onClick={() => setPoOpen(true)}>
            <FilePlus className="h-4 w-4" /> Draft PO
          </Button>
          <Button asChild>
            <Link to="/scan-invoice">
              <Camera className="h-4 w-4" /> Scan Invoice
            </Link>
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Approved Purchase Invoices ({invoices.length})</CardTitle>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          {invoices.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No purchase invoices approved yet. Scan a paper bill to automatically stock inventory.
            </div>
          ) : (
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-y text-slate-600">
                <tr>
                  <th className="p-2.5 text-left">Invoice #</th>
                  <th className="p-2.5 text-left">Date</th>
                  <th className="p-2.5 text-left">Supplier</th>
                  <th className="p-2.5 text-right">Grand Total</th>
                  <th className="p-2.5 text-right">Paid</th>
                  <th className="p-2.5 text-center">Payment</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => (
                  <tr key={inv.id} className="border-b border-slate-100">
                    <td className="p-2.5 font-mono font-semibold">{inv.invoice_number}</td>
                    <td className="p-2.5">{formatDate(inv.invoice_date)}</td>
                    <td className="p-2.5">{inv.supplier_name ?? 'Supplier'}</td>
                    <td className="p-2.5 text-right font-mono tabular-nums font-semibold">
                      {formatCurrency(inv.grand_total)}
                    </td>
                    <td className="p-2.5 text-right font-mono tabular-nums">
                      {formatCurrency(inv.amount_paid)}
                    </td>
                    <td className="p-2.5 text-center">
                      <Badge
                        variant={
                          inv.payment_status === 'PAID'
                            ? 'success'
                            : inv.payment_status === 'PARTIAL'
                              ? 'warning'
                              : 'destructive'
                        }
                      >
                        {inv.payment_status}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {orders.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Draft Purchase Orders ({orders.length})</CardTitle>
            <CardDescription>Prepare restock orders for suppliers.</CardDescription>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-y">
                <tr>
                  <th className="p-2.5 text-left">PO #</th>
                  <th className="p-2.5 text-left">Supplier</th>
                  <th className="p-2.5 text-right">Estimated Total</th>
                  <th className="p-2.5 text-center">Status</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((po) => (
                  <tr key={po.id} className="border-b border-slate-100">
                    <td className="p-2.5 font-mono">{po.po_number}</td>
                    <td className="p-2.5">{po.supplier_name}</td>
                    <td className="p-2.5 text-right font-mono">{formatCurrency(po.total_estimated)}</td>
                    <td className="p-2.5 text-center">
                      <Badge variant="secondary">{po.status}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      <Dialog open={poOpen} onOpenChange={setPoOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Draft Purchase Order</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreatePo} className="space-y-3">
            <div className="space-y-1">
              <Label>Supplier</Label>
              <SelectNative required value={poSupplierId} onChange={(e) => setPoSupplierId(e.target.value)}>
                <option value="">Select supplier...</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </SelectNative>
            </div>
            <div className="space-y-1">
              <Label>Product</Label>
              <SelectNative required value={poProductId} onChange={(e) => setPoProductId(e.target.value)}>
                <option value="">Select product...</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </SelectNative>
            </div>
            <div className="space-y-1">
              <Label>Order Quantity</Label>
              <Input type="number" min="1" value={poQty} onChange={(e) => setPoQty(Number(e.target.value))} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPoOpen(false)}>Cancel</Button>
              <Button type="submit">Save Draft PO</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
