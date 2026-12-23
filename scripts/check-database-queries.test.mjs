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
  await db.post.count({ where: { visibility: loose as 'PUBLIC' | 'HIDDEN' } as any });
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
    "PostCountArgs.where.visibility = 'HIDDEN'",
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

test('a cast, a later change or a helper type does not hide a field', () => {
  const { unread, problems } = check(`
  const later = {} as any;
  later.nobody = id;
  await db.post.count({ where: later });
  const record = { id } as Record<string, unknown>;
  await db.post.count({ where: record });
  const and = [];
  and.push({ nobody: id });
  await db.post.count({ where: { AND: and } as any });
  const lists = { id, AND: [] as any[] };
  await db.post.count({ where: lists });
  const args = { where: {} as any, take: 5 };
  await db.post.findMany(args);
  const anything = async (where: object) => db.post.count({ where });
  await anything({});
  const inside: { profile: { is: Record<string, unknown> } } = loose;
  await db.post.count({ where: { ...inside } });
  const part: { profile: Partial<{ nobody: string }> } = loose;
  await db.post.count({ where: { ...part } });
`);
  assert.deepEqual(problems.sort(), [
    'PostCountArgs.where.AND[].nobody',
    'PostCountArgs.where.profile.nobody',
  ]);
  assert.deepEqual(unread.sort(), [
    'PostCountArgs.where',
    'PostCountArgs.where',
    'PostCountArgs.where',
    'PostCountArgs.where.AND[]',
    'PostCountArgs.where.profile.is',
    'PostFindManyArgs.where',
  ]);
});

test('sees a client typed as any, an operation in brackets and listed names', () => {
  const { unread, problems } = check(`
  await loose.post.findMany({ where: { nobody: id } });
  await loose.post.count(loose);
  await db.post['findMany']({ where: { nobody: id } as any });
  await db.post.findMany({ distinct: ['nobody'] as any });
  await db.post.groupBy({ by: ['none'], _count: true } as any);
`);
  assert.deepEqual(unread, ['the client of findMany', 'the client of count']);
  assert.deepEqual(problems.sort(), [
    "PostFindManyArgs.distinct[] = 'nobody'",
    'PostFindManyArgs.where.nobody',
    "PostGroupByArgs.by[] = 'none'",
  ]);
});

test('takes a value as it is where it is used', () => {
  const { unread, problems } = check(`
  const asked = id as 'ALL' | 'PUBLIC';
  const visibility = loose.visibility as 'ALL' | 'PUBLIC';
  if (visibility !== 'ALL') await db.post.findMany({ where: { visibility } });
  if (asked !== 'ALL') await db.post.findMany({ where: { visibility: asked } });
  await db.user.updateMany({ data: { isActive: loose.status === 'active' } });
  await db.user.updateMany({ data: { isActive: loose instanceof Date } });
  await db.post.count({ where: { id: loose.id as string } });
  const chosen = loose.chosen as '' | 'PUBLIC';
  await db.post.count({ where: { visibility: chosen || 'PUBLIC' } });
  class Owner { #secret = 1; constructor(readonly profileId: string) {} name() { return id; } }
  await db.post.count({ where: { ...new Owner(id) } });
`);
  assert.deepEqual(problems, []);
  assert.deepEqual(unread, []);
});
