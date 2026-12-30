import type { AdReviewItem } from '@circlesfera/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { creativeReviewApi } from '../../services/creativeReview.service';
import { renderWithProviders } from '../../test/test-utils';
import { adminToast } from './adminToast';
import CreativesTab from './CreativesTab';

vi.mock('../../services/creativeReview.service', () => ({
  creativeReviewApi: {
    list: vi.fn(),
    decide: vi.fn(),
    withdrawals: vi.fn(),
    withdraw: vi.fn(),
    restore: vi.fn(),
  },
}));
vi.mock('./adminToast', () => ({ adminToast: vi.fn() }));

const api = vi.mocked(creativeReviewApi);

const SENT = '2026-12-20T10:00:00.000Z';

const ad = (over: Partial<AdReviewItem> = {}): AdReviewItem => ({
  id: 'ad-1',
  name: 'Winter boots',
  review: {
    status: 'PENDING',
    reviewedAt: null,
    rejectionRule: null,
    rejectionReason: null,
  },
  submittedAt: SENT,
  post: {
    id: 'post-1',
    type: 'POST',
    caption: 'Boots made by hand',
    media: [
      { id: 'm1', url: '/one.webp', type: 'image', thumbnailUrl: null },
      { id: 'm2', url: '/two.mp4', type: 'video', thumbnailUrl: '/cover.webp' },
    ],
  },
  destinationUrl: 'https://shop.example/boots',
  payerName: null,
  political: false,
  adSet: {
    startsOn: '2027-01-10',
    endsOn: '2027-01-16',
    countries: ['ES', 'PT'],
    languages: ['es'],
    topics: ['fashion'],
    placements: ['FEED', 'STORIES'],
  },
  campaign: {
    id: 'c1',
    name: 'Winter',
    objective: 'LINK_CLICKS',
    status: 'IN_REVIEW',
  },
  advertiser: {
    profileId: 'p1',
    username: 'shop',
    companyName: 'Shop SL',
    accessWithdrawn: false,
  },
  payments: [
    {
      country: 'ES',
      postalCode: '28001',
      vatCents: 2100,
      totalCents: 12100,
    },
  ],
  addressToCheck: false,
  blockers: [],
  ...over,
});

const listed = (...items: AdReviewItem[]) =>
  api.list.mockResolvedValue({
    data: items,
    meta: { total: items.length, page: 1, limit: 20, totalPages: 1 },
  } as never);

const opened = async (item = ad()) => {
  listed(item);
  const { i18n } = renderWithProviders(<CreativesTab />);
  fireEvent.click(await screen.findByText(item.name));
  const panel = await screen.findByRole('region', { name: 'Ad' });
  const button = (name: string) =>
    within(panel).queryByRole('button', { name });
  return { panel: within(panel), box: panel, button, i18n: i18n! };
};

