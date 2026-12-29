import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordPromotionInteractionUseCase } from './record-promotion-interaction.use-case.js';

const TODAY = '2026-10-17';
// 18 on TODAY, and one day short of it.
const OF_AGE = new Date('2008-10-17T00:00:00Z');
const MINOR = new Date('2008-10-18T00:00:00Z');

function promo(over: Record<string, unknown> = {}) {
  return {
    id: 'promo-1',
    budgetCents: 3500,
    userId: 'owner',
    targetType: 'POST',
    targetId: 'post-1',
    status: 'ACTIVE',
    endDate: new Date('2026-10-20T00:00:00Z'),
    dailyBudgetCents: 500,
    spendDay: TODAY,
    spentTodayCents: 10,
    // The next view completes a cent.
    reach: 21,
    countries: null,
    languages: [],
    ...over,
  };
}

// A post that may be promoted, of an open account.
const POST = {
  id: 'post-1',
  profileId: 'author',
  caption: 'By the Sea' as string | null,
  moderationStatus: 'VISIBLE',
  moderationPassedAt: new Date('2026-10-01T00:00:00Z'),
  deletedAt: null,
  archivedAt: null,
  scheduledStatus: 'PUBLISHED',
  visibility: 'PUBLIC',
  contentRating: 'GENERAL',
  profile: {
    privacyLevel: 'PUBLIC',
    isAccountBanned: false,
    suspendedUntil: null as Date | null,
    user: { isActive: true, isTestAccount: false },
    adsHiddenBy: [] as object[],
    // Who blocked it, and whom it blocked.
    blockedBy: [] as object[],
    blocking: [] as object[],
    mutedBy: [] as object[],
  },
};

const VIEWER = { userId: 'viewer', profileId: 'viewer-prof' };

// Whether a row is one a filter names, as the database reads it.
type Row = Record<string, any>;
const fits = (row: Row, where: Row): boolean =>
  Object.entries(where).every(([field, wanted]) => {
    if (field === 'OR') return wanted.some((one: Row) => fits(row, one));
    const value = row[field];
    if (wanted === null || typeof wanted !== 'object') return value === wanted;
    if (wanted.none) return !value.some((one: Row) => fits(one, wanted.none));
    if (wanted.in || wanted.notIn)
      return (
        (wanted.in?.includes(value) ?? true) &&
        !wanted.notIn?.includes(value) &&
        (wanted.equals ?? value) === value
      );
    if (wanted.not === null) return value !== null;
    if (wanted.lte) return value !== null && value <= wanted.lte;
    if (wanted.gt) return value !== null && value > wanted.gt;
    return fits(value, wanted);
  });
// A post or story, read only by a filter that names it.
const holding =
  (row: Row | null) =>
  async ({ where }: { where: Row }) =>
    row && fits(row, where) ? row : null;

// A story that may be promoted, of an open account.
const STORY = {
  id: 'story-1',
  profileId: 'author',
  moderationStatus: 'VISIBLE',
  moderationPassedAt: new Date('2026-10-17T09:00:00Z'),
  deletedAt: null,
  expiresAt: new Date('2026-10-18T09:00:00Z'),
  scheduledStatus: 'PUBLISHED',
  isCloseFriendsOnly: false,
  profile: POST.profile,
  stickers: [] as object[],
};

