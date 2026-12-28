import { describe, expect, it } from 'vitest';
import { followTextOrder } from './text-order.ts';

// A database that answers what it is told and keeps what it was asked.
const database = (options: {
  noted?: string | null;
  indexes?: string[];
  refuses?: Record<string, Error>;
  locked?: boolean;
}) => {
  const asked: string[] = [];
  const answer = (text: string): object[] => {
    if (text.includes('datcollversion')) {
      const noted = options.noted === undefined ? '2.36' : options.noted;
      return [{ name: '"CircleSfera"', noted, actual: '2.41' }];
    }
    if (text.includes('pg_try_advisory_lock'))
      return [{ taken: !options.locked }];
    if (text.includes('NOT i.indisvalid')) return [];
    if (text.includes('pg_collation'))
      return (options.indexes ?? []).map((name) => ({ name }));
    return [];
  };
  return {
    asked,
    changes: () => asked.filter((q) => /^(REINDEX|ALTER|DROP)/.test(q)),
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
  const run = async (db: ReturnType<typeof database>, apply = true) => {
    const lines: string[] = [];
    const problems = await followTextOrder({
      client: db.client,
      apply,
      log: (line) => lines.push(line),
    });
    return { lines, problems };
  };

  it.each(['2.41', null])(
    'does nothing when the library is the same or unknown (%s)',
    async (noted) => {
      const db = database({ noted, indexes: ['public.a'] });
      expect((await run(db)).problems).toEqual([]);
      expect(db.asked).toHaveLength(1);
    },
  );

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
      'REINDEX INDEX CONCURRENTLY public.b',
      'ALTER DATABASE "CircleSfera" REFRESH COLLATION VERSION',
    ]);
    expect(db.asked.at(-1)).toContain('pg_advisory_unlock');
  });

  it('goes on after an index that cannot be built, does not note the library, and never tells what people wrote', async () => {
    const refused = Object.assign(new Error('could not create unique index'), {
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
    ]);
    expect([...problems, ...lines].join()).not.toContain('ana@');
    expect(db.asked.at(-1)).toContain('pg_advisory_unlock');
  });

  it('leaves it to the run already at work', async () => {
    const db = database({ indexes: ['public.a'], locked: true });
    expect((await run(db)).problems).toHaveLength(1);
    expect(db.changes()).toEqual([]);
  });
});
