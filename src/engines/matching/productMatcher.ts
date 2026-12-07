import Fuse from 'fuse.js';
import {
  extractPackageSize,
  normalizeProductNameText,
} from '@/engines/parser/invoiceFieldExtractor';
import type {
  Product,
  ProductAlias,
  ProductBarcode,
  SupplierProductMapping,
} from '@/types/domain';

export type MatchStrategy =
  | 'EXACT_BARCODE'
  | 'EXACT_SKU'
  | 'SUPPLIER_MAPPING'
  | 'PRODUCT_ALIAS'
  | 'NORMALIZED_EXACT_NAME'
  | 'FUZZY_HIGH_CONFIDENCE'
  | 'AMBIGUOUS_CANDIDATES'
  | 'UNMATCHED';

export interface ProductMatchCandidate {
  product: Product;
  score: number; // 0..1 (1 = exact)
  strategy: MatchStrategy;
  sizeCompatible: boolean;
  reason: string;
}

export interface ProductMatchResult {
  matchedProduct: Product | null;
  confidence: number;
  strategy: MatchStrategy;
  candidates: ProductMatchCandidate[];
  requiresManualReview: boolean;
  blockedReason: string | null;
}

export interface MatchingThresholds {
  autoMatchMinScore: number; // Default 0.84
  suggestMinScore: number; // Default 0.55
}

export const DEFAULT_MATCHING_THRESHOLDS: MatchingThresholds = {
  autoMatchMinScore: 0.84,
  suggestMinScore: 0.55,
};

function parseSizeUnits(sizeStr: string | null | undefined): { value: number; unit: string } | null {
  if (!sizeStr) return null;
  const m = sizeStr.toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(kg|g|ml|l|pcs|pack|pkt)$/);
  if (!m) return null;
  let value = Number(m[1]);
  let unit = m[2];
  if (unit === 'kg') {
    value *= 1000;
    unit = 'g';
  } else if (unit === 'l') {
    value *= 1000;
    unit = 'ml';
  }
  return { value, unit };
}

/**
 * Strictly rejects merging distinct package sizes (e.g. Maggi 70g vs Maggi 280g).
 */
export function arePackageSizesCompatible(
  extractedSize: string | null,
  candidateSize: string | null,
): boolean {
  if (!extractedSize || !candidateSize) return true;
  const a = parseSizeUnits(extractedSize);
  const b = parseSizeUnits(candidateSize);
  if (!a || !b) {
    return extractedSize.toLowerCase() === candidateSize.toLowerCase();
  }
  if (a.unit !== b.unit) return false;
  return Math.abs(a.value - b.value) <= 0.01;
}

export interface ProductMatcherInput {
  extractedName: string;
  barcode?: string | null;
  supplierSku?: string | null;
  packageSize?: string | null;
  supplierId?: string | null;
}

export interface ProductCatalogContext {
  products: Product[];
  barcodes: ProductBarcode[];
  aliases: ProductAlias[];
  supplierMappings: SupplierProductMapping[];
}

