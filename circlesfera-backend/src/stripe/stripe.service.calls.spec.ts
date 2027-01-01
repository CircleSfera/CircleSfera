import { ErrorCode } from '@circlesfera/shared';
import type { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isProviderErrorResponse } from './stripe-errors.js';
import { RefundedOutsideError } from './stripe-refunds.service.js';
import { stripeServices } from './testing/stripe-services.js';

// What the service asks the payment provider, and what it does with the
// answer. The provider's client is replaced: nothing here reaches it.
const client = {
  checkout: {
    sessions: {
      create: vi.fn(),
      retrieve: vi.fn(),
      expire: vi.fn(),
      list: vi.fn(),
    },
  },
  refunds: { create: vi.fn(), list: vi.fn(), retrieve: vi.fn() },
  creditNotes: {
    create: vi.fn(),
    preview: vi.fn(),
    list: vi.fn(),
    retrieve: vi.fn(),
  },
  paymentIntents: { retrieve: vi.fn() },
  invoices: { list: vi.fn(), voidInvoice: vi.fn(), createPreview: vi.fn() },
  invoicePayments: { list: vi.fn() },
  customers: {
    create: vi.fn(),
    update: vi.fn(),
    listTaxIds: vi.fn(),
    createTaxId: vi.fn(),
    deleteTaxId: vi.fn(),
  },
  billingPortal: { sessions: { create: vi.fn() } },
  webhooks: { constructEvent: vi.fn() },
  subscriptions: { retrieve: vi.fn(), update: vi.fn(), cancel: vi.fn() },
  charges: { retrieve: vi.fn() },
  events: { list: vi.fn() },
  identity: { verificationSessions: { create: vi.fn(), retrieve: vi.fn() } },
};

const serviceWith = (env: Record<string, string | undefined> = {}) => {
  const service = stripeServices({
    get: vi.fn(
      (key: string) => ({ STRIPE_SECRET_KEY: 'sk_test_dummy', ...env })[key],
    ),
  } as unknown as ConfigService);
  (service.provider as unknown as { stripe: unknown }).stripe = client;
  const warn = vi.fn();
  for (const part of [service.provider, service.refunds]) {
    vi.spyOn(
      (part as unknown as { logger: { warn: () => void } }).logger,
      'warn',
    ).mockImplementation(warn);
  }
  return { service, warn };
};

beforeEach(() => {
  vi.clearAllMocks();
  client.paymentIntents.retrieve.mockResolvedValue({ amount_received: 999 });
});

describe('a company as a customer', () => {
  const company = {
    customerId: null,
    name: 'Acme GmbH',
    email: 'ana@example.com',
    locale: 'es',
    address: { country: 'DE', line1: 'Hauptstr. 1' },
    euVatId: 'DE123456789',
    metadata: { profileId: 'shop' },
  };

  it('is made with its address checked, and its VAT number', async () => {
    client.customers.create.mockResolvedValue({ id: 'cus_1' });
    client.customers.listTaxIds.mockReturnValue([]);
    const { service } = serviceWith();
    expect(await service.checkout.saveCompanyCustomer(company)).toBe('cus_1');
    expect(client.customers.create).toHaveBeenCalledWith({
      name: 'Acme GmbH',
      email: 'ana@example.com',
      preferred_locales: ['es'],
      address: company.address,
      metadata: { profileId: 'shop' },
      tax: { validate_location: 'immediately' },
    });
    expect(client.customers.createTaxId).toHaveBeenCalledWith('cus_1', {
      type: 'eu_vat',
      value: 'DE123456789',
    });
  });

  it('is made again when the provider no longer holds it, and only then', async () => {
    client.customers.listTaxIds.mockReturnValue([]);
    client.customers.create.mockResolvedValue({ id: 'cus_2' });
    const { service } = serviceWith();
    const held = { ...company, customerId: 'cus_1' };
    client.customers.update.mockRejectedValueOnce({ code: 'resource_missing' });
    expect(await service.checkout.saveCompanyCustomer(held)).toBe('cus_2');

    client.customers.create.mockClear();
    const refused = { code: 'customer_tax_location_invalid' };
    client.customers.update.mockRejectedValueOnce(refused);
    await expect(service.checkout.saveCompanyCustomer(held)).rejects.toBe(
      refused,
    );
    expect(client.customers.create).not.toHaveBeenCalled();
  });

  it('keeps no other VAT number, each of which would take the VAT off', async () => {
    client.customers.update.mockResolvedValue({ id: 'cus_1' });
    client.customers.listTaxIds.mockReturnValue([
      { id: 'txi_old', type: 'eu_vat', value: 'FR99999999999' },
      { id: 'txi_same', type: 'eu_vat', value: 'DE123456789' },
    ]);
    const { service } = serviceWith();
    await service.checkout.saveCompanyCustomer({
      ...company,
      customerId: 'cus_1',
    });
    expect(client.customers.create).not.toHaveBeenCalled();
    expect(client.customers.deleteTaxId.mock.calls).toEqual([
      ['cus_1', 'txi_old'],
    ]);
    expect(client.customers.createTaxId).not.toHaveBeenCalled();

    await service.checkout.saveCompanyCustomer({
      ...company,
      customerId: 'cus_1',
      euVatId: null,
    });
    expect(client.customers.deleteTaxId).toHaveBeenCalledWith(
      'cus_1',
      'txi_same',
    );
    expect(client.customers.createTaxId).not.toHaveBeenCalled();
  });
});

describe('StripeService at startup', () => {
  const prod = {
    NODE_ENV: 'production',
    STRIPE_SECRET_KEY: 'sk_live_fake',
    STRIPE_WEBHOOK_SECRET: 'whsec_fake',
    STRIPE_PAYMENT_METHOD_CONFIGURATION: 'pmc_1AbC2dEf',
    STRIPE_IDENTITY_KEY: 'rk_live_fake',
  };

  it('starts in production with real settings, without a word', () => {
    const { service, warn } = serviceWith(prod);

    expect(() => service.provider.onModuleInit()).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['a placeholder to change', 'sk_CHANGE_ME'],
    ['a dummy', 'sk_test_dummy'],
  ])(
    'refuses to start in production with a secret key that is %s',
    (_what, key) => {
      const { service } = serviceWith({ ...prod, STRIPE_SECRET_KEY: key });

      expect(() => service.provider.onModuleInit()).toThrow(
        /STRIPE_SECRET_KEY/,
      );
    },
  );

  it.each([
    ['missing', undefined],
    ['a placeholder to change', 'whsec_CHANGE_ME'],
    ['a dummy', 'whsec_dummy'],
  ])(
    'refuses to start in production with a webhook secret that is %s',
    (_what, secret) => {
      const { service } = serviceWith({
        ...prod,
        STRIPE_WEBHOOK_SECRET: secret,
      });

      expect(() => service.provider.onModuleInit()).toThrow(
        /STRIPE_WEBHOOK_SECRET/,
      );
    },
  );

  it('starts outside production with a dummy key, and says no real charge is made', () => {
    const { service, warn } = serviceWith();

    expect(() => service.provider.onModuleInit()).not.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('SIMULATOR'));
  });

  it('starts outside production with a test key, without a word', () => {
    const { service, warn } = serviceWith({
      STRIPE_SECRET_KEY: 'sk_test_1',
      STRIPE_IDENTITY_KEY: 'rk_test_1',
    });

    service.provider.onModuleInit();

    expect(warn).not.toHaveBeenCalled();
  });
});

