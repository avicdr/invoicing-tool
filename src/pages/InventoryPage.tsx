import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import JsBarcode from 'jsbarcode';
import {
  AlertTriangle,
  Barcode,
  Download,
  FileSpreadsheet,
  History,
  PackagePlus,
  Search,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import { db } from '@/db/dexie';
import { useAppStore } from '@/stores/appStore';
import { formatCurrency } from '@/lib/utils';
import { lookupBarcodeLayered } from '@/engines/barcode/barcodeService';
import {
  exportRowsToExcel,
  parseSpreadsheetFile,
  suggestColumnMapping,
  validateInventoryImportRows,
  type ImportValidationError,
  type InventoryImportTargetField,
  type ParsedSpreadsheetPreview,
  type ValidatedInventoryImportRow,
} from '@/services/excelService';
import {
  createOrUpdateLocalProduct,
  importValidatedInventoryRows,
  recordManualStockAdjustment,
} from '@/services/inventoryService';
import type { InventoryBalance, Product, ProductBarcode, StockMovement, StockMovementType } from '@/types/domain';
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from 'sonner';

export function InventoryPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { activeBusinessId, activeStoreId, entitlement } = useAppStore();

  const [products, setProducts] = useState<Product[]>([]);
  const [balances, setBalances] = useState<Map<string, InventoryBalance>>(new Map());
  const [barcodesByProd, setBarcodesByProd] = useState<Map<string, ProductBarcode[]>>(new Map());
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'low_stock' | 'out_of_stock'>(
    (searchParams.get('filter') as 'all' | 'low_stock' | 'out_of_stock') || 'all',
  );
  const [activeTab, setActiveTab] = useState<'catalogue' | 'import' | 'movements'>(
    searchParams.get('tab') === 'import' ? 'import' : 'catalogue',
  );

  // Add/Edit Product Modal
  const [productModalOpen, setProductModalOpen] = useState(searchParams.get('action') === 'new');
  const [lookingUpBarcode, setLookingUpBarcode] = useState(false);
  const [editingProd, setEditingProd] = useState<Partial<Product> & { barcodeInput?: string; openingStock?: number }>({
    name: '',
    base_unit: 'pcs',
    tax_rate: 5,
    purchase_price: 0,
    selling_price: 0,
    reorder_threshold: 5,
    openingStock: 0,
  });

  // Stock Adjustment Modal
  const [adjustTarget, setAdjustTarget] = useState<Product | null>(null);
  const [adjustType, setAdjustType] = useState<StockMovementType>('PHYSICAL_COUNT');
  const [adjustDelta, setAdjustDelta] = useState(0);
  const [adjustNotes, setAdjustNotes] = useState('');

  // Barcode Print Modal
  const [barcodeProduct, setBarcodeProduct] = useState<Product | null>(null);
  const barcodeSvgRef = useRef<SVGSVGElement | null>(null);

  // Movements history
  const [movements, setMovements] = useState<StockMovement[]>([]);

  // Excel Import Wizard
  const [excelPreview, setExcelPreview] = useState<ParsedSpreadsheetPreview | null>(null);
  const [colMapping, setColMapping] = useState<Record<string, InventoryImportTargetField>>({});
  const [validatedImport, setValidatedImport] = useState<{
    validRows: ValidatedInventoryImportRow[];
    errors: ImportValidationError[];
    duplicateCount: number;
  } | null>(null);

  const loadData = useCallback(async () => {
    if (!activeBusinessId) return;
    const [prods, bals, bcs, movs] = await Promise.all([
      db.products.where('business_id').equals(activeBusinessId).filter((p) => p.is_active).toArray(),
      db.inventory_balances.where('business_id').equals(activeBusinessId).toArray(),
      db.product_barcodes.where('business_id').equals(activeBusinessId).toArray(),
      db.stock_movements.where('business_id').equals(activeBusinessId).reverse().sortBy('created_at'),
    ]);

    setProducts(prods.sort((a, b) => a.name.localeCompare(b.name)));
    setBalances(new Map(bals.map((b) => [b.product_id, b])));

    const bcMap = new Map<string, ProductBarcode[]>();
    for (const bc of bcs) {
      const list = bcMap.get(bc.product_id) ?? [];
      list.push(bc);
      bcMap.set(bc.product_id, list);
    }
    setBarcodesByProd(bcMap);
    setMovements(movs.slice(0, 150));
  }, [activeBusinessId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (barcodeProduct && barcodeSvgRef.current) {
      const bcs = barcodesByProd.get(barcodeProduct.id);
      const code = bcs?.[0]?.barcode || barcodeProduct.sku || barcodeProduct.id.slice(0, 12).toUpperCase();
      try {
        JsBarcode(barcodeSvgRef.current, code, {
          format: 'CODE128',
          width: 2,
          height: 55,
          displayValue: true,
        });
      } catch {
        // Ignore invalid barcode characters
      }
    }
  }, [barcodeProduct, barcodesByProd]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      const bal = balances.get(p.id)?.current_stock ?? 0;
      if (filterMode === 'low_stock' && (bal <= 0 || bal > p.reorder_threshold)) return false;
      if (filterMode === 'out_of_stock' && bal > 0) return false;
      if (!q) return true;
      const bcs = barcodesByProd.get(p.id)?.map((b) => b.barcode).join(' ') ?? '';
      return (
        p.name.toLowerCase().includes(q) ||
        (p.sku ?? '').toLowerCase().includes(q) ||
        (p.brand ?? '').toLowerCase().includes(q) ||
        bcs.includes(q)
      );
    });
  }, [products, balances, barcodesByProd, search, filterMode]);

  const parentRef = useRef<HTMLDivElement | null>(null);
  const rowVirtualizer = useVirtualizer({
    count: filteredProducts.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 56,
    overscan: 8,
  });

  async function handleLookupBarcodeName() {
    if (!activeBusinessId) return;
    const code = editingProd.barcodeInput?.trim();
    if (!code) {
      toast.info('Scan or type a barcode first.');
      return;
    }
    setLookingUpBarcode(true);
    try {
      const res = await lookupBarcodeLayered(activeBusinessId, code);
      if (res.foundLocally && res.product) {
        toast.info(`Already in catalog: ${res.product.name}`);
        setEditingProd((prev) => ({
          ...prev,
          name: prev.name || res.product?.name || '',
          brand: prev.brand ?? res.product?.brand ?? null,
          package_size: prev.package_size ?? res.product?.package_size ?? null,
        }));
      } else if (res.publicMeta?.name) {
        setEditingProd((prev) => ({
          ...prev,
          name: res.publicMeta?.name ?? prev.name ?? '',
          brand: res.publicMeta?.brand ?? prev.brand ?? null,
          package_size: res.publicMeta?.package_size ?? prev.package_size ?? null,
        }));
        toast.success(`Detected "${res.publicMeta.name}" via ${res.publicMeta.source.replace(/_/g, ' ')}`);
      } else {
        toast.info('Not found in public barcode DBs — enter the product name manually.');
      }
    } finally {
      setLookingUpBarcode(false);
    }
  }

  async function handleSaveProduct(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBusinessId || !activeStoreId || !editingProd.name?.trim()) return;
    try {
      await createOrUpdateLocalProduct({
        businessId: activeBusinessId,
        storeId: activeStoreId,
        entitlement,
        product: {
          ...editingProd,
          name: editingProd.name.trim(),
        },
        barcode: editingProd.barcodeInput,
        openingStock: editingProd.openingStock,
      });
      toast.success('Product saved to inventory.');
      setProductModalOpen(false);
      setSearchParams({});
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save product');
    }
  }

  async function handleSaveStockAdjustment(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBusinessId || !activeStoreId || !adjustTarget) return;
    try {
      await recordManualStockAdjustment({
        businessId: activeBusinessId,
        storeId: activeStoreId,
        productId: adjustTarget.id,
        entitlement,
        movementType: adjustType,
        quantityDelta: adjustDelta,
        notes: adjustNotes || adjustType,
      });
      toast.success(`Stock updated for ${adjustTarget.name}.`);
      setAdjustTarget(null);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Stock adjustment failed');
    }
  }

  async function handleExcelUpload(file: File) {
    try {
      const parsed = await parseSpreadsheetFile(file);
      const suggested = suggestColumnMapping(parsed.headers);
      setExcelPreview(parsed);
      setColMapping(suggested);
      runImportValidation(parsed, suggested);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to parse spreadsheet');
    }
  }

  function runImportValidation(
    preview: ParsedSpreadsheetPreview,
    mapping: Record<string, InventoryImportTargetField>,
  ) {
    const existingBarcodes = new Set<string>();
    barcodesByProd.forEach((list) => list.forEach((b) => existingBarcodes.add(b.barcode)));
    const existingNames = new Set(products.map((p) => p.normalized_name));
    const res = validateInventoryImportRows(preview.rows, mapping, existingBarcodes, existingNames);
    setValidatedImport(res);
  }

  async function handleCommitImport() {
    if (!activeBusinessId || !activeStoreId || !validatedImport) return;
    try {
      const res = await importValidatedInventoryRows({
        businessId: activeBusinessId,
        storeId: activeStoreId,
        entitlement,
        rows: validatedImport.validRows,
      });
      toast.success(`Imported ${res.importedCount} products successfully!`);
      setExcelPreview(null);
      setValidatedImport(null);
      setActiveTab('catalogue');
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Import failed');
    }
  }

  function handleExportCatalogue() {
    exportRowsToExcel(
      `KhataScan_Inventory_${new Date().toISOString().slice(0, 10)}.xlsx`,
      'Inventory',
      products.map((p) => {
        const bal = balances.get(p.id);
        const bc = barcodesByProd.get(p.id)?.[0]?.barcode ?? '';
        return {
          Name: p.name,
          SKU: p.sku ?? '',
          Barcode: bc,
          Brand: p.brand ?? '',
          'Pack Size': p.package_size ?? '',
          HSN: p.hsn_code ?? '',
          'GST %': p.tax_rate,
          Unit: p.base_unit,
          'Current Stock': bal?.current_stock ?? 0,
          'Weighted Avg Cost': bal?.weighted_avg_cost ?? p.purchase_price,
          'Selling Price': p.selling_price,
          MRP: p.mrp ?? '',
          'Reorder Level': p.reorder_threshold,
        };
      }),
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Inventory & Stock Ledger</h1>
          <p className="text-xs text-slate-500">
            Spreadsheet-speed SKU management, append-only stock movements, and Excel interoperability.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={handleExportCatalogue}>
            <Download className="h-4 w-4" /> Export Excel
          </Button>
          <Button variant="outline" onClick={() => setActiveTab('import')}>
            <FileSpreadsheet className="h-4 w-4" /> Import Excel/CSV
          </Button>
          <Button
            onClick={() => {
              setEditingProd({
                name: '',
                base_unit: 'pcs',
                tax_rate: 5,
                purchase_price: 0,
                selling_price: 0,
                reorder_threshold: 5,
                openingStock: 0,
              });
              setProductModalOpen(true);
            }}
          >
            <PackagePlus className="h-4 w-4" /> Add Product
          </Button>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as typeof activeTab)}>
        <TabsList>
          <TabsTrigger value="catalogue">Catalogue ({products.length})</TabsTrigger>
          <TabsTrigger value="import">Excel Import Wizard</TabsTrigger>
          <TabsTrigger value="movements">Stock Ledger ({movements.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="catalogue" className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="h-4 w-4 absolute left-3 top-3 text-slate-400" />
              <Input
                className="pl-9"
                placeholder="Search by product name, barcode, SKU, or brand..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <SelectNative
              className="sm:w-48"
              value={filterMode}
              onChange={(e) => setFilterMode(e.target.value as typeof filterMode)}
            >
              <option value="all">All Products</option>
              <option value="low_stock">Low Stock Only</option>
              <option value="out_of_stock">Out of Stock</option>
            </SelectNative>
          </div>

          <Card>
            <div className="border-b border-slate-200 bg-slate-50 px-3 py-2 grid grid-cols-12 text-xs font-semibold text-slate-600">
              <div className="col-span-4">Product & Barcode</div>
              <div className="col-span-2 text-right">Stock</div>
              <div className="col-span-2 text-right">Purchase</div>
              <div className="col-span-2 text-right">Selling / MRP</div>
              <div className="col-span-2 text-right">Actions</div>
            </div>

            {filteredProducts.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                No products found. Import an Excel spreadsheet, scan a purchase bill, or add a product manually.
              </div>
            ) : (
              <div ref={parentRef} className="h-[480px] overflow-auto">
                <div
                  style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: 'relative' }}
                >
                  {rowVirtualizer.getVirtualItems().map((vRow) => {
                    const p = filteredProducts[vRow.index];
                    const bal = balances.get(p.id);
                    const stock = bal?.current_stock ?? 0;
                    const bc = barcodesByProd.get(p.id)?.[0]?.barcode;
                    const isLow = stock > 0 && stock <= p.reorder_threshold;
                    const isOut = stock <= 0;

                    return (
                      <div
                        key={p.id}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: '100%',
                          transform: `translateY(${vRow.start}px)`,
                        }}
                        className="px-3 py-2 border-b border-slate-100 grid grid-cols-12 items-center text-xs hover:bg-slate-50"
                      >
                        <div className="col-span-4 pr-2 min-w-0">
                          <div className="font-semibold text-slate-900 truncate">{p.name}</div>
                          <div className="text-[11px] text-slate-500 font-mono truncate">
                            {bc || p.sku || p.base_unit} {p.tax_rate > 0 ? `• GST ${p.tax_rate}%` : ''}
                          </div>
                        </div>
                        <div className="col-span-2 text-right tabular-nums">
                          <Badge variant={isOut ? 'destructive' : isLow ? 'warning' : 'success'}>
                            {stock} {p.base_unit}
                          </Badge>
                        </div>
                        <div className="col-span-2 text-right font-mono tabular-nums text-slate-700">
                          {formatCurrency(bal?.weighted_avg_cost ?? p.purchase_price)}
                        </div>
                        <div className="col-span-2 text-right font-mono tabular-nums">
                          <div className="font-semibold text-slate-900">{formatCurrency(p.selling_price)}</div>
                          {p.mrp && <div className="text-[10px] text-slate-400">MRP {p.mrp}</div>}
                        </div>
                        <div className="col-span-2 flex justify-end gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Adjust stock for ${p.name}`}
                            onClick={() => {
                              setAdjustTarget(p);
                              setAdjustDelta(0);
                              setAdjustNotes('');
                            }}
                          >
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Barcode label for ${p.name}`}
                            onClick={() => setBarcodeProduct(p)}
                          >
                            <Barcode className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="import" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Import Products & Opening Stock from Excel / CSV</CardTitle>
              <CardDescription>
                Processed 100% locally via SheetJS CE with formula injection protection.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <label className="flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 p-6 cursor-pointer hover:border-teal-600">
                <Upload className="h-6 w-6 text-slate-500 mb-2" />
                <span className="text-sm font-semibold">Select .XLSX or .CSV Spreadsheet</span>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleExcelUpload(f);
                  }}
                />
              </label>

              {excelPreview && (
                <div className="space-y-4">
                  <div className="text-sm font-semibold">
                    Column Mapping ({excelPreview.fileName} — {excelPreview.rows.length} rows)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {excelPreview.headers.map((hdr) => (
                      <div key={hdr} className="rounded border p-2 bg-white space-y-1">
                        <div className="text-xs font-mono text-slate-600 truncate">{hdr}</div>
                        <SelectNative
                          className="h-8 text-xs"
                          value={colMapping[hdr] ?? 'ignore'}
                          onChange={(e) => {
                            const next = {
                              ...colMapping,
                              [hdr]: e.target.value as InventoryImportTargetField,
                            };
                            setColMapping(next);
                            runImportValidation(excelPreview, next);
                          }}
                        >
                          <option value="ignore">Ignore Column</option>
                          <option value="name">Product Name *</option>
                          <option value="barcode">Barcode</option>
                          <option value="sku">SKU</option>
                          <option value="brand">Brand</option>
                          <option value="package_size">Package Size</option>
                          <option value="hsn_code">HSN Code</option>
                          <option value="tax_rate">GST %</option>
                          <option value="base_unit">Unit</option>
                          <option value="opening_stock">Opening Stock</option>
                          <option value="purchase_price">Purchase Price</option>
                          <option value="selling_price">Selling Price</option>
                          <option value="mrp">MRP</option>
                          <option value="reorder_threshold">Reorder Level</option>
                        </SelectNative>
                      </div>
                    ))}
                  </div>

                  {validatedImport && (
                    <div className="rounded-md border bg-slate-50 p-3 flex flex-wrap items-center justify-between gap-3">
                      <div className="text-xs space-y-1">
                        <div className="font-bold text-slate-800">
                          Ready to import: {validatedImport.validRows.length} valid row(s)
                        </div>
                        <div className="text-slate-600">
                          Skipped / invalid: {validatedImport.errors.length} (including{' '}
                          {validatedImport.duplicateCount} duplicates)
                        </div>
                      </div>
                      <div className="flex gap-2">
                        {validatedImport.errors.length > 0 && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              exportRowsToExcel(
                                'Import_Errors.xlsx',
                                'Errors',
                                validatedImport.errors.map((err) => ({
                                  Row: err.rowNumber,
                                  Product: err.rawName,
                                  Reason: err.reason,
                                })),
                              )
                            }
                          >
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-600" /> Download Error Report
                          </Button>
                        )}
                        <Button
                          disabled={validatedImport.validRows.length === 0}
                          onClick={handleCommitImport}
                        >
                          Import {validatedImport.validRows.length} Products
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="movements">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <History className="h-4 w-4 text-teal-700" />
                Append-Only Stock Movement Ledger
              </CardTitle>
              <CardDescription>
                Historical stock movements are immutable; corrections use compensating adjustment entries.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-y text-slate-600">
                  <tr>
                    <th className="p-2.5 text-left">Timestamp</th>
                    <th className="p-2.5 text-left">Product</th>
                    <th className="p-2.5 text-left">Movement Type</th>
                    <th className="p-2.5 text-right">Delta</th>
                    <th className="p-2.5 text-right">Balance After</th>
                    <th className="p-2.5 text-left">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.map((m) => {
                    const pName = products.find((p) => p.id === m.product_id)?.name ?? m.product_id;
                    return (
                      <tr key={m.id} className="border-b border-slate-100">
                        <td className="p-2.5 text-slate-500 whitespace-nowrap">
                          {new Date(m.created_at).toLocaleString('en-IN')}
                        </td>
                        <td className="p-2.5 font-medium">{pName}</td>
                        <td className="p-2.5">
                          <Badge variant="secondary">{m.movement_type}</Badge>
                        </td>
                        <td
                          className={`p-2.5 text-right font-mono tabular-nums font-semibold ${
                            m.quantity_delta >= 0 ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {m.quantity_delta >= 0 ? `+${m.quantity_delta}` : m.quantity_delta}
                        </td>
                        <td className="p-2.5 text-right font-mono tabular-nums">{m.balance_after}</td>
                        <td className="p-2.5 text-slate-600">{m.notes ?? '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Add Product Dialog */}
      <Dialog open={productModalOpen} onOpenChange={setProductModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add New Product SKU</DialogTitle>
            <DialogDescription>Create an inventory item with barcode, tax, and opening stock.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveProduct} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1 sm:col-span-2">
                <Label>Product Name *</Label>
                <Input
                  required
                  value={editingProd.name ?? ''}
                  onChange={(e) => setEditingProd({ ...editingProd, name: e.target.value })}
                  placeholder="e.g., Maggi 2-Minute Noodles 70g"
                />
              </div>
              <div className="space-y-1">
                <Label>Barcode (EAN / UPC / Code128)</Label>
                <div className="flex gap-1.5">
                  <Input
                    className="font-mono flex-1"
                    value={editingProd.barcodeInput ?? ''}
                    onChange={(e) => setEditingProd({ ...editingProd, barcodeInput: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleLookupBarcodeName();
                      }
                    }}
                    placeholder="8901058851298"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={lookingUpBarcode}
                    onClick={() => void handleLookupBarcodeName()}
                  >
                    {lookingUpBarcode ? '...' : 'Lookup'}
                  </Button>
                </div>
              </div>
              <div className="space-y-1">
                <Label>Base Inventory Unit</Label>
                <SelectNative
                  value={editingProd.base_unit ?? 'pcs'}
                  onChange={(e) => setEditingProd({ ...editingProd, base_unit: e.target.value })}
                >
                  <option value="pcs">Pieces (pcs)</option>
                  <option value="pkt">Packets (pkt)</option>
                  <option value="btl">Bottles (btl)</option>
                  <option value="kg">Kilograms (kg)</option>
                  <option value="g">Grams (g)</option>
                  <option value="l">Litres (l)</option>
                  <option value="ml">Millilitres (ml)</option>
                </SelectNative>
              </div>
              <div className="space-y-1">
                <Label>Purchase Price (₹)</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={editingProd.purchase_price ?? 0}
                  onChange={(e) =>
                    setEditingProd({ ...editingProd, purchase_price: Number(e.target.value) })
                  }
                />
              </div>
              <div className="space-y-1">
                <Label>Selling Price (₹) *</Label>
                <Input
                  type="number"
                  step="0.01"
                  required
                  value={editingProd.selling_price ?? 0}
                  onChange={(e) =>
                    setEditingProd({ ...editingProd, selling_price: Number(e.target.value) })
                  }
                />
              </div>
              <div className="space-y-1">
                <Label>MRP (₹)</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={editingProd.mrp ?? ''}
                  onChange={(e) =>
                    setEditingProd({
                      ...editingProd,
                      mrp: e.target.value === '' ? null : Number(e.target.value),
                    })
                  }
                />
              </div>
              <div className="space-y-1">
                <Label>GST Rate (%)</Label>
                <Input
                  type="number"
                  step="0.5"
                  value={editingProd.tax_rate ?? 0}
                  onChange={(e) =>
                    setEditingProd({ ...editingProd, tax_rate: Number(e.target.value) })
                  }
                />
              </div>
              <div className="space-y-1">
                <Label>Opening Stock</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={editingProd.openingStock ?? 0}
                  onChange={(e) =>
                    setEditingProd({ ...editingProd, openingStock: Number(e.target.value) })
                  }
                />
              </div>
              <div className="space-y-1">
                <Label>Reorder Alert Level</Label>
                <Input
                  type="number"
                  step="1"
                  value={editingProd.reorder_threshold ?? 5}
                  onChange={(e) =>
                    setEditingProd({ ...editingProd, reorder_threshold: Number(e.target.value) })
                  }
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setProductModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit">Save Product</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Stock Adjustment Dialog */}
      <Dialog open={Boolean(adjustTarget)} onOpenChange={(o) => !o && setAdjustTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record Stock Adjustment — {adjustTarget?.name}</DialogTitle>
            <DialogDescription>
              Creates an immutable compensating movement entry in the stock ledger.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveStockAdjustment} className="space-y-3">
            <div className="space-y-1">
              <Label>Adjustment Reason</Label>
              <SelectNative
                value={adjustType}
                onChange={(e) => setAdjustType(e.target.value as StockMovementType)}
              >
                <option value="PHYSICAL_COUNT">Physical Stock Count Correction</option>
                <option value="MANUAL_ADJUSTMENT">Manual Adjustment</option>
                <option value="DAMAGED">Damaged Stock (-)</option>
                <option value="EXPIRED">Expired Stock (-)</option>
                <option value="WASTAGE">Wastage (-)</option>
              </SelectNative>
            </div>
            <div className="space-y-1">
              <Label>Quantity Delta (use negative e.g. -2 to deduct)</Label>
              <Input
                type="number"
                step="0.01"
                required
                value={adjustDelta}
                onChange={(e) => setAdjustDelta(Number(e.target.value))}
              />
            </div>
            <div className="space-y-1">
              <Label>Notes</Label>
              <Input
                value={adjustNotes}
                onChange={(e) => setAdjustNotes(e.target.value)}
                placeholder="Reason or count reference"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAdjustTarget(null)}>
                Cancel
              </Button>
              <Button type="submit">Post Ledger Entry</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Custom Barcode Print Dialog */}
      <Dialog open={Boolean(barcodeProduct)} onOpenChange={(o) => !o && setBarcodeProduct(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Barcode Label — {barcodeProduct?.name}</DialogTitle>
            <DialogDescription>
              Generated locally via JsBarcode. Selling Price: {formatCurrency(barcodeProduct?.selling_price)}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col items-center justify-center rounded-md border p-4 bg-white">
            <div className="text-sm font-bold text-slate-900 mb-1">{barcodeProduct?.name}</div>
            <svg ref={barcodeSvgRef} />
            <div className="text-xs font-semibold text-slate-700 mt-1">
              Price: {formatCurrency(barcodeProduct?.selling_price)}
              {barcodeProduct?.mrp ? ` | MRP: ₹${barcodeProduct.mrp}` : ''}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBarcodeProduct(null)}>
              Close
            </Button>
            <Button onClick={() => window.print()}>Print Label</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
