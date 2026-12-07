import { db, type CachedPublicProductMeta, type PublicBarcodeSource } from '@/db/dexie';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';
import type { Product } from '@/types/domain';

export interface BarcodeLookupResult {
  foundLocally: boolean;
  product: Product | null;
  publicMeta: CachedPublicProductMeta | null;
  barcode: string;
  isValidCheckDigit: boolean;
}

/**
 * Generates exact + GS1 leading-zero variants (UPC-A 12-digit <-> EAN-13 13-digit).
 */
export function buildBarcodeVariants(rawBarcode: string): string[] {
  const code = rawBarcode.trim();
  if (!code) return [];
  const variants = [code];
  if (/^\d{12}$/.test(code)) {
    variants.push(`0${code}`);
  }
  if (/^\d{13}$/.test(code) && code.startsWith('0')) {
    variants.push(code.slice(1));
  }
  if (/^\d{14}$/.test(code) && code.startsWith('0')) {
    variants.push(code.slice(1));
  }
  return Array.from(new Set(variants));
}

/**
 * Validates EAN-13, EAN-8, and UPC-A check digits.
 * Code 128 / Code 39 / QR return true as general alphanumeric formats.
 */
export function validateBarcodeCheckDigit(rawBarcode: string): boolean {
  const code = rawBarcode.trim();
  if (!code) return false;
  if (!/^\d+$/.test(code)) {
    return code.length >= 3; // Code 128 / Code 39 / QR
  }
  if (code.length !== 8 && code.length !== 12 && code.length !== 13 && code.length !== 14) {
    return code.length >= 3;
  }

  const digits = code.split('').map(Number);
  const check = digits[digits.length - 1];
  const body = digits.slice(0, -1);

  let sum = 0;
  // Standard GS1 weightings from right to left (3, 1, 3, 1...)
  for (let i = body.length - 1, pos = 0; i >= 0; i--, pos++) {
    sum += body[i] * (pos % 2 === 0 ? 3 : 1);
  }
  const expected = (10 - (sum % 10)) % 10;
  return check === expected;
}

let audioCtx: AudioContext | null = null;

export function playBarcodeBeep(): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(45);
    }
    if (typeof window === 'undefined') return;
    const AudioContextCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) return;
    if (!audioCtx) audioCtx = new AudioContextCtor();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1480, audioCtx.currentTime);
    gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.09);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.09);
  } catch {
    // Ignore audio policy restrictions
  }
}

function extractOpenFactsName(p: Record<string, unknown>): string | null {
  const fields = [
    p.product_name,
    p.product_name_en,
    p.product_name_hi,
    p.generic_name,
    p.generic_name_en,
    p.abbreviated_product_name,
  ];
  for (const val of fields) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  const brand = typeof p.brands === 'string' ? p.brands.split(',')[0]?.trim() : '';
  const category = typeof p.categories === 'string' ? p.categories.split(',')[0]?.trim() : '';
  if (brand && category) return `${brand} ${category}`;
  return null;
}

