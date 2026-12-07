# Cloudflare Pages Free Deployment Guide

## 1. Hosting Limits & Asset Verification

Cloudflare Pages Free supports:
- Unlimited static requests & bandwidth
- 500 builds per month
- **25 MiB maximum per individual file**

All built JS chunks (including lazy-loaded `@techstark/opencv-js` ~10.8 MB) and static assets remain well below the 25 MiB single-file limit.

## 2. Deployment Configuration

1. Push the repository to GitHub/GitLab.
2. In Cloudflare Dashboard → **Workers & Pages → Create Application → Pages → Connect to Git**:
   - **Framework preset**: `Vite`
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
3. Add **Environment Variables** (Production & Preview):
   - `VITE_SUPABASE_URL` = your Supabase Project URL
   - `VITE_SUPABASE_ANON_KEY` = your Supabase `anon` key
4. Deploy to the default `*.pages.dev` subdomain (zero domain cost initially).

## 3. SPA Routing & Security Headers

- `public/_redirects` routes all client paths (`/billing`, `/scan-invoice`, `/admin/*`, etc.) to `/index.html` with HTTP `200`.
- `public/_headers` configures `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: camera=(self), microphone=(), geolocation=()`.
