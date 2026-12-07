import {
  ALLOWED_GEMINI_MODELS,
  buildGeminiGenerateContentPayload,
  buildGeminiProductLabelPayload,
  DEFAULT_GEMINI_MODEL,
  type GeminiInlineImagePart,
  type GeminiModelId,
} from '../src/engines/ocr/geminiProtocol.mjs';

interface ServerlessReq {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

interface ServerlessRes {
  setHeader: (name: string, value: string) => void;
  status: (code: number) => { json: (body: unknown) => void };
}

function getHeader(req: ServerlessReq, name: string): string | undefined {
  const val = req.headers[name.toLowerCase()] ?? req.headers[name];
  if (Array.isArray(val)) return val[0];
  return val;
}

async function verifySupabaseBearerToken(req: ServerlessReq): Promise<boolean> {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const supabaseAnonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ''
  ).trim();

  if (!supabaseUrl || !supabaseAnonKey) {
    return true;
  }

  const authHeader = getHeader(req, 'authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }

  const userRes = await fetch(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1/user`, {
    method: 'GET',
    headers: {
      apikey: supabaseAnonKey,
      Authorization: authHeader,
    },
  });
  return userRes.ok;
}

export default async function handler(req: ServerlessReq, res: ServerlessRes): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');

  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();

  if (req.method === 'GET') {
    res.status(200).json({ available: Boolean(geminiKey) });
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  if (!geminiKey) {
    res.status(503).json({
      code: 'GEMINI_NOT_CONFIGURED',
      error: 'Server GEMINI_API_KEY is not configured on Vercel.',
    });
    return;
  }

  const authorized = await verifySupabaseBearerToken(req);
  if (!authorized) {
    res.status(401).json({ error: 'Authentication required to use hosted Gemini OCR.' });
    return;
  }

  const rawBody = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  const payload = rawBody as {
    images?: unknown;
    model?: unknown;
    languageHint?: unknown;
    detail?: unknown;
    mode?: unknown;
  } | null;

  if (!payload || !Array.isArray(payload.images) || payload.images.length === 0) {
    res.status(400).json({ error: 'At least one invoice image page is required.' });
    return;
  }
  if (payload.images.length > 6) {
    res.status(400).json({ error: 'Maximum 6 invoice pages per request.' });
    return;
  }

  const cleanImages: GeminiInlineImagePart[] = [];
  for (const item of payload.images) {
    const img = item as Partial<GeminiInlineImagePart> | null;
    if (
      !img ||
      (img.mimeType !== 'image/jpeg' &&
        img.mimeType !== 'image/png' &&
        img.mimeType !== 'image/webp') ||
      typeof img.data !== 'string' ||
      img.data.length === 0 ||
      img.data.length > 2_000_000
    ) {
      res.status(400).json({ error: 'Invalid or oversized invoice image payload.' });
      return;
    }
    cleanImages.push({ mimeType: img.mimeType, data: img.data });
  }

  const requestedModel = typeof payload.model === 'string' ? payload.model : DEFAULT_GEMINI_MODEL;
  const model: GeminiModelId = ALLOWED_GEMINI_MODELS.includes(requestedModel as GeminiModelId)
    ? (requestedModel as GeminiModelId)
    : DEFAULT_GEMINI_MODEL;
  const languageHint = typeof payload.languageHint === 'string' ? payload.languageHint : undefined;
  const detail = payload.detail === 'high' ? 'high' : 'eco';
  const mode = payload.mode === 'product_label' ? 'product_label' : 'invoice';

  const geminiBody =
    mode === 'product_label'
      ? buildGeminiProductLabelPayload(cleanImages[0])
      : buildGeminiGenerateContentPayload(cleanImages, languageHint, detail);

  const geminiEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const geminiRes = await fetch(geminiEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': geminiKey,
    },
    body: JSON.stringify(geminiBody),
  });

  const geminiJson = await geminiRes.json().catch(() => null);
  if (!geminiRes.ok) {
    const errMsg =
      (geminiJson as { error?: { message?: string } } | null)?.error?.message ||
      `Gemini API failed (${geminiRes.status})`;
    res.status(geminiRes.status).json({ error: errMsg });
    return;
  }

  res.status(200).json(geminiJson);
}
