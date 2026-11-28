import { createServer, type Server, type Socket } from 'node:net';
import pkg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DATABASE_CONNECT_TIMEOUT_MS,
  databasePoolConfig,
} from './prisma.service.js';

const { Pool } = pkg;

describe("the pool of CircleSfera's database", () => {
  let server: Server | undefined;
  const sockets: Socket[] = [];

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.destroy();
    await new Promise<void>((resolve) => {
      if (!server) return resolve();
      server.close(() => resolve());
    });
    server = undefined;
  });

  it('waits a bounded time for a connection by default', () => {
    expect(databasePoolConfig('postgresql://app@localhost/app')).toEqual({
      connectionString: 'postgresql://app@localhost/app',
      connectionTimeoutMillis: DATABASE_CONNECT_TIMEOUT_MS,
    });
    // pg reads 0 as "wait for ever".
    expect(DATABASE_CONNECT_TIMEOUT_MS).toBe(10_000);
  });

  it('gives up on a database that accepts the connection and never answers', async () => {
    // A server that takes the connection and stays silent, as a database
    // behind a link that drops packets does.
    server = createServer((socket) => {
      sockets.push(socket);
    });
    await new Promise<void>((resolve) =>
      server?.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');

    const pool = new Pool(
      databasePoolConfig(
        `postgresql://app:app@127.0.0.1:${address.port}/app`,
        200,
      ),
    );
    try {
      const started = Date.now();
      await expect(pool.query('SELECT 1')).rejects.toThrow(/timeout/i);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      await pool.end();
    }
  });
});
