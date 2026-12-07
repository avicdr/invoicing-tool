import React, { useCallback, useEffect, useState } from 'react';
import { Download, IndianRupee, MessageCircle, Plus, Users } from 'lucide-react';
import { db } from '@/db/dexie';
import { useAppStore } from '@/stores/appStore';
import { formatCurrency, formatDate } from '@/lib/utils';
import { exportRowsToExcel } from '@/services/excelService';
import {
  buildWhatsAppKhataShareUrl,
  recordCustomerPaymentTransaction,
  upsertCustomer,
} from '@/services/operationsService';
import type { Business, Customer, LedgerEntry } from '@/types/domain';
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

export function CustomersPage() {
  const { activeBusinessId, entitlement } = useAppStore();
  const [business, setBusiness] = useState<Business | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [creditLimit, setCreditLimit] = useState(5000);
  const [dueDays, setDueDays] = useState(30);

  const [payTarget, setPayTarget] = useState<Customer | null>(null);
  const [payAmount, setPayAmount] = useState(0);
  const [payMethod, setPayMethod] = useState<'CASH' | 'UPI' | 'CARD'>('CASH');
  const [payNotes, setPayNotes] = useState('');

  const load = useCallback(async () => {
    if (!activeBusinessId) return;
    const [biz, custs, led] = await Promise.all([
      db.businesses.get(activeBusinessId),
      db.customers.where('business_id').equals(activeBusinessId).toArray(),
      db.ledger_entries
        .where('business_id')
        .equals(activeBusinessId)
        .filter((l) => l.party_type === 'CUSTOMER')
        .reverse()
        .sortBy('created_at'),
    ]);
    if (biz) setBusiness(biz);
    setCustomers(custs.sort((a, b) => b.outstanding_balance - a.outstanding_balance));
    setLedger(led);
  }, [activeBusinessId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSaveCustomer(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBusinessId || !custName.trim()) return;
    try {
      await upsertCustomer({
        businessId: activeBusinessId,
        entitlement,
        customer: {
          name: custName,
          phone: custPhone || null,
          credit_limit: creditLimit,
          payment_due_days: dueDays,
        },
      });
      toast.success('Customer saved to Digital Khata.');
      setAddOpen(false);
      setCustName('');
      setCustPhone('');
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save customer');
    }
  }

  async function handleReceivePayment(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBusinessId || !payTarget) return;
    try {
      await recordCustomerPaymentTransaction({
        businessId: activeBusinessId,
        customerId: payTarget.id,
        entitlement,
        amount: payAmount,
        paymentMethod: payMethod,
        notes: payNotes,
      });
      toast.success('Repayment recorded in Khata.');
      setPayTarget(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Payment failed');
    }
  }

  const shownLedger = selectedCustomerId
    ? ledger.filter((l) => l.party_id === selectedCustomerId)
    : ledger.slice(0, 40);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Customers & Digital Khata</h1>
          <p className="text-xs text-slate-500">
            Credit limits, partial repayments, immutable customer statements, and manual WhatsApp reminders.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() =>
              exportRowsToExcel(
                'KhataScan_Customer_Balances.xlsx',
                'Customers',
                customers.map((c) => ({
                  Name: c.name,
                  Phone: c.phone ?? '',
                  'Credit Limit': c.credit_limit,
                  'Outstanding Khata': c.outstanding_balance,
                })),
              )
            }
          >
            <Download className="h-4 w-4" /> Export Excel
          </Button>
          <Button onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" /> Add Customer
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <Users className="h-4 w-4 text-teal-700" />
            Customer Accounts ({customers.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          {customers.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No customers yet. Add a regular customer to enable Khata credit billing and statements.
            </div>
          ) : (
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-y text-slate-600">
                <tr>
                  <th className="p-2.5 text-left">Customer</th>
                  <th className="p-2.5 text-left">Phone</th>
                  <th className="p-2.5 text-right">Credit Limit</th>
                  <th className="p-2.5 text-right">Khata Due</th>
                  <th className="p-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {customers.map((cust) => (
                  <tr
                    key={cust.id}
                    onClick={() => setSelectedCustomerId(cust.id)}
                    className={`border-b border-slate-100 cursor-pointer ${
                      selectedCustomerId === cust.id ? 'bg-teal-50/50' : ''
                    }`}
                  >
                    <td className="p-2.5 font-semibold">{cust.name}</td>
                    <td className="p-2.5 font-mono text-slate-600">{cust.phone ?? '—'}</td>
                    <td className="p-2.5 text-right font-mono tabular-nums">
                      {formatCurrency(cust.credit_limit)}
                    </td>
                    <td className="p-2.5 text-right font-mono tabular-nums font-bold">
                      <Badge variant={cust.outstanding_balance > 0 ? 'warning' : 'success'}>
                        {formatCurrency(cust.outstanding_balance)}
                      </Badge>
                    </td>
                    <td className="p-2.5 text-right space-x-1">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPayTarget(cust);
                          setPayAmount(Math.max(0, cust.outstanding_balance));
                        }}
                      >
                        <IndianRupee className="h-3.5 w-3.5" /> Collect
                      </Button>
                      {cust.outstanding_balance > 0 && (
                        <Button
                          size="sm"
                          variant="ghost"
                          asChild
                          onClick={(e) => e.stopPropagation()}
                        >
                          <a
                            href={buildWhatsAppKhataShareUrl({
                              phone: cust.phone,
                              customerName: cust.name,
                              businessName: business?.name ?? 'Our Store',
                              outstandingBalance: cust.outstanding_balance,
                            })}
                            target="_blank"
                            rel="noreferrer"
                            title="Manually open WhatsApp reminder"
                          >
                            <MessageCircle className="h-3.5 w-3.5 text-emerald-700" />
                          </a>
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

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Customer Khata Statement</CardTitle>
          <CardDescription>
            {selectedCustomerId ? 'Filtered to selected customer' : 'Recent Khata ledger entries'}
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-y text-slate-600">
              <tr>
                <th className="p-2.5 text-left">Date</th>
                <th className="p-2.5 text-left">Entry</th>
                <th className="p-2.5 text-right">Debit (Credit Sale)</th>
                <th className="p-2.5 text-right">Credit (Repaid)</th>
                <th className="p-2.5 text-right">Balance</th>
                <th className="p-2.5 text-left">Notes</th>
              </tr>
            </thead>
            <tbody>
              {shownLedger.map((entry) => (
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
            <DialogTitle>Add Customer to Khata</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveCustomer} className="space-y-3">
            <div className="space-y-1">
              <Label>Customer Name *</Label>
              <Input required value={custName} onChange={(e) => setCustName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>Phone / WhatsApp</Label>
              <Input value={custPhone} onChange={(e) => setCustPhone(e.target.value)} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Credit Limit (₹)</Label>
                <Input
                  type="number"
                  min="0"
                  value={creditLimit}
                  onChange={(e) => setCreditLimit(Number(e.target.value))}
                />
              </div>
              <div className="space-y-1">
                <Label>Payment Due Days</Label>
                <Input
                  type="number"
                  min="0"
                  value={dueDays}
                  onChange={(e) => setDueDays(Number(e.target.value))}
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAddOpen(false)}>Cancel</Button>
              <Button type="submit">Save Customer</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(payTarget)} onOpenChange={(o) => !o && setPayTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Receive Khata Payment — {payTarget?.name}</DialogTitle>
            <DialogDescription>
              Current due: {formatCurrency(payTarget?.outstanding_balance ?? 0)}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleReceivePayment} className="space-y-3">
            <div className="space-y-1">
              <Label>Amount Received (₹)</Label>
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
              <Label>Payment Method</Label>
              <SelectNative
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value as typeof payMethod)}
              >
                <option value="CASH">Cash</option>
                <option value="UPI">UPI</option>
                <option value="CARD">Card</option>
              </SelectNative>
            </div>
            <div className="space-y-1">
              <Label>Notes</Label>
              <Input value={payNotes} onChange={(e) => setPayNotes(e.target.value)} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPayTarget(null)}>Cancel</Button>
              <Button type="submit">Record Repayment</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
