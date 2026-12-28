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
  AdminGuard,
  STAFF_PERMISSIONS_KEY,
} from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import {
  ADMIN_BEARER,
  createControllerApp,
  TEST_ADMIN,
  TEST_UUID,
} from '../common/testing/http-controller.js';
import { AdminCompanyVerificationController } from './admin-company-verification.controller.js';
import { CompanyVerificationReviewService } from './company-verification-review.service.js';
import { KeptCompanyService } from './kept-company.service.js';

describe('AdminCompanyVerificationController', () => {
  let app: INestApplication;
  const review = {
    queue: vi.fn(),
    document: vi.fn(),
    decide: vi.fn(),
    identityName: vi.fn(),
    number: vi.fn(),
  };
  const kept = { search: vi.fn(), number: vi.fn(), document: vi.fn() };
  const DOC = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [AdminCompanyVerificationController],
      providers: [
        { provide: CompanyVerificationReviewService, useValue: review },
        { provide: KeptCompanyService, useValue: kept },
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
    review.queue.mockResolvedValue({ items: [], total: 0 });
    review.decide.mockResolvedValue({ id: TEST_UUID });
    review.document.mockResolvedValue({
      fileName: 'CIF Acme.pdf',
      contentType: 'application/pdf',
      content: Buffer.from('%PDF-1.7'),
    });
  });

  it('is for staff with the company-verification permission only', () => {
    expect(
      Reflect.getMetadata(
        STAFF_PERMISSIONS_KEY,
        AdminCompanyVerificationController,
      ),
    ).toEqual(['company_verification']);
  });

  it('needs a staff session', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/admin/company-verifications')
      .expect(401);
    expect(review.queue).not.toHaveBeenCalled();
  });

  it('lists the queue, and has no way to read one application apart from it', async () => {
    const server = app.getHttpServer();
    await request(server)
      .get('/api/v1/admin/company-verifications')
      .set(ADMIN_BEARER)
      .expect(200, { items: [], total: 0 });
    // It would give the number of a decided one with no reason.
    await request(server)
      .get(`/api/v1/admin/company-verifications/${TEST_UUID}`)
      .set(ADMIN_BEARER)
      .expect(404);
  });

  it('serves a document never cached, never sniffed and never run, for the member of staff who opens it', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/admin/company-verifications/${TEST_UUID}/documents/${DOC}`)
      .set(ADMIN_BEARER)
      .expect(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(res.headers['content-disposition']).toBe(
      'inline; filename="CIF%20Acme.pdf"',
    );
    expect(review.document).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      TEST_UUID,
      DOC,
    );
  });

  it('gives the verified name of a sole trader, never cached', async () => {
    review.identityName.mockResolvedValue({
      name: { firstName: 'Ana', lastName: 'Ruiz' },
    });
    const res = await request(app.getHttpServer())
      .get(`/api/v1/admin/company-verifications/${TEST_UUID}/identity-name`)
      .set(ADMIN_BEARER)
      .expect(200);
    expect(res.body).toEqual({ name: { firstName: 'Ana', lastName: 'Ruiz' } });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(review.identityName).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      TEST_UUID,
    );
  });

  it('gives a masked number, VAT or registration, in full to the member of staff who asks, never cached', async () => {
    review.number.mockResolvedValue({
      taxId: null,
      registrationNumber: 'ABCPE1234F',
    });
    const server = app.getHttpServer();
    const res = await request(server)
      .get(`/api/v1/admin/company-verifications/${TEST_UUID}/number`)
      .set(ADMIN_BEARER)
      .expect(200);
    expect(res.body).toEqual({ taxId: null, registrationNumber: 'ABCPE1234F' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(review.number).toHaveBeenCalledWith(TEST_ADMIN.adminId, TEST_UUID);
    await request(server)
      .get(`/api/v1/admin/company-verifications/${TEST_UUID}/number`)
      .expect(401);
    await request(server)
      .get('/api/v1/admin/company-verifications/nope/number')
      .set(ADMIN_BEARER)
      .expect(400);
    expect(review.number).toHaveBeenCalledTimes(1);
  });

  it('looks for a kept verification with at least three characters, sent in the body', async () => {
    const url = '/api/v1/admin/company-verifications/kept/search';
    kept.search.mockResolvedValue({ items: [], more: false });
    const server = app.getHttpServer();
    const res = await request(server)
      .post(url)
      .set(ADMIN_BEARER)
      .send({ text: ' acme ' })
      .expect(200, { items: [], more: false });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(kept.search).toHaveBeenCalledWith('acme', undefined);
    // Those that follow the last one seen.
    await request(server)
      .post(url)
      .set(ADMIN_BEARER)
      .send({ text: 'acme', after: TEST_UUID })
      .expect(200);
    expect(kept.search).toHaveBeenLastCalledWith('acme', TEST_UUID);
    await request(server)
      .post(url)
      .set(ADMIN_BEARER)
      .send({ text: 'acme', after: 'app-1' })
      .expect(400);
    await request(server)
      .post(url)
      .set(ADMIN_BEARER)
      .send({ text: ' ac ' })
      .expect(400);
    await request(server).post(url).send({ text: 'acme' }).expect(401);
    expect(kept.search).toHaveBeenCalledTimes(2);
  });

  it('opens the number or a document of a kept one only with a known reason', async () => {
    const base = `/api/v1/admin/company-verifications/kept/${TEST_UUID}`;
    kept.number.mockResolvedValue({
      taxId: 'B12345674',
      registrationNumber: null,
    });
    kept.document.mockResolvedValue({
      fileName: 'CIF Acme.pdf',
      contentType: 'application/pdf',
      content: Buffer.from('%PDF-1.7'),
    });
    const server = app.getHttpServer();
    for (const path of ['number', `documents/${DOC}`]) {
      for (const body of [{}, { reason: 'CURIOSITY' }]) {
        await request(server)
          .post(`${base}/${path}`)
          .set(ADMIN_BEARER)
          .send(body)
          .expect(400);
      }
      await request(server)
        .post(`${base}/${path}`)
        .send({ reason: 'CLAIM' })
        .expect(401);
    }
    expect(kept.number).not.toHaveBeenCalled();
    expect(kept.document).not.toHaveBeenCalled();

    const number = await request(server)
      .post(`${base}/number`)
      .set(ADMIN_BEARER)
      .send({ reason: 'AUTHORITY' })
      .expect(200, { taxId: 'B12345674', registrationNumber: null });
    expect(number.headers['cache-control']).toBe('no-store');
    const file = await request(server)
      .post(`${base}/documents/${DOC}`)
      .set(ADMIN_BEARER)
      .send({ reason: 'CLAIM' })
      .expect(200);
    expect(file.headers['content-type']).toContain('application/pdf');
    expect(file.headers['cache-control']).toBe('no-store');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect(file.headers['content-security-policy']).toContain('sandbox');
    const who = [TEST_ADMIN.adminId, TEST_UUID];
    expect(kept.number).toHaveBeenCalledWith(...who, 'AUTHORITY');
    expect(kept.document).toHaveBeenCalledWith(...who, DOC, 'CLAIM');
  });

  it('takes a decision, and refuses a rejection without a known reason', async () => {
    const server = app.getHttpServer();
    await request(server)
      .post(`/api/v1/admin/company-verifications/${TEST_UUID}/decision`)
      .set(ADMIN_BEARER)
      .send({ approve: false, reason: 'DETAILS_DO_NOT_MATCH', note: ' x ' })
      .expect(200);
    expect(review.decide).toHaveBeenCalledWith(TEST_ADMIN.adminId, TEST_UUID, {
      approve: false,
      reason: 'DETAILS_DO_NOT_MATCH',
      note: 'x',
    });
    await request(server)
      .post(`/api/v1/admin/company-verifications/${TEST_UUID}/decision`)
      .set(ADMIN_BEARER)
      .send({ approve: false, reason: 'BAD' })
      .expect(400);
    await request(server)
      .post(`/api/v1/admin/company-verifications/${TEST_UUID}/decision`)
      .set(ADMIN_BEARER)
      .send({ approve: true })
      .expect(200);
    expect(review.decide).toHaveBeenCalledTimes(2);
  });
});
