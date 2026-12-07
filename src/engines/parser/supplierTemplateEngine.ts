import { db } from '@/db/dexie';
import { generateUuid } from '@/lib/utils';
import type { SupplierInvoiceTemplate } from '@/types/domain';
import type { ReconstructedDocumentLayout } from './layoutReconstructor';

/**
 * Finds a saved non-image structural template for a supplier by GSTIN or name.
 */
export async function findSupplierTemplate(
  businessId: string,
  supplierGstin: string | null,
  supplierName: string | null,
): Promise<SupplierInvoiceTemplate | null> {
  if (!supplierGstin && !supplierName) return null;

  const suppliers = await db.suppliers.where('business_id').equals(businessId).toArray();
  const matchedSupplier = suppliers.find(
    (s) =>
      (supplierGstin && s.gstin && s.gstin.toUpperCase() === supplierGstin.toUpperCase()) ||
      (supplierName &&
        s.normalized_name === supplierName.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()),
  );

  if (!matchedSupplier) return null;

  const tpl = await db.supplier_invoice_templates
    .where('[business_id+supplier_id]')
    .equals([businessId, matchedSupplier.id])
    .first();

  return tpl ?? null;
}

/**
 * Learns normalized column positions, header aliases, and tax/unit conventions
 * after a user approves an invoice. Strictly stores ZERO image crops or pixels.
 */
export async function saveLearnedSupplierTemplate(params: {
  businessId: string;
  supplierId: string;
  supplierName: string;
  layout: ReconstructedDocumentLayout;
  taxConvention: 'EXCLUSIVE' | 'INCLUSIVE';
  unitConventions?: Record<string, number>;
}): Promise<SupplierInvoiceTemplate> {
  const { businessId, supplierId, supplierName, layout, taxConvention, unitConventions } = params;

  const existing = await db.supplier_invoice_templates
    .where('[business_id+supplier_id]')
    .equals([businessId, supplierId])
    .first();

  const columnPositions: Record<string, { xMin: number; xMax: number }> = {};
  const headerAliases: Record<string, string[]> = { ...(existing?.header_aliases ?? {}) };
  const pw = Math.max(1, layout.pageWidth);

  for (const col of layout.columns) {
    columnPositions[col.role] = {
      xMin: Number((col.xMin / pw).toFixed(4)),
      xMax: Number((col.xMax / pw).toFixed(4)),
    };
    const prevList = headerAliases[col.role] ?? [];
    if (col.headerText && !prevList.includes(col.headerText.toLowerCase())) {
      headerAliases[col.role] = [...prevList, col.headerText.toLowerCase()];
    }
  }

  const now = new Date().toISOString();
  const record: SupplierInvoiceTemplate = {
    id: existing?.id ?? generateUuid(),
    business_id: businessId,
    supplier_id: supplierId,
    template_name: `${supplierName} Invoice Layout`,
    layout_version: (existing?.layout_version ?? 0) + 1,
    header_aliases: headerAliases,
    column_positions:
      Object.keys(columnPositions).length >= 3
        ? columnPositions
        : (existing?.column_positions ?? {}),
    tax_convention: taxConvention,
    unit_conventions: {
      ...(existing?.unit_conventions ?? {}),
      ...(unitConventions ?? {}),
    },
    usage_count: (existing?.usage_count ?? 0) + 1,
    last_used_at: now,
  };

  await db.supplier_invoice_templates.put(record);
  return record;
}

export async function resetSupplierTemplate(businessId: string, supplierId: string): Promise<void> {
  const existing = await db.supplier_invoice_templates
    .where('[business_id+supplier_id]')
    .equals([businessId, supplierId])
    .first();
  if (existing) {
    await db.supplier_invoice_templates.delete(existing.id);
  }
}
