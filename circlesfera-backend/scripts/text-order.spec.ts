import { describe, expect, it } from 'vitest';
import { followTextOrder } from './text-order.ts';

// A database that answers what it is told and keeps what it was asked.
const database = (options: {
  noted?: string | null;
  indexes?: string[];
  refuses?: Record<string, Error>;
  locked?: boolean;
  leftovers?: string[];
}) => {
  const asked: string[] = [];
  const answer = (text: string): object[] => {
    if (text.includes('datcollversion')) {
      const noted = options.noted === undefined ? '2.36' : options.noted;
      return [
        {
          name: '"CircleSfera"',
          noted,
          actual: '2.41',
          mark: "'text order: 2.41'",
        },
      ];
    }
    if (text.includes('pg_try_advisory_lock'))
      return [{ taken: !options.locked }];
    if (text.includes('NOT i.indisvalid'))
      return (options.leftovers ?? []).map((name) => ({ name }));
    if (text.includes('pg_collation'))
      return (options.indexes ?? []).map((name) => ({ name }));
    return [];
  };
  return {
    asked,
    changes: () =>
      asked.filter(
        (q) =>
          /^(REINDEX|ALTER|DROP|COMMENT)/.test(q) && !q.includes('unfinished'),
      ),
    client: {
      query: async <Row extends object>(text: string) => {
        asked.push(text);
        for (const [part, error] of Object.entries(options.refuses ?? {}))
          if (text.includes(part)) throw error;
        return { rows: answer(text) as Row[] };
      },
    },
  };
};

describe('followTextOrder', () => {
  const run = async (
    db: ReturnType<typeof database>,
    apply = true,
    outOfTime = () => false,
  ) => {
    const lines: string[] = [];
    const problems = await followTextOrder({
      client: db.client,
      apply,
      log: (line) => lines.push(line),
      outOfTime,
    });
    return { lines, problems };
  };

  it('does nothing when the library is the same', async () => {
    const db = database({ noted: '2.41' });
    const { problems, lines } = await run(db);
    expect(problems).toEqual([]);
    expect(lines[0]).toContain('follow the library');
    expect(db.changes()).toEqual([]);
  });

  it('does not say they follow a library when none is named', async () => {
    const db = database({ noted: null, indexes: ['public.a'] });
    const { problems, lines } = await run(db);
    expect(problems).toEqual([]);
    expect(lines).toEqual([
      '"CircleSfera": its order of text names no library version',
    ]);
    expect(db.changes()).toEqual([]);
  });

  it('finishes what another library left marked, with nothing to note', async () => {
    const db = database({ noted: '2.41', indexes: ['public.a'] });
    expect((await run(db)).problems).toEqual([]);
    expect(db.changes()).toEqual([
      'REINDEX INDEX CONCURRENTLY public.a',
      "COMMENT ON INDEX public.a IS 'text order: 2.41'",
    ]);
  });

  it('starts no index once out of time and leaves the rest for the next run', async () => {
    const db = database({ indexes: ['public.a', 'public.b', 'public.c'] });
    let asked = 0;
    const { problems, lines } = await run(db, true, () => ++asked > 1);
    expect(problems).toEqual([
      '"CircleSfera": out of time, 2 indexes left for the next run',
    ]);
    expect(lines.at(-1)).toBe(`PROBLEM ${problems[0]}`);
    expect(db.changes()).toEqual([
      'REINDEX INDEX CONCURRENTLY public.a',
      "COMMENT ON INDEX public.a IS 'text order: 2.41'",
    ]);
  });

  it('stops at a lock it cannot get', async () => {
    const db = database({
      indexes: ['public.a', 'public.b'],
      refuses: {
        'CONCURRENTLY public.a': Object.assign(new Error('lock timeout'), {
          code: '55P03',
        }),
      },
    });
    expect((await run(db)).problems).toEqual([
      'public.a was not built: lock timeout',
    ]);
    expect(db.changes()).toEqual(['REINDEX INDEX CONCURRENTLY public.a']);
  });

  it('says what it would do and changes nothing without permission', async () => {
    const db = database({ indexes: ['public.a', 'public.b'] });
    const { lines } = await run(db, false);
    expect(lines[0]).toContain('2.36');
    expect(lines[0]).toContain('2 indexes');
    expect(db.changes()).toEqual([]);
  });

  it('builds every index before noting the new library', async () => {
    const db = database({ indexes: ['public.a', 'public.b'] });
    expect((await run(db)).problems).toEqual([]);
    expect(db.changes()).toEqual([
      'REINDEX INDEX CONCURRENTLY public.a',
      "COMMENT ON INDEX public.a IS 'text order: 2.41'",
      'REINDEX INDEX CONCURRENTLY public.b',
      "COMMENT ON INDEX public.b IS 'text order: 2.41'",
      'ALTER DATABASE "CircleSfera" REFRESH COLLATION VERSION',
    ]);
    expect(db.asked.at(-1)).toContain('pg_advisory_unlock');
  });

  it('goes on after an index that cannot be built, does not note the library, and never tells what people wrote', async () => {
    const refused = Object.assign(new Error('could not create unique index'), {
      code: '23505',
      detail: 'Key (email)=(ana@example.com) is duplicated.',
    });
    const db = database({
      indexes: ['public.a', 'public.b'],
      refuses: { 'CONCURRENTLY public.a': refused },
    });
    const { problems, lines } = await run(db);
    expect(problems).toEqual([
      'public.a was not built: could not create unique index',
    ]);
    expect(db.changes()).toEqual([
      'REINDEX INDEX CONCURRENTLY public.a',
      'REINDEX INDEX CONCURRENTLY public.b',
      "COMMENT ON INDEX public.b IS 'text order: 2.41'",
    ]);
    expect([...problems, ...lines].join()).not.toContain('ana@');
    expect(db.asked.at(-1)).toContain('pg_advisory_unlock');
  });

  it('marks every index as unfinished, all at once, before building any', async () => {
    const db = database({ indexes: ['public.a', 'public.b'] });
    await run(db);
    const marks =
      "COMMENT ON INDEX public.a IS 'text order: unfinished'; COMMENT ON INDEX public.b IS 'text order: unfinished'";
    expect(db.asked).toContain(marks);
    expect(db.asked.indexOf(marks)).toBeLessThan(
      db.asked.indexOf('REINDEX INDEX CONCURRENTLY public.a'),
    );
  });

  it('builds nothing when the marks cannot be set', async () => {
    const db = database({
      indexes: ['public.a'],
      refuses: { unfinished: new Error('lock timeout') },
    });
    expect((await run(db)).problems).toEqual([
      '"CircleSfera": the indexes could not be marked: lock timeout',
    ]);
    expect(db.changes()).toEqual([]);
  });

  it('builds nothing while what another run left cannot be removed, or there is no time to', async () => {
    const left = { indexes: ['public.a'], leftovers: ['public.x_ccnew'] };
    const refused = database({
      ...left,
      refuses: { 'EXISTS public.x_ccnew': new Error('lock timeout') },
    });
    expect((await run(refused)).problems).toEqual([
      'public.x_ccnew could not be removed: lock timeout',
    ]);
    const late = database(left);
    expect((await run(late, true, () => true)).problems).toEqual([
      'public.x_ccnew: no time left to remove it',
    ]);
    for (const db of [refused, late])
      expect(db.asked.join()).not.toContain('REINDEX');
  });

  it('leaves it to the run already at work', async () => {
    const db = database({ indexes: ['public.a'], locked: true });
    expect((await run(db)).problems).toHaveLength(1);
    expect(db.changes()).toEqual([]);
  });
});
