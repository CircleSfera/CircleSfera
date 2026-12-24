import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.service.js';
import { AdFiguresService } from './ad-figures.service.js';

const owner = { userId: 'ana', profileId: 'shop' };
const group = (views: number, most = views, clicks = 3) => ({
  _sum: { views, clicks, spentCents: views / 2 },
  _max: { views: most },
});

describe('the figures of a campaign', () => {
  const findFirst = vi.fn();
  const groupBy = vi.fn();
  const service = new AdFiguresService({
    adCampaign: { findFirst },
    adDayStat: { groupBy },
  } as unknown as PrismaService);
  // What the days of the campaign add up to, by each of the three.
  const kept = (groups: Record<string, object[]>) =>
    groupBy.mockImplementation(async ({ by }: { by: string[] }) => {
      return groups[by[0]] ?? [];
    });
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
    expect(groupBy).not.toHaveBeenCalled();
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
    kept({ adId, placement, day: [{ day, ...group(770, 300) }] });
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
    campaign(300);
    const FEED = { placement: 'FEED', ...group(400, 60) };
    kept({ placement: [FEED] });
    expect((await service.of(owner, 'c-1')).byPlacement).toMatchObject([
      { figures: { views: 400 } },
    ]);
    kept({ placement: [FEED, { placement: 'FRAMES', ...group(10) }] });
    expect((await service.of(owner, 'c-1')).byPlacement).toMatchObject([
      { figures: null },
      { figures: null },
    ]);
  });

  it('of places and days are not told with one kept back, as each ad of several would tell it', async () => {
    campaign(400, { a: 100, b: 200, d: 100 });
    // One only among Frames, one only in the feed, and one that a single
    // person saw between stories.
    const adId = [
      { adId: 'a', ...group(100) },
      { adId: 'b', ...group(200) },
      { adId: 'd', ...group(100, 99) },
    ];
    const placement = [
      { placement: 'FEED', ...group(299, 200) },
      { placement: 'FRAMES', ...group(100) },
      { placement: 'STORIES', ...group(1) },
    ];
    const byDay = [
      { day: new Date('2026-05-03T00:00:00Z'), ...group(5) },
      { day: new Date('2026-05-02T00:00:00Z'), ...group(195) },
      { day: new Date('2026-05-01T00:00:00Z'), ...group(200) },
    ];
    kept({ adId, placement, day: byDay });
    const told = await service.of(owner, 'c-1');
    expect(told.byAd.every(({ figures }) => figures)).toBe(true);
    expect(told.byPlacement.some(({ figures }) => figures)).toBe(false);
    expect(told.byDay.some(({ figures }) => figures)).toBe(false);

    // With one ad only there is nothing to take away from the total.
    campaign(400, { d: 400 });
    kept({ adId: [{ adId: 'd', ...group(400) }], placement, day: byDay });
    expect(
      (await service.of(owner, 'c-1')).byPlacement.map(
        ({ figures }) => figures?.views,
      ),
    ).toEqual([299, undefined, undefined]);
  });

  it('of a campaign longer than what is kept of who saw it do not say how many people', async () => {
    // Fifty people, counted again once who saw it was forgotten.
    campaign(100, { a: 50, b: 50 });
    const day = (date: string, views: number) => ({
      day: new Date(`${date}T00:00:00Z`),
      ...group(views),
    });
    kept({
      adId: [
        { adId: 'a', ...group(50) },
        { adId: 'b', ...group(50) },
      ],
      placement: [{ placement: 'FEED', ...group(100, 50) }],
      day: [day('2026-07-30', 50), day('2026-05-01', 50)],
    });
    expect(await service.of(owner, 'c-1')).toMatchObject({
      views: 100,
      people: null,
      clicks: null,
      byPlacement: [{ figures: null }],
    });

    kept({
      adId: [{ adId: 'a', ...group(300, 150) }],
      day: [day('2026-07-30', 150), day('2026-05-01', 150)],
    });
    expect(await service.of(owner, 'c-1')).toMatchObject({
      people: null,
      clicks: 3,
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
