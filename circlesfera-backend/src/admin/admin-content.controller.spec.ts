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
import {
  ADMIN_STEP_UP_KEY,
  AdminGuard,
  STAFF_PERMISSIONS_KEY,
} from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import {
  ADMIN_BEARER,
  BEARER,
  createControllerApp,
  TEST_ADMIN,
  TEST_UUID,
} from '../common/testing/http-controller.js';
import { AdminContentController } from './admin-content.controller.js';
import { BulkDeleteContentUseCase } from './use-cases/content/commands/bulk-delete-content.use-case.js';
import { DeleteCommentUseCase } from './use-cases/content/commands/delete-comment.use-case.js';
import { DeletePostUseCase } from './use-cases/content/commands/delete-post.use-case.js';
import { DeleteStoryUseCase } from './use-cases/content/commands/delete-story.use-case.js';
import { EndLiveStreamUseCase } from './use-cases/content/commands/end-live-stream.use-case.js';
import { ModerateContentUseCase } from './use-cases/content/commands/moderate-content.use-case.js';
import { RemoveLiveUseCase } from './use-cases/content/commands/remove-live.use-case.js';
import { ReviewPromotionUseCase } from './use-cases/content/commands/review-promotion.use-case.js';
import { ReviewReportUseCase } from './use-cases/content/commands/review-report.use-case.js';
import { SetHashtagHiddenUseCase } from './use-cases/content/commands/set-hashtag-hidden.use-case.js';
import { WarnLiveHostUseCase } from './use-cases/content/commands/warn-live-host.use-case.js';
import { GetContentQuery } from './use-cases/content/queries/get-content.query.js';
import { GetLiveStreamsQuery } from './use-cases/content/queries/get-live-streams.query.js';
import { GetModerationQueueQuery } from './use-cases/content/queries/get-moderation-queue.query.js';
import { GetPostsQuery } from './use-cases/content/queries/get-posts.query.js';
import { GetPromotionsQuery } from './use-cases/content/queries/get-promotions.query.js';
import { GetReportsQuery } from './use-cases/content/queries/get-reports.query.js';

