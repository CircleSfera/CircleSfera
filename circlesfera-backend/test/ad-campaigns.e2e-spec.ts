import { randomUUID } from 'node:crypto';
import { AD_TERMS_VERSION } from '@circlesfera/shared';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import type Stripe from 'stripe';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdAccessWithdrawalsService } from '../src/ad-campaigns/ad-access-withdrawals.service.js';
import { AdReviewService } from '../src/ad-campaigns/ad-review.service.js';
import { AppModule } from '../src/app.module.js';
import { AppealsService } from '../src/appeals/appeals.service.js';
import { recordAdPayment } from '../src/payments/ad-campaign-checkout.js';
import { PaymentNoticesService } from '../src/payments/payment-notices.service.js';
import { PostEditingService } from '../src/posts/post-editing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { StripeCheckoutService } from '../src/stripe/stripe-checkout.service.js';
import { StripeRefundsService } from '../src/stripe/stripe-refunds.service.js';
import { SYSTEM_SETTING_KEYS } from '../src/system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../src/system-settings/system-settings.service.js';
import { AccountDataService } from '../src/users/account-data.service.js';
import { AccountErasureService } from '../src/users/account-erasure.service.js';
import { createPost } from './factories/index.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

// The Ads Manager against the database: closed by default, open to the owner
// of a verified company only, never past its limits when written to at the
// same moment, paid once whatever is repeated, in the data export and erased
// with the account. The payment provider is replaced: nothing reaches it.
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
    languages: ['es'],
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
    await prisma.transaction.deleteMany({
      where: { stripePaymentIntentId: { startsWith: `pi_${id}` } },
    });
    await prisma.adCampaignPayment.deleteMany({
      where: { checkoutSessionId: { startsWith: `cs_${id}` } },
    });
    await prisma.webhookEvent.deleteMany({
      where: { externalId: { startsWith: `evt_${id}` } },
    });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await prisma.adminIdentity.deleteMany({
      where: { email: { startsWith: `adc_staff_${id}` } },
    });
    await app.close();
  });

  it('ships closed: says so, and takes nothing', async () => {
    const res = await call('shop', 'get', '/access').expect(200);
    expect(res.body).toEqual({
      open: false,
      allowed: true,
      reason: null,
      withdrawal: null,
    });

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
      withdrawal: null,
    });
    // A Personal Profile.
    expect((await call('member', 'get', '/access').expect(200)).body).toEqual({
      open: true,
      allowed: false,
      reason: 'BUSINESS_PROFILE_REQUIRED',
      withdrawal: null,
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
          languages: ['es'],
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
    expect(await prisma.ad.count({ where: { id: ad.body.id as string } })).toBe(
      1,
    );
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
        languages: ['es' as const],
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

  it('is paid once, whatever is asked or told at the same moment', async () => {
    const stripe = app.get(StripeCheckoutService);
    let pages = 0;
    vi.spyOn(app.get(StripeRefundsService), 'getRefundsOf').mockResolvedValue({
      refundedCents: 0,
      someFailed: false,
    });
    vi.spyOn(stripe, 'saveCompanyCustomer').mockResolvedValue(`cus_${id}`);
    const expire = vi
      .spyOn(stripe, 'expireCheckoutSession')
      .mockResolvedValue({} as Stripe.Checkout.Session);
    const checkout = vi
      .spyOn(stripe, 'createCheckoutSession')
      .mockImplementation(async () => {
        pages++;
        return {
          id: `cs_${id}_${pages}`,
          url: `https://pay.example/${pages}`,
        } as Stripe.Checkout.Session;
      });
    const campaignId = await storedCampaign();
    const setId = await newAdSet(campaignId);
    const pay = () =>
      call('shop', 'post', `/${campaignId}/payment`, {
        termsVersion: AD_TERMS_VERSION,
        address: {
          line1: 'Calle Mayor 1',
          city: 'Madrid',
          postalCode: '28001',
        },
      });
    const notReady = await pay().expect(409);
    expect(notReady.body.details.problems).toEqual(['AD_SET_WITHOUT_ADS']);
    await call('shop', 'post', `/sets/${setId}/creatives`, {
      name: 'Photo',
      postId: await passedPost('shop'),
      political: false,
    }).expect(201);

    // Asked twice at once, at most one page can be paid on.
    const asked = await Promise.all([pay(), pay()]);
    expect(asked.some((res) => res.status === 201)).toBe(true);
    expect(checkout.mock.calls.length - expire.mock.calls.length).toBe(1);
    const open = await prisma.adCampaignPayment.findMany({
      where: { campaignId, status: 'PENDING' },
    });
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      budgetCents: 2000,
      termsVersion: AD_TERMS_VERSION,
      userId: userIdOf.shop,
      billingCountry: 'ES',
      billingPostalCode: '28001',
    });
    // The database itself refuses a second one.
    await expect(
      prisma.adCampaignPayment.create({
        data: {
          campaignId,
          budgetCents: 2000,
          billingCountry: 'ES',
          termsVersion: AD_TERMS_VERSION,
          termsAcceptedAt: new Date(),
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    const frozen = await call('shop', 'patch', `/sets/${setId}`, {
      budgetCents: 100,
    }).expect(409);
    expect(frozen.body.errorCode).toBe('AD_CAMPAIGN_BEING_PAID');

    // The provider's notice, twice at the same moment under two names.
    const notice = (name: string) =>
      app.get(PaymentNoticesService).processWebhookEvent({
        id: `evt_${id}_${name}`,
        type: 'checkout.session.completed',
        data: {
          object: {
            id: open[0].checkoutSessionId,
            mode: 'payment',
            payment_status: 'paid',
            payment_intent: `pi_${id}`,
            amount_total: 2420,
            total_details: { amount_tax: 420 },
            currency: 'eur',
            metadata: { type: 'AD_CAMPAIGN', adPaymentId: open[0].id },
          },
        },
      } as unknown as Stripe.Event);
    await Promise.allSettled([notice('a'), notice('b')]);
    await notice('a');
    await notice('b');

    const paid = await call('shop', 'get', `/${campaignId}`).expect(200);
    expect(paid.body).toMatchObject({
      status: 'IN_REVIEW',
      beingPaid: false,
      payments: [
        {
          id: open[0].id,
          status: 'PAID',
          budgetCents: 2000,
          vatCents: 420,
          totalCents: 2420,
        },
      ],
    });
    expect(
      await prisma.transaction.findMany({
        where: { adPaymentId: open[0].id },
        select: { type: true, amount: true, vatCents: true, senderId: true },
      }),
    ).toEqual([
      {
        type: 'AD_CAMPAIGN_PAYMENT',
        amount: 2420,
        vatCents: 420,
        senderId: userIdOf.shop,
      },
    ]);
    const again = await pay().expect(409);
    expect(again.body.errorCode).toBe('AD_CAMPAIGN_NOT_DRAFT');
    for (const [method, path] of [
      ['delete', `/${campaignId}/payment`],
      ['get', `/${campaignId}/payments/${open[0].id}/invoice`],
    ] as const) {
      await call('rival', method, path).expect(404);
    }

    // Disputed, the campaign stops, and nothing else is bought.
    const tell = (name: string, type: string, object: object) =>
      app.get(PaymentNoticesService).processWebhookEvent({
        id: `evt_${id}_${name}`,
        type,
        data: { object },
      } as unknown as Stripe.Event);
    const dispute = {
      id: `dp_${id}`,
      amount: 2420,
      currency: 'eur',
      reason: 'fraudulent',
      payment_intent: `pi_${id}`,
    };
    // At the same moment, and again as the provider does with one that failed.
    const both = () => [
      tell('d1', 'charge.dispute.created', {
        ...dispute,
        status: 'warning_needs_response',
      }),
      tell('d2', 'charge.dispute.updated', {
        ...dispute,
        status: 'needs_response',
      }),
    ];
    await Promise.allSettled(both());
    await Promise.all(both());
    const stopped = await call('shop', 'get', `/${campaignId}`).expect(200);
    expect(stopped.body.disputed).toBe(true);
    const blocked = await call(
      'shop',
      'post',
      `/${await storedCampaign()}/payment`,
      {
        termsVersion: AD_TERMS_VERSION,
        address: { line1: 'x', city: 'Madrid', postalCode: '28001' },
      },
    ).expect(403);
    expect(blocked.body.errorCode).toBe('AD_PAYMENT_DISPUTED');
    // Won, and a part given back by hand: the campaign goes on.
    await Promise.all([
      tell('d3', 'charge.dispute.closed', { ...dispute, status: 'won' }),
      tell('r1', 'charge.refunded', {
        payment_intent: `pi_${id}`,
        amount: 2420,
        amount_refunded: 100,
      }),
    ]);
    const goesOn = await call('shop', 'get', `/${campaignId}`).expect(200);
    expect(goesOn.body).toMatchObject({ status: 'IN_REVIEW', disputed: false });
    expect(
      await prisma.transaction.findFirst({
        where: { adPaymentId: open[0].id },
        select: { status: true, refundedCents: true },
      }),
    ).toEqual({ status: 'COMPLETED', refundedCents: 100 });

    // Its budget grows with a second payment, once, also when it is asked for
    // and told twice at the same moment.
    const raise = () =>
      call('shop', 'post', `/${campaignId}/budget`, {
        termsVersion: AD_TERMS_VERSION,
        address: {
          line1: 'Calle Mayor 1',
          city: 'Madrid',
          postalCode: '28001',
        },
        adSets: [{ id: setId, budgetCents: 800 }],
      });
    const raised = await Promise.all([raise(), raise()]);
    expect(raised.some((res) => res.status === 201)).toBe(true);
    const larger = await prisma.adCampaignPayment.findMany({
      where: { campaignId, status: 'PENDING' },
    });
    expect(larger).toHaveLength(1);
    expect(larger[0].budgetCents).toBe(1200);
    const paidMore = (name: string) =>
      tell(name, 'checkout.session.completed', {
        id: larger[0].checkoutSessionId,
        mode: 'payment',
        payment_status: 'paid',
        payment_intent: `pi_${id}_more`,
        amount_total: 1452,
        total_details: { amount_tax: 252 },
        currency: 'eur',
        metadata: { type: 'AD_CAMPAIGN', adPaymentId: larger[0].id },
      });
    await Promise.allSettled([paidMore('m1'), paidMore('m2')]);
    await paidMore('m1');
    await paidMore('m2');
    const grown = await call('shop', 'get', `/${campaignId}`).expect(200);
    expect(grown.body).toMatchObject({
      status: 'IN_REVIEW',
      beingPaid: false,
      costCents: 3200,
      adSets: [{ id: setId, budgetCents: 800, costCents: 3200 }],
      payments: [
        {
          status: 'PAID',
          budgetCents: 1200,
          raises: [{ adSetId: setId, fromCents: 500, toCents: 800 }],
        },
        { status: 'PAID', budgetCents: 2000, raises: [] },
      ],
    });
    await prisma.paymentDispute.delete({
      where: { stripeDisputeId: `dp_${id}` },
    });
  });

  it('shows no ad that staff have not approved as it is now', async () => {
    const review = app.get(AdReviewService);
    const appeals = app.get(AppealsService);
    const newStaff = (n: number) =>
      prisma.adminIdentity.create({
        data: {
          email: `adc_staff_${id}_${n}@example.com`,
          displayName: 'Staff',
          passwordHash: 'unused',
        },
        select: { id: true },
      });
    const [staff, other] = [await newStaff(1), await newStaff(2)];
    const postId = await passedPost('shop');
    const campaignId = await storedCampaign();
    const setId = await newAdSet(campaignId);
    for (const name of ['One', 'Two']) {
      await call('shop', 'post', `/sets/${setId}/creatives`, {
        name,
        postId,
        political: false,
      }).expect(201);
    }
    // Paid straight in the database: how it is paid is tested above.
    await prisma.adCampaignPayment.create({
      data: {
        campaignId,
        userId: userIdOf.shop,
        status: 'PAID',
        budgetCents: 2000,
        vatCents: 0,
        totalCents: 2000,
        billingCountry: 'ES',
        billingPostalCode: '35001',
        termsVersion: AD_TERMS_VERSION,
        termsAcceptedAt: new Date(),
        checkoutSessionId: `cs_${id}_review`,
        paidAt: new Date(),
      },
    });
    await prisma.ad.updateMany({
      where: { adSetId: setId },
      data: { submittedAt: new Date() },
    });
    await prisma.adCampaign.update({
      where: { id: campaignId },
      data: { status: 'IN_REVIEW' },
    });
    const waiting = async () =>
      (await review.list('PENDING', 1, 100)).data.filter(
        (ad) => ad.campaign.id === campaignId,
      );
    const status = async () =>
      (await call('shop', 'get', `/${campaignId}`).expect(200)).body.status;

    const [one, two] = await waiting();
    expect(one).toMatchObject({
      advertiser: { companyName: 'Company shop' },
      payments: [{ country: 'ES', postalCode: '35001', vatCents: 0 }],
      post: { id: postId },
      addressToCheck: true,
      blockers: [],
    });
    const approve = (ad: typeof one) =>
      review.decide(staff.id, ad.id, {
        decision: 'APPROVED',
        submittedAt: ad.submittedAt,
        addressChecked: true,
      });

    // Approved while its audience changes at the same moment: whichever comes
    // first, it is not left approved with an audience nobody looked at.
    await Promise.allSettled([
      approve(one),
      call('shop', 'patch', `/sets/${setId}`, { countries: ['PT'] }),
    ]);
    expect(await waiting()).toHaveLength(2);

    for (const ad of await waiting()) await approve(ad);
    expect(await status()).toBe('ACTIVE');

    // What the post says changes: both are reviewed again.
    await app
      .get(PostEditingService)
      .update(postId, { caption: 'Something else' });
    expect(await status()).toBe('IN_REVIEW');
    await prisma.post.update({
      where: { id: postId },
      data: { moderationPassedAt: new Date() },
    });

    for (const ad of await waiting()) {
      await review.decide(staff.id, ad.id, {
        decision: 'REJECTED',
        submittedAt: ad.submittedAt,
        rule: 'MISLEADING',
        reason: 'It says free and it is not',
      });
    }
    const rejected = await call('shop', 'get', `/${campaignId}`).expect(200);
    expect(rejected.body.status).toBe('REJECTED');
    expect(rejected.body.adSets[0].ads[0].review).toMatchObject({
      status: 'REJECTED',
      rejectionRule: 'MISLEADING',
      rejectionReason: 'It says free and it is not',
    });

    // Their appeals, taken from their advertiser only. The payment has no
    // line in the ledger here, as one given back: won, it is a draft to pay
    // again, and the ad waits, for nobody checked this company's address.
    const appeal = (targetId: string) => ({
      targetType: 'AD_REJECTION' as const,
      targetId,
      reason: 'The ad follows every rule',
    });
    await expect(
      appeals.create(userIdOf.rival, appeal(two.id)),
    ).rejects.toMatchObject({ errorCode: 'AD_NOT_FOUND' });
    const corrected = await appeals.create(userIdOf.shop, appeal(one.id));
    const won = await appeals.create(userIdOf.shop, appeal(two.id));
    await appeals.update(won.id, { status: 'APPROVED' }, other.id);
    expect(await status()).toBe('DRAFT');
    const stored = (adId: string) =>
      prisma.ad.findUnique({
        where: { id: adId },
        select: {
          reviewStatus: true,
          submittedAt: true,
          reviewedById: true,
          overturnedReviewerId: true,
        },
      });
    expect(await stored(two.id)).toEqual({
      reviewStatus: 'PENDING',
      submittedAt: null,
      reviewedById: null,
      overturnedReviewerId: staff.id,
    });

    // Who reviewed the other may leave the staff; the decision stays.
    expect(await stored(one.id)).toMatchObject({ reviewedById: staff.id });
    await prisma.adminIdentity.delete({ where: { id: staff.id } });
    expect(await stored(one.id)).toMatchObject({
      reviewStatus: 'REJECTED',
      reviewedById: null,
    });
    expect(await stored(two.id)).toMatchObject({ overturnedReviewerId: null });
    // Corrected, the appeal of its rejection has nothing left to decide.
    await call('shop', 'patch', `/creatives/${one.id}`, {
      political: true,
    }).expect(200);
    expect(
      await prisma.appeal.findUnique({
        where: { id: corrected.id },
        select: { status: true, resolvedAt: true },
      }),
    ).toEqual({ status: 'WITHDRAWN', resolvedAt: expect.any(Date) });
    await prisma.adCampaignPayment.deleteMany({ where: { campaignId } });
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

  it('ends for good when staff withdraw the access to advertising, however many do at once', async () => {
    await setOpen('true');
    const campaignId = await storedCampaign();
    const payment = await prisma.adCampaignPayment.create({
      data: {
        campaignId,
        userId: userIdOf.shop,
        status: 'PAID',
        budgetCents: 2000,
        vatCents: 420,
        totalCents: 2420,
        billingCountry: 'ES',
        termsVersion: AD_TERMS_VERSION,
        termsAcceptedAt: new Date(),
        paidAt: new Date(),
      },
    });
    await prisma.adCampaign.update({
      where: { id: campaignId },
      data: { status: 'ACTIVE', spentCents: 500 },
    });
    const withdrawals = app.get(AdAccessWithdrawalsService);
    const staff = await prisma.adminIdentity.create({
      data: {
        email: `adc_staff_${id}_3@example.com`,
        displayName: 'Staff',
        passwordHash: 'unused',
      },
      select: { id: true },
    });
    const withdraw = () =>
      withdrawals.withdraw(staff.id, {
        profileId: profileIdOf.shop,
        reason: 'FRAUD',
        explanation: 'Three cards that were stolen',
      });
    const done = await Promise.allSettled([withdraw(), withdraw()]);
    expect(done.map((one) => one.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    const inForce = await prisma.adAccessWithdrawal.findMany({
      where: { userId: userIdOf.shop, restoredAt: null },
    });
    expect(inForce).toHaveLength(1);
    // The database itself refuses a second one.
    await expect(
      prisma.adAccessWithdrawal.create({
        data: {
          userId: userIdOf.shop,
          reason: 'FRAUD',
          explanation: 'Again',
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    expect(
      await prisma.adCampaign.findUnique({
        where: { id: campaignId },
        select: {
          status: true,
          payments: { select: { refundBudgetCents: true } },
        },
      }),
    ).toEqual({ status: 'CANCELLED', payments: [{ refundBudgetCents: 1500 }] });
    const access = async () =>
      (await call('shop', 'get', '/access').expect(200)).body;
    expect(await access()).toMatchObject({
      allowed: false,
      reason: 'ACCESS_WITHDRAWN',
      withdrawal: { id: inForce[0].id, reason: 'FRAUD' },
    });

    await withdrawals.restore(staff.id, inForce[0].id);
    expect(await access()).toMatchObject({ allowed: true, withdrawal: null });

    // A payment that arrives while the access is being withdrawn waits for it.
    const late = await prisma.adCampaignPayment.create({
      data: {
        campaignId: await storedCampaign(),
        userId: userIdOf.shop,
        budgetCents: 2000,
        billingCountry: 'ES',
        termsVersion: AD_TERMS_VERSION,
        termsAcceptedAt: new Date(),
      },
    });
    let told: Promise<unknown> = Promise.resolve();
    const meanwhile = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userIdOf.shop} FOR NO KEY UPDATE`;
      told = recordAdPayment(
        prisma,
        {
          id: `late_${id}`,
          payment_intent: `pi_${id}_late`,
          amount_total: 2420,
          total_details: { amount_tax: 420 },
          currency: 'eur',
          metadata: { adPaymentId: late.id },
        } as unknown as Stripe.Checkout.Session,
        0,
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      return tx.adAccessWithdrawal.create({
        data: {
          userId: userIdOf.shop,
          reason: 'FRAUD',
          explanation: 'At the same moment',
        },
      });
    });
    await told;
    expect(
      await prisma.adCampaignPayment.findUnique({
        where: { id: late.id },
        select: { status: true, campaign: { select: { status: true } } },
      }),
    ).toEqual({ status: 'NOT_APPLIED', campaign: { status: 'DRAFT' } });
    await prisma.transaction.delete({
      where: { stripePaymentIntentId: `pi_${id}_late` },
    });
    await prisma.adCampaignPayment.delete({ where: { id: late.id } });
    await prisma.adAccessWithdrawal.delete({ where: { id: meanwhile.id } });

    // One more is in force when the account is erased.
    await withdraw();
    await prisma.adCampaignPayment.delete({ where: { id: payment.id } });
    await setOpen('false');
  });

  it('is in the data export and erased with the account', async () => {
    const exported = (await app
      .get(AccountDataService)
      .exportUserData(userIdOf.shop)) as {
      adCampaigns: Array<{
        adSets: Array<{ ads: Array<{ political: boolean }> }>;
      }>;
      payments: { adPayments: Array<{ status: string }> };
      adAccessWithdrawals: Array<{ reason: string }>;
    };
    expect(exported.adAccessWithdrawals).toHaveLength(2);
    expect(exported.payments.adPayments).toContainEqual(
      expect.objectContaining({
        status: 'PAID',
        totalCents: 2420,
        termsVersion: AD_TERMS_VERSION,
      }),
    );
    expect(exported.adCampaigns.length).toBeGreaterThan(2);
    // The first campaign written, with its ad declared political.
    expect(exported.adCampaigns[0].adSets[0].ads[0].political).toBe(true);

    const promotion = (chargedAt: Date | null) => ({
      userId: userIdOf.shop,
      targetType: 'POST' as const,
      targetId: randomUUID(),
      budgetCents: 600,
      status: chargedAt ? ('ACTIVE' as const) : ('PENDING' as const),
      chargedAt,
      endDate: new Date(Date.now() + 60 * 86_400_000),
    });
    const paid = await prisma.promotion.create({ data: promotion(new Date()) });
    const unpaid = await prisma.promotion.create({ data: promotion(null) });

    await prisma.user.update({
      where: { id: userIdOf.shop },
      data: { isActive: false, scheduledDeletionAt: new Date() },
    });
    await expect(
      app.get(AccountErasureService).deleteScheduledUser(userIdOf.shop),
    ).resolves.toBe(true);
    // The promotion with budget left stays, over, for it to be given back.
    expect(
      await prisma.promotion.findMany({
        where: { id: { in: [paid.id, unpaid.id] } },
        select: { id: true, userId: true, status: true, budgetCents: true },
      }),
    ).toEqual([
      { id: paid.id, userId: null, status: 'CANCELLED', budgetCents: 600 },
    ]);
    await prisma.promotion.delete({ where: { id: paid.id } });
    expect(
      await prisma.adCampaign.count({
        where: { profileId: profileIdOf.shop },
      }),
    ).toBe(0);
    expect(
      await prisma.adAccessWithdrawal.count({
        where: { userId: userIdOf.shop },
      }),
    ).toBe(0);
    // What was paid stays, without the campaign nor the person.
    expect(
      await prisma.adCampaignPayment.findMany({
        where: {
          checkoutSessionId: { startsWith: `cs_${id}` },
          status: 'PAID',
        },
        select: { campaignId: true, userId: true, totalCents: true },
        orderBy: { totalCents: 'asc' },
      }),
    ).toEqual([
      // What made its budget larger, and what it was bought with.
      { campaignId: null, userId: null, totalCents: 1452 },
      { campaignId: null, userId: null, totalCents: 2420 },
    ]);
  });

  it('needs a session', async () => {
    await request(app.getHttpServer()).get('/api/v1/campaigns').expect(401);
  });
});
