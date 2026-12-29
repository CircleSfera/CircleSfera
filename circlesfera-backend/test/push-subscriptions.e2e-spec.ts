import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { PushService } from '../src/push/push.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

// No name is looked up here: every address leads to a public host.
vi.mock('../src/push/push-endpoint.js', async (actual) => ({
  ...(await actual<typeof import('../src/push/push-endpoint.js')>()),
  leadsToPublicHost: async () => true,
}));

// Whose a saved address is, only the database can tell.
describe('The browsers of a person (e2e)', () => {
  const prisma = new PrismaService(process.env.DATABASE_URL ?? '');
  const push = new PushService(
    prisma,
    { get: () => undefined } as never,
    {} as never,
  );
  const people: string[] = [];

  beforeAll(async () => {
    for (const who of ['one', 'two']) {
      const { id } = await prisma.user.create({
        data: { email: `push_${who}_${uniqueSuffix()}@example.com` },
      });
      people.push(id);
    }
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: people } } });
    await prisma.$disconnect();
  });

  const browser = () => ({
    endpoint: `https://push.example.com/${randomUUID()}`,
    keys: { p256dh: randomUUID(), auth: randomUUID() },
  });
  const saved = (endpoint: string) =>
    prisma.pushSubscription.findUnique({
      where: { endpoint },
      select: { userId: true, p256dh: true, auth: true },
    });

  it('a browser two people use is of the one who subscribed last', async () => {
    const shared = browser();
    for (const userId of [...people, people[0]]) {
      await push.subscribe(userId, shared);
      expect(await saved(shared.endpoint)).toEqual({ userId, ...shared.keys });
    }
  });

  it('an address sent with other keys stays whose it was; its own person may change them', async () => {
    const own = browser();
    await push.subscribe(people[0], own);
    const other = { endpoint: own.endpoint, keys: browser().keys };

    await expect(push.subscribe(people[1], other)).rejects.toMatchObject({
      status: 400,
    });
    await push.unsubscribe(people[1], own.endpoint);
    expect(await saved(own.endpoint)).toEqual({
      userId: people[0],
      ...own.keys,
    });

    await push.subscribe(people[0], other);
    expect(await saved(own.endpoint)).toEqual({
      userId: people[0],
      ...other.keys,
    });
  });

  it('a browser that subscribes several times at once is saved once', async () => {
    const own = browser();
    await Promise.all([1, 2, 3].map(() => push.subscribe(people[0], own)));
    expect(await saved(own.endpoint)).toEqual({
      userId: people[0],
      ...own.keys,
    });
  });
});