describe('RecordPromotionInteractionUseCase.recordView', () => {
  let tx: {
    post: Record<'findFirst' | 'findMany', ReturnType<typeof vi.fn>>;
    story: { findFirst: ReturnType<typeof vi.fn> };
    user: { findUnique: ReturnType<typeof vi.fn> };
    $queryRaw: ReturnType<typeof vi.fn>;
    promotion: { update: ReturnType<typeof vi.fn> };
    promotionView: { findFirst: ReturnType<typeof vi.fn> };
  };
  // What the person chose to see, read before the promotion is locked.
  let chosen: Record<
    'feedHiddenPost' | 'feedHiddenAuthor' | 'feedMutedKeyword',
    { findMany: ReturnType<typeof vi.fn> }
  >;
  let useCase: RecordPromotionInteractionUseCase;
  let user: Record<'findUnique' | 'findMany', ReturnType<typeof vi.fn>>;
  // What the feed kept as shown.
  let shown: ReturnType<typeof vi.fn>;

  function answers(row: Record<string, unknown> | undefined, views = 1) {
    tx.$queryRaw
      .mockResolvedValueOnce(row ? [row] : [])
      .mockResolvedValueOnce([{ views }]);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
    tx = {
      $queryRaw: vi.fn(),
      user: {
        findUnique: vi.fn().mockResolvedValue({
          locale: 'es',
          signupCountry: 'ES',
          settings: null,
          adContextObjection: null,
        }),
      },
      post: {
        findFirst: vi.fn(holding(POST)),
        findMany: vi.fn(async () => []),
      },
      story: { findFirst: vi.fn(holding(STORY)) },
      promotion: { update: vi.fn() },
      // Not seen on an earlier day, unless a test says so.
      promotionView: { findFirst: vi.fn().mockResolvedValue(null) },
    };
    // A viewer 18 or older, unless a test says otherwise.
    user = {
      findUnique: vi.fn().mockResolvedValue({ dateOfBirth: OF_AGE }),
      findMany: vi.fn().mockResolvedValue([]),
    };
    // Nothing hidden, unless a test says so.
    chosen = {
      feedHiddenPost: { findMany: vi.fn().mockResolvedValue([]) },
      feedHiddenAuthor: { findMany: vi.fn().mockResolvedValue([]) },
      feedMutedKeyword: { findMany: vi.fn().mockResolvedValue([]) },
    };
    shown = vi.fn().mockResolvedValue({ day: new Date(TODAY) });
    const prisma = {
      ...chosen,
      user,
      profile: { findUnique: vi.fn().mockResolvedValue({ userId: 'viewer' }) },
      userSettings: { findUnique: vi.fn().mockResolvedValue(null) },
      promotionView: { findFirst: shown },
      $transaction: vi.fn((run: (t: typeof tx) => unknown) => run(tx)),
    };
    useCase = new RecordPromotionInteractionUseCase(prisma as never);
  });

  afterEach(() => vi.useRealTimers());

  // A person's first view of the day each time, as the database would keep
  // the promotion between them.
  it('charges a cent for every two people, up to the budget of the day and never past it', async () => {
    let row = promo({ dailyBudgetCents: 5, spentTodayCents: 0, reach: 0 });
    let views = 0;
    for (; views < 50; views += 1) {
      tx.promotion.update.mockClear();
      answers(row);
      const { success } = await useCase.recordView('promo-1', {
        userId: `v${views}`,
        profileId: `v${views}-prof`,
      });
      if (!success) break;
      const { data } = tx.promotion.update.mock.calls[0][0];
      row = {
        ...row,
        budgetCents: data.budgetCents,
        spentTodayCents: data.spentTodayCents,
        reach: (row.reach as number) + 1,
      };
      expect(row.budgetCents).toBe(3500 - Math.floor((views + 1) / 2));
    }

    expect(views).toBe(10);
    expect(row).toMatchObject({ budgetCents: 3495, spentTodayCents: 5 });
  });

  it('counts the view that does not complete a cent, and charges nothing for it', async () => {
    answers(promo({ reach: 20 }));

    expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
      success: true,
    });
    const { data } = tx.promotion.update.mock.calls[0][0];
    expect(data).toMatchObject({
      reach: { increment: 1 },
      budgetCents: 3500,
      spentTodayCents: 10,
    });
    expect(data).not.toHaveProperty('status');
  });

  it('charges one cent on the view that completes it, once per person a day', async () => {
    answers(promo());

    expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
      success: true,
    });
    expect(tx.promotion.update).toHaveBeenCalledWith({
      where: { id: 'promo-1' },
      data: expect.objectContaining({
        reach: { increment: 1 },
        budgetCents: 3499,
        spendDay: new Date(`${TODAY}T00:00:00.000Z`),
        spentTodayCents: 11,
      }),
    });
  });

  it('counts a person among the people reached on their first view only', async () => {
    answers(promo());
    await useCase.recordView('promo-1', VIEWER);
    expect(tx.promotion.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ peopleReached: { increment: 1 } }),
      }),
    );
    expect(tx.promotionView.findFirst).toHaveBeenCalledWith({
      where: {
        promotionId: 'promo-1',
        userId: 'viewer',
        day: { lt: new Date(`${TODAY}T00:00:00.000Z`) },
        // Shown and not seen is not a view.
        views: { gt: 0 },
      },
      select: { day: true },
    });

    // Seen on an earlier day: charged again today, not a new person.
    tx.promotionView.findFirst.mockResolvedValue({ day: new Date() });
    answers(promo());
    await useCase.recordView('promo-1', VIEWER);
    const data = tx.promotion.update.mock.calls.at(-1)?.[0].data;
    expect(data.reach).toEqual({ increment: 1 });
    expect(data).not.toHaveProperty('peopleReached');
  });

  it('charges nothing when the person saw it earlier that day', async () => {
    answers(promo(), 2);

    expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
      success: true,
    });
    expect(tx.promotion.update).not.toHaveBeenCalled();
  });

  it('starts a new day at zero', async () => {
    answers(promo({ spendDay: '2026-10-16', spentTodayCents: 500 }));

    await useCase.recordView('promo-1', VIEWER);

    expect(tx.promotion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ spentTodayCents: 1 }),
      }),
    );
  });

  it('spends nothing more once the day has spent its budget', async () => {
    answers(promo({ spentTodayCents: 500 }));

    expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
      success: false,
    });
    // Not even counted as seen.
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.promotion.update).not.toHaveBeenCalled();
  });

  it('ends the promotion when the last cent is spent', async () => {
    answers(promo({ budgetCents: 1 }));

    await useCase.recordView('promo-1', VIEWER);

    expect(tx.promotion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'COMPLETED',
          budgetCents: 0,
        }),
      }),
    );
  });

  it('charges nothing for the owner', async () => {
    answers(promo());
    expect(
      await useCase.recordView('promo-1', { ...VIEWER, userId: 'owner' }),
    ).toEqual({
      success: false,
    });
    expect(tx.promotion.update).not.toHaveBeenCalled();
  });

  it('charges nothing for a promotion that is not running', async () => {
    answers(promo({ status: 'PAUSED' }));
    expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
      success: false,
    });
    expect(tx.promotion.update).not.toHaveBeenCalled();
  });

  it('charges nothing while the bank disputes its payment', async () => {
    answers(promo({ disputedAt: new Date() }));
    expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
      success: false,
    });
    expect(tx.promotion.update).not.toHaveBeenCalled();
  });

  it.each<[string, Row | null]>([
    ['erased', null],
    ['removed by staff', { ...POST, moderationStatus: 'REMOVED' }],
    ['held by moderation', { ...POST, moderationPassedAt: null }],
    ['deleted', { ...POST, deletedAt: new Date() }],
    ['archived', { ...POST, archivedAt: new Date() }],
    ['kept from everyone', { ...POST, visibility: 'FOLLOWERS' }],
    [
      'of a private Profile',
      { ...POST, profile: { ...POST.profile, privacyLevel: 'PRIVATE' } },
    ],
    [
      'of a banned Profile',
      { ...POST, profile: { ...POST.profile, isAccountBanned: true } },
    ],
    [
      'of a closed or banned account',
      { ...POST, profile: { ...POST.profile, user: { isActive: false } } },
    ],
    [
      'of an advertiser the person hid',
      {
        ...POST,
        profile: { ...POST.profile, adsHiddenBy: [{ userId: 'viewer' }] },
      },
    ],
  ])('charges nothing once its post is %s', async (_, post) => {
    tx.post.findFirst.mockImplementation(holding(post));
    answers(promo());
    expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
      success: false,
    });
    expect(tx.promotion.update).not.toHaveBeenCalled();
    // Nor does it use up one of the views of the day.
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  describe('of a promoted story', () => {
    const promoted = (over: Record<string, unknown> = {}) =>
      promo({ targetType: 'STORY', targetId: 'story-1', ...over });

    it('counts and charges it as that of a post, reading the story', async () => {
      tx.post.findFirst.mockResolvedValue(null);
      answers(promoted());
      expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
        success: true,
      });
      expect(tx.promotion.update).toHaveBeenCalledWith({
        where: { id: 'promo-1' },
        data: expect.objectContaining({
          reach: { increment: 1 },
          budgetCents: 3499,
          spentTodayCents: 11,
        }),
      });
      expect(tx.story.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'story-1' }),
        }),
      );
      // The kind of what is promoted is read with it.
      expect(tx.$queryRaw.mock.calls[0][0].join('')).toContain(
        '"targetType"::text',
      );
    });

    it('has the same limits: the person, the day and who was shown it', async () => {
      tx.$queryRaw
        .mockResolvedValueOnce([promoted()])
        .mockResolvedValueOnce([]);
      expect((await useCase.recordView('promo-1', VIEWER)).success).toBe(false);
      answers(promoted(), 2);
      expect((await useCase.recordView('promo-1', VIEWER)).success).toBe(true);
      tx.$queryRaw.mockReset();
      answers(promoted({ spentTodayCents: 500 }));
      expect((await useCase.recordView('promo-1', VIEWER)).success).toBe(false);
      shown.mockResolvedValue(null);
      expect((await useCase.recordView('promo-1', VIEWER)).success).toBe(false);
      expect(tx.promotion.update).not.toHaveBeenCalled();
    });

    it.each<[string, Row | null]>([
      ['erased', null],
      ['over', { ...STORY, expiresAt: new Date(`${TODAY}T12:00:00Z`) }],
      ['removed by staff', { ...STORY, moderationStatus: 'REMOVED' }],
      ['held by moderation', { ...STORY, moderationPassedAt: null }],
      ['deleted', { ...STORY, deletedAt: new Date() }],
      ['for close friends', { ...STORY, isCloseFriendsOnly: true }],
      [
        'of a private Profile',
        { ...STORY, profile: { ...STORY.profile, privacyLevel: 'PRIVATE' } },
      ],
      [
        'of a closed or banned account',
        { ...STORY, profile: { ...STORY.profile, user: { isActive: false } } },
      ],
      [
        'of an advertiser the person hid',
        {
          ...STORY,
          profile: { ...STORY.profile, adsHiddenBy: [{ userId: 'viewer' }] },
        },
      ],
    ])('charges nothing once it is %s', async (_, story) => {
      tx.story.findFirst.mockImplementation(holding(story));
      answers(promoted());
      expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
        success: false,
      });
      expect(tx.promotion.update).not.toHaveBeenCalled();
      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    });

    describe('that shares a post', () => {
      const SHARED = { ...POST, id: 'shared', profileId: 'sharer' };
      const by = (about: Row) => ({ profile: { ...POST.profile, ...about } });
      // Its view, with the shared post as the database holds it.
      const charged = async (about: Row) => {
        const row = { ...SHARED, ...about };
        tx.story.findFirst.mockImplementation(
          holding({
            ...STORY,
            stickers: [{ kind: 'POST', settings: { postId: 'shared' } }],
          }),
        );
        tx.post.findMany.mockImplementation(async ({ where }) =>
          fits(row, where) ? [row] : [],
        );
        answers(promoted());
        const { success } = await useCase.recordView('promo-1', VIEWER);
        expect(tx.promotion.update).toHaveBeenCalledTimes(success ? 1 : 0);
        // Refused, it does not use up one of the views of the day.
        expect(tx.$queryRaw).toHaveBeenCalledTimes(success ? 2 : 1);
        return success;
      };

      it('is charged while the person could be shown that post for money', async () => {
        expect(await charged({})).toBe(true);
        // Every sticker is read: any of them may carry words.
        expect(tx.story.findFirst.mock.calls[0][0].select.stickers).toEqual({
          select: { kind: true, settings: true },
        });
      });

      it.each<[string, Row]>([
        ['is looked at by staff', { moderationStatus: 'FLAGGED' }],
        ['was not checked yet', { moderationPassedAt: null }],
        ['became sensitive', { contentRating: 'MATURE' }],
        [
          'is of someone they muted',
          by({ mutedBy: [{ muterId: 'viewer-prof', expiresAt: null }] }),
        ],
        [
          'is of someone they blocked',
          by({ blockedBy: [{ blockerId: 'viewer-prof' }] }),
        ],
        [
          'is of someone who blocked them',
          by({ blocking: [{ blockedId: 'viewer-prof' }] }),
        ],
        [
          'is of an advertiser they hid',
          by({ adsHiddenBy: [{ userId: 'viewer' }] }),
        ],
        [
          'is of someone suspended',
          by({ suspendedUntil: new Date(`${TODAY}T13:00:00Z`) }),
        ],
        ['is of someone banned', by({ isAccountBanned: true })],
      ])('is not charged once that post %s', async (_, about) => {
        expect(await charged(about)).toBe(false);
      });

      it.each([
        ['hid that post', 'feedHiddenPost', { postId: 'shared' }],
        ['hid its author', 'feedHiddenAuthor', { authorId: 'sharer' }],
        ['muted a word of its caption', 'feedMutedKeyword', { keyword: 'sea' }],
      ] as const)(
        'is not charged once the person %s',
        async (_, table, row) => {
          chosen[table].findMany.mockResolvedValue([row]);
          expect(await charged({})).toBe(false);
        },
      );

      // It is not available to anyone: the story says so, and nothing more.
      it.each<[string, Row]>([
        ['deleted', { deletedAt: new Date() }],
        ['removed by staff', { moderationStatus: 'REMOVED' }],
        ['kept for followers', { visibility: 'FOLLOWERS' }],
      ])('is charged all the same once that post is %s', async (_, about) => {
        expect(await charged(about)).toBe(true);
      });
    });
  });

  describe.each(['POST', 'STORY'])('of a %s given to them before', (type) => {
    const at = (time: string) => new Date(`${TODAY}T${time}Z`);
    it.each<[string, Partial<typeof POST.profile>, boolean]>([
      ['blocked them', { blocking: [{ blockedId: 'viewer-prof' }] }, false],
      ['they blocked', { blockedBy: [{ blockerId: 'viewer-prof' }] }, false],
      [
        'they muted',
        { mutedBy: [{ muterId: 'viewer-prof', expiresAt: null }] },
        false,
      ],
      [
        'they muted until later',
        { mutedBy: [{ muterId: 'viewer-prof', expiresAt: at('13:00:00') }] },
        false,
      ],
      ['is suspended', { suspendedUntil: at('13:00:00') }, false],
      // Over, or between other Profiles.
      [
        'they muted until earlier',
        { mutedBy: [{ muterId: 'viewer-prof', expiresAt: at('11:00:00') }] },
        true,
      ],
      ['was suspended', { suspendedUntil: at('11:00:00') }, true],
      [
        'others blocked and muted',
        {
          blockedBy: [{ blockerId: 'other' }],
          blocking: [{ blockedId: 'other' }],
          mutedBy: [{ muterId: 'other', expiresAt: null }],
        },
        true,
      ],
    ])(
      'charges its view by whether they may still be shown its author: one that %s',
      async (_, about, success) => {
        const profile = { ...POST.profile, ...about };
        tx.post.findFirst.mockImplementation(holding({ ...POST, profile }));
        tx.story.findFirst.mockImplementation(holding({ ...STORY, profile }));
        answers(
          promo({ targetType: type, targetId: `${type.toLowerCase()}-1` }),
        );
        expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
          success,
        });
        expect(tx.promotion.update).toHaveBeenCalledTimes(success ? 1 : 0);
        // Refused, it does not use up one of the views of the day.
        expect(tx.$queryRaw).toHaveBeenCalledTimes(success ? 2 : 1);
      },
    );

    // The word is in the caption of the post and on a sticker of the story.
    const asking = {
      kind: 'POLL',
      settings: { question: 'Lake or Sea?', options: ['Lake', 'Sea'] },
    };
    it.each([
      ['hid its author', 'feedHiddenAuthor', { authorId: 'author' }, false],
      ['hid another author', 'feedHiddenAuthor', { authorId: 'other' }, true],
      ['muted a word of it', 'feedMutedKeyword', { keyword: 'sea' }, false],
      ['muted another word', 'feedMutedKeyword', { keyword: 'desert' }, true],
    ] as const)(
      'charges its view by what they chose to see since: one who %s',
      async (_, table, row, success) => {
        chosen[table].findMany.mockResolvedValue([row]);
        tx.story.findFirst.mockImplementation(
          holding({ ...STORY, stickers: [asking] }),
        );
        answers(
          promo({ targetType: type, targetId: `${type.toLowerCase()}-1` }),
        );
        expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
          success,
        });
        expect(tx.promotion.update).toHaveBeenCalledTimes(success ? 1 : 0);
        expect(tx.$queryRaw).toHaveBeenCalledTimes(success ? 2 : 1);
        // Read once, and by the Profile they are on.
        expect(chosen[table].findMany).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ where: { profileId: 'viewer-prof' } }),
        );
      },
    );
  });

  it('charges nothing for a post hidden, or sensitive for them, since it was given', async () => {
    chosen.feedHiddenPost.findMany.mockResolvedValueOnce([
      { postId: 'post-1' },
    ]);
    answers(promo());
    expect((await useCase.recordView('promo-1', VIEWER)).success).toBe(false);
    tx.$queryRaw.mockReset();
    tx.post.findFirst.mockImplementation(
      holding({ ...POST, contentRating: 'MATURE' }),
    );
    answers(promo());
    expect((await useCase.recordView('promo-1', VIEWER)).success).toBe(false);
    expect(tx.promotion.update).not.toHaveBeenCalled();
  });

  it.each([
    ['in their language', { languages: ['es'] }, true],
    ['in another language', { languages: ['en'] }, false],
    ['in their country', { countries: 'PT,ES' }, true],
    ['in another country', { countries: 'PT' }, false],
  ])(
    'charges a promotion given before only if it is still aimed at the person: %s',
    async (_, aimed, success) => {
      answers(promo(aimed));
      expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
        success,
      });
      expect(tx.promotion.update).toHaveBeenCalledTimes(success ? 1 : 0);
      // Refused, it does not use up one of the views of the day.
      expect(tx.$queryRaw).toHaveBeenCalledTimes(success ? 2 : 1);
    },
  );

  it('charges nothing once its end date has passed', async () => {
    answers(promo({ endDate: new Date(`${TODAY}T11:59:59Z`) }));
    expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
      success: false,
    });
    expect(tx.promotion.update).not.toHaveBeenCalled();
  });

  it('charges nothing for a person the feed did not show it to', async () => {
    shown.mockResolvedValue(null);
    answers(promo());

    expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
      success: false,
    });
    // Today, or yesterday and not seen yet: a page opened before midnight.
    // One seen yesterday would let a person be counted again each day
    // without being shown it again.
    expect(shown).toHaveBeenCalledWith({
      where: {
        promotionId: 'promo-1',
        userId: 'viewer',
        OR: [
          { day: new Date('2026-10-17T00:00:00.000Z') },
          { day: new Date('2026-10-16T00:00:00.000Z'), views: 0 },
        ],
      },
      select: { day: true },
    });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.promotion.update).not.toHaveBeenCalled();
  });

  it('charges nothing for a guest, and asks nothing', async () => {
    expect(
      await useCase.recordView('promo-1', { ...VIEWER, userId: '' }),
    ).toEqual({
      success: false,
    });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('counts no view past the daily cap of a person', async () => {
    tx.$queryRaw.mockResolvedValueOnce([promo()]).mockResolvedValueOnce([]);

    expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
      success: false,
    });
    expect(tx.promotion.update).not.toHaveBeenCalled();
  });

  it.each([
    ['under 18', { dateOfBirth: MINOR }],
    ['without a date of birth', { dateOfBirth: null }],
    ['not found', null],
  ])('neither counts nor charges a view by someone %s', async (_who, row) => {
    user.findUnique.mockResolvedValueOnce(row);
    answers(promo());

    expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
      success: false,
    });
    expect(user.findUnique).toHaveBeenCalledWith({
      where: { id: 'viewer' },
      select: { dateOfBirth: true, botLabeledAt: true },
    });
    // Not even the promotion is read: nothing is spent nor recorded.
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.promotion.update).not.toHaveBeenCalled();
  });

  it('counts and charges the view of someone who turned 18 that day', async () => {
    answers(promo());

    expect(await useCase.recordView('promo-1', VIEWER)).toEqual({
      success: true,
    });
    expect(tx.promotion.update).toHaveBeenCalled();
  });
});

