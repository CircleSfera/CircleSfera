import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RecordPromotionInteractionUseCase } from '../src/creator/use-cases/promotions/commands/record-promotion-interaction.use-case.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createPost, createProfile, createUser } from './factories/index.js';

// What a paid promotion is charged for its views, on the real database: the
// price depends on how many views its row has had, read and written under the
// row's lock, so views that arrive together must not skip or repeat a cent.
const prisma = new PrismaService(process.env.DATABASE_URL as string);
const useCase = new RecordPromotionInteractionUseCase(prisma);

describe('Charging a promotion for its views (e2e)', () => {
  const VIEWERS = 24;
  const userIds: string[] = [];
  let ownerId: string;
  let postId: string;
  let viewers: string[];

  async function person(): Promise<string> {
    const user = await createUser(prisma, {
      dateOfBirth: new Date('1990-03-10T00:00:00Z'),
    });
    userIds.push(user.id);
    return user.id;
  }

  // A running promotion the feed has given to every viewer.
  const running = async (budgetCents: number, dailyBudgetCents: number) => {
    const promotion = await prisma.promotion.create({
      data: {
        userId: ownerId,
        targetType: 'POST',
        targetId: postId,
        budgetCents,
        dailyBudgetCents,
        status: 'ACTIVE',
        endDate: new Date(Date.now() + 7 * 86_400_000),
      },
    });
    await prisma.promotionView.createMany({
      data: viewers.map((userId) => ({
        promotionId: promotion.id,
        userId,
        day: new Date(),
        views: 0,
      })),
    });
    return promotion;
  };

  // They have no Profile here, so there is no block or mute of theirs to find.
  const view = (id: string, userId: string) =>
    useCase.recordView(id, { userId, profileId: 'none' });

  const state = (id: string) =>
    prisma.promotion.findUniqueOrThrow({
      where: { id },
      select: {
        budgetCents: true,
        spentTodayCents: true,
        reach: true,
        status: true,
      },
    });

  beforeAll(async () => {
    ownerId = await person();
    const profile = await createProfile(prisma, ownerId);
    postId = (await createPost(prisma, profile.id)).id;
    await prisma.post.update({
      where: { id: postId },
      data: { moderationPassedAt: new Date() },
    });
    viewers = [];
    for (let at = 0; at < VIEWERS; at += 1) viewers.push(await person());
  });

  afterAll(async () => {
    try {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  it('charges a cent for every two people who see it', async () => {
    const { id } = await running(1000, 500);

    await view(id, viewers[0]);
    expect(await state(id)).toMatchObject({ reach: 1, budgetCents: 1000 });
    await view(id, viewers[1]);
    expect(await state(id)).toEqual({
      reach: 2,
      budgetCents: 999,
      spentTodayCents: 1,
      status: 'ACTIVE',
    });

    // Seen again the same day: neither counted nor charged.
    await view(id, viewers[0]);
    expect(await state(id)).toMatchObject({ reach: 2, budgetCents: 999 });
  });

  it('charges nothing while the bank disputes its payment', async () => {
    const { id } = await running(1000, 500);
    await prisma.promotion.update({
      where: { id },
      data: { disputedAt: new Date() },
    });

    await Promise.all(viewers.map((viewer) => view(id, viewer)));

    expect(await state(id)).toMatchObject({ reach: 0, budgetCents: 1000 });
  });

  it('charges the same when the people see it at once', async () => {
    const { id } = await running(1000, 500);

    await Promise.all(viewers.map((viewer) => view(id, viewer)));

    expect(await state(id)).toMatchObject({
      reach: VIEWERS,
      budgetCents: 1000 - VIEWERS / 2,
      spentTodayCents: VIEWERS / 2,
    });
  });

  it('counts every view and every click when each person sees it and opens it at once, and a click only once', async () => {
    const { id } = await running(1000, 500);

    const answers = await Promise.all(
      viewers.flatMap((viewer) => [
        view(id, viewer),
        useCase.recordClick(id, viewer),
        useCase.recordClick(id, viewer),
      ]),
    );

    expect(answers.filter((answer) => answer.success)).toHaveLength(
      2 * VIEWERS,
    );
    expect(await state(id)).toMatchObject({ reach: VIEWERS });
    expect(
      await prisma.promotion.findUniqueOrThrow({
        where: { id },
        select: { clicks: true },
      }),
    ).toEqual({ clicks: VIEWERS });
  });

  it('never goes past the budget of the day, however many see it at once', async () => {
    const { id } = await running(1000, 5);

    await Promise.all(viewers.map((viewer) => view(id, viewer)));

    expect(await state(id)).toEqual({
      reach: 10,
      budgetCents: 995,
      spentTodayCents: 5,
      status: 'ACTIVE',
    });
  });

  it('ends when its whole budget is spent, and never owes', async () => {
    const { id } = await running(3, 500);

    await Promise.all(viewers.map((viewer) => view(id, viewer)));

    expect(await state(id)).toEqual({
      reach: 6,
      budgetCents: 0,
      spentTodayCents: 3,
      status: 'COMPLETED',
    });
  });
});
