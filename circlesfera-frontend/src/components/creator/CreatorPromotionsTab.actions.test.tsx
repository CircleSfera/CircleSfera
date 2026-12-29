import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CreatorPromotion,
  creatorApi,
} from '../../services/creator.service';
import { useAuthStore } from '../../stores/authStore';
import { renderWithProviders } from '../../test/test-utils';
import CreatorPromotionsTab from './CreatorPromotionsTab';

vi.mock('../../services/creator.service', async (original) => ({
  ...(await original<typeof import('../../services/creator.service')>()),
  creatorApi: {
    getPromotionsOnSale: vi.fn(async () => ({ data: { onSale: true } })),
    getPromotions: vi.fn(),
    cancelPromotion: vi.fn(),
    pausePromotion: vi.fn(),
    resumePromotion: vi.fn(),
    createPromotion: vi.fn(),
    updatePromotion: vi.fn(),
  },
}));
vi.mock('framer-motion', async () =>
  (await import('../../test/still-motion')).stillMotion(),
);
vi.mock('./PromoteModal', () => ({
  default: ({
    onClose,
    post,
    story,
  }: {
    onClose: () => void;
    post?: {
      id: string;
      caption?: string | null;
      media?: { url: string; type?: string }[];
    };
    story?: {
      id: string;
      thumbnail?: string | null;
      isVideo?: boolean;
      expiresAt?: string;
    };
  }) => (
    <div role="dialog" aria-label="new campaign">
      {story ? (
        <p>
          promoting the story {story.id} of {story.thumbnail}
          {story.isVideo ? ', a video' : ''}
        </p>
      ) : null}
      {story ? <p>until {story.expiresAt}</p> : null}
      {post ? (
        <p>
          promoting {post.id}: {post.caption}
        </p>
      ) : null}
      {post?.media?.map(({ url, type }) => (
        <p key={url}>
          with the {type} {url}
        </p>
      ))}
      <button type="button" onClick={onClose}>
        close new campaign
      </button>
    </div>
  ),
}));

const NOW = new Date('2026-03-10T12:00:00Z');
const day = (offset: number) =>
  new Date(NOW.getTime() + offset * 86_400_000).toISOString();

const promo = (
  id: string,
  over: Partial<CreatorPromotion> = {},
): CreatorPromotion => ({
  id,
  targetType: 'POST',
  targetId: `post-${id}`,
  budgetCents: 2500,
  currency: 'EUR',
  status: 'ACTIVE',
  startDate: day(-2),
  endDate: day(8),
  reach: 1200,
  clicks: 60,
  createdAt: day(-2),
  target: {
    caption: `Caption ${id}`,
    thumbnail: `https://cdn.example/${id}.jpg`,
  },
  ...over,
});

const toastSpy = vi.fn();

function list(promos: CreatorPromotion[], totalPages = 1) {
  vi.mocked(creatorApi.getPromotions).mockImplementation((page = 1) =>
    Promise.resolve({
      data: {
        data: promos,
        meta: { total: promos.length, page, limit: 10, totalPages },
      },
    } as never),
  );
}

async function show(promos: CreatorPromotion[], totalPages = 1) {
  list(promos, totalPages);
  const view = renderWithProviders(<CreatorPromotionsTab onToast={toastSpy} />);
  await waitFor(() => expect(creatorApi.getPromotions).toHaveBeenCalled());
  if (promos.length)
    await screen.findByRole('button', { name: 'New campaign' });
  return view;
}

/** Opens a campaign from the list and gives back its detail. */
async function open(caption: string) {
  fireEvent.click(
    await screen.findByRole('button', {
      name: new RegExp(`^Open the campaign: .*${caption}`),
    }),
  );
  return screen.getByRole('dialog');
}

