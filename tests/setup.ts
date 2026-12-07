import '@testing-library/jest-dom/vitest';
import 'fake-indexeddb/auto';

if (typeof globalThis.localStorage?.setItem !== 'function') {
  const mem = new Map<string, string>();
  const storageShim: Storage = {
    get length() {
      return mem.size;
    },
    clear: () => mem.clear(),
    getItem: (k: string) => mem.get(k) ?? null,
    key: (idx: number) => Array.from(mem.keys())[idx] ?? null,
    removeItem: (k: string) => {
      mem.delete(k);
    },
    setItem: (k: string, v: string) => {
      mem.set(k, String(v));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storageShim });
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storageShim });
  }
}

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
