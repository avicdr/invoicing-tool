interface ServerlessReq {
  method?: string;
  url?: string;
  query?: Record<string, string | string[] | undefined>;
}

interface ServerlessRes {
  setHeader: (name: string, value: string) => void;
  status: (code: number) => { json: (body: unknown) => void };
}

interface LookupHit {
  found: true;
  barcode: string;
  name: string;
  brand: string | null;
  package_size: string | null;
  category: string | null;
  source: string;
}

function buildVariants(raw: string): string[] {
  const code = raw.trim();
  const list = [code];
  if (/^\d{12}$/.test(code)) list.push(`0${code}`);
  if (/^\d{13}$/.test(code) && code.startsWith('0')) list.push(code.slice(1));
  if (/^\d{14}$/.test(code) && code.startsWith('0')) list.push(code.slice(1));
  return Array.from(new Set(list));
}

function pickOpenFactsName(p: Record<string, unknown>): string | null {
  const candidates = [
    p.product_name,
    p.product_name_en,
    p.product_name_hi,
    p.generic_name,
    p.generic_name_en,
    p.abbreviated_product_name,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return c.trim();
    }
  }
  const brand = typeof p.brands === 'string' ? p.brands.split(',')[0]?.trim() : '';
  const cat = typeof p.categories === 'string' ? p.categories.split(',')[0]?.trim() : '';
  if (brand && cat) return `${brand} ${cat}`;
  return null;
}

async function queryOpenFactsHost(
  host: string,
  source: string,
  barcode: string,
  signal: AbortSignal,
): Promise<LookupHit | null> {
  const fields =
    'product_name,product_name_en,product_name_hi,generic_name,generic_name_en,abbreviated_product_name,brands,quantity,product_quantity,product_quantity_unit,categories';
  const res = await fetch(
    `https://${host}/api/v2/product/${encodeURIComponent(barcode)}.json?fields=${fields}`,
    {
      signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'KhataScan-POS/1.0 (https://khatascan-inventory-pos.vercel.app)',
      },
    },
  );
  if (!res.ok) return null;
  const json = (await res.json()) as { status?: number; product?: Record<string, unknown> };
  if (json.status !== 1 || !json.product) return null;

  const name = pickOpenFactsName(json.product);
  if (!name) return null;

  const brand =
    typeof json.product.brands === 'string'
      ? json.product.brands.split(',')[0]?.trim() || null
      : null;
  const qty =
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
    found: true,
    barcode,
    name,
    brand,
    package_size: qty,
    category,
    source,
  };
}

async function queryUpcItemDb(barcode: string, signal: AbortSignal): Promise<LookupHit | null> {
  const res = await fetch(
    `https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(barcode)}`,
    {
      signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'KhataScan-POS/1.0',
      },
    },
  );
  if (!res.ok) return null;
  const json = (await res.json()) as {
    items?: Array<{
      title?: string;
      brand?: string;
      size?: string;
      category?: string;
    }>;
  };
  const item = json.items?.[0];
  if (!item?.title?.trim()) return null;
  return {
    found: true,
    barcode,
    name: item.title.trim(),
    brand: item.brand?.trim() || null,
    package_size: item.size?.trim() || null,
    category: item.category?.split('>')?.pop()?.trim() || null,
    source: 'UPCITEMDB',
  };
}

export default async function handler(req: ServerlessReq, res: ServerlessRes): Promise<void> {
  if (req.method !== 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  let raw = '';
  const qBarcode = req.query?.barcode;
  if (typeof qBarcode === 'string') {
    raw = qBarcode;
  } else if (Array.isArray(qBarcode) && qBarcode[0]) {
    raw = qBarcode[0];
  } else if (req.url) {
    const parsed = new URL(req.url, 'https://khatascan.local');
    raw = parsed.searchParams.get('barcode') ?? '';
  }

  const barcode = raw.trim();
  if (!/^\d{6,14}$/.test(barcode)) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ found: false, barcode });
    return;
  }

  const variants = buildVariants(barcode);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);

  try {
    const hosts: Array<[string, string]> = [
      ['world.openfoodfacts.org', 'OPEN_FOOD_FACTS'],
      ['world.openbeautyfacts.org', 'OPEN_BEAUTY_FACTS'],
      ['world.openproductsfacts.org', 'OPEN_PRODUCTS_FACTS'],
      ['world.openpetfoodfacts.org', 'OPEN_PET_FOOD_FACTS'],
    ];

    for (const candidate of variants) {
      const results = await Promise.allSettled([
        ...hosts.map(([host, src]) => queryOpenFactsHost(host, src, candidate, controller.signal)),
        queryUpcItemDb(candidate, controller.signal),
      ]);

      for (const r of results) {
        if (r.status === 'fulfilled' && r.value) {
          res.setHeader('Cache-Control', 'public, max-age=86400');
          res.status(200).json({ ...r.value, barcode });
          return;
        }
      }
    }

    res.setHeader('Cache-Control', 'public, max-age=300');
    res.status(200).json({ found: false, barcode });
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ found: false, barcode });
  } finally {
    clearTimeout(timer);
  }
}
