import type { Worker, PSM } from 'tesseract.js';
import type {
  IOcrEngine,
  OcrBlock,
  OcrImageInput,
  OcrLine,
  OcrProgress,
  OcrRecognizeOptions,
  OcrResult,
  OcrWord,
} from './types';

export class TesseractOcrEngine implements IOcrEngine {
  public readonly id = 'tesseract-wasm';
  public readonly name = 'Tesseract.js WASM (eng + hin)';
  public readonly supportsLanguages = ['eng', 'hin', 'eng+hin'];

  private worker: Worker | null = null;
  private activeLanguagesKey = '';
  private progressCb?: (progress: OcrProgress) => void;
  private isDisposed = false;

  public async initialize(
    languages: string[],
    onProgress?: (progress: OcrProgress) => void,
  ): Promise<void> {
    this.progressCb = onProgress;
    this.isDisposed = false;
    const langList = languages.length > 0 ? languages : ['eng'];
    const langKey = langList.join('+');

    if (this.worker && this.activeLanguagesKey === langKey) {
      return;
    }

    if (this.worker) {
      await this.worker.terminate();
      this.worker = null;
    }

    const { createWorker, OEM } = await import('tesseract.js');
    this.worker = await createWorker(langKey, OEM.LSTM_ONLY, {
      logger: (msg) => {
        if (this.progressCb && !this.isDisposed) {
          this.progressCb({
            stage: msg.status || 'Recognizing text',
            progress: typeof msg.progress === 'number' ? msg.progress : 0,
          });
        }
      },
    });
    this.activeLanguagesKey = langKey;
  }

  public async recognize(
    image: OcrImageInput,
    options: OcrRecognizeOptions = {},
  ): Promise<OcrResult> {
    if (!this.worker) {
      await this.initialize(['eng']);
    }
    if (!this.worker) {
      throw new Error('Tesseract worker failed to initialize.');
    }

    const start = performance.now();
    const psm = (options.psm ?? '6') as unknown as PSM;
    await this.worker.setParameters({
      tessedit_pageseg_mode: psm,
      preserve_interword_spaces: options.preserveInterwordSpaces === false ? '0' : '1',
      ...(options.whitelist ? { tessedit_char_whitelist: options.whitelist } : {}),
    });

    const recognizeOpts = options.rectangle ? { rectangle: options.rectangle } : {};
    const { data } = await this.worker.recognize(
      image as Parameters<Worker['recognize']>[0],
      recognizeOpts,
      { text: true, blocks: true },
    );

    const blocks: OcrBlock[] = [];
    const allLines: OcrLine[] = [];
    const allWords: OcrWord[] = [];

    const rawBlocks = data.blocks ?? [];
    for (const blk of rawBlocks) {
      const blkLines: OcrLine[] = [];
      for (const para of blk.paragraphs ?? []) {
        for (const line of para.lines ?? []) {
          const lineWords: OcrWord[] = (line.words ?? [])
            .filter((w) => w.text && w.text.trim().length > 0)
            .map((w) => ({
              text: w.text.trim(),
              confidence: w.confidence,
              bbox: { ...w.bbox },
            }));

          if (lineWords.length > 0 || (line.text && line.text.trim().length > 0)) {
            const parsedLine: OcrLine = {
              text: line.text.trim(),
              confidence: line.confidence,
              bbox: { ...line.bbox },
              words: lineWords,
            };
            blkLines.push(parsedLine);
            allLines.push(parsedLine);
            allWords.push(...lineWords);
          }
        }
      }
      if (blkLines.length > 0) {
        blocks.push({
          text: blk.text.trim(),
          confidence: blk.confidence,
          bbox: { ...blk.bbox },
          lines: blkLines,
        });
      }
    }

    const latencyMs = Number((performance.now() - start).toFixed(1));
    return {
      engineId: this.id,
      text: data.text ?? '',
      confidence: data.confidence ?? 0,
      blocks,
      lines: allLines,
      words: allWords,
      latencyMs,
    };
  }

  public async terminate(): Promise<void> {
    this.isDisposed = true;
    if (this.worker) {
      await this.worker.terminate();
      this.worker = null;
      this.activeLanguagesKey = '';
    }
  }
}
