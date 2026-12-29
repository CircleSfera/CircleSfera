// The platform plans CircleSfera sells, what each includes, its monthly
// price and its yearly price, taxes included. A benefit is listed
// here once it is built, never before; `verified_badge` is also the key the
// profile reads to show the badge.
export type CatalogPlan = {
  name: string;
  priceCents: number;
  // The price of a year, when the plan is sold by the year too;
  // it is on sale once the provider has that price.
  yearlyPriceCents?: number;
  description: string;
  features: readonly string[];
  // What the plan gives and to whom, read by the server instead of its
  // name: the badge level, the type of Profile it is for (none: any), and
  // whether it is an add-on held beside a plan.
  badge: 'BASIC' | 'VERIFIED' | 'ELITE' | 'BUSINESS';
  forAccountType?: 'CREATOR' | 'BUSINESS';
  addOn?: boolean;
};

export const PLAN_CATALOG: readonly CatalogPlan[] = [
  {
    name: 'Plus',
    priceCents: 399,
    yearlyPriceCents: 3990,
    description:
      'Verified badge, no ads or promoted posts, a Profile colour and Stories Plus.',
    features: [
      'verified_badge',
      'no_promoted_content',
      'profile_colour',
      'stories_plus',
    ],
    badge: 'VERIFIED',
  },
  {
    name: 'Creator',
    badge: 'ELITE',
    forAccountType: 'CREATOR',
    priceCents: 1499,
    yearlyPriceCents: 14990,
    description:
      'Creator badge, no ads or promoted posts, a Profile colour, Stories Plus, priority support, advanced analytics and Edits Studio Pro.',
    features: [
      'verified_badge',
      'no_promoted_content',
      'profile_colour',
      'stories_plus',
      'priority_support',
      'advanced_analytics',
      'studio_pro',
    ],
  },
  {
    name: 'Business',
    badge: 'BUSINESS',
    forAccountType: 'BUSINESS',
    priceCents: 4999,
    yearlyPriceCents: 49990,
    description:
      'Business badge, no ads or promoted posts, a Profile colour, Stories Plus, priority support, advanced analytics, Edits Studio Pro and team access for up to 5 people.',
    features: [
      'verified_badge',
      'no_promoted_content',
      'profile_colour',
      'stories_plus',
      'priority_support',
      'advanced_analytics',
      'studio_pro',
      'team_access',
    ],
  },
];

/**
 * Plans no longer sold. Whoever holds one keeps it, so their stored rows
 * stay as they are (name, price, what they include, the provider's ids): the
 * sync only takes them off sale, and never takes one for a plan of the
 * catalog.
 */
export const RETIRED_PLAN_NAMES: readonly string[] = [
  'Verified',
  'Premium',
  'Elite Creator',
  'Edits Studio Pro',
];

export function isRetiredPlan(row: Pick<StoredPlan, 'name'>): boolean {
  return RETIRED_PLAN_NAMES.some(
    (name) => name.toLowerCase() === row.name.toLowerCase(),
  );
}

// What is read of the payment provider's catalog.
export type ProviderPrice = {
  id: string;
  active: boolean;
  currency: string;
  unit_amount: number | null;
  tax_behavior?: string | null;
  recurring: { interval: string; interval_count?: number } | null;
};
export type ProviderProduct = {
  id: string;
  name: string;
  description?: string | null;
  active: boolean;
  metadata: Record<string, string>;
  default_price: ProviderPrice | string | null;
  tax_code?: string | { id: string } | null;
};

// What is read of a stored plan.
export type StoredPlan = {
  id: string;
  name: string;
  priceCents: number;
  description: string | null;
  features: string[];
  currency: string;
  interval: string;
  stripeProductId: string;
  stripePriceId: string;
  yearlyStripePriceId: string | null;
  yearlyPriceCents: number | null;
  isActive: boolean;
  badge: string;
  forAccountType: string | null;
  addOn: boolean;
};

// The provider shows a product's description to the buyer at checkout and
// on the invoice, in one language whatever the buyer's. What a plan includes
// is shown in the app, in the buyer's language, before paying; the product
// keeps none of its own, so it can never promise what the plan does not give.
export function staleProductDescription(
  product: Pick<ProviderProduct, 'description'>,
): boolean {
  return Boolean(product.description);
}

/**
 * The product of a plan in the provider's own catalog (live or test): the
 * active one labelled with the plan (metadata circlesfera_plan), else the
 * active one with its exact name. Two candidates are refused: which one is
 * meant is not guessed. `missing` says that there is none at all, and so
 * one can be created.
 */
