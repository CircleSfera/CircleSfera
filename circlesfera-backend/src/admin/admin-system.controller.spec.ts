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
import type { CurrentAdminData } from '../auth/decorators/current-admin.decorator.js';
import { AdminGuard } from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import {
  ADMIN_BEARER,
  BEARER,
  createControllerApp,
  TEST_ADMIN,
} from '../common/testing/http-controller.js';
import { AdminService } from './admin.service.js';
import { AdminSystemController } from './admin-system.controller.js';

describe('AdminSystemController', () => {
  let app: INestApplication;

  const mockService = {
    getStats: vi.fn(),
    getSystemHealth: vi.fn(),
    getFirewallRules: vi.fn(),
    createFirewallRule: vi.fn(),
    updateFirewallRule: vi.fn(),
    deleteFirewallRule: vi.fn(),
    getSystemSettings: vi.fn(),
    updateSystemSettings: vi.fn(),
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [AdminSystemController],
      providers: [{ provide: AdminService, useValue: mockService }],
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

  it('rejects stats without credentials', async () => {
    await request(app.getHttpServer()).get('/api/v1/admin/stats').expect(401);

    expect(mockService.getStats).not.toHaveBeenCalled();
  });

  it('rejects stats with a user session', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/admin/stats')
      .set(BEARER)
      .expect(401);

    expect(mockService.getStats).not.toHaveBeenCalled();
  });

  it('reads stats, health and settings without an actor', async () => {
    mockService.getStats.mockResolvedValue({});
    mockService.getSystemHealth.mockResolvedValue({});
    mockService.getSystemSettings.mockResolvedValue([]);

    await request(app.getHttpServer())
      .get('/api/v1/admin/stats')
      .set(ADMIN_BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/admin/health')
      .set(ADMIN_BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/admin/settings')
      .set(ADMIN_BEARER)
      .expect(200);

    expect(mockService.getStats).toHaveBeenCalledWith();
    expect(mockService.getSystemHealth).toHaveBeenCalledWith();
    expect(mockService.getSystemSettings).toHaveBeenCalledWith();
  });

  it('lists firewall rules and mutates them as adminId', async () => {
    const createBody = { keyword: 'spam', action: 'BLOCK', isActive: true };
    const updateBody = { isActive: false };
    mockService.getFirewallRules.mockResolvedValue({ data: [] });
    mockService.createFirewallRule.mockResolvedValue({ id: 'rule-1' });
    mockService.updateFirewallRule.mockResolvedValue({ id: 'rule-1' });
    mockService.deleteFirewallRule.mockResolvedValue({ ok: true });

    await request(app.getHttpServer())
      .get('/api/v1/admin/firewall/rules')
      .query({ search: 'spam' })
      .set(ADMIN_BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/admin/firewall/rules')
      .set(ADMIN_BEARER)
      .send(createBody)
      .expect(201);
    await request(app.getHttpServer())
      .patch('/api/v1/admin/firewall/rules/rule-1')
      .set(ADMIN_BEARER)
      .send(updateBody)
      .expect(200);
    await request(app.getHttpServer())
      .delete('/api/v1/admin/firewall/rules/rule-1')
      .set(ADMIN_BEARER)
      .expect(200);

    expect(mockService.getFirewallRules).toHaveBeenCalledWith(1, 10, 'spam');
    expect(mockService.createFirewallRule).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      createBody,
    );
    expect(mockService.updateFirewallRule).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      'rule-1',
      updateBody,
    );
    expect(mockService.deleteFirewallRule).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      'rule-1',
    );
  });

  it('trims the phrase of a new rule', async () => {
    mockService.createFirewallRule.mockResolvedValue({ id: 'rule-1' });

    await request(app.getHttpServer())
      .post('/api/v1/admin/firewall/rules')
      .set(ADMIN_BEARER)
      .send({ keyword: '  spamcasino.com ' })
      .expect(201);

    expect(mockService.createFirewallRule).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      { keyword: 'spamcasino.com' },
    );
  });

  it.each([
    ['no phrase', { action: 'BLOCK' }],
    ['a blank phrase', { keyword: '   ' }],
    ['a phrase of one letter', { keyword: 'a' }],
    ['a phrase over 200 characters', { keyword: 'x'.repeat(201) }],
    ['a phrase that is not text', { keyword: 42 }],
    ['an action that does not exist', { keyword: 'spam', action: 'DELETE' }],
    ['a state that is not on or off', { keyword: 'spam', isActive: 'yes' }],
    ['a field that is not of a rule', { keyword: 'spam', createdBy: 'me' }],
  ])('refuses a new rule with %s', async (_name, body) => {
    await request(app.getHttpServer())
      .post('/api/v1/admin/firewall/rules')
      .set(ADMIN_BEARER)
      .send(body)
      .expect(400);

    expect(mockService.createFirewallRule).not.toHaveBeenCalled();
  });

  it.each([
    ['an action that does not exist', { action: 'DELETE' }],
    ['a state that is not on or off', { isActive: 1 }],
    ['a new phrase', { keyword: 'other' }],
  ])('refuses a change to a rule with %s', async (_name, body) => {
    await request(app.getHttpServer())
      .patch('/api/v1/admin/firewall/rules/rule-1')
      .set(ADMIN_BEARER)
      .send(body)
      .expect(400);

    expect(mockService.updateFirewallRule).not.toHaveBeenCalled();
  });

  it('updates system settings as adminId and unwraps updates', async () => {
    const updates = [{ key: 'maintenance', value: 'false' }];
    mockService.updateSystemSettings.mockResolvedValue({ ok: true });

    const res = await request(app.getHttpServer())
      .patch('/api/v1/admin/settings')
      .set(ADMIN_BEARER)
      .send({ updates })
      .expect(200);

    expect(res.body).toEqual({ ok: true });
    expect(mockService.updateSystemSettings).toHaveBeenCalledWith(
      TEST_ADMIN.adminId,
      updates,
    );
  });
});