describe('CreativesTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.decide.mockResolvedValue(ad());
  });

  it('opens on the ads that wait, and lists another state when asked', async () => {
    listed();
    renderWithProviders(<CreativesTab />);
    expect(await screen.findByText('No ads waiting')).toBeInTheDocument();
    expect(api.list).toHaveBeenLastCalledWith('PENDING', 1, 20);
    fireEvent.click(screen.getByRole('button', { name: 'Rejected' }));
    expect(await screen.findByText('No rejected ads')).toBeInTheDocument();
    expect(api.list).toHaveBeenLastCalledWith('REJECTED', 1, 20);
  });

  describe('the access to advertising', () => {
    const NAME = 'Withdraw access';

    it('is withdrawn from the advertiser of an ad already decided too, with its reason', async () => {
      const { button } = await opened(
        ad({
          review: {
            status: 'REJECTED',
            reviewedAt: SENT,
            rejectionRule: 'ALCOHOL',
            rejectionReason: 'It is beer',
          },
        }),
      );
      expect(button('Reject')).toBeNull();
      fireEvent.click(button(NAME)!);
      const dialog = within(await screen.findByRole('dialog'));
      const send = dialog.getByRole('button', { name: 'Withdraw' });
      expect(send).toBeDisabled();
      fireEvent.change(dialog.getByLabelText('Reason'), {
        target: { value: 'FRAUD' },
      });
      fireEvent.change(dialog.getByLabelText('Explanation'), {
        target: { value: '  Three cards that were stolen ' },
      });
      fireEvent.click(send);
      await waitFor(() =>
        expect(api.withdraw).toHaveBeenCalledWith({
          profileId: 'p1',
          reason: 'FRAUD',
          explanation: 'Three cards that were stolen',
        }),
      );
      await waitFor(() =>
        expect(adminToast).toHaveBeenCalledWith(
          'Access withdrawn. We have told the advertiser.',
          'success',
        ),
      );
    });

    it('is not withdrawn twice', async () => {
      const { panel, button } = await opened(
        ad({ advertiser: { ...ad().advertiser, accessWithdrawn: true } }),
      );
      expect(button(NAME)).toBeNull();
      expect(panel.getByText('Withdrawn')).toBeInTheDocument();
    });

    const none = { total: 0, page: 1, limit: 20, totalPages: 1 };
    const row = {
      id: 'w1',
      reason: 'FRAUD',
      explanation: 'Three cards that were stolen',
      withdrawnAt: SENT,
      username: 'shop',
    };
    const showList = async () => {
      listed();
      renderWithProviders(<CreativesTab />);
      fireEvent.click(await screen.findByRole('button', { name: 'No access' }));
    };

    it('is given back from the list of those without it', async () => {
      api.withdrawals.mockResolvedValue({
        data: [row, { ...row, id: 'w2', username: null }],
        meta: { ...none, total: 2 },
      } as never);
      await showList();
      expect(await screen.findByText('@shop')).toBeInTheDocument();
      expect(screen.getByText('Deleted profile')).toBeInTheDocument();
      expect(screen.getAllByText('Signs of fraud')).toHaveLength(2);
      expect(screen.getAllByText(row.explanation)).toHaveLength(2);
      fireEvent.click(
        screen.getAllByRole('button', { name: 'Give the access back' })[0],
      );
      const dialog = within(await screen.findByRole('dialog'));
      expect(api.restore).not.toHaveBeenCalled();
      fireEvent.click(dialog.getByRole('button', { name: 'Give it back' }));
      await waitFor(() => expect(api.restore).toHaveBeenCalledWith('w1'));
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
    });

    it('says when nobody is without it, and when the list cannot be read', async () => {
      api.withdrawals.mockRejectedValueOnce(new Error('down'));
      api.withdrawals.mockResolvedValue({ data: [], meta: none } as never);
      await showList();
      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
      expect(
        await screen.findByText('Nobody has their access withdrawn'),
      ).toBeInTheDocument();
    });
  });

  it('says that the ads could not be read, and reads them again', async () => {
    api.list.mockRejectedValue(new Error('down'));
    renderWithProviders(<CreativesTab />);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    listed(ad());
    fireEvent.click(retry);
    expect(await screen.findByText('Winter boots')).toBeInTheDocument();
  });

  it('shows everything the ad shows, where it leads, who pays and whom it is for', async () => {
    const { panel, box } = await opened();
    // Every item of the post, a video with the cover people see.
    expect(panel.getByAltText('Item 1 of the ad')).toHaveAttribute(
      'src',
      '/one.webp',
    );
    expect(panel.getByLabelText('Item 2 of the ad')).toHaveAttribute(
      'poster',
      '/cover.webp',
    );
    expect(
      panel.getByRole('link', { name: 'https://shop.example/boots' }),
    ).toHaveAttribute('href', 'https://shop.example/boots');
    expect(panel.getByRole('link', { name: '@shop' })).toHaveAttribute(
      'href',
      expect.stringMatching(/\/shop$/),
    );
    // Each value next to its name.
    for (const text of [
      'TextBoots made by hand',
      'Paid byShop SL',
      'Political, says the advertiserNo',
      'ObjectiveClicks on a link',
      'DaysJan 10, 2027 – Jan 16, 2027',
      'CountriesSpain and Portugal',
      'LanguageSpanish',
      'InterestsFashion',
      'Shown inFeed and Stories',
      'Paid€121.00 (€21.00 of VAT)',
      'Address it gave28001, Spain',
    ]) {
      expect(box).toHaveTextContent(text);
    }
  });

  it('says so when the post is gone and the ad is for everybody', async () => {
    const { box } = await opened(
      ad({
        post: null,
        payments: [],
        destinationUrl: null,
        payerName: 'Another company',
        adSet: {
          ...ad().adSet,
          countries: [],
          languages: ['es', 'en'],
          topics: [],
        },
        blockers: ['POST_NOT_AVAILABLE'],
      }),
    );
    expect(box).toHaveTextContent('The post of this ad was erased.');
    expect(box).toHaveTextContent('CountriesEverywhere');
    expect(box).toHaveTextContent('LanguageAny');
    expect(box).toHaveTextContent('InterestsAny');
    expect(box).toHaveTextContent('Paid byAnother company');
  });

  it('approves the version that was looked at, and closes it', async () => {
    const { button } = await opened();
    fireEvent.click(button('Approve')!);
    await waitFor(() =>
      expect(adminToast).toHaveBeenCalledWith('Ad approved', 'success'),
    );
    expect(api.decide).toHaveBeenCalledWith('ad-1', {
      decision: 'APPROVED',
      submittedAt: SENT,
    });
    await waitFor(() => expect(button('Approve')).not.toBeInTheDocument());
    // What waits is read again.
    expect(api.list.mock.calls.length).toBeGreaterThan(1);
  });

  it('cannot approve what cannot be shown, and says why; it can still be rejected', async () => {
    const { box, button } = await opened(
      ad({ political: true, blockers: ['POLITICAL_AD', 'CAMPAIGN_DISPUTED'] }),
    );
    expect(box).toHaveTextContent('Political, says the advertiserYes');
    expect(box).toHaveTextContent('CircleSfera shows no political ads.');
    expect(box).toHaveTextContent('The bank disputes the payment');
    expect(button('Approve')).toBeDisabled();
    expect(button('Reject')).toBeEnabled();
  });

  it('approves a company charged no VAT only once its address was checked', async () => {
    const noVat = { country: 'ES', vatCents: 0, totalCents: 5000 };
    const { panel, button } = await opened(
      ad({
        addressToCheck: true,
        payments: [
          { ...noVat, postalCode: '35001' },
          { ...noVat, postalCode: '51001' },
        ],
      }),
    );
    // Every address to check is there to be read.
    expect(panel.getByText(/35001/)).toBeInTheDocument();
    expect(panel.getByText(/51001/)).toBeInTheDocument();
    expect(button('Approve')).toBeDisabled();
    fireEvent.click(panel.getByRole('checkbox'));
    fireEvent.click(button('Approve')!);
    await waitFor(() =>
      expect(api.decide).toHaveBeenCalledWith('ad-1', {
        decision: 'APPROVED',
        submittedAt: SENT,
        addressChecked: true,
      }),
    );
  });

  it('rejects with a rule and the facts, never without both', async () => {
    const { button } = await opened();
    fireEvent.click(button('Reject')!);
    const dialog = within(await screen.findByRole('dialog'));
    const send = dialog.getByRole('button', { name: 'Reject' });
    const facts = dialog.getByLabelText('Explanation');
    fireEvent.change(facts, { target: { value: 'It says free and costs 20' } });
    expect(send).toBeDisabled();
    // It is of a verified company: the age of whoever pays is no reason.
    expect(
      dialog.queryByRole('option', {
        name: 'Whoever pays has to be 18 or older',
      }),
    ).not.toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText('Reason for the rejection'), {
      target: { value: 'MISLEADING' },
    });
    fireEvent.change(facts, { target: { value: '   short   ' } });
    expect(send).toBeDisabled();
    fireEvent.change(facts, {
      target: { value: '  It says free and costs 20  ' },
    });
    fireEvent.click(send);
    await waitFor(() =>
      expect(api.decide).toHaveBeenCalledWith('ad-1', {
        decision: 'REJECTED',
        submittedAt: SENT,
        rule: 'MISLEADING',
        reason: 'It says free and costs 20',
      }),
    );
  });

  it('changed while it was open, it is not decided until the new version is seen, its check made again', async () => {
    const { panel, button, box } = await opened(ad({ addressToCheck: true }));
    fireEvent.click(panel.getByRole('checkbox'));
    listed(
      ad({
        addressToCheck: true,
        submittedAt: '2026-12-21T10:00:00.000Z',
        destinationUrl: 'https://shop.example/other',
      }),
    );
    api.decide.mockRejectedValue({
      isAxiosError: true,
      response: { status: 409, data: { errorCode: 'AD_CHANGED_SINCE_REVIEW' } },
    });
    fireEvent.click(button('Approve')!);
    const see = await panel.findByRole('button', {
      name: 'See the new version',
    });
    // What was looked at stays on the screen, with nothing to decide.
    expect(box).toHaveTextContent('https://shop.example/boots');
    expect(button('Approve')).not.toBeInTheDocument();
    expect(button('Reject')).not.toBeInTheDocument();
    fireEvent.click(see);
    expect(box).toHaveTextContent('https://shop.example/other');
    expect(button('Reject')).toBeEnabled();
    expect(adminToast).toHaveBeenCalledWith(
      expect.stringContaining('The advertiser changed this ad'),
      'error',
    );
    expect(panel.getByRole('checkbox')).not.toBeChecked();
  });

  it('shows what now keeps the same version from being approved', async () => {
    const { button, box } = await opened();
    listed(ad({ blockers: ['CAMPAIGN_DISPUTED'] }));
    api.decide.mockRejectedValue({
      isAxiosError: true,
      response: { status: 409, data: { errorCode: 'AD_NOT_APPROVABLE' } },
    });
    fireEvent.click(button('Approve')!);
    await waitFor(() =>
      expect(box).toHaveTextContent('The bank disputes the payment'),
    );
    expect(button('Approve')).toBeDisabled();
  });

  it('a decision that arrives late does not close the ad opened after it', async () => {
    let answer: (item: AdReviewItem) => void = () => {};
    api.decide.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const other = ad({ id: 'ad-2', name: 'Summer hats' });
    listed(ad(), other);
    renderWithProviders(<CreativesTab />);
    fireEvent.click(await screen.findByText('Winter boots'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(api.decide).toHaveBeenCalled());
    fireEvent.click(screen.getByText('Summer hats'));
    listed(other);
    answer(ad());
    await waitFor(() =>
      expect(screen.queryByText('Winter boots')).not.toBeInTheDocument(),
    );
    expect(
      screen.getByRole('heading', { name: 'Summer hats' }),
    ).toBeInTheDocument();
  });

  it('goes back to the last page with ads when the one it was on is left empty', async () => {
    const pageOf = (items: AdReviewItem[], page: number, total: number) => ({
      data: items,
      meta: { total, page, limit: 20, totalPages: Math.ceil(total / 20) },
    });
    let decided = false;
    api.list.mockImplementation((async (_status: string, page: number) =>
      page === 1
        ? pageOf([ad({ id: 'ad-1', name: 'First page' })], 1, 20 + +!decided)
        : pageOf(
            decided ? [] : [ad({ id: 'ad-2', name: 'Second page' })],
            2,
            20 + +!decided,
          )) as never);
    api.decide.mockImplementation((async () => {
      decided = true;
      return ad();
    }) as never);
    renderWithProviders(<CreativesTab />);
    await screen.findByText('First page');
    fireEvent.click(screen.getByRole('button', { name: /next/i }));
    fireEvent.click(await screen.findByText('Second page'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('First page')).toBeInTheDocument();
    expect(screen.queryByText('No ads waiting')).not.toBeInTheDocument();
  });

  it('one approved can be rejected later while its campaign is open', async () => {
    const approved = { ...ad().review, status: 'APPROVED' as const };
    const { button } = await opened(ad({ review: approved }));
    expect(button('Approve')).not.toBeInTheDocument();
    expect(button('Reject and stop showing it')).toBeEnabled();
  });

  it.each([
    ['rejected', { status: 'REJECTED', rule: 'ALCOHOL' }, 'IN_REVIEW'],
    [
      'approved of a campaign that is over',
      { status: 'APPROVED' },
      'COMPLETED',
    ],
  ] as const)('one %s has nothing to decide', async (_what, review, status) => {
    const { button, box } = await opened(
      ad({
        review: {
          status: review.status,
          reviewedAt: SENT,
          rejectionRule: 'rule' in review ? review.rule : null,
          rejectionReason: 'rule' in review ? 'It advertises beer' : null,
        },
        campaign: { ...ad().campaign, status },
      }),
    );
    expect(button('Approve')).not.toBeInTheDocument();
    expect(button('Reject')).not.toBeInTheDocument();
    expect(button('Reject and stop showing it')).not.toBeInTheDocument();
    if ('rule' in review) {
      expect(box).toHaveTextContent('Alcohol · It advertises beer');
    }
  });
});
