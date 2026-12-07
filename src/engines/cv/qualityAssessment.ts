export type QualityIssueCode =
  | 'BLURRY'
  | 'EXCESSIVE_GLARE'
  | 'LOW_CONTRAST'
  | 'LOW_RESOLUTION'
  | 'SKEWED'
  | 'DARK_SHADOWS';

export type PreprocessingVariantName = 'enhancedGray' | 'adaptiveBinary' | 'softSharpened';

export interface ImageQualityReport {
  width: number;
  height: number;
  blurVariance: number;
  glareRatio: number;
  meanLuma: number;
  contrastSpread: number;
  estimatedSkewDeg: number;
  isAcceptable: boolean;
  shouldRecommendRetake: boolean;
  issues: Array<{
    code: QualityIssueCode;
    severity: 'warning' | 'critical';
    message: string;
  }>;
  recommendedVariant: PreprocessingVariantName;
}

export interface PixelBuffer {
  width: number;
  height: number;
  data: Uint8ClampedArray; // RGBA
}

export function toGrayscaleBuffer(img: PixelBuffer): Uint8Array {
  const { width, height, data } = img;
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
  }
  return gray;
}

/**
 * Estimates horizontal text skew angle in degrees within [-10, +10]
 * using projection profile variance across thresholded edge pixels.
 */
