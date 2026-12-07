# Vercel Hobby (Free) Deployment Guide

## 1. Configuration Overview

KhataScan is configured for zero-cost static PWA hosting on Vercel via [vercel.json](file:///d:/Code/ai-invoice-tool/vercel.json) and [.vercelignore](file:///d:/Code/ai-invoice-tool/.vercelignore):
- **Framework**: `vite`
- **Build Command**: `npm run build`
- **Output Directory**: `dist`
- **SPA Routing**: Rewrites application routes (`/auth`, `/billing`, `/scan-invoice`, `/admin/*`, etc.) to `/index.html` while passing through `/assets/*`, `/vendor/opencv.js`, `/icons/*`, `/manifest.webmanifest`, `/sw.js`, `/workbox-*.js`, and `/registerSW.js`.
- **Security & PWA Headers**:
  - `X-Frame-Options: DENY`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy: camera=(self), microphone=(), geolocation=()`
  - `Cache-Control: no-cache, no-store, must-revalidate` on `/sw.js` and `/registerSW.js`
  - `Cache-Control: public, max-age=31536000, immutable` on `/assets/*` and `/vendor/opencv.js`

## 2. Public Environment Variables

Configure only public frontend variables on Vercel (`Production` and `Preview`):
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`
- `VITE_APP_NAME`
- `VITE_ENABLE_ONNX_EXPERIMENTAL`

Never upload `.env` or `SUPABASE_SERVICE_ROLE_KEY` to Vercel (`VITE_` variables are embedded in client JS bundles).

### Optional Server-Side Gemini OCR (`GEMINI_API_KEY`)

To enable **Gemini AI Invoice OCR** (`gemini-3.5-flash-lite`) for all signed-in store owners without exposing any key in browser JavaScript:
- Add `GEMINI_API_KEY` (without `VITE_`) in Vercel **Project Settings → Environment Variables**.
- Requests go through [api/gemini-ocr.ts](../api/gemini-ocr.ts), which enforces Supabase JWT auth (when configured), strips metadata via local downscaling (`Eco` ~516–532 image tokens/page, `thinkingLevel: 'minimal'`, `mediaResolution: 'MEDIA_RESOLUTION_MEDIUM'`), and never stores images.
- Local API key entry is disabled in the browser UI; when running offline or without server configuration, KhataScan falls back cleanly to Local Offline Tesseract WASM OCR.

## 3. CLI Deployment Commands

```bash
npx vercel link --yes --project khatascan-inventory-pos
npx vercel deploy --prod --yes
```

> **Note on Public Access**: If Vercel enables **Deployment Protection (Vercel Authentication)** by default on your team/project, store owners visiting the `.vercel.app` URL will be asked to authenticate with Vercel unless you disable Deployment Protection for Production under **Project Settings → Deployment Protection**.

## 4. Supabase Auth Email Verification & Redirect Configuration

KhataScan passes `emailRedirectTo: "<origin>/auth"` on `signUp` and verification email resends. In Supabase, ensure your project dashboard is also updated so confirmation links do not fall back to Supabase's default `http://localhost:3000`:

1. Open **Supabase Dashboard → Authentication → URL Configuration**.
2. Set **Site URL** to `https://khatascan-inventory-pos.vercel.app`.
3. Under **Redirect URLs**, add:
   - `https://khatascan-inventory-pos.vercel.app/**`
   - `https://*.vercel.app/**` (optional, for preview deployments)
   - `http://localhost:5173/**` (for local Vite development)
4. Ensure **Confirm email** is enabled under **Authentication → Providers → Email**.
