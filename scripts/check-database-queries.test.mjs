// Run from circlesfera-backend, with its Prisma client generated:
//   node --test ../scripts/check-database-queries.test.mjs
//
// Each query is written in a file that exists only here, read with the types
// of the backend's own client.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import ts from '@circlesfera/typescript-classic';
import { checkQueries, configOf } from './check-database-queries.mjs';

const { options } = configOf(process.cwd());
const FILE = resolve(process.cwd(), 'src/queries.sample.ts').replaceAll(
  '\\',
  '/',
);

// `file:line what`, where only what matters here.
const withoutPlace = (part) => part.replace(/^\S+ /, '');

function check(body) {
  const source = `import type { Prisma, PrismaClient } from '@prisma/client';
declare const db: PrismaClient;
declare const maybe: PrismaClient | undefined;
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
    unread: unread.map(withoutPlace),
    problems: problems.map(withoutPlace),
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
  const column = some ? 'url' as const : 'standardUrl' as const;
  const named = <C extends string>(name: C) =>
    ({ [name]: { contains: id } }) as { [K in C]?: { contains: string } };
  await db.postMedia.findMany({ where: { OR: [{ [column]: id }, named('thumbnailUrl')] } });
`);
  assert.deepEqual(problems, []);
  assert.equal(calls, 4);
  assert.deepEqual(unread, []);
});

test('a date beside a wrong field does not hide it', () => {
  const { problems } = check(`
  const built = { nobody: id, createdAt: { lt: new Date() } };
  await db.post.findMany({ where: { ...built } });
  const rows = ids.map((followerId) => ({ followerId, followingId: id, createdAt: new Date(), since: 1 }));
  await db.follow.createMany({ data: rows });
  const whole = { where: { id }, data: { deletedAt: new Date(), gone: true } };
  await maybe?.post.updateMany(whole);
`);
  assert.deepEqual(problems.sort(), [
    'FollowCreateManyArgs.data[].since',
    'PostFindManyArgs.where.nobody',
    'PostUpdateManyArgs.data.gone',
  ]);
});

test('finds a value a closed list does not have, and a computed field', () => {
  const { problems } = check(`
  await db.post.count({ where: { visibility: 'EVERYONE' } as any });
  const order = { createdAt: some ? 'desc' : 'down' } as const;
  await db.post.findMany({ orderBy: order as never });
  const column = some ? 'url' as const : 'address' as const;
  await db.postMedia.findMany({ where: { [column]: id } });
  const named = <C extends string>(name: C) =>
    ({ [name]: { contains: id } }) as { [K in C]?: { contains: string } };
  await db.postMedia.findMany({ where: { OR: [named('picture')] } });
`);
  assert.deepEqual(problems.sort(), [
    "PostCountArgs.where.visibility = 'EVERYONE'",
    "PostFindManyArgs.orderBy.createdAt = 'down'",
    'PostMediaFindManyArgs.where.OR[].picture',
    'PostMediaFindManyArgs.where.address',
  ]);
});

test('says what it cannot read, and leaves other functions alone', () => {
  const { calls, unread, problems } = check(`
  await db.post.count({ where: loose });
  const record: Record<string, unknown> = { nobody: id };
  await db.post.count({ where: record });
  await db.post.count({ where: { id, ...(record as object as { profile: any }) } });
  await db.post.count({ where: { [id]: id } });
  const list = { count: (options: { anything: string }) => options };
  list.count({ anything: id });
  new Map([[id, 1]]).delete(id);
`);
  assert.deepEqual(problems, []);
  assert.equal(calls, 4);
  assert.deepEqual(unread, [
    'PostCountArgs.where',
    'PostCountArgs.where',
    'PostCountArgs.where',
    'PostCountArgs.where',
  ]);
});
