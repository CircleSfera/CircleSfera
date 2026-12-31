import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import toast from 'react-hot-toast';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminApi } from '../../services/admin.service';
import { paymentsApi } from '../../services/payments.service';
import { renderWithProviders } from '../../test/test-utils';
import MonetizationTab from './MonetizationTab';
import PromotionsTab from './PromotionsTab';

vi.mock('../../services/admin.service', () => ({
  adminApi: {
    getPromotions: vi.fn(),
    rejectPromotion: vi.fn(),
    getMonetizationAnalytics: vi.fn(),
    getRecurringIncomeHistory: vi.fn(),
    getTransactions: vi.fn(),
  },
}));
vi.mock('../../services/payments.service', () => ({
  paymentsApi: { getAdminLedger: vi.fn() },
}));
vi.mock('../../hooks/useDebouncedValue', () => ({
  useDebouncedValue: <T,>(value: T) => value,
}));
vi.mock('../../utils/adminPanel', () => ({
  platformOrigin: () => 'https://circlesfera.test',
}));
vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

const api = vi.mocked(adminApi);
const onToast = vi.fn();

const list = <T,>(rows: T[], pageNumber = 1, totalPages = 1, limit = 20) => ({
  data: {
    data: rows,
    meta: {
      total: rows.length * totalPages,
      page: pageNumber,
      limit,
      totalPages,
    },
  },
});
const rowOf = (text: string) =>
  screen
    .getAllByText(text)
    .map((el) => el.closest('[data-admin-row]'))
    .find(Boolean) as HTMLElement;
