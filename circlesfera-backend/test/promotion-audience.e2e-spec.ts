import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EstimatePromotionReachQuery } from '../src/creator/use-cases/promotions/queries/estimate-promotion-reach.query.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  createPlatformPlan,
  createPlatformSubscription,
  createProfile,
  createUser,
} from './factories/index.js';
import { generateTestSuffix } from './factories/user.factory.js';

// The people a promotion can reach, sold to creators as an exact figure,
// must be the people the feed shows it to. The feed decides per
// Profile (FeedService.injectPromotions): a Profile whose plan leaves promoted
// posts out sees none, the person's other Profiles still do. The figure counts
// people, as views and peopleReached do (once per person a day), so a person
// with a plain Profile is counted once whatever their other Profiles hold.
// Each person here gets a country of their own, a code no real person has,
// so the count of that country says whether that one person was counted.
const prisma = new PrismaService(process.env.DATABASE_URL as string);
const query = new EstimatePromotionReachQuery(prisma, {
  get: async () => undefined,
  set: async () => undefined,
} as never);
const audienceByCountry = (sensitive = false) =>
  (
    query as unknown as {
      audienceByCountry(
        sensitive: boolean,
      ): Promise<Record<string, { es?: number; en?: number }>>;
    }
  ).audienceByCountry(sensitive);

describe('Promotion audience by Profile (e2e)', () => {
  const tag = `zz-${generateTestSuffix()}`;
  const country = (who: string) => `${tag}-${who}`;
  const userIds: string[] = [];
  const subscriptionIds: string[] = [];
  let planId: string;
  let byCountry: Awaited<ReturnType<typeof audienceByCountry>>;

  const ofAge = new Date('1990-03-10T00:00:00Z');
  const tenYearsAgo = new Date(Date.now() - 10 * 365 * 24 * 60 * 60 * 1000);

  async function person(
    who: string,
    profiles: Array<'plain' | 'premium' | 'banned' | 'suspended'>,
    dateOfBirth: Date | null = ofAge,
  ) {
    const user = await createUser(prisma, { dateOfBirth: ofAge });
    userIds.push(user.id);
    await prisma.user.update({ where: { id: user.id }, data: { dateOfBirth } });
    await prisma.userSettings.update({
      where: { userId: user.id },
      data: { country: country(who) },
    });
    for (const kind of profiles) {
      const profile = await createProfile(prisma, user.id);
      if (kind === 'premium') {
        const sub = await createPlatformSubscription(prisma, user.id, planId, {
          profileId: profile.id,
        });
        subscriptionIds.push(sub.id);
      }
      if (kind === 'banned') {
        await prisma.profile.update({
          where: { id: profile.id },
          data: { isAccountBanned: true },
        });
      }
      if (kind === 'suspended') {
        await prisma.profile.update({
          where: { id: profile.id },
          data: { suspendedUntil: new Date(Date.now() + 86_400_000) },
        });
      }
    }
  }

  beforeAll(async () => {
    const plan = await createPlatformPlan(prisma, {
      features: ['verified_badge', 'no_promoted_content', 'profile_colour'],
    });
    planId = plan.id;

    await person('premium-and-plain', ['premium', 'plain']);
    await person('premium-only', ['premium']);
    await person('two-plain', ['plain', 'plain']);
    await person('objects', ['plain']);
    await prisma.adContextObjection.create({
      data: { userId: userIds.at(-1) as string },
    });
    await person('in-english', ['plain']);
    await prisma.user.update({
      where: { id: userIds.at(-1) },
      data: { locale: 'en' },
    });
    await person('minor', ['plain'], tenYearsAgo);
    await person('no-birth-date', ['plain'], null);
    await person('banned-plain-and-premium', ['banned', 'premium']);
    await person('suspended-plain-only', ['suspended']);

    byCountry = await audienceByCountry();
  });

  afterAll(async () => {
    await prisma.platformSubscription.deleteMany({
      where: { id: { in: subscriptionIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    // Without the plan's id the filter would be empty and match every plan.
    if (planId) await prisma.platformPlan.deleteMany({ where: { id: planId } });
    await prisma.$disconnect();
  });

  it('counts a person whose plain Profile sees promotions though their other Profile is Premium, once', () => {
    expect(byCountry[country('premium-and-plain')]).toEqual({ es: 1 });
  });

  it('counts a person with two plain Profiles once: the figure is people, not Profiles', () => {
    expect(byCountry[country('two-plain')]).toEqual({ es: 1 });
  });

  it('counts whoever objects to ads chosen by context in no country', () => {
    expect(byCountry[country('objects')]).toBeUndefined();
    expect(byCountry[''].es).toBeGreaterThanOrEqual(1);
  });

  it('counts each person in the language they use the app in', () => {
    expect(byCountry[country('in-english')]).toEqual({ en: 1 });
  });

  it('does not count a person whose only Profile is Premium', () => {
    expect(byCountry[country('premium-only')]).toBeUndefined();
  });

  it('does not count a person whose only Profile without a plan cannot open the feed (banned or suspended)', () => {
    expect(byCountry[country('banned-plain-and-premium')]).toBeUndefined();
    expect(byCountry[country('suspended-plain-only')]).toBeUndefined();
  });

  it('counts for a sensitive post only the people who allow that content', async () => {
    await prisma.userSettings.updateMany({
      where: { country: country('two-plain') },
      data: { contentPreference: 'MATURE' },
    });
    const sensitive = await audienceByCountry(true);
    expect(sensitive[country('two-plain')]).toEqual({ es: 1 });
    expect(sensitive[country('premium-and-plain')]).toBeUndefined();
    // Any other post still reaches them.
    const everyone = await audienceByCountry();
    expect(everyone[country('two-plain')]).toEqual({ es: 1 });
    expect(everyone[country('premium-and-plain')]).toEqual({ es: 1 });
  });

  it('still counts no minor and no account without a date of birth', () => {
    expect(byCountry[country('minor')]).toBeUndefined();
    expect(byCountry[country('no-birth-date')]).toBeUndefined();
  });
});
