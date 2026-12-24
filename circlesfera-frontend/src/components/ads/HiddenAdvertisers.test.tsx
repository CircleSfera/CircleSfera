import type { AdConsentStatus } from '@circlesfera/shared';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adsConsentApi } from '../../services/adsConsent.service';
import { placementsApi } from '../../services/placements.service';
import { renderWithProviders } from '../../test/test-utils';
import HiddenAdvertisers from './HiddenAdvertisers';

vi.mock('../../services/placements.service', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../services/placements.service')
  >()),
  placementsApi: { hidden: vi.fn(), showAgain: vi.fn() },
}));

vi.mock('../../services/adsConsent.service', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../services/adsConsent.service')
  >()),
  adsConsentApi: { status: vi.fn() },
}));

const one = (username: string) => ({
  profileId: `id-of-${username}`,
  username,
  avatar: null,
  hiddenAt: '2026-03-10T12:00:00.000Z',
});

describe('HiddenAdvertisers', () => {
  const shownAds = (personalisationAllowed: boolean) =>
    vi
      .mocked(adsConsentApi.status)
      .mockResolvedValue({ personalisationAllowed } as AdConsentStatus);
  beforeEach(() => {
    vi.clearAllMocks();
    shownAds(true);
  });

  it('shows one again and leaves the others hidden', async () => {
    vi.mocked(placementsApi.hidden).mockResolvedValue([
      one('acme'),
      one('zeta'),
    ]);
    vi.mocked(placementsApi.showAgain).mockResolvedValue({} as never);
    renderWithProviders(<HiddenAdvertisers />);
    expect(await screen.findByText('acme')).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Show' })[0]);
    await waitFor(() =>
      expect(screen.queryByText('acme')).not.toBeInTheDocument(),
    );
    expect(screen.getByText('zeta')).toBeInTheDocument();
    expect(placementsApi.showAgain).toHaveBeenCalledWith('id-of-acme');
  });

  it('keeps it in the list when the server refuses', async () => {
    vi.mocked(placementsApi.hidden).mockResolvedValue([one('acme')]);
    vi.mocked(placementsApi.showAgain).mockRejectedValue(new Error('down'));
    renderWithProviders(<HiddenAdvertisers />);
    const button = await screen.findByRole('button', { name: 'Show' });
    await userEvent.click(button);
    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.getByText('acme')).toBeInTheDocument();
  });

  it('says how one is hidden when there is none', async () => {
    vi.mocked(placementsApi.hidden).mockResolvedValue([]);
    renderWithProviders(<HiddenAdvertisers />);
    expect(
      await screen.findByText(/have not hidden any advertiser/),
    ).toBeInTheDocument();
  });

  it('is not there for someone who is shown no ads and hid nobody', async () => {
    shownAds(false);
    vi.mocked(placementsApi.hidden).mockResolvedValue([]);
    renderWithProviders(<HiddenAdvertisers />);
    await waitFor(() => expect(placementsApi.hidden).toHaveBeenCalled());
    // Both answers are in, and drawn.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });

  it('never says there is none when the list did not load', async () => {
    vi.mocked(placementsApi.hidden).mockRejectedValue(new Error('down'));
    renderWithProviders(<HiddenAdvertisers />);
    expect(
      await screen.findByText('The advertisers you hid could not be loaded.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/have not hidden any/)).not.toBeInTheDocument();
  });
});
