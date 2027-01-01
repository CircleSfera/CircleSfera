import { type UserSessionTerminateEvent } from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AdminAction } from '@prisma/client';
import { type Cache } from 'cache-manager';
import type Stripe from 'stripe';
import { deleteRefreshTokens } from '../auth/refresh-token-deletion.js';
import { QUEUE_NAMES } from '../common/constants/queue-policy.constants.js';
import { AccountEmailsService } from '../email/account-emails.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { forgetCachedProfilesOf } from '../profiles/profile-cache.js';
import { StripeService } from '../stripe/stripe.service.js';

// The check of who a person is, made at the provider, and what its answer means.
@Injectable()
export class IdentityVerificationService {
  private readonly logger = new Logger(IdentityVerificationService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeService) private readonly stripeService: StripeService,
    @Inject(OutboxService) private readonly outboxService: OutboxService,
    @Inject(EventEmitter2) private readonly eventEmitter: EventEmitter2,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    @Inject(AccountEmailsService)
    private readonly emailService: AccountEmailsService,
  ) {}

  // Identity Verification

  async createIdentitySession(
    userId: string,
    returnUrl: string,
  ): Promise<{ url: string }> {
    const session = await this.stripeService.createIdentityVerificationSession(
      userId,
      returnUrl,
    );

    // Save the session ID to the user for tracking
    await this.prisma.user.update({
      where: { id: userId },
      data: { stripeIdentitySessionId: session.id },
    });

    return { url: session.url || returnUrl };
  }

  // Resolve CircleSfera user from Stripe Identity session metadata or stored session id.
  private async resolveIdentityUserId(
    session: Pick<Stripe.Identity.VerificationSession, 'id' | 'metadata'>,
  ): Promise<string | null> {
    const metaUserId = session.metadata?.userId;
    if (metaUserId) {
      return metaUserId;
    }
    if (!session.id) {
      return null;
    }
    const user = await this.prisma.user.findFirst({
      where: { stripeIdentitySessionId: session.id },
      select: { id: true },
    });
    return user?.id ?? null;
  }

  // Persist KYC success from a verified Stripe Identity session.
  // A verified identity sets the date of birth from the document. Under 16,
  // the minimum age, the account is deactivated automatically: the person is
  // told why and how to ask a person to review it, and the staff audit log
  // records it. Verifying never reactivates an account that staff or a
  // deletion request had deactivated.
  private async applyVerifiedIdentity(
    userId: string,
    session: Stripe.Identity.VerificationSession,
  ) {
    const dob = session.verified_outputs?.dob;
    let dateOfBirth: Date | null = null;
    let underMinimumAge = false;

    if (dob?.year && dob?.month && dob?.day) {
      // A calendar date, at midnight UTC as the date given at sign-up, so it
      // never moves a day with the server's time zone.
      dateOfBirth = new Date(Date.UTC(dob.year, dob.month - 1, dob.day));

      const today = new Date();
      let age = today.getUTCFullYear() - dateOfBirth.getUTCFullYear();
      const m = today.getUTCMonth() - dateOfBirth.getUTCMonth();
      if (m < 0 || (m === 0 && today.getUTCDate() < dateOfBirth.getUTCDate())) {
        age--;
      }
      underMinimumAge = age < 16;
    }

    // KYC sets identityVerifiedAt only — plan badges stay on verificationLevel.
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        identityVerifiedAt: new Date(),
        // Only a date read from the document counts as verified; without one
        // the date typed at sign-up stays, and does not let them pay.
        ...(dateOfBirth
          ? { dateOfBirth, dateOfBirthVerified: true }
          : { dateOfBirthVerified: false }),
      },
    });

    if (underMinimumAge) {
      await this.deactivateUnderMinimumAge(userId);
    }
    // Its Profiles show the identity verified, or the account closed.
    await forgetCachedProfilesOf(this.prisma, this.cacheManager, { userId });
  }

  // Closes an account whose identity check showed an age under 16. The
  // state, the audit entry and the email go together in one transaction,
  // the email through the outbox, so a failure after it never leaves the
  // person without notice; only the delivery that deactivates does it.
  private async deactivateUnderMinimumAge(userId: string) {
    const account = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        email: true,
        profiles: {
          take: 1,
          orderBy: { createdAt: 'asc' },
          select: { fullName: true },
        },
      },
    });
    const mail = account?.email
      ? await this.emailService.underMinimumAgeMail(
          account.email,
          account.profiles[0]?.fullName,
        )
      : null;

    const closed = await this.prisma.$transaction(async (tx) => {
      const result = await tx.user.updateMany({
        where: { id: userId, isActive: true },
        data: { isActive: false },
      });
      if (result.count === 0) return false;
      await tx.adminAuditLog.create({
        data: {
          action: AdminAction.BAN_USER,
          targetType: 'user',
          targetId: userId,
          details:
            'Deactivated automatically: the identity check showed an age under 16',
        },
      });
      await deleteRefreshTokens(this.prisma, { userId }, tx);
      if (mail) {
        await this.outboxService.enqueue(tx, {
          queueName: QUEUE_NAMES.EMAIL_PROCESSING,
          eventName: 'send-transactional-email',
          payload: { ...mail },
          options: { jobId: `under-minimum-age-${userId}` },
        });
      }
      return true;
    });
    if (!closed) return;

    // Sockets opened before keep their session until told.
    const event: UserSessionTerminateEvent['payload'] = {
      userId,
      reason: 'Account deactivated: under the minimum age',
    };
    this.eventEmitter.emit('user.session.terminate', event);
    this.outboxService.triggerImmediatePublish();
    this.logger.log(
      'An account was deactivated: identity check under the minimum age',
    );
  }

  async handleIdentityWebhook(session: Stripe.Identity.VerificationSession) {
    const userId = await this.resolveIdentityUserId(session);
    if (!userId) {
      console.warn(
        `Identity webhook session ${session.id ?? 'unknown'} has no resolvable user`,
      );
      return;
    }

    if (session.status === 'verified') {
      // A webhook carries no verified_outputs (it must be expanded), so the
      // session is read again with them: without it the date of birth on the
      // document would never be known.
      const full = await this.stripeService.getIdentityVerificationSession(
        session.id,
      );
      await this.applyVerifiedIdentity(userId, full);
      return;
    }

    // Incomplete / abandoned sessions: clear so the user can start a new flow
    if (session.status === 'canceled' || session.status === 'requires_input') {
      await this.prisma.user.update({
        where: { id: userId },
        data: { stripeIdentitySessionId: null },
      });
    }
  }

  async syncIdentitySession(userId: string): Promise<{ status: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        stripeIdentitySessionId: true,
        identityVerifiedAt: true,
        dateOfBirthVerified: true,
      },
    });

    if (!user?.stripeIdentitySessionId) {
      return { status: 'no_session' };
    }

    // Verified before the date of birth was read from the document: a new
    // session may still confirm it.
    if (user.identityVerifiedAt && user.dateOfBirthVerified) {
      return { status: 'already_verified' };
    }

    const session = await this.stripeService.getIdentityVerificationSession(
      user.stripeIdentitySessionId,
    );

    if (session.status === 'verified') {
      await this.applyVerifiedIdentity(userId, session);
      return { status: 'verified' };
    }

    if (session.status === 'canceled' || session.status === 'requires_input') {
      await this.prisma.user.update({
        where: { id: userId },
        data: { stripeIdentitySessionId: null },
      });
      return { status: session.status };
    }

    return { status: session.status };
  }
}
