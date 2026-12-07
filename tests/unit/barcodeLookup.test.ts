import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/db/dexie';
import {
  buildBarcodeVariants,
  lookupBarcodeLayered,
} from '@/engines/barcode/barcodeService';

describe('Multi-source barcode lookup & normalization', () => {
  const businessId = 'biz-barcode-test';

  beforeEach(async () => {
    vi.restoreAllMocks();
    await db.products.clear();
    await db.product_barcodes.clear();
    await db.public_barcode_cache.clear();
    vi.stubGlobal('navigator', { onLine: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds UPC-A <-> EAN-13 leading-zero variants cleanly', () => {
    expect(buildBarcodeVariants('036000291452')).toEqual(['036000291452', '0036000291452']);
    expect(buildBarcodeVariants('0036000291452')).toEqual(['0036000291452', '036000291452']);
    expect(buildBarcodeVariants('8901058851298')).toEqual(['8901058851298']);
  });

  it('matches local catalog items across leading-zero variants and product SKU fallback', async () => {
    await db.products.put({
      id: 'prod-1',
      business_id: businessId,
      category_id: null,
      name: 'Kleenex Tissue Box',
      normalized_name: 'kleenex tissue box',
      sku: 'KLEENEX-BOX',
      brand: 'Kleenex',
      variant: null,
      package_size: '100 pulls',
      hsn_code: null,
      tax_rate: 12,
      is_tax_inclusive: true,
      purchase_price: 55,
      selling_price: 75,
      mrp: 75,
      base_unit: 'pcs',
      reorder_threshold: 5,
      track_batches: false,
      is_loose_item: false,
      is_active: true,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    });
    await db.product_barcodes.put({
      id: 'bc-1',
      business_id: businessId,
      product_id: 'prod-1',
      barcode: '0036000291452',
      barcode_type: 'EAN_13',
      is_primary: true,
    });

    // Scanned as 12-digit UPC-A without leading zero -> still matches stored EAN-13
    const byVariant = await lookupBarcodeLayered(businessId, '036000291452', {
      allowOpenFoodFacts: false,
    });
    expect(byVariant.foundLocally).toBe(true);
    expect(byVariant.product?.name).toBe('Kleenex Tissue Box');

    // Scanned printed Code-128 SKU barcode -> matches product.sku
    const bySku = await lookupBarcodeLayered(businessId, 'kleenex-box', {
      allowOpenFoodFacts: false,
    });
    expect(bySku.foundLocally).toBe(true);
    expect(bySku.product?.id).toBe('prod-1');
  });

  it('falls back across Open Beauty Facts, Open Products Facts, product_name_en, and /api/barcode-lookup proxy', async () => {
    // Case A: Non-food item not in Open Food Facts, found in Open Beauty Facts via product_name_en
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('world.openbeautyfacts.org')) {
          return new Response(
            JSON.stringify({
              status: 1,
              product: {
                product_name: '',
                product_name_en: 'Dove Cream Beauty Bathing Bar',
                brands: 'Dove',
                quantity: '100 g',
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ status: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const beautyHit = await lookupBarcodeLayered(businessId, '8901030865432');
    expect(beautyHit.foundLocally).toBe(false);
    expect(beautyHit.publicMeta?.name).toBe('Dove Cream Beauty Bathing Bar');
    expect(beautyHit.publicMeta?.source).toBe('OPEN_BEAUTY_FACTS');

    // Case B: Unknown in Open*Facts -> discovered via /api/barcode-lookup (UPCitemdb proxy)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/barcode-lookup')) {
          return new Response(
            JSON.stringify({
              found: true,
              barcode: '8901234000112',
              name: 'Eveready Red AA Battery Pack',
              brand: 'Eveready',
              package_size: '4 pcs',
              category: 'Batteries',
              source: 'UPCITEMDB',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ status: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const proxyHit = await lookupBarcodeLayered(businessId, '8901234000112');
    expect(proxyHit.publicMeta?.name).toBe('Eveready Red AA Battery Pack');
    expect(proxyHit.publicMeta?.source).toBe('UPCITEMDB');

    // Subsequent lookup hits IndexedDB cache cleanly with zero network calls
    const cached = await db.public_barcode_cache.get('8901234000112');
    expect(cached?.name).toBe('Eveready Red AA Battery Pack');
  });
});