describe('StripeService checkout, customers and subscriptions', () => {
  const { service } = serviceWith();

  it('creates a checkout with what it is given, its request options included', async () => {
    client.checkout.sessions.create.mockResolvedValue({ id: 'cs_1' });
    const params = { mode: 'payment' } as never;
    const options = { idempotencyKey: 'key-1' };

    await expect(
      service.checkout.createCheckoutSession(params, options),
    ).resolves.toEqual({ id: 'cs_1' });
    expect(client.checkout.sessions.create).toHaveBeenCalledWith(
      params,
      options,
    );
  });

  describe('while staff pause payments', () => {
    const withPayments = (enabled: boolean) => {
      const isEnabled = vi.fn().mockResolvedValue(enabled);
      const paused = stripeServices(
        {
          get: vi.fn((key: string) =>
            key === 'STRIPE_SECRET_KEY' ? 'sk_test_dummy' : undefined,
          ),
        } as unknown as ConfigService,
        { isEnabled } as never,
      );
      (paused.provider as unknown as { stripe: unknown }).stripe = client;
      return { paused, isEnabled };
    };

    it('opens no checkout and says payments are paused', async () => {
      const { paused, isEnabled } = withPayments(false);

      await expect(
        paused.checkout.createCheckoutSession({ mode: 'payment' } as never),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.PAYMENTS_PAUSED,
        status: 503,
      });
      expect(isEnabled).toHaveBeenCalledWith('payments_enabled');
      expect(client.checkout.sessions.create).not.toHaveBeenCalled();
    });

    it('lets a flow ask before it reaches Stripe, and answers when payments are on', async () => {
      await expect(
        withPayments(false).paused.checkout.assertPaymentsEnabled(),
      ).rejects.toMatchObject({ errorCode: ErrorCode.PAYMENTS_PAUSED });
      await expect(
        withPayments(true).paused.checkout.assertPaymentsEnabled(),
      ).resolves.toBeUndefined();
    });

    it('opens the checkout once payments are on', async () => {
      const { paused } = withPayments(true);
      client.checkout.sessions.create.mockResolvedValue({ id: 'cs_2' });

      await expect(
        paused.checkout.createCheckoutSession({ mode: 'payment' } as never),
      ).resolves.toEqual({ id: 'cs_2' });
    });
  });

  it('reads and expires a checkout by its id', async () => {
    client.checkout.sessions.retrieve.mockResolvedValue({ id: 'cs_1' });
    client.checkout.sessions.expire.mockResolvedValue({ status: 'expired' });

    await service.checkout.getCheckoutSession('cs_1', {
      expand: ['line_items'],
    });
    await expect(
      service.checkout.expireCheckoutSession('cs_1'),
    ).resolves.toEqual({
      status: 'expired',
    });

    expect(client.checkout.sessions.retrieve).toHaveBeenCalledWith('cs_1', {
      expand: ['line_items'],
    });
    expect(client.checkout.sessions.expire).toHaveBeenCalledWith('cs_1');
  });

  it('creates a customer and opens the billing portal for one', async () => {
    client.customers.create.mockResolvedValue({ id: 'cus_1' });
    client.billingPortal.sessions.create.mockResolvedValue({ url: 'portal' });

    await service.checkout.createCustomer('a@example.com', 'Ana', {
      idempotencyKey: 'key-2',
    });
    await service.checkout.createPortalSession('cus_1', 'https://app/back');

    expect(client.customers.create).toHaveBeenCalledWith(
      { email: 'a@example.com', name: 'Ana' },
      { idempotencyKey: 'key-2' },
    );
    expect(client.billingPortal.sessions.create).toHaveBeenCalledWith({
      customer: 'cus_1',
      return_url: 'https://app/back',
    });
  });

  it('reads a subscription by its id', async () => {
    client.subscriptions.retrieve.mockResolvedValue({ id: 'sub_1' });

    await expect(
      service.subscriptions.getSubscription('sub_1'),
    ).resolves.toEqual({
      id: 'sub_1',
    });
    expect(client.subscriptions.retrieve).toHaveBeenCalledWith('sub_1');
  });

  it('cancels a subscription at once unless asked to wait for the end of the period', async () => {
    await service.subscriptions.cancelSubscription('sub_1');
    expect(client.subscriptions.cancel).toHaveBeenCalledWith('sub_1');
    expect(client.subscriptions.update).not.toHaveBeenCalled();

    vi.clearAllMocks();
    await service.subscriptions.cancelSubscription('sub_1', true);
    expect(client.subscriptions.update).toHaveBeenCalledWith('sub_1', {
      cancel_at_period_end: true,
    });
    expect(client.subscriptions.cancel).not.toHaveBeenCalled();
  });

  it('resumes a subscription cancelled at the end of its period', async () => {
    await service.subscriptions.resumeSubscription('sub_1');
    expect(client.subscriptions.update).toHaveBeenCalledWith('sub_1', {
      cancel_at_period_end: false,
    });
  });

  it('reads a subscription with its latest invoice', async () => {
    await service.subscriptions.getSubscriptionWithInvoice('sub_1');
    expect(client.subscriptions.retrieve).toHaveBeenCalledWith('sub_1', {
      expand: ['latest_invoice'],
    });
  });

  it('moves a subscription to another price now, crediting the rest of the period, and applies it only once the charge is paid', async () => {
    await service.subscriptions.switchSubscriptionPrice({
      subscriptionId: 'sub_1',
      itemId: 'si_1',
      priceId: 'price_year',
      metadata: { plan_start_consent: 'accepted' },
      idempotencyKey: 'plan_yearly_key',
    });
    expect(client.subscriptions.update).toHaveBeenCalledWith(
      'sub_1',
      {
        items: [{ id: 'si_1', price: 'price_year' }],
        proration_behavior: 'always_invoice',
        billing_cycle_anchor: { type: 'now' },
        payment_behavior: 'pending_if_incomplete',
        metadata: { plan_start_consent: 'accepted' },
        expand: ['latest_invoice'],
      },
      { idempotencyKey: 'plan_yearly_key' },
    );
  });
});

