import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreatorPost } from '../../services/creator.service';
import { creatorApi } from '../../services/creator.service';
import { renderWithProviders } from '../../test/test-utils';
import PromoteModal, { type StoryToPromote } from './PromoteModal';

const prompt = vi.hoisted(() => vi.fn());
vi.mock('../../utils/identityVerification', () => ({
  promptIdentityVerification: prompt,
}));
vi.mock('../../services/creator.service', async (original) => ({
  ...(await original<typeof import('../../services/creator.service')>()),
  creatorApi: {
    createPromotion: vi.fn(),
    getPosts: vi.fn(),
    getPromotionAudience: vi.fn(),
  },
}));

const post: CreatorPost = {
  id: 'post-1',
  caption: 'Sunset reel',
  type: 'POST',
  views: 10,
  performanceScore: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  _count: { likes: 4, comments: 2, bookmarks: 0 },
};
const frame: CreatorPost = {
  ...post,
  id: 'frame-1',
  caption: 'Morning frame',
  type: 'FRAME',
};

const checkoutUrl = 'https://checkout.stripe.com/c/pay/cs_test_boost';

describe('PromoteModal', () => {
  const onClose = vi.fn();
  const onToast = vi.fn();
  // Opened on a post, it waits for the answer about it.
  const open = async (given?: CreatorPost, lng?: 'en' | 'es') => {
    renderWithProviders(
      <PromoteModal post={given} onClose={onClose} onToast={onToast} />,
      lng ? { lng } : undefined,
    );
    await waitFor(
      () =>
        expect(
          screen.queryByTestId('promote-checking'),
        ).not.toBeInTheDocument(),
      { timeout: 15_000 },
    );
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(creatorApi.createPromotion).mockResolvedValue({
      data: { url: checkoutUrl },
    } as never);
    vi.mocked(creatorApi.getPosts).mockResolvedValue({
      data: { data: [post, frame], meta: { total: 2 } },
    } as never);
    vi.mocked(creatorApi.getPromotionAudience).mockResolvedValue({
      data: {
        peopleRange: { from: 4200, to: 5000 },
        people: 5000,
        maxShows: 3500,
      },
    } as never);
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: { href: 'http://localhost/p/post-1' },
    });
  });

  it('closes without creating anything', async () => {
    const user = userEvent.setup();
    await open(post);

    expect(
      screen.getByRole('heading', { name: 'Promote a post' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /close/i }));

    expect(onClose).toHaveBeenCalled();
    expect(creatorApi.createPromotion).not.toHaveBeenCalled();
  });

  it('opens from a post on its settings, with 5 euros a day for 7 days', async () => {
    const user = userEvent.setup();
    await open(post);

    expect(creatorApi.getPosts).not.toHaveBeenCalled();
    expect(screen.getByText('Sunset reel')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Choose another' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '€5' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: '7 days' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // Paying waits for the consent to start at once.
    await user.click(
      screen.getByRole('checkbox', { name: /14-day right of withdrawal/ }),
    );
    await user.click(
      screen.getByRole('button', { name: 'Pay €35 and promote' }),
    );

    await waitFor(() =>
      expect(creatorApi.createPromotion).toHaveBeenCalledWith({
        targetType: 'post',
        targetId: 'post-1',
        dailyBudget: 5,
        durationDays: 7,
        currency: 'EUR',
        countries: undefined,
        // The language of whoever buys it, unless they choose another.
        languages: ['en'],
        withdrawalConsent: true,
      }),
    );
    await waitFor(() => expect(window.location.href).toBe(checkoutUrl));
    expect(onToast).toHaveBeenCalledWith(
      'Redirecting to secure checkout...',
      'success',
    );
  });

  it.each([
    ['a picture', { url: '/a.jpg', type: 'image' }, 'img', '/a.jpg'],
    ['a video', { url: '/a.mp4', type: 'video' }, 'video', '/a.mp4'],
    [
      'a video with a cover',
      { url: '/a.mp4', type: 'video', thumbnailUrl: '/cover.jpg' },
      'img',
      '/cover.jpg',
    ],
  ])(
    'draws %s as what it is, on its settings and in the list to choose from',
    async (_what, media, tag, src) => {
      const shown = { ...frame, media: [media] };
      const drawn = () => {
        const all = document.querySelectorAll('img, video');
        expect(all).toHaveLength(1);
        expect(all[0]?.tagName.toLowerCase()).toBe(tag);
        expect(all[0]).toHaveAttribute('src', src);
      };
      vi.mocked(creatorApi.getPosts).mockResolvedValue({
        data: { data: [shown], meta: { total: 1 } },
      } as never);
      await open();
      const inList = await screen.findByRole('button', {
        name: /Morning frame/,
      });
      drawn();
      await userEvent.setup().click(inList);
      await screen.findByRole('button', { name: 'Choose another' });
      drawn();
    },
  );

  it('sends the chosen budget and days, the countries chosen from the list and the language', async () => {
    const user = userEvent.setup();
    await open(frame);

    expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(screen.getByRole('button', { name: 'Both' }));

    await user.click(screen.getByRole('button', { name: '€25' }));
    await user.click(screen.getByRole('button', { name: '14 days' }));
    expect(screen.getByText('Everywhere')).toBeInTheDocument();
    const picker = screen.getByLabelText('Countries (optional)');
    await user.selectOptions(picker, 'ES');
    await user.selectOptions(picker, 'PT');
    await user.selectOptions(picker, 'FR');
    // A country chosen is taken off the list, and can be removed again.
    expect(
      screen.queryByRole('option', { name: 'Spain' }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove France' }));
    // Paying waits for the consent to start at once.
    await user.click(
      screen.getByRole('checkbox', { name: /14-day right of withdrawal/ }),
    );
    await user.click(
      screen.getByRole('button', { name: 'Pay €350 and promote' }),
    );

    await waitFor(() =>
      expect(creatorApi.createPromotion).toHaveBeenCalledWith({
        targetType: 'frame',
        targetId: 'frame-1',
        dailyBudget: 25,
        durationDays: 14,
        currency: 'EUR',
        countries: ['ES', 'PT'],
        languages: ['es', 'en'],
        withdrawalConsent: true,
      }),
    );
  });

  it('says what is paid and when the promotion ends, and asks no objective or interests', async () => {
    await open(post);

    // The budget includes the taxes of the buyer's country, as plan prices
    // do: sold worldwide, it never names one country's VAT.
    expect(screen.getByText('Taxes included')).toBeInTheDocument();
    expect(
      screen.getByText(
        "Final price in euros. If your country has taxes, they are already in the price; you'll see the breakdown when you pay and on the invoice.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/VAT included/)).not.toBeInTheDocument();

    expect(
      screen.getByText(
        'You pay it now, once. The promotion ends when the budget is spent or after 7 days, whichever comes first.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/objective/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/interests/i)).not.toBeInTheDocument();
    // No price per view or impression is shown.
    expect(screen.queryByText(/per 1,000|impression/i)).not.toBeInTheDocument();
  });

  it('shows a range of the people who can see it, said to be an estimate, and the exact most times it is shown, again when the choices change', async () => {
    const user = userEvent.setup();
    await open(post);

    expect(await screen.findByText('4,200–5,000 people')).toBeInTheDocument();
    // The range is read, not the single figure kept for older app bundles.
    expect(screen.queryByText('5,000 people')).not.toBeInTheDocument();
    expect(screen.getByText('3,500 times')).toBeInTheDocument();
    expect(
      screen.getByText(
        'An estimate of the people active in the last 30 days whom what you chose reaches; some may not see it because of their own settings. Each person counts once a day. What is not shown is refunded to you, and afterwards you see how many it actually reached.',
      ),
    ).toBeInTheDocument();
    expect(creatorApi.getPromotionAudience).toHaveBeenLastCalledWith({
      dailyBudget: 5,
      durationDays: 7,
      countries: [],
      languages: ['en'],
      postId: 'post-1',
    });

    vi.mocked(creatorApi.getPromotionAudience).mockResolvedValue({
      data: {
        peopleRange: { from: 4200, to: 5000 },
        people: 5000,
        maxShows: 7000,
      },
    } as never);
    await user.click(screen.getByRole('button', { name: '€10' }));

    expect(await screen.findByText('7,000 times')).toBeInTheDocument();
    expect(creatorApi.getPromotionAudience).toHaveBeenLastCalledWith({
      dailyBudget: 10,
      durationDays: 7,
      countries: [],
      languages: ['en'],
      postId: 'post-1',
    });
  });

  it('gives no number of people when too few are there, and still the most times', async () => {
    vi.mocked(creatorApi.getPromotionAudience).mockResolvedValue({
      data: { peopleRange: null, people: null, maxShows: 3500 },
    } as never);
    await open(post);
    expect(
      await screen.findByText(
        'Too few people yet to give the figure for what you chose',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('3,500 times')).toBeInTheDocument();
  });

  it('says when the figures could not be worked out', async () => {
    vi.mocked(creatorApi.getPromotionAudience).mockRejectedValue(
      new Error('down'),
    );
    await open(post);
    // Both figures say so.
    expect(
      await screen.findAllByText(
        'Could not be worked out',
        {},
        { timeout: 5000 },
      ),
    ).toHaveLength(2);
  });

  it('asks which post first when it opens with none', async () => {
    const user = userEvent.setup();
    await open();

    expect(
      await screen.findByRole('heading', {
        name: 'Which post do you want to promote?',
      }),
    ).toBeInTheDocument();
    await user.click(
      await screen.findByRole('button', { name: /Sunset reel/ }),
    );

    expect(
      screen.getByRole('heading', { name: 'Promote a post' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Choose another' }));
    expect(
      screen.getByRole('heading', {
        name: 'Which post do you want to promote?',
      }),
    ).toBeInTheDocument();
  });

  it('says there is nothing to promote when there are no posts', async () => {
    vi.mocked(creatorApi.getPosts).mockResolvedValue({
      data: { data: [], meta: { total: 0 } },
    } as never);
    await open();

    expect(
      await screen.findByText('You have no posts to promote yet.'),
    ).toBeInTheDocument();
  });

  it('leads to the section of the Terms about promotions, not to the terms of the ads', async () => {
    await open(post);

    const link = screen.getByRole('link', { name: 'section 8 of the Terms' });
    expect(link).toHaveAttribute('href', '/terms#promotions');
    expect(link.closest('p')).toHaveTextContent(
      'By promoting you accept section 8 of the Terms, about promotions.',
    );
  });

  it('says so when the checkout has no address, and stays', async () => {
    const user = userEvent.setup();
    vi.mocked(creatorApi.createPromotion).mockResolvedValue({
      data: { url: null },
    } as never);
    await open(post);

    // Paying waits for the consent to start at once.

    await user.click(
      screen.getByRole('checkbox', { name: /14-day right of withdrawal/ }),
    );

    await user.click(
      screen.getByRole('button', { name: 'Pay €35 and promote' }),
    );

    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith('Error creating promotion', 'error'),
    );
    expect(window.location.href).toBe('http://localhost/p/post-1');
  });

  it('says so when the campaign cannot be created', async () => {
    const user = userEvent.setup();
    vi.mocked(creatorApi.createPromotion).mockRejectedValue(new Error('no'));
    await open(post);

    // Paying waits for the consent to start at once.

    await user.click(
      screen.getByRole('checkbox', { name: /14-day right of withdrawal/ }),
    );

    await user.click(
      screen.getByRole('button', { name: 'Pay €35 and promote' }),
    );

    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith('Error creating promotion', 'error'),
    );
  });

  it('offers to verify the identity when the age has to be shown first', async () => {
    const user = userEvent.setup();
    const refusal = {
      isAxiosError: true,
      response: {
        status: 403,
        data: { errorCode: 'PAYER_AGE_PROOF_REQUIRED' },
      },
    };
    vi.mocked(creatorApi.createPromotion).mockRejectedValue(refusal);
    await open(post);

    await user.click(
      screen.getByRole('checkbox', { name: /14-day right of withdrawal/ }),
    );
    await user.click(
      screen.getByRole('button', { name: 'Pay €35 and promote' }),
    );

    await waitFor(() =>
      expect(prompt).toHaveBeenCalledWith(expect.any(Function), refusal),
    );
    expect(onToast).not.toHaveBeenCalled();
    // The window closes: the button of the notice is out of its reach.
    expect(onClose).toHaveBeenCalled();
  });

  it('says why when the server gives a reason, as content still being checked', async () => {
    const user = userEvent.setup();
    vi.mocked(creatorApi.createPromotion).mockRejectedValue({
      isAxiosError: true,
      response: { status: 400, data: { errorCode: 'CONTENT_UNDER_REVIEW' } },
    });
    await open(post);

    await user.click(
      screen.getByRole('checkbox', { name: /14-day right of withdrawal/ }),
    );
    await user.click(
      screen.getByRole('button', { name: 'Pay €35 and promote' }),
    );

    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(
        expect.stringMatching(/still being checked/),
        'error',
      ),
    );
  });

  it('is written in Spanish for a Spanish reader, numbers in the range included', async () => {
    vi.mocked(creatorApi.getPromotionAudience).mockResolvedValue({
      data: {
        peopleRange: { from: 42000, to: 50000 },
        people: 50000,
        maxShows: 3500,
      },
    } as never);
    await open(post, 'es');

    expect(
      screen.getByRole('heading', { name: 'Promocionar una publicación' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Presupuesto por día')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '7 días' })).toBeInTheDocument();
    expect(
      await screen.findByText('42.000–50.000 personas'),
    ).toBeInTheDocument();
    expect(screen.getByText(/^Es una estimación/)).toBeInTheDocument();
  });

  it('the pay button waits for the consent to start at once and the acknowledgement of losing the withdrawal right', async () => {
    const user = userEvent.setup();
    await open(post);

    const pay = screen.getByRole('button', { name: 'Pay €35 and promote' });
    expect(pay).toBeDisabled();
    await user.click(pay);
    expect(creatorApi.createPromotion).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole('checkbox', { name: /14-day right of withdrawal/ }),
    );
    expect(pay).toBeEnabled();
  });

  it.each([
    [
      'PROMOTION_CONTENT_NOT_PUBLIC',
      'Only a public post of a public profile can be promoted.',
    ],
    ['CONTENT_UNDER_REVIEW', /still being checked/],
    ['POST_NOT_FOUND', 'This post is no longer available.'],
  ])(
    'says at once that a post cannot be promoted, before any budget or consent: %s',
    async (notPromotable, words) => {
      vi.mocked(creatorApi.getPromotionAudience).mockResolvedValue({
        data: {
          peopleRange: null,
          people: null,
          maxShows: 7000,
          notPromotable,
        },
      } as never);
      await open(post);

      expect(await screen.findByRole('alert')).toHaveTextContent(words);
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Pay/ })).toBeNull();
    },
  );

  it('shows no budget, consent or payment until the post is known to be promotable, and keeps them as the choices change', async () => {
    const user = userEvent.setup();
    let answer: (value: unknown) => void = () => {};
    const waiting = () =>
      new Promise((resolve) => {
        answer = resolve;
      }) as never;
    const figures = {
      data: { peopleRange: null, people: null, maxShows: 3500 },
    };
    vi.mocked(creatorApi.getPromotionAudience).mockImplementation(waiting);
    renderWithProviders(
      <PromoteModal post={post} onClose={onClose} onToast={onToast} />,
    );
    expect(screen.getByTestId('promote-checking')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Pay/ })).toBeNull();

    answer(figures);
    await user.click(await screen.findByRole('button', { name: '€10' }));
    // The new figures are awaited with the choices in sight.
    expect(screen.queryByText('3,500 times')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeInTheDocument();
    answer(figures);
    expect(await screen.findByText('3,500 times')).toBeInTheDocument();
  });

  it('lets another post be chosen when the one chosen cannot be promoted', async () => {
    const user = userEvent.setup();
    vi.mocked(creatorApi.getPromotionAudience).mockImplementation(
      ({ postId }) =>
        Promise.resolve({
          data: {
            peopleRange: null,
            people: null,
            maxShows: 7000,
            notPromotable:
              postId === 'post-1' ? 'PROMOTION_CONTENT_NOT_PUBLIC' : null,
          },
        }) as never,
    );
    await open();
    await user.click(await screen.findByRole('button', { name: /Sunset/ }));
    await screen.findByRole('alert');

    await user.click(screen.getByRole('button', { name: 'Choose another' }));
    await user.click(screen.getByRole('button', { name: /Morning/ }));

    expect(await screen.findByRole('checkbox')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  describe('of a story', () => {
    const HOUR = 3_600_000;
    const inHours = (hours: number) =>
      new Date(Date.now() + hours * HOUR).toISOString();
    const said = (iso: string) =>
      new Date(iso).toLocaleDateString('en', {
        day: 'numeric',
        month: 'long',
        hour: 'numeric',
        minute: '2-digit',
      });
    // As the server answers: refused for more days than the story reaches, and
    // ending with the story when it comes before those days.
    const answerFor = (expiresAt: string, more: object = {}) =>
      vi
        .mocked(creatorApi.getPromotionAudience)
        .mockImplementation(({ durationDays }) => {
          const left = new Date(expiresAt).getTime() - Date.now();
          const tooLong = left <= (durationDays - 1) * 24 * HOUR;
          return Promise.resolve({
            data: {
              peopleRange: { from: 4200, to: 5000 },
              people: 4200,
              maxShows: 1000 * durationDays,
              notPromotable: tooLong ? 'PROMOTION_LONGER_THAN_STORY' : null,
              endsAt: tooLong
                ? null
                : left < durationDays * 24 * HOUR
                  ? expiresAt
                  : inHours(durationDays * 24),
              ...more,
            },
          }) as never;
        });
    const openStory = async (
      story: Partial<StoryToPromote> = {},
      lng?: 'en' | 'es',
    ) => {
      renderWithProviders(
        <PromoteModal
          story={{ id: 'story-1', thumbnail: '/s.jpg', ...story }}
          onClose={onClose}
          onToast={onToast}
        />,
        lng ? { lng } : undefined,
      );
      await waitFor(() =>
        expect(screen.queryByTestId('promote-checking')).toBeNull(),
      );
    };
    const pay = async (name: string) => {
      const user = userEvent.setup();
      await user.click(
        screen.getByRole('checkbox', { name: /14-day right of withdrawal/ }),
      );
      await user.click(screen.getByRole('button', { name }));
    };

    it('is bought for one or two days, and never asks which post', async () => {
      const user = userEvent.setup();
      const expiresAt = inHours(40);
      answerFor(expiresAt);
      await openStory({ expiresAt });

      expect(
        screen.getByRole('heading', { name: 'Promote a story' }),
      ).toBeInTheDocument();
      expect(screen.getByText('Your story')).toBeInTheDocument();
      expect(creatorApi.getPosts).not.toHaveBeenCalled();
      expect(
        screen.queryByRole('button', { name: 'Choose another' }),
      ).not.toBeInTheDocument();
      const days = within(
        screen.getByRole('group', { name: 'For how long' }),
      ).getAllByRole('button');
      expect(days.map((one) => one.textContent)).toEqual(['1 day', '2 days']);
      expect(days[0]).toHaveAttribute('aria-pressed', 'true');
      expect(creatorApi.getPromotionAudience).toHaveBeenLastCalledWith({
        dailyBudget: 5,
        durationDays: 1,
        countries: [],
        languages: ['en'],
        storyId: 'story-1',
      });

      await user.click(screen.getByRole('button', { name: '2 days' }));
      await user.click(screen.getByRole('button', { name: '€10' }));
      await pay('Pay €20 and promote');

      await waitFor(() =>
        expect(creatorApi.createPromotion).toHaveBeenCalledWith({
          targetType: 'story',
          targetId: 'story-1',
          dailyBudget: 10,
          durationDays: 2,
          currency: 'EUR',
          countries: undefined,
          languages: ['en'],
          withdrawalConsent: true,
        }),
      );
      await waitFor(() => expect(window.location.href).toBe(checkoutUrl));
    });

    it('says when it ends: after its days, or with the story when that comes first', async () => {
      const user = userEvent.setup();
      const expiresAt = inHours(40);
      const oneDay = inHours(24);
      answerFor(expiresAt);
      await openStory({ expiresAt });

      expect(
        await screen.findByText(
          `You pay it now, once. It ends on ${said(oneDay)}, or before if the budget is spent.`,
        ),
      ).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: '2 days' }));
      expect(
        await screen.findByText(
          `You pay it now, once. It ends with the story, on ${said(expiresAt)}, or before if the budget is spent.`,
        ),
      ).toBeInTheDocument();
      // What is not spent goes back, as of a post.
      expect(
        screen.getByText(/What is not shown is refunded to you/),
      ).toBeInTheDocument();
    });

    it('offers one day only of a story with a day or less left, and says why', async () => {
      const expiresAt = inHours(10);
      answerFor(expiresAt);
      await openStory({ expiresAt });

      const two = screen.getByRole('button', { name: '2 days' });
      expect(two).toBeDisabled();
      const why =
        'This story has 24 hours or less left: it can only be promoted for 1 day.';
      expect(screen.getByText(why)).toBeInTheDocument();
      expect(
        screen.getByRole('group', { name: 'For how long' }),
      ).toHaveAccessibleDescription(why);
      expect(
        screen.getByRole('button', { name: 'Pay €5 and promote' }),
      ).toBeInTheDocument();
    });

    it('goes back to one day when the server says two are too long, without knowing the end itself', async () => {
      const user = userEvent.setup();
      answerFor(inHours(10));
      await openStory();

      await user.click(screen.getByRole('button', { name: '2 days' }));

      await waitFor(() =>
        expect(screen.getByRole('button', { name: '2 days' })).toBeDisabled(),
      );
      expect(screen.getByRole('button', { name: '1 day' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Pay €5 and promote' }),
      ).toBeInTheDocument();
    });

    it.each([
      ['STORY_NOT_FOUND', 'This story is no longer available.'],
      [
        'PROMOTION_CONTENT_NOT_PUBLIC',
        'Only a story everyone can see, of a public profile, can be promoted.',
      ],
      ['CONTENT_UNDER_REVIEW', /still being checked/],
      ['PROMOTION_STORY_ENDING_SOON', /less than an hour left/],
    ])(
      'says at once that a story cannot be promoted: %s',
      async (notPromotable, words) => {
        const expiresAt = inHours(10);
        answerFor(expiresAt, { notPromotable, endsAt: null });
        await openStory({ expiresAt });

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(words);
        expect(alert).not.toHaveTextContent(/\bpost\b/);
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Pay/ })).toBeNull();
      },
    );

    it('says it of the story when it is refused as it is paid, and then in the window', async () => {
      const expiresAt = inHours(40);
      answerFor(expiresAt);
      vi.mocked(creatorApi.createPromotion).mockRejectedValue({
        status: 400,
        data: { errorCode: 'PROMOTION_CONTENT_NOT_PUBLIC' },
      });
      await openStory({ expiresAt });
      answerFor(expiresAt, {
        notPromotable: 'PROMOTION_CONTENT_NOT_PUBLIC',
        endsAt: null,
      });

      await pay('Pay €5 and promote');

      const words =
        'Only a story everyone can see, of a public profile, can be promoted.';
      await waitFor(() => expect(onToast).toHaveBeenCalledWith(words, 'error'));
      expect(await screen.findByRole('alert')).toHaveTextContent(words);
    });

    it('is written in Spanish for a Spanish reader, never as a post', async () => {
      const expiresAt = inHours(10);
      answerFor(expiresAt);
      await openStory({ expiresAt }, 'es');

      const dialog = screen.getByRole('dialog', {
        name: 'Promocionar una historia',
      });
      expect(dialog).toHaveTextContent(
        /Termina con la historia, el \d+ de \w+ a las/,
      );
      expect(dialog).toHaveTextContent('solo se puede promocionar 1 día');
      expect(dialog).not.toHaveTextContent(/publicaci/i);
    });
  });
});
