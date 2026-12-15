import { PrismaPg } from '@prisma/adapter-pg';

type PgAdapter = Awaited<ReturnType<PrismaPg['connect']>>;
type PgTransaction = Awaited<ReturnType<PgAdapter['startTransaction']>>;
type Query = Parameters<PgTransaction['queryRaw']>[0];

/**
 * The statements that end a transaction on its connection: COMMIT and
 * ROLLBACK, which Prisma sends, and their synonyms END and ABORT, with an
 * optional WORK or TRANSACTION and SQL comments before. ROLLBACK TO
 * SAVEPOINT and COMMIT AND CHAIN keep the transaction open: not matched.
 */
const ENDS_TRANSACTION =
  /^(?:COMMIT|ROLLBACK|END|ABORT)(?:\s+(?:WORK|TRANSACTION))?\s*;?\s*$/i;

/**
 * The statement without the whitespace and SQL comments before it, taken
 * off in a loop of plain index searches: no pattern that could backtrack
 * over many comments.
 */
function withoutLeadingComments(sql: string): string {
  let rest = sql.trimStart();
  for (;;) {
    if (rest.startsWith('--')) {
      const end = rest.indexOf('\n');
      if (end === -1) return '';
      rest = rest.slice(end + 1).trimStart();
    } else if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/', 2);
      if (end === -1) return '';
      rest = rest.slice(end + 2).trimStart();
    } else {
      return rest;
    }
  }
}

/** Why a query sent to a transaction that has ended fails. */
export const TRANSACTION_ENDED_MESSAGE =
  'The transaction has already ended (committed, rolled back or out of time): ' +
  'the query was not sent.';

/**
 * Makes the queries of one transaction run one after another, and none after
 * the transaction has ended.
 *
 * A transaction holds a single database connection. Prisma sends some queries
 * of a transaction at the same time: a read or write that returns two or more
 * relations (`include: { profile: …, media: … }`) loads each relation with its
 * own query, all at once. The `pg` client only queues them today, warns that
 * it does, and stops accepting them in its next major version. Here each query
 * waits for the one before it to finish, which is the order `pg` runs them in
 * today, so the result is the same.
 *
 * Prisma also ends a transaction on its own, when its time is up or the
 * client disconnects, while one operation of it (an update with a nested
 * update, a create that returns relations) is still running its queries: it
 * sends ROLLBACK and gives the connection back to the pool. The operation's
 * next query would then run after ROLLBACK, outside any transaction, so its
 * write would stay; and on a connection the pool may already have given to
 * another request. So once COMMIT or ROLLBACK is on its way, every later query
 * of the transaction fails without being sent, and the connection goes back to
 * the pool only once the queries sent before have finished.
 */
export function runTransactionQueriesInTurn(tx: PgTransaction): PgTransaction {
  let previous: Promise<unknown> = Promise.resolve();
  let ended = false;
  const inTurn = <T>(run: () => Promise<T>, ends: boolean): Promise<T> => {
    if (ended) return Promise.reject(new Error(TRANSACTION_ENDED_MESSAGE));
    if (ends) ended = true;
    const current = previous.then(run);
    // A failed query fails only its caller; the next one still runs.
    previous = current.catch(() => undefined);
    return current;
  };
  const endsTransaction = (query: Query) =>
    ENDS_TRANSACTION.test(withoutLeadingComments(query.sql));

  const queryRaw = tx.queryRaw.bind(tx);
  const executeRaw = tx.executeRaw.bind(tx);
  const commit = tx.commit.bind(tx);
  const rollback = tx.rollback.bind(tx);
  tx.queryRaw = (query) =>
    inTurn(() => queryRaw(query), endsTransaction(query));
  tx.executeRaw = (query) =>
    inTurn(() => executeRaw(query), endsTransaction(query));
  // `commit` and `rollback` give the connection back to the pool.
  tx.commit = () => {
    ended = true;
    return previous.then(commit);
  };
  tx.rollback = () => {
    ended = true;
    return previous.then(rollback);
  };
  return tx;
}

/**
 * The Postgres adapter of the app, whose transactions run their queries one
 * at a time. Queries outside a transaction are unchanged: the pool gives each
 * its own connection.
 */
export class SerialTransactionPrismaPg extends PrismaPg {
  override async connect(): Promise<PgAdapter> {
    const adapter = await super.connect();
    const startTransaction = adapter.startTransaction.bind(adapter);
    adapter.startTransaction = async (isolationLevel) =>
      runTransactionQueriesInTurn(await startTransaction(isolationLevel));
    return adapter;
  }
}
