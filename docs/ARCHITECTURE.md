# System & Document Intelligence Architecture

## 1. Local-First Layered Architecture

```
React UI (Customer App + Protected /admin Console)
  ↓
Domain Services (Inventory, POS, Khata, Excel, Entitlements)
  ↓
Client Engines (CV Preprocessing, Adaptive OCR, Layout Parser, Decimal Validator, Product Matcher)
  ↓
Local IndexedDB (Dexie.js — Structured Data & Pending Sync Queue ONLY)
  ↓
Idempotent UUID Sync Engine
  ↓
Supabase PostgreSQL (45 RLS Tables + Atomic SECURITY DEFINER RPCs)
```

## 2. OCR Engine Selection & ONNX PP-OCR Evaluation

KhataScan defines a pluggable `IOcrEngine` interface (`src/engines/ocr/types.ts`) with two adapters:
1. **`TesseractOcrEngine` (Primary)**: Uses `tesseract.js` v6 WebAssembly + LSTM (`eng`, `hin`, `eng+hin`), returning word-level bounding boxes, word confidences, and configurable Page Segmentation Modes (`PSM 3/4/6/7/11`). Language packs download lazily on demand and are cached by Workbox for offline reuse.
2. **`OnnxPpOcrEngine` (Optional Adapter)**: Uses `onnxruntime-web` with automatic WebGPU → WASM fallback and CTC greedy decoding. Investigation notes:
   - Browser-compatible PP-OCRv4 English + Devanagari detection/recognition ONNX bundles plus character dictionaries require ~12–28 MB of additional static model weights and do not ship bundled Hindi+English joint recognition parity out of the box without separate multi-script models.
   - Therefore, ONNX PP-OCR is kept strictly optional behind `OnnxPpOcrEngine` (never mandatory, zero initial bundle bloat) while `TesseractOcrEngine` serves as the default benchmarked primary engine.

## 3. Adaptive 4-Pass Invoice Extraction Pipeline

1. **Pass 1**: Full corrected page recognition (`enhancedGray`, `PSM 3`) to locate supplier headers, GSTIN, invoice number, dates, and table boundaries.
2. **Pass 2**: Focused crop to the detected product table region (`softSharpened`, `1.25x` scale, `PSM 6`) for cleaner column separation.
3. **Pass 3**: Selective row-strip reprocessing (`1.75x` scale, `PSM 7`, alternative contrast variant) ONLY on rows with confidence `< 72%`, missing numerics, or arithmetic discrepancies.
4. **Pass 4**: Cross-check candidates with `validateInvoiceFinancials` (`Decimal.js`) and `matchExtractedProduct` (`Fuse.js` + strict package size compatibility check).

## 4. Future Payment Gateway Compatibility

`src/services/entitlementService.ts` and `business_subscriptions.source` support `MANUAL`, `COMPLIMENTARY`, `TRIAL`, `PROMOTIONAL`, `RAZORPAY`, and `OTHER` without storing payment secrets today. Future Razorpay webhooks will verify signatures server-side and update the same `business_subscriptions` + `subscription_history` tables without altering entitlement resolution.
