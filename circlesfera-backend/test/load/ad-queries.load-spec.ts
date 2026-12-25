import { appendFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AdDeliveryService,
  type AdViewer,
} from '../../src/ad-delivery/ad-delivery.service.js';
import { AdFalseViewsService } from '../../src/ad-delivery/ad-false-views.service.js';
import { EstimatePromotionReachQuery } from '../../src/creator/use-cases/promotions/queries/estimate-promotion-reach.query.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';

// What choosing an ad, charging its view and the jobs around it take of a
// database with many more people, campaigns and views than are expected at
// first. It fills an empty database, so it only runs where it is told that
// the database is there for that.
const PEOPLE = 200_000;
// On the air today, one of each advertiser, with ADS_EACH ads.
const CAMPAIGNS = 2_000;
const ADS_EACH = 3;
// Over, with the views they had.
const CAMPAIGNS_OVER = 40_000;
const VIEWS = 1_800_000;
const DAYS_OF_VIEWS = 60;

// The most each may take, in milliseconds, half of the times it is run. Of
// what a page waits for, a small part of what a person notices; of the jobs,
// far less than the time between two runs.
const BUDGET_MS = {
  choose: 60,
  view: 60,
  audience: 3_000,
  falseViews: 3_000,
  erase: 60_000,
};

const databaseUrl = process.env.DATABASE_URL ?? '';
const mayFill = process.env.AD_QUERIES_DATABASE_IS_DISPOSABLE === 'yes';

type Sent = { text: string; values: unknown[] };
type PlanNode = {
  'Node Type': string;
  'Relation Name'?: string;
  'Actual Rows'?: number;
  'Actual Loops'?: number;
  Plans?: PlanNode[];
};

const say = (line: string) => {
  process.stdout.write(`${line}\n`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, `${line}\n`);
};

