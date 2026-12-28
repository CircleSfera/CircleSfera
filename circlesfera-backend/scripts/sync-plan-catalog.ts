import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import pkg from 'pg';
import Stripe from 'stripe';
import { syncPlanCatalog } from './plan-catalog-sync.ts';

const { Pool } = pkg;

// Sets the stored platform plans to the catalog: their names, prices, what
// they include and the product and price of each in this environment's own
// payment provider account (live in production, test in staging), so an
// environment never names another's prices. A product or a price of the
// catalog the account lacks is created there, a plan missing in the database
// is added, and the plans no longer sold are taken off sale. It prints what
// would change and changes nothing unless APPLY=1. Subscriptions are never
// touched. Runs with plain Node inside the backend image, with APPLY=1 after
// every deploy of each environment.
async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) throw new Error('STRIPE_SECRET_KEY is not set');
  const apply = process.env.APPLY === '1';

  const pool = new Pool({ connectionString });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  let problems: string[] = [];

  try {
    console.log(
      `Payment provider: ${secretKey.includes('_live_') ? 'live' : 'test'} account`,
    );
    problems = await syncPlanCatalog({
      stripe: new Stripe(secretKey),
      prisma,
      apply,
      log: (line) => console.log(line),
    });
    for (const problem of problems) console.log(`PROBLEM ${problem}`);
    console.log(apply ? 'Applied.' : 'Dry run: nothing was changed.');
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
  // A plan that could not be checked is left as it was, and the run fails
  // so that it is seen.
  if (problems.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
