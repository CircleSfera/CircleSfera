import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GuestFooter } from '../components/marketing';
import { LegalDocumentChips } from '../components/marketing/LegalSubscreen';
import { useAuthStore } from '../stores/authStore';
import { renderWithProviders } from '../test/test-utils';
import LegalNotice from './LegalNotice';

const NAME = "Ana O'Example";
const configure = () => {
  vi.stubEnv('VITE_HAS_LEGAL_NOTICE', 'true');
  vi.stubEnv('VITE_SELLER_NAME', NAME);
  vi.stubEnv('VITE_SELLER_TAX_ID', '00000000T');
  vi.stubEnv('VITE_SELLER_ADDRESS', 'Calle Ejemplo 1, 00000 Ciudad');
};

describe('the legal notice', () => {
  beforeEach(configure);
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    [
      'es',
      `CircleSfera (circlesfera.com y sus aplicaciones) es un servicio de ${NAME}, con NIF 00000000T y domicilio en Calle Ejemplo 1, 00000 Ciudad, España.`,
    ],
    [
      'en',
      `CircleSfera (circlesfera.com and its apps) is a service of ${NAME}, with Spanish tax ID (NIF) 00000000T and address at Calle Ejemplo 1, 00000 Ciudad, Spain.`,
    ],
  ] as const)('says who provides the service, in %s', async (lng, text) => {
    renderWithProviders(<LegalNotice />, { lng });
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByText(/legal@circlesfera\.com/)).toBeInTheDocument();
  });

  it('asks the search engines not to list it', async () => {
    renderWithProviders(<LegalNotice />, { lng: 'es' });
    await waitFor(() =>
      expect(
        document.querySelector('meta[name="robots"]')?.getAttribute('content'),
      ).toBe('noindex, nofollow'),
    );
  });

  it('is linked from the footer and from the other legal pages', () => {
    renderWithProviders(
      <>
        <GuestFooter />
        <LegalDocumentChips />
      </>,
      { lng: 'es' },
    );
    for (const link of [
      within(screen.getByRole('contentinfo')).getByRole('link', {
        name: 'Aviso legal',
      }),
      within(screen.getByRole('navigation', { name: 'Legal' })).getByRole(
        'link',
        { name: 'Aviso legal' },
      ),
    ]) {
      expect(link).toHaveAttribute('href', '/legal-notice');
    }
  });

  it.each(['VITE_SELLER_NAME', 'VITE_SELLER_TAX_ID', 'VITE_SELLER_ADDRESS'])(
    'does not exist without %s',
    async (missing) => {
      vi.stubEnv(missing, ' ');
      renderWithProviders(<LegalNotice />, { lng: 'es' });
      expect(await screen.findByRole('heading', { level: 1 })).toBeVisible();
      expect(screen.queryByText(/es un servicio de/)).toBeNull();
    },
  );

  it('is the only page that carries who it names', () => {
    const sources = import.meta.glob<string>('../**/*.{ts,tsx}', {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    const users = Object.entries(sources)
      .filter(([path]) => !path.includes('.test.'))
      .filter(([, code]) =>
        /legal\/seller'|\.\/seller'|VITE_SELLER_/.test(code),
      )
      .map(([path]) => path);
    expect(users.sort()).toEqual([
      '../components/legal/seller.ts',
      './LegalNotice.tsx',
    ]);
  });

  it('is not linked where it does not exist', () => {
    vi.stubEnv('VITE_HAS_LEGAL_NOTICE', 'false');
    renderWithProviders(
      <>
        <GuestFooter />
        <LegalDocumentChips />
      </>,
      { lng: 'es' },
    );
    expect(screen.getAllByRole('link', { name: 'Términos' })).toHaveLength(2);
    expect(screen.queryByRole('link', { name: 'Aviso legal' })).toBeNull();
  });

  it('asks the same of the search engines signed in', async () => {
    useAuthStore.setState({ isAuthenticated: true });
    renderWithProviders(<LegalNotice />, { lng: 'es' });
    await waitFor(() =>
      expect(
        document.querySelector('meta[name="robots"]')?.getAttribute('content'),
      ).toBe('noindex, nofollow'),
    );
    useAuthStore.setState({ isAuthenticated: false });
  });
});
