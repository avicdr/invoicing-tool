import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'node:path';

/**
 * Local Vite dev middleware mirroring api/gemini-ocr.ts so `npm run dev` uses
 * server-side GEMINI_API_KEY from `.env` without bundling any key into client JS.
 */
function devGeminiOcrPlugin(): Plugin {
  return {
    name: 'khatascan-dev-gemini-ocr',
    configureServer(server) {
      const env = loadEnv('development', process.cwd(), '');
      const geminiApiKey = (env.GEMINI_API_KEY || process.env.GEMINI_API_KEY || '').trim();

      server.middlewares.use('/api/gemini-ocr', async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'application/json');

        const {
          ALLOWED_GEMINI_MODELS,
          DEFAULT_GEMINI_MODEL,
          buildGeminiGenerateContentPayload,
          buildGeminiProductLabelPayload,
        } = await import('./src/engines/ocr/geminiProtocol.mjs');

        if (req.method === 'GET') {
          res.statusCode = 200;
          res.end(
            JSON.stringify({
              available: Boolean(geminiApiKey),
            }),
          );
          return;
        }

        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end(JSON.stringify({ error: 'Method not allowed' }));
          return;
        }

        if (!geminiApiKey) {
          res.statusCode = 503;
          res.end(
            JSON.stringify({
              error: 'GEMINI_API_KEY is not configured in local .env.',
              code: 'GEMINI_NOT_CONFIGURED',
            }),
          );
          return;
        }

        try {
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          for await (const chunk of req) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.length;
            if (totalBytes > 10 * 1024 * 1024) {
              res.statusCode = 413;
              res.end(JSON.stringify({ error: 'Payload too large' }));
              return;
            }
            chunks.push(buf);
          }

          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
            images?: Array<{ mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; data: string }>;
            model?: string;
            detail?: 'eco' | 'high';
            mode?: 'invoice' | 'product_label';
            languageHint?: string;
          };

          const rawImages = Array.isArray(body.images) ? body.images.slice(0, 6) : [];
          const cleanImages = rawImages
            .filter(
              (img): img is { mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; data: string } =>
                Boolean(img) &&
                typeof img.data === 'string' &&
                img.data.length > 0 &&
                ['image/jpeg', 'image/png', 'image/webp'].includes(img.mimeType),
            )
            .map((img) => ({ mimeType: img.mimeType, data: img.data }));

          if (cleanImages.length === 0) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: 'At least one invoice image page is required.' }));
            return;
          }

          const requestedModel = typeof body.model === 'string' ? body.model : DEFAULT_GEMINI_MODEL;
          const resolvedModel = (ALLOWED_GEMINI_MODELS as readonly string[]).includes(requestedModel)
            ? requestedModel
            : DEFAULT_GEMINI_MODEL;

          const payload =
            body.mode === 'product_label'
              ? buildGeminiProductLabelPayload(cleanImages[0])
              : buildGeminiGenerateContentPayload(
                  cleanImages,
                  typeof body.languageHint === 'string' ? body.languageHint : 'eng+hin',
                  body.detail === 'high' ? 'high' : 'eco',
                );

          const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
            resolvedModel,
          )}:generateContent`;

          const upstream = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': geminiApiKey,
            },
            body: JSON.stringify(payload),
          });

          const upstreamJson = (await upstream.json().catch(() => null)) as Record<
            string,
            unknown
          > | null;

          if (!upstream.ok || !upstreamJson) {
            const message =
              (upstreamJson?.error as { message?: string } | undefined)?.message ||
              `Gemini API error (${upstream.status})`;
            res.statusCode = upstream.status || 502;
            res.end(JSON.stringify({ error: message }));
            return;
          }

          res.statusCode = 200;
          res.end(JSON.stringify(upstreamJson));
        } catch (err) {
          res.statusCode = 500;
          res.end(
            JSON.stringify({
              error: err instanceof Error ? err.message : 'Local Gemini OCR proxy error',
            }),
          );
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [
    devGeminiOcrPlugin(),
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icons/icon.svg'],
      manifest: {
        name: 'KhataScan — Inventory & POS Billing',
        short_name: 'KhataScan',
        description:
          'Zero-cost offline-first inventory management, local OCR invoice scanning, and POS billing.',
        theme_color: '#0F766E',
        background_color: '#F8FAFC',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        icons: [
          {
            src: '/icons/icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        globPatterns: ['**/*.{js,css,html,svg,woff2,woff}'],
        globIgnores: ['**/vendor/opencv.js'],
        maximumFileSizeToCacheInBytes: 12 * 1024 * 1024,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            // Never cache stateless OCR API proxy calls
            urlPattern: /^\/api\/.*/i,
            handler: 'NetworkOnly',
          },
          {
            // Cache lazy-loaded OpenCV WASM asset ONLY after first scanner use
            urlPattern: /\/vendor\/opencv\.js$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'opencv-wasm-on-demand-v1',
              expiration: {
                maxEntries: 2,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
            },
          },
          {
            // Cache ONLY public OCR language models and Tesseract core WASM on demand
            urlPattern: /^https:\/\/cdn\.jsdelivr\.net\/npm\/tesseract\.js.*|^https:\/\/tessdata\.projectnaptha\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'ocr-public-model-assets-v1',
              expiration: {
                maxEntries: 16,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            // Never cache Supabase REST/RPC/Auth traffic or uploaded blobs
            urlPattern: /^https:\/\/.*\.supabase\.co\/.*/i,
            handler: 'NetworkOnly',
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  optimizeDeps: {
    exclude: ['tesseract.js', 'onnxruntime-web'],
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-router-dom'],
          'vendor-query': ['@tanstack/react-query', 'zustand', 'dexie'],
          'vendor-charts': ['recharts'],
          'vendor-spreadsheet': ['xlsx', 'jspdf', 'jspdf-autotable'],
        },
      },
    },
  },
});
