import { EphemeralImageSession, createTempCanvas } from '@/lib/privacy/ephemeralImage';

/**
 * Parses JPEG EXIF orientation tag (0x0112) directly from an in-memory buffer.
 * Returns 1 (normal) if not JPEG or no orientation tag found.
 */
export function parseExifOrientation(buffer: ArrayBuffer): number {
  const view = new DataView(buffer);
  if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) {
    return 1;
  }

  let offset = 2;
  while (offset + 4 < view.byteLength) {
    const marker = view.getUint16(offset, false);
    offset += 2;
    if (marker === 0xffe1) {
      // APP1 EXIF marker
      if (offset + 10 >= view.byteLength) return 1;
      // Check "Exif\0\0"
      if (view.getUint32(offset + 2, false) !== 0x45786966) {
        return 1;
      }
      const tiffStart = offset + 8;
      if (tiffStart + 8 >= view.byteLength) return 1;
      const littleEndian = view.getUint16(tiffStart, false) === 0x4949;
      const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
      const ifdStart = tiffStart + firstIfdOffset;
      if (ifdStart + 2 >= view.byteLength) return 1;
      const entries = view.getUint16(ifdStart, littleEndian);
      for (let i = 0; i < entries; i++) {
        const entryOffset = ifdStart + 2 + i * 12;
        if (entryOffset + 12 > view.byteLength) break;
        const tag = view.getUint16(entryOffset, littleEndian);
        if (tag === 0x0112) {
          const val = view.getUint16(entryOffset + 8, littleEndian);
          return val >= 1 && val <= 8 ? val : 1;
        }
      }
      return 1;
    } else if ((marker & 0xff00) !== 0xff00) {
      break;
    } else {
      const segLen = view.getUint16(offset, false);
      if (segLen < 2) break;
      offset += segLen;
    }
  }
  return 1;
}

export async function decodeImageFileToCanvas(
  file: Blob,
  session: EphemeralImageSession,
  maxDimension = 2200,
): Promise<HTMLCanvasElement> {
  const buffer = await file.arrayBuffer();
  const byteView = session.registerBuffer(new Uint8Array(buffer));
  const orientation = parseExifOrientation(byteView.buffer as ArrayBuffer);

  const bitmap = session.registerBitmap(await createImageBitmap(file));
  const srcW = bitmap.width;
  const srcH = bitmap.height;

  const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
  const drawW = Math.max(1, Math.round(srcW * scale));
  const drawH = Math.max(1, Math.round(srcH * scale));

  const swapped = orientation >= 5 && orientation <= 8;
  const outW = swapped ? drawH : drawW;
  const outH = swapped ? drawW : drawH;

  const canvas = createTempCanvas(outW, outH, session);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Unable to acquire 2D canvas context');

  ctx.save();
  switch (orientation) {
    case 2:
      ctx.transform(-1, 0, 0, 1, outW, 0);
      break;
    case 3:
      ctx.transform(-1, 0, 0, -1, outW, outH);
      break;
    case 4:
      ctx.transform(1, 0, 0, -1, 0, outH);
      break;
    case 5:
      ctx.transform(0, 1, 1, 0, 0, 0);
      break;
    case 6:
      ctx.transform(0, 1, -1, 0, outW, 0);
      break;
    case 7:
      ctx.transform(0, -1, -1, 0, outW, outH);
      break;
    case 8:
      ctx.transform(0, -1, 1, 0, 0, outH);
      break;
    default:
      break;
  }
  ctx.drawImage(bitmap, 0, 0, drawW, drawH);
  ctx.restore();

  return canvas;
}

export async function renderPdfToCanvases(
  file: Blob,
  session: EphemeralImageSession,
  maxPages = 8,
): Promise<HTMLCanvasElement[]> {
  const pdfjs = await import('pdfjs-dist');
  // Use module worker bundled by Vite via URL
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/build/pdf.worker.min.mjs',
      import.meta.url,
    ).toString();
  }

  const buffer = await file.arrayBuffer();
  const data = session.registerBuffer(new Uint8Array(buffer));
  const loadingTask = pdfjs.getDocument({ data });
  const pdf = await loadingTask.promise;
  const canvases: HTMLCanvasElement[] = [];

  try {
    const count = Math.min(pdf.numPages, maxPages);
    for (let pageNo = 1; pageNo <= count; pageNo++) {
      const page = await pdf.getPage(pageNo);
      try {
        const viewport = page.getViewport({ scale: 2.0 });
        const canvas = createTempCanvas(viewport.width, viewport.height, session);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Failed to create PDF render canvas');
        await page.render({ canvasContext: ctx, viewport }).promise;
        canvases.push(canvas);
      } finally {
        page.cleanup();
      }
    }
  } finally {
    await pdf.destroy();
  }

  return canvases;
}

export function rotateCanvasBy90(
  source: HTMLCanvasElement,
  clockwiseSteps: number,
  session: EphemeralImageSession,
): HTMLCanvasElement {
  const steps = ((clockwiseSteps % 4) + 4) % 4;
  if (steps === 0) return source;
  const swap = steps === 1 || steps === 3;
  const dest = createTempCanvas(
    swap ? source.height : source.width,
    swap ? source.width : source.height,
    session,
  );
  const ctx = dest.getContext('2d', { willReadFrequently: true });
  if (!ctx) return source;
  ctx.save();
  ctx.translate(dest.width / 2, dest.height / 2);
  ctx.rotate((steps * Math.PI) / 2);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  ctx.restore();
  return dest;
}
