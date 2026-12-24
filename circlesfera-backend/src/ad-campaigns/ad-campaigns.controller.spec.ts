import { AD_INTEREST_TOPICS } from '@circlesfera/shared';
import type { INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { isCsrfExempt } from '../common/config/csrf.config.js';
import {
  BEARER,
  createControllerApp,
  TEST_USER,
  TEST_UUID,
} from '../common/testing/http-controller.js';
import { AdCampaignsController } from './ad-campaigns.controller.js';
import { AdCampaignsService } from './ad-campaigns.service.js';
import { AdFiguresService } from './ad-figures.service.js';
import { AdPaymentsService } from './ad-payments.service.js';
import { AdSetsService } from './ad-sets.service.js';
import { AdsService } from './ads.service.js';
import { AdsAccessService } from './ads-access.service.js';

const adSet = {
  name: 'Spain',
  budgetType: 'DAILY',
  budgetCents: 500,
  startsOn: '2026-03-10',
  endsOn: '2026-03-19',
  languages: ['es'],
  placements: ['FEED'],
};
const ad = { name: 'Photo', postId: TEST_UUID, political: false };
const payment = {
  termsVersion: '2026-12-23',
  address: { line1: 'Calle Mayor 1', city: 'Madrid', postalCode: '28001' },
};

const raise = { ...payment, adSets: [{ id: TEST_UUID, budgetCents: 800 }] };

describe('AdCampaignsController', () => {
  let app: INestApplication;
  const access = { access: vi.fn() };
  const crud = () => ({ create: vi.fn(), update: vi.fn(), remove: vi.fn() });
  const campaigns = { ...crud(), list: vi.fn(), get: vi.fn() };
  const adSets = crud();
  const ads = { ...crud(), posts: vi.fn() };
  const figures = { of: vi.fn() };
  const payments = {
    pay: vi.fn(),
    raiseBudget: vi.fn(),
    giveUp: vi.fn(),
    cancel: vi.fn(),
    creditNote: vi.fn(),
    invoice: vi.fn(),
  };

  const call = (
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    body?: object,
  ) =>
    request(app.getHttpServer())
      [method](`/api/v1/campaigns${path}`)
      .set(BEARER)
      .send(body);

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [AdCampaignsController],
      providers: [
        { provide: AdsAccessService, useValue: access },
        { provide: AdFiguresService, useValue: figures },
        { provide: AdCampaignsService, useValue: campaigns },
        { provide: AdSetsService, useValue: adSets },
        { provide: AdsService, useValue: ads },
        { provide: AdPaymentsService, useValue: payments },
      ],
      guards: [{ guard: JwtAuthGuard, mode: 'session' }],
    });
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    for (const service of [access, campaigns, adSets, ads, payments]) {
      for (const fn of Object.values(service)) fn.mockResolvedValue({ ok: 1 });
    }
  });

  it('needs a session, and every write the CSRF token', async () => {
    await request(app.getHttpServer()).get('/api/v1/campaigns').expect(401);
    expect(isCsrfExempt('/api/v1/campaigns')).toBe(false);
  });

  it('acts for the session, each route on its own part of a campaign', async () => {
    const id = TEST_UUID;
    await call('get', '/access').expect(200, { ok: 1 });
    await call('get', '?cursor=abc&limit=5').expect(200);
    await call('get', '/posts?cursor=abc').expect(200);
    expect(ads.posts).toHaveBeenCalledWith(expect.anything(), 'abc');
    await call('get', `/${id}`).expect(200);
    await call('post', '', { name: ' Spring ', objective: 'REACH' }).expect(
      201,
    );
    await call('patch', `/${id}`, { name: 'x' }).expect(200);
    await call('delete', `/${id}`).expect(200);
    await call('post', `/${id}/sets`, adSet).expect(201);
    await call('patch', `/sets/${id}`, { budgetCents: 700 }).expect(200);
    await call('delete', `/sets/${id}`).expect(200);
    await call('post', `/sets/${id}/creatives`, ad).expect(201);
    await call('patch', `/creatives/${id}`, { political: true }).expect(200);
    await call('delete', `/creatives/${id}`).expect(200);
    await call('post', `/${id}/payment`, payment).expect(201);
    await call('post', `/${id}/budget`, raise).expect(201);
    await call('delete', `/${id}/payment`).expect(200);
    await call('get', `/${id}/payments/${id}/invoice`).expect(200);
    await call('get', `/${id}/payments/${id}/credit-note`).expect(200);
    await call('post', `/${id}/cancellation`).expect(201);

    expect(access.access).toHaveBeenCalledWith(TEST_USER);
    expect(campaigns.list).toHaveBeenCalledWith(TEST_USER, 'abc', 5);
    expect(campaigns.get).toHaveBeenCalledWith(TEST_USER, id);
    expect(campaigns.create).toHaveBeenCalledWith(TEST_USER, {
      name: 'Spring',
      objective: 'REACH',
    });
    expect(campaigns.update).toHaveBeenCalledWith(TEST_USER, id, { name: 'x' });
    expect(campaigns.remove).toHaveBeenCalledWith(TEST_USER, id);
    expect(adSets.create).toHaveBeenCalledWith(TEST_USER, id, adSet);
    expect(adSets.update).toHaveBeenCalledWith(TEST_USER, id, {
      budgetCents: 700,
    });
    expect(adSets.remove).toHaveBeenCalledWith(TEST_USER, id);
    expect(ads.create).toHaveBeenCalledWith(TEST_USER, id, ad);
    expect(ads.update).toHaveBeenCalledWith(TEST_USER, id, { political: true });
    expect(ads.remove).toHaveBeenCalledWith(TEST_USER, id);
    expect(payments.pay).toHaveBeenCalledWith(TEST_USER, id, payment);
    expect(payments.raiseBudget).toHaveBeenCalledWith(TEST_USER, id, raise);
    expect(payments.giveUp).toHaveBeenCalledWith(TEST_USER, id);
    expect(payments.invoice).toHaveBeenCalledWith(TEST_USER, id, id);
    expect(payments.creditNote).toHaveBeenCalledWith(TEST_USER, id, id);
    expect(payments.cancel).toHaveBeenCalledWith(TEST_USER, id);
  });

  // The routes as declared: every method of the controller with a verb.
  const routes = Object.getOwnPropertyNames(AdCampaignsController.prototype)
    .map((name) => ({
      name,
      handler: (
        AdCampaignsController.prototype as unknown as Record<string, object>
      )[name],
    }))
    .filter(
      ({ handler }) =>
        Reflect.getMetadata(METHOD_METADATA, handler) !== undefined,
    );

  it('has no path an ad blocker would cut', () => {
    expect(routes).toHaveLength(20);
    const base = Reflect.getMetadata(PATH_METADATA, AdCampaignsController);
    for (const { handler } of routes) {
      const path = `/${base}/${Reflect.getMetadata(PATH_METADATA, handler)}`;
      expect(path).not.toMatch(/(^|[/_-])ads?([/_-]|$)/i);
      expect(path).not.toMatch(/adve?r|banner|sponsor/i);
    }
  });

  it('limits how often each write is made', () => {
    // Its verb: 0 is GET.
    const writes = routes.filter(
      ({ handler }) => Reflect.getMetadata(METHOD_METADATA, handler) !== 0,
    );
    expect(writes).toHaveLength(13);
    for (const { name, handler } of writes) {
      expect(
        Reflect.getMetadata('THROTTLER:LIMITshort', handler),
        name,
      ).toBeGreaterThan(0);
    }
  });

  it.each([
    ['get', '/not-an-id'],
    ['get', '/not-an-id/figures'],
    ['patch', '/not-an-id'],
    ['delete', '/not-an-id'],
    ['post', '/not-an-id/sets'],
    ['post', '/not-an-id/payment'],
    ['delete', '/not-an-id/payment'],
    ['get', `/${TEST_UUID}/payments/not-an-id/invoice`],
    ['get', `/${TEST_UUID}/payments/not-an-id/credit-note`],
    ['post', '/not-an-id/cancellation'],
    ['patch', '/sets/not-an-id'],
    ['delete', '/sets/not-an-id'],
    ['post', '/sets/not-an-id/creatives'],
    ['patch', '/creatives/not-an-id'],
    ['delete', '/creatives/not-an-id'],
  ] as const)('refuses an id that is not one: %s %s', async (method, path) => {
    await call(method, path).expect(400);
  });

  it.each([['limit=0'], ['limit=51'], ['limit=x'], ['page=2']])(
    'refuses the page %s',
    async (query) => {
      await call('get', `?${query}`).expect(400);
      expect(campaigns.list).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['no name', { name: undefined }],
    ['a blank name', { name: '  ' }],
    ['a name of 101 characters', { name: 'x'.repeat(101) }],
    ['a name the database does not store', { name: 'Spring\u0000sale' }],
    ['a name of two lines', { name: 'Spring\nsale' }],
    ['an unknown objective', { objective: 'SALES' }],
    ['a status', { status: 'ACTIVE' }],
    ['a cost', { costCents: 1 }],
  ])('refuses a campaign with %s', async (_case, change) => {
    const body = { name: 'x'.repeat(100), objective: 'REACH' };
    await call('post', '', body).expect(201);
    await call('post', '', { ...body, ...change }).expect(400);
    expect(campaigns.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an unknown kind of budget', { budgetType: 'WEEKLY' }],
    ['a budget that is not whole cents', { budgetCents: 500.5 }],
    ['a budget as text', { budgetCents: '500' }],
    ['a budget no column holds', { budgetCents: 2 ** 31 }],
    ['a cost', { costCents: 1 }],
    ['a day that does not exist', { endsOn: '2026-02-30' }],
    ['a moment instead of a day', { startsOn: '2026-03-10T00:00:00Z' }],
    ['an unknown country', { countries: ['XX'] }],
    ['a country twice', { countries: ['ES', 'es'] }],
    ['a subject no ad may be aimed at', { topics: ['politics'] }],
    ['the topic of what fits no other', { topics: ['other'] }],
    ['a topic near health', { topics: ['fitness'] }],
    ['a topic near family life', { topics: ['parenting'] }],
    ['a topic near money troubles', { topics: ['personal_finance'] }],
    ['a topic twice', { topics: ['travel', 'travel'] }],
    ['no language', { languages: [] }],
    ['a language the app is not in', { languages: ['fr'] }],
    ['a language twice', { languages: ['es', 'es'] }],
    ['no placement', { placements: [] }],
    ['an unknown placement', { placements: ['CHAT'] }],
    ['a null where there is a list', { countries: null }],
  ])('refuses an ad set with %s, created or changed', async (_case, change) => {
    await call('post', `/${TEST_UUID}/sets`, { ...adSet, ...change }).expect(
      400,
    );
    await call('patch', `/sets/${TEST_UUID}`, change).expect(400);
    expect(adSets.create).not.toHaveBeenCalled();
    expect(adSets.update).not.toHaveBeenCalled();
  });

  it('refuses a new ad set that does not say in which language', async () => {
    await call('post', `/${TEST_UUID}/sets`, {
      ...adSet,
      languages: undefined,
    }).expect(400);
    expect(adSets.create).not.toHaveBeenCalled();
  });

  it('takes countries in any case, every language, every topic and every placement', async () => {
    const aim = {
      languages: ['es', 'en'],
      topics: [...AD_INTEREST_TOPICS],
      placements: ['FEED', 'FRAMES', 'STORIES'],
    };
    await call('post', `/${TEST_UUID}/sets`, {
      ...adSet,
      ...aim,
      countries: ['es', 'PT'],
    }).expect(201);
    expect(adSets.create.mock.calls[0][2]).toMatchObject({
      ...aim,
      countries: ['ES', 'PT'],
    });
  });

  it('asks whether each ad is political, and takes no answer for granted', async () => {
    const path = `/sets/${TEST_UUID}/creatives`;
    for (const political of [undefined, null, 'false', 0]) {
      await call('post', path, { ...ad, political }).expect(400);
    }
    expect(ads.create).not.toHaveBeenCalled();
  });

  it.each([
    ['a post that is not an id', { postId: 'x' }],
    ['no post', { postId: null }],
    ['a null name', { name: null }],
    ['an address of 2049 characters', { destinationUrl: 'x'.repeat(2049) }],
    ['a payer of 201 characters', { payerName: 'x'.repeat(201) }],
    [
      'when the political answer was given',
      { politicalDeclaredAt: '2026-01-01' },
    ],
  ])('refuses an ad with %s, created or changed', async (_case, change) => {
    await call('post', `/sets/${TEST_UUID}/creatives`, {
      ...ad,
      ...change,
    }).expect(400);
    await call('patch', `/creatives/${TEST_UUID}`, change).expect(400);
    expect(ads.create).not.toHaveBeenCalled();
    expect(ads.update).not.toHaveBeenCalled();
  });

  it.each([
    ['an amount', { amountCents: 1 }],
    ['no terms accepted', { termsVersion: undefined }],
    ['no address', { address: undefined }],
    ['a null address', { address: null }],
    ['an address as text', { address: 'Calle Mayor 1' }],
    ['no street', { address: { ...payment.address, line1: ' ' } }],
    ['no city', { address: { ...payment.address, city: undefined } }],
    [
      'the country of the company, which nobody chooses',
      { address: { ...payment.address, country: 'US' } },
    ],
    [
      'a street of two lines',
      { address: { ...payment.address, line1: 'Calle\nMayor' } },
    ],
  ])('refuses a payment with %s', async (_case, change) => {
    await call('post', `/${TEST_UUID}/payment`, {
      ...payment,
      ...change,
    }).expect(400);
    expect(payments.pay).not.toHaveBeenCalled();
  });

  it.each([
    ['no terms accepted', { termsVersion: undefined }],
    ['what it costs', { amountCents: 1 }],
    ['no ad set', { adSets: [] }],
    ['the same ad set twice', { adSets: [...raise.adSets, ...raise.adSets] }],
    ['a null ad set', { adSets: [null] }],
    ['an ad set that is not an id', { adSets: [{ id: 'x', budgetCents: 1 }] }],
    ['part of a cent', { adSets: [{ id: TEST_UUID, budgetCents: 800.5 }] }],
    [
      'other days, which do not change',
      { adSets: [{ ...raise.adSets[0], endsOn: '2027-01-01' }] },
    ],
  ])('refuses a larger budget with %s', async (_case, change) => {
    await call('post', `/${TEST_UUID}/budget`, {
      ...raise,
      ...change,
    }).expect(400);
    expect(payments.raiseBudget).not.toHaveBeenCalled();
  });

  it('empties the destination and the payer of an ad with a null', async () => {
    const empty = { destinationUrl: null, payerName: null };
    await call('patch', `/creatives/${TEST_UUID}`, empty).expect(200);
    expect(ads.update).toHaveBeenCalledWith(TEST_USER, TEST_UUID, empty);
  });
});
