import type { AdLanguage } from '@circlesfera/shared';
import type { AdBudgetType, AdObjective, AdPlacement } from '@prisma/client';

// In-memory stand-in for the tables of the Ads Manager, for unit tests. It
// reads the filters as Prisma does (an undefined one matches everything), so
// a query that forgets whose campaign it reads finds somebody else's; and a
// `FOR UPDATE` on a row makes the next transaction that asks for it wait, so
// a limit counted without the lock is passed by two at the same moment.

export type FakeProfile = {
  id: string;
  userId: string;
  accountType: string;
  verificationLevel: string;
  privacyLevel: string;
  isAccountBanned: boolean;
  suspendedUntil: Date | null;
  // Their account, when a test closes it.
  user?: { isActive: boolean };
};
export type FakeCampaign = {
  id: string;
  profileId: string;
  name: string;
  objective: AdObjective;
  status: string;
  disputedAt: Date | null;
  spentCents?: number;
  createdAt: Date;
  updatedAt: Date;
};
export type FakePayment = {
  id: string;
  campaignId: string | null;
  userId: string | null;
  status: string;
  currency: string;
  budgetCents: number;
  budgetRaises?: unknown;
  vatCents: number | null;
  totalCents: number | null;
  termsVersion: string;
  termsAcceptedAt: Date;
  billingCountry: string;
  billingPostalCode: string | null;
  customerId: string | null;
  checkoutSessionId: string | null;
  refundBudgetCents: number | null;
  refundClaimedAt: Date | null;
  refundAttempts: number | null;
  refundSkippedAt: Date | null;
  refundSkippedReason: string | null;
  refundWaivedCents: number | null;
  refundedCents: number | null;
  creditNoteId: string | null;
  refundId: string | null;
  closedAt: Date | null;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};
export type FakeAdSet = {
  id: string;
  campaignId: string;
  name: string;
  budgetType: AdBudgetType;
  budgetCents: number;
  notChargedCents?: number;
  viewCount?: number;
  spentCents?: number;
  spendDay?: Date | null;
  spentTodayCents?: number;
  startsOn: Date;
  endsOn: Date;
  countries: string[];
  languages: AdLanguage[];
  topics: string[];
  placements: AdPlacement[];
  createdAt: Date;
  updatedAt: Date;
};
export type FakeAd = {
  id: string;
  adSetId: string;
  name: string;
  postId: string | null;
  destinationUrl: string | null;
  payerName: string | null;
  political: boolean;
  politicalDeclaredAt: Date;
  reviewStatus: string;
  submittedAt: Date | null;
  reviewedAt: Date | null;
  decidedVersion: Date | null;
  reviewedById: string | null;
  overturnedReviewerId: string | null;
  rejectionRule: string | null;
  rejectionReason: string | null;
  createdAt: Date;
  updatedAt: Date;
};
// What a filter looks for in another row.
const RELATIONS = ['profile', 'campaign', 'adSet', 'ad', 'post', 'transaction'];
// How an ad set starts: nobody has seen its ads.
const NOTHING_SPENT = {
  notChargedCents: 0,
  viewCount: 0,
  spentCents: 0,
  spendDay: null,
  spentTodayCents: 0,
} satisfies Partial<FakeAdSet>;
// How an ad starts: nobody has reviewed it.
export const NOT_REVIEWED = {
  reviewStatus: 'PENDING',
  submittedAt: null,
  reviewedAt: null,
  decidedVersion: null,
  reviewedById: null,
  overturnedReviewerId: null,
  rejectionRule: null,
  rejectionReason: null,
} satisfies Partial<FakeAd>;
// How a payment starts: nothing of it is given back.
export const NOT_GIVEN_BACK = {
  refundBudgetCents: null,
  refundClaimedAt: null,
  refundAttempts: null,
  refundSkippedAt: null,
  refundSkippedReason: null,
  refundWaivedCents: null,
  refundedCents: null,
  creditNoteId: null,
  refundId: null,
  closedAt: null,
} satisfies Partial<FakePayment>;
export type FakeImpression = {
  id: string;
  adId: string;
  userId: string;
  day: Date;
  placement: AdPlacement;
  views: number;
  clicked: boolean;
};
export type FakePost = {
  id: string;
  profileId: string;
  visibility: string;
  scheduledStatus: string;
  moderationStatus: string;
  moderationPassedAt: Date | null;
  deletedAt: Date | null;
  archivedAt: Date | null;
};