describe.runIf(mayFill)('What ads take of the database', () => {
  const db = new pg.Client({ connectionString: databaseUrl });
  const prisma = new PrismaService(databaseUrl);
  const delivery = new AdDeliveryService(prisma, {
    decrypt: (text: string) => text,
  } as never);
  const falseViews = new AdFalseViewsService(prisma);

  // The SQL and values sent while `run` runs.
  const sentBy = async (run: () => Promise<unknown>): Promise<Sent[]> => {
    const spy = vi.spyOn(pg.Client.prototype, 'query');
    try {
      await run();
      return spy.mock.calls.flatMap(([query, values]) => {
        const q = query as unknown as string | Partial<Sent>;
        const text = typeof q === 'string' ? q : (q.text ?? '');
        const given = typeof q === 'string' ? values : (q.values ?? values);
        return /^\s*(SELECT|DELETE|WITH)/i.test(text)
          ? [{ text, values: (given as unknown as unknown[]) ?? [] }]
          : [];
      });
    } finally {
      spy.mockRestore();
    }
  };

  // How long a statement takes and the tables it reads whole; undone.
  const planOf = async ({ text, values }: Sent) => {
    await db.query('BEGIN');
    try {
      const { rows } = await db.query(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`,
        values,
      );
      const [plan] = rows[0]['QUERY PLAN'] as [
        { Plan: PlanNode; 'Execution Time': number; 'Planning Time': number },
      ];
      const whole = new Set<string>();
      const visit = (node: PlanNode) => {
        if (/Seq Scan/.test(node['Node Type']) && node['Relation Name']) {
          whole.add(node['Relation Name']);
        }
        node.Plans?.forEach(visit);
      };
      visit(plan.Plan);
      return {
        ms: plan['Execution Time'],
        planning: plan['Planning Time'],
        rows: plan.Plan['Actual Rows'] ?? 0,
        whole: [...whole],
      };
    } finally {
      await db.query('ROLLBACK');
    }
  };

  // Says how long `run` takes, as the app waits for it, and each of its
  // statements; answers the time half of the runs stay under.
  const measure = async (
    name: string,
    run: () => Promise<unknown>,
    times = 15,
  ): Promise<number> => {
    await run();
    const took: number[] = [];
    for (let i = 0; i < times; i++) {
      const start = performance.now();
      await run();
      took.push(performance.now() - start);
    }
    took.sort((a, b) => a - b);
    const median = took[Math.floor(took.length / 2)];
    const slowest = took[took.length - 1];
    say(`\n### ${name}\n`);
    say(
      `Half of ${times} runs under ${median.toFixed(1)} ms; the slowest, ${slowest.toFixed(1)} ms.\n`,
    );
    say('| Statement | ms | planning | rows | read whole |');
    say('| --- | ---: | ---: | ---: | --- |');
    for (const sent of await sentBy(run)) {
      const { ms, planning, rows, whole } = await planOf(sent);
      const from = /(?:FROM|DELETE FROM)\s+"(?:public"\.")?(\w+)"/.exec(
        sent.text,
      );
      say(
        `| ${sent.text.trim().split(/\s/)[0]} ${from?.[1] ?? ''} | ${ms.toFixed(1)} | ${planning.toFixed(1)} | ${rows} | ${whole.join(', ') || '-'} |`,
      );
    }
    return median;
  };

  const viewer = (change: Partial<AdViewer> = {}): AdViewer => ({
    userId: 'u-150000',
    profileId: 'p-150000',
    language: 'es',
    country: 'ES',
    interests: [],
    objects: false,
    ...change,
  });

  beforeAll(async () => {
    await db.connect();
    const { rows } = await db.query('SELECT count(*)::int AS n FROM "users"');
    if (rows[0].n > 0) throw new Error('This database has people in it');
    // The data is right by the way it is made: no need to check each row.
    await db.query('SET session_replication_role = replica');
    const started = performance.now();
    await db.query(`
      INSERT INTO "users" ("id", "email", "locale", "dateOfBirth", "lastSeenAt",
                           "createdAt", "updatedAt")
      SELECT 'u-' || i, 'u' || i || '@example.com',
             (CASE WHEN i % 3 = 0 THEN 'en' ELSE 'es' END)::"Locale",
             DATE '1970-01-01' + (i % 12000),
             now() - make_interval(days => i % 90),
             now() - make_interval(days => 90 + i % 400), now()
      FROM generate_series(1, ${PEOPLE}) i`);
    await db.query(`
      INSERT INTO "user_settings" ("id", "userId", "country", "updatedAt")
      SELECT 's-' || i, 'u-' || i,
             (ARRAY['ES','MX','AR','FR','US',NULL])[1 + i % 6], now()
      FROM generate_series(1, ${PEOPLE}) i`);
    await db.query(`
      INSERT INTO "profiles" ("id", "userId", "username", "accountType",
                              "verificationLevel", "updatedAt")
      SELECT 'p-' || i, 'u-' || i, 'person' || i,
             (CASE WHEN i <= ${CAMPAIGNS} THEN 'BUSINESS' ELSE 'PERSONAL' END)::"AccountType",
             (CASE WHEN i <= ${CAMPAIGNS} THEN 'BUSINESS' ELSE 'BASIC' END)::"VerificationLevel",
             now()
      FROM generate_series(1, ${PEOPLE}) i`);
    await db.query(`
      INSERT INTO "company_verifications" ("id", "profileId", "status", "kind",
        "legalName", "domainToken", "decidedAt", "updatedAt")
      SELECT 'v-' || i, 'p-' || i, 'APPROVED', 'COMPANY', 'Company ' || i, 't',
             now(), now()
      FROM generate_series(1, ${CAMPAIGNS}) i`);
    // The posts advertised, among others.
    const all = CAMPAIGNS + CAMPAIGNS_OVER;
    await db.query(`
      INSERT INTO "posts" ("id", "profileId", "type", "moderationPassedAt",
                           "updatedAt")
      SELECT 'post-' || i, 'p-' || (1 + i % ${CAMPAIGNS}),
             (CASE WHEN i % 4 = 0 THEN 'FRAME' ELSE 'POST' END)::"PostType",
             now(), now()
      FROM generate_series(1, ${Math.max(all * ADS_EACH, 100_000)}) i`);
    await db.query(`
      INSERT INTO "ad_campaigns" ("id", "profileId", "name", "objective",
                                  "status", "updatedAt")
      SELECT 'c-' || i, 'p-' || (1 + i % ${CAMPAIGNS}), 'Campaign', 'REACH',
             (CASE WHEN i <= ${CAMPAIGNS} THEN 'ACTIVE' ELSE 'COMPLETED' END)::"AdCampaignStatus",
             now()
      FROM generate_series(1, ${all}) i`);
    // Half of them for anyone, the rest for one country; one in five in
    // Spanish only; one in four on a topic.
    await db.query(`
      INSERT INTO "ad_sets" ("id", "campaignId", "name", "budgetType",
        "budgetCents", "startsOn", "endsOn", "countries", "languages", "topics",
        "placements", "updatedAt")
      SELECT 'as-' || i, 'c-' || i, 'Set', 'DAILY', 100000,
             d."day" - 5, d."day" + 20,
             CASE WHEN i % 2 = 0 THEN ARRAY[]::text[]
                  ELSE ARRAY[(ARRAY['ES','MX','AR','FR','US'])[1 + i % 5]] END,
             CASE WHEN i % 5 = 0 THEN ARRAY['es']::"Locale"[]
                  ELSE ARRAY[]::"Locale"[] END,
             CASE WHEN i % 4 = 0 THEN ARRAY['travel'] ELSE ARRAY[]::text[] END,
             ARRAY['FEED','FRAMES','STORIES']::"AdPlacement"[], now()
      FROM generate_series(1, ${all}) i
      CROSS JOIN LATERAL (
        SELECT (now() AT TIME ZONE 'utc')::date
               - CASE WHEN i <= ${CAMPAIGNS} THEN 0 ELSE 25 END AS "day") d`);
    await db.query(`
      INSERT INTO "ads" ("id", "adSetId", "name", "postId", "political",
        "politicalDeclaredAt", "reviewStatus", "updatedAt")
      SELECT 'a-' || i, 'as-' || (1 + (i - 1) / ${ADS_EACH}), 'Ad', 'post-' || i,
             false, now(), 'APPROVED', now()
      FROM generate_series(1, ${all * ADS_EACH}) i`);
    // Each number gives another person, ad and day: none twice.
    await db.query(`
      INSERT INTO "ad_impressions" ("id", "adId", "userId", "day", "placement",
                                    "views")
      SELECT 'i-' || i, 'a-' || (1 + (i * 7919::bigint) % ${all * ADS_EACH}),
             'u-' || (1 + (i * 104729::bigint) % ${PEOPLE}),
             (now() AT TIME ZONE 'utc')::date - (i % ${DAYS_OF_VIEWS})::int,
             'FEED', 1 + (i % 3)::int
      FROM generate_series(1, ${VIEWS}) i
      ON CONFLICT DO NOTHING`);
    await db.query(`
      INSERT INTO "hidden_advertisers" ("userId", "profileId")
      SELECT 'u-150001', 'p-' || i FROM generate_series(1, 200) i`);
    await db.query('SET session_replication_role = origin');
    await db.query('VACUUM ANALYZE');
    const kept = await db.query(
      'SELECT count(*)::int AS n FROM "ad_impressions"',
    );
    say('## What ads take of the database\n');
    say(
      `${PEOPLE} people, ${CAMPAIGNS} campaigns on the air with ${ADS_EACH} ads each, ${CAMPAIGNS_OVER} over, ${kept.rows[0].n} rows of who saw what. Made in ${Math.round((performance.now() - started) / 1000)} s.`,
    );
  });

  afterAll(async () => {
    await db.end();
    await prisma.$disconnect();
  });

  it('chooses the ads of a page', async () => {
    const pages = {
      'The ads of a page of the feed': () =>
        delivery.candidates(viewer(), 'FEED', ['post-90000']),
      'Those of Frames': () =>
        delivery.candidates(viewer(), 'FRAMES', ['post-90000']),
      'Of someone who objects to being chosen by context': () =>
        delivery.candidates(viewer({ objects: true, country: null }), 'FEED', [
          'post-90000',
        ]),
      'Of someone who hid 200 advertisers': () =>
        delivery.candidates(
          viewer({ userId: 'u-150001', profileId: 'p-150001' }),
          'FEED',
          ['post-90000'],
        ),
    };
    const took: Record<string, number> = {};
    for (const [name, page] of Object.entries(pages)) {
      expect(await page()).not.toHaveLength(0);
      took[name] = await measure(name, page);
    }
    for (const [name, ms] of Object.entries(took)) {
      expect(ms, name).toBeLessThan(BUDGET_MS.choose);
    }
  });

  it('charges the view of an ad', async () => {
    // Another person each time, of those the ad reaches: a view counts once
    // a day of each.
    let next = 100_000;
    const ms = await measure('A view of an ad', async () => {
      next += 1;
      const userId = `u-${next}`;
      await delivery.keepGiven(['a-4'], userId, 'FEED');
      expect(await delivery.recordView('a-4', userId, 'FEED')).toEqual({
        success: true,
      });
    });
    expect(ms).toBeLessThan(BUDGET_MS.view);
  });

  it('counts the people there are to reach, by country and language', async () => {
    const reach = new EstimatePromotionReachQuery(prisma, {
      get: async () => undefined,
      set: async () => undefined,
    } as never);
    const ms = await measure(
      'People by country and language, counted every ten minutes at most',
      () => reach.execute(5, 7),
      5,
    );
    expect(ms).toBeLessThan(BUDGET_MS.audience);
  });

  it('looks for views that were not real', async () => {
    const none = await measure(
      'Views that were not real, each hour, with none',
      () => falseViews.takeOff(),
      5,
    );
    await db.query(
      `UPDATE "users" SET "botLabeledAt" = now() WHERE "id" IN
       (SELECT 'u-' || (120000 + i) FROM generate_series(1, 30) i)`,
    );
    await db.query('ANALYZE "users"');
    const start = performance.now();
    await falseViews.takeOff();
    say(
      `\nWith 30 accounts labelled as automated, a run of 50 campaigns: ${(performance.now() - start).toFixed(0)} ms.`,
    );
    expect(none).toBeLessThan(BUDGET_MS.falseViews);
  });

  it('erases who saw what once it is of no use', async () => {
    const statements = await sentBy(() => delivery.purgeOldImpressions());
    say('\n### Who saw what, erased each night, with nothing to erase\n');
    for (const sent of statements) {
      const { ms, whole } = await planOf(sent);
      say(`${ms.toFixed(0)} ms; read whole: ${whole.join(', ') || '-'}`);
      expect(ms).toBeLessThan(BUDGET_MS.erase);
    }
  });
});
