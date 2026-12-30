import { act } from '@testing-library/react';
import { vi } from 'vitest';

/**
 * A stand-in IntersectionObserver, which jsdom lacks: `scroll` answers whether the watched block is
 * on screen, as the browser would. Undone by `vi.unstubAllGlobals()`.
 */
export function stubIntersectionObserver() {
  const observers: { callback: IntersectionObserverCallback; disconnect: ReturnType<typeof vi.fn> }[] = [];
  vi.stubGlobal('IntersectionObserver', class {
    disconnect = vi.fn();
    constructor(callback: IntersectionObserverCallback) {
      observers.push({ callback, disconnect: this.disconnect });
    }
    observe() {}
  });
  return {
    observers,
    scroll: (isIntersecting: boolean) => {
      act(() => observers.forEach(({ callback }) => callback([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver)));
    },
  };
}
