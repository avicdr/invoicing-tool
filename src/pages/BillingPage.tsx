import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  CreditCard,
  FileDown,
  Flashlight,
  IndianRupee,
  PauseCircle,
  Plus,
  Printer,
  QrCode,
  Search,
  Sparkles,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { db } from '@/db/dexie';
import { useAppStore } from '@/stores/appStore';
import { formatCurrency, generateUuid } from '@/lib/utils';
import {
  BarcodeScanDeduplicator,
  buildBarcodeVariants,
  isNativeBarcodeDetectorSupported,
  lookupBarcodeLayered,
  playBarcodeBeep,
  type BarcodeLookupResult,
} from '@/engines/barcode/barcodeService';
import {
  extractProductMetaFromPacketFile,
  GeminiNotConfiguredError,
} from '@/engines/ocr/geminiEngine';
import { calculatePosCartTotals } from '@/engines/finance/financialValidator';
import { createOrUpdateLocalProduct } from '@/services/inventoryService';
import {
  completePosSaleTransaction,
  downloadSaleA4Pdf,
  generateUpiQrDataUrl,
} from '@/services/posService';
import type {
  Business,
  Customer,
  InventoryBalance,
  PaymentMethod,
  Product,
  ProductBarcode,
  Sale,
} from '@/types/domain';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SelectNative } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from 'sonner';

