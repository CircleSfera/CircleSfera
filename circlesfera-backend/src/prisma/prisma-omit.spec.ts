import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { CLIENT_OMIT } from './prisma.service.js';

// A pool that answers every query with no rows and keeps the SQL it was sent:
// the real Prisma client builds the queries, no database is needed.
class RecordingPool extends pg.Pool {
  readonly sql: string[] = [];
  // pg's query has many overloads; only the config form is sent here.
  override query(config: any): any {
    this.sql.push(typeof config === 'string' ? config : config.text);
    return Promise.resolve({ fields: [], rows: [], rowCount: 0 });
  }
}

const pool = new RecordingPool();
const prisma = new PrismaClient({
  adapter: new PrismaPg(pool),
  omit: CLIENT_OMIT,
});

async function sqlOf(read: () => Promise<unknown>): Promise<string> {
  pool.sql.length = 0;
  await read();
  return pool.sql.join('\n');
}

afterAll(async () => {
  await prisma.$disconnect();
});

describe('the reads of an account, through the real Prisma client', () => {
  it('leave out the date of birth, unless asked for by name', async () => {
    const where = { id: 'u1' };
    const [plain, withProfiles, named] = [
      await sqlOf(() => prisma.user.findMany({ where })),
      await sqlOf(() =>
        prisma.user.findMany({ where, include: { profiles: true } }),
      ),
      await sqlOf(() =>
        prisma.user.findMany({ where, select: { dateOfBirth: true } }),
      ),
    ];
    for (const sql of [plain, withProfiles]) {
      expect(sql).toContain('"identityVerifiedAt"');
      expect(sql).not.toContain('"dateOfBirth"');
    }
    expect(named).toContain('"dateOfBirth"');
  });
});

describe('the reads of a recovery code, through the real Prisma client', () => {
  it('leave out what it is found by', async () => {
    const sql = await sqlOf(() =>
      prisma.recoveryCode.findMany({ where: { signInId: 's1' } }),
    );
    expect(sql).toContain('"usedAt"');
    expect(sql).not.toContain('"codeHash"');
  });
});

describe('the reads of a second step reset, through the real Prisma client', () => {
  it('leave out what its link is found by and what staff wrote', async () => {
    const sql = await sqlOf(() =>
      prisma.secondStepReset.findMany({ where: { signInId: 's1' } }),
    );
    expect(sql).toContain('"endsAt"');
    expect(sql).not.toMatch(/"tokenHash"|"checks"|"note"/);
  });
});

describe('the reads of a post, through the real Prisma client', () => {
  it("leave out the post's topic by default, also inside a relation", async () => {
    const direct = await sqlOf(() =>
      prisma.post.findMany({ where: { id: 'p1' } }),
    );
    expect(direct).toContain('"caption"');
    expect(direct).not.toContain('"topic"');

    const nested = await sqlOf(() =>
      prisma.profile.findMany({
        where: { id: 'pr1' },
        include: { posts: true },
      }),
    );
    expect(nested).toContain('"caption"');
    expect(nested).not.toContain('"topic"');
  });

  it("leave out moderation's note on content, unless asked for by name", async () => {
    for (const read of [
      () => prisma.post.findMany({ where: { id: 'x' } }),
      () => prisma.story.findMany({ where: { id: 'x' } }),
      () => prisma.comment.findMany({ where: { id: 'x' } }),
      () =>
        prisma.highlightStory.findMany({
          where: { id: 'x' },
          include: { story: true },
        }),
    ]) {
      const sql = await sqlOf(read);
      expect(sql).toContain('SELECT');
      expect(sql).not.toContain('"moderationNote"');
    }
    expect(
      await sqlOf(() =>
        prisma.story.findMany({
          where: { id: 'x' },
          omit: { moderationNote: false },
        }),
      ),
    ).toContain('"moderationNote"');
  });

  it('carry it only where it is asked for by name', async () => {
    const selected = await sqlOf(() =>
      prisma.post.findMany({ where: { id: 'p1' }, select: { topic: true } }),
    );
    expect(selected).toContain('"topic"');

    const optedIn = await sqlOf(() =>
      prisma.post.findMany({ where: { id: 'p1' }, omit: { topic: false } }),
    );
    expect(optedIn).toContain('"topic"');
  });
});