describe('StripeService change of plan', () => {
  const { service } = serviceWith();

  it('works out what moving to another price now would charge, changing nothing', async () => {
    client.subscriptions.update.mockClear();
    client.invoices.createPreview.mockResolvedValue({ amount_due: 1233 });
    await expect(
      service.subscriptions.previewSubscriptionPrice({
        subscriptionId: 'sub_1',
        itemId: 'si_1',
        priceId: 'price_creator',
      }),
    ).resolves.toBe(1233);
    expect(client.invoices.createPreview).toHaveBeenCalledWith({
      subscription: 'sub_1',
      subscription_details: {
        items: [{ id: 'si_1', price: 'price_creator' }],
        proration_behavior: 'always_invoice',
        billing_cycle_anchor: { type: 'now' },
      },
    });
    expect(client.subscriptions.update).not.toHaveBeenCalled();
  });

  it('gives no date for what is left when the period starts again today, which the provider refuses', async () => {
    // As the provider answers it.
    const refusing = (details: Record<string, unknown>) => {
      if (details.billing_cycle_anchor && 'proration_date' in details) {
        throw new Error(
          'You cannot specify `proration_date` when `billing_cycle_anchor=now`',
        );
      }
    };
    client.invoices.createPreview.mockImplementationOnce(async (asked) => {
      refusing(asked.subscription_details);
      return { amount_due: 1233 };
    });
    client.subscriptions.update.mockImplementationOnce(async (_id, asked) => {
      refusing(asked);
      return { id: 'sub_1' };
    });
    const moving = {
      subscriptionId: 'sub_1',
      itemId: 'si_1',
      priceId: 'price_creator',
    };
    await expect(
      service.subscriptions.previewSubscriptionPrice(moving),
    ).resolves.toBe(1233);
    await expect(
      service.subscriptions.switchSubscriptionPrice({
        ...moving,
        metadata: {},
        idempotencyKey: 'plan_change_key',
      }),
    ).resolves.toEqual({ id: 'sub_1' });
  });

  it('gives another price from the next renewal, invoicing nothing now', async () => {
    await service.subscriptions.setNextSubscriptionPrice({
      subscriptionId: 'sub_1',
      itemId: 'si_1',
      priceId: 'price_plus',
      metadata: { next_plan: 'plus' },
      idempotencyKey: 'plan_change_key',
    });
    expect(client.subscriptions.update).toHaveBeenCalledWith(
      'sub_1',
      {
        items: [{ id: 'si_1', price: 'price_plus' }],
        proration_behavior: 'none',
        metadata: { next_plan: 'plus' },
      },
      { idempotencyKey: 'plan_change_key' },
    );
  });
});

