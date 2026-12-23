// Run from circlesfera-backend, with its Prisma client generated:
//   node --test ../scripts/check-database-queries.test.mjs
//
// Each query is written in a file that exists only here, read with the types
// of the backend's own client.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript-classic';
import { checkQueries, configOf } from './check-database-queries.mjs';

const { options } = configOf(process.cwd());
const FILE = resolve(process.cwd(), 'src/queries.sample.ts').replaceAll(
  '\\',
  '/',
);

function check(body) {
  const source = `import type { Prisma, PrismaClient } from '@prisma/client';
declare const db: PrismaClient;
declare const id: string;
declare const ids: string[];
declare const some: boolean;
declare const loose: any;
export async function sample() {
${body}
}
`;
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile, getSourceFile } = host;
  const isSample = (path) => path.replaceAll('\\', '/') === FILE;
  host.fileExists = (path) => isSample(path) || fileExists(path);
  host.readFile = (path) => (isSample(path) ? source : readFile(path));
  host.getSourceFile = (path, ...rest) =>
    isSample(path)
      ? ts.createSourceFile(path, source, options.target, true)
      : getSourceFile(path, ...rest);
  const { calls, unread, problems } = checkQueries(
    ts.createProgram([FILE], options, host),
    isSample,
  );
  return {
    calls,
    unread,
    problems: problems.map((problem) => problem.replace(/^.* /, '')),
  };
}

test('finds a field the schema does not have, however the query is written', () => {
  const { problems } = check(`
  const built = { visibility: 'PUBLIC' as const, author: { userId: id } };
  await db.post.findMany({ where: { ...built } });
  await db.post.findFirst({ where: some ? { id } : { writer: id } } as any);
  const select = { id: true, verificationLevel: true };
  await db.user.findUnique({ where: { id }, select } as never);
  const rows = ids.map((followerId) => ({ followerId, followingId: id, since: 1 }));
  await db.follow.createMany({ data: rows });
  const nested = { profile: { is: { isBanned: false } } };
  await db.post.count({ where: { AND: [{ id }, nested] } });
  const either = some ? { nobody: id } : undefined;
  await db.post.count({ where: either ?? { id } });
`);
  assert.deepEqual(problems.sort(), [
    'FollowCreateManyArgs.data[].since',
    'PostCountArgs.where.AND[].profile.is.isBanned',
    'PostCountArgs.where.nobody',
    'PostFindFirstArgs.where.writer',
    'PostFindManyArgs.where.author',
    'UserFindUniqueArgs.select.verificationLevel',
  ]);
});

test('takes the queries that name what there is', () => {
  const { calls, unread, problems } = check(`
  const mine: Prisma.PostWhereInput = { profile: { userId: id } };
  await db.post.findMany({
    where: { ...mine, id: { in: [...new Set(ids)] }, createdAt: { lt: new Date() } },
    select: { id: true, media: { take: 1, select: { url: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  await db.$transaction((tx) => tx.post.updateMany({
    where: some ? { id } : { profileId: id },
    data: { ...(some && { caption: 'x' }), deletedAt: null },
  }));
  await db.user.findUnique({ where: { id }, ...(some ? { select: { id: true } } : {}) });
`);
  assert.deepEqual(problems, []);
  assert.equal(calls, 3);
  assert.equal(unread, 0);
});

test('counts what it cannot read, and leaves other functions alone', () => {
  const { calls, unread, problems } = check(`
  await db.post.count({ where: loose });
  const list = { count: (options: { anything: string }) => options };
  list.count({ anything: id });
  new Map([[id, 1]]).delete(id);
`);
  assert.deepEqual(problems, []);
  assert.equal(calls, 1);
  assert.equal(unread, 1);
});
