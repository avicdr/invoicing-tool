/**
 * Ephemeral in-memory resource tracker for invoice photos and scan canvases.
 * Guarantees deterministic cleanup in try/finally blocks upon completion,
 * cancellation, error, or inactivity timeout.
 *
 * NOTE: JavaScript/browser GC cannot provide forensic memory erasure guarantees,
 * so this class focuses on immediate release of object URLs, ImageBitmaps,
 * OpenCV Mats, canvas backing stores, typed arrays, and temporary workers.
 */
export interface DisposableMat {
  delete(): void;
}

export interface TerminableWorker {
  terminate(): Promise<unknown> | void;
}

export class EphemeralImageSession {
  private readonly objectUrls = new Set<string>();
  private readonly bitmaps = new Set<ImageBitmap>();
  private readonly canvases = new Set<HTMLCanvasElement>();
  private readonly buffers = new Set<Uint8Array | Uint8ClampedArray>();
  private readonly mats = new Set<DisposableMat>();
  private readonly workers = new Set<TerminableWorker>();
  private readonly listeners = new Set<() => void>();
  private disposed = false;

  public get isDisposed(): boolean {
    return this.disposed;
  }

  public registerObjectUrl(url: string): string {
    this.ensureActive();
    this.objectUrls.add(url);
    return url;
  }

  public registerBitmap(bitmap: ImageBitmap): ImageBitmap {
    this.ensureActive();
    this.bitmaps.add(bitmap);
    return bitmap;
  }

  public registerCanvas(canvas: HTMLCanvasElement): HTMLCanvasElement {
    this.ensureActive();
    this.canvases.add(canvas);
    return canvas;
  }

  public registerBuffer<T extends Uint8Array | Uint8ClampedArray>(buffer: T): T {
    this.ensureActive();
    this.buffers.add(buffer);
    return buffer;
  }

  public registerMat<T extends DisposableMat>(mat: T): T {
    this.ensureActive();
    this.mats.add(mat);
    return mat;
  }

  public registerWorker<T extends TerminableWorker>(worker: T): T {
    this.ensureActive();
    this.workers.add(worker);
    return worker;
  }

  public onDispose(cb: () => void): void {
    this.listeners.add(cb);
  }

  private ensureActive(): void {
    if (this.disposed) {
      throw new Error('EphemeralImageSession has already been disposed.');
    }
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;

    for (const cb of this.listeners) {
      try {
        cb();
      } catch {
        // Ignore cleanup callback errors
      }
    }
    this.listeners.clear();

    for (const url of this.objectUrls) {
      try {
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
      } catch {
        // Best-effort revocation
      }
    }
    this.objectUrls.clear();

    for (const bmp of this.bitmaps) {
      try {
        bmp.close();
      } catch {
        // Best-effort close
      }
    }
    this.bitmaps.clear();

    for (const mat of this.mats) {
      try {
        mat.delete();
      } catch {
        // Best-effort OpenCV Mat release
      }
    }
    this.mats.clear();

    for (const canvas of this.canvases) {
      try {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
        canvas.width = 0;
        canvas.height = 0;
      } catch {
        // Best-effort canvas release
      }
    }
    this.canvases.clear();

    for (const buf of this.buffers) {
      try {
        buf.fill(0);
      } catch {
        // Best-effort buffer zeroing
      }
    }
    this.buffers.clear();

    for (const worker of this.workers) {
      try {
        await worker.terminate();
      } catch {
        // Best-effort worker termination
      }
    }
    this.workers.clear();
  }
}

export function createTempCanvas(
  width: number,
  height: number,
  session?: EphemeralImageSession,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  if (session) {
    session.registerCanvas(canvas);
  }
  return canvas;
}

/**
 * Strips any accidental data URLs or blob URLs from error strings before logging.
 */
export function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  return raw
    .replace(/data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]+/g, '[REDACTED_IMAGE_DATA]')
    .replace(/blob:[^\s)]+/g, '[REDACTED_BLOB_URL]');
}
