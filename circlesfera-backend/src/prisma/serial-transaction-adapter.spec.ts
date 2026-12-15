import { PrismaPg } from '@prisma/adapter-pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  runTransactionQueriesInTurn,
  SerialTransactionPrismaPg,
  TRANSACTION_ENDED_MESSAGE,
} from './serial-transaction-adapter.js';

type Tx = Parameters<typeof runTransactionQueriesInTurn>[0];
type Query = Parameters<Tx['queryRaw']>[0];

const query = (sql: string): Query => ({ sql, args: [], argTypes: [] });

/**
 * A transaction whose queries finish only when the test says so, and which
 * records how many of them were running at the same time.
 */
function fakeTransaction() {
  let running = 0;
  let mostAtOnce = 0;
  const started: string[] = [];
  const pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  const run = (q: Query) => {
    running += 1;
    mostAtOnce = Math.max(mostAtOnce, running);
    started.push(q.sql);
    return new Promise((resolve, reject) => {
      pending.set(q.sql, { resolve, reject });
    }).finally(() => {
      running -= 1;
    });
  };
  // What happened, in order: the queries started and the connection given
  // back to the pool.
  const events: string[] = [];
  const tx = {
    queryRaw: vi.fn(run),
    executeRaw: vi.fn(run),
    commit: vi.fn(async () => {
      events.push(`released (commit), ${running} running`);
    }),
    rollback: vi.fn(async () => {
      events.push(`released (rollback), ${running} running`);
    }),
  } as unknown as Tx;
  return {
    tx,
    events,
    started,
    mostAtOnce: () => mostAtOnce,
    finish: (sql: string, value: unknown) => pending.get(sql)?.resolve(value),
    fail: (sql: string, error: Error) => pending.get(sql)?.reject(error),
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('runTransactionQueriesInTurn', () => {
  it('sends the next query only after the one before it has finished', async () => {
    const fake = fakeTransaction();
    const tx = runTransactionQueriesInTurn(fake.tx);

    const first = tx.queryRaw(query('first'));
    const second = tx.executeRaw(query('second'));
    const third = tx.queryRaw(query('third'));
    await flush();
    expect(fake.started).toEqual(['first']);

    fake.finish('first', { rows: ['a'] });
    await flush();
    expect(fake.started).toEqual(['first', 'second']);

    fake.finish('second', 2);
    await flush();
    fake.finish('third', { rows: ['c'] });

    await expect(first).resolves.toEqual({ rows: ['a'] });
    await expect(second).resolves.toBe(2);
    await expect(third).resolves.toEqual({ rows: ['c'] });
    expect(fake.started).toEqual(['first', 'second', 'third']);
    expect(fake.mostAtOnce()).toBe(1);
  });

  it('fails only the query that failed, and still runs the next one', async () => {
    const fake = fakeTransaction();
    const tx = runTransactionQueriesInTurn(fake.tx);

    const failing = tx.executeRaw(query('failing'));
    const next = tx.queryRaw(query('next'));
    await flush();
    fake.fail('failing', new Error('unique constraint'));
    await expect(failing).rejects.toThrow('unique constraint');

    await flush();
    expect(fake.started).toEqual(['failing', 'next']);
    fake.finish('next', { rows: [] });
    await expect(next).resolves.toEqual({ rows: [] });
  });

  // Prisma ends a transaction on its own (time up, disconnect) while an
  // operation of it is between two queries: its next query must not run
  // after ROLLBACK, outside the transaction, nor on a connection the pool has
  // taken back.
  it.each([
    'ROLLBACK',
    'COMMIT',
    'end;',
    'ABORT TRANSACTION',
    'commit work',
    '/* by hand */ ROLLBACK',
    '-- by hand\nCOMMIT',
    '/* one */ -- two\n /* three */ end transaction',
  ])(
    'refuses, without sending it, a query that comes after %s',
    async (end) => {
      const fake = fakeTransaction();
      const tx = runTransactionQueriesInTurn(fake.tx);

      const first = tx.executeRaw(query('UPDATE profiles'));
      const ending = tx.executeRaw(query(end));
      const late = tx.executeRaw(query('UPDATE users'));
      await expect(late).rejects.toThrow(TRANSACTION_ENDED_MESSAGE);

      fake.finish('UPDATE profiles', 1);
      await flush();
      fake.finish(end, 0);
      await Promise.all([first, ending]);
      await flush();
      expect(fake.started).toEqual(['UPDATE profiles', end]);
    },
  );

  it('refuses a query that comes after the connection was given back', async () => {
    const fake = fakeTransaction();
    const tx = runTransactionQueriesInTurn(fake.tx);

    await tx.rollback();
    await expect(tx.queryRaw(query('SELECT 1'))).rejects.toThrow(
      TRANSACTION_ENDED_MESSAGE,
    );
    expect(fake.started).toEqual([]);
  });

  it.each([
    ['ROLLBACK', 'rollback'],
    ['COMMIT', 'commit'],
  ] as const)(
    'gives the connection back after %s only once the queries sent before it have finished',
    async (end, release) => {
      const fake = fakeTransaction();
      const tx = runTransactionQueriesInTurn(fake.tx);

      const first = tx.executeRaw(query('UPDATE profiles'));
      const ending = tx.executeRaw(query(end));
      const released = tx[release]();
      await flush();
      expect(fake.events).toEqual([]);

      fake.finish('UPDATE profiles', 1);
      await flush();
      expect(fake.events).toEqual([]);
      fake.finish(end, 0);
      await Promise.all([first, ending, released]);
      expect(fake.events).toEqual([`released (${release}), 0 running`]);
    },
  );

  it.each([
    'ROLLBACK TO SAVEPOINT prisma_sp_0',
    'COMMIT AND CHAIN',
    'SELECT commit FROM t',
    '/* unterminated COMMIT',
    // Many comments, as a pattern that backtracks would choke on (CodeQL):
    // read at once, and no end.
    ['/*', '*//*'.repeat(50_000)].join(''),
  ])('%#: %s does not end the transaction', async (statement) => {
    const fake = fakeTransaction();
    const tx = runTransactionQueriesInTurn(fake.tx);

    const back = tx.executeRaw(query(statement));
    const next = tx.queryRaw(query('next'));
    await flush();
    fake.finish(statement, 0);
    await flush();
    fake.finish('next', { rows: [] });

    await expect(back).resolves.toBe(0);
    await expect(next).resolves.toEqual({ rows: [] });
  });
});

describe('SerialTransactionPrismaPg', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs the queries of every transaction it starts one at a time', async () => {
    const fake = fakeTransaction();
    const startTransaction = vi.fn().mockResolvedValue(fake.tx);
    const adapter = { startTransaction };
    vi.spyOn(PrismaPg.prototype, 'connect').mockResolvedValue(
      adapter as unknown as Awaited<ReturnType<PrismaPg['connect']>>,
    );

    const connected = await new SerialTransactionPrismaPg(
      'postgresql://test:test@localhost:5432/test',
    ).connect();
    const tx = await connected.startTransaction('SERIALIZABLE');

    expect(connected).toBe(adapter);
    expect(startTransaction).toHaveBeenCalledWith('SERIALIZABLE');
    const first = tx.queryRaw(query('first'));
    const second = tx.queryRaw(query('second'));
    await flush();
    expect(fake.started).toEqual(['first']);
    fake.finish('first', { rows: [] });
    await flush();
    fake.finish('second', { rows: [] });
    await Promise.all([first, second]);
    expect(fake.mostAtOnce()).toBe(1);
  });
});
