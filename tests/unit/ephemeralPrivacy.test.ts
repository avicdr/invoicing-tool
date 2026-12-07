import { describe, expect, it, vi } from 'vitest';
import {
  EphemeralImageSession,
  sanitizeErrorMessage,
} from '@/lib/privacy/ephemeralImage';

describe('Strict image privacy & ephemeral memory cleanup', () => {
  it('disposes registered object URLs, bitmaps, OpenCV mats, canvases, buffers, and workers', async () => {
    const session = new EphemeralImageSession();
    const hadRevoke = typeof URL.revokeObjectURL === 'function';
    if (!hadRevoke) {
      URL.revokeObjectURL = () => {};
    }
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const mockBitmap = { close: vi.fn() } as unknown as ImageBitmap;
    const mockMat = { delete: vi.fn() };
    const mockWorker = { terminate: vi.fn().mockResolvedValue(undefined) };
    const buf = new Uint8ClampedArray([255, 128, 64, 255]);
    const canvas = document.createElement('canvas');
    canvas.width = 200;
    canvas.height = 100;

    session.registerObjectUrl('blob:https://example.local/123');
    session.registerBitmap(mockBitmap);
    session.registerMat(mockMat);
    session.registerWorker(mockWorker);
    session.registerBuffer(buf);
    session.registerCanvas(canvas);

    await session.dispose();

    expect(session.isDisposed).toBe(true);
    expect(revokeSpy).toHaveBeenCalledWith('blob:https://example.local/123');
    expect(mockBitmap.close).toHaveBeenCalledTimes(1);
    expect(mockMat.delete).toHaveBeenCalledTimes(1);
    expect(mockWorker.terminate).toHaveBeenCalledTimes(1);
    expect(Array.from(buf)).toEqual([0, 0, 0, 0]);
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);

    revokeSpy.mockRestore();
  });

  it('redacts base64 image data and blob URLs from error logs', () => {
    const sanitized = sanitizeErrorMessage(
      new Error('Failed processing data:image/png;base64,iVBORw0KGgoAAAANSUhEUg== at blob:http://localhost/abc'),
    );
    expect(sanitized).not.toContain('iVBOR');
    expect(sanitized).not.toContain('blob:http');
    expect(sanitized).toContain('[REDACTED_IMAGE_DATA]');
    expect(sanitized).toContain('[REDACTED_BLOB_URL]');
  });
});
