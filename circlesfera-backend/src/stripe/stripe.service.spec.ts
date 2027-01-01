import type { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import { StripeService } from './stripe.service.js';
import { classifyStripeError } from './stripe-errors.js';
import { stripeServices } from './testing/stripe-services.js';

/** A minimal async-iterable stand-in for Stripe's paginated ApiListPromise. */
function fakePaginatedList<T>(items: T[]): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      let i = 0;
      return {
        next: async () =>
          i < items.length
            ? { value: items[i++], done: false }
            : { value: undefined, done: true },
      };
    },
  } as AsyncIterable<T>;
}

describe('classifyStripeError', () => {
  it('treats a non-StripeError as transient', () => {
    expect(classifyStripeError(new Error('boom'))).toBe('transient');
    expect(classifyStripeError('some string')).toBe('transient');
    expect(classifyStripeError(null)).toBe('transient');
  });

  it('treats StripeConnectionError as transient', () => {
    expect(classifyStripeError(new Stripe.errors.StripeConnectionError())).toBe(
      'transient',
    );
  });

  it('treats StripeAPIError as transient', () => {
    expect(classifyStripeError(new Stripe.errors.StripeAPIError())).toBe(
      'transient',
    );
  });

  it('treats StripeRateLimitError as transient', () => {
    expect(classifyStripeError(new Stripe.errors.StripeRateLimitError())).toBe(
      'transient',
    );
  });

  it('treats StripeCardError as permanent', () => {
    expect(classifyStripeError(new Stripe.errors.StripeCardError())).toBe(
      'permanent',
    );
  });

  it('treats StripeInvalidRequestError as permanent', () => {
    expect(
      classifyStripeError(new Stripe.errors.StripeInvalidRequestError()),
    ).toBe('permanent');
  });

  it('treats StripeAuthenticationError as permanent', () => {
    expect(
      classifyStripeError(new Stripe.errors.StripeAuthenticationError()),
    ).toBe('permanent');
  });
});

describe('StripeService.listSubscriptionsForCustomer', () => {
  const mockConfigService = {
    get: vi.fn().mockReturnValue('sk_test_dummy'),
  } as unknown as ConfigService;

  it('collects every subscription across pages instead of only the first page', () => {
    // Regression test: Stripe's subscriptions.list
    // defaults to 10 per page; this must auto-paginate so a customer with
    // 10+ subscriptions doesn't leave some uncanceled after account deletion.
    const { provider, subscriptions: read } = stripeServices(mockConfigService);
    const subscriptions = Array.from({ length: 23 }, (_, i) => ({
      id: `sub_${i}`,
    }));
    (provider.stripe.subscriptions as unknown as { list: unknown }).list = vi
      .fn()
      .mockReturnValue(fakePaginatedList(subscriptions));

    return read.listSubscriptionsForCustomer('cus_123').then((result) => {
      expect(result).toHaveLength(23);
      expect(result.map((s) => s.id)).toEqual(subscriptions.map((s) => s.id));
    });
  });

  it('returns an empty array when the customer has no subscriptions', async () => {
    const { provider, subscriptions } = stripeServices(mockConfigService);
    (provider.stripe.subscriptions as unknown as { list: unknown }).list = vi
      .fn()
      .mockReturnValue(fakePaginatedList([]));

    await expect(
      subscriptions.listSubscriptionsForCustomer('cus_none'),
    ).resolves.toEqual([]);
  });
});

describe('StripeService.getChargeOfPayment', () => {
  it('answers the charge of the payment, or none', async () => {
    const service = new StripeService({
      get: vi.fn().mockReturnValue('sk_test_dummy'),
    } as unknown as ConfigService);
    const retrieve = vi.fn();
    (
      service.stripe.paymentIntents as unknown as { retrieve: unknown }
    ).retrieve = retrieve;
    retrieve.mockResolvedValueOnce({ latest_charge: { id: 'ch_1' } });
    await expect(service.getChargeOfPayment('pi_1')).resolves.toEqual({
      id: 'ch_1',
    });
    expect(retrieve).toHaveBeenCalledWith('pi_1', {
      expand: ['latest_charge'],
    });
    for (const latest_charge of [null, 'ch_2']) {
      retrieve.mockResolvedValueOnce({ latest_charge });
      await expect(service.getChargeOfPayment('pi_1')).resolves.toBeNull();
    }
  });
});

describe('StripeService.getChargeCustomerId', () => {
  const service = new StripeService({
    get: vi.fn().mockReturnValue('sk_test_dummy'),
  } as unknown as ConfigService);
  const retrieve = vi.fn();
  (service.stripe.charges as unknown as { retrieve: unknown }).retrieve =
    retrieve;

  it('names the customer of a charge, given as an id or as the customer itself', async () => {
    retrieve.mockResolvedValueOnce({ customer: 'cus_1' });
    await expect(service.getChargeCustomerId('ch_1')).resolves.toBe('cus_1');
    expect(retrieve).toHaveBeenCalledWith('ch_1');

    retrieve.mockResolvedValueOnce({ customer: { id: 'cus_2' } });
    await expect(service.getChargeCustomerId('ch_2')).resolves.toBe('cus_2');
  });

  it('names nobody for a charge with no customer', async () => {
    retrieve.mockResolvedValueOnce({ customer: null });
    await expect(service.getChargeCustomerId('ch_3')).resolves.toBeUndefined();
  });
});

describe('StripeService card-only payment methods', () => {
  const serviceWith = (env: Record<string, string | undefined>) =>
    new StripeService({
      get: vi.fn(
        (key: string) => ({ STRIPE_SECRET_KEY: 'sk_test_dummy', ...env })[key],
      ),
    } as unknown as ConfigService);
  const prod = {
    NODE_ENV: 'production',
    STRIPE_SECRET_KEY: 'sk_live_fake',
    STRIPE_WEBHOOK_SECRET: 'whsec_fake',
  };

  it('limits one-off checkouts to the card-only configuration', () => {
    const service = serviceWith({
      STRIPE_PAYMENT_METHOD_CONFIGURATION: ' pmc_1AbC2dEf ',
    });
    expect(service.cardOnlyPaymentMethods()).toEqual({
      payment_method_configuration: 'pmc_1AbC2dEf',
    });
  });

  it('ignores a missing or malformed id outside production', () => {
    expect(serviceWith({}).cardOnlyPaymentMethods()).toEqual({});
    expect(
      serviceWith({
        STRIPE_PAYMENT_METHOD_CONFIGURATION: 'card',
      }).cardOnlyPaymentMethods(),
    ).toEqual({});
  });

  it('refuses to start in production without a valid configuration', () => {
    expect(() => serviceWith(prod).onModuleInit()).toThrow(
      /STRIPE_PAYMENT_METHOD_CONFIGURATION/,
    );
    expect(() =>
      serviceWith({
        ...prod,
        STRIPE_PAYMENT_METHOD_CONFIGURATION: 'pmc_1AbC2dEf',
      }).onModuleInit(),
    ).not.toThrow();
  });
});
