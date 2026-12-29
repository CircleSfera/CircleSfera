import { describe, expect, it } from 'vitest';
import {
  findProviderProduct,
  findStoredPlan,
  isRetiredPlan,
  missingPrices,
  PLAN_CATALOG,
  type ProviderPrice,
  type ProviderProduct,
  planPrice,
  plansTaxCode,
  plansToTakeOffSale,
  planUpdate,
  planYearlyPrice,
  priceProblems,
  RETIRED_PLAN_NAMES,
  type StoredPlan,
  staleProductDescription,
} from './plan-catalog.ts';

const plan = (name: string) =>
  PLAN_CATALOG.find((candidate) => candidate.name === name)!;
const monthly = (amount: number, over: object = {}) => ({
  id: 'price_m',
  active: true,
  currency: 'eur',
  unit_amount: amount,
  tax_behavior: 'inclusive',
  recurring: { interval: 'month' },
  ...over,
});
const product = (over: Partial<ProviderProduct>): ProviderProduct => ({
  id: 'prod_1',
  name: 'Plus',
  active: true,
  metadata: {},
  default_price: monthly(399),
  ...over,
});
const stored = (over: Partial<StoredPlan>): StoredPlan => ({
  id: 'plan_1',
  name: 'Plus',
  priceCents: 399,
  description:
    'Verified badge, no ads or promoted posts, a Profile colour and Stories Plus.',
  features: [
    'verified_badge',
    'no_promoted_content',
    'profile_colour',
    'stories_plus',
  ],
  currency: 'EUR',
  interval: 'month',
  stripeProductId: 'prod_1',
  stripePriceId: 'price_m',
  yearlyStripePriceId: null,
  yearlyPriceCents: null,
  isActive: true,
  badge: 'VERIFIED',
  forAccountType: null,
  addOn: false,
  ...over,
});
const yearly = (amount: number, over: object = {}) =>
  monthly(amount, { id: 'price_y', recurring: { interval: 'year' }, ...over });

describe('the plan catalog', () => {
  it('sells Plus, Creator and Business, each with what the one before has', () => {
    expect(
      PLAN_CATALOG.map((p) => [p.name, p.priceCents, p.yearlyPriceCents]),
    ).toEqual([
      ['Plus', 399, 3990],
      ['Creator', 1499, 14990],
      ['Business', 4999, 49990],
    ]);
    expect(plan('Plus').features).toEqual([
      'verified_badge',
      'no_promoted_content',
      'profile_colour',
      'stories_plus',
    ]);
    expect(plan('Creator').features).toEqual([
      ...plan('Plus').features,
      'priority_support',
      'advanced_analytics',
      'studio_pro',
    ]);
    expect(plan('Business').features).toEqual([
      ...plan('Creator').features,
      'team_access',
    ]);
  });

  it('gives each plan its badge and the Profiles it is for, and sells no add-on', () => {
    expect(
      PLAN_CATALOG.map((p) => [p.badge, p.forAccountType, p.addOn]),
    ).toEqual([
      ['VERIFIED', undefined, undefined],
      ['ELITE', 'CREATOR', undefined],
      ['BUSINESS', 'BUSINESS', undefined],
    ]);
  });

  it('no longer sells the former plans, and keeps none of their names', () => {
    expect(RETIRED_PLAN_NAMES).toEqual([
      'Verified',
      'Premium',
      'Elite Creator',
      'Edits Studio Pro',
    ]);
    for (const { name } of PLAN_CATALOG) {
      expect(isRetiredPlan({ name })).toBe(false);
    }
    expect(isRetiredPlan({ name: 'premium' })).toBe(true);
  });
});

describe('findProviderProduct', () => {
  it('prefers the product labelled with the plan over one with its name', () => {
    const labelled = product({
      id: 'prod_label',
      name: 'Plus (2026)',
      metadata: { circlesfera_plan: 'Plus' },
    });
    const named = product({ id: 'prod_named' });

    expect(findProviderProduct([named, labelled], plan('Plus')).product).toBe(
      labelled,
    );
  });

  it('finds the product by its exact name, and never an archived one', () => {
    expect(
      findProviderProduct(
        [
          product({ id: 'prod_old', active: false }),
          product({ id: 'prod_new' }),
          product({ id: 'prod_badge', name: 'Verified Badge' }),
        ],
        plan('Plus'),
      ).product?.id,
    ).toBe('prod_new');
    expect(
      findProviderProduct(
        [product({ name: 'Verified Badge' })],
        plan('Creator'),
      ),
    ).toEqual({
      problem: 'Creator: no active product in the provider',
      missing: true,
    });
  });

  it('refuses to guess between two products', () => {
    expect(
      findProviderProduct(
        [product({ id: 'prod_a' }), product({ id: 'prod_b' })],
        plan('Plus'),
      ).problem,
    ).toBe('Plus: 2 active products match (prod_a, prod_b)');
  });
});

