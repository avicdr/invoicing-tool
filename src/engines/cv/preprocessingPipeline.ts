import { EphemeralImageSession, createTempCanvas } from '@/lib/privacy/ephemeralImage';
import {
  assessImageQuality,
  toGrayscaleBuffer,
  type ImageQualityReport,
  type PixelBuffer,
  type PreprocessingVariantName,
} from './qualityAssessment';

export interface NormalizedPoint {
  x: number; // 0..1
  y: number; // 0..1
}

export interface DocumentQuad {
  topLeft: NormalizedPoint;
  topRight: NormalizedPoint;
  bottomRight: NormalizedPoint;
  bottomLeft: NormalizedPoint;
  detectedAutomatically: boolean;
}

export interface PreprocessedDocumentResult {
  originalCanvas: HTMLCanvasElement;
  correctedCanvas: HTMLCanvasElement;
  variants: Record<PreprocessingVariantName, HTMLCanvasElement>;
  recommendedVariant: PreprocessingVariantName;
  quality: ImageQualityReport;
  detectedQuad: DocumentQuad;
  usedOpenCv: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cachedCv: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cvLoadingPromise: Promise<any> | null = null;

/**
 * Lazily loads OpenCV.js WASM from /vendor/opencv.js only when scanner/preprocessing runs.
 * Loads via classic script injection to avoid Rollup frozen-namespace wrapping around
 * Emscripten's `Module.then`, and falls back gracefully to null in Node/Vitest.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadOpenCv(): Promise<any | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  if (cachedCv) return cachedCv;
  if (cvLoadingPromise) return cvLoadingPromise;

  cvLoadingPromise = new Promise((resolve) => {
    const stripThenable = (obj: unknown) => {
      if (obj && typeof obj === 'object' && 'then' in obj) {
        try {
          delete (obj as { then?: unknown }).then;
        } catch {
          // ignore
        }
      }
    };

    const win = window as unknown as { cv?: Record<string, unknown> };

    const waitForMat = () => {
      const cvObj = win.cv;
      stripThenable(cvObj);
      if (cvObj && typeof cvObj.Mat === 'function') {
        cachedCv = cvObj;
        resolve(cvObj);
        return;
      }

      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearInterval(poll);
        const readyObj = win.cv;
        stripThenable(readyObj);
        if (ok && readyObj && typeof readyObj.Mat === 'function') {
          cachedCv = readyObj;
          resolve(readyObj);
        } else {
          resolve(null);
        }
      };

      const timeout = setTimeout(() => finish(Boolean(win.cv && typeof win.cv.Mat === 'function')), 4000);
      const poll = setInterval(() => {
        stripThenable(win.cv);
        if (win.cv && typeof win.cv.Mat === 'function') {
          finish(true);
        }
      }, 25);

      if (cvObj && typeof cvObj === 'object') {
        const prev = cvObj.onRuntimeInitialized;
        cvObj.onRuntimeInitialized = () => {
          if (typeof prev === 'function') (prev as () => void)();
          finish(true);
        };
      }
    };

    if (win.cv) {
      waitForMat();
      return;
    }

    const existing = document.querySelector('script[data-khatascan-opencv="true"]');
    if (existing) {
      existing.addEventListener('load', waitForMat, { once: true });
      existing.addEventListener('error', () => resolve(null), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = '/vendor/opencv.js';
    script.async = true;
    script.dataset.khatascanOpencv = 'true';
    script.onload = waitForMat;
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });

  return cvLoadingPromise;
}

export function getDefaultFullQuad(): DocumentQuad {
  return {
    topLeft: { x: 0.02, y: 0.02 },
    topRight: { x: 0.98, y: 0.02 },
    bottomRight: { x: 0.98, y: 0.98 },
    bottomLeft: { x: 0.02, y: 0.98 },
    detectedAutomatically: false,
  };
}

function orderQuadPoints(pts: Array<{ x: number; y: number }>, w: number, h: number): DocumentQuad {
  const bySum = [...pts].sort((a, b) => a.x + a.y - (b.x + b.y));
  const byDiff = [...pts].sort((a, b) => a.y - a.x - (b.y - b.x));
  return {
    topLeft: { x: bySum[0].x / w, y: bySum[0].y / h },
    bottomRight: { x: bySum[3].x / w, y: bySum[3].y / h },
    topRight: { x: byDiff[0].x / w, y: byDiff[0].y / h },
    bottomLeft: { x: byDiff[3].x / w, y: byDiff[3].y / h },
    detectedAutomatically: true,
  };
}

/**
 * Pure pixel-buffer shadow normalization + contrast stretch + adaptive variants.
 * Deterministic and runnable without browser OpenCV WASM for Vitest/benchmarks.
 */
export function buildEnhancedVariantsFromPixels(
  src: PixelBuffer,
): Record<PreprocessingVariantName, PixelBuffer> {
  const { width, height } = src;
  const gray = toGrayscaleBuffer(src);
  const len = width * height;

  // 1. Integral image for fast O(1) local box-mean background estimation (shadow removal)
  const integral = new Float64Array((width + 1) * (height + 1));
  for (let y = 1; y <= height; y++) {
    let rowAcc = 0;
    for (let x = 1; x <= width; x++) {
      rowAcc += gray[(y - 1) * width + (x - 1)];
      integral[y * (width + 1) + x] = integral[(y - 1) * (width + 1) + x] + rowAcc;
    }
  }

  const boxSum = (x0: number, y0: number, x1: number, y1: number) => {
    const cx0 = Math.max(0, x0);
    const cy0 = Math.max(0, y0);
    const cx1 = Math.min(width - 1, x1);
    const cy1 = Math.min(height - 1, y1);
    const stride = width + 1;
    const area = Math.max(1, (cx1 - cx0 + 1) * (cy1 - cy0 + 1));
    const sum =
      integral[(cy1 + 1) * stride + (cx1 + 1)] -
      integral[cy0 * stride + (cx1 + 1)] -
      integral[(cy1 + 1) * stride + cx0] +
      integral[cy0 * stride + cx0];
    return sum / area;
  };

  const bgRadius = Math.max(12, Math.round(Math.min(width, height) * 0.04));
  const localThreshRadius = Math.max(9, Math.round(Math.min(width, height) * 0.02));

  const enhancedData = new Uint8ClampedArray(len * 4);
  const binaryData = new Uint8ClampedArray(len * 4);
  const sharpData = new Uint8ClampedArray(len * 4);

  const normalizedGray = new Uint8Array(len);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const g = gray[idx];
      const bg = boxSum(x - bgRadius, y - bgRadius, x + bgRadius, y + bgRadius);
      // Illumination normalization: remove uneven lighting & shadows while preserving faint ink
      const norm = bg > 15 ? Math.min(255, Math.max(0, Math.round((g / bg) * 238))) : g;
      // Gentle contrast curve
      const stretched = Math.min(255, Math.max(0, Math.round(((norm - 24) / 215) * 255)));
      normalizedGray[idx] = stretched;

      const p = idx * 4;
      enhancedData[p] = stretched;
      enhancedData[p + 1] = stretched;
      enhancedData[p + 2] = stretched;
      enhancedData[p + 3] = 255;

      // Adaptive local threshold (Bradley-Roth style)
      const localMean = boxSum(
        x - localThreshRadius,
        y - localThreshRadius,
        x + localThreshRadius,
        y + localThreshRadius,
      );
      const bin = g < localMean * 0.87 ? 0 : 255;
      binaryData[p] = bin;
      binaryData[p + 1] = bin;
      binaryData[p + 2] = bin;
      binaryData[p + 3] = 255;
    }
  }

  // Soft unsharp mask on normalizedGray for small thermal/dot-matrix text
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const c = normalizedGray[idx];
      let out = c;
      if (x > 0 && x < width - 1 && y > 0 && y < height - 1) {
        const blur =
          (normalizedGray[idx - 1] +
            normalizedGray[idx + 1] +
            normalizedGray[idx - width] +
            normalizedGray[idx + width] +
            c * 2) /
          6;
        out = Math.min(255, Math.max(0, Math.round(c + 0.7 * (c - blur))));
      }
      const p = idx * 4;
      sharpData[p] = out;
      sharpData[p + 1] = out;
      sharpData[p + 2] = out;
      sharpData[p + 3] = 255;
    }
  }

  return {
    enhancedGray: { width, height, data: enhancedData },
    adaptiveBinary: { width, height, data: binaryData },
    softSharpened: { width, height, data: sharpData },
  };
}

