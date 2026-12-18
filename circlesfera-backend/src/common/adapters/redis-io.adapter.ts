import { type INestApplicationContext, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';
import {
  isOriginAllowed,
  parseAllowedOrigins,
} from '../config/origin.config.js';
import {
  closeRedis,
  redisConnectionOptions,
  redisRetryStrategy,
} from '../redis/redis.module.js';

export class RedisIoAdapter extends IoAdapter {
  private adapterConstructor!: ReturnType<typeof createAdapter>;
  private clients: Redis[] = [];
  protected override readonly logger = new Logger(RedisIoAdapter.name);

  constructor(
    app: INestApplicationContext,
    private readonly configService: ConfigService,
  ) {
    super(app);
  }

  async connectToRedis(): Promise<void> {
    const connection = redisConnectionOptions(this.configService);
    const { host, port } = connection;

    this.logger.log(`Connecting to Redis for WebSockets at ${host}:${port}...`);

    // socket.io needs its own pair: a subscribed connection runs no other
    // command, so it cannot be the shared client.
    const pubClient = new Redis({
      ...connection,
      lazyConnect: true,
      retryStrategy: redisRetryStrategy,
    });

    const subClient = pubClient.duplicate();
    this.clients = [pubClient, subClient];

    try {
      await Promise.all([pubClient.connect(), subClient.connect()]);
      this.adapterConstructor = createAdapter(pubClient, subClient);
      this.logger.log('✅ Redis IoAdapter successfully initialized.');
    } catch (error) {
      this.logger.error(
        `❌ Redis connection failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      this.logger.warn(
        'Scaling capabilities for WebSockets will be limited until Redis is available.',
      );
    }
  }

  // Runs when the application closes, after the socket servers.
  override async dispose(): Promise<void> {
    await super.dispose();
    const clients = this.clients;
    this.clients = [];
    await Promise.all(clients.map(closeRedis));
  }

  createIOServer(port: number, options?: ServerOptions): Server {
    const corsOrigin = this.configService.get<string>('CORS_ORIGIN');
    const isProd = this.configService.get<string>('NODE_ENV') === 'production';
    const allowedOrigins = parseAllowedOrigins(corsOrigin, isProd);

    const originValidator = (
      origin: string | undefined,
      callback: (err: Error | null, origin?: boolean) => void,
    ) => {
      // Allow requests without Origin header (curl, mobile native, server-to-server, unit tests)
      if (!origin) {
        return callback(null, true);
      }
      if (isOriginAllowed(origin, allowedOrigins)) {
        return callback(null, true);
      }
      this.logger.warn(
        `Cross-Site WebSocket Hijacking guard: rejected connection from unauthorized origin: ${origin}`,
      );
      return callback(
        new Error(`Origin ${origin} is not allowed by CORS policy`),
        false,
      );
    };

    const defaultOptions: Partial<ServerOptions> = {
      maxHttpBufferSize: 128 * 1024, // 128 KB max payload per packet
      cors: {
        origin: originValidator,
        credentials: true,
      },
    };
    const mergedOptions = {
      ...defaultOptions,
      ...options,
      cors: {
        ...(options?.cors && typeof options.cors === 'object'
          ? options.cors
          : {}),
        origin: originValidator,
        credentials: true,
      },
    };
    // Partial options are what socket.io expects: it fills in the rest
    // (path, transports...) with its defaults.
    const server = super.createIOServer(
      port,
      mergedOptions as ServerOptions,
    ) as Server;
    if (this.adapterConstructor) {
      server.adapter(this.adapterConstructor);
      this.logger.debug('Redis adapter attached to IO server.');
    }
    return server;
  }
}
