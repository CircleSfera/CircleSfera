import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { FIRST_SIGN_IN_ORDER } from '../../common/auth/sign-in-lookup.js';
import { AppException } from '../../common/errors/app.exception.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  assertSessionOpen,
  hasSamePassword,
  type SignInSession,
  type SignInThen,
} from '../open-session.js';
import { PasskeyService } from '../passkey/passkey.service.js';
import { passwordMatches } from '../password.util.js';
import { PasswordChangeLimit } from '../password-change-limit.js';
import { assertPasskeysProve } from '../two-factor/second-step-reset-rules.js';

/** The proof that goes with creating or removing a way to sign in. */
export interface SignInProof {
  currentPassword?: string;
  passkeyAssertion?: Record<string, unknown>;
}

/** The sign-in a proof was good for, and what proved it. */
export interface ProvenSignIn extends SignInThen {
  byPasskey: boolean;
}

/**
 * Checks that whoever holds a session is the person of its sign-in. A session
 * alone is not enough to create or remove a way to sign in: it takes the
 * password of the sign-in or one of its passkeys.
 */
@Injectable()
export class SignInProofs {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PasskeyService) private readonly passkeys: PasskeyService,
    @Inject(PasswordChangeLimit)
    private readonly passwordTries: PasswordChangeLimit,
  ) {}

  /**
   * Refuses unless the proof is good. With both, only the password is read.
   * Answers the sign-in it was good for.
   */
  async assert(
    session: SignInSession,
    proof: SignInProof,
  ): Promise<ProvenSignIn> {
    if (!proof.currentPassword && !proof.passkeyAssertion) {
      throw AppException.BadRequest(ErrorCode.SIGN_IN_PROOF_REQUIRED);
    }
    await assertSessionOpen(this.prisma, session);
    const signIn = await this.prisma.signIn.findFirst({
      where: {
        userId: session.userId,
        ...(session.signInId && { id: session.signInId }),
      },
      orderBy: FIRST_SIGN_IN_ORDER,
      select: {
        id: true,
        email: true,
        password: true,
        passwordResetRequiredAt: true,
      },
    });
    if (!signIn) {
      throw AppException.BadRequest(ErrorCode.SIGN_IN_PROOF_INVALID);
    }

    if (!proof.currentPassword) {
      await assertPasskeysProve(this.prisma, signIn.id);
    }
    const proven = proof.currentPassword
      ? await this.isPassword(signIn, proof.currentPassword)
      : await this.passkeys.provesSignIn(
          { userId: session.userId, signInId: signIn.id, email: signIn.email },
          proof.passkeyAssertion,
        );
    if (!proven) {
      // Not 401: the session is fine, it is the proof that is not. Not 403
      // either: the app answers a 403 by renewing its write token and
      // sending the request again, which would try the wrong proof twice.
      throw AppException.BadRequest(ErrorCode.SIGN_IN_PROOF_INVALID);
    }
    return {
      id: signIn.id,
      password: signIn.password,
      byPasskey: !proof.currentPassword,
    };
  }

  /**
   * Refuses once the password is another than when the person was proven. The
   * session that changes a password stays open, so its being open does not
   * say that a proof given before still counts. Nor does a passkey once
   * support has a request to remove those of the sign-in: the sign-in is held
   * here, so one being started is waited for.
   */
  async assertStill(
    db: Pick<Prisma.TransactionClient, '$queryRaw' | 'secondStepReset'>,
    proven: ProvenSignIn,
  ): Promise<void> {
    if (!(await hasSamePassword(db, proven))) {
      throw AppException.BadRequest(ErrorCode.SIGN_IN_PROOF_INVALID);
    }
    if (proven.byPasskey) await assertPasskeysProve(db, proven.id);
  }

  /**
   * Makes, for whoever proves who they are, what begins a change: it is given
   * only if the password is still the same after it is made. A new password
   * ends what was begun before it, and this gives nothing begun after it.
   */
  async whileProven<T>(
    session: SignInSession,
    proof: SignInProof,
    begin: () => Promise<T>,
  ): Promise<T> {
    const proven = await this.assert(session, proof);
    const begun = await begin();
    await this.assertStill(this.prisma, proven);
    return begun;
  }

  // Counted with the tries at changing the password: all of them guess the
  // same one, whatever the address they come from.
  private async isPassword(
    signIn: {
      id: string;
      password: string;
      passwordResetRequiredAt: Date | null;
    },
    password: string,
  ): Promise<boolean> {
    // A password marked as exposed proves nothing.
    if (signIn.passwordResetRequiredAt) {
      throw AppException.Conflict(
        ErrorCode.PASSWORD_RESET_REQUIRED,
        'Reset the password with the link sent by email',
      );
    }
    await this.passwordTries.take(signIn.id, ErrorCode.PASSWORD_TRIES_SPENT);
    if (!(await passwordMatches(signIn.password, password))) return false;
    await this.passwordTries.clear(signIn.id);
    return true;
  }
}