describe('CreatorPromotionsTab with campaigns', () => {
  beforeEach(() => {
    // Promotions are offered to a Creator or Business Profile.
    useAuthStore.setState({
      profile: { id: 'p1', accountType: 'CREATOR' } as never,
    });
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  });
  afterEach(() => vi.useRealTimers());

  it('asks for ten campaigns of the first page and shows the list waiting meanwhile', () => {
    vi.mocked(creatorApi.getPromotions).mockReturnValue(new Promise(() => {}));
    const { container } = renderWithProviders(
      <CreatorPromotionsTab onToast={toastSpy} />,
    );

    expect(creatorApi.getPromotions).toHaveBeenCalledWith(1, 10);
    expect(container.querySelectorAll('.animate-pulse')).toHaveLength(3);
  });

  it.each([
    ['DONE', 'The budget it did not use was given back to you.'],
    ['UNDER_WAY', 'The budget it did not use is being given back to you.'],
    [null, null],
  ] as const)(
    'says why one was rejected, what happens with its money and how to appeal: %s',
    async (refund, money) => {
      await show([
        promo('a', {
          status: 'REJECTED',
          rejectionRule: 'MISLEADING',
          rejectionReason: 'There is no such discount',
          moneyBack: refund,
        }),
      ]);

      const detail = await open('Caption a');
      expect(detail).toHaveTextContent('Rejected');
      expect(detail).toHaveTextContent('There is no such discount');
      expect(
        within(detail).getByRole('link', { name: 'Appeal' }),
      ).toHaveAttribute(
        'href',
        '/accounts/appeals?targetType=PROMOTION_REJECTION&targetId=a',
      );
      if (money) expect(detail).toHaveTextContent(money);
      else expect(detail).not.toHaveTextContent(/given back/);
    },
  );

  it('lists every campaign with its state in words, running or not', async () => {
    await show([
      promo('a'),
      promo('b', { status: 'PENDING' }),
      promo('c', { status: 'paused' }),
      promo('d', { status: 'COMPLETED' }),
      promo('e', { status: 'cancelled', target: null }),
    ]);

    // The state is drawn twice per row: under the facts on a phone, at the
    // end of the row on desktop.
    expect(screen.getAllByText('Running')).toHaveLength(2);
    expect(screen.getAllByText('Awaiting payment')).toHaveLength(2);
    expect(screen.getAllByText('Paused')).toHaveLength(2);
    expect(screen.getAllByText('Finished')).toHaveLength(2);
    expect(screen.getAllByText('Cancelled')).toHaveLength(2);
    expect(
      screen.getAllByText('€25.00 left · 1,200 people reached'),
    ).toHaveLength(5);
    expect(screen.queryByText(/ACTIVE|PENDING|25\.00 EUR/)).toBeNull();
  });

  it.each([
    ['REJECTED', 'Rejected'],
    ['FAILED', 'Payment failed'],
  ])(
    'keeps a campaign that ended as %s in the list, saying why',
    async (status, badge) => {
      await show([promo('r', { status })]);

      expect(screen.getAllByText(badge)).toHaveLength(2);

      const detail = within(await open('Caption r'));
      expect(detail.getByText(badge)).toBeInTheDocument();
      expect(
        detail.getByRole('button', { name: 'Repeat' }),
      ).toBeInTheDocument();
    },
  );

  it('names a campaign by its kind when its post has no caption or picture', async () => {
    await show([promo('a', { target: null, targetType: 'FRAME' })]);
    expect(screen.getByText('Campaign of a frame')).toBeInTheDocument();
  });

  describe('the detail of a campaign under way', () => {
    it('shows the budget left, the reach and the click rate worked out from them', async () => {
      await show([promo('a')]);
      const detail = within(await open('Caption a'));

      expect(detail.getByText('Budget left')).toBeInTheDocument();
      expect(detail.getByText('€25.00')).toBeInTheDocument();
      expect(detail.getByText('1,200')).toBeInTheDocument();
      // 60 clicks out of 1200 people.
      expect(detail.getByText('5.00 %')).toBeInTheDocument();
      expect(detail.getByText('8 days left')).toBeInTheDocument();
      // A cost per click cannot be worked out from the budget that is left.
      expect(detail.queryByText(/CPC/)).not.toBeInTheDocument();
    });

    it('shows a zero rate for a campaign nobody has seen yet', async () => {
      await show([promo('a', { reach: 0, clicks: 0 })]);
      const detail = within(await open('Caption a'));

      expect(detail.getByText('0.00 %')).toBeInTheDocument();
    });

    it.each([
      [
        'before it starts',
        { startDate: day(1), endDate: day(5) },
        '0',
        '5 days left',
      ],
      [
        'half way',
        { startDate: day(-5), endDate: day(5) },
        '50',
        '5 days left',
      ],
      [
        'past its end',
        { startDate: day(-9), endDate: day(-1) },
        '100',
        '0 days left',
      ],
    ])('draws how far it has run %s', async (_when, dates, done, left) => {
      await show([promo('a', dates)]);
      const detail = within(await open('Caption a'));

      expect(detail.getByRole('progressbar')).toHaveAttribute(
        'aria-valuenow',
        done,
      );
      expect(detail.getByText(left)).toBeInTheDocument();
    });

    it('pauses a campaign under way and says so', async () => {
      vi.mocked(creatorApi.pausePromotion).mockResolvedValue({} as never);
      await show([promo('a')]);
      await open('Caption a');
      expect(
        screen.queryByRole('button', { name: 'Resume' }),
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Pause' }));

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith('Campaign paused', 'success'),
      );
      expect(creatorApi.pausePromotion).toHaveBeenCalledWith('a');
      expect(creatorApi.getPromotions).toHaveBeenCalledTimes(2);
    });

    it('resumes a paused campaign and says so', async () => {
      vi.mocked(creatorApi.resumePromotion).mockResolvedValue({} as never);
      await show([promo('a', { status: 'PAUSED' })]);
      await open('Caption a');
      expect(
        screen.queryByRole('button', { name: 'Pause' }),
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Resume' }));

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith('Campaign resumed', 'success'),
      );
      expect(creatorApi.resumePromotion).toHaveBeenCalledWith('a');
    });

    it('says so when pausing or resuming fails', async () => {
      vi.mocked(creatorApi.pausePromotion).mockRejectedValue(new Error('down'));
      vi.mocked(creatorApi.resumePromotion).mockRejectedValue(
        new Error('down'),
      );
      const first = await show([promo('a')]);
      await open('Caption a');
      fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith('Error pausing', 'error'),
      );
      first.unmount();

      await show([promo('b', { status: 'PAUSED' })]);
      await open('Caption b');
      fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith('Error resuming', 'error'),
      );
    });

    it('adds one day to the end of the campaign', async () => {
      vi.mocked(creatorApi.updatePromotion).mockResolvedValue({} as never);
      await show([promo('a')]);
      await open('Caption a');

      fireEvent.click(screen.getByRole('button', { name: '+1 day' }));

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith(
          'Campaign extended by 1 day',
          'success',
        ),
      );
      expect(creatorApi.updatePromotion).toHaveBeenCalledWith('a', {
        endDate: day(9),
      });
    });

    it('says why the end could not be moved', async () => {
      vi.mocked(creatorApi.updatePromotion).mockRejectedValue({
        status: 400,
        data: { errorCode: 'PROMOTION_ENDED' },
      });
      await show([promo('a')]);
      await open('Caption a');
      fireEvent.click(screen.getByRole('button', { name: '+1 day' }));
      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith(
          'The promotion has ended.',
          'error',
        ),
      );
    });

    it('says so when the end could not be moved, and offers no extra day to one not yet paid', async () => {
      vi.mocked(creatorApi.updatePromotion).mockRejectedValue(
        new Error('down'),
      );
      const first = await show([promo('a')]);
      await open('Caption a');
      fireEvent.click(screen.getByRole('button', { name: '+1 day' }));
      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith(
          'Could not update campaign',
          'error',
        ),
      );
      first.unmount();

      await show([promo('b', { status: 'PENDING' })]);
      await open('Caption b');
      expect(
        screen.queryByRole('button', { name: '+1 day' }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Pause' }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Cancel the campaign' }),
      ).toBeInTheDocument();
    });
  });

  describe('cancelling a campaign', () => {
    it('asks first, saying how much comes back, and can be called off', async () => {
      await show([promo('a')]);
      await open('Caption a');

      fireEvent.click(
        screen.getByRole('button', { name: 'Cancel the campaign' }),
      );
      expect(
        screen.getByText('The budget not used will be refunded: €25.00.'),
      ).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'No' }));
      expect(
        screen.queryByRole('button', { name: 'Confirm' }),
      ).not.toBeInTheDocument();
      expect(creatorApi.cancelPromotion).not.toHaveBeenCalled();
    });

    it('does not promise a refund for a campaign with nothing left', async () => {
      await show([promo('a', { budgetCents: 0 })]);
      await open('Caption a');
      fireEvent.click(
        screen.getByRole('button', { name: 'Cancel the campaign' }),
      );
      expect(screen.queryByText(/will be refunded/)).not.toBeInTheDocument();
    });

    it('says how much was refunded when the refund went through', async () => {
      vi.mocked(creatorApi.cancelPromotion).mockResolvedValue({
        data: {
          refund: { status: 'succeeded', amount: 12.5, currency: 'EUR' },
        },
      } as never);
      await show([promo('a')]);
      await open('Caption a');

      fireEvent.click(
        screen.getByRole('button', { name: 'Cancel the campaign' }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith(
          'Campaign cancelled. €12.50 will be refunded.',
          'success',
        ),
      );
      expect(creatorApi.cancelPromotion).toHaveBeenCalledWith('a');
      expect(
        screen.queryByRole('button', { name: 'Confirm' }),
      ).not.toBeInTheDocument();
    });

    it.each([
      [
        'there was nothing to refund',
        { status: 'succeeded', amount: 0, currency: 'EUR' },
      ],
      [
        'the refund was skipped',
        { status: 'skipped_unpaid', amount: 5, currency: 'EUR' },
      ],
      ['the answer has no refund', undefined],
    ])('says only that it was cancelled when %s', async (_why, refund) => {
      vi.mocked(creatorApi.cancelPromotion).mockResolvedValue({
        data: { refund },
      } as never);
      await show([promo('a')]);
      await open('Caption a');

      fireEvent.click(
        screen.getByRole('button', { name: 'Cancel the campaign' }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith('Campaign cancelled', 'success'),
      );
    });

    it('says the refund is under way when another try is making it', async () => {
      vi.mocked(creatorApi.cancelPromotion).mockResolvedValue({
        data: {
          refund: { status: 'in_progress', amount: 0, currency: 'EUR' },
        },
      } as never);
      await show([promo('a')]);
      await open('Caption a');

      fireEvent.click(
        screen.getByRole('button', { name: 'Cancel the campaign' }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith(
          'Campaign cancelled. The budget not used is being refunded.',
          'success',
        ),
      );
    });

    it('keeps asking when the cancellation fails', async () => {
      vi.mocked(creatorApi.cancelPromotion).mockRejectedValue(
        new Error('down'),
      );
      await show([promo('a')]);
      await open('Caption a');

      fireEvent.click(
        screen.getByRole('button', { name: 'Cancel the campaign' }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

      await waitFor(() =>
        expect(toastSpy).toHaveBeenCalledWith('Error cancelling', 'error'),
      );
      expect(
        screen.getByRole('button', { name: 'Confirm' }),
      ).toBeInTheDocument();
    });
  });

  it.each([
    ['video', true],
    ['image', false],
  ])(
    'draws what a post shows as the %s it is, also when repeating it',
    async (type, isVideo) => {
      const thumbnail = `https://cdn.example/a.${type}`;
      const { container } = await show([
        promo('a', {
          status: 'COMPLETED',
          target: { caption: 'Caption a', thumbnail, isVideo, type: 'FRAME' },
        }),
      ]);

      expect(
        container.querySelector(isVideo ? 'video' : 'img'),
      ).toHaveAttribute('src', thumbnail);
      expect(container.querySelector(isVideo ? 'img' : 'video')).toBeNull();
      await open('Caption a');
      fireEvent.click(screen.getByRole('button', { name: 'Repeat' }));
      expect(
        await screen.findByText(`with the ${type} ${thumbnail}`),
      ).toBeInTheDocument();
    },
  );

  describe('repeating a finished campaign', () => {
    it('opens a new promotion of the same post, to choose its budget and days', async () => {
      await show([promo('d', { status: 'COMPLETED', budgetCents: 1550 })]);
      await open('Caption d');
      expect(
        screen.queryByRole('button', { name: 'Cancel the campaign' }),
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Repeat' }));

      expect(
        await screen.findByText('promoting post-d: Caption d'),
      ).toBeInTheDocument();
      // Nothing is charged from here: the dialog leads to the payment.
      expect(creatorApi.createPromotion).not.toHaveBeenCalled();

      fireEvent.click(
        screen.getByRole('button', { name: 'close new campaign' }),
      );
      await waitFor(() =>
        expect(
          screen.queryByText('promoting post-d: Caption d'),
        ).not.toBeInTheDocument(),
      );
    });
  });

  it('opens the new campaign dialog from the button, and from the empty state', async () => {
    const first = await show([promo('a')]);
    fireEvent.click(screen.getByRole('button', { name: 'New campaign' }));
    expect(
      screen.getByRole('dialog', { name: 'new campaign' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'close new campaign' }));
    expect(
      screen.queryByRole('dialog', { name: 'new campaign' }),
    ).not.toBeInTheDocument();
    first.unmount();

    await show([]);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create my first campaign' }),
    );
    expect(
      screen.getByRole('dialog', { name: 'new campaign' }),
    ).toBeInTheDocument();
  });

  it('moves between pages and stops at both ends', async () => {
    await show([promo('a')], 2);
    const prev = screen.getByRole('button', { name: /prev/i });
    const next = screen.getByRole('button', { name: /next/i });
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
    expect(prev).toBeDisabled();

    fireEvent.click(next);
    await screen.findByText('Page 2 of 2');
    expect(creatorApi.getPromotions).toHaveBeenLastCalledWith(2, 10);
    expect(screen.getByRole('button', { name: /next/i })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /prev/i }));
    await screen.findByText('Page 1 of 2');
  });

  it('shows no page controls for a single page', async () => {
    await show([promo('a')]);
    expect(screen.queryByText(/^Page /)).not.toBeInTheDocument();
  });

  it.each([
    ['PROMOTION_CONTENT_NOT_PUBLIC', /is not public/],
    ['CONTENT_UNDER_REVIEW', /being checked/],
    ['POST_NOT_FOUND', /no longer available/],
    ['PROFILE_SUSPENDED', /the profile is suspended\. .* budget .* refunded/],
    ['PAYMENT_DISPUTED', /disputes its payment/],
  ] as const)(
    'says why a campaign that runs is shown to nobody: %s',
    async (notShown, words) => {
      await show([promo('a', { notShown })]);

      expect(await screen.findAllByText('Not showing')).not.toHaveLength(0);
      expect(screen.queryByText('Running')).not.toBeInTheDocument();
      expect(await open('Caption a')).toHaveTextContent(words);
    },
  );

  it.each([
    ['CANCELLED', null, true],
    ['COMPLETED', null, true],
    ['COMPLETED', '2026-12-22T10:00:00Z', false],
  ])(
    'says what happens to the budget left of one that ended disputed: %s, refunded %s',
    async (status, refundedAt, said) => {
      await show([
        promo('a', {
          status,
          refundedAt,
          budgetCents: 750,
          disputedAt: '2026-12-20T10:00:00Z',
        }),
      ]);

      const words = (await open('Caption a')).textContent ?? '';
      expect(/refunded once the dispute ends/.test(words)).toBe(said);
    },
  );

  it('says a refund waits for the bank on cancelling one whose payment it disputes', async () => {
    await show([
      promo('a', { notShown: 'PAYMENT_DISPUTED', budgetCents: 750 }),
    ]);
    const detail = await open('Caption a');
    fireEvent.click(
      within(detail).getByRole('button', { name: /cancel the campaign/i }),
    );

    expect(
      within(detail).getByRole('button', { name: 'Confirm' }),
    ).toBeInTheDocument();
    expect(detail).toHaveTextContent(/If the payment stands once the dispute/);
    expect(detail).not.toHaveTextContent(/budget not used will be refunded:/);
  });

  describe('the campaign of a story', () => {
    const ofStory = (over: Partial<CreatorPromotion> = {}) =>
      promo('s', {
        targetType: 'STORY',
        targetId: 'story-1',
        startDate: day(-0.5),
        createdAt: day(-0.5),
        endDate: day(0.25),
        target: {
          caption: null,
          thumbnail: 'https://cdn.example/s.jpg',
          type: 'STORY',
          expiresAt: day(0.25),
        },
        ...over,
      });
    const ends = NOW.getTime() + 0.25 * 86_400_000;
    const at = new Date(ends).toLocaleDateString('en', {
      day: 'numeric',
      month: 'long',
      hour: 'numeric',
      minute: '2-digit',
    });

    it('is named as one of a story, with its picture and the hour it ends', async () => {
      const { container } = await show([ofStory()]);

      expect(screen.getByText('Campaign of a story')).toBeInTheDocument();
      const picture = container.querySelector<HTMLElement>(
        'img[src="https://cdn.example/s.jpg"]',
      );
      expect(picture?.parentElement?.style.aspectRatio).toBe('9 / 16');
      expect(screen.getByText(new RegExp(`· ends on ${at}`))).toBeVisible();
      // Whole days would say more than the hours it has.
      expect(screen.queryByText(/day left/)).not.toBeInTheDocument();
    });

    it('offers no day more, which its story may not reach, and still can be paused or cancelled', async () => {
      await show([ofStory()]);
      const detail = within(await open('Campaign of a story'));

      expect(
        detail.queryByRole('button', { name: '+1 day' }),
      ).not.toBeInTheDocument();
      expect(detail.getByText(`ends on ${at}`)).toBeInTheDocument();
      expect(detail.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
      expect(
        detail.getByRole('button', { name: 'Cancel the campaign' }),
      ).toBeInTheDocument();
    });

    it.each([
      ['STORY_NOT_FOUND', /the story has ended or is no longer available/],
      ['CONTENT_UNDER_REVIEW', /the story is being checked/],
      ['PROMOTION_CONTENT_NOT_PUBLIC', /not everyone can see the story/],
      ['PROFILE_SUSPENDED', /the profile is suspended/],
      ['PAYMENT_DISPUTED', /disputes its payment/],
    ] as const)(
      'says of a story why it is shown to nobody: %s',
      async (notShown, words) => {
        await show([ofStory({ notShown })]);

        expect(await screen.findAllByText('Not showing')).not.toHaveLength(0);
        const detail = await open('Campaign of a story');
        expect(detail).toHaveTextContent(words);
        expect(detail).not.toHaveTextContent(/\bpost\b/);
      },
    );

    it('shows the first frame of a video with no cover, also when repeating it', async () => {
      const video = 'https://cdn.example/s.mp4';
      const { container } = await show([
        ofStory({
          status: 'CANCELLED',
          target: {
            thumbnail: video,
            isVideo: true,
            type: 'STORY',
            expiresAt: day(1),
          },
        }),
      ]);

      expect(container.querySelector('video')).toHaveAttribute('src', video);
      expect(container.querySelector('img')).toBeNull();
      await open('Campaign of a story');
      fireEvent.click(screen.getByRole('button', { name: 'Repeat' }));
      expect(
        await screen.findByText(
          `promoting the story story-1 of ${video}, a video`,
        ),
      ).toBeInTheDocument();
    });

    const HOUR = 1 / 24;
    const lasting = (days: number) => ({
      target: {
        thumbnail: 'https://cdn.example/s.jpg',
        type: 'STORY',
        expiresAt: day(days),
      },
    });

    it.each([
      ['six hours', {}, day(0.25)],
      // As long as a purchase needs, however old the campaign is.
      ['an hour', { ...lasting(HOUR), createdAt: day(-3) }, day(HOUR)],
    ])(
      'can be repeated while the story has %s left, and says when it ends',
      async (_left, over, expiresAt) => {
        await show([ofStory({ status: 'CANCELLED', ...over })]);
        await open('Campaign of a story');
        fireEvent.click(screen.getByRole('button', { name: 'Repeat' }));

        expect(
          await screen.findByText(
            'promoting the story story-1 of https://cdn.example/s.jpg',
          ),
        ).toBeInTheDocument();
        expect(screen.getByText(`until ${expiresAt}`)).toBeInTheDocument();
      },
    );

    it.each([
      ['the story has less than an hour left', lasting(HOUR * 0.99)],
      ['the story ended', lasting(-HOUR)],
      ['the story is erased', { target: null }],
    ])('cannot be repeated once %s', async (_when, over) => {
      await show([ofStory({ status: 'COMPLETED', ...over })]);
      const detail = within(await open('Campaign of a story'));

      expect(detail.getByText('Finished')).toBeInTheDocument();
      expect(
        detail.queryByRole('button', { name: 'Repeat' }),
      ).not.toBeInTheDocument();
    });
  });
});
