import type Stripe from 'stripe';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  PLAN_CATALOG,
  RETIRED_PLAN_NAMES,
  type StoredPlan,
} from './plan-catalog.ts';
import { syncPlanCatalog } from './plan-catalog-sync.ts';

type Product = {
  id: string;
  name: string;
  active: boolean;
  description: string | null;
  metadata: Record<string, string>;
  default_price: null;
  tax_code: string | null;
};
type Price = {
  id: string;
  product: string;
  active: boolean;
  currency: string;
  unit_amount: number;
  tax_behavior: string;
  recurring: { interval: string };
};

// The provider's account, with its idempotency keys: the same key gives back
// what the first request with it made.
class Provider {
  products: Product[] = [];
  prices: Price[] = [];
  writes: string[] = [];
  // How many writes are answered before the connection is cut.
  answered = Number.POSITIVE_INFINITY;
  private byKey = new Map<string, unknown>();

  private write<T>(key: string, make: () => T): T {
    const known = this.byKey.has(key);
    const made = known ? (this.byKey.get(key) as T) : make();
    this.byKey.set(key, made);
    if (!known) this.writes.push(key);
    // Made at the provider, its answer never read.
    if (this.answered-- <= 0) throw new Error('connection cut');
    return made;
  }

  addProduct(name: string, over: Partial<Product> = {}): Product {
    const product: Product = {
      id: `prod_${this.products.length + 1}`,
      name,
      active: true,
      description: null,
      metadata: {},
      default_price: null,
      tax_code: null,
      ...over,
    };
    this.products.push(product);
    return product;
  }

  addPrice(product: string, interval: string, cents: number): Price {
    const price: Price = {
      id: `price_${this.prices.length + 1}`,
      product,
      active: true,
      currency: 'eur',
      unit_amount: cents,
      tax_behavior: 'inclusive',
      recurring: { interval },
    };
    this.prices.push(price);
    return price;
  }

  readonly api = {
    tax: {
      settings: {
        retrieve: async () => ({ defaults: { tax_behavior: 'inclusive' } }),
      },
    },
    products: {
      list: ({ active }: { active: boolean }) =>
        this.products.filter((product) => product.active === active),
      create: async (
        {
          name,
          metadata,
          tax_code,
        }: {
          name: string;
          metadata: Record<string, string>;
          tax_code?: string;
        },
        { idempotencyKey }: { idempotencyKey: string },
      ) =>
        this.write(idempotencyKey, () =>
          this.addProduct(name, { metadata, tax_code: tax_code ?? null }),
        ),
      update: async (id: string, change: Partial<Product>) => {
        this.writes.push(`update:${id}`);
        Object.assign(this.products.find((one) => one.id === id)!, change);
      },
    },
    prices: {
      // Without `active`, the archived ones too.
      list: ({ product, active }: { product: string; active?: boolean }) =>
        this.prices.filter(
          (price) =>
            price.product === product &&
            (active === undefined || price.active === active),
        ),
      create: async (
        body: {
          product: string;
          currency: string;
          unit_amount: number;
          tax_behavior: string;
          recurring: { interval: string };
        },
        { idempotencyKey }: { idempotencyKey: string },
      ) =>
        this.write(idempotencyKey, () => {
          expect(body).toMatchObject({
            currency: 'eur',
            tax_behavior: 'inclusive',
          });
          return this.addPrice(
            body.product,
            body.recurring.interval,
            body.unit_amount,
          );
        }),
    },
  } as unknown as Stripe;
}

// The stored plans.
class Database {
  rows: StoredPlan[] = [];
  // The step of the transaction that fails, if any.
  failsAt = -1;
  readonly api = {
    platformPlan: {
      findMany: async () => this.rows.map((row) => ({ ...row })),
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<StoredPlan>;
      }) => {
        Object.assign(this.rows.find((row) => row.id === where.id)!, data);
      },
      create:
        ({ data }: { data: Omit<StoredPlan, 'id'> }) =>
        () => {
          this.rows.push({ ...data, id: `plan_${this.rows.length + 1}` });
        },
      updateMany:
        ({
          where,
          data,
        }: {
          where: { id: { in: string[] } };
          data: Partial<StoredPlan>;
        }) =>
        () => {
          for (const row of this.rows) {
            if (where.id.in.includes(row.id)) Object.assign(row, data);
          }
        },
    },
    // All of its steps or none.
    $transaction: async (steps: (() => void)[]) => {
      const before = structuredClone(this.rows);
      steps.forEach((step, index) => {
        if (index === this.failsAt) {
          this.rows = before;
          throw new Error('step failed');
        }
        step();
      });
    },
  } as unknown as Parameters<typeof syncPlanCatalog>[0]['prisma'];

  add(name: string, priceCents: number, over: Partial<StoredPlan> = {}) {
    this.rows.push({
      id: `plan_${this.rows.length + 1}`,
      name,
      priceCents,
      description: `${name} as it was`,
      features: ['verified_badge'],
      currency: 'EUR',
      interval: 'month',
      stripeProductId: `prod_of_${name}`,
      stripePriceId: `price_of_${name}`,
      yearlyStripePriceId: `year_of_${name}`,
      yearlyPriceCents: priceCents * 10,
      isActive: true,
      badge: 'VERIFIED',
      forAccountType: null,
      addOn: false,
      ...over,
    });
  }

  onSale() {
    return this.rows.filter((row) => row.isActive).map((row) => row.name);
  }
}

