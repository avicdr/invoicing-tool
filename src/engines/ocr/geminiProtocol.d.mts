export type GeminiModelId = 'gemini-3.5-flash-lite' | 'gemini-3.5-flash' | 'gemini-3.8-flash';

export const DEFAULT_GEMINI_MODEL: GeminiModelId;
export const ALLOWED_GEMINI_MODELS: readonly GeminiModelId[];

export interface GeminiInlineImagePart {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  data: string;
}

export interface CompactGeminiItem {
  n: string;
  q?: number | null;
  fq?: number | null;
  u?: string | null;
  ps?: number | null;
  r?: number | null;
  m?: number | null;
  d?: number | null;
  t?: number | null;
  tv?: number | null;
  lt?: number | null;
  hsn?: string | null;
  bc?: string | null;
  sku?: string | null;
  b?: string | null;
  exp?: string | null;
}

export interface CompactGeminiHeader {
  sn?: string | null;
  sa?: string | null;
  sg?: string | null;
  sp?: string | null;
  in?: string | null;
  dt?: string | null;
  dd?: string | null;
  st?: number | null;
  dc?: number | null;
  tx?: number | null;
  cg?: number | null;
  sgst?: number | null;
  ig?: number | null;
  ce?: number | null;
  ac?: number | null;
  ro?: number | null;
  gt?: number | null;
  inc?: boolean | null;
  cn?: boolean | null;
}

export interface CompactGeminiInvoiceResponse {
  h?: CompactGeminiHeader;
  it?: CompactGeminiItem[];
}

export interface GeminiTokenUsage {
  promptTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  totalTokens: number;
  estimatedImageTokens: number;
}

export function buildGeminiInvoicePrompt(languageHint?: string): string;
export function buildGeminiGenerateContentPayload(
  images: GeminiInlineImagePart[],
  languageHint?: string,
  detail?: 'eco' | 'high',
): Record<string, unknown>;
export function normalizeIsoDate(raw: string | null | undefined): string | null;
export function sanitizeGstin(raw: string | null | undefined): string | null;
export function parseGeminiGenerateContentResponse(
  apiJson: unknown,
  estimatedImageTokens?: number,
): {
  parsed: CompactGeminiInvoiceResponse;
  usage: GeminiTokenUsage;
};

export interface GeminiProductLabelResult {
  name: string;
  brand: string | null;
  packageSize: string | null;
  mrp: number | null;
  totalTokens: number;
}

export function buildGeminiProductLabelPayload(
  image: GeminiInlineImagePart,
): Record<string, unknown>;
export function parseGeminiProductLabelResponse(apiJson: unknown): GeminiProductLabelResult;
