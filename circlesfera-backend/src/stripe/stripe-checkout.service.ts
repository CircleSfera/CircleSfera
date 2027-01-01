import { ErrorCode } from '@circlesfera/shared';
import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import Stripe from 'stripe';
import { AppException } from '../common/errors/app.exception.js';
import { SYSTEM_SETTING_KEYS } from '../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { StripeService } from './stripe.service.js';

// How someone pays at the provider: the page where they pay, the customer they
// are and the page where they look after their plan.
@Injectable()
export class StripeCheckoutService {
  constructor(
    @Inject(StripeService) private readonly provider: StripeService,
    // Read on every new checkout: staff can pause new payments.
    @Optional()
    @Inject(SystemSettingsService)
    private readonly systemSettings?: SystemSettingsService,
  ) {}

  async createCheckoutSession(
    params: Stripe.Checkout.SessionCreateParams,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Checkout.Session> {
    // Every new payment starts here, so pausing payments stops them all:
    // plans, promotions and advertising campaigns.
    await this.assertPaymentsEnabled();
    return this.provider.stripe.checkout.sessions.create(params, options);
  }

  // Refuses a new payment while staff have paused payments. A flow that asks
  // Stripe something before its checkout (a customer to create) calls it
  // first, so a paused payment never reaches Stripe at all.
  async assertPaymentsEnabled(): Promise<void> {
    if (
      this.systemSettings &&
      !(await this.systemSettings.isEnabled(
        SYSTEM_SETTING_KEYS.PAYMENTS_ENABLED,
      ))
    ) {
      throw new AppException(
        ErrorCode.PAYMENTS_PAUSED,
        HttpStatus.SERVICE_UNAVAILABLE,
        'Payments are paused for now.',
      );
    }
  }

  // Retrieve a Checkout Session (optionally expanded).
  // Note: promotions store the Checkout Session ID in `stripePaymentIntentId`.
  async getCheckoutSession(
    sessionId: string,
    params?: Stripe.Checkout.SessionRetrieveParams,
  ): Promise<Stripe.Checkout.Session> {
    return this.provider.stripe.checkout.sessions.retrieve(sessionId, params);
  }

  // Expire an open Checkout Session (e.g. unpaid PENDING promotion cancelled).
  async expireCheckoutSession(
    sessionId: string,
  ): Promise<Stripe.Checkout.Session> {
    return this.provider.stripe.checkout.sessions.expire(sessionId);
  }

  // The Checkout Sessions of a customer still open to pay.
  async listOpenCheckoutSessions(
    customerId: string,
  ): Promise<Stripe.Checkout.Session[]> {
    const sessions: Stripe.Checkout.Session[] = [];
    for await (const session of this.provider.stripe.checkout.sessions.list({
      customer: customerId,
      status: 'open',
      limit: 100,
    })) {
      sessions.push(session);
    }
    return sessions;
  }

  async createCustomer(
    email: string,
    name?: string,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Customer> {
    return this.provider.stripe.customers.create({ email, name }, options);
  }

  // A company as a customer, made or brought up to date before each of its
  // payments: its invoices carry this name, address and VAT number. An
  // address the VAT cannot be worked out for is refused by the provider
  // (customer_tax_location_invalid). Only `euVatId` stays among its tax
  // numbers, or none: the provider takes the VAT off for any it holds.
  async saveCompanyCustomer(params: {
    customerId: string | null;
    name: string;
    email: string;
    locale: string;
    address: Stripe.AddressParam;
    euVatId: string | null;
    metadata: Stripe.MetadataParam;
  }): Promise<string> {
    const details = {
      name: params.name,
      email: params.email,
      address: params.address,
      preferred_locales: [params.locale],
      metadata: params.metadata,
      tax: { validate_location: 'immediately' as const },
    };
    const { id } =
      (params.customerId &&
        (await this.updateHeldCustomer(params.customerId, details))) ||
      (await this.provider.stripe.customers.create(details));

    let held = false;
    for await (const taxId of this.provider.stripe.customers.listTaxIds(id, {
      limit: 100,
    })) {
      if (taxId.type === 'eu_vat' && taxId.value === params.euVatId) {
        held = true;
      } else {
        await this.provider.stripe.customers.deleteTaxId(id, taxId.id);
      }
    }
    if (params.euVatId && !held) {
      await this.provider.stripe.customers.createTaxId(id, {
        type: 'eu_vat',
        value: params.euVatId,
      });
    }
    return id;
  }

  // Null when the provider no longer holds the customer.
  private async updateHeldCustomer(
    customerId: string,
    details: Stripe.CustomerUpdateParams,
  ): Promise<Stripe.Customer | null> {
    try {
      return await this.provider.stripe.customers.update(customerId, details);
    } catch (error) {
      if ((error as { code?: string })?.code === 'resource_missing') {
        return null;
      }
      throw error;
    }
  }

  async createPortalSession(
    customerId: string,
    returnUrl: string,
  ): Promise<Stripe.BillingPortal.Session> {
    return this.provider.stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: returnUrl,
    });
  }
}
