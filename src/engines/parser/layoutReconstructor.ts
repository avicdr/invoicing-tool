import type { BoundingBox, OcrLine, OcrWord } from '@/engines/ocr/types';
import type { SupplierInvoiceTemplate } from '@/types/domain';

export type TableColumnRole =
  | 'serial'
  | 'description'
  | 'hsn'
  | 'batch'
  | 'expiry'
  | 'quantity'
  | 'freeQty'
  | 'unit'
  | 'mrp'
  | 'rate'
  | 'discount'
  | 'taxRate'
  | 'taxableValue'
  | 'amount';

export interface DetectedColumnBand {
  role: TableColumnRole;
  xMin: number;
  xMax: number;
  headerText: string;
}

export interface ReconstructedTableRow {
  rowIndex: number;
  bbox: BoundingBox;
  rawText: string;
  cells: Partial<Record<TableColumnRole, { text: string; confidence: number; bbox: BoundingBox }>>;
  unassignedTokens: OcrWord[];
  rowConfidence: number;
  isNegativeQuantity: boolean;
}

export interface ReconstructedDocumentLayout {
  pageWidth: number;
  pageHeight: number;
  headerLines: OcrLine[];
  tableHeaderLine: OcrLine | null;
  tableBbox: BoundingBox | null;
  columns: DetectedColumnBand[];
  rows: ReconstructedTableRow[];
  footerLines: OcrLine[];
  usedSupplierTemplate: boolean;
}

const HEADER_ALIASES: Record<TableColumnRole, string[]> = {
  serial: ['sn', 's.no', 'sr', 'sr.no', 'sno', 'sl', 'sl.no', '#'],
  description: [
    'item',
    'description',
    'particulars',
    'product',
    'material',
    'goods',
    'item name',
    'product name',
    'desc',
  ],
  hsn: ['hsn', 'hsn/sac', 'sac', 'hsn code'],
  batch: ['batch', 'batch no', 'lot'],
  expiry: ['exp', 'expiry', 'exp date'],
  quantity: ['qty', 'quantity', 'nos', 'units', 'pcs', 'qnty', 'billed'],
  freeQty: ['free', 'sch', 'scheme', 'bonus'],
  unit: ['unit', 'uom', 'pack'],
  mrp: ['mrp', 'm.r.p'],
  rate: ['rate', 'price', 'ptr', 'unit price', 'purchase rate', 'pur rate', 'pts'],
  discount: ['disc', 'discount', 'disc%', 'dis'],
  taxRate: ['gst', 'gst%', 'tax', 'tax%', 'cgst', 'sgst', 'igst'],
  taxableValue: ['taxable', 'taxable value', 'taxable val', 'assessable'],
  amount: ['amount', 'amt', 'value', 'net', 'net amt', 'total', 'line total'],
};

const FOOTER_KEYWORDS = [
  'sub total',
  'subtotal',
  'total qty',
  'grand total',
  'net payable',
  'net amount',
  'amount payable',
  'round off',
  'rounding',
  'cgst',
  'sgst',
  'igst',
  'cess',
  'freight',
  'transport',
  'delivery charges',
  'packing charges',
  'total gst',
  'tax summary',
  'invoice total',
  'bill total',
  'terms & conditions',
  'authorised signatory',
  'authorized signatory',
  'bank details',
];

function mergeBbox(boxes: BoundingBox[]): BoundingBox {
  if (boxes.length === 0) return { x0: 0, y0: 0, x1: 0, y1: 0 };
  return {
    x0: Math.min(...boxes.map((b) => b.x0)),
    y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)),
    y1: Math.max(...boxes.map((b) => b.y1)),
  };
}

/**
 * Rebuilds geometric horizontal text lines from raw word bounding boxes
 * when OCR engines fragment wide table lines into separate blocks.
 */
