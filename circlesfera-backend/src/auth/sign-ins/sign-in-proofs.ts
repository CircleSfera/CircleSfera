import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { FIRST_SIGN_IN_ORDER } from '../../common/auth/sign-in-lookup.js';
import { AppException } from '../../common/errors/app.exception.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { PasskeyService } from '../passkey/passkey.service.js';
import { passwordMatches } from '../password.util.js';
import { PasswordChangeLimit } from '../password-change-limit.js';

/** Who asks: the account and the sign-in of the session. */
export interface SignInSession {
  userId: string;
  signInId?: string;
}

/** The proof that goes with creating or removing a way to sign in. */
export interface SignInProof {
  currentPassword?: string;
  passkeyAssertion?: Record<string, unknown>;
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

  /** Refuses unless the proof is good. With both, only the password is read. */
  async assert(session: SignInSession, proof: SignInProof): Promise<void> {
    if (!proof.currentPassword && !proof.passkeyAssertion) {
      throw AppException.BadRequest(ErrorCode.SIGN_IN_PROOF_REQUIRED);
    }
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
