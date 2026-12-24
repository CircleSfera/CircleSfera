import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import { LandingHero } from './LandingHero';

vi.mock('./LandingPhone', () => ({ LandingPhone: () => null }));
const registration = vi.hoisted(() => ({ open: true }));
vi.mock('../../hooks/useRegistrationOpen', () => ({
  useRegistrationOpen: () => registration.open,
}));

describe('LandingHero', () => {
  beforeEach(() => {
    registration.open = true;
  });

  it('leads to the sign-up, with no Waitlist, while accounts can be created', () => {
    renderWithProviders(<LandingHero />);

    expect(
      screen.getByRole('link', { name: 'Create account' }),
    ).toHaveAttribute('href', '/accounts/signup');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('is the Waitlist, joined right there, while no account can be created', () => {
    registration.open = false;
    renderWithProviders(<LandingHero />);

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Join the Waitlist.',
    );
    expect(
      screen.getByRole('textbox', { name: 'Your email' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Create account' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Log in' })).toBeInTheDocument();
  });

  it('lets whoever has an account go on to what they had opened', () => {
    registration.open = false;
    renderWithProviders(<LandingHero />, {
      routerProps: { initialEntries: ['/?next=%2Fp%2Fpost-1'] },
    });
    expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute(
      'href',
      '/accounts/login?next=%2Fp%2Fpost-1',
    );
  });

  it('stands on the flat page, with no wash of the brand colours behind the section', () => {
    const { container } = renderWithProviders(<LandingHero />);

    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    const section = container.querySelector('section');
    expect(section).not.toBeNull();
    expect(section?.querySelector('[class*="gradient("]')).toBeNull();
  });
});