describe('StripeService withdrawal from a plan', () => {
  // The provider's list, as the library pages through it.
  const listOf = (items: object[]) => ({
    async *[Symbol.asyncIterator]() {
      yield* items;
    },
  });
  const at = (iso: string) => new Date(iso).getTime() / 1000;
  const refund = (
    service: ReturnType<typeof stripeServices>,
    over: object = {},
  ) =>
    service.refunds.refundSubscriptionPayment({
      paymentIntentId: 'pi_1',
      amountInCents: 666,
      idempotencyKey: 'plan-withdrawal-sub_1',
      metadata: { reason: 'withdrawal', platformSubscriptionId: 'ps_1' },
      ...over,
    });

  it('counts what was given back by hand since a moment, and refunds only the rest', async () => {
    const { service } = serviceWith();
    const since = '2026-11-11T00:00:00Z';
    const byHand = (id: string, created: string, amount: number) => ({
      id,
      status: 'succeeded',
      amount,
      created: at(created),
      metadata: {},
    });
    client.refunds.list.mockReturnValue(
      listOf([
        byHand('re_after', since, 600),
        byHand('re_before', '2026-11-10T00:00:00Z', 100),
      ]),
    );
    client.paymentIntents.retrieve.mockResolvedValue({ amount_received: 1499 });
    client.refunds.create.mockResolvedValue({ id: 're_1', amount: 66 });

    await expect(
      refund(service, { countSince: new Date(since) }),
    ).resolves.toMatchObject({ refundedCents: 666 });
    expect(client.refunds.create.mock.calls[0][0]).toMatchObject({
      amount: 66,
    });
  });

  it('lists every open payment page of a customer, page after page', async () => {
    const { service } = serviceWith();
    client.checkout.sessions.list.mockReturnValue(
      listOf([{ id: 'cs_1' }, { id: 'cs_2' }]),
    );

    await expect(
      service.checkout.listOpenCheckoutSessions('cus_1'),
    ).resolves.toEqual([{ id: 'cs_1' }, { id: 'cs_2' }]);
    expect(client.checkout.sessions.list).toHaveBeenCalledWith({
      customer: 'cus_1',
      status: 'open',
      limit: 100,
    });
  });

  it('marks a second plan as a duplicate before ending it now', async () => {
    const { service } = serviceWith();
    client.subscriptions.update.mockResolvedValue({ id: 'sub_2' });
    client.subscriptions.cancel.mockResolvedValue({ id: 'sub_2' });

    await service.subscriptions.endDuplicateSubscription('sub_2');

    expect(client.subscriptions.update).toHaveBeenCalledWith('sub_2', {
      metadata: { duplicate_plan: 'true' },
    });
    expect(client.subscriptions.cancel).toHaveBeenCalledWith('sub_2', {
      prorate: false,
      invoice_now: false,
    });
    expect(
      client.subscriptions.update.mock.invocationCallOrder[0],
    ).toBeLessThan(client.subscriptions.cancel.mock.invocationCallOrder[0]);
  });

  it('ends a subscription now, with no credit and no final invoice', async () => {
    const { service } = serviceWith();
    client.subscriptions.cancel.mockResolvedValue({ id: 'sub_1' });

    await service.subscriptions.endSubscriptionNow('sub_1');

    expect(client.subscriptions.cancel).toHaveBeenCalledWith('sub_1', {
      prorate: false,
      invoice_now: false,
    });
  });

  it('reads the newest paid invoice: what was paid, the period of its charged lines and the payment it came from', async () => {
    const { service } = serviceWith();
    client.invoices.list.mockResolvedValue({
      data: [
        {
          id: 'in_1',
          total: 999,
          amount_paid: 999,
          currency: 'eur',
          // The invoice's own period is the one before it.
          period_start: at('2026-11-01T00:00:00Z'),
          period_end: at('2026-11-01T00:00:00Z'),
          lines: {
            data: [
              {
                amount: 999,
                period: {
                  start: at('2026-11-01T00:00:00Z'),
                  end: at('2026-12-01T00:00:00Z'),
                },
              },
              { amount: 0, period: { start: 0, end: 1 } },
            ],
          },
        },
      ],
    });
    client.invoicePayments.list.mockResolvedValue({
      data: [{ amount_paid: 999, payment: { payment_intent: 'pi_1' } }],
    });

    await expect(
      service.subscriptions.latestPaidInvoice('sub_1'),
    ).resolves.toEqual({
      id: 'in_1',
      totalCents: 999,
      amountPaidCents: 999,
      paidCents: 999,
      creditCents: 0,
      currency: 'eur',
      periodStart: new Date('2026-11-01T00:00:00Z'),
      periodEnd: new Date('2026-12-01T00:00:00Z'),
      paymentIntentId: 'pi_1',
    });
    expect(client.invoices.list).toHaveBeenCalledWith({
      subscription: 'sub_1',
      status: 'paid',
      limit: 1,
    });
    expect(client.invoicePayments.list).toHaveBeenCalledWith({
      invoice: 'in_1',
      status: 'paid',
    });
  });

  it('reads the credit taken off inside the invoice of a move to another price, and the period of the year charged', async () => {
    const { service } = serviceWith();
    client.invoices.list.mockResolvedValue({
      data: [
        {
          id: 'in_move',
          total: 8991,
          amount_paid: 8991,
          currency: 'eur',
          period_start: at('2026-11-01T00:00:00Z'),
          period_end: at('2026-11-01T00:00:00Z'),
          lines: {
            data: [
              // The unused part of the month, given back.
              {
                amount: -999,
                parent: { subscription_item_details: { proration: true } },
                period: {
                  start: at('2026-11-01T00:00:00Z'),
                  end: at('2026-12-01T00:00:00Z'),
                },
              },
              {
                amount: 9990,
                period: {
                  start: at('2026-11-01T00:00:00Z'),
                  end: at('2027-11-01T00:00:00Z'),
                },
              },
              // A credit of another kind is not the move's.
              {
                amount: -500,
                parent: { invoice_item_details: { proration: false } },
                period: { start: 0, end: 1 },
              },
            ],
          },
        },
      ],
    });
    client.invoicePayments.list.mockResolvedValue({
      data: [{ amount_paid: 8991, payment: { payment_intent: 'pi_2' } }],
    });

    await expect(
      service.subscriptions.latestPaidInvoice('sub_1'),
    ).resolves.toMatchObject({
      totalCents: 8991,
      creditCents: 999,
      periodStart: new Date('2026-11-01T00:00:00Z'),
      periodEnd: new Date('2027-11-01T00:00:00Z'),
    });
  });

  it('has no paid invoice for a subscription never paid, and no payment for an invoice that cost nothing', async () => {
    const { service } = serviceWith();
    client.invoices.list.mockResolvedValueOnce({ data: [] });
    await expect(
      service.subscriptions.latestPaidInvoice('sub_1'),
    ).resolves.toBeNull();

    client.invoices.list.mockResolvedValueOnce({
      data: [
        {
          id: 'in_0',
          amount_paid: 0,
          currency: 'eur',
          period_start: 1,
          period_end: 2,
          lines: { data: [] },
        },
      ],
    });
    await expect(
      service.subscriptions.latestPaidInvoice('sub_1'),
    ).resolves.toMatchObject({
      amountPaidCents: 0,
      paymentIntentId: null,
    });
    expect(client.invoicePayments.list).not.toHaveBeenCalled();
  });

  it('lists the paid invoices of a subscription, newest first, each as the latest is described, up to the number asked', async () => {
    const { service } = serviceWith();
    const free = (id: string, start: string, end: string) => ({
      id,
      total: 0,
      amount_paid: 0,
      currency: 'eur',
      period_start: at(start),
      period_end: at(end),
      lines: { data: [] },
    });
    client.invoices.list.mockReturnValueOnce(
      listOf([
        free('in_2', '2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z'),
        free('in_1', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z'),
        free('in_0', '2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z'),
      ]),
    );

    const invoices = await service.subscriptions.paidInvoices('sub_1', 2);

    expect(client.invoices.list).toHaveBeenCalledWith({
      subscription: 'sub_1',
      status: 'paid',
      limit: 2,
    });
    expect(invoices).toEqual([
      expect.objectContaining({
        id: 'in_2',
        periodStart: new Date('2026-12-01T00:00:00Z'),
        paymentIntentId: null,
      }),
      expect.objectContaining({
        id: 'in_1',
        periodStart: new Date('2026-11-01T00:00:00Z'),
      }),
    ]);
  });

  it('refunds the amount asked on the payment, as asked by the customer, once per key', async () => {
    const { service } = serviceWith();
    client.refunds.list.mockReturnValue(listOf([]));
    client.refunds.create.mockResolvedValue({ id: 're_1', amount: 666 });

    await expect(refund(service)).resolves.toEqual({
      refund: { id: 're_1', amount: 666 },
      refundedCents: 666,
    });
    expect(client.refunds.list).toHaveBeenCalledWith({
      payment_intent: 'pi_1',
      limit: 100,
    });
    expect(client.refunds.create).toHaveBeenCalledWith(
      {
        payment_intent: 'pi_1',
        amount: 666,
        reason: 'requested_by_customer',
        metadata: { reason: 'withdrawal', platformSubscriptionId: 'ps_1' },
      },
      { idempotencyKey: 'plan-withdrawal-sub_1-0' },
    );
  });

  it('never refunds more than is left of the payment after earlier refunds', async () => {
    const { service } = serviceWith();
    client.paymentIntents.retrieve.mockResolvedValue({ amount_received: 999 });
    client.refunds.list.mockReturnValue(
      listOf([
        { amount: 500, status: 'succeeded', metadata: {} },
        // A failed refund gave nothing back.
        { amount: 400, status: 'failed', metadata: {} },
      ]),
    );
    client.refunds.create.mockResolvedValue({ id: 're_2', amount: 499 });

    await refund(service);

    // What the payment received, less what stands refunded of it.
    expect(client.paymentIntents.retrieve).toHaveBeenCalledWith('pi_1');
    expect(client.refunds.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 499 }),
      expect.anything(),
    );
  });

  it('tells an error the provider answered from an outcome that is not known', () => {
    expect(
      isProviderErrorResponse({ type: 'StripeAPIError', statusCode: 500 }),
    ).toBe(true);
    expect(
      isProviderErrorResponse({
        type: 'StripeInvalidRequestError',
        statusCode: 400,
      }),
    ).toBe(true);
    // The connection failed: the provider may have done it.
    expect(isProviderErrorResponse({ type: 'StripeConnectionError' })).toBe(
      false,
    );
    expect(
      isProviderErrorResponse({
        type: 'StripeConnectionError',
        statusCode: 500,
      }),
    ).toBe(false);
    expect(isProviderErrorResponse(new Error('socket hang up'))).toBe(false);
    expect(isProviderErrorResponse(null)).toBe(false);
  });

  it('refunds nothing when nothing is asked or nothing is left', async () => {
    const { service } = serviceWith();
    await expect(refund(service, { amountInCents: 0 })).resolves.toEqual({
      refund: null,
      refundedCents: 0,
    });

    client.paymentIntents.retrieve.mockResolvedValue({ amount_received: 999 });
    client.refunds.list.mockReturnValue(
      listOf([{ amount: 999, status: 'succeeded', metadata: {} }]),
    );
    await expect(refund(service)).resolves.toEqual({
      refund: null,
      refundedCents: 0,
    });
    expect(client.refunds.create).not.toHaveBeenCalled();
  });

  it('counts every refund already made for the subscription, whatever its reason, and refunds only the rest of what is asked', async () => {
    const { service } = serviceWith();
    client.paymentIntents.retrieve.mockResolvedValue({ amount_received: 999 });
    // The add-on was refunded 500 when a plan that includes it was paid.
    client.refunds.list.mockReturnValue(
      listOf([
        {
          id: 're_plan',
          amount: 500,
          status: 'succeeded',
          metadata: {
            reason: 'add_on_in_plan',
            platformSubscriptionId: 'ps_1',
          },
        },
        // Another subscription's refund is not this one's.
        {
          amount: 100,
          status: 'succeeded',
          metadata: { reason: 'withdrawal', platformSubscriptionId: 'ps_2' },
        },
      ]),
    );
    client.refunds.create.mockResolvedValue({ id: 're_2', amount: 166 });

    await expect(refund(service)).resolves.toEqual({
      refund: { id: 're_2', amount: 166 },
      refundedCents: 666,
    });
    expect(client.refunds.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 166 }),
      expect.anything(),
    );
  });

  it('refunds nothing more when the refunds already made for the subscription cover what is asked', async () => {
    const { service } = serviceWith();
    client.paymentIntents.retrieve.mockResolvedValue({ amount_received: 999 });
    client.refunds.list.mockReturnValue(
      listOf([
        {
          id: 're_plan',
          amount: 700,
          status: 'succeeded',
          metadata: {
            reason: 'add_on_in_plan',
            platformSubscriptionId: 'ps_1',
          },
        },
      ]),
    );

    await expect(refund(service)).resolves.toEqual({
      refund: null,
      refundedCents: 700,
    });
    expect(client.refunds.create).not.toHaveBeenCalled();
  });

  it('returns the withdrawal refund already made instead of refunding twice', async () => {
    const { service } = serviceWith();
    const earlier = {
      id: 're_1',
      amount: 666,
      status: 'succeeded',
      metadata: { reason: 'withdrawal', platformSubscriptionId: 'ps_1' },
    };
    client.refunds.list.mockReturnValue(listOf([earlier]));

    await expect(refund(service, { amountInCents: 650 })).resolves.toEqual({
      refund: earlier,
      refundedCents: 666,
    });
    expect(client.refunds.create).not.toHaveBeenCalled();
  });

  it('returns a withdrawal refund still pending on the bank instead of refunding twice', async () => {
    const { service } = serviceWith();
    const pending = {
      id: 're_1',
      amount: 666,
      status: 'pending',
      metadata: { reason: 'withdrawal', platformSubscriptionId: 'ps_1' },
    };
    client.refunds.list.mockReturnValue(listOf([pending]));

    await expect(refund(service)).resolves.toEqual({
      refund: pending,
      refundedCents: 666,
    });
    expect(client.refunds.create).not.toHaveBeenCalled();
  });

  it('refunds again after a withdrawal refund failed, with a new key, not counting what gave nothing back', async () => {
    const { service } = serviceWith();
    client.refunds.list.mockReturnValue(
      listOf([
        {
          id: 're_failed',
          amount: 666,
          status: 'failed',
          metadata: { reason: 'withdrawal', platformSubscriptionId: 'ps_1' },
        },
        {
          id: 're_canceled',
          amount: 666,
          status: 'canceled',
          metadata: { reason: 'withdrawal', platformSubscriptionId: 'ps_1' },
        },
      ]),
    );
    client.refunds.create.mockResolvedValue({ id: 're_3', amount: 666 });

    await expect(refund(service)).resolves.toEqual({
      refund: { id: 're_3', amount: 666 },
      refundedCents: 666,
    });
    expect(client.refunds.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 666 }),
      { idempotencyKey: 'plan-withdrawal-sub_1-2' },
    );
  });

  it('voids every open invoice of the subscription, leaving one paid or voided meanwhile', async () => {
    const { service } = serviceWith();
    client.invoices.list.mockReturnValue(
      listOf([{ id: 'in_1' }, { id: 'in_2' }]),
    );
    client.invoices.voidInvoice
      .mockResolvedValueOnce({ id: 'in_1' })
      .mockRejectedValueOnce(
        Object.assign(new Error('already paid'), {
          type: 'StripeInvalidRequestError',
        }),
      );

    await expect(service.subscriptions.voidOpenInvoices('sub_1')).resolves.toBe(
      1,
    );
    expect(client.invoices.list).toHaveBeenCalledWith({
      subscription: 'sub_1',
      status: 'open',
      limit: 100,
    });
    expect(client.invoices.voidInvoice).toHaveBeenCalledWith('in_1');
    expect(client.invoices.voidInvoice).toHaveBeenCalledWith('in_2');
  });

  it('throws when an open invoice cannot be voided for another reason', async () => {
    const { service } = serviceWith();
    client.invoices.list.mockReturnValue(listOf([{ id: 'in_1' }]));
    client.invoices.voidInvoice.mockRejectedValueOnce(
      Object.assign(new Error('down'), { type: 'StripeAPIError' }),
    );

    await expect(
      service.subscriptions.voidOpenInvoices('sub_1'),
    ).rejects.toThrow('down');
  });
});