describe('planPrice', () => {
  const product = (default_price: ProviderPrice | null) =>
    ({
      id: 'prod_1',
      name: 'Plus',
      active: true,
      metadata: {},
      default_price,
    }) as ProviderProduct;

  it("is the product's default price when it has one", () => {
    const chosen = monthly(399);
    expect(planPrice(product(chosen), [monthly(399, { id: 'other' })])).toBe(
      chosen,
    );
  });

  it('is the one monthly price in euros of a product with no default', () => {
    const only = monthly(399, { id: 'only' });
    expect(
      planPrice(product(null), [
        only,
        monthly(3990, { id: 'yearly', recurring: { interval: 'year' } }),
      ]),
    ).toBe(only);
  });

  it('is none when a product with no default has several monthly prices', () => {
    expect(
      planPrice(product(null), [
        monthly(399, { id: 'a' }),
        monthly(499, { id: 'b' }),
      ]),
    ).toBeNull();
  });
});

describe('priceProblems', () => {
  it('accepts the monthly price in euros, VAT included', () => {
    expect(priceProblems(monthly(399), plan('Plus'))).toEqual([]);
  });

  it.each(['inferred_by_currency', 'inclusive'])(
    'accepts a price in euros that leaves VAT to an account whose default is %s',
    (accountDefault) => {
      expect(
        priceProblems(
          monthly(399, { tax_behavior: 'unspecified' }),
          plan('Plus'),
          accountDefault,
        ),
      ).toEqual([]);
    },
  );

  it.each([['exclusive'], [null]])(
    'refuses a price that leaves VAT to an account whose default is %s',
    (accountDefault) => {
      expect(
        priceProblems(
          monthly(399, { tax_behavior: 'unspecified' }),
          plan('Plus'),
          accountDefault,
        ),
      ).toEqual([
        'Plus: the default price its VAT is unspecified, not inclusive',
      ]);
    },
  );

  it('refuses a price that adds VAT on top', () => {
    expect(
      priceProblems(monthly(399, { tax_behavior: 'exclusive' }), plan('Plus')),
    ).toEqual(['Plus: the default price its VAT is exclusive, not inclusive']);
  });

  it('refuses a price charged every few months', () => {
    expect(
      priceProblems(
        monthly(399, { recurring: { interval: 'month', interval_count: 3 } }),
        plan('Plus'),
      ),
    ).toEqual(['Plus: the default price it is not monthly']);
  });

  it('names everything wrong with the default price', () => {
    expect(
      priceProblems(
        monthly(1000, {
          active: false,
          currency: 'usd',
          tax_behavior: 'unspecified',
          recurring: { interval: 'year' },
        }),
        plan('Plus'),
      ),
    ).toEqual([
      'Plus: the default price it is archived',
      'Plus: the default price it is not monthly',
      'Plus: the default price it is in usd',
      'Plus: the default price it is 1000 cents, not 399',
      'Plus: the default price its VAT is unspecified, not inclusive',
    ]);
    expect(priceProblems(null, plan('Plus'))).toEqual([
      'Plus: the product has no default price, nor a single monthly price in euros',
    ]);
    expect(priceProblems('price_m', plan('Plus'))).toHaveLength(1);
  });
});

