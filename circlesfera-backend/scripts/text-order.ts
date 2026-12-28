/** What this needs of a database client: one connection, not a pool. */
export interface TextOrderClient {
  query<Row extends object>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Row[] }>;
}

export interface TextOrderOptions {
  client: TextOrderClient;
  apply: boolean;
  log: (line: string) => void;
}

// One run at a time in a database.
const LOCK = 7_305_118_203;

// The indexes that keep text in the order of a language, which the system's
// library decides. PostgreSQL's own tables keep theirs in a fixed order.
const TEXT_INDEXES = `
  SELECT format('%I.%I', n.nspname, c.relname) AS name
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid AND c.relkind = 'i'
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
    AND i.indisvalid
    AND EXISTS (
      SELECT 1
      FROM generate_subscripts(i.indcollation, 1) AS part
      JOIN pg_collation o ON o.oid = i.indcollation[part]
      WHERE o.collprovider IN ('d', 'c') AND o.collname NOT IN ('C', 'POSIX')
    )
  ORDER BY 1`;

// What a build that was cut or refused leaves behind: a copy nobody reads.
const LEFTOVERS = `
  SELECT format('%I.%I', n.nspname, c.relname) AS name
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid AND c.relkind = 'i'
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE NOT i.indisvalid AND c.relname ~ '_cc(new|old)[0-9]*$'
  ORDER BY 1`;

// The error's own words only: its detail can quote what people wrote.
const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Makes the indexes on text follow the system library the database runs on.
 * A new image of the database can bring a library that orders text otherwise;
 * an index built with the old order can then miss a row or let a duplicate
 * in, and PostgreSQL refuses to copy the database. Each index is built again
 * without locking its table, and the library is noted as followed only when
 * every one was built. Answers what could not be done.
 */
export async function followTextOrder({
  client,
  apply,
  log,
}: TextOrderOptions): Promise<string[]> {
  const { rows } = await client.query<{
    name: string;
    noted: string | null;
    actual: string | null;
  }>(
    `SELECT format('%I', datname) AS name, datcollversion AS noted,
            pg_database_collation_actual_version(oid) AS actual
     FROM pg_database WHERE datname = current_database()`,
  );
  const [{ name, noted, actual }] = rows;
  if (noted === null || actual === null || noted === actual) {
    log(`${name}: its indexes follow the library it runs on`);
    return [];
  }

  const indexes = (await client.query<{ name: string }>(TEXT_INDEXES)).rows;
  log(
    `${name}: built with library ${noted}, runs on ${actual}, ${indexes.length} indexes on text`,
  );
  if (!apply) return [];

  const lock = await client.query<{ taken: boolean }>(
    'SELECT pg_try_advisory_lock($1) AS taken',
    [LOCK],
  );
  if (!lock.rows[0].taken) return [`${name}: another run is at work`];

  const problems: string[] = [];
  const dropLeftovers = async () => {
    for (const left of (await client.query<{ name: string }>(LEFTOVERS)).rows) {
      try {
        await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${left.name}`);
      } catch (error) {
        problems.push(`${left.name} could not be removed: ${reason(error)}`);
      }
    }
  };
  try {
    // A long transaction of somebody else is not waited for without end.
    await client.query("SET lock_timeout = '30s'");
    await client.query("SET statement_timeout = '120s'");
    await dropLeftovers();
    for (const index of indexes) {
      try {
        await client.query(`REINDEX INDEX CONCURRENTLY ${index.name}`);
      } catch (error) {
        problems.push(`${index.name} was not built: ${reason(error)}`);
      }
    }
    if (problems.length > 0) {
      await dropLeftovers();
      return problems;
    }
    await client.query(`ALTER DATABASE ${name} REFRESH COLLATION VERSION`);
    log(`${name}: ${indexes.length} indexes built again, follows ${actual}`);
    return [];
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK]);
  }
}