export function clusterWordsIntoLines(words: OcrWord[]): OcrLine[] {
  if (words.length === 0) return [];
  const sorted = [...words].sort((a, b) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0);
  const clusters: OcrWord[][] = [];

  for (const w of sorted) {
    const h = Math.max(4, w.bbox.y1 - w.bbox.y0);
    const cy = (w.bbox.y0 + w.bbox.y1) / 2;

    let matched: OcrWord[] | null = null;
    for (let i = clusters.length - 1; i >= Math.max(0, clusters.length - 6); i--) {
      const grp = clusters[i];
      const ref = grp[0];
      const refH = Math.max(4, ref.bbox.y1 - ref.bbox.y0);
      const refCy =
        grp.reduce((acc, item) => acc + (item.bbox.y0 + item.bbox.y1) / 2, 0) / grp.length;
      if (Math.abs(cy - refCy) <= Math.max(h, refH) * 0.55) {
        matched = grp;
        break;
      }
    }
    if (matched) {
      matched.push(w);
    } else {
      clusters.push([w]);
    }
  }

  return clusters
    .map((grp) => {
      const ordered = [...grp].sort((a, b) => a.bbox.x0 - b.bbox.x0);
      const avgConf = ordered.reduce((s, w) => s + w.confidence, 0) / ordered.length;
      return {
        text: ordered.map((w) => w.text).join(' '),
        confidence: Number(avgConf.toFixed(1)),
        bbox: mergeBbox(ordered.map((w) => w.bbox)),
        words: ordered,
      };
    })
    .sort((a, b) => a.bbox.y0 - b.bbox.y0);
}

function matchHeaderTokenToRole(tokenText: string, exactOnly = false): TableColumnRole | null {
  const clean = tokenText.toLowerCase().replace(/[^a-z0-9%.]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  for (const [role, aliases] of Object.entries(HEADER_ALIASES) as Array<[TableColumnRole, string[]]>) {
    for (const alias of aliases) {
      if (clean === alias) {
        return role;
      }
      if (!exactOnly && (clean.startsWith(alias + ' ') || clean.endsWith(' ' + alias))) {
        return role;
      }
    }
  }
  return null;
}

function isHeaderCandidateLine(line: OcrLine): { score: number; matchedRoles: Set<TableColumnRole> } {
  const matchedRoles = new Set<TableColumnRole>();
  const words = line.words;
  for (let i = 0; i < words.length; i++) {
    const single = matchHeaderTokenToRole(words[i].text, true);
    if (single) matchedRoles.add(single);
    if (i + 1 < words.length) {
      const gap = words[i + 1].bbox.x0 - words[i].bbox.x1;
      const lineH = Math.max(8, words[i].bbox.y1 - words[i].bbox.y0);
      if (gap <= lineH * 1.5) {
        const bigram = matchHeaderTokenToRole(`${words[i].text} ${words[i + 1].text}`, true);
        if (bigram) matchedRoles.add(bigram);
      }
    }
  }
  let score = matchedRoles.size;
  if (matchedRoles.has('description')) score += 2;
  if (matchedRoles.has('quantity')) score += 1.5;
  if (matchedRoles.has('rate')) score += 1.5;
  if (matchedRoles.has('amount')) score += 1.5;
  return { score, matchedRoles };
}

function isFooterSummaryLine(lineText: string): boolean {
  const lower = lineText.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!lower) return false;
  // Never confuse a product named "Total Detergent" with a footer summary if it has multiple table columns,
  // so require footer prefix or standalone label pattern
  for (const kw of FOOTER_KEYWORDS) {
    if (
      lower.startsWith(kw) ||
      new RegExp(`^(${kw})\\s*[:\\-@0-9₹rs]`, 'i').test(lower) ||
      new RegExp(`\\b(grand total|net payable|sub total|subtotal|round off|total gst|cgst\\s*@|sgst\\s*@|igst\\s*@)\\b`, 'i').test(lower)
    ) {
      return true;
    }
  }
  return false;
}

function buildColumnsFromHeader(headerLine: OcrLine, pageWidth: number): DetectedColumnBand[] {
  const detected: Array<{ role: TableColumnRole; cx: number; x0: number; x1: number; text: string }> =
    [];
  const words = headerLine.words;

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    let role: TableColumnRole | null = null;
    let spanEnd = w.bbox.x1;
    let label = w.text;

    if (i + 1 < words.length) {
      const gap = words[i + 1].bbox.x0 - w.bbox.x1;
      const lineH = Math.max(8, w.bbox.y1 - w.bbox.y0);
      if (gap <= lineH * 1.5) {
        const bigramRole = matchHeaderTokenToRole(`${w.text} ${words[i + 1].text}`, true);
        if (bigramRole) {
          role = bigramRole;
          spanEnd = words[i + 1].bbox.x1;
          label = `${w.text} ${words[i + 1].text}`;
          i += 1;
        }
      }
    }
    if (!role) {
      role = matchHeaderTokenToRole(w.text, true);
    }

    if (role && !detected.some((d) => d.role === role)) {
      detected.push({
        role,
        cx: (w.bbox.x0 + spanEnd) / 2,
        x0: w.bbox.x0,
        x1: spanEnd,
        text: label,
      });
    }
  }

  detected.sort((a, b) => a.cx - b.cx);
  if (detected.length === 0) return [];

  // Expand each column band to midpoints with neighboring columns
  return detected.map((col, idx) => {
    const prev = idx > 0 ? detected[idx - 1] : null;
    const next = idx < detected.length - 1 ? detected[idx + 1] : null;
    const xMin = prev ? (prev.x1 + col.x0) / 2 : 0;
    const xMax = next ? (col.x1 + next.x0) / 2 : pageWidth;
    return {
      role: col.role,
      xMin,
      xMax,
      headerText: col.text,
    };
  });
}