describe('syncPlanCatalog', () => {
  let provider: Provider;
  let database: Database;
  let lines: string[];
  const sync = (apply = true) =>
    syncPlanCatalog({
      stripe: provider.api,
      prisma: database.api,
      apply,
      log: (line) => lines.push(line),
    });
  const pricesOf = (name: string) =>
    provider.prices
      .filter(
        (price) =>
          price.product ===
          provider.products.find((product) => product.name === name)?.id,
      )
      .map((price) => [price.recurring.interval, price.unit_amount]);

  beforeEach(() => {
    provider = new Provider();
    database = new Database();
    lines = [];
    database.add('Verified', 499);
    database.add('Premium', 999);
    database.add('Elite Creator', 1999);
    database.add('Edits Studio Pro', 799, { addOn: true, badge: 'BASIC' });
  });

  it('creates every product with its two prices where there is nothing, and sells the three plans', async () => {
    expect(await sync()).toEqual([]);

    expect(
      provider.products.map((product) => [
        product.name,
        product.metadata.circlesfera_plan,
      ]),
    ).toEqual([
      ['Plus', 'Plus'],
      ['Creator', 'Creator'],
      ['Business', 'Business'],
    ]);
    expect(pricesOf('Plus')).toEqual([
      ['month', 399],
      ['year', 3990],
    ]);
    expect(pricesOf('Creator')).toEqual([
      ['month', 1499],
      ['year', 14990],
    ]);
    expect(pricesOf('Business')).toEqual([
      ['month', 4999],
      ['year', 49990],
    ]);
    expect(database.onSale()).toEqual(['Plus', 'Creator', 'Business']);
    for (const plan of PLAN_CATALOG) {
      const row = database.rows.find((stored) => stored.name === plan.name)!;
      const product = provider.products.find((p) => p.name === plan.name)!;
      const price = (interval: string) =>
        provider.prices.find(
          (p) => p.product === product.id && p.recurring.interval === interval,
        )!.id;
      expect(row).toMatchObject({
        stripeProductId: product.id,
        stripePriceId: price('month'),
        yearlyStripePriceId: price('year'),
        priceCents: plan.priceCents,
        yearlyPriceCents: plan.yearlyPriceCents,
      });
    }
  });

  it('leaves the former plans as they were but for being on sale: who holds one keeps it', async () => {
    const before = database.rows.map((row) => ({ ...row }));
    await sync();

    expect(database.rows.slice(0, before.length)).toEqual(
      before.map((row) => ({ ...row, isActive: false })),
    );
  });

  it('creates the two prices of a product that has none', async () => {
    provider.addProduct('Anything', {
      metadata: { circlesfera_plan: 'Plus' },
    });
    await sync();

    expect(pricesOf('Anything')).toEqual([
      ['month', 399],
      ['year', 3990],
    ]);
    expect(provider.products.map((product) => product.name)).toEqual([
      'Anything',
      'Creator',
      'Business',
    ]);
  });

  it.each([
    ['month', 399, 'year', 3990],
    ['year', 3990, 'month', 399],
  ])(
    'creates only the price that is missing beside the one by the %s',
    async (interval, cents, other, otherCents) => {
      const plus = provider.addProduct('Plus');
      const kept = provider.addPrice(plus.id, interval, cents);
      await sync();

      expect(pricesOf('Plus')).toEqual([
        [interval, cents],
        [other, otherCents],
      ]);
      expect(provider.prices).toContain(kept);
      expect(
        provider.writes.filter((write) => write.includes(`${plus.id}:`)),
      ).toEqual([`plan-catalog:price:${plus.id}:${other}:${otherCents}`]);
    },
  );

  it('changes nothing when everything is there', async () => {
    await sync();
    const rows = structuredClone(database.rows);
    provider.writes = [];
    lines = [];

    expect(await sync()).toEqual([]);
    expect(provider.writes).toEqual([]);
    expect(database.rows).toEqual(rows);
    expect(lines.slice(1)).toEqual([
      'SAME Plus',
      'SAME Creator',
      'SAME Business',
    ]);
  });

  it('creates and stores nothing in a dry run, and says what it would do', async () => {
    const business = provider.addProduct('Business');
    provider.addPrice(business.id, 'month', 4999);
    const rows = structuredClone(database.rows);

    expect(await sync(false)).toEqual([]);
    expect(provider.writes).toEqual([]);
    expect(provider.products).toHaveLength(1);
    expect(provider.prices).toHaveLength(1);
    expect(database.rows).toEqual(rows);
    expect(lines).toContain('WOULD CREATE the product of Plus in the provider');
    expect(lines).toContain(
      'WOULD CREATE the price of Creator by the year: 14990 cents in euros, VAT included',
    );
    expect(lines).toContain(
      'WOULD CREATE the price of Business by the year: 49990 cents in euros, VAT included',
    );
    expect(lines.filter((line) => line.includes('CREATE'))).toHaveLength(7);
  });

  it('says in a dry run which plans would go on and off sale once the provider has all', async () => {
    await sync();
    database.rows = database.rows
      .filter((row) => RETIRED_PLAN_NAMES.includes(row.name))
      .map((row) => ({ ...row, isActive: true }));
    lines = [];
    await sync(false);

    expect(database.onSale()).toEqual([...RETIRED_PLAN_NAMES]);
    expect(lines.filter((line) => line.startsWith('WOULD ADD'))).toHaveLength(
      3,
    );
    expect(lines).toContain('WOULD TAKE OFF SALE Premium');
  });

  // Nine things are created: the answer of each is lost in turn, and the
  // next run finishes without a second product or price.
  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8])(
    'ends the same after being cut at creation %i, with the former plans on sale meanwhile',
    async (answered) => {
      provider.answered = answered;
      await expect(sync()).rejects.toThrow('connection cut');
      expect(database.onSale()).toEqual([...RETIRED_PLAN_NAMES]);

      provider.answered = Number.POSITIVE_INFINITY;
      expect(await sync()).toEqual([]);
      expect(provider.products).toHaveLength(3);
      expect(provider.prices).toHaveLength(6);
      expect(database.onSale()).toEqual(['Plus', 'Creator', 'Business']);
    },
  );

  it('keeps what is on sale while a plan cannot be checked', async () => {
    provider.addProduct('Creator');
    provider.addProduct('Creator');

    expect(await sync()).toEqual([
      'Creator: 2 active products match (prod_1, prod_2)',
    ]);
    expect(database.onSale()).toEqual([...RETIRED_PLAN_NAMES]);
    expect(lines).toContain(
      'WAIT Plus: goes on sale once every plan can be checked',
    );
  });

  it('refuses a price at another amount instead of adding one or changing it', async () => {
    const plus = provider.addProduct('Plus');
    provider.addPrice(plus.id, 'month', 499);

    expect(await sync()).toEqual([
      'Plus: the default price it is 499 cents, not 399',
    ]);
    expect(pricesOf('Plus')).toEqual([['month', 499]]);
  });

  it('does not create again a product archived in the provider', async () => {
    provider.addProduct('Plus', {
      active: false,
      metadata: { circlesfera_plan: 'Plus' },
    });

    expect(await sync()).toEqual([
      'Plus: its product is archived in the provider (prod_1)',
    ]);
    expect(database.onSale()).toEqual([...RETIRED_PLAN_NAMES]);
  });

  it('never gives a plan the product of one no longer sold', async () => {
    provider.addProduct('Plus', { id: 'prod_of_Premium' });

    expect(await sync()).toEqual([
      'Plus: its product prod_of_Premium is the one of Premium, no longer sold',
    ]);
    expect(pricesOf('Plus')).toEqual([]);
  });

  it('touches no other product: not the ones of the former plans nor one that is not a plan', async () => {
    for (const name of [...RETIRED_PLAN_NAMES, 'Something else']) {
      const { id } = provider.addProduct(name, {
        id: `prod_of_${name}`,
        description: 'Kept',
        tax_code: 'txcd_1',
      });
      provider.addPrice(id, 'month', 100);
    }
    const products = structuredClone(provider.products);
    const prices = structuredClone(provider.prices);
    await sync();

    expect(provider.products.slice(0, products.length)).toEqual(products);
    expect(provider.prices.slice(0, prices.length)).toEqual(prices);
    expect(
      provider.writes.filter((write) => write.includes('prod_of_')),
    ).toEqual([]);
    // The new ones are taxed as the plans before them.
    expect(
      provider.products.slice(products.length).map((p) => p.tax_code),
    ).toEqual(['txcd_1', 'txcd_1', 'txcd_1']);
  });

  it('keeps the Business plan of today, with its product and who holds it', async () => {
    const business = provider.addProduct('Business', {
      id: 'prod_of_Business',
    });
    provider.addPrice(business.id, 'month', 4999);
    provider.addPrice(business.id, 'year', 49990);
    database.add('Business', 4999);
    const { id } = database.rows.at(-1)!;
    await sync();

    expect(
      database.rows.filter((row) => row.name === 'Business'),
    ).toMatchObject([
      { id, stripeProductId: 'prod_of_Business', isActive: true },
    ]);
  });

  it('puts the new plans on sale and takes the former off it in one step', async () => {
    database.failsAt = 3;
    await expect(sync()).rejects.toThrow('step failed');

    expect(database.onSale()).toEqual([...RETIRED_PLAN_NAMES]);
  });

  it('takes the former plans off sale though staff keep Business off it', async () => {
    const business = provider.addProduct('Business');
    provider.addPrice(business.id, 'month', 4999);
    provider.addPrice(business.id, 'year', 49990);
    database.add('Business', 4999, {
      stripeProductId: business.id,
      isActive: false,
    });

    expect(await sync()).toEqual([]);
    expect(database.onSale()).toEqual(['Plus', 'Creator']);
  });

  it('does not make a second product for a stored plan whose own is archived', async () => {
    const business = provider.addProduct('Business', { active: false });
    database.add('Business', 4999, { stripeProductId: business.id });

    expect(await sync()).toEqual([
      `Business: its product is archived in the provider (${business.id})`,
    ]);
    expect(
      provider.products.filter((product) => product.name === 'Business'),
    ).toEqual([business]);
    expect(database.onSale()).toEqual([...RETIRED_PLAN_NAMES, 'Business']);
  });

  it('keeps the product of a stored plan that was given another name there', async () => {
    const business = provider.addProduct('CircleSfera Business');
    provider.addPrice(business.id, 'month', 4999);
    provider.addPrice(business.id, 'year', 49990);
    database.add('Business', 4999, { stripeProductId: business.id });

    expect(await sync()).toEqual([]);
    expect(provider.products.map((product) => product.name)).toEqual([
      'CircleSfera Business',
      'Plus',
      'Creator',
    ]);
    expect(database.rows.find((row) => row.name === 'Business')).toMatchObject({
      stripeProductId: business.id,
      isActive: true,
    });
  });

  it('does not make again a price archived in the provider', async () => {
    await sync();
    const plus = provider.products.find((one) => one.name === 'Plus')!;
    const archive = (interval: string) => {
      provider.prices.find(
        (price) =>
          price.product === plus.id && price.recurring.interval === interval,
      )!.active = false;
    };
    provider.writes = [];

    archive('year');
    expect(await sync()).toEqual([]);
    expect(database.rows.find((row) => row.name === 'Plus')).toMatchObject({
      yearlyStripePriceId: null,
      yearlyPriceCents: null,
      isActive: true,
    });

    archive('month');
    expect(await sync()).toEqual([
      'Plus: the product has no default price, nor a single monthly price in euros',
    ]);
    expect(provider.writes).toEqual([]);
    expect(provider.prices).toHaveLength(6);
  });

  it('clears the description of a product only once its price is that of the plan', async () => {
    const plus = provider.addProduct('Plus', { description: 'Another thing' });
    const price = provider.addPrice(plus.id, 'month', 500);
    await sync();
    expect(plus.description).toBe('Another thing');

    price.unit_amount = 399;
    await sync();
    expect(plus.description).toBe('');
  });

  it('leaves off sale a plan of the catalog that staff took off it', async () => {
    await sync();
    database.rows.find((row) => row.name === 'Creator')!.isActive = false;
    await sync();

    expect(database.onSale()).toEqual(['Plus', 'Business']);
  });
});