function pixelBufferToCanvas(
  buf: PixelBuffer,
  session: EphemeralImageSession,
): HTMLCanvasElement {
  const canvas = createTempCanvas(buf.width, buf.height, session);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    const imgData = new ImageData(new Uint8ClampedArray(buf.data), buf.width, buf.height);
    ctx.putImageData(imgData, 0, 0);
  }
  return canvas;
}

export async function runDocumentPreprocessing(
  sourceCanvas: HTMLCanvasElement,
  session: EphemeralImageSession,
  manualQuad?: DocumentQuad | null,
): Promise<PreprocessedDocumentResult> {
  const cv = await loadOpenCv();
  let usedOpenCv = false;
  let detectedQuad = manualQuad ?? getDefaultFullQuad();
  let correctedCanvas = sourceCanvas;

  if (cv && sourceCanvas.width > 64 && sourceCanvas.height > 64) {
    const srcMat = session.registerMat(cv.imread(sourceCanvas));
    const grayMat = session.registerMat(new cv.Mat());
    const blurred = session.registerMat(new cv.Mat());
    const edged = session.registerMat(new cv.Mat());
    const contours = session.registerMat(new cv.MatVector());
    const hierarchy = session.registerMat(new cv.Mat());

    try {
      cv.cvtColor(srcMat, grayMat, cv.COLOR_RGBA2GRAY);
      if (!manualQuad) {
        cv.GaussianBlur(grayMat, blurred, new cv.Size(5, 5), 0);
        cv.Canny(blurred, edged, 60, 180);
        cv.findContours(edged, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

        let bestArea = 0;
        let bestQuadPts: Array<{ x: number; y: number }> | null = null;
        const imgArea = sourceCanvas.width * sourceCanvas.height;

        for (let i = 0; i < contours.size(); i++) {
          const cnt = contours.get(i);
          const area = cv.contourArea(cnt);
          if (area < imgArea * 0.25) {
            cnt.delete();
            continue;
          }
          const peri = cv.arcLength(cnt, true);
          const approx = new cv.Mat();
          cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
          if (approx.rows === 4 && area > bestArea) {
            bestArea = area;
            bestQuadPts = [
              { x: approx.data32S[0], y: approx.data32S[1] },
              { x: approx.data32S[2], y: approx.data32S[3] },
              { x: approx.data32S[4], y: approx.data32S[5] },
              { x: approx.data32S[6], y: approx.data32S[7] },
            ];
          }
          approx.delete();
          cnt.delete();
        }

        if (bestQuadPts) {
          detectedQuad = orderQuadPoints(bestQuadPts, sourceCanvas.width, sourceCanvas.height);
        }
      }

      // Apply perspective transform if quad is meaningfully cropped or adjusted
      const hasPerspectiveCrop =
        manualQuad !== undefined && manualQuad !== null
          ? true
          : detectedQuad.detectedAutomatically;

      if (hasPerspectiveCrop) {
        const w = sourceCanvas.width;
        const h = sourceCanvas.height;
        const tl = { x: detectedQuad.topLeft.x * w, y: detectedQuad.topLeft.y * h };
        const tr = { x: detectedQuad.topRight.x * w, y: detectedQuad.topRight.y * h };
        const br = { x: detectedQuad.bottomRight.x * w, y: detectedQuad.bottomRight.y * h };
        const bl = { x: detectedQuad.bottomLeft.x * w, y: detectedQuad.bottomLeft.y * h };

        const outW = Math.max(
          100,
          Math.round(Math.max(Math.hypot(br.x - bl.x, br.y - bl.y), Math.hypot(tr.x - tl.x, tr.y - tl.y))),
        );
        const outH = Math.max(
          100,
          Math.round(Math.max(Math.hypot(tr.x - br.x, tr.y - br.y), Math.hypot(tl.x - bl.x, tl.y - bl.y))),
        );

        const srcTri = session.registerMat(
          cv.matFromArray(4, 1, cv.CV_32FC2, [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y]),
        );
        const dstTri = session.registerMat(
          cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, outW, 0, outW, outH, 0, outH]),
        );
        const M = session.registerMat(cv.getPerspectiveTransform(srcTri, dstTri));
        const warped = session.registerMat(new cv.Mat());
        cv.warpPerspective(srcMat, warped, M, new cv.Size(outW, outH), cv.INTER_CUBIC);

        correctedCanvas = createTempCanvas(outW, outH, session);
        cv.imshow(correctedCanvas, warped);
      }
      usedOpenCv = true;
    } catch {
      // Fall back safely to source canvas if OpenCV contour/warp fails
      correctedCanvas = sourceCanvas;
    }
  } else if (manualQuad) {
    // Manual crop rectangle fallback when OpenCV WASM is unavailable
    const minX = Math.max(0, Math.min(manualQuad.topLeft.x, manualQuad.bottomLeft.x)) * sourceCanvas.width;
    const minY = Math.max(0, Math.min(manualQuad.topLeft.y, manualQuad.topRight.y)) * sourceCanvas.height;
    const maxX = Math.min(1, Math.max(manualQuad.topRight.x, manualQuad.bottomRight.x)) * sourceCanvas.width;
    const maxY = Math.min(1, Math.max(manualQuad.bottomLeft.y, manualQuad.bottomRight.y)) * sourceCanvas.height;
    const cw = Math.max(32, Math.round(maxX - minX));
    const ch = Math.max(32, Math.round(maxY - minY));
    correctedCanvas = createTempCanvas(cw, ch, session);
    const cctx = correctedCanvas.getContext('2d', { willReadFrequently: true });
    cctx?.drawImage(sourceCanvas, minX, minY, cw, ch, 0, 0, cw, ch);
  }

  const ctx = correctedCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Unable to read corrected image pixels');
  const imgData = ctx.getImageData(0, 0, correctedCanvas.width, correctedCanvas.height);
  const pixelBuf: PixelBuffer = {
    width: imgData.width,
    height: imgData.height,
    data: session.registerBuffer(new Uint8ClampedArray(imgData.data)),
  };

  let quality = assessImageQuality(pixelBuf);

  // Deskew if needed (>= 1.5 degrees)
  if (Math.abs(quality.estimatedSkewDeg) >= 1.5) {
    const deskewed = createTempCanvas(correctedCanvas.width, correctedCanvas.height, session);
    const dctx = deskewed.getContext('2d', { willReadFrequently: true });
    if (dctx) {
      dctx.fillStyle = '#ffffff';
      dctx.fillRect(0, 0, deskewed.width, deskewed.height);
      dctx.translate(deskewed.width / 2, deskewed.height / 2);
      dctx.rotate((-quality.estimatedSkewDeg * Math.PI) / 180);
      dctx.drawImage(correctedCanvas, -correctedCanvas.width / 2, -correctedCanvas.height / 2);
      correctedCanvas = deskewed;
      const dData = dctx.getImageData(0, 0, correctedCanvas.width, correctedCanvas.height);
      pixelBuf.width = dData.width;
      pixelBuf.height = dData.height;
      pixelBuf.data = session.registerBuffer(new Uint8ClampedArray(dData.data));
      quality = assessImageQuality(pixelBuf);
    }
  }

  const variantBuffers = buildEnhancedVariantsFromPixels(pixelBuf);
  const variants: Record<PreprocessingVariantName, HTMLCanvasElement> = {
    enhancedGray: pixelBufferToCanvas(variantBuffers.enhancedGray, session),
    adaptiveBinary: pixelBufferToCanvas(variantBuffers.adaptiveBinary, session),
    softSharpened: pixelBufferToCanvas(variantBuffers.softSharpened, session),
  };

  return {
    originalCanvas: sourceCanvas,
    correctedCanvas,
    variants,
    recommendedVariant: quality.recommendedVariant,
    quality,
    detectedQuad,
    usedOpenCv,
  };
}
