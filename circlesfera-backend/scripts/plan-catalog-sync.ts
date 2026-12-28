import type { PrismaClient } from '@prisma/client';
import type Stripe from 'stripe';
import {
  type CatalogPlan,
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
  type StoredPlan,
  staleProductDescription,
} from './plan-catalog.ts';

type Sync = {
  stripe: Stripe;
  prisma: Pick<PrismaClient, 'platformPlan' | '$transaction'>;
  apply: boolean;
  log: (line: string) => void;
};

/**
 * Sets the stored platform plans to the catalog, and creates in the payment
 * provider what a plan lacks there. Returns what could not be done.
 *
 * It can be cut at any point and run again: a product is found by its label,
 * and only the price it lacks is created. Each creation carries a key of its
 * own, so a repeat of a request whose answer was lost gives back the same
 * product or price instead of a second one. It never changes nor archives a
 * price, and touches no product but those of the plans in the catalog.
 *
 * The plans new to the database go on sale together, in the same step that
 * takes the ones no longer sold off it, and only when every plan of the
 * catalog could be checked: until then the ones on sale stay so.
 */
export async function syncPlanCatalog({
  stripe,
  prisma,
  apply,
  log,
}: Sync): Promise<string[]> {
  const problems: string[] = [];
  const would = apply ? '' : 'WOULD ';

  const products = await listProducts(stripe, true);
  // Read only when a product is missing: one archived there was withdrawn by
  // a person, and is not created again behind them.
  let archived: ProviderProduct[] | null = null;
  const stored: StoredPlan[] = await prisma.platformPlan.findMany();
  // A price that leaves VAT to the account follows its tax default; when
  // it cannot be read, such a price is refused rather than assumed.
  const accountTaxBehavior = await stripe.tax.settings
    .retrieve()
    .then((settings) => settings.defaults.tax_behavior ?? null)
    .catch(() => null);
  log(`Account tax default: ${accountTaxBehavior ?? 'unknown'}`);

  // The stored plans as they will be, to decide what goes off sale.
  const rows = new Map(stored.map((row) => [row.id, row]));
  const additions: NonNullable<ReturnType<typeof planUpdate>>[] = [];
  // A dry run cannot read the prices of what it does not create.
  let toCreate = false;

  for (const plan of PLAN_CATALOG) {
    // The product the plan is sold with here, whatever it is called there.
    const isOfStoredPlan = ({ id }: ProviderProduct) =>
      stored.some(
        (row) =>
          row.stripeProductId === id &&
          row.name === plan.name &&
          !isRetiredPlan(row),
      );
    const found = findProviderProduct(products, plan);
    if (found.missing) {
      found.product = products.find(isOfStoredPlan);
    }
    if (found.missing && !found.product) {
      archived ??= await listProducts(stripe, false);
      const withdrawn = archived.find(
        (candidate) =>
          candidate.metadata?.circlesfera_plan === plan.name ||
          isOfStoredPlan(candidate),
      );
      if (withdrawn) {
        problems.push(
          `${plan.name}: its product is archived in the provider (${withdrawn.id})`,
        );
        continue;
      }
      log(`${would}CREATE the product of ${plan.name} in the provider`);
      if (!apply) {
        toCreate = true;
        for (const interval of ['month', 'year'] as const) {
          logPrice(log, would, plan, interval);
        }
        continue;
      }
      found.product = await createProduct(stripe, plan, plansTaxCode(products));
    } else if (!found.product) {
      problems.push(found.problem as string);
      continue;
    }
    const product = found.product as ProviderProduct;

    const holder = stored.find(
      (row) => isRetiredPlan(row) && row.stripeProductId === product.id,
    );
    if (holder) {
      problems.push(
        `${plan.name}: its product ${product.id} is the one of ${holder.name}, no longer sold`,
      );
      continue;
    }

    const prices: ProviderPrice[] = [];
    for await (const price of stripe.prices.list({
      product: product.id,
      limit: 100,
    })) {
      prices.push(price as unknown as ProviderPrice);
    }
    const activePrices = prices.filter((price) => price.active);
    const missing = missingPrices(product, prices, plan);
    if (missing.month) {
      logPrice(log, would, plan, 'month');
      if (!apply) {
        toCreate = true;
        if (missing.year) logPrice(log, would, plan, 'year');
        continue;
      }
      activePrices.push(await createPrice(stripe, product, plan, 'month'));
    }
    const price = planPrice(product, activePrices);
    const wrong = priceProblems(price, plan, accountTaxBehavior);
    if (wrong.length > 0) {
      problems.push(...wrong);
      continue;
    }
    // Only once its price says that the product is the plan's.
    if (staleProductDescription(product)) {
      log(`${would}CLEAR the description of ${plan.name} in the provider`);
      if (apply) await stripe.products.update(product.id, { description: '' });
    }
    if (missing.year) {
      logPrice(log, would, plan, 'year');
      if (apply) {
        activePrices.push(await createPrice(stripe, product, plan, 'year'));
      }
    }
    const yearly = planYearlyPrice(activePrices, plan, accountTaxBehavior);
    if (yearly.notice && (apply || !missing.year)) {
      log(`NOTICE ${yearly.notice}`);
    }

    const row = findStoredPlan(stored, plan, product.id);
    const update = planUpdate(
      row,
      plan,
      product.id,
      (price as ProviderPrice).id,
      yearly.price && plan.yearlyPriceCents
        ? { id: yearly.price.id, cents: plan.yearlyPriceCents }
        : null,
    );
    if (!update) {
      log(`SAME ${plan.name}`);
    } else if (row) {
      log(`${would}SET ${row.name}: ${JSON.stringify(update)}`);
      if (apply) {
        await prisma.platformPlan.update({
          where: { id: row.id },
          data: update,
        });
      }
      rows.set(row.id, { ...row, ...update });
    } else {
      additions.push(update);
    }
  }

  if (problems.length > 0 || toCreate) {
    for (const { name } of additions) {
      log(`WAIT ${name}: goes on sale once every plan can be checked`);
    }
    return problems;
  }

  for (const addition of additions) {
    log(`${would}ADD ${addition.name}: ${JSON.stringify(addition)}`);
  }
  const offSale = plansToTakeOffSale([
    ...rows.values(),
    ...(additions as StoredPlan[]),
  ]);
  for (const { name } of offSale) log(`${would}TAKE OFF SALE ${name}`);
  if (apply && additions.length + offSale.length > 0) {
    await prisma.$transaction([
      ...additions.map((data) =>
        prisma.platformPlan.create({
          data: data as Parameters<
            typeof prisma.platformPlan.create
          >[0]['data'],
        }),
      ),
      prisma.platformPlan.updateMany({
        where: { id: { in: offSale.map((row) => row.id) } },
        data: { isActive: false },
      }),
    ]);
  }
  return problems;
}

