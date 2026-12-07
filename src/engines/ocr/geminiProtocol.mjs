export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export const ALLOWED_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.8-flash',
];

const GEMINI_INVOICE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    h: {
      type: 'OBJECT',
      properties: {
        sn: { type: 'STRING' },
        sa: { type: 'STRING' },
        sg: { type: 'STRING' },
        sp: { type: 'STRING' },
        in: { type: 'STRING' },
        dt: { type: 'STRING' },
        dd: { type: 'STRING' },
        st: { type: 'NUMBER' },
        dc: { type: 'NUMBER' },
        tx: { type: 'NUMBER' },
        cg: { type: 'NUMBER' },
        sgst: { type: 'NUMBER' },
        ig: { type: 'NUMBER' },
        ce: { type: 'NUMBER' },
        ac: { type: 'NUMBER' },
        ro: { type: 'NUMBER' },
        gt: { type: 'NUMBER' },
        inc: { type: 'BOOLEAN' },
        cn: { type: 'BOOLEAN' },
      },
    },
    it: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          n: { type: 'STRING' },
          q: { type: 'NUMBER' },
          fq: { type: 'NUMBER' },
          u: { type: 'STRING' },
          ps: { type: 'NUMBER' },
          r: { type: 'NUMBER' },
          m: { type: 'NUMBER' },
          d: { type: 'NUMBER' },
          t: { type: 'NUMBER' },
          tv: { type: 'NUMBER' },
          lt: { type: 'NUMBER' },
          hsn: { type: 'STRING' },
          bc: { type: 'STRING' },
          sku: { type: 'STRING' },
          b: { type: 'STRING' },
          exp: { type: 'STRING' },
        },
        required: ['n'],
      },
    },
  },
  required: ['h', 'it'],
};

export function buildGeminiInvoicePrompt(languageHint) {
  const langClause = languageHint && languageHint !== 'eng' ? ` Lang hint:${languageHint}.` : '';
  return (
    'Extract Indian purchase bill JSON.' +
    ' h=SELLER(issuer at top,NOT Billed To buyer): sn=seller name,sa=addr,sg=15-char GSTIN,sp=phone,in=bill no,dt=YYYY-MM-DD,dd=due YYYY-MM-DD,st=subtotal,dc=discount,tx=taxable,cg=CGST,sgst=SGST,ig=IGST,ce=cess,ac=other charges,ro=roundoff,gt=grand total,inc=true if rate includes GST,cn=true if credit note.' +
    ' it=line items(skip blank/summary rows): n=name,q=paid qty(if "10+2",q=10,fq=2),fq=free qty,u=unit(pcs/kg/g/l/ml/box/pkt/ctn),ps=pack qty,r=unit rate,m=MRP,d=disc,t=total GST%(CGST%+SGST% or IGST%),tv=taxable val,lt=line total,hsn=HSN,bc=barcode,sku=code,b=batch,exp=YYYY-MM-DD. Omit missing fields.' +
    langClause
  );
}