export function BillingPage() {
  const {
    activeBusinessId,
    activeStoreId,
    entitlement,
    draftCarts,
    activeCartId,
    addCartTab,
    switchCartTab,
    updateActiveCart,
    clearActiveCart,
    removeCartTab,
  } = useAppStore();

  const activeCart = useMemo(
    () => draftCarts.find((c) => c.cartId === activeCartId) ?? draftCarts[0],
    [draftCarts, activeCartId],
  );

  const [business, setBusiness] = useState<Business | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [balances, setBalances] = useState<Map<string, InventoryBalance>>(new Map());
  const [barcodes, setBarcodes] = useState<ProductBarcode[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);

  const [searchInput, setSearchInput] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Camera barcode scanner state
  const [camOpen, setCamOpen] = useState(false);
  const [camStreamVersion, setCamStreamVersion] = useState(0);
  const [camTorch, setCamTorch] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const stopScannerLoopRef = useRef<(() => void) | null>(null);
  const dedupRef = useRef(new BarcodeScanDeduplicator(1400));

  // Unknown barcode registration modal
  const [unknownBarcodeData, setUnknownBarcodeData] = useState<BarcodeLookupResult | null>(null);
  const unknownModalOpenRef = useRef(false);
  unknownModalOpenRef.current = Boolean(unknownBarcodeData);
  const lookupBusyRef = useRef(false);
  const [barcodeLookupPending, setBarcodeLookupPending] = useState(false);
  const [readingPacketLabel, setReadingPacketLabel] = useState(false);
  const [regName, setRegName] = useState('');
  const [regBrand, setRegBrand] = useState('');
  const [regSize, setRegSize] = useState('');
  const [regPurchasePrice, setRegPurchasePrice] = useState(0);
  const [regSellingPrice, setRegSellingPrice] = useState(0);
  const [regTaxRate, setRegTaxRate] = useState(5);
  const [regStock, setRegStock] = useState(10);

  // Custom line item modal
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customQty, setCustomQty] = useState(1);
  const [customUnit, setCustomUnit] = useState('pcs');
  const [customPrice, setCustomPrice] = useState(0);
  const [customTax, setCustomTax] = useState(0);

  // Payment & Checkout state
  const [payModalOpen, setPayModalOpen] = useState(false);
  const [primaryMethod, setPrimaryMethod] = useState<PaymentMethod>('CASH');
  const [splitEnabled, setSplitEnabled] = useState(false);
  const [cashAmt, setCashAmt] = useState(0);
  const [upiAmt, setUpiAmt] = useState(0);
  const [cardAmt, setCardAmt] = useState(0);
  const [creditAmt, setCreditAmt] = useState(0);
  const [upiConfirmed, setUpiConfirmed] = useState(false);
  const [upiQrUrl, setUpiQrUrl] = useState<string | null>(null);
  const [completing, setCompleting] = useState(false);

  // Completed Receipt dialog
  const [completedSale, setCompletedSale] = useState<Sale | null>(null);
  const [receiptLayout, setReceiptLayout] = useState<'58mm' | '80mm' | 'A4'>('80mm');

  const loadCatalog = useCallback(async () => {
    if (!activeBusinessId) return;
    const [biz, prods, bals, bcs, custs] = await Promise.all([
      db.businesses.get(activeBusinessId),
      db.products.where('business_id').equals(activeBusinessId).filter((p) => p.is_active).toArray(),
      db.inventory_balances.where('business_id').equals(activeBusinessId).toArray(),
      db.product_barcodes.where('business_id').equals(activeBusinessId).toArray(),
      db.customers.where('business_id').equals(activeBusinessId).toArray(),
    ]);
    if (biz) {
      setBusiness(biz);
      setReceiptLayout(biz.default_receipt_width ?? '80mm');
    }
    setProducts(prods.sort((a, b) => a.name.localeCompare(b.name)));
    setBalances(new Map(bals.map((b) => [b.product_id, b])));
    setBarcodes(bcs);
    setCustomers(custs);
  }, [activeBusinessId]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const totals = useMemo(
    () =>
      calculatePosCartTotals({
        items: activeCart.items.map((i) => ({
          quantity: i.quantity,
          unitPrice: i.unit_price,
          discountAmount: i.discount_amount,
          taxRate: i.tax_rate,
        })),
        billDiscountAmount: activeCart.bill_discount_amount,
        isTaxInclusive: activeCart.is_tax_inclusive,
        autoRoundOff: business?.allow_negative_stock !== undefined ? true : true,
      }),
    [activeCart, business],
  );

  const addProductToCart = useCallback(
    (product: Product, qty = 1) => {
      const stock = balances.get(product.id)?.current_stock ?? null;
      updateActiveCart((cart) => {
        const existingIdx = cart.items.findIndex((i) => i.product_id === product.id);
        if (existingIdx >= 0) {
          const nextItems = [...cart.items];
          nextItems[existingIdx] = {
            ...nextItems[existingIdx],
            quantity: Number((nextItems[existingIdx].quantity + qty).toFixed(3)),
          };
          return { ...cart, items: nextItems };
        }
        return {
          ...cart,
          items: [
            ...cart.items,
            {
              lineId: generateUuid(),
              product_id: product.id,
              item_name: product.name,
              hsn_code: product.hsn_code,
              quantity: qty,
              unit: product.base_unit,
              unit_price: product.selling_price,
              original_price: product.selling_price,
              discount_amount: 0,
              tax_rate: product.tax_rate,
              available_stock: stock,
            },
          ],
        };
      });
    },
    [balances, updateActiveCart],
  );

  const handleBarcodeTrigger = useCallback(
    async (rawCode: string) => {
      if (!activeBusinessId) return;
      const code = rawCode.trim();
      if (!code || lookupBusyRef.current) return;

      lookupBusyRef.current = true;
      setBarcodeLookupPending(true);
      try {
        const result = await lookupBarcodeLayered(activeBusinessId, code);
        if (result.foundLocally && result.product) {
          playBarcodeBeep();
          addProductToCart(result.product, 1);
          toast.success(`Added ${result.product.name}`);
          setSearchInput('');
        } else {
          setUnknownBarcodeData(result);
          setRegName(result.publicMeta?.name ?? '');
          setRegBrand(result.publicMeta?.brand ?? '');
          setRegSize(result.publicMeta?.package_size ?? '');
          setRegPurchasePrice(0);
          setRegSellingPrice(0);
          setRegTaxRate(5);
          setRegStock(10);
        }
      } finally {
        lookupBusyRef.current = false;
        setBarcodeLookupPending(false);
      }
    },
    [activeBusinessId, addProductToCart],
  );

  // Desktop POS keyboard shortcuts (F2 Search, F4 Custom Item, F9 Checkout)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'F4') {
        e.preventDefault();
        setCustomModalOpen(true);
      } else if (e.key === 'F9') {
        e.preventDefault();
        if (activeCart.items.length > 0) openCheckoutModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const stopCameraScanner = useCallback(() => {
    stopScannerLoopRef.current?.();
    stopScannerLoopRef.current = null;
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) t.stop();
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.srcObject = null;
    }
    setCamOpen(false);
    setCamTorch(false);
  }, []);

  useEffect(() => {
    return () => stopCameraScanner();
  }, [stopCameraScanner]);

  // Attach barcode stream only after React mounts <video ref={videoRef} /> when camOpen is true
  useEffect(() => {
    if (!camOpen) return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;

    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    video.muted = true;
    video.playsInline = true;
    void video.play().catch(() => {
      // Safari / mobile browsers may resume on loadedmetadata handler
    });
  }, [camOpen, camStreamVersion]);

  async function startCameraBarcodeScanner() {
    stopScannerLoopRef.current?.();
    stopScannerLoopRef.current = null;
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) t.stop();
      streamRef.current = null;
    }

    setCamOpen(true);
    dedupRef.current.reset();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      setCamStreamVersion((v) => v + 1);

      if (isNativeBarcodeDetectorSupported()) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const DetectorCtor = (window as unknown as { BarcodeDetector: any }).BarcodeDetector;
        const detector = new DetectorCtor({
          formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'],
        });
        let running = true;
        stopScannerLoopRef.current = () => {
          running = false;
        };

        const tick = async () => {
          if (!running) return;
          if (videoRef.current && videoRef.current.readyState >= 2 && !unknownModalOpenRef.current && !lookupBusyRef.current) {
            try {
              const found = await detector.detect(videoRef.current);
              if (found && found.length > 0 && found[0].rawValue) {
                const val = String(found[0].rawValue);
                if (dedupRef.current.shouldAccept(val)) {
                  await handleBarcodeTrigger(val);
                }
              }
            } catch {
              // ignore transient frame read errors
            }
          }
          if (running) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      } else {
        // Cross-browser ZXing fallback reuses already-opened rear camera stream
        const { BrowserMultiFormatReader } = await import('@zxing/browser');
        const reader = new BrowserMultiFormatReader();
        const controls = await reader.decodeFromStream(stream, videoRef.current ?? undefined, (res) => {
          if (res && !unknownModalOpenRef.current && !lookupBusyRef.current) {
            const val = res.getText();
            if (dedupRef.current.shouldAccept(val)) {
              void handleBarcodeTrigger(val);
            }
          }
        });
        stopScannerLoopRef.current = () => controls.stop();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to start barcode camera');
      stopCameraScanner();
    }
  }

  async function toggleScannerTorch() {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      const next = !camTorch;
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setCamTorch(next);
    } catch {
      toast.error('Torch is unavailable on this device.');
    }
  }

  async function handleRegisterUnknownBarcode(e: React.FormEvent) {
    e.preventDefault();
    if (!activeBusinessId || !activeStoreId || !unknownBarcodeData || !regName.trim()) return;
    try {
      const created = await createOrUpdateLocalProduct({
        businessId: activeBusinessId,
        storeId: activeStoreId,
        entitlement,
        product: {
          name: regName.trim(),
          brand: regBrand || null,
          package_size: regSize || null,
          purchase_price: regPurchasePrice,
          selling_price: regSellingPrice,
          tax_rate: regTaxRate,
          base_unit: 'pcs',
        },
        barcode: unknownBarcodeData.barcode,
        openingStock: regStock,
      });
      await loadCatalog();
      addProductToCart(created, 1);
      setUnknownBarcodeData(null);
      toast.success(`Registered & added ${created.name}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to register product');
    }
  }

  async function handleReadUnknownPacketPhoto(file: File | undefined) {
    if (!file) return;
    setReadingPacketLabel(true);
    try {
      const meta = await extractProductMetaFromPacketFile(file);
      if (meta.name) setRegName(meta.name);
      if (meta.brand) setRegBrand(meta.brand);
      if (meta.packageSize) setRegSize(meta.packageSize);
      if (meta.mrp && regSellingPrice === 0) setRegSellingPrice(meta.mrp);
      toast.success(`Detected "${meta.name}" (${meta.totalTokens} tokens)`);
    } catch (err) {
      if (err instanceof GeminiNotConfiguredError) {
        toast.error('Server Gemini OCR is not configured on this deployment.');
      } else {
        toast.error(err instanceof Error ? err.message : 'Unable to read packet label.');
      }
    } finally {
      setReadingPacketLabel(false);
    }
  }

  function openCheckoutModal() {
    setSplitEnabled(false);
    setPrimaryMethod('CASH');
    setCashAmt(totals.grandTotal);
    setUpiAmt(0);
    setCardAmt(0);
    setCreditAmt(0);
    setUpiConfirmed(false);
    setUpiQrUrl(null);
    setPayModalOpen(true);

    if (business?.upi_vpa) {
      void generateUpiQrDataUrl({
        upiVpa: business.upi_vpa,
        merchantName: business.name,
        amount: totals.grandTotal,
        note: `Bill ${activeCart.label}`,
      }).then(setUpiQrUrl);
    }
  }

  async function handleCompleteBill() {
    if (!business || !activeStoreId) return;
    setCompleting(true);
    try {
      const payments = splitEnabled
        ? [
            ...(cashAmt > 0 ? [{ payment_method: 'CASH' as const, amount: cashAmt }] : []),
            ...(upiAmt > 0
              ? [{ payment_method: 'UPI' as const, amount: upiAmt, upi_confirmed_manually: upiConfirmed }]
              : []),
            ...(cardAmt > 0 ? [{ payment_method: 'CARD' as const, amount: cardAmt }] : []),
            ...(creditAmt > 0 ? [{ payment_method: 'CREDIT' as const, amount: creditAmt }] : []),
          ]
        : [
            {
              payment_method: primaryMethod,
              amount: totals.grandTotal,
              upi_confirmed_manually: primaryMethod === 'UPI' ? upiConfirmed : undefined,
            },
          ];

      const sale = await completePosSaleTransaction({
        business,
        storeId: activeStoreId,
        entitlement,
        customerId: activeCart.customer_id,
        customerName: activeCart.customer_name,
        isTaxInclusive: activeCart.is_tax_inclusive,
        billDiscountAmount: activeCart.bill_discount_amount,
        allowNegativeStock: business.allow_negative_stock,
        items: activeCart.items.map((i) => ({
          product_id: i.product_id,
          item_name: i.item_name,
          hsn_code: i.hsn_code,
          quantity: i.quantity,
          unit: i.unit,
          unit_price: i.unit_price,
          original_price: i.original_price,
          discount_amount: i.discount_amount,
          tax_rate: i.tax_rate,
        })),
        payments,
      });

      setPayModalOpen(false);
      clearActiveCart();
      setCompletedSale(sale);
      await loadCatalog();
      toast.success(`Bill ${sale.invoice_number} completed!`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Checkout failed');
    } finally {
      setCompleting(false);
    }
  }

  const filteredQuickProducts = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    if (!q) return products.slice(0, 12);
    return products
      .filter((p) => {
        const bcs = barcodes.filter((b) => b.product_id === p.id).map((b) => b.barcode);
        return (
          p.name.toLowerCase().includes(q) ||
          (p.sku ?? '').toLowerCase().includes(q) ||
          bcs.some((bc) => bc.includes(q))
        );
      })
      .slice(0, 16);
  }, [products, barcodes, searchInput]);

  return (
    <div className="space-y-4">
      {/* Multi-Cart / Held Bills Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 no-print">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {draftCarts.map((c) => (
            <div key={c.cartId} className="flex items-center">
              <Button
                size="sm"
                variant={c.cartId === activeCart.cartId ? 'default' : 'outline'}
                onClick={() => switchCartTab(c.cartId)}
                className="rounded-r-none"
              >
                <PauseCircle className="h-3.5 w-3.5" />
                {c.label} ({c.items.length})
              </Button>
              {draftCarts.length > 1 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => removeCartTab(c.cartId)}
                  className="rounded-l-none border-l-0 px-2"
                  aria-label={`Remove ${c.label}`}
                >
                  <X className="h-3 w-3" />
                </Button>
              )}
            </div>
          ))}
          <Button size="sm" variant="ghost" onClick={() => addCartTab()}>
            <Plus className="h-3.5 w-3.5" /> Hold / New Bill
          </Button>
        </div>

        <div className="hidden sm:flex items-center gap-2 text-[11px] text-slate-500 font-mono">
          <span>[F2] Scan/Search</span>
          <span>•</span>
          <span>[F4] Custom Item</span>
          <span>•</span>
          <span>[F9] Pay</span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start no-print">
        {/* LEFT: Fast Barcode & Product Picker */}
        <div className="lg:col-span-5 space-y-3">
          <Card>
            <CardContent className="pt-4 space-y-3">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const trimmed = searchInput.trim();
                  if (!trimmed) return;
                  const variants = buildBarcodeVariants(trimmed);
                  const upper = trimmed.toUpperCase();
                  const exactMatch =
                    barcodes.find((b) => variants.includes(b.barcode)) ||
                    products.find((p) => p.sku?.trim().toUpperCase() === upper);
                  if (
                    exactMatch ||
                    /^\d{6,14}$/.test(trimmed) ||
                    (filteredQuickProducts.length === 0 && trimmed.length >= 4)
                  ) {
                    void handleBarcodeTrigger(trimmed);
                  } else if (filteredQuickProducts.length === 1) {
                    addProductToCart(filteredQuickProducts[0], 1);
                    setSearchInput('');
                  }
                }}
                className="flex gap-2"
              >
                <div className="relative flex-1">
                  <Search className="h-4 w-4 absolute left-3 top-3 text-slate-400" />
                  <Input
                    ref={searchInputRef}
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Scan USB barcode or search item..."
                    className="pl-9 font-medium"
                    autoFocus
                  />
                </div>
                <Button
                  type="button"
                  variant="amber"
                  onClick={camOpen ? stopCameraScanner : startCameraBarcodeScanner}
                  aria-label="Toggle camera barcode scanner"
                >
                  <Camera className="h-4 w-4" />
                </Button>
              </form>

              {barcodeLookupPending && (
                <div className="text-[11px] font-medium text-teal-700">
                  Looking up barcode across store catalog & public product databases...
                </div>
              )}

              {camOpen && (
                <div className="space-y-2">
                  <div className="relative rounded-md overflow-hidden bg-slate-950 aspect-video">
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      onLoadedMetadata={(e) => {
                        void e.currentTarget.play().catch(() => {});
                      }}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-x-10 inset-y-8 border-2 border-amber-400 rounded pointer-events-none" />
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={toggleScannerTorch}>
                      <Flashlight className="h-3.5 w-3.5" /> {camTorch ? 'Torch Off' : 'Torch'}
                    </Button>
                    <Button size="sm" variant="destructive" onClick={stopCameraScanner}>
                      Stop Scanner
                    </Button>
                  </div>
                </div>
              )}

              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="flex-1"
                  onClick={() => setCustomModalOpen(true)}
                >
                  <Plus className="h-3.5 w-3.5" /> Custom Line Item
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    updateActiveCart((c) => ({ ...c, is_tax_inclusive: !c.is_tax_inclusive }))
                  }
                >
                  GST: {activeCart.is_tax_inclusive ? 'Inclusive' : 'Exclusive'}
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Quick Products</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-2 max-h-[380px] overflow-y-auto">
              {filteredQuickProducts.length === 0 ? (
                <div className="col-span-2 text-xs text-slate-500 py-6 text-center">
                  No matching catalog items. Press Enter with a barcode to register a new SKU.
                </div>
              ) : (
                filteredQuickProducts.map((p) => {
                  const stock = balances.get(p.id)?.current_stock ?? 0;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => addProductToCart(p, 1)}
                      className="rounded-md border border-slate-200 bg-white p-2.5 text-left hover:border-teal-600 hover:bg-teal-50/40 active:scale-[0.98] transition-transform duration-100"
                    >
                      <div className="text-xs font-semibold text-slate-900 truncate">{p.name}</div>
                      <div className="flex items-center justify-between mt-1">
                        <span className="text-xs font-bold font-mono tabular-nums text-teal-800">
                          {formatCurrency(p.selling_price)}
                        </span>
                        <span className="text-[10px] text-slate-500 tabular-nums">
                          {stock} {p.base_unit}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </CardContent>
          </Card>
        </div>

        {/* RIGHT: Active POS Cart & Checkout */}
        <div className="lg:col-span-7 space-y-3">
          <Card>
            <CardHeader className="pb-3 flex flex-row flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">{activeCart.label}</CardTitle>
                <CardDescription>Fast billing — quantities support decimal weights (kg/l)</CardDescription>
              </div>
              <div className="w-56">
                <SelectNative
                  className="h-9 text-xs"
                  value={activeCart.customer_id ?? ''}
                  onChange={(e) => {
                    const c = customers.find((x) => x.id === e.target.value);
                    updateActiveCart((cart) => ({
                      ...cart,
                      customer_id: c?.id ?? null,
                      customer_name: c?.name ?? null,
                    }));
                  }}
                >
                  <option value="">Walk-in Customer</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} (Due: ₹{c.outstanding_balance.toFixed(0)})
                    </option>
                  ))}
                </SelectNative>
              </div>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              {activeCart.items.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500">
                  Cart is empty. Scan a barcode or tap a product on the left to start billing.
                </div>
              ) : (
                <table className="w-full min-w-[540px] text-xs">
                  <thead className="bg-slate-50 border-y text-slate-600">
                    <tr>
                      <th className="p-2.5 text-left min-w-[160px] whitespace-nowrap">Item</th>
                      <th className="p-2.5 text-right min-w-[84px] whitespace-nowrap">Qty</th>
                      <th className="p-2.5 text-right min-w-[92px] whitespace-nowrap">Rate</th>
                      <th className="p-2.5 text-right min-w-[82px] whitespace-nowrap">Disc ₹</th>
                      <th className="p-2.5 text-right min-w-[92px] whitespace-nowrap">Total</th>
                      <th className="p-2.5 w-10" />
                    </tr>
                  </thead>
                  <tbody>
                    {activeCart.items.map((item, idx) => {
                      const bd = totals.lineBreakdowns[idx];
                      return (
                        <tr key={item.lineId} className="border-b border-slate-100">
                          <td className="p-2">
                            <div className="font-semibold text-slate-900">{item.item_name}</div>
                            <div className="text-[10px] text-slate-500">
                              {item.unit} • GST {item.tax_rate}%
                            </div>
                          </td>
                          <td className="p-1.5">
                            <Input
                              type="number"
                              step="0.01"
                              min="0.01"
                              className="h-8 min-w-[72px] px-2 text-right font-mono tabular-nums text-xs no-spinner"
                              value={item.quantity}
                              onChange={(e) => {
                                const q = Math.max(0.01, Number(e.target.value || 0));
                                updateActiveCart((c) => ({
                                  ...c,
                                  items: c.items.map((x) =>
                                    x.lineId === item.lineId ? { ...x, quantity: q } : x,
                                  ),
                                }));
                              }}
                            />
                          </td>
                          <td className="p-1.5">
                            <Input
                              type="number"
                              step="0.01"
                              className="h-8 min-w-[80px] px-2 text-right font-mono tabular-nums text-xs no-spinner"
                              value={item.unit_price}
                              onChange={(e) => {
                                const price = Math.max(0, Number(e.target.value || 0));
                                updateActiveCart((c) => ({
                                  ...c,
                                  items: c.items.map((x) =>
                                    x.lineId === item.lineId ? { ...x, unit_price: price } : x,
                                  ),
                                }));
                              }}
                            />
                          </td>
                          <td className="p-1.5">
                            <Input
                              type="number"
                              step="0.5"
                              min="0"
                              className="h-8 min-w-[70px] px-2 text-right font-mono tabular-nums text-xs no-spinner"
                              value={item.discount_amount}
                              onChange={(e) => {
                                const d = Math.max(0, Number(e.target.value || 0));
                                updateActiveCart((c) => ({
                                  ...c,
                                  items: c.items.map((x) =>
                                    x.lineId === item.lineId ? { ...x, discount_amount: d } : x,
                                  ),
                                }));
                              }}
                            />
                          </td>
                          <td className="p-2 text-right font-mono tabular-nums font-bold">
                            ₹{(bd?.lineTotal ?? 0).toFixed(2)}
                          </td>
                          <td className="p-2 text-center">
                            <button
                              type="button"
                              aria-label={`Remove ${item.item_name}`}
                              onClick={() =>
                                updateActiveCart((c) => ({
                                  ...c,
                                  items: c.items.filter((x) => x.lineId !== item.lineId),
                                }))
                              }
                              className="p-1 text-slate-400 hover:text-red-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>

          {/* Totals & Pay Action */}
          <Card>
            <CardContent className="pt-4 space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs tabular-nums">
                <div>
                  <span className="text-slate-500">Taxable:</span>{' '}
                  <span className="font-mono font-semibold">₹{totals.taxableAmount.toFixed(2)}</span>
                </div>
                <div>
                  <span className="text-slate-500">CGST + SGST:</span>{' '}
                  <span className="font-mono font-semibold">
                    ₹{(totals.cgstAmount + totals.sgstAmount).toFixed(2)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">Round Off:</span>{' '}
                  <span className="font-mono font-semibold">₹{totals.roundOff.toFixed(2)}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-500">Bill Disc ₹</span>
                  <Input
                    type="number"
                    min="0"
                    className="h-7 w-20 text-right font-mono text-xs"
                    value={activeCart.bill_discount_amount}
                    onChange={(e) =>
                      updateActiveCart((c) => ({
                        ...c,
                        bill_discount_amount: Math.max(0, Number(e.target.value || 0)),
                      }))
                    }
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
                <div>
                  <div className="text-xs text-slate-500">Grand Total</div>
                  <div className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                    {formatCurrency(totals.grandTotal)}
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={activeCart.items.length === 0}
                    onClick={clearActiveCart}
                  >
                    Clear
                  </Button>
                  <Button
                    size="touch"
                    variant="amber"
                    disabled={activeCart.items.length === 0}
                    onClick={openCheckoutModal}
                  >
                    <IndianRupee className="h-4 w-4" />
                    Collect Payment [F9]
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* Unknown Barcode Registration Modal */}
      <Dialog
        open={Boolean(unknownBarcodeData)}
        onOpenChange={(o) => !o && setUnknownBarcodeData(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserPlus className="h-5 w-5 text-teal-700" />
              Unknown Barcode Detected
            </DialogTitle>
            <DialogDescription>
              Barcode <span className="font-mono font-bold">{unknownBarcodeData?.barcode}</span> is not in your store catalogue.
              {unknownBarcodeData?.publicMeta
                ? ` Metadata prefilled from ${unknownBarcodeData.publicMeta.source.replace(/_/g, ' ')}. Verify name and set your selling price below.`
                : ' Enter details below or read the packet front with server Gemini AI.'}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRegisterUnknownBarcode} className="space-y-3">
            {!unknownBarcodeData?.publicMeta && (
              <div className="flex items-center justify-between rounded-md border border-teal-200 bg-teal-50/70 px-3 py-2">
                <span className="text-xs text-teal-950 font-medium">
                  Not in public barcode DB? Snap front of packet:
                </span>
                <label className="inline-flex items-center gap-1.5 rounded bg-teal-700 px-2.5 py-1 text-xs font-semibold text-white cursor-pointer hover:bg-teal-800">
                  <Sparkles className="h-3.5 w-3.5" />
                  {readingPacketLabel ? 'Reading...' : 'Auto-Read Packet'}
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="sr-only"
                    disabled={readingPacketLabel}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      void handleReadUnknownPacketPhoto(f);
                    }}
                  />
                </label>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2 space-y-1">
                <Label>Product Name *</Label>
                <Input required value={regName} onChange={(e) => setRegName(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>Brand</Label>
                <Input value={regBrand} onChange={(e) => setRegBrand(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>Pack Size</Label>
                <Input value={regSize} onChange={(e) => setRegSize(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>Purchase Price (₹)</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={regPurchasePrice}
                  onChange={(e) => setRegPurchasePrice(Number(e.target.value))}
                />
              </div>
              <div className="space-y-1">
                <Label>Selling Price (₹) *</Label>
                <Input
                  type="number"
                  step="0.01"
                  required
                  value={regSellingPrice}
                  onChange={(e) => setRegSellingPrice(Number(e.target.value))}
                />
              </div>
              <div className="space-y-1">
                <Label>GST %</Label>
                <Input
                  type="number"
                  step="0.5"
                  value={regTaxRate}
                  onChange={(e) => setRegTaxRate(Number(e.target.value))}
                />
              </div>
              <div className="space-y-1">
                <Label>Opening Stock</Label>
                <Input
                  type="number"
                  step="1"
                  value={regStock}
                  onChange={(e) => setRegStock(Number(e.target.value))}
                />
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setUnknownBarcodeData(null)}>
                Cancel
              </Button>
              <Button type="submit">Save & Add to Bill</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Custom Line Item Modal */}
      <Dialog open={customModalOpen} onOpenChange={setCustomModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Custom / Loose Item</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2 space-y-1">
              <Label>Item Name</Label>
              <Input value={customName} onChange={(e) => setCustomName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>Quantity / Weight</Label>
              <Input
                type="number"
                step="0.01"
                value={customQty}
                onChange={(e) => setCustomQty(Number(e.target.value))}
              />
            </div>
            <div className="space-y-1">
              <Label>Unit</Label>
              <Input value={customUnit} onChange={(e) => setCustomUnit(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>Unit Price (₹)</Label>
              <Input
                type="number"
                step="0.01"
                value={customPrice}
                onChange={(e) => setCustomPrice(Number(e.target.value))}
              />
            </div>
            <div className="space-y-1">
              <Label>GST %</Label>
              <Input
                type="number"
                step="0.5"
                value={customTax}
                onChange={(e) => setCustomTax(Number(e.target.value))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCustomModalOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (!customName.trim()) return;
                updateActiveCart((c) => ({
                  ...c,
                  items: [
                    ...c.items,
                    {
                      lineId: generateUuid(),
                      product_id: null,
                      item_name: customName.trim(),
                      hsn_code: null,
                      quantity: customQty,
                      unit: customUnit,
                      unit_price: customPrice,
                      original_price: customPrice,
                      discount_amount: 0,
                      tax_rate: customTax,
                      available_stock: null,
                    },
                  ],
                }));
                setCustomModalOpen(false);
                setCustomName('');
              }}
            >
              Add to Bill
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Checkout / Payment Recording Modal */}
      <Dialog open={payModalOpen} onOpenChange={setPayModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record Payment — {formatCurrency(totals.grandTotal)}</DialogTitle>
            <DialogDescription>
              Select payment method or split payment. UPI requires explicit manual confirmation after receipt.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <Label>Split Payment Mode</Label>
              <Button
                type="button"
                size="sm"
                variant={splitEnabled ? 'default' : 'outline'}
                onClick={() => setSplitEnabled((v) => !v)}
              >
                {splitEnabled ? 'Split Enabled' : 'Single Payment'}
              </Button>
            </div>

            {!splitEnabled ? (
              <div className="grid grid-cols-2 gap-2">
                {(['CASH', 'UPI', 'CARD', 'CREDIT'] as PaymentMethod[]).map((method) => (
                  <Button
                    key={method}
                    type="button"
                    size="touch"
                    variant={primaryMethod === method ? 'default' : 'outline'}
                    onClick={() => setPrimaryMethod(method)}
                  >
                    {method === 'UPI' && <QrCode className="h-4 w-4" />}
                    {method === 'CARD' && <CreditCard className="h-4 w-4" />}
                    {method === 'CREDIT' ? 'Customer Khata' : method}
                  </Button>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1">
                  <Label>Cash (₹)</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={cashAmt}
                    onChange={(e) => setCashAmt(Number(e.target.value || 0))}
                  />
                </div>
                <div className="space-y-1">
                  <Label>UPI (₹)</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={upiAmt}
                    onChange={(e) => setUpiAmt(Number(e.target.value || 0))}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Card (₹)</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={cardAmt}
                    onChange={(e) => setCardAmt(Number(e.target.value || 0))}
                  />
                </div>
                <div className="space-y-1">
                  <Label>Khata Credit (₹)</Label>
                  <Input
                    type="number"
                    step="0.01"
                    value={creditAmt}
                    onChange={(e) => setCreditAmt(Number(e.target.value || 0))}
                  />
                </div>
              </div>
            )}

            {(primaryMethod === 'UPI' || (splitEnabled && upiAmt > 0)) && (
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-2.5 text-center">
                {upiQrUrl ? (
                  <img src={upiQrUrl} alt="Merchant UPI QR" className="mx-auto w-36 h-36 rounded" />
                ) : (
                  <p className="text-xs text-slate-500">
                    Configure Merchant UPI ID in Settings to display a scannable QR code.
                  </p>
                )}
                <label className="flex items-center justify-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                  <Checkbox
                    checked={upiConfirmed}
                    onCheckedChange={(v) => setUpiConfirmed(Boolean(v))}
                  />
                  <span>I confirm UPI payment has been received in my bank/app</span>
                </label>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setPayModalOpen(false)}>
              Cancel
            </Button>
            <Button size="lg" disabled={completing} onClick={handleCompleteBill}>
              <CheckCircle2 className="h-4 w-4" />
              {completing ? 'Completing...' : 'Complete Bill'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Thermal & A4 Receipt Modal + Print View */}
      <Dialog open={Boolean(completedSale)} onOpenChange={(o) => !o && setCompletedSale(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader className="no-print">
            <DialogTitle>Bill Completed — {completedSale?.invoice_number}</DialogTitle>
            <DialogDescription>
              Select thermal 58mm, 80mm, or A4 print layout or download PDF.
            </DialogDescription>
          </DialogHeader>

          {completedSale && business && (
            <div className="space-y-3">
              <div className="flex gap-2 no-print">
                {(['58mm', '80mm', 'A4'] as const).map((w) => (
                  <Button
                    key={w}
                    size="sm"
                    variant={receiptLayout === w ? 'default' : 'outline'}
                    onClick={() => setReceiptLayout(w)}
                  >
                    {w} Layout
                  </Button>
                ))}
              </div>

              <div
                className={`mx-auto border rounded bg-white p-3 font-mono text-xs text-black ${
                  receiptLayout === '58mm'
                    ? 'max-w-[220px]'
                    : receiptLayout === '80mm'
                      ? 'max-w-[300px]'
                      : 'w-full'
                }`}
              >
                <div className="text-center border-b border-dashed pb-2 mb-2">
                  <div className="font-bold text-sm">{business.name}</div>
                  {business.address && <div className="text-[10px]">{business.address}</div>}
                  {business.gstin && <div className="text-[10px]">GSTIN: {business.gstin}</div>}
                  <div className="text-[10px] mt-1">
                    Bill: {completedSale.invoice_number} |{' '}
                    {new Date(completedSale.sale_date).toLocaleString('en-IN')}
                  </div>
                  <Badge variant="secondary" className="mt-1 text-[9px] no-print">
                    {completedSale.is_synced_to_server ? 'Synced' : 'Local Provisional Receipt'}
                  </Badge>
                </div>

                <div className="space-y-1 border-b border-dashed pb-2 mb-2">
                  {completedSale.items.map((item) => (
                    <div key={item.id} className="flex justify-between gap-2">
                      <span className="truncate">
                        {item.item_name} ({item.quantity}×{item.unit_price})
                      </span>
                      <span className="tabular-nums shrink-0">₹{item.line_total.toFixed(2)}</span>
                    </div>
                  ))}
                </div>

                <div className="space-y-0.5 text-[11px]">
                  <div className="flex justify-between">
                    <span>Taxable</span>
                    <span>₹{completedSale.taxable_amount.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>CGST + SGST</span>
                    <span>
                      ₹{(completedSale.cgst_amount + completedSale.sgst_amount).toFixed(2)}
                    </span>
                  </div>
                  <div className="flex justify-between font-bold text-sm pt-1 border-t">
                    <span>TOTAL</span>
                    <span>₹{completedSale.grand_total.toFixed(2)}</span>
                  </div>
                </div>
              </div>
            </div>
          )}

          <DialogFooter className="no-print">
            {completedSale && business && (
              <Button variant="outline" onClick={() => downloadSaleA4Pdf(completedSale, business)}>
                <FileDown className="h-4 w-4" /> A4 PDF
              </Button>
            )}
            <Button onClick={() => window.print()}>
              <Printer className="h-4 w-4" /> Print Receipt
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