describe('planYearlyPrice', () => {
  it('is the one active yearly price in euros at the yearly amount, VAT included', () => {
    const price = yearly(3990);
    expect(planYearlyPrice([monthly(399), price], plan('Plus'))).toEqual({
      price,
    });
  });

  it('is none, with a notice, while the provider has no such price', () => {
    for (const prices of [
      [monthly(399)],
      [yearly(3900)],
      [yearly(3990, { currency: 'usd' })],
      [yearly(3990, { tax_behavior: 'exclusive' })],
      [yearly(3990, { active: false })],
      [yearly(3990, { recurring: { interval: 'year', interval_count: 2 } })],
    ]) {
      expect(planYearlyPrice(prices, plan('Plus'))).toEqual({
        notice:
          'Plus: no active yearly price of 3990 cents in euros, VAT included; sold monthly only',
      });
    }
  });

  it('is none when several prices match: which one is meant is not guessed', () => {
    expect(
      planYearlyPrice(
        [yearly(3990, { id: 'a' }), yearly(3990, { id: 'b' })],
        plan('Plus'),
      ).notice,
    ).toBe('Plus: 2 yearly prices match (a, b); sold monthly only');
  });

  it('is nothing for a plan not sold by the year', () => {
    expect(
      planYearlyPrice([yearly(3990)], {
        ...plan('Plus'),
        yearlyPriceCents: undefined,
      }),
    ).toEqual({});
  });
});

describe('findStoredPlan', () => {
  it('finds the stored plan by its product first', () => {
    const row = stored({ name: 'Old name', stripeProductId: 'prod_1' });
    expect(findStoredPlan([row], plan('Plus'), 'prod_1')).toBe(row);
  });

  it('finds it by name and price in a database of another environment', () => {
    const row = stored({ stripeProductId: 'prod_live' });
    expect(findStoredPlan([row], plan('Plus'), 'prod_test')).toBe(row);
  });

  it('never takes a plan no longer sold for one of the catalog, by its product nor its name', () => {
    const formerPlan = stored({ name: 'Premium' });
    expect(
      findStoredPlan([formerPlan], plan('Plus'), 'prod_1'),
    ).toBeUndefined();
    expect(
      findStoredPlan(
        [stored({ name: 'Elite Creator', priceCents: 1499 })],
        plan('Creator'),
        'prod_1',
      ),
    ).toBeUndefined();
  });
});

describe('plansToTakeOffSale', () => {
  const onSale = PLAN_CATALOG.map(({ name, priceCents }) =>
    stored({ name, priceCents }),
  );
  const former = RETIRED_PLAN_NAMES.map((name) => stored({ name }));

  it('takes the former plans off sale once every plan of the catalog is on sale', () => {
    expect(
      plansToTakeOffSale([...former, ...onSale]).map((row) => row.name),
    ).toEqual([...RETIRED_PLAN_NAMES]);
  });

  it('leaves them on sale while one of the catalog is missing or none is on sale', () => {
    expect(plansToTakeOffSale([...former, ...onSale.slice(1)])).toEqual([]);
    expect(
      plansToTakeOffSale([
        ...former,
        ...onSale.map((row) => ({ ...row, isActive: false })),
      ]),
    ).toEqual([]);
  });

  it('takes them off sale though staff keep one of the catalog off it', () => {
    expect(
      plansToTakeOffSale([
        ...former,
        ...onSale.slice(1),
        { ...onSale[0], isActive: false },
      ]).map((row) => row.name),
    ).toEqual([...RETIRED_PLAN_NAMES]);
  });

  it('names only those still on sale', () => {
    expect(
      plansToTakeOffSale([
        ...onSale,
        ...former.map((row) => ({ ...row, isActive: false })),
      ]),
    ).toEqual([]);
  });
});

describe('missingPrices', () => {
  const bare = product({ default_price: null });

  it('names the monthly and the yearly price a product does not have', () => {
    expect(missingPrices(bare, [], plan('Plus'))).toEqual({
      month: true,
      year: true,
    });
    expect(missingPrices(bare, [monthly(399)], plan('Plus'))).toEqual({
      month: false,
      year: true,
    });
    expect(missingPrices(bare, [yearly(3990)], plan('Plus'))).toEqual({
      month: true,
      year: false,
    });
  });

  it('never names one beside a price that is there, whatever is wrong with it', () => {
    expect(
      missingPrices(
        bare,
        [
          monthly(1),
          // Its VAT may only be unreadable just now: a second one would
          // leave the plan with two.
          yearly(3990, { tax_behavior: 'unspecified' }),
        ],
        plan('Plus'),
      ),
    ).toEqual({ month: false, year: false });
  });
});

