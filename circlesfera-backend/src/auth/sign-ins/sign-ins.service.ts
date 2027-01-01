import { ErrorCode } from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Cache } from 'cache-manager';
import { AppException } from '../../common/errors/app.exception.js';
import { isEmailTaken, normalizeEmail } from '../../common/utils/email.util.js';
import { emailEquals } from '../../common/utils/like-filter.util.js';
import { AccountEmailsService } from '../../email/account-emails.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { forgetCachedProfilesOf } from '../../profiles/profile-cache.js';
import { newConfirmationLink } from '../confirmation-link.js';
import { assertNotLeakedPassword } from '../leaked-passwords/leaked-password.js';
import { lockOpenSession, type SignInSession } from '../open-session.js';
import { hashPassword } from '../password.util.js';
import { retryOnDeadlock } from '../refresh-token-deletion.js';
import { SignInNotices } from '../sign-in-notices.js';
import {
  assertPasskeysNotInQuestion,
  holdSignIn,
} from '../two-factor/second-step-reset-rules.js';
import { type SignInProof, SignInProofs } from './sign-in-proofs.js';

// How many new sign-ins one person may create.
export const NEW_SIGN_INS_PER_HOUR = 1;
export const NEW_SIGN_INS_PER_DAY = 5;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// How each Profile of a person signs in, and the two changes a person can
// make: give a Profile an email and a password of its own, or take it back
// to a sign-in it shares. The identity behind stays one.
@Injectable()
export class SignInsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AccountEmailsService)
    private readonly emailService: AccountEmailsService,
    @Inject(SignInProofs) private readonly proofs: SignInProofs,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    @Inject(SignInNotices) private readonly notices: SignInNotices,
  ) {}

  /** Each Profile of the person with the sign-in it uses. */
  async list(session: SignInSession) {
    const profiles = await this.prisma.profile.findMany({
      where: { userId: session.userId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        username: true,
        signIn: {
          select: {
            id: true,
            email: true,
            emailVerified: true,
            _count: { select: { profiles: true } },
          },
        },
      },
    });
    return profiles.map((profile) => ({
      profileId: profile.id,
      username: profile.username,
      signIn: profile.signIn
        ? {
            id: profile.signIn.id,
            email: profile.signIn.email,
            emailVerified: !!profile.signIn.emailVerified,
            // Its own when no other Profile signs in with it.
            shared: profile.signIn._count.profiles > 1,
            // The one this session was opened with.
            current: profile.signIn.id === session.signInId,
          }
        : null,
    }));
  }

  /** Gives a Profile an email and a password of its own. */
  async giveOwn(
    session: SignInSession,
    input: { profileId: string; email: string; password: string },
    proof: SignInProof,
  ) {
    const proven = await this.proofs.assert(session, proof);

    const profile = await this.prisma.profile.findFirst({
      where: { id: input.profileId, userId: session.userId },
      select: {
        id: true,
        username: true,
        user: { select: { locale: true } },
        signIn: {
          select: {
            id: true,
            email: true,
            _count: { select: { profiles: true } },
          },
        },
      },
    });
    if (!profile) {
      throw AppException.NotFound(ErrorCode.SIGN_IN_NOT_FOUND);
    }
    // A sign-in no other Profile uses is already its own: giving it another
    // would leave the first with nobody, and the session with it.
    if (!profile.signIn || profile.signIn._count.profiles <= 1) {
      throw AppException.Conflict(ErrorCode.SIGN_IN_ALREADY_OWN);
    }

    const left = profile.signIn.id;
    const email = normalizeEmail(input.email);
    await this.assertEmailFree(email);
    await this.assertWithinLimit(session.userId);

    assertNotLeakedPassword(input.password);
    const password = await hashPassword(input.password);
    const link = newConfirmationLink();

    try {
      // Run again if PostgreSQL ends it to break a deadlock with another
      // change of the same account.
      await retryOnDeadlock(() =>
        this.prisma.$transaction(async (tx) => {
          await lockOpenSession(tx, session);
          await this.proofs.assertStill(tx, proven);
          await this.assertMayLeave(tx, left);
          const created = await tx.signIn.create({
            data: {
              userId: session.userId,
              email,
              password,
              ...link,
            },
            select: { id: true },
          });
          await this.move(tx, profile.id, { from: left, to: created.id });
        }),
      );
    } catch (error) {
      // Two requests for the same address at once: the second finds it taken.
      if (isEmailTaken(error)) {
        throw AppException.Conflict(ErrorCode.SIGN_IN_EMAIL_TAKEN);
      }
      throw error;
    }

    // The address it had is told: the other one may not be the person's.
    await this.notices.tellChanged(
      profile.signIn,
      profile.user.locale,
      'profileMoved',
      profile.username,
    );
    await this.countNewSignIn(session.userId);
    // The public view of the Profile says whether its sign-in's email is
    // confirmed, and that sign-in has just changed.
    await forgetCachedProfilesOf(this.prisma, this.cache, {
      userId: session.userId,
    });
    await this.emailService.sendVerificationEmail(
      email,
      link.verificationToken,
    );

    return this.list(session);
  }

  /** Takes a Profile back to a sign-in of the same person. */
  async share(
    session: SignInSession,
    input: { profileId: string; signInId: string },
    proof: SignInProof,
  ) {
    const proven = await this.proofs.assert(session, proof);

    const [profile, target] = await Promise.all([
      this.prisma.profile.findFirst({
        where: { id: input.profileId, userId: session.userId },
        select: {
          id: true,
          username: true,
          signInId: true,
          user: { select: { locale: true } },
          signIn: { select: { id: true, email: true } },
        },
      }),
      // Looked for inside the account: a sign-in of someone else is not found.
      this.prisma.signIn.findFirst({
        where: { id: input.signInId, userId: session.userId },
        select: { id: true },
      }),
    ]);
    if (!profile || !target) {
      throw AppException.NotFound(ErrorCode.SIGN_IN_NOT_FOUND);
    }
    if (profile.signInId === target.id) {
      return this.list(session);
    }

    const left = profile.signInId;
    await retryOnDeadlock(() =>
      this.prisma.$transaction(async (tx) => {
        await lockOpenSession(tx, session);
        await this.proofs.assertStill(tx, proven);
        if (left) await this.assertMayLeave(tx, left);
        await this.move(tx, profile.id, { from: left, to: target.id });
        // A sign-in left with no Profile goes, with its sessions, its passkeys
        // and its second step. The one just chosen always stays.
        if (left) {
          await tx.signIn.deleteMany({
            where: {
              id: left,
              userId: session.userId,
              profiles: { none: {} },
            },
          });
        }
      }),
    );
    if (profile.signIn) {
      await this.notices.tellChanged(
        profile.signIn,
        profile.user.locale,
        'profileMoved',
        profile.username,
      );
    }
    // The public view of the Profile says whether its sign-in's email is
    // confirmed, and that sign-in has just changed.
    await forgetCachedProfilesOf(this.prisma, this.cache, {
      userId: session.userId,
    });

    return this.list(session);
  }

  // Held first, so that a request to remove its passkeys comes either before
  // this, and is seen, or after the Profile has moved.
  private async assertMayLeave(
    tx: Prisma.TransactionClient,
    signInId: string,
  ): Promise<void> {
    await holdSignIn(tx, signInId);
    await assertPasskeysNotInQuestion(tx, signInId);
  }

  // Only from the sign-in that was asked about: another request may have moved
  // the Profile since it was read, to one it may not leave.
  private async move(
    tx: Prisma.TransactionClient,
    profileId: string,
    { from, to }: { from: string | null; to: string },
  ): Promise<void> {
    const { count } = await tx.profile.updateMany({
      where: { id: profileId, signInId: from },
      data: { signInId: to },
    });
    if (count === 0) throw AppException.NotFound(ErrorCode.SIGN_IN_NOT_FOUND);
  }

  // The answer never says whose the address is. Held in any case is held:
  // rows saved before emails had one form keep their capitals.
  private async assertEmailFree(email: string) {
    const [signIn, account] = await Promise.all([
      this.prisma.signIn.findFirst({
        where: emailEquals(email),
        select: { id: true },
      }),
      this.prisma.user.findFirst({
        where: emailEquals(email),
        select: { id: true },
      }),
    ]);
    if (signIn || account) {
      throw AppException.Conflict(ErrorCode.SIGN_IN_EMAIL_TAKEN);
    }
  }

  private hourKey(userId: string) {
    return `sign-ins:new:hour:${userId}`;
  }

  private dayKey(userId: string) {
    return `sign-ins:new:day:${userId}`;
  }

  // Each new sign-in sends an email to an address the person typed, so the
  // route must not serve to write to strangers.
  private async assertWithinLimit(userId: string) {
    const [hour, day] = await Promise.all([
      this.cache.get<number>(this.hourKey(userId)),
      this.cache.get<number>(this.dayKey(userId)),
    ]);
    if ((hour ?? 0) >= NEW_SIGN_INS_PER_HOUR) {
      throw this.limitReached(HOUR_MS);
    }
    if ((day ?? 0) >= NEW_SIGN_INS_PER_DAY) {
      throw this.limitReached(DAY_MS);
    }
  }

  private limitReached(windowMs: number) {
    return new AppException(
      ErrorCode.SIGN_IN_LIMIT_REACHED,
      HttpStatus.TOO_MANY_REQUESTS,
      undefined,
      { retryAfterSeconds: Math.ceil(windowMs / 1000) },
    );
  }

  private async countNewSignIn(userId: string) {
    const [hour, day] = await Promise.all([
      this.cache.get<number>(this.hourKey(userId)),
      this.cache.get<number>(this.dayKey(userId)),
    ]);
    await Promise.all([
      this.cache.set(this.hourKey(userId), (hour ?? 0) + 1, HOUR_MS),
      this.cache.set(this.dayKey(userId), (day ?? 0) + 1, DAY_MS),
    ]);
  }
}
