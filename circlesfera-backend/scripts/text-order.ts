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
  /** Whether no other index may be started. */
  outOfTime: () => boolean;
}

// One run at a time in a database.
const LOCK = 7_305_118_203;

// Before the library's version, in the comment of an index built again. Until
// it is built it says that it is not finished, which is no version.
const MARK = "'text order: '";
const UNFINISHED = "'text order: unfinished'";

// The indexes that keep text in the order of a language, which the system's
// library decides, still to be built with version $1: those not marked with
// it, or, when the database already notes it ($2), those marked with another.
// PostgreSQL's own tables keep theirs in a fixed order.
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
    AND CASE
      WHEN obj_description(c.oid, 'pg_class') LIKE ${MARK} || '%'
        THEN obj_description(c.oid, 'pg_class') <> ${MARK} || $1::text
      ELSE NOT $2::boolean
    END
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

// Two rows that may not be equal are of one index; anything else (a lock
// waited for too long, a lost connection) would stop the next ones too.
const isDuplicate = (error: unknown) =>
  (error as { code?: string } | null)?.code === '23505';

/**
 * Makes the indexes on text follow the system library the database runs on.
 * A new image of the database can bring a library that orders text otherwise;
 * an index built with the old order can then miss a row or let a duplicate
 * in, and PostgreSQL refuses to copy the database. Each index is built again
 * without locking its table and marked with the library it follows, so a run
 * cut short goes on where it stopped, also after going back to the library
 * of before: what another library built is marked as unfinished first, since
 * rows written meanwhile follow this one. The database notes the library only when every index follows it.
 * Answers what could not be done, already told in the log.
 */
export async function followTextOrder({
  client,
  apply,
  log,
  outOfTime,
}: TextOrderOptions): Promise<string[]> {
  const { rows } = await client.query<{
    name: string;
    noted: string | null;
    actual: string | null;
    mark: string | null;
  }>(
    `SELECT format('%I', datname) AS name, datcollversion AS noted,
            pg_database_collation_actual_version(oid) AS actual,
            quote_literal(${MARK} || pg_database_collation_actual_version(oid)) AS mark
     FROM pg_database WHERE datname = current_database()`,
  );
  const [{ name, noted, actual, mark }] = rows;
  if (noted === null || actual === null || mark === null) {
    log(`${name}: its order of text names no library version`);
    return [];
  }

  const same = noted === actual;
  const indexes = (
    await client.query<{ name: string }>(TEXT_INDEXES, [actual, same])
  ).rows;
  if (same && indexes.length === 0) {
    log(`${name}: its indexes follow the library it runs on`);
    return [];
  }
  log(
    `${name}: noted library ${noted}, runs on ${actual}, ${indexes.length} indexes to build again`,
  );
  if (!apply) return [];

  const problems: string[] = [];
  const problem = (text: string) => {
    problems.push(text);
    log(`PROBLEM ${text}`);
  };
  const lock = await client.query<{ taken: boolean }>(
    'SELECT pg_try_advisory_lock($1) AS taken',
    [LOCK],
  );
  if (!lock.rows[0].taken) {
    problem(`${name}: another run is at work`);
    return problems;
  }

  // Whether none is left.
  const dropLeftovers = async (): Promise<boolean> => {
    for (const left of (await client.query<{ name: string }>(LEFTOVERS)).rows) {
      if (outOfTime()) {
        problem(`${left.name}: no time left to remove it`);
        return false;
      }
      try {
        await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${left.name}`);
      } catch (error) {
        problem(`${left.name} could not be removed: ${reason(error)}`);
        return false;
      }
    }
    return true;
  };
  try {
    // A long transaction of somebody else is not waited for without end.
    await client.query("SET lock_timeout = '20s'");
    await client.query("SET statement_timeout = '60s'");
    if (!(await dropLeftovers())) return problems;
    // All or none: a run cut after this leaves none that looks finished.
    try {
      await client.query(
        indexes
          .map((index) => `COMMENT ON INDEX ${index.name} IS ${UNFINISHED}`)
          .join('; '),
      );
    } catch (error) {
      problem(`${name}: the indexes could not be marked: ${reason(error)}`);
      return problems;
    }
    let built = 0;
    for (const [position, index] of indexes.entries()) {
      if (outOfTime()) {
        problem(
          `${name}: out of time, ${indexes.length - position} indexes left for the next run`,
        );
        break;
      }
      try {
        await client.query(`REINDEX INDEX CONCURRENTLY ${index.name}`);
        await client.query(`COMMENT ON INDEX ${index.name} IS ${mark}`);
        built += 1;
      } catch (error) {
        problem(`${index.name} was not built: ${reason(error)}`);
        if (!isDuplicate(error)) break;
      }
    }
    if (problems.length > 0) {
      await dropLeftovers();
      return problems;
    }
    if (!same)
      await client.query(`ALTER DATABASE ${name} REFRESH COLLATION VERSION`);
    log(`${name}: ${built} indexes built again, follows ${actual}`);
    return [];
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK]);
  }
}
