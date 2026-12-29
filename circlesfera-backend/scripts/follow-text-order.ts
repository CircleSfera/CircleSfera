import pkg from 'pg';
import { followTextOrder } from './text-order.ts';

const { Client } = pkg;

// No index is started after this, so that the run ends before the deploy
// stops waiting for it; the next deploy goes on with the rest.
const TIME_MS = 200_000;

// Builds the indexes on text again when the database runs on another system
// library than the one they were built with, in the platform's database and
// in the two PostgreSQL makes new ones from. It prints what would change and
// changes nothing unless APPLY=1. Runs with plain Node inside the backend
// image, with APPLY=1 after every deploy of each environment, where it does
// nothing while the library is the same.
async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  const apply = process.env.APPLY === '1';
  const own = decodeURIComponent(new URL(connectionString).pathname.slice(1));

  const end = Date.now() + TIME_MS;
  let failed = false;
  for (const database of new Set([own, 'postgres', 'template1'])) {
    const url = new URL(connectionString);
    url.pathname = `/${encodeURIComponent(database)}`;
    const client = new Client({
      connectionString: url.toString(),
      connectionTimeoutMillis: 15_000,
    });
    // A connection lost midway also refuses the next query, told below.
    client.on('error', () => {});
    try {
      await client.connect();
      const problems = await followTextOrder({
        client,
        apply,
        log: (line) => console.log(line),
        outOfTime: () => Date.now() > end,
      });
      if (problems.length > 0) failed = true;
    } catch (error) {
      failed = true;
      console.log(
        `PROBLEM ${database}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      await client.end().catch(() => {});
    }
  }
  console.log(apply ? 'Applied.' : 'Dry run: nothing was changed.');
  // An index that could not be built is left as it was, and the run fails so
  // that it is seen.
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