describe('StripeService refund of a checkout', () => {
  const refund = (
    service: ReturnType<typeof stripeServices>,
    amountInCents: number,
    extra: object = {},
  ) =>
    service.refunds.createRefundFromCheckoutSession({
      checkoutSessionId: 'cs_1',
      amountInCents,
      idempotencyKey: 'refund-key',
      ...extra,
    });

  it('refunds the payment of the checkout, once per key', async () => {
    const { service } = serviceWith();
    client.checkout.sessions.retrieve.mockResolvedValue({
      payment_intent: 'pi_1',
      amount_total: 1000,
    });
    client.refunds.create.mockResolvedValue({ id: 're_1' });

    await expect(
      refund(service, 400, { metadata: { promotionId: 'promo-1' } }),
    ).resolves.toEqual({ id: 're_1' });

    expect(client.checkout.sessions.retrieve).toHaveBeenCalledWith('cs_1', {
      expand: ['payment_intent'],
    });
    expect(client.refunds.create).toHaveBeenCalledWith(
      {
        payment_intent: 'pi_1',
        amount: 400,
        reason: 'requested_by_customer',
        metadata: { promotionId: 'promo-1' },
      },
      { idempotencyKey: 'refund-key' },
    );
  });

  it('returns the refund the payment already holds for the same promotion instead of a second one, whatever was asked', async () => {
    const { service } = serviceWith();
    client.checkout.sessions.retrieve.mockResolvedValue({
      payment_intent: 'pi_1',
      amount_total: 1000,
    });
    const standing = {
      id: 're_cancel',
      amount: 400,
      status: 'succeeded',
      metadata: { promotionId: 'promo-1', type: 'user-cancel' },
    };
    const refundsOf = (items: object[]) => ({
      async *[Symbol.asyncIterator]() {
        yield* items;
      },
    });
    client.refunds.list.mockReturnValue(
      refundsOf([
        // One that gave nothing back does not count, nor another's.
        { ...standing, id: 're_failed', status: 'failed' },
        { ...standing, id: 're_other', metadata: { promotionId: 'promo-2' } },
        standing,
      ]),
    );

    await expect(
      refund(service, 350, {
        metadata: { promotionId: 'promo-1', type: 'ended-unspent' },
        oncePer: 'promotionId',
      }),
    ).resolves.toBe(standing);
    expect(client.refunds.list).toHaveBeenCalledWith({
      payment_intent: 'pi_1',
      limit: 100,
    });
    expect(client.refunds.create).not.toHaveBeenCalled();

    const ask = () =>
      refund(service, 350, {
        metadata: { promotionId: 'promo-1', type: 'ended-unspent' },
        oncePer: 'promotionId',
      });
    // Its own was refused by the bank: told, never made again.
    for (const status of ['failed', 'canceled']) {
      const refused = { ...standing, id: 're_refused', status };
      client.refunds.list.mockReturnValue(refundsOf([refused]));
      await expect(ask()).resolves.toBe(refused);
    }
    expect(client.refunds.create).not.toHaveBeenCalled();

    // None was ever asked for it: refunded.
    client.refunds.list.mockReturnValue(refundsOf([]));
    client.refunds.create.mockResolvedValue({ id: 're_new' });
    await expect(ask()).resolves.toEqual({ id: 're_new' });

    // Stopped by a dispute of the payment: owed again, with a key of its
    // own, unless the bank refused another one.
    const stopped = {
      ...standing,
      id: 're_stopped',
      status: 'failed',
      failure_reason: 'charge_for_pending_refund_disputed',
    };
    client.refunds.list.mockReturnValue(refundsOf([stopped]));
    await expect(ask()).resolves.toEqual({ id: 're_new' });
    expect(client.refunds.create).toHaveBeenLastCalledWith(expect.anything(), {
      idempotencyKey: 'refund-key-after-re_stopped',
    });
    const refused = { ...standing, id: 're_refused', status: 'failed' };
    client.refunds.list.mockReturnValue(refundsOf([stopped, refused]));
    await expect(ask()).resolves.toBe(refused);
    expect(client.refunds.create).toHaveBeenCalledTimes(2);
  });

  it('refunds nothing when the payment holds a refund made outside, as by hand in the dashboard, and says which', async () => {
    const { service } = serviceWith();
    client.checkout.sessions.retrieve.mockResolvedValue({
      payment_intent: 'pi_1',
      amount_total: 10000,
    });
    const refundsOf = (items: object[]) => ({
      async *[Symbol.asyncIterator]() {
        yield* items;
      },
    });
    const ask = () =>
      refund(service, 3000, {
        metadata: { promotionId: 'promo-1', type: 'ended-unspent' },
        oncePer: 'promotionId',
      });
    // 100 paid, 70 spent, 30 refunded by hand earlier, with no metadata;
    // one pending on the bank counts the same.
    for (const status of ['succeeded', 'pending']) {
      client.refunds.list.mockReturnValue(
        refundsOf([{ id: 're_by_hand', amount: 3000, status, metadata: {} }]),
      );

      const error = await ask().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(RefundedOutsideError);
      expect(error).toMatchObject({
        paymentIntentId: 'pi_1',
        refundId: 're_by_hand',
        inFull: false,
      });
    }
    // The rest given back by hand too: nothing of the payment is left.
    for (const [status, inFull] of [
      ['succeeded', true],
      // It may still fail at the bank.
      ['pending', false],
    ]) {
      client.refunds.list.mockReturnValue(
        refundsOf([
          { id: 're_a', amount: 3000, status: 'succeeded', metadata: {} },
          { id: 're_b', amount: 7000, status, metadata: {} },
        ]),
      );
      await expect(ask()).rejects.toMatchObject({ inFull });
    }
    expect(client.refunds.create).not.toHaveBeenCalled();

    // One made by hand that gave nothing back does not count.
    client.refunds.list.mockReturnValue(
      refundsOf([
        { id: 're_failed', amount: 3000, status: 'failed', metadata: {} },
      ]),
    );
    client.refunds.create.mockResolvedValue({ id: 're_new' });
    await expect(ask()).resolves.toEqual({ id: 're_new' });
  });

  describe('with the credit note that corrects its invoice', () => {
    const listOf = (items: object[]) => ({
      async *[Symbol.asyncIterator]() {
        yield* items;
      },
    });
    const note = {
      id: 'cn_1',
      status: 'issued',
      metadata: { adPaymentId: 'pay-1' },
      subtotal: 3800,
      total: 4598,
      total_excluding_tax: 3800,
      currency: 'eur',
      refunds: [{ refund: { id: 're_1', status: 'succeeded' } }],
    };
    const made = {
      creditNoteId: 'cn_1',
      refundId: 're_1',
      status: 'succeeded',
      isStopped: false,
      totalCents: 4598,
      vatCents: 798,
      currency: 'eur',
    };
    const ask = () =>
      serviceWith().service.refunds.refundWithCreditNote({
        checkoutSessionId: 'cs_1',
        amountBeforeTaxCents: 3800,
        memo: 'Budget not spent',
        idempotencyKey: 'ad-refund-pay-1',
        metadata: { adPaymentId: 'pay-1' },
        oncePer: 'adPaymentId',
      });
    const lines = [
      { type: 'invoice_line_item', invoice_line_item: 'il_1', amount: 3800 },
    ];

    beforeEach(() => {
      client.checkout.sessions.retrieve.mockResolvedValue({
        payment_intent: 'pi_1',
        amount_total: 6050,
        invoice: { id: 'in_1', lines: { data: [{ id: 'il_1' }] } },
      });
      client.refunds.list.mockReturnValue(listOf([]));
      client.creditNotes.list.mockReturnValue(listOf([]));
      client.creditNotes.preview.mockResolvedValue({ total: 4598 });
      client.creditNotes.create.mockReset().mockResolvedValue(note);
    });

    it('gives back the part asked for with its tax, in one call', async () => {
      await expect(ask()).resolves.toEqual(made);

      expect(client.creditNotes.preview).toHaveBeenCalledWith({
        invoice: 'in_1',
        lines,
      });
      expect(client.creditNotes.create).toHaveBeenCalledWith(
        {
          invoice: 'in_1',
          lines,
          refund_amount: 4598,
          memo: 'Budget not spent',
          metadata: { adPaymentId: 'pay-1' },
          expand: ['refunds.refund'],
        },
        { idempotencyKey: 'ad-refund-pay-1' },
      );
      expect(client.refunds.create).not.toHaveBeenCalled();
    });

    it('answers with the one already made instead of a second', async () => {
      client.creditNotes.list.mockReturnValue(
        listOf([
          { ...note, id: 'cn_void', status: 'void' },
          { ...note, id: 'cn_other', metadata: { adPaymentId: 'pay-2' } },
          note,
        ]),
      );
      // Its own refund is on the payment too: it is not one made outside.
      client.refunds.list.mockReturnValue(
        listOf([{ id: 're_1', amount: 4598, status: 'succeeded' }]),
      );
      await expect(ask()).resolves.toEqual(made);
      expect(client.creditNotes.create).not.toHaveBeenCalled();
    });

    describe('when the one made failed', () => {
      const failed = (failure_reason: string) => ({
        ...note,
        refunds: [{ refund: { id: 're_1', status: 'failed', failure_reason } }],
      });

      it.each([
        ['declined', false],
        ['charge_for_pending_refund_disputed', true],
      ])('says why: %s', async (reason, isStopped) => {
        client.creditNotes.list.mockReturnValue(listOf([failed(reason)]));
        client.refunds.list.mockReturnValue(
          listOf([{ id: 're_1', amount: 4598, status: 'failed' }]),
        );
        await expect(ask()).resolves.toEqual({
          ...made,
          status: 'failed',
          isStopped,
        });
        expect(client.creditNotes.create).not.toHaveBeenCalled();
      });

      it('tells of another that gave it all back since', async () => {
        client.creditNotes.list.mockReturnValue(listOf([failed('declined')]));
        client.refunds.list.mockReturnValue(
          listOf([
            { id: 're_1', amount: 4598, status: 'failed' },
            { id: 're_2', amount: 6050, status: 'succeeded' },
          ]),
        );
        await expect(ask()).rejects.toMatchObject({
          refundId: 're_2',
          inFull: true,
        });
      });
    });

    it.each([
      ['a part of it', 3000, 'succeeded', false],
      ['all of it', 6050, 'succeeded', true],
      ['all of it, not yet sure', 6050, 'pending', false],
    ])(
      'gives nothing back when somebody gave back %s by hand',
      async (_case, amount, status, inFull) => {
        client.refunds.list.mockReturnValue(
          listOf([
            { id: 're_failed', amount: 6050, status: 'failed' },
            { id: 're_by_hand', amount, status },
          ]),
        );
        const error = await ask().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(RefundedOutsideError);
        expect(error).toMatchObject({ refundId: 're_by_hand', inFull });
        expect(client.creditNotes.create).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['there is no invoice yet', { payment_intent: 'pi_1', invoice: null }],
      [
        'nothing was paid',
        {
          payment_intent: null,
          invoice: { id: 'in_1', lines: { data: [{ id: 'il_1' }] } },
        },
      ],
    ])('fails, to be tried again, when %s', async (_case, session) => {
      client.checkout.sessions.retrieve.mockResolvedValue(session);
      await expect(ask()).rejects.toThrow('has no invoice yet');
      expect(client.creditNotes.create).not.toHaveBeenCalled();
    });

    it('fails when the credit note gave nothing back', async () => {
      client.creditNotes.create.mockResolvedValue({ ...note, refunds: [] });
      await expect(ask()).rejects.toThrow('has no refund');
    });

    it('reads what the provider answers in short', async () => {
      client.checkout.sessions.retrieve.mockResolvedValue({
        payment_intent: { id: 'pi_1' },
        amount_total: null,
        invoice: { id: 'in_1', lines: { data: [{ id: 'il_1' }] } },
      });
      client.creditNotes.create.mockResolvedValue({
        ...note,
        total_excluding_tax: null,
        refunds: [{ refund: 're_1' }],
      });
      await expect(ask()).resolves.toEqual({ ...made, status: null });
    });

    it('gives its document', async () => {
      client.creditNotes.retrieve.mockResolvedValue({ pdf: 'https://pdf' });
      await expect(
        serviceWith().service.refunds.getCreditNotePdf('cn_1'),
      ).resolves.toBe('https://pdf');
    });
  });

  it('never refunds more than was paid', async () => {
    const { service } = serviceWith();
    client.checkout.sessions.retrieve.mockResolvedValue({
      payment_intent: { id: 'pi_2' },
      amount_total: 300,
    });

    await refund(service, 5000, { reason: 'duplicate' });

    expect(client.refunds.create).toHaveBeenCalledWith(
      expect.objectContaining({
        payment_intent: 'pi_2',
        amount: 300,
        reason: 'duplicate',
      }),
      expect.anything(),
    );
  });

  it('refunds what is asked when the provider does not say how much was paid', async () => {
    const { service } = serviceWith();
    client.checkout.sessions.retrieve.mockResolvedValue({
      payment_intent: 'pi_3',
      amount_total: null,
    });

    await refund(service, 250);

    expect(client.refunds.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 250 }),
      expect.anything(),
    );
  });

  it.each([0, -100])(
    'refunds nothing, and asks the provider nothing, for an amount of %i',
    async (amount) => {
      const { service } = serviceWith();

      await expect(refund(service, amount)).resolves.toBeNull();

      expect(client.checkout.sessions.retrieve).not.toHaveBeenCalled();
      expect(client.refunds.create).not.toHaveBeenCalled();
    },
  );

  it.each([null, undefined])(
    'refunds nothing for a checkout that was never paid (payment %s)',
    async (paymentIntent) => {
      const { service, warn } = serviceWith();
      client.checkout.sessions.retrieve.mockResolvedValue({
        payment_intent: paymentIntent,
        amount_total: 1000,
      });

      await expect(refund(service, 400)).resolves.toBeNull();

      expect(client.refunds.create).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalled();
    },
  );

  it('refunds nothing for a checkout that cost nothing', async () => {
    const { service } = serviceWith();
    client.checkout.sessions.retrieve.mockResolvedValue({
      payment_intent: 'pi_4',
      amount_total: 0,
    });

    await expect(refund(service, 400)).resolves.toBeNull();

    expect(client.refunds.create).not.toHaveBeenCalled();
  });
});