describe('AdminContentController', () => {
  let app: INestApplication;

  const getPosts = { execute: vi.fn() };
  const deletePost = { execute: vi.fn() };
  const getReports = { execute: vi.fn() };
  const reviewReport = {
    updateStatus: vi.fn(),
    claim: vi.fn(),
    unclaim: vi.fn(),
    reassign: vi.fn(),
    resolveWithPenalty: vi.fn(),
    bulkUpdate: vi.fn(),
  };
  const getContent = {
    exportPostsCSV: vi.fn(),
    getHashtags: vi.fn(),
    getComments: vi.fn(),
    getStories: vi.fn(),
    getTrustQueue: vi.fn(),
  };
  const deleteComment = { execute: vi.fn() };
  const bulkDelete = { posts: vi.fn(), comments: vi.fn() };
  const deleteStory = { execute: vi.fn() };
  const getPromotions = { execute: vi.fn() };
  const reviewPromotion = { execute: vi.fn() };
  const getModerationQueue = { execute: vi.fn() };
  const moderateContent = { execute: vi.fn() };
  const getLiveStreams = { execute: vi.fn() };
  const endLiveStream = { execute: vi.fn() };
  const removeLive = { execute: vi.fn() };
  const warnLiveHost = { execute: vi.fn() };
  const setHashtagHidden = { execute: vi.fn() };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [AdminContentController],
      providers: [
        { provide: GetPostsQuery, useValue: getPosts },
        { provide: DeletePostUseCase, useValue: deletePost },
        { provide: GetReportsQuery, useValue: getReports },
        { provide: ReviewReportUseCase, useValue: reviewReport },
        { provide: GetContentQuery, useValue: getContent },
        { provide: DeleteCommentUseCase, useValue: deleteComment },
        { provide: BulkDeleteContentUseCase, useValue: bulkDelete },
        { provide: DeleteStoryUseCase, useValue: deleteStory },
        { provide: GetPromotionsQuery, useValue: getPromotions },
        { provide: ReviewPromotionUseCase, useValue: reviewPromotion },
        { provide: GetModerationQueueQuery, useValue: getModerationQueue },
        { provide: ModerateContentUseCase, useValue: moderateContent },
        { provide: GetLiveStreamsQuery, useValue: getLiveStreams },
        { provide: EndLiveStreamUseCase, useValue: endLiveStream },
        { provide: RemoveLiveUseCase, useValue: removeLive },
        { provide: WarnLiveHostUseCase, useValue: warnLiveHost },
        { provide: SetHashtagHiddenUseCase, useValue: setHashtagHidden },
      ],
      guards: [
        { guard: AdminJwtAuthGuard, mode: 'admin' },
        { guard: AdminGuard, mode: 'allow' },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects posts list without credentials', async () => {
    await request(app.getHttpServer()).get('/api/v1/admin/posts').expect(401);

    expect(getPosts.execute).not.toHaveBeenCalled();
  });

  it('rejects posts list with a user session', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/admin/posts')
      .set(BEARER)
      .expect(401);

    expect(getPosts.execute).not.toHaveBeenCalled();
  });

  it('takes a live down for staff only', async () => {
    removeLive.execute.mockResolvedValue({ success: true });
    const path = '/api/v1/admin/live/live-1';
    await request(app.getHttpServer()).delete(path).set(BEARER).expect(401);
    expect(removeLive.execute).not.toHaveBeenCalled();
    await request(app.getHttpServer())
      .delete(path)
      .set(ADMIN_BEARER)
      .expect(200);
    expect(removeLive.execute).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      'live-1',
    );
  });

  it('rejects reassign with a non-whitelisted body field', async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/admin/reports/${TEST_UUID}/reassign`)
      .set(ADMIN_BEARER)
      .send({ toAdminId: TEST_UUID, extra: 'nope' })
      .expect(400);

    expect(reviewReport.reassign).not.toHaveBeenCalled();
  });

  it('lists posts with default pagination and filters', async () => {
    getPosts.execute.mockResolvedValue({ data: [] });

    await request(app.getHttpServer())
      .get('/api/v1/admin/posts')
      .set(ADMIN_BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/admin/posts')
      .query({
        page: 2,
        limit: 20,
        search: 'q',
        type: 'FRAME',
        userId: TEST_UUID,
        moderationStatus: 'HIDDEN',
      })
      .set(ADMIN_BEARER)
      .expect(200);

    expect(getPosts.execute).toHaveBeenNthCalledWith(
      1,
      1,
      10,
      undefined,
      undefined,
      undefined,
      undefined,
    );
    expect(getPosts.execute).toHaveBeenNthCalledWith(
      2,
      2,
      20,
      'q',
      'FRAME',
      TEST_UUID,
      'HIDDEN',
    );
  });

  it('exports posts CSV without an actor', async () => {
    getContent.exportPostsCSV.mockResolvedValue('id,caption\n');

    const res = await request(app.getHttpServer())
      .get('/api/v1/admin/posts/export')
      .set(ADMIN_BEARER)
      .expect(200);

    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.text).toBe('id,caption\n');
    expect(getContent.exportPostsCSV).toHaveBeenCalledWith();
  });

  it('deletes post, comment and story as adminId', async () => {
    deletePost.execute.mockResolvedValue({ ok: true });
    deleteComment.execute.mockResolvedValue({ ok: true });
    deleteStory.execute.mockResolvedValue({ ok: true });

    await request(app.getHttpServer())
      .delete('/api/v1/admin/posts/post-1')
      .set(ADMIN_BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .delete('/api/v1/admin/comments/c-1')
      .set(ADMIN_BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .delete('/api/v1/admin/stories/story-1')
      .set(ADMIN_BEARER)
      .expect(200);

    expect(deletePost.execute).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      'post-1',
    );
    expect(deleteComment.execute).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      'c-1',
    );
    expect(deleteStory.execute).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      'story-1',
    );
  });

  it('lists reports with default pagination', async () => {
    getReports.execute.mockResolvedValue({ data: [] });

    await request(app.getHttpServer())
      .get('/api/v1/admin/reports')
      .set(ADMIN_BEARER)
      .expect(200);

    expect(getReports.execute).toHaveBeenCalledWith(
      1,
      10,
      undefined,
      undefined,
      undefined,
      undefined,
    );
  });

  it('reviews reports as adminId and unwraps bodies', async () => {
    reviewReport.updateStatus.mockResolvedValue({ id: 'r-1' });
    reviewReport.claim.mockResolvedValue({ id: 'r-1' });
    reviewReport.unclaim.mockResolvedValue({ id: 'r-1' });
    reviewReport.reassign.mockResolvedValue({ id: 'r-1' });
    reviewReport.resolveWithPenalty.mockResolvedValue({ id: 'r-1' });
    reviewReport.bulkUpdate.mockResolvedValue({ count: 2 });

    await request(app.getHttpServer())
      .patch('/api/v1/admin/reports/r-1')
      .set(ADMIN_BEARER)
      .send({ status: 'REVIEWING', internalNotes: 'note' })
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/admin/reports/r-1/claim')
      .set(ADMIN_BEARER)
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/v1/admin/reports/r-1/unclaim')
      .set(ADMIN_BEARER)
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/v1/admin/reports/r-1/reassign')
      .set(ADMIN_BEARER)
      .send({ toAdminId: TEST_UUID })
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/v1/admin/reports/r-1/resolve-penalty')
      .set(ADMIN_BEARER)
      .send({ action: 'STRIKE' })
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/v1/admin/reports/bulk')
      .set(ADMIN_BEARER)
      .send({ ids: ['r-1', 'r-2'], status: 'RESOLVED' })
      .expect(201);
    await request(app.getHttpServer())
      .post('/api/v1/admin/reports/bulk')
      .set(ADMIN_BEARER)
      .send({ status: 'REJECTED' })
      .expect(201);

    expect(reviewReport.updateStatus).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      'r-1',
      'REVIEWING',
      'note',
    );
    expect(reviewReport.claim).toHaveBeenCalledWith(TEST_ADMIN.adminId, 'r-1');
    expect(reviewReport.unclaim).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      'r-1',
    );
    expect(reviewReport.reassign).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      'r-1',
      TEST_UUID,
    );
    expect(reviewReport.resolveWithPenalty).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      'r-1',
      'STRIKE',
    );
    expect(reviewReport.bulkUpdate).toHaveBeenNthCalledWith(
      1,
      TEST_ADMIN.adminId,
      ['r-1', 'r-2'],
      'RESOLVED',
    );
    expect(reviewReport.bulkUpdate).toHaveBeenNthCalledWith(
      2,
      TEST_ADMIN.adminId,
      [],
      'REJECTED',
    );
  });

  it('hides a hashtag and shows it again as the staff member, and lists the hidden ones', async () => {
    getContent.getHashtags.mockResolvedValue({ data: [] });
    setHashtagHidden.execute.mockResolvedValue({ id: 'h-1', isHidden: true });

    await request(app.getHttpServer())
      .patch('/api/v1/admin/hashtags/h-1')
      .set(ADMIN_BEARER)
      .send({ hidden: true })
      .expect(200);
    await request(app.getHttpServer())
      .patch('/api/v1/admin/hashtags/h-1')
      .set(ADMIN_BEARER)
      .send({ hidden: false })
      .expect(200);
    // Neither a word for yes nor a missing answer is taken.
    await request(app.getHttpServer())
      .patch('/api/v1/admin/hashtags/h-1')
      .set(ADMIN_BEARER)
      .send({ hidden: 'yes' })
      .expect(400);
    await request(app.getHttpServer())
      .patch('/api/v1/admin/hashtags/h-1')
      .set(ADMIN_BEARER)
      .send({})
      .expect(400);
    await request(app.getHttpServer())
      .patch('/api/v1/admin/hashtags/h-1')
      .send({ hidden: true })
      .expect(401);
    await request(app.getHttpServer())
      .get('/api/v1/admin/hashtags')
      .query({ status: 'hidden', search: 'spa' })
      .set(ADMIN_BEARER)
      .expect(200);

    expect(setHashtagHidden.execute.mock.calls).toEqual([
      [expect.any(String), 'h-1', true],
      [expect.any(String), 'h-1', false],
    ]);
    expect(getContent.getHashtags).toHaveBeenCalledWith(1, 10, 'spa', true);
  });

  it('lists hashtags, comments and stories without an actor', async () => {
    getContent.getHashtags.mockResolvedValue({ data: [] });
    getContent.getComments.mockResolvedValue({ data: [] });
    getContent.getStories.mockResolvedValue({ data: [] });

    await request(app.getHttpServer())
      .get('/api/v1/admin/hashtags')
      .set(ADMIN_BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/admin/comments')
      .query({
        page: 3,
        limit: 5,
        search: 'hi',
        userId: TEST_UUID,
        moderationStatus: 'VISIBLE',
      })
      .set(ADMIN_BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/admin/stories')
      .query({
        expired: 'true',
        userId: TEST_UUID,
        moderationStatus: 'HIDDEN',
        search: 'ana',
      })
      .set(ADMIN_BEARER)
      .expect(200);

    expect(getContent.getHashtags).toHaveBeenCalledWith(
      1,
      10,
      undefined,
      false,
    );
    expect(getContent.getComments).toHaveBeenCalledWith(
      3,
      5,
      'hi',
      TEST_UUID,
      'VISIBLE',
    );
    expect(getContent.getStories).toHaveBeenCalledWith(1, 10, {
      moderationStatus: 'HIDDEN',
      expired: 'true',
      userId: TEST_UUID,
      search: 'ana',
    });
  });

  it('lists and reviews promotions as adminId', async () => {
    getPromotions.execute.mockResolvedValue({ data: [] });
    reviewPromotion.execute.mockResolvedValue({ id: 'promo-1' });

    await request(app.getHttpServer())
      .get('/api/v1/admin/promotions')
      .query({ status: 'ACTIVE', search: 'ad' })
      .set(ADMIN_BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .patch('/api/v1/admin/promotions/promo-1')
      .set(ADMIN_BEARER)
      .send({
        status: 'REJECTED',
        rule: 'MISLEADING',
        reason: '  Misleading claims ',
      })
      .expect(200);

    expect(getPromotions.execute).toHaveBeenCalledWith(1, 10, 'ACTIVE', 'ad');
    expect(reviewPromotion.execute).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      'promo-1',
      { rule: 'MISLEADING', reason: 'Misleading claims' },
    );
  });

  const REJECTION = {
    status: 'REJECTED',
    rule: 'MISLEADING',
    reason: 'There is no such discount',
  };
  it.each([
    ['no reason', { ...REJECTION, reason: undefined }],
    ['an empty reason', { ...REJECTION, reason: '' }],
    ['a reason too short', { ...REJECTION, reason: 'Bad' }],
    ['a reason of spaces only', { ...REJECTION, reason: ' '.repeat(20) }],
    ['a reason too long', { ...REJECTION, reason: 'x'.repeat(501) }],
    ['a reason that is not text', { ...REJECTION, reason: 42 }],
    ['no rule', { ...REJECTION, rule: undefined }],
    ['a rule that is not one', { ...REJECTION, rule: 'UGLY' }],
    [
      'the rule on who pays, which a promotion has not',
      { ...REJECTION, rule: 'PAYER' },
    ],
    ['a status staff do not set', { ...REJECTION, status: 'PAUSED' }],
    ['no status', { ...REJECTION, status: undefined }],
    ['an approval: it is shown once paid', { ...REJECTION, status: 'ACTIVE' }],
  ])('refuses a promotion review with %s', async (_what, body) => {
    reviewPromotion.execute.mockClear();

    await request(app.getHttpServer())
      .patch('/api/v1/admin/promotions/promo-1')
      .set(ADMIN_BEARER)
      .send(body)
      .expect(400);

    expect(reviewPromotion.execute).not.toHaveBeenCalled();
  });

  it('lists the moderation queue and updates status as adminId', async () => {
    getModerationQueue.execute.mockResolvedValue({ data: [] });
    moderateContent.execute.mockResolvedValue({ id: 'post-1' });

    await request(app.getHttpServer())
      .get('/api/v1/admin/moderation/queue')
      .query({ type: 'POST', search: 'q' })
      .set(ADMIN_BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .patch('/api/v1/admin/moderation/POST/post-1')
      .set(ADMIN_BEARER)
      .send({ status: 'HIDDEN', note: 'nsfw' })
      .expect(200);

    expect(getModerationQueue.execute).toHaveBeenCalledWith(1, 10, 'POST', 'q');
    expect(moderateContent.execute).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      'POST',
      'post-1',
      'HIDDEN',
      'nsfw',
    );
  });

  it('warns the host of a broadcast with the reason trimmed, as adminId', async () => {
    warnLiveHost.execute.mockResolvedValue({ success: true });

    await request(app.getHttpServer())
      .post('/api/v1/admin/live/live-1/warn')
      .set(ADMIN_BEARER)
      .send({ reason: '  Showing a phone number on screen ' })
      .expect(201);

    expect(warnLiveHost.execute).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      'live-1',
      'Showing a phone number on screen',
    );
  });

  it.each([
    ['no reason', {}],
    ['a blank reason', { reason: '   ' }],
    ['a reason of two letters', { reason: 'no' }],
    ['a reason over 500 characters', { reason: 'x'.repeat(501) }],
    ['a reason that is not text', { reason: 42 }],
  ])('refuses a warning to a host with %s', async (_name, body) => {
    await request(app.getHttpServer())
      .post('/api/v1/admin/live/live-1/warn')
      .set(ADMIN_BEARER)
      .send(body)
      .expect(400);

    expect(warnLiveHost.execute).not.toHaveBeenCalled();
  });

  it('refuses a warning to a host without credentials', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/admin/live/live-1/warn')
      .send({ reason: 'Showing a phone number' })
      .expect(401);

    expect(warnLiveHost.execute).not.toHaveBeenCalled();
  });

  it.each([
    ['posts', 'posts'],
    ['comments', 'comments'],
  ] as const)('deletes several %s at once as adminId', async (path, kind) => {
    bulkDelete[kind].mockResolvedValue({ deleted: 2, failed: 0 });

    const res = await request(app.getHttpServer())
      .post(`/api/v1/admin/${path}/bulk-delete`)
      .set(ADMIN_BEARER)
      .send({ ids: ['a', 'b'] })
      .expect(201);

    expect(res.body).toEqual({ deleted: 2, failed: 0 });
    expect(bulkDelete[kind]).toHaveBeenCalledWith(TEST_ADMIN.adminId, [
      'a',
      'b',
    ]);
  });

  it.each([
    ['no list', {}],
    ['an empty list', { ids: [] }],
    ['more than 50', { ids: Array.from({ length: 51 }, (_, i) => `id-${i}`) }],
    ['the same item twice', { ids: ['a', 'a'] }],
    ['an item with no name', { ids: ['a', ''] }],
    ['something that is not a list', { ids: 'a' }],
    ['a field that is not of the request', { ids: ['a'], reason: 'spam' }],
  ])('refuses to delete several posts with %s', async (_name, body) => {
    await request(app.getHttpServer())
      .post('/api/v1/admin/posts/bulk-delete')
      .set(ADMIN_BEARER)
      .send(body)
      .expect(400);

    expect(bulkDelete.posts).not.toHaveBeenCalled();
  });

  it('marks both bulk deletions as needing the second confirmation, with the content permission', () => {
    for (const route of ['bulkDeletePosts', 'bulkDeleteComments'] as const) {
      const handler = AdminContentController.prototype[route];
      expect(Reflect.getMetadata(ADMIN_STEP_UP_KEY, handler)).toBe(true);
      expect(Reflect.getMetadata(STAFF_PERMISSIONS_KEY, handler)).toEqual([
        'content',
      ]);
    }
  });

  it('deletes nothing in bulk without credentials', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/admin/posts/bulk-delete')
      .send({ ids: ['a'] })
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/admin/comments/bulk-delete')
      .send({ ids: ['a'] })
      .expect(401);

    expect(bulkDelete.posts).not.toHaveBeenCalled();
    expect(bulkDelete.comments).not.toHaveBeenCalled();
  });

  it('reads the trust queue and live list; ends a stream as adminId', async () => {
    getContent.getTrustQueue.mockResolvedValue([]);
    getLiveStreams.execute.mockResolvedValue({ data: [] });
    endLiveStream.execute.mockResolvedValue({ ok: true });

    await request(app.getHttpServer())
      .get('/api/v1/admin/trust/queue')
      .set(ADMIN_BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/admin/live')
      .query({ status: 'LIVE', userId: TEST_UUID })
      .set(ADMIN_BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/admin/live/live-1/end')
      .set(ADMIN_BEARER)
      .expect(201);

    expect(getContent.getTrustQueue).toHaveBeenCalledWith();
    expect(getLiveStreams.execute).toHaveBeenCalledWith(
      1,
      10,
      'LIVE',
      TEST_UUID,
    );
    expect(endLiveStream.execute).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      'live-1',
    );
  });
});