function buildColumnsFromTemplate(
  template: SupplierInvoiceTemplate,
  pageWidth: number,
): DetectedColumnBand[] {
  const cols: DetectedColumnBand[] = [];
  for (const [role, band] of Object.entries(template.column_positions)) {
    if (band && typeof band.xMin === 'number' && typeof band.xMax === 'number') {
      cols.push({
        role: role as TableColumnRole,
        xMin: band.xMin * pageWidth,
        xMax: band.xMax * pageWidth,
        headerText: role,
      });
    }
  }
  return cols.sort((a, b) => a.xMin - b.xMin);
}

function isNumericToken(txt: string): boolean {
  const cleaned = txt.replace(/[₹,rsRS%]/g, '').trim();
  return /^-?\d+(\.\d+)?(\+\d+)?$/.test(cleaned);
}

function assignWordsToColumns(
  line: OcrLine,
  columns: DetectedColumnBand[],
): {
  cells: Partial<Record<TableColumnRole, { text: string; confidence: number; bbox: BoundingBox }>>;
  unassigned: OcrWord[];
} {
  const buckets = new Map<TableColumnRole, OcrWord[]>();
  const unassigned: OcrWord[] = [];

  for (const w of line.words) {
    const cx = (w.bbox.x0 + w.bbox.x1) / 2;
    const col = columns.find((c) => cx >= c.xMin && cx <= c.xMax);
    if (col) {
      const list = buckets.get(col.role) ?? [];
      list.push(w);
      buckets.set(col.role, list);
    } else {
      unassigned.push(w);
    }
  }

  const cells: Partial<
    Record<TableColumnRole, { text: string; confidence: number; bbox: BoundingBox }>
  > = {};

  for (const [role, words] of buckets.entries()) {
    const ordered = [...words].sort((a, b) => a.bbox.x0 - b.bbox.x0);
    const conf = ordered.reduce((s, w) => s + w.confidence, 0) / ordered.length;
    cells[role] = {
      text: ordered.map((w) => w.text).join(' ').trim(),
      confidence: Number(conf.toFixed(1)),
      bbox: mergeBbox(ordered.map((w) => w.bbox)),
    };
  }

  return { cells, unassigned };
}

/**
 * Geometric invoice layout parser that reconstructs header metadata,
 * product table columns/rows (both bordered and borderless), wrapped multi-line
 * descriptions, repeated page headers, and footer tax/total summaries.
 */
