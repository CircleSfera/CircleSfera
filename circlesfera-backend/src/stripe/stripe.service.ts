import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { usableWebhookSecret } from './stripe-webhook-secrets.js';

// A Stripe Payment Method Configuration id (pmc_...).
const PAYMENT_METHOD_CONFIGURATION = /^pmc_[A-Za-z0-9]+$/;
// A restricted key of the payment provider, and the mode of any key.
const RESTRICTED_KEY = /^rk_(?:live|test)_/;
const keyMode = (key: string) => /^(?:sk|rk)_(live|test)_/.exec(key)?.[1];

// The API version every request names: the one the installed library is
// typed for, so moving the library to a new version fails the type check
// until this moves with it.
const STRIPE_API_VERSION: Stripe.LatestApiVersion = '2026-12-16.endive';

// The payment provider's client and its keys, and the small things asked of
// it: the signature of a notice, a charge, an identity.
@Injectable()
export class StripeService implements OnModuleInit {
  private readonly logger = new Logger(StripeService.name);

  public readonly stripe: Stripe;
  // Reads identity verifications with the date of birth read from the
  // document. The provider gives that date only to a restricted key with
  // the "Identity Verification Results" and "Recent Detailed Verification
  // Results" read permissions, and only when it is asked for by name: never
  // to the secret key. It is STRIPE_IDENTITY_KEY, or the main key when that
  // is itself restricted; null when there is none, and then no date of
  // birth is read and nobody can be shown to be a payer 18 or older.
  private readonly identityReader: Stripe | null;

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {
    const secretKey = this.configService.get<string>('STRIPE_SECRET_KEY') || '';
    const options: Stripe.StripeConfig = {
      apiVersion: STRIPE_API_VERSION,
      timeout: 20_000,
      maxNetworkRetries: 2,
    };
    this.stripe = new Stripe(secretKey, options);
    const identityKey = this.identityKey();
    this.identityReader = identityKey
      ? identityKey === secretKey
        ? this.stripe
        : new Stripe(identityKey, options)
      : null;
  }

  // The restricted key that reads dates of birth: STRIPE_IDENTITY_KEY when
  // it is one, of the same mode (test or live) as the main key; otherwise
  // the main key when it is restricted.
  private identityKey(): string | undefined {
    const secretKey = this.configService.get<string>('STRIPE_SECRET_KEY') || '';
    const identityKey =
      this.configService.get<string>('STRIPE_IDENTITY_KEY')?.trim() || '';
    if (
      RESTRICTED_KEY.test(identityKey) &&
      keyMode(identityKey) === keyMode(secretKey)
    ) {
      return identityKey;
    }
    return RESTRICTED_KEY.test(secretKey) ? secretKey : undefined;
  }

  // Validate that required Stripe keys are present on startup.
  onModuleInit() {
    const isProd = this.configService.get('NODE_ENV') === 'production';
    const secretKey = this.configService.get<string>('STRIPE_SECRET_KEY');
    const webhookSecret = this.configService.get<string>(
      'STRIPE_WEBHOOK_SECRET',
    );

    if (isProd) {
      if (
        !secretKey ||
        secretKey.includes('CHANGE_ME') ||
        secretKey.includes('dummy')
      ) {
        throw new Error(
          'SECURITY ALERT: STRIPE_SECRET_KEY is missing or placeholder in production.',
        );
      }
      if (
        !webhookSecret ||
        webhookSecret.includes('CHANGE_ME') ||
        webhookSecret.includes('dummy')
      ) {
        throw new Error(
          'SECURITY ALERT: STRIPE_WEBHOOK_SECRET is missing or placeholder in production.',
        );
      }
    }

    if (isProd && !this.cardOnlyConfigurationId()) {
      throw new Error(
        'STRIPE_PAYMENT_METHOD_CONFIGURATION (pmc_...) is missing or invalid in production.',
      );
    }

    if (!secretKey || secretKey.includes('dummy')) {
      this.logger.warn(
        'Stripe is running in SIMULATOR mode — no real charges will be processed.',
      );
    } else if (!this.identityKey()) {
      // Said, not refused: everything else works without it.
      this.logger.warn(
        'STRIPE_IDENTITY_KEY is not a restricted key of the same mode as STRIPE_SECRET_KEY: dates of birth are not read from identity documents (someone 18 or older pays by the date given at sign-up).',
      );
    }
  }