describe('plansTaxCode', () => {
  it('is the one the products of the plans share', () => {
    expect(
      plansTaxCode([
        product({ name: 'Business', tax_code: 'txcd_1' }),
        product({ name: 'Elite Creator', tax_code: { id: 'txcd_1' } }),
        product({ name: 'Something else', tax_code: 'txcd_2' }),
      ]),
    ).toBe('txcd_1');
  });

  it('is none when they differ or have none', () => {
    expect(
      plansTaxCode([
        product({ name: 'Business', tax_code: 'txcd_1' }),
        product({ name: 'Verified', tax_code: null }),
      ]),
    ).toBeUndefined();
    expect(plansTaxCode([product({ name: 'Business' })])).toBeUndefined();
  });
});

describe('planUpdate', () => {
  it('changes nothing in a plan already as the catalog says', () => {
    expect(
      planUpdate(stored({}), plan('Plus'), 'prod_1', 'price_m', null),
    ).toBeNull();
  });

  it("sets the environment's own product and price, and only what differs", () => {
    expect(
      planUpdate(
        stored({
          name: 'plus',
          stripeProductId: 'prod_live',
          stripePriceId: 'price_live',
        }),
        plan('Plus'),
        'prod_test',
        'price_test',
        null,
      ),
    ).toEqual({
      name: 'Plus',
      stripeProductId: 'prod_test',
      stripePriceId: 'price_test',
    });
  });

  it('sets the yearly price found, and clears one no longer found', () => {
    expect(
      planUpdate(stored({}), plan('Plus'), 'prod_1', 'price_m', {
        id: 'price_y',
        cents: 3990,
      }),
    ).toEqual({ yearlyStripePriceId: 'price_y', yearlyPriceCents: 3990 });
    expect(
      planUpdate(
        stored({
          yearlyStripePriceId: 'price_year_live',
          yearlyPriceCents: 3990,
        }),
        plan('Plus'),
        'prod_1',
        'price_m',
        null,
      ),
    ).toEqual({ yearlyStripePriceId: null, yearlyPriceCents: null });
    expect(
      planUpdate(
        stored({ yearlyStripePriceId: 'price_y', yearlyPriceCents: 3990 }),
        plan('Plus'),
        'prod_1',
        'price_m',
        { id: 'price_y', cents: 3990 },
      ),
    ).toBeNull();
  });

  it('adds a plan the database lacks, whole', () => {
    expect(
      planUpdate(undefined, plan('Creator'), 'prod_c', 'price_c', {
        id: 'price_cy',
        cents: 14990,
      }),
    ).toEqual({
      name: 'Creator',
      description: plan('Creator').description,
      features: [...plan('Creator').features],
      priceCents: 1499,
      currency: 'EUR',
      interval: 'month',
      stripeProductId: 'prod_c',
      stripePriceId: 'price_c',
      isActive: true,
      yearlyStripePriceId: 'price_cy',
      yearlyPriceCents: 14990,
      badge: 'ELITE',
      forAccountType: 'CREATOR',
      addOn: false,
    });
  });

  it('sets what a plan gives and to whom from the catalog, never from its name', () => {
    expect(
      planUpdate(
        stored({ name: 'Business', badge: 'BASIC', forAccountType: null }),
        plan('Business'),
        'prod_1',
        'price_m',
        null,
      ),
    ).toMatchObject({ badge: 'BUSINESS', forAccountType: 'BUSINESS' });
  });

  it('sets features that differ, and leaves a plan staff took off sale off sale', () => {
    expect(
      planUpdate(
        stored({ isActive: false, features: ['verified_badge'] }),
        plan('Plus'),
        'prod_1',
        'price_m',
        null,
      ),
    ).toEqual({
      features: [
        'verified_badge',
        'no_promoted_content',
        'profile_colour',
        'stories_plus',
      ],
    });
  });
});

describe('staleProductDescription', () => {
  it('clears any description the provider shows with a plan', () => {
    expect(
      staleProductDescription({
        description: 'Verificación de negocio y Soporte 24/7 dedicado.',
      }),
    ).toBe(true);
  });

  it('leaves a product with no description alone', () => {
    expect(staleProductDescription({ description: null })).toBe(false);
    expect(staleProductDescription({ description: '' })).toBe(false);
    expect(staleProductDescription({})).toBe(false);
  });
});