const detail = () => screen.getByRole('region', { name: 'Detail' });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('PromotionsTab', () => {
  const promo = (id: string, over: object = {}) => ({
    id,
    userId: `u-${id}`,
    targetType: 'POST',
    targetId: `post-${id}`,
    budgetCents: 2550,
    currency: 'EUR',
    status: 'PENDING',
    startDate: '2026-03-12T00:00:00Z',
    endDate: '2026-03-19T00:00:00Z',
    reach: 12000,
    createdAt: '2026-03-10T11:00:00Z',
    user: {
      email: `${id}@example.com`,
      profile: { username: `brand_${id}`, avatar: '' },
    },
    target: {
      caption: `Buy ${id}`,
      media: [{ url: `https://media.test/${id}.jpg`, type: 'image' }],
    },
    ...over,
  });
  const show = () => renderWithProviders(<PromotionsTab onToast={onToast} />);
  const openDialog = async () => {
    fireEvent.click(within(detail()).getByRole('button', { name: 'Reject' }));
    return within(await screen.findByRole('dialog'));
  };
  const SEND = { name: 'Reject' };
  const reject = async (reason: string) => {
    const dialog = await openDialog();
    fireEvent.change(dialog.getByLabelText('Reason for the rejection'), {
      target: { value: 'MISLEADING' },
    });
    fireEvent.change(dialog.getByLabelText('Explanation'), {
      target: { value: reason },
    });
    fireEvent.click(dialog.getByRole('button', SEND));
  };

  beforeEach(() => {
    api.getPromotions.mockResolvedValue(list([]) as never);
    api.rejectPromotion.mockResolvedValue({} as never);
  });

  it('asks for every request and says when there are none', async () => {
    show();

    expect(await screen.findByText('No promotions')).toBeInTheDocument();
    expect(api.getPromotions).toHaveBeenCalledWith(1, 20, undefined, undefined);
    expect(
      screen.queryByRole('button', { name: 'Clear filters' }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByText('Requests (0)').length).toBeGreaterThan(0);
  });

  it('filters by status and search, and clears both from the empty list', async () => {
    api.getPromotions.mockImplementation(
      (pageNumber = 1, _limit, status, search) =>
        Promise.resolve(
          (status || search
            ? list([])
            : list([promo(`p${pageNumber}`)], pageNumber, 2)) as never,
        ),
    );
    show();
    await screen.findByText('@brand_p1');

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await screen.findByText('@brand_p2');

    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), {
      target: { value: 'PENDING' },
    });
    await waitFor(() =>
      expect(api.getPromotions).toHaveBeenLastCalledWith(
        1,
        20,
        'PENDING',
        undefined,
      ),
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Search user...' }), {
      target: { value: 'acme' },
    });
    await waitFor(() =>
      expect(api.getPromotions).toHaveBeenLastCalledWith(
        1,
        20,
        'PENDING',
        'acme',
      ),
    );
    expect(
      await screen.findByText('No promotions match these filters'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('@brand_p1')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Search user...' })).toHaveValue(
      '',
    );
  });

  it('shows each request with its budget as money, its estimated reach and its state in words', async () => {
    api.getPromotions.mockResolvedValue(
      list([
        promo('a', {
          target: {
            media: [
              {
                url: 'https://media.test/a.jpg',
                thumbnailUrl: 'https://media.test/a-thumb.jpg',
              },
            ],
          },
        }),
        promo('b', { budgetCents: 500, reach: 0, target: null, user: null }),
        promo('c', { target: { url: 'https://media.test/c-story.jpg' } }),
      ]) as never,
    );
    show();

    await screen.findByText('@brand_a');
    const first = rowOf('@brand_a');
    expect(
      within(first).getByText(/25\.50.*· 12,000 reach/),
    ).toBeInTheDocument();
    expect(within(first).getByText('Pending')).toBeInTheDocument();
    expect(first.querySelector('img')).toHaveAttribute(
      'src',
      'https://media.test/a-thumb.jpg',
    );

    const bare = rowOf('@—');
    expect(within(bare).getByText(/5\.00.*· 0 reach/)).toBeInTheDocument();
    expect(bare.querySelector('img')).toBeNull();
    expect(rowOf('@brand_c').querySelector('img')).toHaveAttribute(
      'src',
      'https://media.test/c-story.jpg',
    );
  });

  it('opens a request with its figures, what is promoted and a link to the post', async () => {
    api.getPromotions.mockResolvedValue(
      list([
        promo('a', {
          target: {
            caption: 'Buy a',
            media: [
              { url: 'https://media.test/a.jpg', type: 'image' },
              { url: 'https://media.test/a2.jpg', type: 'image' },
            ],
          },
        }),
      ]) as never,
    );
    show();
    await screen.findByText('@brand_a');

    fireEvent.click(rowOf('@brand_a'));

    const open = detail();
    expect(within(open).getByText('a@example.com')).toBeInTheDocument();
    expect(within(open).getByText('Budget').parentElement).toHaveTextContent(
      '25.50 EUR',
    );
    expect(
      within(open).getByText('Est. Reach').parentElement,
    ).toHaveTextContent('12,000');
    expect(within(open).getByText('Promoted: Post')).toBeInTheDocument();
    expect(within(open).getByText('Buy a')).toBeInTheDocument();
    expect(within(open).getByText('1/2')).toBeInTheDocument();
    const link = within(open).getByRole('link', { name: 'Open in new tab' });
    expect(link).toHaveAttribute('href', 'https://circlesfera.test/p/post-a');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(open).getByRole('button', { name: 'Reject' })).toHaveClass(
      'h-12',
    );
  });

  it.each([
    ['2026-12-20T10:00:00Z', true],
    [null, false],
  ])(
    'says when the bank disputes the payment of a promotion: %s',
    async (disputedAt, said) => {
      api.getPromotions.mockResolvedValue(
        list([promo('a', { disputedAt })]) as never,
      );
      show();
      await screen.findByText('@brand_a');

      fireEvent.click(rowOf('@brand_a'));

      expect(
        /The bank disputes its payment/.test(detail().textContent ?? ''),
      ).toBe(said);
    },
  );

  it('names a story as such in the list and in its detail, plays its video and links only posts', async () => {
    api.getPromotions.mockResolvedValue(
      list([
        promo('s', {
          targetType: 'STORY',
          target: {
            media: [{ url: 'https://media.test/s.mp4', type: 'video' }],
          },
        }),
        promo('g', { targetType: 'STORY', target: null }),
        promo('p', { targetType: 'PROFILE', target: null }),
      ]) as never,
    );
    show();
    await screen.findByText('@brand_s');
    expect(
      within(rowOf('@brand_s')).getByText('Story · €25.50 · 12,000 reach'),
    ).toBeInTheDocument();
    // With no cover, its first frame: a video is not drawn as a picture.
    expect(rowOf('@brand_s').querySelector('video')).toHaveAttribute(
      'src',
      'https://media.test/s.mp4',
    );

    fireEvent.click(rowOf('@brand_s'));
    let open = detail();
    expect(open.querySelector('video')).toHaveAttribute(
      'src',
      'https://media.test/s.mp4',
    );
    // A story has no text to say it lacks.
    expect(within(open).queryByText('No description')).toBeNull();
    expect(within(open).getByText('Promoted: Story')).toBeInTheDocument();
    expect(within(open).queryByRole('link')).not.toBeInTheDocument();

    fireEvent.click(rowOf('@brand_g'));
    expect(
      await within(detail()).findByText('The story no longer exists'),
    ).toBeInTheDocument();

    fireEvent.click(rowOf('@brand_p'));
    await waitFor(() =>
      expect(
        within(detail()).getByText('Promoted: Profile'),
      ).toBeInTheDocument(),
    );
    open = detail();
    expect(within(open).getByText('No description')).toBeInTheDocument();
    expect(open.querySelector('video, img.object-contain')).toBeNull();
    expect(within(open).queryByRole('link')).not.toBeInTheDocument();
  });

  it.each([
    ['PENDING', 'It can no longer be paid.'],
    ['ACTIVE', 'what it did not spend is refunded'],
    ['PAUSED', 'what it did not spend is refunded'],
  ])(
    'one %s can be rejected, saying what that does, and never approved',
    async (status, says) => {
      api.getPromotions.mockResolvedValue(
        list([promo('a', { status })]) as never,
      );
      show();
      await screen.findByText('@brand_a');
      fireEvent.click(rowOf('@brand_a'));

      const open = detail();
      expect(
        within(open).queryByText(/Its payment is not complete/) !== null,
      ).toBe(status === 'PENDING');
      expect(
        within(open).queryByRole('button', { name: 'Approve' }),
      ).not.toBeInTheDocument();
      fireEvent.click(within(open).getByRole('button', { name: 'Reject' }));
      expect(await screen.findByRole('dialog')).toHaveTextContent(says);
    },
  );

  it('says of a disputed one that nothing is refunded meanwhile', async () => {
    api.getPromotions.mockResolvedValue(
      list([
        promo('a', { status: 'ACTIVE', disputedAt: '2026-03-15T00:00:00Z' }),
      ]) as never,
    );
    show();
    await screen.findByText('@brand_a');
    fireEvent.click(rowOf('@brand_a'));
    fireEvent.click(within(detail()).getByRole('button', { name: 'Reject' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'Nothing is refunded while the bank decides.',
    );
  });

  it.each(['COMPLETED', 'CANCELLED', 'REJECTED', 'FAILED'])(
    'leaves alone one that is over: %s',
    async (status) => {
      api.getPromotions.mockResolvedValue(
        list([promo('a', { status })]) as never,
      );
      show();
      await screen.findByText('@brand_a');
      fireEvent.click(rowOf('@brand_a'));
      expect(
        within(detail()).queryByRole('button', { name: 'Reject' }),
      ).not.toBeInTheDocument();
    },
  );

  it('rejects one and moves on to the next', async () => {
    api.getPromotions.mockResolvedValue(
      list([promo('a'), promo('b')]) as never,
    );
    show();
    await screen.findByText('@brand_a');
    fireEvent.click(rowOf('@brand_a'));
    await reject('Misleading claims');

    await waitFor(() =>
      expect(within(detail()).getByText('b@example.com')).toBeInTheDocument(),
    );
    expect(api.getPromotions).toHaveBeenCalledTimes(2);
  });

  it('goes back to the list after the last one', async () => {
    api.getPromotions.mockResolvedValue(list([promo('a')]) as never);
    show();
    await screen.findByText('@brand_a');
    fireEvent.click(rowOf('@brand_a'));
    await reject('  Misleading claims  ');

    await waitFor(() =>
      expect(api.rejectPromotion).toHaveBeenCalledWith(
        'a',
        'MISLEADING',
        'Misleading claims',
      ),
    );
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith('Promotion rejected', 'success'),
    );
    await waitFor(() =>
      expect(screen.queryByText('a@example.com')).not.toBeInTheDocument(),
    );
  });

  it('rejects only with a reason from the list and an explanation, and nothing on cancel', async () => {
    api.getPromotions.mockResolvedValue(list([promo('a')]) as never);
    show();
    await screen.findByText('@brand_a');
    fireEvent.click(rowOf('@brand_a'));

    const dialog = await openDialog();
    const why = dialog.getByLabelText('Reason for the rejection');
    const explanation = dialog.getByLabelText('Explanation');
    const send = dialog.getByRole('button', SEND);
    // None is chosen beforehand, and who pays is not asked of a promotion.
    expect(why).toHaveValue('');
    expect(
      within(why).getByRole('option', { name: 'Misleading' }),
    ).toBeInTheDocument();
    expect(why.querySelector('[value="PAYER"]')).toBeNull();
    expect(
      within(why).getByRole('option', {
        name: 'Payers must be 18 or older',
      }),
    ).toHaveValue('BUYER_UNDER_18');
    // What to write about the ad does not fit that one.
    expect(explanation).toHaveAttribute(
      'placeholder',
      expect.stringMatching(/breaks the rule/),
    );
    fireEvent.change(why, { target: { value: 'BUYER_UNDER_18' } });
    expect(explanation).toHaveAttribute(
      'placeholder',
      expect.stringMatching(/without writing the date of birth/),
    );
    fireEvent.change(why, { target: { value: '' } });

    fireEvent.change(explanation, { target: { value: 'Misleading claims' } });
    expect(send).toBeDisabled();
    fireEvent.change(why, { target: { value: 'MISLEADING' } });
    expect(send).toBeEnabled();
    fireEvent.change(explanation, { target: { value: 'Bad' } });
    expect(send).toBeDisabled();

    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(api.rejectPromotion).not.toHaveBeenCalled();
  });

  it('says so when the decision cannot be saved and keeps the request open', async () => {
    api.rejectPromotion.mockRejectedValue(new Error('no'));
    api.getPromotions.mockResolvedValue(list([promo('a')]) as never);
    show();
    await screen.findByText('@brand_a');
    fireEvent.click(rowOf('@brand_a'));

    await reject('Misleading claims');

    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(
        'Failed to update promotion',
        'error',
      ),
    );
    expect(within(detail()).getByText('a@example.com')).toBeInTheDocument();
  });

  it('goes back to the list when the open request is no longer listed', async () => {
    api.getPromotions.mockImplementation((_page, _limit, status) =>
      Promise.resolve((status ? list([]) : list([promo('a')])) as never),
    );
    show();
    await screen.findByText('@brand_a');
    fireEvent.click(rowOf('@brand_a'));
    expect(within(detail()).getByText('a@example.com')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), {
      target: { value: 'COMPLETED' },
    });

    await screen.findByText('No promotions match these filters');
    expect(screen.queryByText('a@example.com')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Back' }),
    ).not.toBeInTheDocument();
  });

  it('closes the open request with Escape', async () => {
    api.getPromotions.mockResolvedValue(list([promo('a')]) as never);
    show();
    await screen.findByText('@brand_a');
    fireEvent.click(rowOf('@brand_a'));

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() =>
      expect(screen.queryByText('a@example.com')).not.toBeInTheDocument(),
    );
  });
});