type Row = Record<string, unknown> & { id: string };
type Where = Record<string, unknown>;

type Order =
  Record<string, 'asc' | 'desc'> | Array<Record<string, 'asc' | 'desc'>>;

const comparable = (value: unknown) =>
  value instanceof Date ? value.getTime() : value;

// With no order asked for, as they were created.
function sorted(list: Row[], orderBy: Order = []): Row[] {
  const order = [orderBy].flat().flatMap((one) => Object.entries(one));
  return list.sort((a, b) => {
    for (const [field, direction] of order) {
      const [x, y] = [a, b].map((row) => comparable(row[field]) as number);
      if (x !== y) return x < y === (direction === 'asc') ? -1 : 1;
    }
    return 0;
  });
}

export class FakeAdCampaigns {
  profiles: FakeProfile[] = [];
  campaigns: FakeCampaign[] = [];
  adSets: FakeAdSet[] = [];
  ads: FakeAd[] = [];
  posts: FakePost[] = [];
  payments: FakePayment[] = [];
  users: Array<Record<string, unknown> & { id: string }> = [];
  transactions: Array<Record<string, unknown> & { id: string }> = [];
  // None unless a test puts one.
  promotions: Array<Record<string, unknown> & { id: string }> = [];
  disputes: Array<Record<string, unknown> & { id: string }> = [];
  auditLogs: Array<Record<string, unknown> & { id: string }> = [];
  appeals: Array<Record<string, unknown> & { id: string }> = [];
  companies: Array<Record<string, unknown> & { profileId: string }> = [];

  hiddenAdvertisers: Array<{ id: string; userId: string; profileId: string }> =
    [];
  withdrawals: Array<Record<string, unknown> & { id: string }> = [];
  impressions: FakeImpression[] = [];
  dayStats: Array<Record<string, unknown> & { id: string }> = [];

  // The permission each search for another member of staff asked for, and
  // whether there is one.
  staffAsked: string[] = [];
  staffAlone = false;

  private made = 0;
  readonly held = new Map<string, Promise<void>>();

  // An id and a moment of its own for each row, later than the one before.
  stamp() {
    this.made++;
    const at = new Date(Date.UTC(2026, 0, 1) + this.made * 1000);
    return { id: `row-${this.made}`, createdAt: at, updatedAt: at };
  }

  private related(row: Row, name: string): Row | undefined {
    const from = {
      profile: [this.profiles, row.profileId],
      campaign: [this.campaigns, row.campaignId],
      adSet: [this.adSets, row.adSetId],
      ad: [this.ads, row.adId],
      post: [this.posts, row.postId],
      transaction: [this.transactions, row.transactionId],
    }[name] as [Row[], unknown] | undefined;
    return from?.[0].find((other) => other.id === from[1]);
  }

  // The rows a campaign, or a Profile, has of another table.
  private listed(row: Row, name: string): Row[] | undefined {
    if (name === 'adsHiddenBy') {
      return this.hiddenAdvertisers.filter(
        ({ profileId }) => profileId === row.id,
      );
    }
    if (name === 'ads') {
      return this.ads.filter(({ adSetId }) => adSetId === row.id);
    }
    if (name === 'impressions') {
      return this.impressions.filter(({ adId }) => adId === row.id);
    }
    const from = { adSets: this.adSets, payments: this.payments }[name] as
      | Row[]
      | undefined;
    return from?.filter((other) => other.campaignId === row.id);
  }

