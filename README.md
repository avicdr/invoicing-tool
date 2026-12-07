# KhataScan — Zero-Cost Intelligent Inventory & POS Platform

**Scan. Verify. Sell.**

KhataScan is a production-ready, offline-first inventory management, local OCR invoice scanning, Digital Khata, and POS billing platform built for Indian retail stores, kirana shops, supermarkets, pharmacies, and wholesalers — paired with a protected **Super Admin & Manual Subscription Console**.

## Core Architecture Guarantees

- **Zero Paid APIs & Zero Cloud AI**: All invoice image preprocessing (OpenCV.js / pixel pipeline) and OCR (Tesseract.js WebAssembly with English & Hindi) execute 100% locally in the user's browser.
- **Zero Invoice Image Storage**: Invoice photos are held exclusively in ephemeral in-memory resources (`EphemeralImageSession`) and released via `try/finally` upon approval, cancellation, timeout, or unmount. Never uploaded to Supabase, Storage buckets, IndexedDB, `localStorage`, or service worker caches.
- **Offline-First & Idempotent**: Powered by Dexie.js (IndexedDB), Workbox PWA caching (app shell + public OCR models only), and a UUID-keyed sync queue with explicit multi-device stock conflict detection.
- **Financial & Ledger Integrity**: Decimal.js arithmetic throughout, append-only `stock_movements`, `customer_ledger`, `supplier_ledger`, and `admin_audit_logs`, plus atomic PostgreSQL RPC transactions.
- **Independent Super Admin Console (`/admin`)**: Database-enforced `platform_admins` authorization, configurable plans, manual grant/extend/revoke workflows, real-time UTC expiry enforcement, and immutable admin audit logs — zero payment gateway dependency.

## Quick Start

1. **Install dependencies**
   ```bash
   npm install
   ```
2. **Configure environment (optional for Local Device Mode; required for Supabase Sync & Super Admin)**
   Copy `.env.example` to `.env` and populate your **public** Supabase URL and Anon Key:
   ```env
   VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
   VITE_SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_KEY
   ```
3. **Run local dev server**
   ```bash
   npm run dev
   ```
4. **Run tests, OCR benchmark, typecheck, lint & production build**
   ```bash
   npm run typecheck
   npm run lint
   npm run test
   npm run benchmark:ocr
   npm run build
   npm run test:e2e
   ```

## Documentation

- [Supabase Free Setup & Admin Bootstrap](docs/SUPABASE_SETUP.md)
- [Vercel Hobby Deployment Guide](docs/VERCEL_DEPLOYMENT.md)
- [Cloudflare Pages Deployment Guide](docs/CLOUDFLARE_DEPLOYMENT.md)
- [System & OCR Architecture](docs/ARCHITECTURE.md)
- [Security & Image Privacy Model](docs/SECURITY.md)
- [Zero-Cost Infrastructure & Quota Limits](docs/ZERO_COST_INFRASTRUCTURE.md)
