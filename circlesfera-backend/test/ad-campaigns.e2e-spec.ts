import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SYSTEM_SETTING_KEYS } from '../src/system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../src/system-settings/system-settings.service.js';
import { UsersService } from '../src/users/users.service.js';
import { createPost } from './factories/index.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

// The Ads Manager against the database: closed by default, open to the owner
// of a verified company only, never past its limits when written to at the
// same moment, in the data export and erased with the account.
describe('Ad campaigns (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let csrfToken: string;
  let csrfCookie: string;

  const id = uniqueSuffix();
  const person = (who: string) => ({
    email: `adc_${who}_${id}@example.com`,
    password: 'Password123!',
    username: `adc_${who[0]}_${id}`,
    dateOfBirth: '1990-01-15',
    locale: 'en',
  });
  const people = {
    shop: person('shop'),
    rival: person('rival'),
    member: person('member'),
  };
  type Who = keyof typeof people;
  const emails = Object.values(people).map((one) => one.email);
  const cookiesOf = {} as Record<Who, string[]>;
  const userIdOf = {} as Record<Who, string>;
  const profileIdOf = {} as Record<Who, string>;

  const call = (
    who: Who,
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    body?: object,
  ) =>
    request(app.getHttpServer())
      [method](`/api/v1/campaigns${path}`)
      .set('Cookie', cookiesOf[who])
      .set('x-csrf-token', csrfToken)
      .send(body);

  const setOpen = async (value: 'true' | 'false') => {
    await prisma.systemSetting.upsert({
      where: { key: SYSTEM_SETTING_KEYS.ADS_ON_SALE },
      create: {
        key: SYSTEM_SETTING_KEYS.ADS_ON_SALE,
        value,
        updatedBy: 'e2e',
      },
      update: { value },
    });
    await app.get(SystemSettingsService).invalidateAll();
  };

  // A day counted from today, in universal time.
  const day = (fromToday: number) =>
    new Date(Date.now() + fromToday * 86_400_000).toISOString().slice(0, 10);

  const adSet = (change: object = {}) => ({
    name: 'Spain',
    budgetType: 'DAILY',
    budgetCents: 500,
    startsOn: day(2),
    endsOn: day(5),
    countries: ['ES'],
    topics: ['travel'],
    placements: ['FEED', 'STORIES'],
    ...change,
  });

  const newCampaign = async (objective = 'REACH'): Promise<string> =>
    (await call('shop', 'post', '', { name: 'Spring', objective }).expect(201))
      .body.id;
  // Written straight to the database: how many a person may create in a
  // minute is not what these tests are about.
  const storedCampaign = async (): Promise<string> =>
    (
      await prisma.adCampaign.create({
        data: {
          profileId: profileIdOf.shop,
          name: 'Spring',
          objective: 'REACH',
        },
        select: { id: true },
      })
    ).id;
  const newAdSet = async (campaignId: string): Promise<string> =>
    (await call('shop', 'post', `/${campaignId}/sets`, adSet()).expect(201))
      .body.id;

  // A post that automatic moderation checked and passed.
  const passedPost = async (who: Who) => {
    const post = await createPost(prisma, profileIdOf[who]);
    await prisma.post.update({
      where: { id: post.id },
      data: { moderationPassedAt: new Date() },
    });
    return post.id;
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);

    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    csrfToken = csrfRes.body.csrfToken;
    csrfCookie =
      ((csrfRes.get('Set-Cookie') as string[]) || []).find((c) =>
        c.startsWith('x-csrf-token='),
      ) || '';

    for (const who of Object.keys(people) as Who[]) {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .set('Cookie', [csrfCookie])
        .set('x-csrf-token', csrfToken)
        .send(people[who])
        .expect(201);
      cookiesOf[who] = [
        csrfCookie,
        ...((res.get('Set-Cookie') as string[]) || []).map(
          (c) => c.split(';')[0],
        ),
      ];
      const user = await prisma.user.findUniqueOrThrow({
        where: { email: people[who].email },
        select: { id: true, profiles: { select: { id: true } } },
      });
      userIdOf[who] = user.id;
      profileIdOf[who] = user.profiles[0].id;
    }
    // Two Business Profiles with a verified company.
    for (const who of ['shop', 'rival'] as const) {
      await prisma.profile.update({
        where: { id: profileIdOf[who] },
        data: { accountType: 'BUSINESS', verificationLevel: 'BUSINESS' },
      });
      await prisma.companyVerification.create({
        data: {
          profileId: profileIdOf[who],
          status: 'APPROVED',
          kind: 'COMPANY',
          legalName: `Company ${who}`,
          country: 'ES',
          domainToken: `token-${who}-${id}`,
          decidedAt: new Date(),
        },
      });
    }
  });

  afterAll(async () => {
    await setOpen('false');
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  });

  it('ships closed: says so, and takes nothing', async () => {
    const res = await call('shop', 'get', '/access').expect(200);
    expect(res.body).toEqual({ open: false, allowed: true, reason: null });

    const refused = await call('shop', 'post', '', {
      name: 'Spring',
      objective: 'REACH',
    }).expect(403);
    expect(refused.body.errorCode).toBe('ADS_NOT_OPEN');
    expect(
      await prisma.adCampaign.count({
        where: { profileId: profileIdOf.shop },
      }),
    ).toBe(0);
  });

  it('once open, asks for a Business Profile with a verified company', async () => {
    await setOpen('true');
    expect((await call('shop', 'get', '/access').expect(200)).body).toEqual({
      open: true,
      allowed: true,
      reason: null,
    });
    // A Personal Profile.
    expect((await call('member', 'get', '/access').expect(200)).body).toEqual({
      open: true,
      allowed: false,
      reason: 'BUSINESS_PROFILE_REQUIRED',
    });
    const refused = await call('member', 'post', '', {
      name: 'Spring',
      objective: 'REACH',
    }).expect(403);
    expect(refused.body.errorCode).toBe('ADS_BUSINESS_PROFILE_REQUIRED');
  });

  it('writes a campaign with its ad sets and ads, and reads it back with what it costs', async () => {
    const campaignId = await newCampaign('LINK_CLICKS');
    const setId = await newAdSet(campaignId);
    const postId = await passedPost('shop');
    const ad = await call('shop', 'post', `/sets/${setId}/creatives`, {
      name: 'Photo',
      postId,
      destinationUrl: 'https://EXAMPLE.com/shop',
      payerName: 'Acme Group',
      political: true,
    }).expect(201);

    const res = await call('shop', 'get', `/${campaignId}`).expect(200);
    expect(res.body).toMatchObject({
      id: campaignId,
      objective: 'LINK_CLICKS',
      status: 'DRAFT',
      costCents: 2000,
      problems: ['POLITICAL_AD'],
      adSetCount: 1,
      adCount: 1,
      adSets: [
        {
          id: setId,
          startsOn: day(2),
          endsOn: day(5),
          days: 4,
          costCents: 2000,
          countries: ['ES'],
          topics: ['travel'],
          placements: ['FEED', 'STORIES'],
          ads: [
            {
              id: ad.body.id,
              postId,
              destinationUrl: 'https://example.com/shop',
              payerName: 'Acme Group',
              political: true,
            },
          ],
        },
      ],
    });
    const stored = await prisma.ad.findUniqueOrThrow({
      where: { id: ad.body.id },
    });
    expect(stored.politicalDeclaredById).toBe(userIdOf.shop);

    // An erased post leaves the ad without one, and the draft says so.
    await prisma.post.delete({ where: { id: postId } });
    const after = await call('shop', 'get', `/${campaignId}`).expect(200);
    expect(after.body.adSets[0].ads[0].postId).toBeNull();
    expect(after.body.problems).toContain('POST_NOT_AVAILABLE');
  });

  it('changes an ad set and an ad, and takes only a post of its own that passed moderation', async () => {
    const setId = await newAdSet(await newCampaign());
    const changed = await call('shop', 'patch', `/sets/${setId}`, {
      budgetType: 'TOTAL',
      budgetCents: 400,
      countries: [],
    }).expect(200);
    expect(changed.body).toMatchObject({ costCents: 400, countries: [] });
    const low = await call('shop', 'patch', `/sets/${setId}`, {
      budgetCents: 399,
    }).expect(400);
    expect(low.body.errorCode).toBe('AD_SET_BUDGET_INVALID');

    const creatives = `/sets/${setId}/creatives`;
    const ad = { name: 'Photo', political: false };
    const waiting = await createPost(prisma, profileIdOf.shop);
    const notYet = await call('shop', 'post', creatives, {
      ...ad,
      postId: waiting.id,
    }).expect(400);
    expect(notYet.body.errorCode).toBe('CONTENT_UNDER_REVIEW');
    const notMine = await call('shop', 'post', creatives, {
      ...ad,
      postId: await passedPost('rival'),
    }).expect(404);
    expect(notMine.body.errorCode).toBe('POST_NOT_FOUND');

    const made = await call('shop', 'post', creatives, {
      ...ad,
      postId: await passedPost('shop'),
    }).expect(201);
    const renamed = await call('shop', 'patch', `/creatives/${made.body.id}`, {
      name: 'Video',
    }).expect(200);
    expect(renamed.body).toMatchObject({
      name: 'Video',
      politicalDeclaredAt: made.body.politicalDeclaredAt,
    });
  });

  it('answers the same for what is somebody else’s as for what does not exist, at every level', async () => {
    const campaignId = await newCampaign();
    const setId = await newAdSet(campaignId);
    const ad = await call('shop', 'post', `/sets/${setId}/creatives`, {
      name: 'Photo',
      postId: await passedPost('shop'),
      political: false,
    }).expect(201);
    const nothing = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

    for (const [method, path, body] of [
      ['get', (one: string) => `/${one}`, undefined],
      ['patch', (one: string) => `/${one}`, { name: 'x' }],
      ['delete', (one: string) => `/${one}`, undefined],
      ['post', (one: string) => `/${one}/sets`, adSet()],
    ] as const) {
      for (const one of [campaignId, nothing]) {
        const res = await call('rival', method, path(one), body).expect(404);
        expect(res.body.errorCode).toBe('AD_CAMPAIGN_NOT_FOUND');
      }
    }
    for (const one of [setId, nothing]) {
      const res = await call('rival', 'patch', `/sets/${one}`, { name: 'x' });
      expect([res.status, res.body.errorCode]).toEqual([
        404,
        'AD_SET_NOT_FOUND',
      ]);
      await call('rival', 'delete', `/sets/${one}`).expect(404);
    }
    for (const one of [ad.body.id as string, nothing]) {
      const res = await call('rival', 'patch', `/creatives/${one}`, {
        name: 'x',
      });
      expect([res.status, res.body.errorCode]).toEqual([404, 'AD_NOT_FOUND']);
      await call('rival', 'delete', `/creatives/${one}`).expect(404);
    }
    expect((await call('rival', 'get', '').expect(200)).body.data).toEqual([]);
    expect(await prisma.ad.count({ where: { id: ad.body.id } })).toBe(1);
  });

  it('is closed to a team member of the Profile, an administrator included', async () => {
    await prisma.profileMember.create({
      data: {
        profileId: profileIdOf.shop,
        userId: userIdOf.member,
        role: 'ADMINISTRATOR',
        status: 'ACTIVE',
        acceptedAt: new Date(),
      },
    });
    // The member's own session, acting as the shop.
    const jwt = new JwtService({
      secret: app.get(ConfigService).getOrThrow<string>('JWT_SECRET'),
    });
    const own = cookiesOf.member;
    const token = own.find((c) => c.startsWith('access_token='))?.slice(13);
    const payload = jwt.decode<Record<string, unknown>>(token as string);
    cookiesOf.member = [
      ...own.filter((c) => !c.startsWith('access_token=')),
      `access_token=${jwt.sign({ ...payload, profileId: profileIdOf.shop })}`,
    ];
    try {
      for (const [method, path, body] of [
        ['get', '/access', undefined],
        ['get', '', undefined],
        ['post', '', { name: 'x', objective: 'REACH' }],
      ] as const) {
        const res = await call('member', method, path, body).expect(403);
        expect(res.body.errorCode).toBe('TEAM_MEMBER_NOT_ALLOWED');
      }
    } finally {
      cookiesOf.member = own;
    }
  });

  it('never holds more ad sets than it may, however many are created at the same moment', async () => {
    const campaignId = await newCampaign();
    await prisma.adSet.createMany({
      data: Array.from({ length: 8 }, (_, i) => ({
        campaignId,
        name: `Set ${i}`,
        budgetType: 'DAILY' as const,
        budgetCents: 100,
        startsOn: new Date(`${day(2)}T00:00:00.000Z`),
        endsOn: new Date(`${day(2)}T00:00:00.000Z`),
        countries: [],
        topics: [],
        placements: ['FEED' as const],
      })),
    });
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        call('shop', 'post', `/${campaignId}/sets`, adSet()),
      ),
    );
    expect(results.map((res) => res.status).sort()).toEqual([
      201, 201, 409, 409, 409,
    ]);
    expect(await prisma.adSet.count({ where: { campaignId } })).toBe(10);
  });

  it('never holds more ads than it may, nor costs more, when created at the same moment', async () => {
    const setId = await newAdSet(await storedCampaign());
    const postId = await passedPost('shop');
    await prisma.ad.createMany({
      data: Array.from({ length: 8 }, (_, i) => ({
        adSetId: setId,
        name: `Ad ${i}`,
        postId,
        political: false,
        politicalDeclaredAt: new Date(),
      })),
    });
    const ads = await Promise.all(
      Array.from({ length: 5 }, () =>
        call('shop', 'post', `/sets/${setId}/creatives`, {
          name: 'One more',
          postId,
          political: false,
        }),
      ),
    );
    expect(ads.map((res) => res.status).sort()).toEqual([
      201, 201, 409, 409, 409,
    ]);
    expect(await prisma.ad.count({ where: { adSetId: setId } })).toBe(10);

    // Each takes 4,000 euros of the 10,000 a campaign may cost.
    const dear = await storedCampaign();
    const sets = await Promise.all(
      Array.from({ length: 4 }, () =>
        call(
          'shop',
          'post',
          `/${dear}/sets`,
          adSet({ budgetType: 'TOTAL', budgetCents: 400_000 }),
        ),
      ),
    );
    expect(sets.filter((res) => res.status === 201)).toHaveLength(2);
    expect(await prisma.adSet.count({ where: { campaignId: dear } })).toBe(2);
  });

  it('lists the newest first, a page at a time', async () => {
    const all = await prisma.adCampaign.findMany({
      where: { profileId: profileIdOf.shop },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    });
    expect(all.length).toBeGreaterThan(2);
    const read: string[] = [];
    let cursor = '';
    do {
      const res = await call(
        'shop',
        'get',
        `?limit=2${cursor && `&cursor=${cursor}`}`,
      ).expect(200);
      read.push(...res.body.data.map((one: { id: string }) => one.id));
      cursor = res.body.nextCursor ?? '';
    } while (cursor);
    expect(read).toEqual(all.map((one) => one.id));
  });

  it('once closed again, still reads and deletes, and changes nothing', async () => {
    const campaignId = await newCampaign();
    await newAdSet(campaignId);
    await setOpen('false');

    await call('shop', 'get', `/${campaignId}`).expect(200);
    await call('shop', 'patch', `/${campaignId}`, { name: 'x' }).expect(403);
    await call('shop', 'delete', `/${campaignId}`).expect(200);
    expect(await prisma.adSet.count({ where: { campaignId } })).toBe(0);
  });

  it('only a draft is deleted', async () => {
    const { id: campaignId } = await prisma.adCampaign.create({
      data: {
        profileId: profileIdOf.shop,
        name: 'Running',
        objective: 'REACH',
        status: 'ACTIVE',
      },
    });
    const res = await call('shop', 'delete', `/${campaignId}`).expect(409);
    expect(res.body.errorCode).toBe('AD_CAMPAIGN_NOT_DRAFT');
  });

  it('is in the data export and erased with the account', async () => {
    const users = app.get(UsersService);
    const exported = (await users.exportUserData(userIdOf.shop)) as {
      adCampaigns: Array<{
        adSets: Array<{ ads: Array<{ political: boolean }> }>;
      }>;
    };
    expect(exported.adCampaigns.length).toBeGreaterThan(2);
    // The first campaign written, with its ad declared political.
    expect(exported.adCampaigns[0].adSets[0].ads[0].political).toBe(true);

    await prisma.user.update({
      where: { id: userIdOf.shop },
      data: { isActive: false, scheduledDeletionAt: new Date() },
    });
    await expect(users.deleteScheduledUser(userIdOf.shop)).resolves.toBe(true);
    expect(
      await prisma.adCampaign.count({
        where: { profileId: profileIdOf.shop },
      }),
    ).toBe(0);
  });

  it('needs a session', async () => {
    await request(app.getHttpServer()).get('/api/v1/campaigns').expect(401);
  });
});
