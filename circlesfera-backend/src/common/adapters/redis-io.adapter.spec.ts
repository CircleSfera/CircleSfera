import type { INestApplicationContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const made = vi.hoisted(() => [] as FakeRedis[]);

type FakeRedis = {
  connect: ReturnType<typeof vi.fn>;
  duplicate: () => FakeRedis;
  quit: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
};

vi.mock('ioredis', () => {
  function fake(): FakeRedis {
    const client: FakeRedis = {
      connect: vi.fn().mockResolvedValue(undefined),
      duplicate: () => fake(),
      quit: vi.fn().mockResolvedValue('OK'),
      disconnect: vi.fn(),
    };
    made.push(client);
    return client;
  }
  return {
    Redis: vi.fn(function Redis() {
      return fake();
    }),
  };
});

vi.mock('@socket.io/redis-adapter', () => ({
  createAdapter: vi.fn(() => () => ({})),
}));

const { RedisIoAdapter } = await import('./redis-io.adapter.js');

const config = {
  get: (key: string) =>
    ({ REDIS_HOST: 'localhost', REDIS_PORT: 6379 })[key] as never,
} as unknown as ConfigService;

describe('RedisIoAdapter', () => {
  beforeEach(() => {
    made.length = 0;
  });

  it('closes its pair of Redis connections when the application closes', async () => {
    const adapter = new RedisIoAdapter({} as INestApplicationContext, config);
    await adapter.connectToRedis();
    expect(made).toHaveLength(2);

    await adapter.dispose();

    for (const client of made) expect(client.quit).toHaveBeenCalledOnce();
  });

  it('drops a connection that refuses the quit', async () => {
    const adapter = new RedisIoAdapter({} as INestApplicationContext, config);
    await adapter.connectToRedis();
    made[0].quit.mockRejectedValueOnce(new Error('Connection is closed.'));

    await adapter.dispose();

    expect(made[0].disconnect).toHaveBeenCalledOnce();
    expect(made[1].disconnect).not.toHaveBeenCalled();
  });

  it('closes nothing twice', async () => {
    const adapter = new RedisIoAdapter({} as INestApplicationContext, config);
    await adapter.connectToRedis();

    await adapter.dispose();
    await adapter.dispose();

    for (const client of made) expect(client.quit).toHaveBeenCalledOnce();
  });
});