describe('RecordPromotionInteractionUseCase.recordClick', () => {
  let prisma: {
    user: { findUnique: ReturnType<typeof vi.fn> };
    promotion: { findUnique: ReturnType<typeof vi.fn> };
    $transaction: ReturnType<typeof vi.fn>;
  };
  let tx: {
    $queryRaw: ReturnType<typeof vi.fn>;
    promotion: { update: ReturnType<typeof vi.fn> };
    promotionView: { updateMany: ReturnType<typeof vi.fn> };
    interactionEvent: { create: ReturnType<typeof vi.fn> };
  };
  let useCase: RecordPromotionInteractionUseCase;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
    tx = {
      $queryRaw: vi.fn(),
      promotion: { update: vi.fn() },
      promotionView: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      interactionEvent: { create: vi.fn() },
    };
    prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ dateOfBirth: OF_AGE }),
      },
      promotion: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'promo-1',
          status: 'ACTIVE',
          endDate: new Date('2026-10-20T00:00:00Z'),
          userId: 'owner',
          targetId: 'post-1',
        }),
      },
      $transaction: vi.fn((run: (t: typeof tx) => unknown) => run(tx)),
    };
    useCase = new RecordPromotionInteractionUseCase(prisma as never);
  });

  afterEach(() => vi.useRealTimers());

  it('counts the click of someone 18 or older', async () => {
    expect(await useCase.recordClick('promo-1', 'viewer')).toEqual({
      success: true,
    });
    expect(tx.promotion.update).toHaveBeenCalledWith({
      where: { id: 'promo-1' },
      data: { clicks: { increment: 1 } },
    });
    expect(tx.interactionEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: 'viewer' }),
    });
  });

  it.each([
    ['under 18', { dateOfBirth: MINOR }],
    ['without a date of birth', { dateOfBirth: null }],
  ])('counts no click by someone %s', async (_who, row) => {
    prisma.user.findUnique.mockResolvedValueOnce(row);

    expect(await useCase.recordClick('promo-1', 'viewer')).toEqual({
      success: false,
    });
    expect(prisma.promotion.findUnique).not.toHaveBeenCalled();
    expect(tx.promotion.update).not.toHaveBeenCalled();
    expect(tx.interactionEvent.create).not.toHaveBeenCalled();
  });

  it('takes the promotion before the row of the person, as a view does', async () => {
    await useCase.recordClick('promo-1', 'viewer');

    expect(tx.$queryRaw.mock.calls[0][0].join('')).toContain(
      'FOR NO KEY UPDATE',
    );
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.promotionView.updateMany.mock.invocationCallOrder[0],
    );
  });

  it('counts once a day, and only a person the feed gave it to', async () => {
    // Nothing of theirs still to be clicked.
    tx.promotionView.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await useCase.recordClick('promo-1', 'viewer')).toEqual({
      success: false,
    });
    expect(tx.promotionView.updateMany).toHaveBeenCalledWith({
      where: {
        promotionId: 'promo-1',
        userId: 'viewer',
        // Today, or yesterday for a page opened before midnight.
        day: { gte: new Date('2026-10-16T00:00:00.000Z') },
        clicked: false,
      },
      data: { clicked: true },
    });
    expect(tx.promotion.update).not.toHaveBeenCalled();
    expect(tx.interactionEvent.create).not.toHaveBeenCalled();
  });

  it('counts the click of a person shown it, also when their view used up its budget', async () => {
    prisma.promotion.findUnique.mockResolvedValueOnce({
      id: 'promo-1',
      status: 'COMPLETED',
      endDate: new Date('2026-10-20T00:00:00Z'),
      userId: 'owner',
      targetId: 'post-1',
    });
    expect(await useCase.recordClick('promo-1', 'viewer')).toEqual({
      success: true,
    });
  });

  it('counts the click on a promoted story as that on a post', async () => {
    prisma.promotion.findUnique.mockResolvedValueOnce({
      id: 'promo-1',
      status: 'ACTIVE',
      endDate: new Date('2026-10-20T00:00:00Z'),
      userId: 'owner',
      targetType: 'STORY',
      targetId: 'story-1',
    });
    expect(await useCase.recordClick('promo-1', 'viewer')).toEqual({
      success: true,
    });
    expect(tx.promotion.update).toHaveBeenCalledWith({
      where: { id: 'promo-1' },
      data: { clicks: { increment: 1 } },
    });
    expect(tx.interactionEvent.create).toHaveBeenCalledWith({
      data: {
        userId: 'viewer',
        eventType: 'SPONSORED_PLACEMENT_CLICK',
        targetId: 'story-1',
        targetType: 'PROMOTION',
      },
    });
  });

  it('counts no click of its buyer, nor of a promotion that is not there', async () => {
    expect(await useCase.recordClick('promo-1', 'owner')).toEqual({
      success: false,
    });
    prisma.promotion.findUnique.mockResolvedValueOnce(null);
    expect(await useCase.recordClick('promo-1', 'viewer')).toEqual({
      success: false,
    });
    expect(tx.promotion.update).not.toHaveBeenCalled();
  });

  it('counts no click without a signed-in person', async () => {
    expect(await useCase.recordClick('promo-1')).toEqual({ success: false });
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(tx.promotion.update).not.toHaveBeenCalled();
  });
});
