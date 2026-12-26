import { describe, expect, it } from 'vitest';
import { isLegalPath, isTaskPath } from './contentShell';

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

describe('isTaskPath', () => {
  it('knows the screens where something is being done', () => {
    for (const path of [
      '/create',
      '/edits/editor',
      '/live/broadcast',
      '/live/l1',
      '/pricing',
      '/pricing/',
      '/direct/inbox/t/c1',
      '/Create',
      '/Pricing',
      '/Direct/Inbox/t/c1',
    ]) {
      expect(isTaskPath(path), path).toBe(true);
    }
  });

  it('leaves out the screens a person looks through', () => {
    for (const path of [
      '/',
      '/onboarding',
      '/frames',
      '/direct/inbox',
      '/accounts/billing',
      '/edits',
      '/pricingx',
    ]) {
      expect(isTaskPath(path), path).toBe(false);
    }
  });
});
