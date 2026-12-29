import type { INestApplication } from '@nestjs/common';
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
import { AnalyticsService } from '../analytics/analytics.service.js';
import { CreatorAccountGuard } from '../auth/guards/creator-account.guard.js';
import { ElitePlanGuard } from '../auth/guards/elite-plan.guard.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import {
  BEARER,
  createControllerApp,
  TEST_USER,
} from '../common/testing/http-controller.js';
import { SYSTEM_SETTING_KEYS } from '../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { CreatorController } from './creator.controller.js';
import { ExportAnalyticsCsvUseCase } from './use-cases/analytics/commands/export-analytics-csv.use-case.js';
import { GetAudienceRetentionQuery } from './use-cases/analytics/queries/get-audience-retention.query.js';
import { GetCreatorStatsQuery } from './use-cases/analytics/queries/get-creator-stats.query.js';
import { GetTopContentQuery } from './use-cases/analytics/queries/get-top-content.query.js';
import { GetCreatorPostsQuery } from './use-cases/content/queries/get-creator-posts.query.js';
import { GetCreatorStoriesQuery } from './use-cases/content/queries/get-creator-stories.query.js';
import { CreatePromotionUseCase } from './use-cases/promotions/commands/create-promotion.use-case.js';
import { ManagePromotionUseCase } from './use-cases/promotions/commands/manage-promotion.use-case.js';
import { RecordPromotionInteractionUseCase } from './use-cases/promotions/commands/record-promotion-interaction.use-case.js';
import { EstimatePromotionReachQuery } from './use-cases/promotions/queries/estimate-promotion-reach.query.js';
import { GetPromotionsQuery } from './use-cases/promotions/queries/get-promotions.query.js';

// The key under which @UseGuards stores a handler's guards.
const NEST_GUARDS_METADATA = '__guards__';

const settings = { isEnabled: vi.fn() };

