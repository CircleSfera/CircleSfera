import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import i18n, { catalogsFor, i18nReady } from '../i18n';

vi.mock('i18next-browser-languagedetector', () => ({
  default: {
    type: 'languageDetector',
    async: false,
    init() {},
    detect: () => 'en',
    cacheUserLanguage() {},
  },
}));

// Tests read both languages at once, with the texts of the staff sites.
await i18nReady;
await Promise.all(
  (['en', 'es'] as const).map(async (language) => {
    const { default: texts } = await catalogsFor(true)[language]();
    i18n.addResourceBundle(language, 'translation', texts, false, true);
  }),
);

afterEach(() => {
  cleanup();
});

beforeEach(async () => {
  if (i18n.language !== 'en') {
    await i18n.changeLanguage('en');
  }
});

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.defineProperty(window, 'ResizeObserver', {
  writable: true,
  configurable: true,
  value: ResizeObserverMock,
});

class IntersectionObserverMock {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}
Object.defineProperty(window, 'IntersectionObserver', {
  writable: true,
  configurable: true,
  value: IntersectionObserverMock,
});

window.scrollTo = vi.fn();
Element.prototype.scrollTo = vi.fn();
