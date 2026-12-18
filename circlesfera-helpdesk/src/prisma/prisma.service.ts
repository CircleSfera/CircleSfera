import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import pkg, { type PoolConfig } from 'pg';

const { Pool } = pkg;

/**
 * How long a new connection to the database may take. Without it, pg waits
 * for ever on a database that drops packets, and so does every request that
 * needs one: the health check included, which then never answers 503.
 */
export const DATABASE_CONNECT_TIMEOUT_MS = 5_000;

/** The pool settings of the Help Desk database. */
export function databasePoolConfig(
  dbUrl: string,
  connectTimeoutMs: number = DATABASE_CONNECT_TIMEOUT_MS,
): PoolConfig {
  return { connectionString: dbUrl, connectionTimeoutMillis: connectTimeoutMs };
}

/**
 * The schema the address names (`?schema=`), as the Prisma CLI reads it.
 * pg ignores the parameter: without passing it on, the server would use
 * `public` while the migrations went to the named schema.
 */
export function databaseSchema(dbUrl: string): string | undefined {
  return new URL(dbUrl).searchParams.get('schema') ?? undefined;
}

/** The client of the Help Desk's own database, never CircleSfera's. */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  /**
   * The schema the tables are in, for the raw queries: the client names it
   * in the queries it writes, but a raw query is sent as it is written.
   */
  readonly schema: string | undefined;

  constructor(dbUrl: string, connectTimeoutMs?: number) {
    const pool = new Pool(databasePoolConfig(dbUrl, connectTimeoutMs));
    const schema = databaseSchema(dbUrl);
    super({ adapter: new PrismaPg(pool, { schema }) });
    this.schema = schema;
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
