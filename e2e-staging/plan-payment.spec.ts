import { expect, type Locator, type Page, test } from '@playwright/test';
import { PAYER, type Session, signIn } from './session.js';

const STRIPE = 'https://api.stripe.com/v1';

// The test-mode key of this environment's own account at the payment
// provider. A live key is refused: this check never touches real money.
function stripeKey(): string {
  const key = process.env.STAGING_STRIPE_SECRET_KEY ?? '';
  if (!/^(sk|rk)_test_/.test(key)) {
    throw new Error('STAGING_STRIPE_SECRET_KEY must be a test-mode key');
  }
  return key;
}

async function stripe<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${STRIPE}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${stripeKey()}`, ...init.headers },
  });
  if (!res.ok) throw new Error(`Stripe ${path}: ${res.status}`);
  return (await res.json()) as T;
}

type BillingStatus = {
  hasActiveSubscription: boolean;
  subscription: {
    planName: string;
    status: string;
    billingInterval: string;
    priceCents: number;
    withdrawableUntil: string | null;
    changeable?: boolean;
    nextPlan: { name: string; priceCents: number } | null;
  } | null;
};

type PlanOnSale = {
  id: string;
  name: string;
  priceCents: number;
  addOn: boolean;
  forAccountType: string | null;
};

// The cheapest plan on sale that any profile can have: which one it is may
// change, and this check buys what is sold.
async function cheapestPlan(session: Session): Promise<PlanOnSale> {
  const res = await session.get('/payments/plans');
  expect(res.ok(), await res.text()).toBe(true);
  const [plan] = ((await res.json()) as PlanOnSale[])
    .filter((p) => !p.addOn && !p.forAccountType && p.priceCents > 0)
    .sort((a, b) => a.priceCents - b.priceCents);
  if (!plan) throw new Error('No plan on sale for any profile');
  return plan;
}

// The plan held is changed at the provider: for a creator's plan, that starts
// now for the amount shown, and back for the one it had, which would come at
// the renewal and is taken back. Ends on the creator's plan.
async function changePlan(
  session: Session,
  held: PlanOnSale,
  subscriptionId: string,
) {
  const { page } = session;
  const typed = await session.put('/profiles/me', { accountType: 'CREATOR' });
  expect(typed.ok(), await typed.text()).toBe(true);
  const plans = (await (
    await session.get('/payments/plans')
  ).json()) as Array<PlanOnSale>;
  const higher = plans.find(
    (p) => p.forAccountType === 'CREATOR' && p.priceCents > held.priceCents,
  );
  if (!higher) throw new Error('No higher-priced plan for a creator on sale');

  await page.goto('/accounts/billing');
  await page
    .getByRole('button', { name: `Change to ${higher.name}` })
    .click({ timeout: 30_000 });
  // What the provider works out for the change: nearly the whole month paid
  // is taken off.
  const preview = await session.get(
    `/payments/plan/change?planId=${higher.id}`,
  );
  expect(preview.ok(), await preview.text()).toBe(true);
  const { direction, amountDueCents } = (await preview.json()) as {
    direction: string;
    amountDueCents: number;
  };
  expect(direction).toBe('up');
  const difference = higher.priceCents - held.priceCents;
  expect(amountDueCents).toBeGreaterThanOrEqual(difference);
  expect(amountDueCents).toBeLessThanOrEqual(
    difference + Math.ceil(held.priceCents / (28 * 24)),
  );
  const dialog = page.getByRole('dialog', {
    name: `Change to ${higher.name}?`,
  });
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: /^Pay / }).click();
  await expect
    .poll(async () => (await billing(session)).subscription?.planName, {
      timeout: 90_000,
      intervals: [3_000],
    })
    .toBe(higher.name);
  expect((await billing(session)).subscription).toMatchObject({
    billingInterval: 'month',
    priceCents: higher.priceCents,
    changeable: true,
    nextPlan: null,
  });
  // No more was charged than what was shown, and it is paid.
  const latestInvoice = async () => {
    const sub = await stripe<{ latest_invoice: string }>(
      `/subscriptions/${subscriptionId}`,
    );
    return stripe<{ id: string; status: string; amount_paid: number }>(
      `/invoices/${sub.latest_invoice}`,
    );
  };
  const charged = await latestInvoice();
  expect(charged.status).toBe('paid');
  expect(charged.amount_paid).toBeGreaterThanOrEqual(difference);
  expect(charged.amount_paid).toBeLessThanOrEqual(amountDueCents + 1);

  // The lower-priced one waits for the renewal, and nothing is invoiced.
  const back = await session.post('/payments/plan/change', {
    planId: held.id,
    direction: 'down',
  });
  expect(back.ok(), await back.text()).toBe(true);
  // Asked again for a while: a notice of the charge may still be on its way.
  const shown = (what: Record<string, unknown>) =>
    expect(async () =>
      expect((await billing(session)).subscription).toMatchObject(what),
    ).toPass({ timeout: 60_000, intervals: [3_000] });
  await shown({
    planName: higher.name,
    priceCents: higher.priceCents,
    changeable: false,
    nextPlan: { name: held.name, priceCents: held.priceCents },
  });
  expect((await latestInvoice()).id).toBe(charged.id);
  const kept = await session.post('/payments/plan/change/undo');
  expect(kept.ok(), await kept.text()).toBe(true);
  await shown({ planName: higher.name, changeable: true, nextPlan: null });
  expect((await latestInvoice()).id).toBe(charged.id);
}

type CheckoutSession = {
  id: string;
  status: string;
  customer: string | null;
  subscription: string | null;
  metadata: { userId?: string };
};

async function billing(session: Session): Promise<BillingStatus> {
  const res = await session.get('/payments/status');
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as BillingStatus;
}

// Ends at the provider every subscription a checkout of this account
// started that still runs: one left by an earlier run, or by this one if it
// stopped before withdrawing. The provider's notice then ends it in the app.
// Every completed checkout of the account, page after page and however old:
// a subscription left by an interrupted run renews on, while its checkout
// keeps the date it was made.
async function completedCheckouts(): Promise<CheckoutSession[]> {
  const all: CheckoutSession[] = [];
  let after = '';
  for (;;) {
    const page = await stripe<{ data: CheckoutSession[]; has_more: boolean }>(
      `/checkout/sessions?limit=100&status=complete${after}`,
    );
    all.push(...page.data);
    if (!page.has_more || page.data.length === 0) return all;
    after = `&starting_after=${page.data[page.data.length - 1].id}`;
  }
}

async function endOpenSubscriptions(userId: string) {
  for (const s of await completedCheckouts()) {
    if (s.metadata.userId !== userId || !s.subscription) continue;
    const sub = await stripe<{ status: string }>(
      `/subscriptions/${s.subscription}`,
    );
    if (sub.status !== 'canceled' && sub.status !== 'incomplete_expired') {
      await stripe(`/subscriptions/${s.subscription}`, { method: 'DELETE' });
    }
  }
}

// The provider's identity page in test mode offers its own test outcomes;
// the one that verifies the identity.
async function verifyIdentityWithTestData(page: Page) {
  await page.goto('/accounts/account');
  await page.getByRole('button', { name: 'Verify identity' }).click();
  await page.waitForURL(/^https:\/\/verify\.stripe\.com\//, {
    timeout: 30_000,
  });
  // The page shown only in test mode: "Complete with test data", with the
  // outcome chosen in a list and sent with "Submit".
  await page
    .getByRole('combobox', { name: 'autocompleteSetting' })
    .selectOption({ label: 'Verification success' }, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Submit' }).click({ timeout: 30_000 });
  // Back on CircleSfera once the provider is done, by itself or through
  // its own button.
  const back = page.getByRole('button', { name: /circlesfera|return|done/i });
  await Promise.race([
    page.waitForURL(/circlesfera\.com/, { timeout: 60_000 }),
    // Never fails the race itself: the address decides.
    back
      .first()
      .click({ timeout: 60_000 })
      .then(() => page.waitForURL(/circlesfera\.com/, { timeout: 30_000 }))
      .catch(() => new Promise<never>(() => undefined)),
  ]);
}

// A field of the provider's payment page, in whichever frame holds it: the
// card and the billing address sit in the provider's own frames. Waits for it
// to show, up to the time given.
async function fieldOnCheckout(
  page: Page,
  selector: string,
  timeout = 30_000,
): Promise<Locator | null> {
  const deadline = Date.now() + timeout;
  for (;;) {
    for (const frame of page.frames()) {
      const found = frame.locator(selector).first();
      if (await found.isVisible().catch(() => false)) return found;
    }
    if (Date.now() > deadline) return null;
    await page.waitForTimeout(500);
  }
}

// The provider's payment page, filled as a person does, with its test card.
// The fields are found by their standard autocomplete names, which stay when
// the provider redesigns its page (its own ids did not).
async function payOnCheckout(page: Page) {
  await page.waitForURL(/^https:\/\/checkout\.stripe\.com\//, {
    timeout: 30_000,
  });
  // The currency is left as the page offers it: switching it closes the
  // provider's test page. The refund is checked against what was paid.
  // A card, when the page offers other ways to pay first and the card form
  // is not open yet (clicking it then would close it).
  const cardForm = await fieldOnCheckout(
    page,
    'input[autocomplete$="cc-number"]',
    10_000,
  );
  const card = page.getByTestId('card-accordion-item-button');
  if (!cardForm && (await card.isVisible().catch(() => false))) {
    await card.click();
  }
  const fill = async (selector: string, value: string, required = true) => {
    const field = await fieldOnCheckout(
      page,
      selector,
      required ? 30_000 : 2_000,
    );
    if (field) await field.fill(value);
    else if (required) throw new Error(`No ${selector} on the payment page`);
  };
  await fill('input[autocomplete$="cc-number"]', '4242 4242 4242 4242');
  await fill('input[autocomplete$="cc-exp"]', '12 / 34');
  await fill('input[autocomplete$="cc-csc"]', '123');
  // Never saved with the provider's own wallet, which would ask for a phone.
  const save = await fieldOnCheckout(page, 'input[name="linkOptIn"]', 2_000);
  if (save && (await save.isChecked().catch(() => false))) {
    await save.uncheck({ force: true });
  }
  await fill(
    'input[autocomplete="billing name"], input[autocomplete="cc-name"]',
    'QA Payer',
    false,
  );
  const country = await fieldOnCheckout(
    page,
    'select[autocomplete$="country"]',
    2_000,
  );
  if (country) await country.selectOption('ES');
  await fill('input[autocomplete$="address-line1"]', 'Calle Mayor 1', false);
  await fill('input[autocomplete$="address-level2"]', 'Madrid', false);
  await fill('input[autocomplete$="postal-code"]', '28013', false);
  // The province, which an address in Spain needs.
  const province = await fieldOnCheckout(
    page,
    'select[autocomplete$="address-level1"]',
    2_000,
  );
  if (province) await province.selectOption({ label: 'Madrid' });
  // The pay button, by the test id of the page as it is now or as it was.
  const pay = await fieldOnCheckout(
    page,
    '[data-testid="payment-form-submit-button"]:not([disabled]), [data-testid="hosted-payment-submit-button"]:not([disabled])',
  );
  if (!pay) throw new Error('The pay button never became active');
  await pay.click();
}
// A plan bought on Pricing is paid on the provider's page in test mode; the
// provider's notice reaches this environment and the plan runs. Withdrawing
// at once ends it and refunds the payment at the provider.
test('a plan is bought on Pricing and paid at the provider, changed for another, and withdrawing ends it and refunds it', async ({
  browser,
}) => {
  test.setTimeout(420_000);
  stripeKey();
  // The checkout of this run is made after this moment.
  const since = Math.floor(Date.now() / 1000) - 60;
  const viewer = await signIn(browser, PAYER, { phone: true });
  const me = (await (await viewer.get('/profiles/me')).json()) as {
    userId?: string;
    user?: { id: string };
  };
  const userId = me.userId ?? me.user?.id;
  expect(userId).toBeTruthy();
  if (!userId) return;

  try {
    // Nothing left running from an earlier run.
    await endOpenSubscriptions(userId);
    await expect
      .poll(async () => (await billing(viewer)).hasActiveSubscription, {
        timeout: 90_000,
        intervals: [5_000],
      })
      .toBe(false);

    // Someone 18 or older pays, by the date of birth the Test Account was made with;
    // a plan carries the badge, so it also needs the identity verified.
    const page = viewer.page;
    const verified = async () => {
      const now = (await (await viewer.get('/profiles/me')).json()) as {
        identityVerifiedAt?: string | null;
      };
      return !!now.identityVerifiedAt;
    };
    if (!(await verified())) {
      const asked = Math.floor(Date.now() / 1000) - 5;
      await verifyIdentityWithTestData(page);
      // What the provider holds of the session, so a failure shows where it
      // stopped.
      const provider = async () => {
        const sessions = await stripe<{
          data: Array<{ status: string; metadata: { userId?: string } }>;
        }>(`/identity/verification_sessions?limit=10&created[gte]=${asked}`);
        const mine = sessions.data.find((s) => s.metadata.userId === userId);
        return `provider: ${mine?.status ?? 'no session'}`;
      };
      await expect
        .poll(
          async () => {
            const sync = await viewer.post('/users/identity-session/sync');
            if (await verified()) return 'identity verified';
            return `not verified; sync: ${sync.status()}; ${await provider()}`;
          },
          { timeout: 90_000, intervals: [5_000] },
        )
        .toBe('identity verified');
    }

    // By the month.
    const plan = await cheapestPlan(viewer);
    await page.goto('/pricing');
    await page
      .getByRole('button', { name: `Choose ${plan.name}` })
      .click({ timeout: 30_000 });
    const dialog = page.getByRole('dialog', { name: 'Before you pay' });
    await dialog.getByRole('checkbox').check();
    await dialog.getByRole('button', { name: 'Continue to payment' }).click();
    await payOnCheckout(page);

    // Back in the app, and the provider's notice applied.
    await page.waitForURL(/\/accounts\/billing\?.*success=true/, {
      timeout: 90_000,
    });
    await expect
      .poll(async () => (await billing(viewer)).subscription?.status, {
        timeout: 120_000,
        intervals: [5_000],
      })
      .toBe('ACTIVE');
    const bought = await billing(viewer);
    expect(bought.subscription).toMatchObject({
      planName: plan.name,
      billingInterval: 'month',
      priceCents: plan.priceCents,
    });
    expect(bought.subscription?.withdrawableUntil).toBeTruthy();

    // Changed for another plan, then withdrawn from within the 14 days: it
    // ends, and both payments are refunded.
    const sessions = await stripe<{ data: CheckoutSession[] }>(
      `/checkout/sessions?limit=10&status=complete&created[gte]=${since}`,
    );
    const paid = sessions.data.find((s) => s.metadata.userId === userId);
    expect(
      paid?.subscription,
      'the subscription the checkout made',
    ).toBeTruthy();
    // On a pull request, staging still runs the version before it, which may
    // not change plans yet. After a deploy it always has to.
    const beforeItsDeploy =
      process.env.GITHUB_EVENT_NAME === 'pull_request' &&
      bought.subscription?.changeable === undefined;
    if (!beforeItsDeploy) {
      await changePlan(viewer, plan, paid?.subscription ?? '');
    }
    const withdrawn = await viewer.post('/payments/plan/withdraw');
    expect(withdrawn.ok(), await withdrawn.text()).toBe(true);
    await expect
      .poll(async () => (await billing(viewer)).hasActiveSubscription, {
        timeout: 90_000,
        intervals: [5_000],
      })
      .toBe(false);
    const sub = await stripe<{ status: string }>(
      `/subscriptions/${paid?.subscription}`,
    );
    expect(sub.status).toBe('canceled');
    // What was paid for each plan: the first, and the difference.
    const { data: invoices } = await stripe<{
      data: Array<{
        amount_paid: number;
        payments?: { data: Array<{ payment: { payment_intent?: string } }> };
      }>;
    }>(
      `/invoices?subscription=${paid?.subscription}&status=paid&expand[]=data.payments`,
    );
    expect(invoices).toHaveLength(beforeItsDeploy ? 1 : 2);
    const paidCents = invoices.reduce((sum, i) => sum + i.amount_paid, 0);
    // The unused part of the month: each plan ran for a few minutes, so all
    // of what was paid but what an hour of a 28-day month is worth for each,
    // at most.
    const leastCents = Math.floor(paidCents * (1 - 2 / (28 * 24)));
    const refundedCents = async () => {
      let total = 0;
      for (const invoice of invoices) {
        const intent = invoice.payments?.data[0]?.payment.payment_intent;
        expect(intent, 'the payment of the invoice').toBeTruthy();
        const refunds = await stripe<{
          data: Array<{ status: string; amount: number }>;
        }>(`/refunds?payment_intent=${intent}`);
        for (const refund of refunds.data) {
          if (refund.status !== 'failed') total += refund.amount;
        }
      }
      return total;
    };
    await expect
      .poll(refundedCents, { timeout: 60_000, intervals: [5_000] })
      .toBeGreaterThanOrEqual(leastCents);
    expect(await refundedCents()).toBeLessThanOrEqual(paidCents);
  } finally {
    await endOpenSubscriptions(userId).catch(() => undefined);
    await viewer
      .put('/profiles/me', { accountType: 'PERSONAL' })
      .catch(() => undefined);
    await viewer.context.close().catch(() => undefined);
  }
});
