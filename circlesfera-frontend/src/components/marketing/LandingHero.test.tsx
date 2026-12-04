import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import { LandingHero } from './LandingHero';

vi.mock('./LandingPhone', () => ({ LandingPhone: () => null }));

describe('LandingHero', () => {
  it('stands on the flat page, with no wash of the brand colours behind the section', () => {
    const { container } = renderWithProviders(<LandingHero />);

    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    const section = container.querySelector('section');
    expect(section).not.toBeNull();
    expect(section?.querySelector('[class*="gradient("]')).toBeNull();
  });
});
