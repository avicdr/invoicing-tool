export interface BoundingBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OcrWord {
  text: string;
  confidence: number; // 0..100
  bbox: BoundingBox;
}

export interface OcrLine {
  text: string;
  confidence: number;
  bbox: BoundingBox;
  words: OcrWord[];
}

export interface OcrBlock {
  text: string;
  confidence: number;
  bbox: BoundingBox;
  lines: OcrLine[];
}

export type OcrPsmMode = '3' | '4' | '6' | '7' | '11';

export interface OcrProgress {
  stage: string;
  progress: number; // 0..1
}

export interface OcrRecognizeOptions {
  psm?: OcrPsmMode;
  rectangle?: { left: number; top: number; width: number; height: number };
  preserveInterwordSpaces?: boolean;
  whitelist?: string;
}

export type OcrImageInput = HTMLCanvasElement | Buffer | Uint8Array | Blob;

export interface OcrResult {
  engineId: string;
  text: string;
  confidence: number;
  blocks: OcrBlock[];
  lines: OcrLine[];
  words: OcrWord[];
  latencyMs: number;
}

export interface IOcrEngine {
  readonly id: string;
  readonly name: string;
  readonly supportsLanguages: string[];
  initialize(
    languages: string[],
    onProgress?: (progress: OcrProgress) => void,
  ): Promise<void>;
  recognize(image: OcrImageInput, options?: OcrRecognizeOptions): Promise<OcrResult>;
  terminate(): Promise<void>;
}
