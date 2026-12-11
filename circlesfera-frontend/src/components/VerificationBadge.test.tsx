import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../test/test-utils';
import VerificationBadge from './VerificationBadge';

const titleOf = (level: 'VERIFIED' | 'BUSINESS' | 'ELITE', lng: 'es' | 'en') =>
  renderWithProviders(<VerificationBadge level={level} />, { lng })
    .container.querySelector('[title]')
    ?.getAttribute('title');

describe('VerificationBadge', () => {
  // The Verified and Premium plans both give the VERIFIED level, so its badge
  // is named after itself; calling it "Premium" was wrong for Verified.
  it('names the blue badge after the badge, not the Premium plan', () => {
    expect(titleOf('VERIFIED', 'es')).toBe('Verificado');
    expect(titleOf('VERIFIED', 'en')).toBe('Verified');
  });

  it('names the Business badge after the account type', () => {
    expect(titleOf('BUSINESS', 'es')).toBe('Perfil Business');
    expect(titleOf('BUSINESS', 'en')).toBe('Business profile');
  });
});