describe('StripeService notices of the provider', () => {
  const payload = Buffer.from('{}');

  it('accepts a notice signed with the secret of the platform', () => {
    const { service } = serviceWith({
      STRIPE_WEBHOOK_SECRET: 'whsec_platform',
    });
    client.webhooks.constructEvent.mockReturnValue({ id: 'evt_1' });

    expect(service.provider.constructEvent(payload, 'sig')).toEqual({
      id: 'evt_1',
    });
    expect(client.webhooks.constructEvent).toHaveBeenCalledTimes(1);
    expect(client.webhooks.constructEvent).toHaveBeenCalledWith(
      payload,
      'sig',
      'whsec_platform',
    );
  });

  it('refuses a notice that does not match the secret', () => {
    const { service } = serviceWith({
      STRIPE_WEBHOOK_SECRET: 'whsec_platform',
    });
    client.webhooks.constructEvent.mockImplementation(() => {
      throw new Error('no match');
    });

    expect(() => service.provider.constructEvent(payload, 'sig')).toThrow(
      'no match',
    );
    expect(client.webhooks.constructEvent).toHaveBeenCalledTimes(1);
  });

  it('refuses every notice when no secret is set, without reading it', () => {
    const { service } = serviceWith();

    expect(() => service.provider.constructEvent(payload, 'sig')).toThrow(
      'STRIPE_WEBHOOK_SECRET is not configured',
    );
    expect(client.webhooks.constructEvent).not.toHaveBeenCalled();
  });
});