export function buildGeminiGenerateContentPayload(images, languageHint, detail = 'eco') {
  return {
    contents: [
      {
        role: 'user',
        parts: [
          { text: buildGeminiInvoicePrompt(languageHint) },
          ...images.map((img) => ({
            inlineData: {
              mimeType: img.mimeType,
              data: img.data,
            },
          })),
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      thinkingConfig: {
        thinkingLevel: 'minimal',
      },
      mediaResolution: detail === 'high' ? 'MEDIA_RESOLUTION_HIGH' : 'MEDIA_RESOLUTION_MEDIUM',
      responseMimeType: 'application/json',
      responseSchema: GEMINI_INVOICE_RESPONSE_SCHEMA,
    },
  };
}

export function normalizeIsoDate(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;

  const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    const candidate = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    const dt = new Date(`${candidate}T00:00:00Z`);
    return Number.isNaN(dt.getTime()) ? null : candidate;
  }

  const ymMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})$/);
  if (ymMatch) {
    const [, y, m] = ymMatch;
    const month = Number(m);
    if (month >= 1 && month <= 12) {
      return `${y}-${String(month).padStart(2, '0')}-01`;
    }
  }

  const dmyMatch = trimmed.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (dmyMatch) {
    const d = Number(dmyMatch[1]);
    const m = Number(dmyMatch[2]);
    let y = Number(dmyMatch[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  const myMatch = trimmed.match(/^(\d{1,2})[./-](\d{2,4})$/);
  if (myMatch) {
    const m = Number(myMatch[1]);
    let y = Number(myMatch[2]);
    if (y < 100) y += 2000;
    if (m >= 1 && m <= 12) {
      return `${y}-${String(m).padStart(2, '0')}-01`;
    }
  }

  return null;
}

export function sanitizeGstin(raw) {
  if (!raw) return null;
  const cleaned = String(raw).toUpperCase().replace(/[^0-9A-Z]/g, '');
  const match = cleaned.match(/[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]/);
  return match ? match[0] : cleaned.length === 15 ? cleaned : null;
}

export function parseGeminiGenerateContentResponse(apiJson, estimatedImageTokens = 0) {
  const payload = apiJson;

  if (payload?.error?.message) {
    throw new Error(payload.error.message);
  }

  const candidate = payload?.candidates?.[0];
  const rawText = candidate?.content?.parts
    ?.filter((p) => !p.thought)
    .map((p) => p.text ?? '')
    .join('')
    .trim();
  if (!rawText) {
    throw new Error(
      candidate?.finishReason
        ? `Gemini returned no structured invoice data (${candidate.finishReason}).`
        : 'Gemini returned an empty response.',
    );
  }

  const unwrapped = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  let parsed;
  try {
    parsed = JSON.parse(unwrapped);
  } catch {
    throw new Error('Gemini returned malformed JSON for this bill. Please retry or use Local OCR.');
  }

  const usageMeta = payload.usageMetadata ?? {};
  const promptTokens = Number(usageMeta.promptTokenCount ?? 0);
  const outputTokens = Number(usageMeta.candidatesTokenCount ?? 0);
  const thoughtTokens = Number(usageMeta.thoughtsTokenCount ?? 0);
  const totalTokens = Number(usageMeta.totalTokenCount ?? promptTokens + outputTokens + thoughtTokens);

  return {
    parsed,
    usage: {
      promptTokens,
      outputTokens,
      thoughtTokens,
      totalTokens,
      estimatedImageTokens,
    },
  };
}

const GEMINI_PRODUCT_LABEL_SCHEMA = {
  type: 'OBJECT',
  properties: {
    n: { type: 'STRING' },
    b: { type: 'STRING' },
    sz: { type: 'STRING' },
    mrp: { type: 'NUMBER' },
  },
  required: ['n'],
};

export function buildGeminiProductLabelPayload(image) {
  return {
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: 'Read retail product label JSON: n=product name(include variant),b=brand,sz=pack size(e.g. 200g),mrp=printed MRP number.',
          },
          {
            inlineData: {
              mimeType: image.mimeType,
              data: image.data,
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      thinkingConfig: { thinkingLevel: 'minimal' },
      mediaResolution: 'MEDIA_RESOLUTION_MEDIUM',
      responseMimeType: 'application/json',
      responseSchema: GEMINI_PRODUCT_LABEL_SCHEMA,
    },
  };
}

export function parseGeminiProductLabelResponse(apiJson) {
  const payload = apiJson;
  if (payload?.error?.message) {
    throw new Error(payload.error.message);
  }
  const rawText = payload?.candidates?.[0]?.content?.parts
    ?.filter((p) => !p.thought)
    .map((p) => p.text ?? '')
    .join('')
    .trim();
  if (!rawText) {
    throw new Error('Could not read product name from photo.');
  }
  const unwrapped = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  const parsed = JSON.parse(unwrapped);
  return {
    name: typeof parsed.n === 'string' ? parsed.n.trim() : '',
    brand: typeof parsed.b === 'string' ? parsed.b.trim() || null : null,
    packageSize: typeof parsed.sz === 'string' ? parsed.sz.trim() || null : null,
    mrp: Number.isFinite(Number(parsed.mrp)) && Number(parsed.mrp) > 0 ? Number(parsed.mrp) : null,
    totalTokens: Number(payload?.usageMetadata?.totalTokenCount ?? 0),
  };
}