export function reconstructInvoiceLayout(
  words: OcrWord[],
  pageWidth: number,
  pageHeight: number,
  supplierTemplate?: SupplierInvoiceTemplate | null,
): ReconstructedDocumentLayout {
  const lines = clusterWordsIntoLines(words);
  const inferredWidth =
    pageWidth > 0 ? pageWidth : Math.max(1000, ...words.map((w) => w.bbox.x1 + 20));
  const inferredHeight =
    pageHeight > 0 ? pageHeight : Math.max(1400, ...words.map((w) => w.bbox.y1 + 20));

  // Locate primary table header line
  let headerIndex = -1;
  let bestScore = 0;
  for (let i = 0; i < lines.length; i++) {
    const { score, matchedRoles } = isHeaderCandidateLine(lines[i]);
    if (matchedRoles.size >= 3 && score > bestScore) {
      bestScore = score;
      headerIndex = i;
      break; // First strong header row marks start of table
    }
  }

  // Fallback: detect borderless table where numeric columns align across >= 2 lines
  if (headerIndex === -1) {
    for (let i = 0; i < lines.length; i++) {
      const numericCount = lines[i].words.filter((w) => isNumericToken(w.text)).length;
      if (numericCount >= 3 && !isFooterSummaryLine(lines[i].text)) {
        headerIndex = Math.max(0, i - 1);
        break;
      }
    }
  }

  if (headerIndex === -1) {
    return {
      pageWidth: inferredWidth,
      pageHeight: inferredHeight,
      headerLines: lines,
      tableHeaderLine: null,
      tableBbox: null,
      columns: [],
      rows: [],
      footerLines: [],
      usedSupplierTemplate: false,
    };
  }

  const headerLines = lines.slice(0, headerIndex);
  const tableHeaderLine = lines[headerIndex];
  let columns = buildColumnsFromHeader(tableHeaderLine, inferredWidth);
  let usedSupplierTemplate = false;

  // Validate and apply supplier template columns if compatible
  if (supplierTemplate && Object.keys(supplierTemplate.column_positions).length >= 3) {
    const templateCols = buildColumnsFromTemplate(supplierTemplate, inferredWidth);
    if (columns.length < 3) {
      columns = templateCols;
      usedSupplierTemplate = true;
    } else {
      // Check alignment compatibility between detected header and saved template
      const descCol = columns.find((c) => c.role === 'description');
      const tplDesc = templateCols.find((c) => c.role === 'description');
      if (descCol && tplDesc && Math.abs(descCol.xMin - tplDesc.xMin) < inferredWidth * 0.12) {
        // Merge missing column roles from template
        for (const tc of templateCols) {
          if (!columns.some((c) => c.role === tc.role)) {
            columns.push(tc);
          }
        }
        columns.sort((a, b) => a.xMin - b.xMin);
        usedSupplierTemplate = true;
      }
    }
  }

  // Synthesize default 4-column layout if header was purely borderless without recognized labels
  if (columns.length < 2) {
    columns = [
      { role: 'description', xMin: 0, xMax: inferredWidth * 0.5, headerText: 'Item' },
      { role: 'quantity', xMin: inferredWidth * 0.5, xMax: inferredWidth * 0.65, headerText: 'Qty' },
      { role: 'rate', xMin: inferredWidth * 0.65, xMax: inferredWidth * 0.82, headerText: 'Rate' },
      { role: 'amount', xMin: inferredWidth * 0.82, xMax: inferredWidth, headerText: 'Amount' },
    ];
  }

  const rows: ReconstructedTableRow[] = [];
  const footerLines: OcrLine[] = [];
  let inFooter = false;

  for (let i = headerIndex + 1; i < lines.length; i++) {
    const line = lines[i];

    // Skip repeated headers on multi-page invoices
    const hdrCheck = isHeaderCandidateLine(line);
    if (hdrCheck.matchedRoles.size >= 3 && !inFooter) {
      continue;
    }

    if (inFooter || isFooterSummaryLine(line.text)) {
      inFooter = true;
      footerLines.push(line);
      continue;
    }

    const { cells, unassigned } = assignWordsToColumns(line, columns);
    const hasNumericCell = Boolean(
      cells.quantity?.text || cells.rate?.text || cells.amount?.text || cells.taxableValue?.text,
    );

    // Handle wrapped multi-line product description (description text present, no numeric cells)
    if (!hasNumericCell && cells.description?.text && rows.length > 0) {
      const prev = rows[rows.length - 1];
      if (prev.cells.description) {
        prev.cells.description.text = `${prev.cells.description.text} ${cells.description.text}`.trim();
        prev.cells.description.bbox = mergeBbox([prev.cells.description.bbox, cells.description.bbox]);
        prev.bbox = mergeBbox([prev.bbox, line.bbox]);
        prev.rawText = `${prev.rawText} ${line.text}`.trim();
      }
      continue;
    }

    // Ignore noise lines with no description and no amount/qty
    if (!cells.description?.text && !hasNumericCell) {
      continue;
    }

    const qtyText = cells.quantity?.text ?? '';
    const isNegativeQuantity = /^-\s*\d/.test(qtyText) || /\bCR\b/i.test(line.text);

    rows.push({
      rowIndex: rows.length,
      bbox: line.bbox,
      rawText: line.text,
      cells,
      unassignedTokens: unassigned,
      rowConfidence: line.confidence,
      isNegativeQuantity,
    });
  }

  const tableBoxes = [
    tableHeaderLine.bbox,
    ...rows.map((r) => r.bbox),
  ];

  return {
    pageWidth: inferredWidth,
    pageHeight: inferredHeight,
    headerLines,
    tableHeaderLine,
    tableBbox: tableBoxes.length > 0 ? mergeBbox(tableBoxes) : null,
    columns,
    rows,
    footerLines,
    usedSupplierTemplate,
  };
}