export function findProviderProduct(
  products: readonly ProviderProduct[],
  plan: CatalogPlan,
): { product?: ProviderProduct; problem?: string; missing?: boolean } {
  const active = products.filter((product) => product.active);
  const labelled = active.filter(
    (product) => product.metadata?.circlesfera_plan === plan.name,
  );
  const candidates =
    labelled.length > 0
      ? labelled
      : active.filter((product) => product.name === plan.name);
  if (candidates.length === 0) {
    return {
      problem: `${plan.name}: no active product in the provider`,
      missing: true,
    };
  }
  if (candidates.length > 1) {
    return {
      problem: `${plan.name}: ${candidates.length} active products match (${candidates.map((p) => p.id).join(', ')})`,
    };
  }
  return { product: candidates[0] };
}

/**
 * The tax code the products of the plans share in the provider, for a product
 * about to be created: none when they have none or differ, and the
 * account's default then applies.
 */
export function plansTaxCode(
  products: readonly ProviderProduct[],
): string | undefined {
  const names = [
    ...PLAN_CATALOG.map((plan) => plan.name),
    ...RETIRED_PLAN_NAMES,
  ];
  const codes = new Set(
    products
      .filter(
        (product) =>
          product.active &&
          names.includes(product.metadata?.circlesfera_plan ?? product.name),
      )
      .map(({ tax_code: code }) =>
        typeof code === 'object' ? code?.id : code,
      ),
  );
  const [only] = codes;
  return codes.size === 1 && only ? only : undefined;
}

/**
 * Which prices of a plan its product does not have, and can be created. A
 * price that exists is never replaced, whatever is wrong with it: the monthly
 * one is missing only when the product has no price by the month in euros,
 * and the yearly one only when none by the year has its amount (one whose
 * VAT is wrong or cannot be told is for a person to look at).
 */
export function missingPrices(
  product: ProviderProduct,
  prices: readonly ProviderPrice[],
  plan: CatalogPlan,
): { month: boolean; year: boolean } {
  // An archived one counts: a person withdrew it, and it is not made again
  // behind them.
  const by = (interval: string) =>
    prices.filter(
      (price) =>
        price.currency === 'eur' && price.recurring?.interval === interval,
    );
  return {
    month: !product.default_price && by('month').length === 0,
    year:
      !!plan.yearlyPriceCents &&
      !by('year').some((price) => price.unit_amount === plan.yearlyPriceCents),
  };
}

/**
 * The price a plan is sold at: its product's default price, else the one
 * active monthly price in euros the product has. A product with no default
 * and several such prices has none: which one is meant is not guessed.
 */
export function planPrice(
  product: ProviderProduct,
  activePrices: readonly ProviderPrice[],
): ProviderPrice | string | null {
  if (product.default_price) return product.default_price;
  const monthly = activePrices.filter(
    (price) =>
      price.currency === 'eur' && price.recurring?.interval === 'month',
  );
  return monthly.length === 1 ? monthly[0] : null;
}

// VAT included: said on the price, or left to an account whose tax default
// includes it, always or, inferred by currency, in euros.
function vatIncluded(
  price: ProviderPrice,
  accountTaxBehavior: string | null,
): boolean {
  const accountIncludesVat =
    accountTaxBehavior === 'inclusive' ||
    (accountTaxBehavior === 'inferred_by_currency' && price.currency === 'eur');
  return (
    price.tax_behavior === 'inclusive' ||
    (price.tax_behavior === 'unspecified' && accountIncludesVat)
  );
}

/**
 * The yearly price a plan is sold at: the one active yearly price
 * of its product in euros at the catalog's yearly amount, VAT included.
 * None, with a notice, while the provider has no such price or has several
 * (which one is meant is not guessed): the plan is then sold monthly only,
 * and the run does not fail.
 */
export function planYearlyPrice(
  activePrices: readonly ProviderPrice[],
  plan: CatalogPlan,
  accountTaxBehavior: string | null = null,
): { price?: ProviderPrice; notice?: string } {
  if (!plan.yearlyPriceCents) return {};
  const matching = activePrices.filter(
    (price) =>
      price.active &&
      price.currency === 'eur' &&
      price.recurring?.interval === 'year' &&
      // Once a year, never every two or more.
      (price.recurring.interval_count ?? 1) === 1 &&
      price.unit_amount === plan.yearlyPriceCents &&
      vatIncluded(price, accountTaxBehavior),
  );
  if (matching.length === 1) return { price: matching[0] };
  return {
    notice:
      matching.length === 0
        ? `${plan.name}: no active yearly price of ${plan.yearlyPriceCents} cents in euros, VAT included; sold monthly only`
        : `${plan.name}: ${matching.length} yearly prices match (${matching.map((p) => p.id).join(', ')}); sold monthly only`,
  };
}