describe('CreatorController', () => {
  let app: INestApplication;

  const mockAnalyticsService = {
    getCreatorDashboard: vi.fn(),
  };
  const mockGetCreatorStatsQ = { execute: vi.fn() };
  const mockGetAudienceRetentionQ = { execute: vi.fn() };
  const mockGetTopContentQ = { execute: vi.fn() };
  const mockExportAnalyticsCsvUC = { execute: vi.fn() };
  const mockGetCreatorPostsQ = { execute: vi.fn() };
  const mockGetCreatorStoriesQ = { execute: vi.fn() };
  const mockGetPromotionsQ = { execute: vi.fn(), state: vi.fn() };
  const mockEstimatePromotionReachQ = { execute: vi.fn() };
  const mockCreatePromotionUC = { execute: vi.fn() };
  const mockManagePromotionUC = {
    cancelPromotion: vi.fn(),
    pausePromotion: vi.fn(),
    resumePromotion: vi.fn(),
    updatePromotion: vi.fn(),
  };
  const mockRecordPromotionInteractionUC = {
    recordView: vi.fn(),
    recordClick: vi.fn(),
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [CreatorController],
      providers: [
        { provide: AnalyticsService, useValue: mockAnalyticsService },
        { provide: GetCreatorStatsQuery, useValue: mockGetCreatorStatsQ },
        {
          provide: GetAudienceRetentionQuery,
          useValue: mockGetAudienceRetentionQ,
        },
        { provide: GetTopContentQuery, useValue: mockGetTopContentQ },
        {
          provide: ExportAnalyticsCsvUseCase,
          useValue: mockExportAnalyticsCsvUC,
        },
        { provide: GetCreatorPostsQuery, useValue: mockGetCreatorPostsQ },
        { provide: GetCreatorStoriesQuery, useValue: mockGetCreatorStoriesQ },
        { provide: GetPromotionsQuery, useValue: mockGetPromotionsQ },
        {
          provide: EstimatePromotionReachQuery,
          useValue: mockEstimatePromotionReachQ,
        },
        { provide: CreatePromotionUseCase, useValue: mockCreatePromotionUC },
        { provide: ManagePromotionUseCase, useValue: mockManagePromotionUC },
        {
          provide: SystemSettingsService,
          useValue: settings,
        },
        {
          provide: RecordPromotionInteractionUseCase,
          useValue: mockRecordPromotionInteractionUC,
        },
      ],
      guards: [
        { guard: JwtAuthGuard, mode: 'session' },
        { guard: CreatorAccountGuard, mode: 'allow' },
        { guard: ElitePlanGuard, mode: 'allow' },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects stats without a session', async () => {
    await request(app.getHttpServer()).get('/api/v1/creator/stats').expect(401);

    expect(mockGetCreatorStatsQ.execute).not.toHaveBeenCalled();
  });

  it('reads stats as the session profileId', async () => {
    const stats = { followers: 100 };
    mockGetCreatorStatsQ.execute.mockResolvedValue(stats);

    const res = await request(app.getHttpServer())
      .get('/api/v1/creator/stats')
      .set(BEARER)
      .expect(200);

    expect(res.body).toEqual(stats);
    expect(mockGetCreatorStatsQ.execute).toHaveBeenCalledWith(
      TEST_USER.profileId,
    );
  });

  it('returns daily metrics from analytics dashboard', async () => {
    const dailyMetrics = [{ date: '2026-01-01', views: 10 }];
    mockAnalyticsService.getCreatorDashboard.mockResolvedValue({
      charts: { dailyMetrics },
    });

    const res = await request(app.getHttpServer())
      .get('/api/v1/creator/activity-chart')
      .set(BEARER)
      .expect(200);

    expect(res.body).toEqual(dailyMetrics);
    expect(mockAnalyticsService.getCreatorDashboard).toHaveBeenCalledWith(
      TEST_USER.profileId,
      14,
    );
  });

  it('lists posts with parsed pagination defaults', async () => {
    mockGetCreatorPostsQ.execute.mockResolvedValue({ items: [] });

    await request(app.getHttpServer())
      .get('/api/v1/creator/posts')
      .set(BEARER)
      .expect(200);

    expect(mockGetCreatorPostsQ.execute).toHaveBeenCalledWith(
      TEST_USER.profileId,
      1,
      10,
      undefined,
    );
  });

  it('passes page, limit and type when provided', async () => {
    mockGetCreatorPostsQ.execute.mockResolvedValue({ items: [] });

    await request(app.getHttpServer())
      .get('/api/v1/creator/posts')
      .query({ page: 2, limit: 20, type: 'FRAME' })
      .set(BEARER)
      .expect(200);

    expect(mockGetCreatorPostsQ.execute).toHaveBeenCalledWith(
      TEST_USER.profileId,
      2,
      20,
      'FRAME',
    );
  });

  it('rejects a promotion when required fields are missing', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/creator/promotions')
      .set(BEARER)
      .send({
        withdrawalConsent: true,
        targetType: 'POST',
        targetId: 'post-1',
        durationDays: 7,
      })
      .expect(400);

    expect(mockCreatePromotionUC.execute).not.toHaveBeenCalled();
  });

  it('creates a promotion as the session userId', async () => {
    mockCreatePromotionUC.execute.mockResolvedValue({ id: 'promo-1' });

    const res = await request(app.getHttpServer())
      .post('/api/v1/creator/promotions')
      .set(BEARER)
      .send({
        withdrawalConsent: true,
        targetType: 'POST',
        targetId: 'post-1',
        dailyBudget: 5,
        durationDays: 7,
      })
      .expect(201);

    expect(res.body).toEqual({ id: 'promo-1' });
    // The kind arrives in lower case, the way the ownership check reads it.
    expect(mockCreatePromotionUC.execute).toHaveBeenCalledWith(
      TEST_USER.userId,
      'post',
      'post-1',
      7,
      5,
      undefined,
      undefined,
      // An app from before it could be chosen: every language.
      undefined,
    );
  });

  it.each([
    ['the days of a post for a story', { targetType: 'story' }],
    ['3 days for a story', { targetType: 'STORY', durationDays: 3 }],
    ['a day for a post', { durationDays: 1 }],
    ['2 days for a frame', { targetType: 'frame', durationDays: 2 }],
    ['days as text', { targetType: 'story', durationDays: '1' }],
    ['a Profile, which no feed shows as promoted', { targetType: 'profile' }],
    ['a whole budget, which the server works out', { budget: 35 }],
    ['no budget per day', { dailyBudget: undefined }],
    ['a budget per day off the choices', { dailyBudget: 7 }],
    ['a budget per day above the choices', { dailyBudget: 51 }],
    ['a budget per day under the choices', { dailyBudget: 4 }],
    ['a length off the choices', { durationDays: 5 }],
    ['more days than a promotion may last', { durationDays: 31 }],
    ['no days', { durationDays: 0 }],
    ['a part of a day', { durationDays: 1.5 }],
    ['a currency other than the euro', { currency: 'USD' }],
    ['a field the route does not know', { unitAmount: 1 }],
    ['an objective, which is no longer asked', { objective: 'REACH' }],
    ['interests, which are no longer asked', { interests: 'music' }],
    ['countries as free text', { countries: 'Spain, France' }],
    ['a country off the closed list', { countries: ['ES', 'XY'] }],
    ['a country twice', { countries: ['ES', 'es'] }],
    ['no language', { languages: [] }],
    ['a null where there are languages', { languages: null }],
    ['a language the app is not in', { languages: ['fr'] }],
  ])('refuses a promotion with %s', async (_what, change) => {
    mockCreatePromotionUC.execute.mockClear();

    await request(app.getHttpServer())
      .post('/api/v1/creator/promotions')
      .set(BEARER)
      .send({
        withdrawalConsent: true,
        targetType: 'post',
        targetId: 'post-1',
        dailyBudget: 5,
        durationDays: 7,
        ...change,
      })
      .expect(400);

    expect(mockCreatePromotionUC.execute).not.toHaveBeenCalled();
  });

  it.each([
    [5, 3],
    [10, 7],
    [25, 14],
    [50, 30],
  ])('takes €%i a day for %i days', async (dailyBudget, durationDays) => {
    mockCreatePromotionUC.execute.mockClear();
    mockCreatePromotionUC.execute.mockResolvedValue({ id: 'promo-2' });

    await request(app.getHttpServer())
      .post('/api/v1/creator/promotions')
      .set(BEARER)
      .send({
        withdrawalConsent: true,
        targetType: 'frame',
        targetId: 'post-1',
        dailyBudget,
        durationDays,
        currency: 'eur',
      })
      .expect(201);

    expect(mockCreatePromotionUC.execute).toHaveBeenCalledWith(
      TEST_USER.userId,
      'frame',
      'post-1',
      durationDays,
      dailyBudget,
      'EUR',
      undefined,
      undefined,
    );
  });

  it.each([1, 2])('takes a story for %i days', async (durationDays) => {
    mockCreatePromotionUC.execute.mockResolvedValue({ id: 'promo-4' });

    await request(app.getHttpServer())
      .post('/api/v1/creator/promotions')
      .set(BEARER)
      .send({
        withdrawalConsent: true,
        targetType: 'STORY',
        targetId: 'story-1',
        dailyBudget: 5,
        durationDays,
      })
      .expect(201);

    expect(mockCreatePromotionUC.execute).toHaveBeenCalledWith(
      TEST_USER.userId,
      'story',
      'story-1',
      durationDays,
      5,
      undefined,
      undefined,
      undefined,
    );
  });

  it('takes the countries of the closed list, whatever their case', async () => {
    mockCreatePromotionUC.execute.mockClear();
    mockCreatePromotionUC.execute.mockResolvedValue({ id: 'promo-3' });

    await request(app.getHttpServer())
      .post('/api/v1/creator/promotions')
      .set(BEARER)
      .send({
        targetType: 'post',
        targetId: 'post-1',
        withdrawalConsent: true,
        dailyBudget: 5,
        durationDays: 3,
        countries: ['es', 'FR'],
        languages: ['es'],
      })
      .expect(201);

    expect(mockCreatePromotionUC.execute).toHaveBeenCalledWith(
      TEST_USER.userId,
      'post',
      'post-1',
      3,
      5,
      undefined,
      ['ES', 'FR'],
      ['es'],
    );
  });

  it.each([
    ['countries as free text', { countries: 'Spain' }],
    ['a country off the closed list', { countries: ['ZZ'] }],
    ['no language', { languages: [] }],
    ['a null where there are languages', { languages: null }],
    ['an end date that is not a date', { endDate: 'tomorrow' }],
    ['a budget per day off the choices', { dailyBudget: 7 }],
    ['an objective', { objective: 'REACH' }],
  ])('refuses an edit with %s', async (_what, body) => {
    mockManagePromotionUC.updatePromotion.mockClear();

    await request(app.getHttpServer())
      .patch('/api/v1/creator/promotions/promo-1')
      .set(BEARER)
      .send(body)
      .expect(400);

    expect(mockManagePromotionUC.updatePromotion).not.toHaveBeenCalled();
  });

  it('takes the languages an edit names', async () => {
    mockManagePromotionUC.updatePromotion.mockResolvedValue({ id: 'promo-1' });
    await request(app.getHttpServer())
      .patch('/api/v1/creator/promotions/promo-1')
      .set(BEARER)
      .send({ languages: ['en'] })
      .expect(200);
    expect(mockManagePromotionUC.updatePromotion).toHaveBeenLastCalledWith(
      TEST_USER.userId,
      'promo-1',
      expect.objectContaining({ languages: ['en'] }),
    );
  });

  it('records a promotion view as the person and the Profile of the session', async () => {
    mockRecordPromotionInteractionUC.recordView.mockResolvedValue({
      success: true,
    });

    const res = await request(app.getHttpServer())
      .post('/api/v1/creator/promotions/promo-1/view')
      .set(BEARER)
      .expect(201);

    expect(res.body).toEqual({ success: true });
    expect(mockRecordPromotionInteractionUC.recordView).toHaveBeenCalledWith(
      'promo-1',
      { userId: TEST_USER.userId, profileId: TEST_USER.profileId },
    );
  });

  it('exports the analytics CSV of the session Profile', async () => {
    mockExportAnalyticsCsvUC.execute.mockResolvedValue('Metric,Value\n');

    await request(app.getHttpServer())
      .get('/api/v1/creator/analytics/export')
      .set(BEARER)
      .expect(200);

    expect(mockExportAnalyticsCsvUC.execute).toHaveBeenCalledWith(
      TEST_USER.profileId,
      '30d',
    );
  });

  it('cancels a promotion as the session userId', async () => {
    const cancelled = { id: 'promo-1', status: 'CANCELLED' };
    mockManagePromotionUC.cancelPromotion.mockResolvedValue(cancelled);

    const res = await request(app.getHttpServer())
      .delete('/api/v1/creator/promotions/promo-1')
      .set(BEARER)
      .expect(200);

    expect(res.body).toEqual(cancelled);
    expect(mockManagePromotionUC.cancelPromotion).toHaveBeenCalledWith(
      TEST_USER.userId,
      'promo-1',
    );
  });

  it.each([
    ['delete', '', 'cancelPromotion', 200],
    ['post', '/pause', 'pausePromotion', 201],
    ['post', '/resume', 'resumePromotion', 201],
    ['patch', '', 'updatePromotion', 200],
  ] as const)(
    'answers %s %s without how staff follow its refund',
    async (method, path, name, status) => {
      mockManagePromotionUC[name].mockResolvedValue({
        id: 'promo-1',
        refundedAt: null,
        refundClaimedAt: null,
        refundAttempts: 3,
        refundSkippedAt: null,
        refundSkippedReason: 'nothing_owed',
        refundWaivedCents: 500,
      });

      const res = await request(app.getHttpServer())
        [method](`/api/v1/creator/promotions/promo-1${path}`)
        .set(BEARER)
        .send({})
        .expect(status);

      expect(res.body).toEqual({ id: 'promo-1', refundedAt: null });
    },
  );

  it('says how one the person bought stands', async () => {
    mockGetPromotionsQ.state.mockResolvedValue({ status: 'REJECTED' });
    const res = await request(app.getHttpServer())
      .get('/api/v1/creator/promotions/promo-1/state')
      .set(BEARER)
      .expect(200);
    expect(res.body).toEqual({ status: 'REJECTED' });
    expect(mockGetPromotionsQ.state).toHaveBeenCalledWith(
      TEST_USER.userId,
      'promo-1',
    );
  });

  // Creator and Business Profiles promote without a platform plan: the Account
  // Type decides, so no promotion route may carry a plan check.
  it('gives a range of the people and the exact most shows of a promotion from its budget, length and countries', async () => {
    const reach = {
      peopleRange: { from: 4200, to: 5000 },
      people: 4200,
      maxShows: 3500,
    };
    mockEstimatePromotionReachQ.execute.mockResolvedValue(reach);

    const res = await request(app.getHttpServer())
      .get('/api/v1/creator/promotions/audience')
      .query({
        dailyBudget: '5',
        durationDays: '7',
        countries: 'es,MX',
        languages: 'es,EN',
      })
      .set(BEARER)
      .expect(200);

    expect(res.body).toEqual(reach);
    expect(mockEstimatePromotionReachQ.execute).toHaveBeenCalledWith(
      5,
      7,
      ['ES', 'MX'],
      ['es', 'en'],
      { userId: 'user-1' },
    );

    // With the post, it is asked as the buyer's own.
    await request(app.getHttpServer())
      .get('/api/v1/creator/promotions/audience')
      .query({ dailyBudget: '5', durationDays: '7', postId: 'post-1' })
      .set(BEARER)
      .expect(200);
    expect(mockEstimatePromotionReachQ.execute).toHaveBeenLastCalledWith(
      5,
      7,
      undefined,
      undefined,
      { postId: 'post-1', userId: expect.any(String) },
    );

    // Or with the story, for the days a story is sold.
    await request(app.getHttpServer())
      .get('/api/v1/creator/promotions/audience')
      .query({ dailyBudget: '5', durationDays: '2', storyId: 'story-1' })
      .set(BEARER)
      .expect(200);
    expect(mockEstimatePromotionReachQ.execute).toHaveBeenLastCalledWith(
      5,
      2,
      undefined,
      undefined,
      { storyId: 'story-1', userId: expect.any(String) },
    );
  });

  it.each([
    { dailyBudget: '6', durationDays: '7' },
    { dailyBudget: '5', durationDays: '8' },
    { dailyBudget: '5', durationDays: '7', countries: 'ZZ' },
    { dailyBudget: '5', durationDays: '7', languages: 'fr' },
    { dailyBudget: '5', durationDays: '7', storyId: 'story-1' },
    { dailyBudget: '5', durationDays: '1', postId: 'post-1' },
    { dailyBudget: '5', durationDays: '1' },
    { dailyBudget: '5', durationDays: '1', storyId: 's-1', postId: 'p-1' },
    { dailyBudget: '5', durationDays: '1', storyId: '' },
  ])('refuses an estimate with a choice not on sale: %o', async (query) => {
    mockEstimatePromotionReachQ.execute.mockClear();
    await request(app.getHttpServer())
      .get('/api/v1/creator/promotions/audience')
      .query(query)
      .set(BEARER)
      .expect(400);
    expect(mockEstimatePromotionReachQ.execute).not.toHaveBeenCalled();
  });

  it.each([
    'getPromotions',
    'estimatePromotionReach',
    'createPromotion',
    'updatePromotion',
    'cancelPromotion',
    'pausePromotion',
    'resumePromotion',
  ] as const)('%s requires no platform plan', (handler) => {
    const method = CreatorController.prototype[handler];
    const guards: unknown[] =
      Reflect.getMetadata(NEST_GUARDS_METADATA, method) ?? [];

    expect(guards).not.toContain(ElitePlanGuard);
    expect(guards).toContain(CreatorAccountGuard);
  });

  it('refuses a promotion without the withdrawal consent', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/creator/promotions')
      .set(BEARER)
      .send({
        targetType: 'POST',
        targetId: 'post-1',
        budget: 35,
        durationDays: 7,
      })
      .expect(400);

    expect(mockCreatePromotionUC.execute).not.toHaveBeenCalled();
  });

  it('says whether promotions are on sale', async () => {
    settings.isEnabled.mockResolvedValueOnce(false);
    await expect(
      app.get(CreatorController).promotionsOnSale(),
    ).resolves.toEqual({
      onSale: false,
    });
    settings.isEnabled.mockResolvedValueOnce(true);
    await expect(
      app.get(CreatorController).promotionsOnSale(),
    ).resolves.toEqual({
      onSale: true,
    });
    expect(settings.isEnabled).toHaveBeenCalledWith(
      SYSTEM_SETTING_KEYS.PROMOTIONS_ON_SALE,
    );
  });
});
