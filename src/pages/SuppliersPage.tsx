import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, IndianRupee, Plus, RefreshCw, Truck } from 'lucide-react';
import { db } from '@/db/dexie';
import { useAppStore } from '@/stores/appStore';
import { formatCurrency, formatDate } from '@/lib/utils';
import { exportRowsToExcel } from '@/services/excelService';
import {
  recordSupplierPaymentTransaction,
  upsertSupplier,
} from '@/services/operationsService';
import { resetSupplierTemplate } from '@/engines/parser/supplierTemplateEngine';
import type {
  LedgerEntry,
  Product,
  Supplier,
  SupplierInvoiceTemplate,
  SupplierProductMapping,
} from '@/types/domain';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SelectNative } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from 'sonner';

export function SuppliersPage() {
  const { activeBusinessId, entitlement } = useAppStore();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [mappings, setMappings] = useState<SupplierProductMapping[]>([]);
  const [templates, setTemplates] = useState<SupplierInvoiceTemplate[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);

  const [addOpen, setAddOpen] = useState(false);
  const [supName, setSupName] = useState('');
  const [supGstin, setSupGstin] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supTerms, setSupTerms] = useState(15);

  const [payTarget, setPayTarget] = useState<Supplier | null>(null);
  const [payAmount, setPayAmount] = useState(0);
  const [payMethod, setPayMethod] = useState<'CASH' | 'UPI' | 'BANK_TRANSFER' | 'CARD'>('BANK_TRANSFER');
  const [payNotes, setPayNotes] = useState('');
  const [selectedSupplierId, setSelectedSupplierId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!activeBusinessId) return;
    const [sups, maps, tpls, prods, led] = await Promise.all([
      db.suppliers.where('business_id').equals(activeBusinessId).toArray(),
      db.supplier_product_mappings.where('business_id').equals(activeBusinessId).toArray(),
      db.supplier_invoice_templates.where('business_id').equals(activeBusinessId).toArray(),
      db.products.where('business_id').equals(activeBusinessId).toArray(),
      db.ledger_entries
        .where('business_id')
        .equals(activeBusinessId)
        .filter((l) => l.party_type === 'SUPPLIER')
        .reverse()
        .sortBy('created_at'),
    ]);
    setSuppliers(sups.sort((a, b) => a.name.localeCompare(b.name)));
    setMappings(maps);
    setTemplates(tpls);
    setProducts(prods);
    setLedger(led);
  }, [activeBusinessId]);

  useEffect(() => {
    void load();
  }, [load]);

  const cheapestHistoricalByProduct = useMemo(() => {
    const byProd = new Map<string, SupplierProductMapping>();
    for (const m of mappings) {
      if (m.last_purchase_rate === null) continue;
      const cur = byProd.get(m.product_id);
      if (!cur || (cur.last_purchase_rate ?? Infinity) > m.last_purchase_rate) {
        byProd.set(m.product_id, m);
      }
    }
    return [...byProd.entries()].map(([prodId, m]) => ({
      productName: products.find((p) => p.id === prodId)?.name ?? prodId,
      supplierName: suppliers.find((s) => s.id === m.supplier_id)?.name ?? 'Supplier',
      historicalRate: m.last_purchase_rate ?? 0,
      unit: m.default_purchase_unit ?? 'pcs',
      lastPurchasedAt: m.last_purchased_at,
    }));
  }, [mappings, products, suppliers]);

  async function handleSaveSupplier(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBusinessId || !supName.trim()) return;
    try {
      await upsertSupplier({
        businessId: activeBusinessId,
        entitlement,
        supplier: {
          name: supName,
          gstin: supGstin || null,
          phone: supPhone || null,
          payment_terms_days: supTerms,
        },
      });
      toast.success('Supplier added.');
      setAddOpen(false);
      setSupName('');
      setSupGstin('');
      setSupPhone('');
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save supplier');
    }
  }

  async function handleRecordPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBusinessId || !payTarget) return;
    try {
      await recordSupplierPaymentTransaction({
        businessId: activeBusinessId,
        supplierId: payTarget.id,
        entitlement,
        amount: payAmount,
        paymentMethod: payMethod,
        notes: payNotes,
      });
      toast.success('Supplier payment recorded.');
      setPayTarget(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Payment recording failed');
    }
  }

  async function handleResetTemplate(supplierId: string) {
    if (!activeBusinessId) return;
    await resetSupplierTemplate(activeBusinessId, supplierId);
    toast.success('Supplier invoice layout template reset.');
    await load();
  }

  const activeLedger = selectedSupplierId
    ? ledger.filter((l) => l.party_id === selectedSupplierId)
    : ledger.slice(0, 40);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Suppliers & Payables</h1>
          <p className="text-xs text-slate-500">
            Supplier profiles, GSTINs, ledgers, historical price benchmarks, and invoice templates.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() =>
              exportRowsToExcel(
                'KhataScan_Supplier_Balances.xlsx',
                'Suppliers',
                suppliers.map((s) => ({
                  Name: s.name,
                  GSTIN: s.gstin ?? '',
                  Phone: s.phone ?? '',
                  'Terms (Days)': s.payment_terms_days,
                  'Outstanding Payable': s.outstanding_balance,
                })),
              )
            }
          >
            <Download className="h-4 w-4" /> Export Excel
          </Button>
          <Button onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" /> Add Supplier
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Truck className="h-4 w-4 text-teal-700" />
              Supplier Directory ({suppliers.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            {suppliers.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No suppliers yet. Suppliers are auto-created when you approve scanned bills or add manually.
              </div>
            ) : (
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-y text-slate-600">
                  <tr>
                    <th className="p-2.5 text-left">Supplier</th>
                    <th className="p-2.5 text-left">GSTIN / Phone</th>
                    <th className="p-2.5 text-right">Payable</th>
                    <th className="p-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {suppliers.map((sup) => {
                    const hasTpl = templates.some((t) => t.supplier_id === sup.id);
                    return (
                      <tr
                        key={sup.id}
                        className={`border-b border-slate-100 cursor-pointer ${
                          selectedSupplierId === sup.id ? 'bg-teal-50/50' : ''
                        }`}
                        onClick={() => setSelectedSupplierId(sup.id)}
                      >
                        <td className="p-2.5 font-semibold text-slate-900">
                          {sup.name}
                          {hasTpl && (
                            <Badge variant="info" className="ml-2 text-[10px]">
                              Layout Learned
                            </Badge>
                          )}
                        </td>
                        <td className="p-2.5 font-mono text-[11px] text-slate-600">
                          {sup.gstin || sup.phone || '—'}
                        </td>
                        <td className="p-2.5 text-right font-mono tabular-nums font-bold">
                          {formatCurrency(sup.outstanding_balance)}
                        </td>
                        <td className="p-2.5 text-right space-x-1">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPayTarget(sup);
                              setPayAmount(Math.max(0, sup.outstanding_balance));
                            }}
                          >
                            <IndianRupee className="h-3.5 w-3.5" /> Pay
                          </Button>
                          {hasTpl && (
                            <Button
                              size="sm"
                              variant="ghost"
                              title="Reset invoice layout template"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleResetTemplate(sup.id);
                              }}
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Cheapest Historical Supplier</CardTitle>
            <CardDescription>
              Based on past approved invoices (historical rates only, verify current quote before ordering).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {cheapestHistoricalByProduct.length === 0 ? (
              <p className="text-slate-500">Approve purchase invoices to build price comparison history.</p>
            ) : (
              cheapestHistoricalByProduct.slice(0, 10).map((item, idx) => (
                <div key={idx} className="border-b border-slate-100 pb-2 flex justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold truncate">{item.productName}</div>
                    <div className="text-[11px] text-slate-500">
                      {item.supplierName} • {formatDate(item.lastPurchasedAt)}
                    </div>
                  </div>
                  <div className="font-mono font-bold text-teal-800 shrink-0">
                    {formatCurrency(item.historicalRate)}/{item.unit}
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Supplier Ledger</CardTitle>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-y text-slate-600">
              <tr>
                <th className="p-2.5 text-left">Date</th>
                <th className="p-2.5 text-left">Type</th>
                <th className="p-2.5 text-right">Debit (Paid)</th>
                <th className="p-2.5 text-right">Credit (Billed)</th>
                <th className="p-2.5 text-right">Balance</th>
                <th className="p-2.5 text-left">Notes</th>
              </tr>
            </thead>
            <tbody>
              {activeLedger.map((entry) => (
                <tr key={entry.id} className="border-b border-slate-100">
                  <td className="p-2.5 text-slate-500">{formatDate(entry.created_at)}</td>
                  <td className="p-2.5">
                    <Badge variant="secondary">{entry.entry_type}</Badge>
                  </td>
                  <td className="p-2.5 text-right font-mono">{formatCurrency(entry.debit_amount)}</td>
                  <td className="p-2.5 text-right font-mono">{formatCurrency(entry.credit_amount)}</td>
                  <td className="p-2.5 text-right font-mono font-bold">
                    {formatCurrency(entry.balance_after)}
                  </td>
                  <td className="p-2.5 text-slate-600">{entry.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Supplier</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveSupplier} className="space-y-3">
            <div className="space-y-1">
              <Label>Supplier / Distributor Name *</Label>
              <Input required value={supName} onChange={(e) => setSupName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>GSTIN</Label>
              <Input
                className="font-mono uppercase"
                value={supGstin}
                onChange={(e) => setSupGstin(e.target.value.toUpperCase())}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Phone</Label>
                <Input value={supPhone} onChange={(e) => setSupPhone(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>Payment Terms (Days)</Label>
                <Input
                  type="number"
                  value={supTerms}
                  onChange={(e) => setSupTerms(Number(e.target.value))}
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAddOpen(false)}>Cancel</Button>
              <Button type="submit">Save Supplier</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(payTarget)} onOpenChange={(o) => !o && setPayTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record Payment to {payTarget?.name}</DialogTitle>
            <DialogDescription>
              Current balance payable: {formatCurrency(payTarget?.outstanding_balance ?? 0)}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRecordPayment} className="space-y-3">
            <div className="space-y-1">
              <Label>Amount Paid (₹)</Label>
              <Input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={payAmount}
                onChange={(e) => setPayAmount(Number(e.target.value))}
              />
            </div>
            <div className="space-y-1">
              <Label>Method</Label>
              <SelectNative
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value as typeof payMethod)}
              >
                <option value="BANK_TRANSFER">Bank Transfer / NEFT / IMPS</option>
                <option value="UPI">UPI</option>
                <option value="CASH">Cash</option>
                <option value="CARD">Card</option>
              </SelectNative>
            </div>
            <div className="space-y-1">
              <Label>Reference / Notes</Label>
              <Input value={payNotes} onChange={(e) => setPayNotes(e.target.value)} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPayTarget(null)}>Cancel</Button>
              <Button type="submit">Record Payment</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
