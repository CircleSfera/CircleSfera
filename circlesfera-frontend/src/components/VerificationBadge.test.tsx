import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../test/test-utils';
import VerificationBadge from './VerificationBadge';

const titleOf = (level: 'VERIFIED' | 'BUSINESS' | 'ELITE', lng: 'es' | 'en') =>
  renderWithProviders(<VerificationBadge level={level} />, { lng })
    .container.querySelector('[title]')
    ?.getAttribute('title');

describe('VerificationBadge', () => {
  // More than one plan gives the VERIFIED level, and staff can give it
  // without a plan, so its badge is named after itself.
  it('names the blue badge after the badge, not after a plan', () => {
    expect(titleOf('VERIFIED', 'es')).toBe('Verificado');
    expect(titleOf('VERIFIED', 'en')).toBe('Verified');
  });

  it('names the red badge after the Creator plan', () => {
    expect(titleOf('ELITE', 'es')).toBe('Creador');
    expect(titleOf('ELITE', 'en')).toBe('Creator');
  });

  it('names the Business badge after the account type', () => {
    expect(titleOf('BUSINESS', 'es')).toBe('Perfil Business');
    expect(titleOf('BUSINESS', 'en')).toBe('Business profile');
  });
});