  private matches(row: Row, where: Where): boolean {
    return Object.entries(where).every(([key, wanted]) => {
      if (wanted === undefined) return true;
      if (key === 'OR') {
        return (wanted as Where[]).some((one) => this.matches(row, one));
      }
      if (key === 'AND') {
        return (wanted as Where[]).every((one) => this.matches(row, one));
      }
      if (key === 'NOT') return !this.matches(row, wanted as Where);
      if (key === 'user') {
        const person = this.users.find(({ id }) => id === row.userId);
        return this.matches(
          (row.user ?? {
            isActive: true,
            botLabeledAt: null,
            ...person,
          }) as Row,
          wanted as Where,
        );
      }
      if (RELATIONS.includes(key)) {
        const other = this.related(row, key);
        return !!other && this.matches(other, wanted as Where);
      }
      const { some, none } = (wanted ?? {}) as { some?: Where; none?: Where };
      if (some || none) {
        const has = (this.listed(row, key) ?? []).some((other) =>
          this.matches(other, (some ?? none) as Where),
        );
        return some ? has : !has;
      }
      const value = comparable(row[key]);
      if (
        wanted === null ||
        wanted instanceof Date ||
        typeof wanted !== 'object'
      ) {
        return value === comparable(wanted);
      }
      return Object.entries(wanted).every(([operator, operand]) => {
        if (operator === 'in') return (operand as unknown[]).includes(value);
        if (operator === 'notIn') {
          return !(operand as unknown[]).includes(value);
        }
        if (operator === 'not') return value !== comparable(operand);
        if (operator === 'gt') {
          return (value as number) > (comparable(operand) as number);
        }
        if (operator === 'has') return (value as unknown[]).includes(operand);
        if (operator === 'isEmpty') {
          return ((value as unknown[]).length === 0) === operand;
        }
        if (operator === 'startsWith') {
          return String(value ?? '').startsWith(String(operand));
        }
        if (operator === 'endsWith') {
          return String(value ?? '').endsWith(String(operand));
        }
        if (operator === 'gte') {
          return (value as number) >= (comparable(operand) as number);
        }
        if (operator === 'lte') {
          return (value as number) <= (comparable(operand) as number);
        }
        if (operator === 'lt') {
          return (value as number) < (comparable(operand) as number);
        }
        throw new Error(`The fake does not read the filter "${operator}"`);
      });
    });
  }