// The limits of lives and recordings are settings: only staff with the
// system permission change them, checked by the real AdminGuard.
describe('AdminSystemController settings permission', () => {
  const service = {
    getSystemSettings: vi.fn(async () => []),
    updateSystemSettings: vi.fn(async () => ({ count: 1 })),
  };
  const staff = (permissions: string[]): CurrentAdminData => ({
    adminId: 'staff-1',
    userId: 'staff-1',
    email: 'staff@example.com',
    displayName: 'Staff',
    permissions,
    roles: ['SUPPORT'],
    stepUpVerified: true,
  });
  const appFor = (admin: CurrentAdminData) =>
    createControllerApp({
      controllers: [AdminSystemController],
      providers: [{ provide: AdminService, useValue: service }],
      guards: [{ guard: AdminJwtAuthGuard, mode: 'admin' }],
      admin,
    });
  const change = {
    updates: [{ key: 'live_streams_enabled', value: 'false' }],
  };

  let withSystem: INestApplication;
  let withoutSystem: INestApplication;

  beforeAll(async () => {
    withSystem = await appFor(staff(['system']));
    withoutSystem = await appFor(staff(['users.read', 'moderation']));
  });

  afterAll(async () => {
    await withSystem.close();
    await withoutSystem.close();
  });

  beforeEach(() => vi.clearAllMocks());

  it('lets staff with the system permission change a setting', async () => {
    await request(withSystem.getHttpServer())
      .patch('/api/v1/admin/settings')
      .set(ADMIN_BEARER)
      .send(change)
      .expect(200);
    expect(service.updateSystemSettings).toHaveBeenCalledWith(
      'staff-1',
      change.updates,
    );
  });

  it('refuses staff without it, and a session of the app', async () => {
    await request(withoutSystem.getHttpServer())
      .patch('/api/v1/admin/settings')
      .set(ADMIN_BEARER)
      .send(change)
      .expect(403);
    await request(withSystem.getHttpServer())
      .patch('/api/v1/admin/settings')
      .set(BEARER)
      .send(change)
      .expect(401);
    expect(service.updateSystemSettings).not.toHaveBeenCalled();
  });
});
