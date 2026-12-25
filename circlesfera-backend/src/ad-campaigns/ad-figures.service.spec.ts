import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import { AdFiguresService } from './ad-figures.service.js';

const owner = { userId: 'ana', profileId: 'shop' };
const group = (views: number, most = views, clicks = 3) => ({
  _sum: { views, clicks, spentCents: views / 2 },
  _min: { day: new Date('2026-05-01T00:00:00Z') },
  _max: { views: most, day: new Date('2026-05-03T00:00:00Z') },
});

describe('the figures of a campaign', () => {
  const findFirst = vi.fn();
  const groupBy = vi.fn();
  const findMany = vi.fn();
  const $transaction = vi.fn((reads: Promise<unknown>[]) => Promise.all(reads));
  const service = new AdFiguresService({
    $transaction,
    adCampaign: { findFirst },
    adDayStat: { groupBy, findMany },
  } as unknown as PrismaService);
  // What the days of the campaign add up to, by each of the three, and each
  // ad in each place each day.
  const kept = (
    groups: Record<string, object[]>,
    rows: [ad: string, place: string, day: string, views: number][] = [],
  ) => {
    findMany.mockResolvedValue(
      rows.map(([adId, placement, day, views]) => ({
        adId,
        placement,
        day: new Date(day),
        views,
      })),
    );
    groupBy.mockImplementation(async ({ by }: { by: string[] }) => {
      return groups[by[0]] ?? [];
    });
  };
  const campaign = (peopleReached: number, ads: Record<string, number> = {}) =>
    findFirst.mockResolvedValue({
      peopleReached,
      adSets: [
        {
          ads: Object.entries(ads).map(([id, people]) => ({
            id,
            peopleReached: people,
          })),
        },
      ],
    });

  beforeEach(() => {
    vi.clearAllMocks();
    kept({});
  });

  it('are read all of the same moment, or a deleted ad would be in some and not in others', async () => {
    campaign(200, { a: 200 });
    kept({
      adId: [{ adId: 'a', ...group(200) }],
      placement: [{ placement: 'FEED', ...group(200) }],
      day: [{ day: new Date('2026-05-02T00:00:00Z'), ...group(200) }],
    });
    await service.of(owner, 'c-1');
    expect($transaction).toHaveBeenCalledTimes(1);
    const [reads, how] = $transaction.mock.calls[0] as unknown[];
    expect(how).toEqual({ isolationLevel: 'RepeatableRead' });
    // Every read there is was handed to it, the campaign's too.
    expect(reads).toEqual(
      [findFirst, groupBy, findMany].flatMap(({ mock }) =>
        mock.results.map(({ value }) => value),
      ),
    );
    expect(reads).toHaveLength(5);
  });

  it('are of the owner of the campaign only', async () => {
    findFirst.mockResolvedValue(null);
    await expect(service.of(owner, 'c-1')).rejects.toMatchObject({
      errorCode: 'AD_CAMPAIGN_NOT_FOUND',
    });
    expect(findFirst.mock.calls[0][0].where).toEqual({
      id: 'c-1',
      profileId: 'shop',
      profile: { userId: 'ana' },
    });
    // Nor are the days of somebody else's read.
    for (const { where } of [...groupBy.mock.calls, ...findMany.mock.calls].map(
      ([args]) => args,
    )) {
      expect(where.ad.adSet.campaign).toEqual({
        id: 'c-1',
        profileId: 'shop',
        profile: { userId: 'ana' },
      });
    }
  });

  it('are the views, the people, the clicks and what they cost, by ad, place and day', async () => {
    campaign(180, { a: 150, b: 120 });
    kept({
      adId: [
        { adId: 'a', ...group(200, 150, 9) },
        { adId: 'b', ...group(120, 120, 1) },
      ],
      placement: [{ placement: 'FEED', ...group(320, 150, 10) }],
      day: [{ day: new Date('2026-05-02T00:00:00Z'), ...group(320, 150, 10) }],
    });
    const all = { views: 320, clicks: 10, spentCents: 160 };
    expect(await service.of(owner, 'c-1')).toEqual({
      ...all,
      people: 180,
      byAd: [
        {
          adId: 'a',
          people: 150,
          figures: { views: 200, clicks: 9, spentCents: 100 },
        },
        {
          adId: 'b',
          people: 120,
          figures: { views: 120, clicks: 1, spentCents: 60 },
        },
      ],
      byPlacement: [{ placement: 'FEED', figures: all }],
      byDay: [{ day: '2026-05-02', figures: all }],
    });
  });

  it('tell nothing of a group of under a hundred people but that it is one', async () => {
    campaign(99, { a: 99 });
    kept({
      adId: [{ adId: 'a', ...group(240, 99) }],
      // Many views of few people, on several days, do not make a crowd.
      placement: [{ placement: 'FEED', ...group(240, 99) }],
      day: [{ day: new Date('2026-05-02T00:00:00Z'), ...group(99) }],
    });
    expect(await service.of(owner, 'c-1')).toEqual({
      views: 240,
      spentCents: 120,
      people: null,
      clicks: null,
      byAd: [{ adId: 'a', people: null, figures: null }],
      byPlacement: [{ placement: 'FEED', figures: null }],
      byDay: [{ day: '2026-05-02', figures: null }],
    });
  });

  it('of the smallest of the rest are not told either, or the total would tell the hidden one', async () => {
    campaign(900, { a: 500, b: 300, c: 20 });
    const ads = [
      { adId: 'a', ...group(500) },
      { adId: 'b', ...group(300) },
      { adId: 'c', ...group(20) },
    ];
    kept({ adId: ads });
    const told = async () =>
      (await service.of(owner, 'c-1')).byAd.map(
        ({ figures }) => figures?.views,
      );
    expect(await told()).toEqual([500, undefined, undefined]);
    kept({ adId: ads.slice(0, 2) });
    expect(await told()).toEqual([500, 300]);
    kept({ adId: ads.slice(1) });
    expect(await told()).toEqual([undefined, undefined]);
  });

  it('of places and days are not told with an ad kept back, or they would tell it', async () => {
    campaign(700, { a: 200, b: 250, c: 20, d: 300 });
    const day = new Date('2026-05-02T00:00:00Z');
    const adId = [
      { adId: 'a', ...group(200) },
      { adId: 'b', ...group(250) },
      { adId: 'c', ...group(20) },
      { adId: 'd', ...group(300) },
    ];
    const placement = [
      { placement: 'FEED', ...group(450, 250) },
      { placement: 'STORIES', ...group(320, 300) },
    ];
    kept({ adId, placement, day: [{ day, ...group(770, 300) }] }, [
      ['a', 'FEED', '2026-05-02', 200],
      ['c', 'FEED', '2026-05-02', 20],
    ]);
    const told = await service.of(owner, 'c-1');
    expect(told.views).toBe(770);
    expect(told.byAd.filter(({ figures }) => figures)).toHaveLength(2);
    expect(told.byPlacement).toEqual([
      { placement: 'FEED', figures: null },
      { placement: 'STORIES', figures: null },
    ]);
    expect(told.byDay).toEqual([{ day: '2026-05-02', figures: null }]);
  });

  it('of the only place it showed in are those of everybody it reached', async () => {
    campaign(300, { a: 300 });
    const adId = [{ adId: 'a', ...group(400, 60) }];
    const FEED = { placement: 'FEED', ...group(400, 60) };
    kept({ adId, placement: [FEED] });
    expect((await service.of(owner, 'c-1')).byPlacement).toMatchObject([
      { figures: { views: 400 } },
    ]);
    kept({ adId, placement: [FEED, { placement: 'FRAMES', ...group(10) }] });
    expect((await service.of(owner, 'c-1')).byPlacement).toMatchObject([
      { figures: null },
      { figures: null },
    ]);
  });

  it('of the places of several ads are told only when each ad has a crowd in each', async () => {
    campaign(251, { a: 100, b: 151 });
    const groups = {
      adId: [
        { adId: 'a', ...group(100) },
        { adId: 'b', ...group(151) },
      ],
      placement: [
        { placement: 'FRAMES', ...group(150) },
        { placement: 'FEED', ...group(101) },
      ],
      day: [{ day: new Date('2026-05-02'), ...group(251) }],
    };
    // The feed without the first ad would be one person of the second.
    kept(groups, [
      ['a', 'FEED', '2026-05-02', 100],
      ['b', 'FRAMES', '2026-05-02', 150],
      ['b', 'FEED', '2026-05-02', 1],
    ]);
    const told = await service.of(owner, 'c-1');
    expect(told.byAd.every(({ figures }) => figures)).toBe(true);
    expect(told.byPlacement.some(({ figures }) => figures)).toBe(false);
    expect(told.byDay.some(({ figures }) => figures)).toBe(false);

    kept(groups, [
      ['a', 'FEED', '2026-05-02', 100],
      ['b', 'FRAMES', '2026-05-02', 150],
    ]);
    const whole = await service.of(owner, 'c-1');
    expect(whole.byPlacement.every(({ figures }) => figures)).toBe(true);
    expect(whole.byDay.every(({ figures }) => figures)).toBe(true);
  });

  it('of the days are told beside the ads and the places but for the small ones, and another that hides them', async () => {
    campaign(4000, { a: 4000 });
    const days = ['2026-05-04', '2026-05-03', '2026-05-02', '2026-05-01'];
    const views = [40, 4000, 3000, 5000];
    const groups = {
      adId: [{ adId: 'a', ...group(12040, 2500) }],
      placement: [
        { placement: 'FEED', ...group(6040, 2500) },
        { placement: 'FRAMES', ...group(6000, 2500) },
      ],
      day: days.map((day, at) => ({
        day: new Date(day),
        ...group(views[at], views[at] / 2),
      })),
    };
    const whole = days
      .slice(1)
      .flatMap((day, at) =>
        ['FEED', 'FRAMES'].map(
          (place) =>
            ['a', place, day, views[at + 1] / 2] as [
              string,
              string,
              string,
              number,
            ],
        ),
      );
    const told = async () =>
      (await service.of(owner, 'c-1')).byDay.map(
        ({ figures }) => figures?.views,
      );
    // A day that has only begun: the smallest of the rest goes with it.
    kept(groups, [['a', 'FEED', '2026-05-04', 40], ...whole]);
    expect(await told()).toEqual([undefined, 4000, undefined, 5000]);

    // Somebody who pressed one day without a view that counted.
    kept(groups, [['a', 'FRAMES', '2026-05-04', 0], ...whole]);
    expect(await told()).toEqual([undefined, 4000, undefined, 5000]);
    expect(findMany.mock.lastCall?.[0].where.OR).toEqual([
      { views: { gt: 0 } },
      { clicks: { gt: 0 } },
    ]);

    // A place it was only in for one day: no other day hides it.
    kept(groups, [['a', 'STORIES', '2026-05-04', 40], ...whole]);
    expect(await told()).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('do not count the people of an ad deleted since as of those left', async () => {
    campaign(503, { b: 3 });
    kept({ adId: [{ adId: 'b', ...group(3, 3, 1) }] });
    expect(await service.of(owner, 'c-1')).toMatchObject({
      views: 3,
      people: null,
      clicks: null,
    });
    campaign(503, { b: 120 });
    kept({ adId: [{ adId: 'b', ...group(120) }] });
    expect(await service.of(owner, 'c-1')).toMatchObject({
      people: null,
      clicks: 3,
    });
  });

  it('of a campaign longer than what is kept of who saw it do not say how many people', async () => {
    // Fifty people, counted again once who saw it was forgotten.
    campaign(100, { a: 50, b: 50 });
    const day = (date: string, views: number) => ({
      day: new Date(`${date}T00:00:00Z`),
      ...group(views),
    });
    kept(
      {
        adId: [
          { adId: 'a', ...group(50) },
          { adId: 'b', ...group(50) },
        ],
        placement: [{ placement: 'FEED', ...group(100, 50) }],
        day: [day('2026-07-30', 50), day('2026-05-01', 50)],
      },
      [
        ['a', 'FEED', '2026-05-01', 50],
        ['b', 'FEED', '2026-07-30', 50],
      ],
    );
    expect(await service.of(owner, 'c-1')).toMatchObject({
      views: 100,
      people: null,
      clicks: null,
      byPlacement: [{ figures: null }],
    });

    // Of an ad that ran so long, neither.
    const long = (views: number, most: number) => ({
      ...group(views, most),
      _max: { views: most, day: new Date('2026-07-30T00:00:00Z') },
    });
    campaign(100, { a: 100 });
    kept({ adId: [{ adId: 'a', ...long(100, 50) }] });
    expect(await service.of(owner, 'c-1')).toMatchObject({
      clicks: null,
      byAd: [{ people: null, figures: null }],
    });

    campaign(300, { a: 300 });
    kept({
      adId: [{ adId: 'a', ...long(300, 150) }],
      day: [day('2026-07-30', 150), day('2026-05-01', 150)],
    });
    expect(await service.of(owner, 'c-1')).toMatchObject({
      people: null,
      clicks: 3,
      byAd: [{ people: null, figures: { views: 300 } }],
    });
  });

  it('are nothing before anybody has seen it', async () => {
    campaign(0, { a: 0 });
    expect(await service.of(owner, 'c-1')).toEqual({
      views: 0,
      spentCents: 0,
      people: null,
      clicks: null,
      byAd: [],
      byPlacement: [],
      byDay: [],
    });
  });
});
