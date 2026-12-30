import { describe, expect, it, vi } from 'vitest';

const mockConnect = vi.fn().mockResolvedValue(undefined);
const mockDisconnect = vi.fn().mockResolvedValue(undefined);

vi.mock('@prisma/client', () => {
  return {
    PrismaClient: class MockPrismaClient {
      constructor(public options: any) {}
      $connect = mockConnect;
      $disconnect = mockDisconnect;
    },
  };
});

vi.mock('@prisma/adapter-pg', () => {
  return {
    PrismaPg: class MockPrismaPg {
      constructor(public pool: any) {}
    },
  };
});

vi.mock('pg', () => {
  return {
    default: {
      Pool: class MockPool {
        constructor(public opts: any) {}
      },
    },
  };
});

import {
  DATABASE_CONNECT_TIMEOUT_MS,
  POST_INTERNAL_OMIT,
  PrismaService,
  USER_SECRET_OMIT,
} from './prisma.service.js';

describe('PrismaService', () => {
  it('builds its pool with a bounded wait for a connection', () => {
    const service = new PrismaService(
      'postgresql://test:test@localhost:5432/test',
    ) as unknown as {
      options: { adapter: { pool: { opts: Record<string, unknown> } } };
    };

    expect(service.options.adapter.pool.opts).toEqual({
      connectionString: 'postgresql://test:test@localhost:5432/test',
      connectionTimeoutMillis: DATABASE_CONNECT_TIMEOUT_MS,
    });
  });

  it('instantiates adapter and manages connect/disconnect lifecycle', async () => {
    const service = new PrismaService(
      'postgresql://test:test@localhost:5432/test',
    );
    expect(service).toBeDefined();

    await service.onModuleInit();
    expect(mockConnect).toHaveBeenCalled();

    await service.onApplicationShutdown();
    expect(mockDisconnect).toHaveBeenCalled();
  });

  it('omits the old challenge and the date of birth from every User read by default', () => {
    const service = new PrismaService(
      'postgresql://test:test@localhost:5432/test',
    ) as unknown as { options: { omit: { user: Record<string, boolean> } } };

    expect(service.options.omit.user).toMatchObject(USER_SECRET_OMIT);
    expect(Object.keys(USER_SECRET_OMIT)).toEqual([
      'currentChallenge',
      'dateOfBirth',
    ]);
    expect(Object.values(USER_SECRET_OMIT).every((v) => v === true)).toBe(true);
  });

  it("leaves a post's topic out of every read, so no response carries it", () => {
    const service = new PrismaService(
      'postgresql://test:test@localhost:5432/test',
    ) as unknown as { options: { omit: { post: Record<string, boolean> } } };

    expect(service.options.omit.post).toEqual(POST_INTERNAL_OMIT);
    expect(service.options.omit.post.topic).toBe(true);
  });

  it('omits only the secret columns from a User read: the payout account column is gone', () => {
    const service = new PrismaService(
      'postgresql://test:test@localhost:5432/test',
    ) as unknown as { options: { omit: { user: Record<string, boolean> } } };

    expect(service.options.omit.user).toEqual(USER_SECRET_OMIT);
    expect(service.options.omit.user).not.toHaveProperty(
      'stripeConnectAccountId',
    );
  });
});