// What is wrong with the default price of a plan's product, if anything:
// it must be the plan's monthly price in euros, VAT included.
export function priceProblems(
  price: ProviderPrice | string | null,
  plan: CatalogPlan,
  // The account's tax default (Tax settings), which a price that leaves
  // VAT to the account follows; unknown when it could not be read.
  accountTaxBehavior: string | null = null,
): string[] {
  if (!price || typeof price === 'string') {
    return [
      `${plan.name}: the product has no default price, nor a single monthly price in euros`,
    ];
  }
  const problems: string[] = [];
  if (!price.active) problems.push('it is archived');
  // Once a month, never every two or more.
  if (
    price.recurring?.interval !== 'month' ||
    (price.recurring.interval_count ?? 1) !== 1
  ) {
    problems.push('it is not monthly');
  }
  if (price.currency !== 'eur') problems.push(`it is in ${price.currency}`);
  if (price.unit_amount !== plan.priceCents) {
    problems.push(`it is ${price.unit_amount} cents, not ${plan.priceCents}`);
  }
  if (!vatIncluded(price, accountTaxBehavior)) {
    problems.push(`its VAT is ${price.tax_behavior ?? 'unset'}, not inclusive`);
  }
  return problems.map(
    (problem) => `${plan.name}: the default price ${problem}`,
  );
}

/**
 * The stored plan a catalog plan is: the one with its product, else one with
 * its name and its price. In a database copied from another environment the
 * products differ, and the name with the price still finds the plan. A plan
 * no longer sold is never taken for one of the catalog.
 */
export function findStoredPlan(
  stored: readonly StoredPlan[],
  plan: CatalogPlan,
  productId: string,
): StoredPlan | undefined {
  const sold = stored.filter((row) => !isRetiredPlan(row));
  return (
    sold.find((row) => row.stripeProductId === productId) ??
    sold.find(
      (row) =>
        row.name.toLowerCase() === plan.name.toLowerCase() &&
        row.priceCents === plan.priceCents,
    )
  );
}

/**
 * The plans no longer sold that are still on sale and can be taken off it:
 * none until every plan of the catalog is stored and one of them is on sale,
 * so there is always one to buy. One that staff took off sale does not keep
 * the former ones on it. `rows` are the stored plans as they will be.
 */
export function plansToTakeOffSale<
  Row extends Pick<StoredPlan, 'name' | 'priceCents' | 'isActive'>,
>(rows: readonly Row[]): Row[] {
  const catalogRows = PLAN_CATALOG.map((plan) =>
    rows.filter(
      (row) => row.name === plan.name && row.priceCents === plan.priceCents,
    ),
  );
  const ready =
    catalogRows.every((found) => found.length > 0) &&
    catalogRows.flat().some((row) => row.isActive);
  return ready ? rows.filter((row) => row.isActive && isRetiredPlan(row)) : [];
}

/**
 * What a stored plan must be set to, or null when it is already so. Its
 * yearly price is the one found for this environment, or none: a yearly
 * price of another environment, one archived since, or one at another
 * amount is cleared.
 */
export function planUpdate(
  row: StoredPlan | undefined,
  plan: CatalogPlan,
  productId: string,
  priceId: string,
  yearlyPrice: { id: string; cents: number } | null,
) {
  const target = {
    name: plan.name,
    description: plan.description,
    features: [...plan.features],
    priceCents: plan.priceCents,
    currency: 'EUR',
    interval: 'month',
    stripeProductId: productId,
    stripePriceId: priceId,
    yearlyStripePriceId: yearlyPrice?.id ?? null,
    yearlyPriceCents: yearlyPrice?.cents ?? null,
    badge: plan.badge,
    forAccountType: plan.forAccountType ?? null,
    addOn: plan.addOn ?? false,
  };
  // A new plan goes on sale; whether one is on sale after that is staff's
  // (the admin panel), so the sync never puts back one taken off.
  if (!row) return { ...target, isActive: true };
  const changed: Partial<typeof target> = Object.fromEntries(
    Object.entries(target).filter(([key, value]) => {
      const current = (row as Record<string, unknown>)[key];
      return Array.isArray(value)
        ? !Array.isArray(current) || current.join(',') !== value.join(',')
        : current !== value;
    }),
  );
  return Object.keys(changed).length > 0 ? changed : null;
}
