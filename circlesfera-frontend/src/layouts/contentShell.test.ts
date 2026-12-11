import { describe, expect, it } from 'vitest';
import { isLegalPath } from './contentShell';

describe('isLegalPath', () => {
  it('knows a legal page however the router lets its address be written', () => {
    for (const path of ['/privacy', '/privacy/', '/PRIVACY', '/Terms//']) {
      expect(isLegalPath(path)).toBe(true);
    }
  });

  it('is not fooled by other pages', () => {
    for (const path of ['/', '', '/privacy/settings', '/privacyx', '/feed']) {
      expect(isLegalPath(path)).toBe(false);
    }
  });
});