  // Checkout parameters that limit a one-off payment on CircleSfera's own
  // account (a promotion) to the payment methods of the card-only Payment
  // Method Configuration set in the Stripe Dashboard.
  // Production refuses to start without it; elsewhere Checkout falls back to
  // the methods enabled in the Dashboard.
  cardOnlyPaymentMethods(): Pick<
    Stripe.Checkout.SessionCreateParams,
    'payment_method_configuration'
  > {
    const id = this.cardOnlyConfigurationId();
    return id ? { payment_method_configuration: id } : {};
  }

  private cardOnlyConfigurationId(): string | undefined {
    const id = this.configService
      .get<string>('STRIPE_PAYMENT_METHOD_CONFIGURATION')
      ?.trim();
    return id && PAYMENT_METHOD_CONFIGURATION.test(id) ? id : undefined;
  }

  // Verify and construct a Stripe webhook event from a raw body + signature.
  constructEvent(payload: Buffer, sig: string): any {
    const secret = usableWebhookSecret(
      this.configService.get<string>('STRIPE_WEBHOOK_SECRET'),
    );
    if (!secret) {
      throw new Error('STRIPE_WEBHOOK_SECRET is not configured');
    }
    return this.stripe.webhooks.constructEvent(payload, sig, secret);
  }

  // The charge a payment made, with what was refunded of it so far.
  async getChargeOfPayment(
    paymentIntentId: string,
  ): Promise<Stripe.Charge | null> {
    const { latest_charge } = await this.stripe.paymentIntents.retrieve(
      paymentIntentId,
      { expand: ['latest_charge'] },
    );
    return typeof latest_charge === 'object' ? latest_charge : null;
  }

  // The customer a charge was made to, when it has one.
  async getChargeCustomerId(chargeId: string): Promise<string | undefined> {
    const { customer } = await this.stripe.charges.retrieve(chargeId);
    return (
      (typeof customer === 'string' ? customer : customer?.id) ?? undefined
    );
  }

  // The events of the platform created in a window that the provider has
  // not delivered to every destination yet.
  async listUndeliveredEvents(window: {
    from: Date;
    to: Date;
  }): Promise<{ id: string; type: string }[]> {
    const events = await this.stripe.events.list({
      delivery_success: false,
      created: {
        gte: Math.floor(window.from.getTime() / 1000),
        lte: Math.floor(window.to.getTime() / 1000),
      },
      limit: 100,
    });
    return events.data.map(({ id, type }) => ({ id, type }));
  }

  // Stripe Identity Methods

  // Create an Identity Verification Session.
  async createIdentityVerificationSession(
    userId: string,
    returnUrl: string,
  ): Promise<Stripe.Identity.VerificationSession> {
    return this.stripe.identity.verificationSessions.create({
      type: 'document',
      metadata: {
        userId,
      },
      options: {
        document: {
          require_live_capture: true,
          require_matching_selfie: true,
        },
      },
      return_url: returnUrl,
    });
  }

  // Retrieve an Identity Verification Session.
  async getIdentityVerificationSession(
    sessionId: string,
  ): Promise<Stripe.Identity.VerificationSession> {
    // The date of birth only with a restricted key: the secret key is
    // refused when it asks for it.
    if (this.identityReader) {
      return this.identityReader.identity.verificationSessions.retrieve(
        sessionId,
        { expand: ['verified_outputs', 'verified_outputs.dob'] },
      );
    }
    return this.stripe.identity.verificationSessions.retrieve(sessionId, {
      expand: ['verified_outputs'],
    });
  }
}
