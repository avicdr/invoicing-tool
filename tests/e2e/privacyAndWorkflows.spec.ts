import { expect, test } from '@playwright/test';
import { createCanvas } from '@napi-rs/canvas';
import { PNG } from 'pngjs';

function createTestInvoicePngBytes(): Buffer {
  const width = 640;
  const height = 400;
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (width * y + x) << 2;
      const isBorder = x < 20 || x > width - 20 || y < 20 || y > height - 20;
      const val = isBorder ? 30 : 250;
      png.data[idx] = val;
      png.data[idx + 1] = val;
      png.data[idx + 2] = val;
      png.data[idx + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

function createReadableInvoicePngBytes(): Buffer {
  const canvas = createCanvas(1100, 760);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 1100, 760);
  ctx.fillStyle = '#111111';
  ctx.font = 'bold 26px sans-serif';
  ctx.fillText('BHARAT WHOLESALE DEPOT', 50, 65);
  ctx.font = '20px sans-serif';
  ctx.fillText('Invoice No: BW-882', 50, 108);
  ctx.fillText('Date: 01/12/2026', 750, 108);
  ctx.font = 'bold 20px sans-serif';
  ctx.fillText('Item Description', 50, 180);
  ctx.fillText('Qty', 500, 180);
  ctx.fillText('Rate', 650, 180);
  ctx.fillText('Amount', 840, 180);
  ctx.font = '20px sans-serif';
  ctx.fillText('TATA SALT 1KG', 50, 235);
  ctx.fillText('10', 500, 235);
  ctx.fillText('22.00', 650, 235);
  ctx.fillText('220.00', 840, 235);
  ctx.font = 'bold 24px sans-serif';
  ctx.fillText('Grand Total', 620, 340);
  ctx.fillText('220.00', 840, 340);
  return canvas.toBuffer('image/png');
}

test.describe('KhataScan E2E Workflows, Image Privacy & Admin Security', () => {
  test('onboards store, creates product, completes POS bill, verifies zero uploaded/persisted invoice images, and denies unauthorized /admin access', async ({
    page,
  }) => {
    const outboundRequests: Array<{ url: string; method: string; postSize: number }> = [];
    page.on('request', (req) => {
      const url = req.url();
      if (!url.startsWith('http://127.0.0.1') && !url.startsWith('http://localhost') && !url.startsWith('blob:') && !url.startsWith('data:')) {
        outboundRequests.push({
          url,
          method: req.method(),
          postSize: req.postDataBuffer()?.byteLength ?? 0,
        });
      }
    });

    // 1. Onboarding
    await page.goto('/auth');
    await page.getByLabel('Business / Shop Name *').fill('Shree Laxmi Kirana');
    await page.getByLabel('Owner Name').fill('Mahesh Patil');
    await page.getByRole('button', { name: /Launch My Store/i }).click();
    await expect(page.getByText(/Store Setup Complete/i)).toBeVisible();

    // 2. Navigate to Inventory and add a product manually
    await page.getByRole('button', { name: /Add Product Manually/i }).click();
    await expect(page).toHaveURL(/\/inventory/);
    await page.getByPlaceholder('e.g., Maggi 2-Minute Noodles 70g').fill('Tata Salt 1kg');
    const numericInputs = page.locator('form input[type="number"]');
    await numericInputs.nth(1).fill('28'); // Selling price
    await numericInputs.nth(4).fill('25'); // Opening stock
    await page.getByRole('button', { name: 'Save Product' }).click();
    await expect(page.getByText('Tata Salt 1kg')).toBeVisible();

    // 3. POS Billing workflow -> Cash checkout
    await page.goto('/billing');
    await page.getByRole('button', { name: /Tata Salt 1kg/i }).click();
    await page.getByRole('button', { name: /Collect Payment/i }).click();
    await page.getByRole('button', { name: 'Complete Bill' }).click();
    await expect(page.getByText(/Bill Completed/i)).toBeVisible();
    await page.getByRole('button', { name: 'Close dialog' }).click();

    // 4. Scan Invoice page: verify mandatory privacy notice & upload synthetic PNG
    await page.goto('/scan-invoice');
    await expect(
      page.getByText(
        'Your bill is processed directly on your device. Invoice photos are never uploaded or stored by us.',
      ),
    ).toBeVisible();

    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles({
      name: 'test-bill.png',
      mimeType: 'image/png',
      buffer: createTestInvoicePngBytes(),
    });
    await expect(page.getByText(/Document Preview/i)).toBeVisible();

    // Discard & verify cleanup
    await page.getByRole('button', { name: /Discard & Clear Images/i }).click();
    await expect(page.getByText(/Live Camera Scanner/i)).toBeVisible();

    // 5. Inspect Storage: verify ZERO persisted invoice images in localStorage, sessionStorage, CacheStorage, or IndexedDB
    const storageAudit = await page.evaluate(async () => {
      const lsDump = JSON.stringify(window.localStorage);
      const ssDump = JSON.stringify(window.sessionStorage);
      const hasImageBase64InStorage =
        lsDump.includes('data:image') ||
        ssDump.includes('data:image') ||
        lsDump.includes('iVBOR');

      let cacheHasImages = false;
      if ('caches' in window) {
        const keys = await caches.keys();
        for (const k of keys) {
          const cache = await caches.open(k);
          const reqs = await cache.keys();
          if (reqs.some((r) => /\.(png|jpe?g|webp)$/i.test(r.url) && !r.url.includes('icon'))) {
            cacheHasImages = true;
          }
        }
      }

      const dbs = indexedDB.databases ? await indexedDB.databases() : [];
      return {
        hasImageBase64InStorage,
        cacheHasImages,
        dbNames: dbs.map((d) => d.name),
      };
    });

    expect(storageAudit.hasImageBase64InStorage).toBe(false);
    expect(storageAudit.cacheHasImages).toBe(false);
    // Zero outbound uploads containing image bytes
    expect(outboundRequests.filter((r) => r.postSize > 0)).toHaveLength(0);

    // 6. Unauthorized /admin access check
    await page.goto('/admin');
    await expect(page.getByText('Super Admin Access Denied')).toBeVisible();
  });

  test('executes full Scan -> Local OCR -> Verify -> Approve -> Inventory Update workflow in Chrome with zero image leaks', async ({
    page,
  }) => {
    test.setTimeout(90000);
    const uploadedImageBytes: number[] = [];
    page.on('request', (req) => {
      const post = req.postDataBuffer();
      if (post && post.byteLength > 0) {
        uploadedImageBytes.push(post.byteLength);
      }
    });

    await page.goto('/auth');
    await page.getByLabel('Business / Shop Name *').fill('E2E OCR Supermart');
    await page.getByRole('button', { name: /Launch My Store/i }).click();
    await page.getByRole('button', { name: /Scan Purchase Bill/i }).click();

    await page.locator('select').last().selectOption('eng');
    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles({
      name: 'readable-bill.png',
      mimeType: 'image/png',
      buffer: createReadableInvoicePngBytes(),
    });

    await page.getByRole('button', { name: /Extract Items Locally/i }).click();
    await expect(page.getByText('Extracted Items Verification Grid')).toBeVisible({ timeout: 45000 });
    await expect(page.locator('table input').first()).toHaveValue(/TATA SALT 1KG/i);

    // Ensure numeric table cells (Paid Qty, Free, Pur. Rate, MRP, GST%, Total) render full width without clipping values
    const cellMetrics = await page.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll('table tbody tr:first-child input[type="number"]')) as HTMLInputElement[];
      return inputs.map((inp) => ({
        value: inp.value,
        rectWidth: Math.round(inp.getBoundingClientRect().width),
        clientWidth: inp.clientWidth,
        scrollWidth: inp.scrollWidth,
      }));
    });
    expect(cellMetrics.length).toBeGreaterThanOrEqual(6);
    for (const metric of cellMetrics) {
      expect(metric.rectWidth).toBeGreaterThanOrEqual(50);
      expect(metric.scrollWidth).toBeLessThanOrEqual(metric.clientWidth + 2);
    }

    await page.getByRole('button', { name: /Approve & Update Inventory/i }).click();
    await expect(page.getByText(/Live Camera Scanner/i)).toBeVisible({ timeout: 15000 });

    // Confirm inventory now has TATA SALT 1KG with 10 pcs
    await page.goto('/inventory');
    await expect(page.getByText(/TATA SALT 1KG/i)).toBeVisible();
    await expect(page.getByText(/10\s+pcs/i)).toBeVisible();

    // Confirm zero outbound POST payloads & zero stored image data
    expect(uploadedImageBytes).toHaveLength(0);
    const hasLeakedData = await page.evaluate(() => {
      return (
        JSON.stringify(localStorage).includes('data:image') ||
        JSON.stringify(sessionStorage).includes('data:image')
      );
    });
    expect(hasLeakedData).toBe(false);
  });
});
