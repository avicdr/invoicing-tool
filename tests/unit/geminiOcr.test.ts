import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EphemeralImageSession } from '@/lib/privacy/ephemeralImage';
import {
  buildGeminiGenerateContentPayload,
  DEFAULT_GEMINI_MODEL,
  normalizeIsoDate,
  parseGeminiGenerateContentResponse,
  sanitizeGstin,
} from '@/engines/ocr/geminiProtocol.mjs';
import {
  computeTokenMinimalDimensions,
  extractInvoicesWithGemini,
  GeminiNotConfiguredError,
  getStoredGeminiModel,
  reconcileCompactGeminiInvoice,
} from '@/engines/ocr/geminiEngine';
import type { PreprocessedDocumentResult } from '@/engines/cv/preprocessingPipeline';
import type { Product } from '@/types/domain';

describe('Gemini Minimal-Token OCR Protocol & Extraction', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('scales portrait and landscape invoices down to <= 2 tiles (~516 tokens) in Eco mode', () => {
    const portraitEco = computeTokenMinimalDimensions(2480, 3508, 'eco');
    expect(portraitEco.width).toBeLessThanOrEqual(768);
    expect(portraitEco.height).toBeLessThanOrEqual(1536);
    expect(portraitEco.estimatedTokens).toBeLessThanOrEqual(516);

    const landscapeEco = computeTokenMinimalDimensions(2400, 1600, 'eco');
    expect(landscapeEco.width).toBeLessThanOrEqual(1536);
    expect(landscapeEco.height).toBeLessThanOrEqual(768);
    expect(landscapeEco.estimatedTokens).toBeLessThanOrEqual(516);

    const highDetail = computeTokenMinimalDimensions(3000, 4000, 'high');
    expect(Math.max(highDetail.width, highDetail.height)).toBeLessThanOrEqual(1536);
    expect(highDetail.estimatedTokens).toBeLessThanOrEqual(1032);
  });

  it('builds minimal-token Gemini 3.5 generateContent payload with thinkingLevel minimal and compact JSON schema', () => {
    const payload = buildGeminiGenerateContentPayload(
      [{ mimeType: 'image/jpeg', data: 'ZmFrZQ==' }],
      'eng+hin',
      'eco',
    ) as {
      contents: Array<{ parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> }>;
      generationConfig: {
        temperature: number;
        thinkingConfig: { thinkingLevel: string };
        mediaResolution: string;
        responseMimeType: string;
        responseSchema: { properties: { h: unknown; it: unknown } };
      };
    };

    expect(DEFAULT_GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
    expect(payload.generationConfig.temperature).toBe(0);
    expect(payload.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'minimal' });
    expect(payload.generationConfig.mediaResolution).toBe('MEDIA_RESOLUTION_MEDIUM');
    expect(payload.generationConfig.responseMimeType).toBe('application/json');
    expect(payload.generationConfig.responseSchema.properties).toHaveProperty('h');
    expect(payload.generationConfig.responseSchema.properties).toHaveProperty('it');

    const highPayload = buildGeminiGenerateContentPayload(
      [{ mimeType: 'image/jpeg', data: 'ZmFrZQ==' }],
      'eng',
      'high',
    ) as {
      generationConfig: { mediaResolution: string };
    };
    expect(highPayload.generationConfig.mediaResolution).toBe('MEDIA_RESOLUTION_HIGH');

    const promptText = payload.contents[0].parts[0].text ?? '';
    expect(promptText).toContain('SELLER');
    expect(promptText).toContain('NOT Billed To');
    expect(promptText.length).toBeLessThan(700);
  });

  it('migrates deprecated gemini-2.5 models and purges legacy local API keys from localStorage', () => {
    localStorage.setItem('khatascan-gemini-model-v1', 'gemini-2.5-flash-lite');
    localStorage.setItem('khatascan-gemini-api-key-v1', 'AIza-legacy-secret');

    expect(getStoredGeminiModel()).toBe('gemini-3.5-flash-lite');
    expect(localStorage.getItem('khatascan-gemini-model-v1')).toBe('gemini-3.5-flash-lite');
    expect(localStorage.getItem('khatascan-gemini-api-key-v1')).toBeNull();
  });

  it('normalizes dates, GSTINs, items, inclusive vs exclusive tax, and product catalog matching', () => {
    expect(normalizeIsoDate('2026-12-03')).toBe('2026-12-03');
    expect(normalizeIsoDate('03/12/2026')).toBe('2026-12-03');
    expect(normalizeIsoDate('08/27')).toBe('2027-08-01');
    expect(normalizeIsoDate('2027-08')).toBe('2027-08-01');
    expect(sanitizeGstin('gst: 27abcde1234f1z5 ')).toBe('27ABCDE1234F1Z5');

    const apiResponse = {
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  h: {
                    sn: 'Mahalaxmi Wholesale Traders',
                    sg: '27ABCDE1234F1Z5',
                    sp: '9822011223',
                    sa: 'Market Yard, Pune',
                    in: 'MW-4091',
                    dt: '03/12/2026',
                    gt: 1260,
                    inc: true,
                  },
                  it: [
                    {
                      n: 'Tata Salt 1kg',
                      q: 20,
                      fq: 2,
                      u: 'pkt',
                      r: 25,
                      m: 28,
                      t: 0,
                      lt: 500,
                      hsn: '2501',
                    },
                    {
                      n: 'Parle-G Gold 1kg',
                      q: 10,
                      u: 'box',
                      r: 76,
                      t: 18,
                      lt: 760,
                      b: 'PG26',
                      exp: '09/27',
                    },
                  ],
                }),
              },
            ],
          },
        },
      ],
      usageMetadata: {
        promptTokenCount: 640,
        candidatesTokenCount: 185,
        thoughtsTokenCount: 0,
        totalTokenCount: 825,
      },
    };

    const { parsed, usage } = parseGeminiGenerateContentResponse(apiResponse, 516);
    expect(usage.totalTokens).toBe(825);
    expect(usage.thoughtTokens).toBe(0);

    const catalogProduct: Product = {
      id: 'prod-salt-1kg',
      business_id: 'biz-1',
      category_id: null,
      name: 'Tata Salt 1kg',
      normalized_name: 'tata salt 1kg',
      sku: 'SALT-1KG',
      brand: 'Tata',
      variant: null,
      package_size: '1kg',
      hsn_code: '2501',
      tax_rate: 0,
      is_tax_inclusive: true,
      purchase_price: 24,
      selling_price: 28,
      mrp: 28,
      base_unit: 'pcs',
      reorder_threshold: 5,
      track_batches: false,
      is_loose_item: false,
      is_active: true,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    };

    const reconciled = reconcileCompactGeminiInvoice({
      compact: parsed,
      catalog: {
        products: [catalogProduct],
        barcodes: [],
        aliases: [],
        supplierMappings: [],
      },
      model: 'gemini-3.5-flash-lite',
      usage,
      latencyMs: 312.4,
    });

    expect(reconciled.extraction.header.supplierName).toBe('Mahalaxmi Wholesale Traders');
    expect(reconciled.extraction.header.supplierGstin).toBe('27ABCDE1234F1Z5');
    expect(reconciled.extraction.header.supplierPhone).toBe('9822011223');
    expect(reconciled.extraction.header.invoiceNumber).toBe('MW-4091');
    expect(reconciled.extraction.header.invoiceDate).toBe('2026-12-03');
    expect(reconciled.extraction.header.grandTotal).toBe(1260);
    expect(reconciled.extraction.items).toHaveLength(2);
    expect(reconciled.extraction.items[0].paidQuantity).toBe(20);
    expect(reconciled.extraction.items[0].freeQuantity).toBe(2);
    expect(reconciled.extraction.items[0].quantity).toBe(22);
    expect(reconciled.extraction.items[1].expiryDate).toBe('2027-09-01');
    expect(reconciled.suggestedTaxInclusive).toBe(true);
    expect(reconciled.validation.isGrandTotalBalanced).toBe(true);
    expect(reconciled.productMatches[0].matchedProduct?.id).toBe('prod-salt-1kg');
  });

  it('calls /api/gemini-ocr server proxy without client API keys, or throws GeminiNotConfiguredError when unavailable', async () => {
    const session = new EphemeralImageSession();
    const fakeCanvas = document.createElement('canvas');
    fakeCanvas.width = 768;
    fakeCanvas.height = 1024;
    session.registerCanvas(fakeCanvas);

    // Override canvas methods cleanly in jsdom for both input and resized temp canvas
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      'data:image/jpeg;base64,dGVzdA==',
    );
    const mockPrep: PreprocessedDocumentResult = {
      originalCanvas: fakeCanvas,
      correctedCanvas: fakeCanvas,
      variants: {
        enhancedGray: fakeCanvas,
        adaptiveBinary: fakeCanvas,
        softSharpened: fakeCanvas,
      },
      recommendedVariant: 'enhancedGray',
      quality: {
        width: 768,
        height: 1024,
        blurVariance: 220,
        glareRatio: 0,
        meanLuma: 180,
        contrastSpread: 90,
        estimatedSkewDeg: 0,
        isAcceptable: true,
        shouldRecommendRetake: false,
        issues: [],
        recommendedVariant: 'enhancedGray',
      },
      detectedQuad: {
        topLeft: { x: 0, y: 0 },
        topRight: { x: 1, y: 0 },
        bottomRight: { x: 1, y: 1 },
        bottomLeft: { x: 0, y: 1 },
        detectedAutomatically: true,
      },
      usedOpenCv: false,
    };

    // 1. Server GET returns available: false -> GeminiNotConfiguredError without uploading images
    const unconfiguredFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ available: false }),
    });
    vi.stubGlobal('fetch', unconfiguredFetch);

    await expect(
      extractInvoicesWithGemini({
        preprocessedPages: [mockPrep],
        catalog: { products: [], barcodes: [], aliases: [], supplierMappings: [] },
        session,
      }),
    ).rejects.toBeInstanceOf(GeminiNotConfiguredError);
    expect(unconfiguredFetch).toHaveBeenCalledTimes(1);
    expect((unconfiguredFetch.mock.calls[0] as [string])[0]).toBe('/api/gemini-ocr');

    // 2. Server GET returns available: true -> POST /api/gemini-ocr using gemini-3.5-flash-lite
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((!init || init.method === 'GET') && url === '/api/gemini-ocr') {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({ available: true }),
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  { thought: true, text: 'internal reasoning to ignore' },
                  {
                    text: JSON.stringify({
                      h: { sn: 'Bharat Depot', in: 'BD-10', dt: '2026-12-03', gt: 100 },
                      it: [{ n: 'Sugar 1kg', q: 2, u: 'kg', r: 50, t: 0, lt: 100 }],
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 600, candidatesTokenCount: 55, totalTokenCount: 655 },
        }),
      } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await extractInvoicesWithGemini({
      preprocessedPages: [mockPrep],
      catalog: { products: [], barcodes: [], aliases: [], supplierMappings: [] },
      session,
      model: 'gemini-3.5-flash-lite',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [postUrl, postInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(postUrl).toBe('/api/gemini-ocr');
    expect(postInit.method).toBe('POST');
    expect((postInit.headers as Record<string, string>)['x-goog-api-key']).toBeUndefined();
    const sentBody = JSON.parse(String(postInit.body)) as {
      model: string;
      detail: string;
      images: Array<{ mimeType: string; data: string }>;
    };
    expect(sentBody.model).toBe('gemini-3.5-flash-lite');
    expect(sentBody.detail).toBe('eco');
    expect(sentBody.images[0].data).toBeTruthy();
    expect(res.extraction.header.supplierName).toBe('Bharat Depot');
    expect(res.extraction.items[0].originalDescription).toBe('Sugar 1kg');
    await session.dispose();
  });
});
