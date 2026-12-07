# Security & Strict Image Privacy Model

## 1. Zero Invoice Image Storage Policy

Invoice photographs and PDF pages are processed strictly in volatile client memory via `EphemeralImageSession` (`src/lib/privacy/ephemeralImage.ts`):
- **No Network Uploads**: OCR, OpenCV preprocessing, PDF rendering, and barcode scanning execute locally.
- **No Storage Persistence**: Zero image columns or storage buckets exist in Supabase; Dexie IndexedDB, `localStorage`, `sessionStorage`, and Workbox `CacheStorage` store zero invoice images or base64 strings.
- **Deterministic Cleanup (`try/finally`)**: On invoice approval, cancellation, error, timeout (15 minutes), or component unmount, `EphemeralImageSession.dispose()` revokes object URLs, closes `ImageBitmap` objects, deletes OpenCV `Mat` instances, zeroes `canvas.width/height` and `Uint8Array` pixel buffers, and terminates temporary workers.
- **Honest Limitation**: JavaScript runtimes cannot guarantee cryptographic/forensic RAM erasure before garbage collection; cleanup releases all active references and zeroes typed buffers deterministically.

## 2. Database & Multi-Tenant Security

- **RLS Enabled Across All 45 Tables**: Verified by automated tests (`tests/unit/securityAndEntitlements.test.ts`).
- **Composite Foreign Keys**: `products`, `suppliers`, and `customers` enforce `(business_id, id)` composite keys so cross-tenant joins are rejected by PostgreSQL itself.
- **Transactional RPC Enforcement**: Financial and stock tables (`stock_movements`, `sales`, `purchase_invoices`, `customer_ledger`, `supplier_ledger`) permit `SELECT` only via RLS; mutations happen exclusively inside `SECURITY DEFINER` RPCs (`SET search_path = public, auth, pg_temp`) that call `assert_business_operational(...)`.
- **Immutable Audit & Stock Ledgers**: Triggers (`prevent_ledger_mutation`) block `UPDATE` and `DELETE` on `stock_movements`, `customer_ledger`, `supplier_ledger`, `audit_logs`, `subscription_history`, and `admin_audit_logs`.

## 3. Super Admin Authorization & Subscription Enforcement

- Admin access (`/admin/*`) is validated strictly against `public.platform_admins` (`revoked_at IS NULL`). Client-side email checks, localStorage flags, or URL params are never trusted.
- `REVOKE SELECT (admin_notes, granted_by) ON public.business_subscriptions FROM authenticated, anon` guarantees internal admin notes never leak to customers.
- Real-time UTC timestamp comparison (`expiry_date <= timezone('utc', now())`) immediately enforces expiry inside both PostgreSQL RPCs and local entitlement checks without depending on cron jobs.
- Spreadsheets neutralize formula injection prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`) on import and export.