describe('StripeService event deliveries', () => {
  const { service } = serviceWith();

  it('lists the events of the platform not delivered in a window', async () => {
    client.events.list.mockResolvedValue({
      data: [{ id: 'evt_1', type: 'charge.refunded', extra: 'dropped' }],
    });
    const window = {
      from: new Date('2026-10-28T12:00:00.000Z'),
      to: new Date('2026-10-29T11:00:00.000Z'),
    };

    await expect(
      service.provider.listUndeliveredEvents(window),
    ).resolves.toEqual([{ id: 'evt_1', type: 'charge.refunded' }]);
    expect(client.events.list).toHaveBeenLastCalledWith({
      delivery_success: false,
      created: { gte: 1793188800, lte: 1793271600 },
      limit: 100,
    });
  });
});

describe('StripeService refunds that failed', () => {
  const { service } = serviceWith();

  it('reads the notices of all that failed or were cancelled since a moment', async () => {
    const change = (id: string, status: string) => ({
      id,
      type: 'refund.updated',
      data: { object: { status } },
    });
    const events = [
      { id: 'evt_1', type: 'refund.failed' },
      change('evt_2', 'canceled'),
      change('evt_3', 'succeeded'),
    ];
    client.events.list.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        yield* events;
      },
    });
    await expect(
      service.refunds.listFailedRefundEvents(
        new Date('2026-10-28T12:00:00.000Z'),
      ),
    ).resolves.toEqual(events.slice(0, 2));
    expect(client.events.list).toHaveBeenLastCalledWith({
      types: ['refund.failed', 'refund.updated'],
      created: { gte: 1793188800 },
      limit: 100,
    });
  });

  it('counts what stands as refunded of a payment', async () => {
    client.refunds.list.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        yield { status: 'succeeded', amount: 300 };
        yield { status: 'pending', amount: 50 };
        yield { status: 'failed', amount: 400 };
        yield { status: 'canceled', amount: 200 };
      },
    });
    await expect(service.refunds.getRefundsOf('pi_1')).resolves.toEqual({
      refundedCents: 350,
      someFailed: true,
    });
    expect(client.refunds.list).toHaveBeenLastCalledWith({
      payment_intent: 'pi_1',
      limit: 100,
    });
  });

  it('reads one refund', async () => {
    client.refunds.retrieve.mockResolvedValue({ id: 're_1' });
    await expect(service.refunds.getRefund('re_1')).resolves.toEqual({
      id: 're_1',
    });
    expect(client.refunds.retrieve).toHaveBeenCalledWith('re_1');
  });
});

