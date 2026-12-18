import {
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis, type RedisOptions } from 'ioredis';

// The one Redis connection the services share for their commands (counters,
// feed inboxes, limits). Inject it with @Inject(REDIS_CLIENT).
export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

// Where Redis is (REDIS_HOST, REDIS_PORT, REDIS_PASSWORD). Every connection
// takes it from here, those that cannot share the client included: the
// socket.io pub/sub pair, BullMQ, the cache store and the health ping.
export function redisConnectionOptions(
  config: ConfigService,
): Pick<RedisOptions, 'host' | 'port' | 'password'> {
  return {
    host: config.get<string>('REDIS_HOST') || 'localhost',
    port: config.get<number>('REDIS_PORT') || 6379,
    password: config.get<string>('REDIS_PASSWORD') || undefined,
  };
}

// Reconnects quickly at first, then every 2 seconds at most.
export function redisRetryStrategy(times: number): number {
  return Math.min(times * 50, 2000);
}

// How long a stop waits for Redis to answer a QUIT.
export const REDIS_QUIT_TIMEOUT_MS = 2000;

// Closes a connection on a stop: QUIT, so Redis finishes what was sent, and
// the connection is dropped if Redis refuses or does not answer in time.
export async function closeRedis(
  client: Pick<Redis, 'quit' | 'disconnect'>,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), REDIS_QUIT_TIMEOUT_MS);
  });
  try {
    const answer = await Promise.race([client.quit(), timedOut]);
    if (answer === 'timeout') client.disconnect();
  } catch {
    client.disconnect();
  } finally {
    clearTimeout(timer);
  }
}

export function createRedisClient(config: ConfigService): Redis {
  const logger = new Logger('Redis');
  const client = new Redis({
    ...redisConnectionOptions(config),
    retryStrategy: redisRetryStrategy,
    maxRetriesPerRequest: 3,
  });
  client.on('error', (err) => {
    logger.error(`Redis connection error: ${err.message}`);
  });
  return client;
}

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: createRedisClient,
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  // After every module's onModuleDestroy, so no service still needs it.
  async onApplicationShutdown(): Promise<void> {
    await closeRedis(this.redis);
  }
}