export function estimateSkewAngleDeg(gray: Uint8Array, width: number, height: number): number {
  const step = Math.max(1, Math.floor(Math.max(width, height) / 480));
  const sw = Math.floor(width / step);
  const sh = Math.floor(height / step);
  if (sw < 32 || sh < 32) return 0;

  // Binary edge/ink mask at sampled resolution
  const ink = new Uint8Array(sw * sh);
  let sum = 0;
  for (let y = 0; y < sh; y++) {
    const sy = y * step * width;
    for (let x = 0; x < sw; x++) {
      sum += gray[sy + x * step];
    }
  }
  const thresh = (sum / (sw * sh)) * 0.85;
  for (let y = 0; y < sh; y++) {
    const sy = y * step * width;
    for (let x = 0; x < sw; x++) {
      ink[y * sw + x] = gray[sy + x * step] < thresh ? 1 : 0;
    }
  }

  let bestAngle = 0;
  let bestScore = -1;
  const cx = sw / 2;
  const cy = sh / 2;

  for (let deg = -8; deg <= 8; deg += 0.5) {
    const rad = (deg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    const rowSums = new Float64Array(sh);

    for (let y = 0; y < sh; y++) {
      const dy = y - cy;
      for (let x = 0; x < sw; x++) {
        if (ink[y * sw + x] === 0) continue;
        const ry = Math.round((x - cx) * sinA + dy * cosA + cy);
        if (ry >= 0 && ry < sh) {
          rowSums[ry] += 1;
        }
      }
    }

    let variance = 0;
    for (let y = 0; y < sh; y++) {
      variance += rowSums[y] * rowSums[y];
    }
    if (variance > bestScore) {
      bestScore = variance;
      bestAngle = deg;
    }
  }

  // Invert sign so return value represents clockwise document tilt (+deg = tilted CW),
  // meaning rotating by -estimatedSkewDeg restores horizontal alignment.
  return Math.abs(bestAngle) < 0.8 ? 0 : -bestAngle;
}

export function assessImageQuality(img: PixelBuffer): ImageQualityReport {
  const { width, height } = img;
  const gray = toGrayscaleBuffer(img);
  const total = gray.length;

  // Sample grid for Laplacian variance & histogram
  const stride = Math.max(1, Math.floor(Math.min(width, height) / 400));
  let lapSum = 0;
  let lapSqSum = 0;
  let lapCount = 0;

  let glarePixels = 0;
  let darkPixels = 0;
  let lumaSum = 0;
  let sampleCount = 0;
  const hist = new Uint32Array(256);

  for (let y = 1; y < height - 1; y += stride) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += stride) {
      const idx = row + x;
      const val = gray[idx];
      hist[val] += 1;
      lumaSum += val;
      sampleCount += 1;
      if (val >= 250) glarePixels += 1;
      if (val <= 55) darkPixels += 1;

      const lap =
        gray[idx - width] +
        gray[idx + width] +
        gray[idx - 1] +
        gray[idx + 1] -
        4 * val;
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCount += 1;
    }
  }

  const lapMean = lapCount > 0 ? lapSum / lapCount : 0;
  const blurVariance = lapCount > 0 ? lapSqSum / lapCount - lapMean * lapMean : 0;
  const glareRatio = sampleCount > 0 ? glarePixels / sampleCount : 0;
  const darkRatio = sampleCount > 0 ? darkPixels / sampleCount : 0;
  const meanLuma = sampleCount > 0 ? lumaSum / sampleCount : 128;

  // Compute 5th and 95th percentile contrast spread
  let p5 = 0;
  let p95 = 255;
  let acc = 0;
  const target5 = sampleCount * 0.05;
  const target95 = sampleCount * 0.95;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc <= target5) p5 = v;
    if (acc <= target95) p95 = v;
  }
  const contrastSpread = p95 - p5;
  const estimatedSkewDeg = estimateSkewAngleDeg(gray, width, height);

  const issues: ImageQualityReport['issues'] = [];

  if (Math.min(width, height) < 500 || total < 320000) {
    issues.push({
      code: 'LOW_RESOLUTION',
      severity: 'critical',
      message: 'Image resolution is too low to read small GST/rate numbers reliably.',
    });
  }

  if (blurVariance < 55) {
    issues.push({
      code: 'BLURRY',
      severity: blurVariance < 28 ? 'critical' : 'warning',
      message: 'Photo appears blurry or out of focus. Hold steady or tap to focus before retaking.',
    });
  }

  if (glareRatio > 0.35) {
    issues.push({
      code: 'EXCESSIVE_GLARE',
      severity: glareRatio > 0.55 ? 'critical' : 'warning',
      message: 'Strong flash reflection or glare detected on the paper surface.',
    });
  }

  if (contrastSpread < 45) {
    issues.push({
      code: 'LOW_CONTRAST',
      severity: contrastSpread < 25 ? 'critical' : 'warning',
      message: 'Very faint print or low contrast detected; using gentle grayscale enhancement.',
    });
  }

  if (darkRatio > 0.35 && meanLuma < 105) {
    issues.push({
      code: 'DARK_SHADOWS',
      severity: 'warning',
      message: 'Heavy shadows or low lighting detected; shadow normalization will be applied.',
    });
  }

  if (Math.abs(estimatedSkewDeg) >= 2.0) {
    issues.push({
      code: 'SKEWED',
      severity: 'warning',
      message: `Document is tilted by ~${estimatedSkewDeg.toFixed(1)}°; automatic deskew will run.`,
    });
  }

  const criticalCount = issues.filter((i) => i.severity === 'critical').length;
  const shouldRecommendRetake = criticalCount > 0;

  // Choose default variant adaptively (never aggressively binarize faint/colored bills!)
  let recommendedVariant: PreprocessingVariantName = 'enhancedGray';
  if (darkRatio > 0.25 && contrastSpread >= 65) {
    recommendedVariant = 'adaptiveBinary';
  } else if (contrastSpread < 65 || meanLuma < 110) {
    recommendedVariant = 'enhancedGray';
  } else if (blurVariance >= 55 && blurVariance < 140) {
    recommendedVariant = 'softSharpened';
  }

  return {
    width,
    height,
    blurVariance: Number(blurVariance.toFixed(2)),
    glareRatio: Number(glareRatio.toFixed(3)),
    meanLuma: Number(meanLuma.toFixed(1)),
    contrastSpread,
    estimatedSkewDeg,
    isAcceptable: !shouldRecommendRetake,
    shouldRecommendRetake,
    issues,
    recommendedVariant,
  };
}
