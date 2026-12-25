import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AdminGuard,
  STAFF_PERMISSIONS_KEY,
} from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import {
  ADMIN_BEARER,
  createControllerApp,
} from '../common/testing/http-controller.js';
import { AdRetentionController } from './ad-retention.controller.js';
import { AdRetentionService } from './ad-retention.service.js';

describe('AdRetentionController', () => {
  let app: INestApplication;
  const retention = {
    results: vi.fn().mockResolvedValue({ difference: null }),
  };
  const path = '/api/v1/admin/experiments/retention';

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [AdRetentionController],
      providers: [{ provide: AdRetentionService, useValue: retention }],
      guards: [
        { guard: AdminJwtAuthGuard, mode: 'admin' },
        { guard: AdminGuard, mode: 'allow' },
      ],
    });
  });
  afterAll(async () => {
    await app.close();
  });

  it('is for staff who run experiments', async () => {
    expect(
      Reflect.getMetadata(STAFF_PERMISSIONS_KEY, AdRetentionController),
    ).toEqual(['experiments']);
    await request(app.getHttpServer()).get(path).expect(401);
    expect(retention.results).not.toHaveBeenCalled();
    await request(app.getHttpServer())
      .get(path)
      .set(ADMIN_BEARER)
      .expect(200, { difference: null });
  });
});