describe('MonetizationTab', () => {
  const analytics = (over: object = {}) => ({
    data: {
      activeMRR: 120,
      totalSubscriptions: 14,
      subscriptionGrowth: 25,
      tierDistribution: { PLUS: 6, ELITE: 3, BUSINESS: 1, PREMIUM: 0 },
      ...over,
    },
  });
  const tx = (id: string, over: object = {}) => ({
    id,
    type: 'SUBSCRIPTION',
    amount: 999,
    currency: 'EUR',
    status: 'COMPLETED',
    description: `Plan ${id}`,
    refundedCents: 0,
    takenBackCents: 0,
    createdAt: '2026-03-10T11:00:00Z',
    sender: {
      email: `${id}@example.com`,
      profile: { username: `payer_${id}` },
    },
    ...over,
  });
  const show = () => renderWithProviders(<MonetizationTab />);
  const card = (label: string) =>
    screen.getByText(label).parentElement as HTMLElement;
  const tier = (label: string) =>
    screen.getByText(label).closest('.justify-between') as HTMLElement;
  const row = (text: string) =>
    screen.getByText(text).closest('[data-admin-row]') as HTMLElement;

  beforeEach(() => {
    api.getMonetizationAnalytics.mockResolvedValue(analytics() as never);
    api.getTransactions.mockResolvedValue(list([]) as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows placeholders while the figures load', () => {
    api.getMonetizationAnalytics.mockReturnValue(new Promise(() => {}));
    const { container } = show();

    expect(
      screen.getByRole('heading', { name: 'Monetization' }),
    ).toBeInTheDocument();
    expect(container.querySelectorAll('.animate-pulse .h-28')).toHaveLength(2);
    expect(
      screen.queryByRole('button', { name: 'Export the transactions as CSV' }),
    ).not.toBeInTheDocument();
  });

  it('says the figures could not be read', async () => {
    api.getMonetizationAnalytics.mockRejectedValue(new Error('down'));
    show();

    expect(await screen.findByText('Analytics Error')).toBeInTheDocument();
    expect(screen.queryByText('Transactions')).not.toBeInTheDocument();
  });

  it('shows revenue, subscriptions, growth and the share of each plan', async () => {
    show();

    await screen.findByText('Monthly recurring revenue');
    await waitFor(
      () => {
        expect(card('Monthly recurring revenue')).toHaveTextContent('120');
        expect(card('Active Subscriptions')).toHaveTextContent('14');
      },
      { timeout: 4000 },
    );
    // The growth is of new subscriptions: it is on that figure, once.
    expect(card('Active Subscriptions')).toHaveTextContent('+25%');
    expect(card('Monthly recurring revenue')).not.toHaveTextContent('%');
    expect(screen.getAllByText('+25%')).toHaveLength(1);
    expect(screen.queryByText('Stripe API')).not.toBeInTheDocument();

    expect(tier('Plus')).toHaveTextContent('6 members');
    expect(tier('Plus')).toHaveTextContent('60%');
    expect(tier('Creator')).toHaveTextContent('3 members');
    expect(tier('Creator')).toHaveTextContent('30%');
    expect(tier('Business')).toHaveTextContent('1 members');
    expect(tier('Business')).toHaveTextContent('10%');
    // Nobody holds a plan no longer sold: none is shown.
    expect(screen.queryByText(/no longer sold/)).not.toBeInTheDocument();
  });

  it('counts a plan no longer sold in the breakdown while someone holds it, and no Plus from an older server', async () => {
    api.getMonetizationAnalytics.mockResolvedValue(
      analytics({
        tierDistribution: { PREMIUM: 6, ELITE: 0, BUSINESS: 0, STUDIO_PRO: 2 },
      }) as never,
    );
    show();
    await waitFor(() =>
      expect(tier('Edits Studio Pro (no longer sold)')).toHaveTextContent(
        '2 members',
      ),
    );
    expect(tier('Edits Studio Pro (no longer sold)')).toHaveTextContent('25%');
    expect(tier('Premium (no longer sold)')).toHaveTextContent('75%');
    expect(screen.queryByText(/^Verified/)).not.toBeInTheDocument();
    expect(tier('Plus')).toHaveTextContent('0 members');
  });

  it.each([
    [-4, '-4%'],
    [0, '0%'],
  ])('writes a growth of %s as %s', async (subscriptionGrowth, text) => {
    api.getMonetizationAnalytics.mockResolvedValue(
      analytics({ subscriptionGrowth }) as never,
    );
    show();

    await screen.findByText('Active Subscriptions');
    expect(card('Active Subscriptions')).toHaveTextContent(text);
  });

  it('says no growth when it is not known', async () => {
    api.getMonetizationAnalytics.mockResolvedValue(
      analytics({ subscriptionGrowth: undefined }) as never,
    );
    show();

    await screen.findByText('Active Subscriptions');
    expect(card('Active Subscriptions')).not.toHaveTextContent('%');
  });

  it('shows zeros with nobody subscribed, without dividing by zero', async () => {
    api.getMonetizationAnalytics.mockResolvedValue({ data: {} } as never);
    show();

    await screen.findByText('Monthly recurring revenue');
    for (const name of ['Plus', 'Creator', 'Business']) {
      expect(tier(name)).toHaveTextContent('0 members');
      expect(tier(name)).toHaveTextContent('0%');
    }
    expect(card('Active Subscriptions')).toHaveTextContent('0');
  });

  it('lists the transactions with the amount in units and who paid', async () => {
    api.getTransactions.mockResolvedValue(
      list([
        tx('a'),
        tx('b', {
          amount: 50,
          status: 'FAILED',
          description: null,
          type: 'PROMOTION_PAYMENT',
          sender: { email: 'b@example.com', profile: null },
        }),
        tx('c', {
          status: 'REFUNDED',
          description: 'Refund c',
          refundedCents: 600,
          takenBackCents: 399,
        }),
        tx('d', { status: 'PENDING', sender: null, description: 'Wait d' }),
        tx('e', { status: 'weird', description: 'Odd e' }),
      ]) as never,
    );
    show();

    await screen.findByText('Plan a');
    const a = row('Plan a');
    expect(a).toHaveTextContent('€9.99 · SUBSCRIPTION');
    expect(a).toHaveTextContent('@payer_a');
    expect(a).not.toHaveTextContent('→');
    expect(within(a).getByText('Completed')).toHaveClass('text-green-400');
    expect(a).not.toHaveTextContent('COMPLETED');

    // Who paid by e-mail when there is no handle.
    const b = row('b@example.com');
    expect(b).toHaveTextContent('€0.50 · Promotion payment');
    expect(b).not.toHaveTextContent('→');
    expect(within(b).getByText('Failed')).toHaveClass('text-red-400');

    // What went back, by whom, only where some did.
    expect(row('Refund c')).toHaveTextContent('€6.00 refunded');
    expect(row('Refund c')).toHaveTextContent('€3.99 taken back by the bank');
    expect(a).not.toHaveTextContent(/refunded|taken back/);
    expect(row('Refund c')).toHaveTextContent('@payer_c');
    expect(row('Refund c')).not.toHaveTextContent('→');
    expect(within(row('Refund c')).getByText('Refunded')).toHaveClass(
      'text-white/60',
    );
    // A state the panel has no word for is shown as stored.
    expect(within(row('Odd e')).getByText('weird')).toBeInTheDocument();
    expect(row('Wait d')).toHaveTextContent('—');
    expect(within(row('Wait d')).getByText('Pending')).toHaveClass(
      'text-yellow-400',
    );
  });

  it('asks again from the first page on a new status or search', async () => {
    api.getTransactions.mockImplementation((pageNumber = 1) =>
      Promise.resolve(list([tx(`t${pageNumber}`)], pageNumber, 3) as never),
    );
    show();
    await screen.findByText('Plan t1');
    expect(api.getTransactions).toHaveBeenCalledWith(
      1,
      20,
      undefined,
      undefined,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await screen.findByText('Plan t2');

    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), {
      target: { value: 'FAILED' },
    });
    await waitFor(() =>
      expect(api.getTransactions).toHaveBeenLastCalledWith(
        1,
        20,
        'FAILED',
        undefined,
      ),
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Next page' }));
    await waitFor(() =>
      expect(api.getTransactions).toHaveBeenLastCalledWith(
        2,
        20,
        'FAILED',
        undefined,
      ),
    );
    fireEvent.change(
      screen.getByRole('textbox', {
        name: 'Search by user, email, or description...',
      }),
      { target: { value: 'ana' } },
    );
    await waitFor(() =>
      expect(api.getTransactions).toHaveBeenLastCalledWith(
        1,
        20,
        'FAILED',
        'ana',
      ),
    );
  });

  it('says there are no transactions', async () => {
    show();

    expect(await screen.findByText('No transactions')).toBeInTheDocument();
  });

  it('downloads the ledger as a file and says so', async () => {
    const created = vi.fn(() => 'blob:ledger');
    const revoked = vi.fn();
    vi.stubGlobal('URL', {
      createObjectURL: created,
      revokeObjectURL: revoked,
    });
    let name = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      name = this.download;
    });
    vi.mocked(paymentsApi.getAdminLedger).mockResolvedValue('date,amount');
    show();
    await screen.findByText('Monthly recurring revenue');

    fireEvent.click(
      screen.getByRole('button', { name: 'Export the transactions as CSV' }),
    );

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Transactions exported'),
    );
    expect(name).toBe('circlesfera-ledger.csv');
    expect((created.mock.calls[0] as unknown as [Blob])[0].type).toBe(
      'text/csv',
    );
    expect(revoked).toHaveBeenCalledWith('blob:ledger');
  });

  it.each([
    ['', new Error('no'), 'The transactions could not be exported'],
    [
      ', and that there is no connection when that is why',
      { isNetworkError: true },
      "You're offline or the connection failed. Check it and try again.",
    ],
  ])(
    'says so when the ledger cannot be produced%s',
    async (_name, error, said) => {
      vi.mocked(paymentsApi.getAdminLedger).mockRejectedValue(error);
      show();
      await screen.findByText('Monthly recurring revenue');

      fireEvent.click(
        screen.getByRole('button', { name: 'Export the transactions as CSV' }),
      );

      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(said));
    },
  );
});