  private table<T extends { id: string }>(
    rows: () => T[],
    hydrate: (row: T) => unknown,
    drop: (id: string) => void = () => undefined,
    // What the database fills in.
    defaults: object = {},
  ) {
    const change = (row: T, data: object) => {
      for (const [key, value] of Object.entries(data)) {
        if (value === undefined) continue;
        const { increment } = (value ?? {}) as { increment?: number };
        const before = (row as Record<string, unknown>)[key] ?? 0;
        Object.assign(row, {
          [key]: increment === undefined ? value : Number(before) + increment,
        });
      }
    };
    // Every query lets others run meanwhile, as one over the network does.
    const turn = () => new Promise((resolve) => setImmediate(resolve));
    const found = (where: Where = {}) =>
      rows().filter((row) => this.matches(row as unknown as Row, where));
    return {
      findFirst: async ({
        where,
        orderBy,
      }: {
        where: Where;
        orderBy?: Order;
      }) => {
        await turn();
        return sorted(found(where).map(hydrate) as Row[], orderBy)[0] ?? null;
      },
      findUnique: async ({ where }: { where: Where }) => {
        await turn();
        const [row] = found(where);
        return row ? hydrate(row) : null;
      },
      findUniqueOrThrow: async ({ where }: { where: Where }) => {
        await turn();
        const [row] = found(where);
        if (!row) throw new Error('Record not found');
        return hydrate(row);
      },
      findMany: async ({
        where,
        orderBy,
        skip = 0,
        take = Number.POSITIVE_INFINITY,
      }: {
        where: Where;
        orderBy?: Order;
        skip?: number;
        take?: number;
      }) => {
        await turn();
        const list = found(where).map(hydrate) as Row[];
        return sorted(list, orderBy).slice(skip, skip + take);
      },
      updateMany: async ({ where, data }: { where: Where; data: object }) => {
        await turn();
        const rowsFound = found(where);
        for (const row of rowsFound) change(row, data);
        return { count: rowsFound.length };
      },
      // The rows that are not there yet, as `skipDuplicates` does.
      createMany: async ({ data }: { data: object[] }) => {
        await turn();
        for (const one of data) {
          // The place is no part of what makes a row of its own.
          if (found({ ...one, placement: undefined }).length > 0) continue;
          rows().push({ ...this.stamp(), ...defaults, ...one } as unknown as T);
        }
      },
      deleteMany: async ({ where }: { where: Where }) => {
        await turn();
        const rowsFound = found(where);
        for (const row of rowsFound) drop(row.id);
        return { count: rowsFound.length };
      },
      count: async ({ where }: { where: Where }) => {
        await turn();
        return found(where).length;
      },
      create: async ({ data }: { data: object }) => {
        await turn();
        const row = { ...this.stamp(), ...defaults, ...data } as unknown as T;
        rows().push(row);
        return hydrate(row);
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: object;
      }) => {
        await turn();
        const row = rows().find((one) => one.id === where.id);
        if (!row) throw new Error('Record to update not found');
        change(row, data);
        return hydrate(row);
      },
      delete: async ({ where }: { where: { id: string } }) => {
        await turn();
        drop(where.id);
      },
    };
  }

  private withAds = (adSet: FakeAdSet) => ({
    ...NOTHING_SPENT,
    ...adSet,
    ads: this.ads
      .filter((ad) => ad.adSetId === adSet.id)
      .map((ad) => ({ ...ad, post: this.withMedia(ad.postId) })),
  });

  private withAdSets = (campaign: FakeCampaign) => ({
    spentCents: 0,
    peopleReached: 0,
    ...campaign,
    adSets: this.adSets
      .filter((adSet) => adSet.campaignId === campaign.id)
      .map(this.withAds),
    payments: this.payments
      .filter((payment) => payment.campaignId === campaign.id)
      .reverse(),
  });

  // An ad set with what staff see of its campaign: who advertises, and the
  // last payment made.
  private withCampaign = (adSet: FakeAdSet | undefined) => {
    const campaign = this.campaigns.find((one) => one.id === adSet?.campaignId);
    return {
      ...NOTHING_SPENT,
      ...adSet,
      campaign: campaign && {
        ...campaign,
        profile: {
          ...this.profiles.find((one) => one.id === campaign.profileId),
          companyVerifications: this.companies.filter(
            (one) => one.profileId === campaign.profileId,
          ),
        },
        payments: this.payments
          .filter((one) => one.campaignId === campaign.id)
          .filter((one) => one.status === 'PAID')
          .reverse(),
      },
    };
  };

  private withMedia = (postId: string | null) => {
    const post = this.posts.find((one) => one.id === postId);
    return post ? { type: 'POST', caption: null, media: [], ...post } : null;
  };

  private dropAdSets(which: (adSet: FakeAdSet) => boolean) {
    const ids = this.adSets.filter(which).map((adSet) => adSet.id);
    this.adSets = this.adSets.filter((adSet) => !ids.includes(adSet.id));
    this.ads = this.ads.filter((ad) => !ids.includes(ad.adSetId));
  }

  private models() {
    return {
      profile: this.table(
        () => this.profiles,
        (row) => ({ ...row }),
      ),
      companyVerification: {
        findFirst: async ({ where }: { where: Where }) =>
          this.companies.find((row) =>
            this.matches(row as unknown as Row, where),
          ) ?? null,
        findMany: async ({ where }: { where: Where }) =>
          this.companies.filter((row) =>
            this.matches(row as unknown as Row, where),
          ),
      },
      post: this.table(
        () => this.posts,
        (row) => ({ createdAt: new Date(0), ...this.withMedia(row.id) }),
      ),
      adCampaign: this.table(
        () => this.campaigns,
        this.withAdSets,
        (id) => {
          this.campaigns = this.campaigns.filter((row) => row.id !== id);
          this.dropAdSets((adSet) => adSet.campaignId === id);
          for (const payment of this.payments) {
            if (payment.campaignId === id) payment.campaignId = null;
          }
        },
        { status: 'DRAFT', disputedAt: null },
      ),
      adCampaignPayment: this.table(
        () => this.payments,
        (row) => ({
          ...row,
          campaign:
            this.campaigns.find((one) => one.id === row.campaignId) ?? null,
        }),
        (id) => {
          this.payments = this.payments.filter((row) => row.id !== id);
        },
        {
          status: 'PENDING',
          currency: 'EUR',
          vatCents: null,
          totalCents: null,
          customerId: null,
          checkoutSessionId: null,
          ...NOT_GIVEN_BACK,
          paidAt: null,
          // How long ago it was asked for matters: the moment it is.
          createdAt: new Date(),
        },
      ),
      adminIdentity: {
        findFirst: async ({ where }: { where: unknown }) => {
          const asked = JSON.stringify(where).match(/"in":\["(\w+)"/);
          this.staffAsked.push(asked?.[1] ?? '');
          return this.staffAlone ? null : { id: 'somebody-else' };
        },
      },
      adminAuditLog: this.table(
        () => this.auditLogs,
        (row) => ({ ...row }),
      ),
      appeal: this.table(
        () => this.appeals,
        (row) => ({ ...row }),
        undefined,
        { status: 'PENDING', resolvedAt: null, createdAt: new Date() },
      ),
      adAccessWithdrawal: this.table(
        () => this.withdrawals,
        (row) => ({
          ...row,
          profile: this.profiles.find(({ id }) => id === row.profileId) ?? null,
        }),
        undefined,
        { restoredAt: null },
      ),
      user: this.table(
        () => this.users,
        (row) => ({ locale: 'es', ...row }),
      ),
      promotion: this.table(
        () => this.promotions,
        (row) => ({ ...row }),
        (id) => {
          this.promotions = this.promotions.filter((row) => row.id !== id);
        },
      ),
      transaction: this.table(
        () => this.transactions,
        (row) => ({ ...row }),
        undefined,
        { stripePaymentIntentId: null, takenBackCents: 0 },
      ),
      paymentDispute: this.table(
        () => this.disputes,
        (row) => ({ ...row }),
      ),
      adSet: this.table(
        () => this.adSets,
        (adSet) => ({
          ...this.withAds(adSet),
          campaign: this.campaigns.find(({ id }) => id === adSet.campaignId),
        }),
        (id) => this.dropAdSets((adSet) => adSet.id === id),
      ),
      ad: this.table(
        () => this.ads,
        (row) => ({
          peopleReached: 0,
          ...row,
          adSet: this.withCampaign(
            this.adSets.find((adSet) => adSet.id === row.adSetId),
          ),
          post: this.withMedia(row.postId),
        }),
        (id) => {
          this.ads = this.ads.filter((row) => row.id !== id);
        },
        NOT_REVIEWED,
      ),
      adImpression: this.table(
        () => this.impressions,
        (row) => ({ ...row }),
        (id) => {
          this.impressions = this.impressions.filter((row) => row.id !== id);
        },
        { views: 0, clicked: false },
      ),
      adDayStat: this.table(
        () => this.dayStats,
        (row) => ({ ...row }),
        undefined,
        { views: 0, clicks: 0, spentCents: 0 },
      ),
    };
  }

  // What the services are given as PrismaService.
  prisma() {
    return {
      ...this.models(),
      $transaction: async <T>(work: (tx: unknown) => Promise<T>) => {
        const releases: Array<() => void> = [];
        const $queryRaw = async (
          sql: TemplateStringsArray,
          asked: string | string[],
        ) => {
          if (!/FOR ((NO KEY )?UPDATE|SHARE)\s*$/.test(sql.join('?'))) {
            throw new Error('The fake only reads row locks');
          }
          for (const id of [asked].flat()) {
            while (this.held.has(id)) await this.held.get(id);
            this.held.set(
              id,
              new Promise((resolve) => {
                releases.push(() => {
                  this.held.delete(id);
                  resolve();
                });
              }),
            );
          }
        };
        try {
          return await work({ ...this.models(), $queryRaw });
        } finally {
          for (const release of releases) release();
        }
      },
    };
  }
}
