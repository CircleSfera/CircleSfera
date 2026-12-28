import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { WhoStaysService } from '../src/admin/who-stays.service.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createUserWithProfile } from './factories/index.js';

const DAY_MS = 86_400_000;
const daysAgo = (days: number) =>
  new Date((Math.floor(Date.now() / DAY_MS) - days) * DAY_MS);

// Who joined eight days ago is counted a week later: those who were here on
// the seventh day, and not those last seen before it.
describe('Who stays (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const userIds: string[] = [];

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
  }, 120_000);

  afterAll(async () => {
    try {
      await prisma?.user.deleteMany({ where: { id: { in: userIds } } });
      await prisma?.joinedDay.deleteMany({
        where: { day: { in: [daysAgo(8), daysAgo(1)] } },
      });
    } finally {
      await app?.close();
    }
  });

  it('counts who was here on the day, once', async () => {
    const joined = daysAgo(8);
    const person = async (
      lastSeenAt: Date,
      over: { isActive?: boolean; isTestAccount?: boolean } = {},
    ) => {
      const { user } = await createUserWithProfile(prisma);
      userIds.push(user.id);
      await prisma.user.update({
        where: { id: user.id },
        data: { createdAt: joined, lastSeenAt, ...over },
      });
    };
    await person(daysAgo(1));
    await person(new Date());
    await person(new Date(daysAgo(1).getTime() - 1));
    await person(new Date(), { isActive: false });
    await person(new Date(), { isTestAccount: true });
    await prisma.joinedDay.deleteMany({ where: { day: joined } });
    await prisma.joinedDay.create({ data: { day: joined, people: 4 } });

    // Who was here is only looked at in the first hours of the day.
    vi.useFakeTimers({
      now: daysAgo(0).getTime() + 10 * 60_000,
      toFake: ['Date'],
    });
    onTestFinished(() => void vi.useRealTimers());
    const service = app.get(WhoStaysService);
    await service.countDue();
    const kept = () =>
      prisma.joinedDay.findUniqueOrThrow({ where: { day: joined } });
    expect(await kept()).toMatchObject({
      people: 4,
      after1: null,
      after7: 2,
      after30: null,
    });

    await person(new Date());
    await service.countDue();
    expect(await kept()).toMatchObject({ after7: 2 });
  });
});