export function matchExtractedProduct(
  input: ProductMatcherInput,
  catalog: ProductCatalogContext,
  thresholds: MatchingThresholds = DEFAULT_MATCHING_THRESHOLDS,
): ProductMatchResult {
  const activeProducts = catalog.products.filter((p) => p.is_active);
  const byId = new Map(activeProducts.map((p) => [p.id, p]));
  const extractedNorm = normalizeProductNameText(input.extractedName).toLowerCase();
  const extractedSize = input.packageSize ?? extractPackageSize(input.extractedName);

  // 1. Exact barcode match
  if (input.barcode) {
    const bc = catalog.barcodes.find((b) => b.barcode === input.barcode);
    const prod = bc ? byId.get(bc.product_id) : undefined;
    if (prod) {
      return {
        matchedProduct: prod,
        confidence: 1,
        strategy: 'EXACT_BARCODE',
        candidates: [{ product: prod, score: 1, strategy: 'EXACT_BARCODE', sizeCompatible: true, reason: `Barcode ${input.barcode}` }],
        requiresManualReview: false,
        blockedReason: null,
      };
    }
  }

  // 2. Exact internal SKU match
  if (input.supplierSku) {
    const skuNorm = input.supplierSku.trim().toLowerCase();
    const skuProd = activeProducts.find((p) => p.sku && p.sku.toLowerCase() === skuNorm);
    if (skuProd) {
      return {
        matchedProduct: skuProd,
        confidence: 0.99,
        strategy: 'EXACT_SKU',
        candidates: [{ product: skuProd, score: 0.99, strategy: 'EXACT_SKU', sizeCompatible: true, reason: `SKU ${skuProd.sku}` }],
        requiresManualReview: false,
        blockedReason: null,
      };
    }
  }

  // 3. Previously confirmed supplier SKU / product mapping
  if (input.supplierId) {
    const supMap = catalog.supplierMappings.find(
      (m) =>
        m.supplier_id === input.supplierId &&
        ((input.supplierSku && m.supplier_sku && m.supplier_sku.toLowerCase() === input.supplierSku.toLowerCase()) ||
          m.normalized_supplier_name === extractedNorm),
    );
    const prod = supMap ? byId.get(supMap.product_id) : undefined;
    if (prod) {
      return {
        matchedProduct: prod,
        confidence: 0.97,
        strategy: 'SUPPLIER_MAPPING',
        candidates: [{ product: prod, score: 0.97, strategy: 'SUPPLIER_MAPPING', sizeCompatible: true, reason: 'Confirmed supplier mapping' }],
        requiresManualReview: false,
        blockedReason: null,
      };
    }
  }

  // 4. Previously confirmed product alias
  const aliasMatch = catalog.aliases.find((a) => a.normalized_alias.toLowerCase() === extractedNorm);
  if (aliasMatch) {
    const prod = byId.get(aliasMatch.product_id);
    if (prod && arePackageSizesCompatible(extractedSize, prod.package_size ?? extractPackageSize(prod.name))) {
      return {
        matchedProduct: prod,
        confidence: 0.95,
        strategy: 'PRODUCT_ALIAS',
        candidates: [{ product: prod, score: 0.95, strategy: 'PRODUCT_ALIAS', sizeCompatible: true, reason: 'Confirmed alias' }],
        requiresManualReview: false,
        blockedReason: null,
      };
    }
  }

  // 5. Normalized exact product name (still respecting package size!)
  const exactNormMatch = activeProducts.find((p) => {
    const pNorm = normalizeProductNameText(p.name).toLowerCase();
    const pSize = p.package_size ?? extractPackageSize(p.name);
    return (pNorm === extractedNorm || p.normalized_name.toLowerCase() === extractedNorm) &&
      arePackageSizesCompatible(extractedSize, pSize);
  });

  if (exactNormMatch) {
    return {
      matchedProduct: exactNormMatch,
      confidence: 0.94,
      strategy: 'NORMALIZED_EXACT_NAME',
      candidates: [{ product: exactNormMatch, score: 0.94, strategy: 'NORMALIZED_EXACT_NAME', sizeCompatible: true, reason: 'Exact normalized name & size' }],
      requiresManualReview: false,
      blockedReason: null,
    };
  }

  // 6 & 7. Token overlap + Fuse.js fuzzy matching + brand/variant/package-size verification
  const fuse = new Fuse(activeProducts, {
    keys: [
      { name: 'normalized_name', weight: 0.55 },
      { name: 'name', weight: 0.3 },
      { name: 'brand', weight: 0.15 },
    ],
    includeScore: true,
    threshold: 0.7,
    ignoreLocation: true,
  });

  const extractedTokens = new Set(extractedNorm.split(/\s+/).filter((t) => t.length >= 2));
  const fuseMap = new Map<string, number>();
  for (const res of fuse.search(extractedNorm)) {
    fuseMap.set(res.item.id, 1 - (res.score ?? 1));
  }

  const candidates: ProductMatchCandidate[] = [];
  let sizeRejectedCount = 0;

  for (const prod of activeProducts) {
    const prodCombined = `${prod.brand ?? ''} ${prod.normalized_name}`.toLowerCase().trim();
    const prodTokens = new Set(prodCombined.split(/\s+/).filter((t) => t.length >= 2));
    let overlapCount = 0;
    for (const tok of extractedTokens) {
      if (prodTokens.has(tok)) overlapCount += 1;
    }
    const tokenContain =
      extractedTokens.size > 0 ? overlapCount / Math.min(extractedTokens.size, prodTokens.size) : 0;
    const fuseSim = fuseMap.get(prod.id) ?? 0;
    const sim = Math.max(fuseSim, tokenContain * 0.92);

    if (sim < thresholds.suggestMinScore) continue;
    const pSize = prod.package_size ?? extractPackageSize(prod.name);
    const sizeOk = arePackageSizesCompatible(extractedSize, pSize);
    if (!sizeOk) sizeRejectedCount += 1;

    candidates.push({
      product: prod,
      score: Number(sim.toFixed(3)),
      strategy: sim >= thresholds.autoMatchMinScore && sizeOk ? 'FUZZY_HIGH_CONFIDENCE' : 'AMBIGUOUS_CANDIDATES',
      sizeCompatible: sizeOk,
      reason: sizeOk
        ? `Name & token similarity ${(sim * 100).toFixed(0)}%`
        : `Package size conflict (${extractedSize} vs ${pSize}) — blocked from auto-merge`,
    });
  }
  candidates.sort((a, b) => b.score - a.score);
  const topCandidates = candidates.slice(0, 6);

  const compatibleTop = topCandidates.filter((c) => c.sizeCompatible);
  if (compatibleTop.length === 0) {
    return {
      matchedProduct: null,
      confidence: 0,
      strategy: 'UNMATCHED',
      candidates,
      requiresManualReview: true,
      blockedReason:
        sizeRejectedCount > 0
          ? `Package size conflict detected (${extractedSize}); create new SKU or confirm manually.`
          : null,
    };
  }

  const top = compatibleTop[0];
  const second = compatibleTop[1];
  const isAmbiguous = Boolean(second && top.score - second.score < 0.08);

  if (top.score >= thresholds.autoMatchMinScore && !isAmbiguous) {
    return {
      matchedProduct: top.product,
      confidence: top.score,
      strategy: 'FUZZY_HIGH_CONFIDENCE',
      candidates: compatibleTop,
      requiresManualReview: false,
      blockedReason: null,
    };
  }

  return {
    matchedProduct: null,
    confidence: top.score,
    strategy: 'AMBIGUOUS_CANDIDATES',
    candidates,
    requiresManualReview: true,
    blockedReason: isAmbiguous
      ? 'Multiple close product matches found; confirm manually.'
      : `Match confidence ${(top.score * 100).toFixed(0)}% below auto-match threshold.`,
  };
}
