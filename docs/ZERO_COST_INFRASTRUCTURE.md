# Zero-Cost Infrastructure & Free-Tier Quota Management

## Provider Limits

| Resource | Provider | Free-Tier Allowance | Operational Behavior in KhataScan |
|---|---|---|---|
| **Database** | Supabase Free | 500 MB PostgreSQL storage | Compact normalized schema, no invoice images stored, no redundant analytics tables. |
| **Authentication** | Supabase Free | 50,000 Monthly Active Users | Standard email/password auth with persistent session tokens. |
| **Bandwidth / Egress** | Supabase Free | 5 GB / month | Paginated queries, local IndexedDB caching, no continuous polling or unnecessary realtime channels. |
| **Project Inactivity** | Supabase Free | Auto-pauses after 7 days of zero traffic | Local IndexedDB continues billing & scanning offline; once resumed, queued UUID operations sync safely. |
| **Backups** | Supabase Free | No automatic point-in-time recovery | Built-in client-side **Export All Local Data (Excel)** in Settings lets merchants keep portable offline backups anytime. |
| **Frontend Hosting** | Cloudflare Pages Free | Unlimited bandwidth, 500 builds/month, 25 MB/file max | Static Vite PWA hosted on `*.pages.dev`; OpenCV (~10.8 MB) lazy-loaded well under the 25 MB limit. |
| **OCR Models** | Client WASM + CacheFirst SW | ~4–12 MB compressed `.traineddata.gz` per language | Downloaded lazily only when scanning begins; cached locally in Workbox CacheStorage. |

## Graceful Quota Exhaustion Behavior

When a business quota (e.g., `monthly_invoice_scans`) or Supabase free-tier limit is reached:
1. All local inventory, sales, and ledger data remain intact in IndexedDB.
2. Affected cloud sync or gated actions stop cleanly with an explicit explanation banner (never silently discarding sales or upgrading to paid billing).
3. Users can export all inventory, sales, purchases, and scanned invoice sheets directly to `.xlsx` offline.
