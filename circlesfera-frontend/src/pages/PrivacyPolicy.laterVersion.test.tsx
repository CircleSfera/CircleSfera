import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import es from '../locales/es.json';
import { renderWithProviders } from '../test/test-utils';
import PrivacyPolicy from './PrivacyPolicy';

// A later version of the legal texts, announced and not yet in force.
vi.mock('@circlesfera/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@circlesfera/shared')>()),
  LEGAL_TEXTS_VERSION: '2027-06-01',
  LEGAL_TEXTS_IN_FORCE_FROM: '2027-06-01',
}));

describe('PrivacyPolicy while a later version is announced', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the search-engines paragraph in section 5, not announced again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-03-01T12:00:00Z'));
    renderWithProviders(<PrivacyPolicy />, { lng: 'es' });

    expect(
      await screen.findByText(es.legal.privacy.sections.s5_search_engines),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Desde el /)).not.toBeInTheDocument();
  });
});