async function listProducts(
  stripe: Stripe,
  active: boolean,
): Promise<ProviderProduct[]> {
  const products: ProviderProduct[] = [];
  for await (const product of stripe.products.list({
    active,
    limit: 100,
    expand: ['data.default_price'],
  })) {
    products.push(product as unknown as ProviderProduct);
  }
  return products;
}

async function createProduct(
  stripe: Stripe,
  plan: CatalogPlan,
  taxCode: string | undefined,
): Promise<ProviderProduct> {
  const product = await stripe.products.create(
    {
      name: plan.name,
      metadata: { circlesfera_plan: plan.name },
      ...(taxCode && { tax_code: taxCode }),
    },
    { idempotencyKey: `plan-catalog:product:${plan.name}` },
  );
  return product as unknown as ProviderProduct;
}

const amountOf = (plan: CatalogPlan, interval: 'month' | 'year') =>
  interval === 'year' ? plan.yearlyPriceCents : plan.priceCents;

function logPrice(
  log: Sync['log'],
  would: string,
  plan: CatalogPlan,
  interval: 'month' | 'year',
) {
  const cents = amountOf(plan, interval);
  if (!cents) return;
  log(
    `${would}CREATE the price of ${plan.name} by the ${interval}: ${cents} cents in euros, VAT included`,
  );
}

async function createPrice(
  stripe: Stripe,
  product: ProviderProduct,
  plan: CatalogPlan,
  interval: 'month' | 'year',
): Promise<ProviderPrice> {
  const cents = amountOf(plan, interval);
  const price = await stripe.prices.create(
    {
      product: product.id,
      currency: 'eur',
      unit_amount: cents,
      recurring: { interval },
      tax_behavior: 'inclusive',
      metadata: { circlesfera_plan: plan.name },
    },
    {
      idempotencyKey: `plan-catalog:price:${product.id}:${interval}:${cents}`,
    },
  );
  return price as unknown as ProviderPrice;
}
