// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { useAppStore } from '@/stores/appStore';

vi.mock('@/engines/cv/exifAndDecoder', () => ({
  decodeImageFileToCanvas: vi.fn(),
  renderPdfToCanvases: vi.fn(),
  rotateCanvasBy90: vi.fn((c) => c),
}));

import { ScanInvoicePage } from '@/pages/ScanInvoicePage';
import { SettingsPage } from '@/pages/SettingsPage';

describe('Camera Stream Attachment & Server-Only Gemini UI', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    useAppStore.getState().setActiveBusiness('biz-test', 'store-test');
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ available: true }),
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('attaches live MediaStream srcObject to mounted video element when opening camera on ScanInvoicePage', async () => {
    const mockStop = vi.fn();
    const mockStream = {
      getTracks: () => [{ stop: mockStop }],
      getVideoTracks: () => [{ stop: mockStop }],
    } as unknown as MediaStream;

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: vi.fn().mockResolvedValue([
          { kind: 'videoinput', deviceId: 'cam-1', label: 'Rear Camera' },
        ]),
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    render(
      <MemoryRouter>
        <ScanInvoicePage />
      </MemoryRouter>,
    );

    const openBtn = await screen.findByRole('button', { name: /open document camera/i });
    fireEvent.click(openBtn);

    await waitFor(() => {
      const video = document.querySelector('video') as HTMLVideoElement | null;
      expect(video).not.toBeNull();
      expect(video?.srcObject).toBe(mockStream);
    });

    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    expect(screen.queryByText(/set gemini key/i)).toBeNull();
    expect(screen.queryByPlaceholderText(/AIza/i)).toBeNull();
  });

  it('renders server-managed Gemini 3.5 model options without local API key inputs on SettingsPage', async () => {
    render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Server Gemini Ready')).toBeInTheDocument();
    expect(screen.queryByText(/Device-Local Gemini API Key/i)).toBeNull();
    expect(screen.queryByPlaceholderText(/AIza/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /clear key/i })).toBeNull();

    const modelOption = screen.getByRole('option', {
      name: /gemini-3\.5-flash-lite/i,
    }) as HTMLOptionElement;
    expect(modelOption.selected).toBe(true);
    expect(screen.queryByRole('option', { name: /gemini-2\.5/i })).toBeNull();
  });
});