async function queryOpenFactsBrowser(
  host: string,
  source: PublicBarcodeSource,
  barcode: string,
): Promise<CachedPublicProductMeta | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const fields =
      'product_name,product_name_en,product_name_hi,generic_name,generic_name_en,abbreviated_product_name,brands,quantity,product_quantity,product_quantity_unit,categories';
    const resp = await fetch(
      `https://${host}/api/v2/product/${encodeURIComponent(barcode)}.json?fields=${fields}`,
      { signal: controller.signal },
    );
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      status?: number;
      product?: Record<string, unknown>;
    };
    if (json.status !== 1 || !json.product) return null;

    const resolvedName = extractOpenFactsName(json.product);
    if (!resolvedName) return null;

    const brand =
      typeof json.product.brands === 'string'
        ? json.product.brands.split(',')[0]?.trim() || null
        : null;
    const packageSize =
      typeof json.product.quantity === 'string' && json.product.quantity.trim()
        ? json.product.quantity.trim()
        : json.product.product_quantity && json.product.product_quantity_unit
          ? `${json.product.product_quantity}${json.product.product_quantity_unit}`
          : null;
    const category =
      typeof json.product.categories === 'string'
        ? json.product.categories.split(',')[0]?.trim() || null
        : null;

    return {
      barcode,
      name: resolvedName,
      brand,
      package_size: packageSize,
      category,
      source,
      cached_at: new Date().toISOString(),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function queryServerBarcodeProxy(barcode: string): Promise<CachedPublicProductMeta | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const resp = await fetch(`/api/barcode-lookup?barcode=${encodeURIComponent(barcode)}`, {
      signal: controller.signal,
    });
    const ct = resp.headers.get('content-type') || '';
    if (!resp.ok || !ct.includes('application/json')) return null;

    const json = (await resp.json()) as {
      found?: boolean;
      name?: string;
      brand?: string | null;
      package_size?: string | null;
      category?: string | null;
      source?: PublicBarcodeSource;
    };
    if (!json.found || !json.name?.trim()) return null;

    return {
      barcode,
      name: json.name.trim(),
      brand: json.brand ?? null,
      package_size: json.package_size ?? null,
      category: json.category ?? null,
      source: json.source || 'UPCITEMDB',
      cached_at: new Date().toISOString(),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Layered free product discovery:
 * 1. Current business IndexedDB `product_barcodes` (all GS1 leading-zero variants) + `products.sku`
 * 2. Cloud Supabase catalog lookup if online (handles multi-device unsynced products)
 * 3. Cached public product metadata (`public_barcode_cache`)
 * 4. Parallel Open Food Facts + Open Beauty Facts + Open Products Facts lookup
 * 5. Optional Vercel `/api/barcode-lookup` proxy (covers UPCitemdb + Open Pet Food Facts cleanly)
 */
export async function lookupBarcodeLayered(
  businessId: string,
  rawBarcode: string,
  options?: { allowOpenFoodFacts?: boolean },
): Promise<BarcodeLookupResult> {
  const barcode = rawBarcode.trim();
  const variants = buildBarcodeVariants(barcode);
  const isValidCheckDigit = validateBarcodeCheckDigit(barcode);

  // 1a. Business catalog barcode lookup across GS1 leading-zero variants
  for (const candidate of variants) {
    const bcRow = await db.product_barcodes
      .where('[business_id+barcode]')
      .equals([businessId, candidate])
      .first();

    if (bcRow) {
      const product = await db.products.get(bcRow.product_id);
      if (product && product.is_active) {
        return {
          foundLocally: true,
          product,
          publicMeta: null,
          barcode,
          isValidCheckDigit,
        };
      }
    }
  }

  // 1b. Business catalog SKU fallback (matches printed JsBarcode SKU stickers)
  const upperVariants = new Set(variants.map((v) => v.toUpperCase()));
  const bizProducts = await db.products.where('business_id').equals(businessId).toArray();
  const skuMatch = bizProducts.find(
    (p) =>
      p.is_active &&
      ((p.sku && upperVariants.has(p.sku.trim().toUpperCase())) ||
        upperVariants.has(p.id.slice(0, 12).toUpperCase())),
  );
  if (skuMatch) {
    return {
      foundLocally: true,
      product: skuMatch,
      publicMeta: null,
      barcode,
      isValidCheckDigit,
    };
  }

  // 1c. Cloud catalog lookup when online & Supabase connected
  const client = getSupabaseClient();
  if (
    client &&
    isSupabaseConfigured() &&
    typeof navigator !== 'undefined' &&
    navigator.onLine &&
    variants.length > 0
  ) {
    try {
      const { data: remoteBcs } = await client
        .from('product_barcodes')
        .select('id, business_id, product_id, barcode, barcode_type, is_primary')
        .eq('business_id', businessId)
        .in('barcode', variants)
        .limit(1);

      const matchedBc = remoteBcs?.[0];
      if (matchedBc?.product_id) {
        const { data: remoteProd } = await client
          .from('products')
          .select('*')
          .eq('id', matchedBc.product_id)
          .maybeSingle();

        if (remoteProd && (remoteProd as Product).is_active !== false) {
          const prod = remoteProd as Product;
          await db.products.put(prod);
          await db.product_barcodes.put(matchedBc);
          return {
            foundLocally: true,
            product: prod,
            publicMeta: null,
            barcode,
            isValidCheckDigit,
          };
        }
      }
    } catch {
      // Fall through gracefully when offline or RLS denies
    }
  }

  // 2. Cached public metadata across variants
  for (const candidate of variants) {
    const cachedMeta = await db.public_barcode_cache.get(candidate);
    if (cachedMeta) {
      return {
        foundLocally: false,
        product: null,
        publicMeta: { ...cachedMeta, barcode },
        barcode,
        isValidCheckDigit,
      };
    }
  }

  // 3. Multi-database public API discovery (food, beauty/personal-care, household, UPCitemdb)
  if (
    options?.allowOpenFoodFacts !== false &&
    typeof navigator !== 'undefined' &&
    navigator.onLine &&
    /^\d{6,14}$/.test(barcode)
  ) {
    const browserHosts: Array<[string, PublicBarcodeSource]> = [
      ['world.openfoodfacts.org', 'OPEN_FOOD_FACTS'],
      ['world.openbeautyfacts.org', 'OPEN_BEAUTY_FACTS'],
      ['world.openproductsfacts.org', 'OPEN_PRODUCTS_FACTS'],
    ];

    for (const candidate of variants) {
      const results = await Promise.all(
        browserHosts.map(([host, src]) => queryOpenFactsBrowser(host, src, candidate)),
      );
      const hit = results.find((r): r is CachedPublicProductMeta => r !== null);
      if (hit) {
        await db.public_barcode_cache.put({ ...hit, barcode });
        return {
          foundLocally: false,
          product: null,
          publicMeta: { ...hit, barcode },
          barcode,
          isValidCheckDigit,
        };
      }
    }

    // 4. Free Vercel proxy fallback (UPCitemdb + Open Pet Food Facts without CORS blocks)
    const proxyHit = await queryServerBarcodeProxy(barcode);
    if (proxyHit) {
      await db.public_barcode_cache.put({ ...proxyHit, barcode });
      return {
        foundLocally: false,
        product: null,
        publicMeta: { ...proxyHit, barcode },
        barcode,
        isValidCheckDigit,
      };
    }
  }

  return {
    foundLocally: false,
    product: null,
    publicMeta: null,
    barcode,
    isValidCheckDigit,
  };
}

/**
 * Duplicate-frame suppressor for continuous camera scanning:
 * Blocks identical frame spam within cooldownMs, while allowing intentional re-scans
 * after cooldownMs to increment quantity cleanly.
 */
export class BarcodeScanDeduplicator {
  private lastCode = '';
  private lastAcceptedAt = 0;
  private readonly cooldownMs: number;

  constructor(cooldownMs = 1500) {
    this.cooldownMs = cooldownMs;
  }

  public shouldAccept(code: string, nowMs = Date.now()): boolean {
    const clean = code.trim();
    if (!clean) return false;
    if (clean === this.lastCode && nowMs - this.lastAcceptedAt < this.cooldownMs) {
      return false;
    }
    this.lastCode = clean;
    this.lastAcceptedAt = nowMs;
    return true;
  }

  public reset(): void {
    this.lastCode = '';
    this.lastAcceptedAt = 0;
  }
}

export function isNativeBarcodeDetectorSupported(): boolean {
  return typeof window !== 'undefined' && 'BarcodeDetector' in window;
}