describe('StripeService identity', () => {
  const { service } = serviceWith();

  it('asks for a document with a live capture and a matching selfie, tied to the person', async () => {
    await service.provider.createIdentityVerificationSession(
      'user-1',
      'https://app/back',
    );

    expect(client.identity.verificationSessions.create).toHaveBeenCalledWith({
      type: 'document',
      metadata: { userId: 'user-1' },
      options: {
        document: { require_live_capture: true, require_matching_selfie: true },
      },
      return_url: 'https://app/back',
    });
  });

  it('reads a verification with what was verified, without the date of birth the secret key is refused', async () => {
    await service.provider.getIdentityVerificationSession('vs_1');

    expect(client.identity.verificationSessions.retrieve).toHaveBeenCalledWith(
      'vs_1',
      { expand: ['verified_outputs'] },
    );
  });
});

describe('StripeService reading the date of birth of an identity', () => {
  const reader = {
    identity: { verificationSessions: { retrieve: vi.fn() } },
  };
  const readerOf = (service: ReturnType<typeof stripeServices>) =>
    (service.provider as unknown as { identityReader: unknown }).identityReader;

  it('asks for the date of birth by name, with the restricted identity key', async () => {
    const { service } = serviceWith({ STRIPE_IDENTITY_KEY: 'rk_test_abc' });
    expect(readerOf(service)).not.toBeNull();
    (
      service.provider as unknown as { identityReader: unknown }
    ).identityReader = reader;

    await service.provider.getIdentityVerificationSession('vs_1');

    expect(reader.identity.verificationSessions.retrieve).toHaveBeenCalledWith(
      'vs_1',
      { expand: ['verified_outputs', 'verified_outputs.dob'] },
    );
    expect(
      client.identity.verificationSessions.retrieve,
    ).not.toHaveBeenCalled();
  });

  it('reads it with the main key when that key is itself restricted', () => {
    const { service } = serviceWith({ STRIPE_SECRET_KEY: 'rk_live_main' });
    expect(readerOf(service)).not.toBeNull();
  });

  it.each([
    ['a secret key', 'sk_test_abc'],
    ['a key of the other mode', 'rk_live_abc'],
    ['nothing', undefined],
  ])('does not read it with %s as the identity key', (_label, key) => {
    const { service } = serviceWith({ STRIPE_IDENTITY_KEY: key });
    expect(readerOf(service)).toBeNull();
  });

  it('says at startup that nobody can pay without it, and not when it is set', () => {
    const real = { STRIPE_SECRET_KEY: 'sk_test_real' };
    const without = serviceWith(real);
    without.service.provider.onModuleInit();
    expect(without.warn).toHaveBeenCalledWith(
      expect.stringContaining('STRIPE_IDENTITY_KEY'),
    );

    const withKey = serviceWith({ ...real, STRIPE_IDENTITY_KEY: 'rk_test_x' });
    // One spy on the loggers' shared method: only what follows counts.
    withKey.warn.mockClear();
    withKey.service.provider.onModuleInit();
    expect(withKey.warn).not.toHaveBeenCalled();
  });
});
