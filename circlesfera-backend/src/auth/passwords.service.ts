import * as crypto from 'node:crypto';
import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import * as argon2 from 'argon2';
import * as bcrypt from 'bcrypt';
import { toSupportedLocale } from '../common/constants/locale.constants.js';
import { AppException } from '../common/errors/app.exception.js';
import {
  EMAIL_MATCHES_READ,
  soleEmailMatch,
} from '../common/utils/email.util.js';
import { emailEquals } from '../common/utils/like-filter.util.js';
import { AccountEmailsService } from '../email/account-emails.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { endBegunChanges } from './begun-changes.js';
import {
  type ChangePasswordDto,
  type RequestResetDto,
  type ResetPasswordDto,
} from './dto/index.js';
import { assertNotLeakedPassword } from './leaked-passwords/leaked-password.js';
import {
  assertSessionOpen,
  type SignInSession,
  sessionNotKnown,
} from './open-session.js';
import { hashPassword, spendPasswordCheck } from './password.util.js';
import { PasswordChangeLimit } from './password-change-limit.js';
import {
  deleteRefreshTokens,
  retryOnDeadlock,
} from './refresh-token-deletion.js';

// A bcrypt hash bcrypt can read: its version, a cost it accepts, and the
// salt and hash (53 characters of its own base64).
const BCRYPT_HASH = /^\$2[aby]\$(0[4-9]|[12]\d|3[01])\$[./A-Za-z0-9]{53}$/;

// The one answer to a password reset request, whether the email has an
// account or not.
export const PASSWORD_RESET_REQUESTED =
  'If an account exists, a reset email has been sent';

// How long a passkey is a recent one (30 days), which a password reset may
// remove although two-step verification is on. The page of the reset says it.
const RECENT_PASSKEY_MS = 30 * 24 * 60 * 60 * 1000;

// The password of a sign-in: whether one is right, its change and its reset by
// email.
@Injectable()
export class PasswordsService {
  private readonly logger = new Logger(PasswordsService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AccountEmailsService)
    private readonly emailService: AccountEmailsService,
    @Inject(PasswordChangeLimit)
    private readonly passwordChangeLimit: PasswordChangeLimit,
  ) {}

  // Initiate a password reset by generating a token and emailing it.
  // The answer is the same, and as quick, whether the email has an account
  // or not: the request only looks the sign-in up, and the token and its
  // email are written after the answer has gone.
  // Param dto: Contains the user's email
  // Returns Generic success message
  async requestPasswordReset(dto: RequestResetDto) {
    // The sign-in with this email in any case; none when two hold it in
    // different cases (soleEmailMatch): the same answer, and nothing sent.
    const signIn = soleEmailMatch(
      await this.prisma.signIn.findMany({
        where: emailEquals(dto.email),
        select: { id: true, userId: true, email: true },
        take: EMAIL_MATCHES_READ,
      }),
      this.logger,
      'Password reset request',
    );

    if (signIn) {
      void this.sendPasswordReset(signIn).catch((error: unknown) => {
        // The person can ask again; the answer they already have is the
        // same either way.
        this.logger.error(
          `Password reset for sign-in ${signIn.id} was not sent: ${error instanceof Error ? error.name : 'unknown error'}`,
        );
      });
    }

    return { message: PASSWORD_RESET_REQUESTED };
  }

  // Writes a new reset token on the sign-in, then queues the email with it.
  private async sendPasswordReset(signIn: {
    id: string;
    email: string;
  }): Promise<void> {
    const resetToken = crypto.randomBytes(32).toString('hex');
    const resetTokenExpires = new Date(Date.now() + 3600000); // 1 hour

    await this.prisma.signIn.update({
      where: { id: signIn.id },
      data: {
        resetToken,
        resetTokenExpires,
      },
    });

    await this.emailService.sendPasswordResetEmail(signIn.email, resetToken);
  }

  // Reset a user's password using a valid reset token.
  // Hashes the new password with Argon2 and clears the reset token.
  // Param dto: Contains the reset token and new password
  // Returns Success message
  // Throws BadRequestException if token is invalid or expired
  async resetPassword(dto: ResetPasswordDto) {
    const signIn = await this.prisma.signIn.findUnique({
      where: { resetToken: dto.token },
      select: { id: true, userId: true, resetTokenExpires: true },
    });

    if (
      !signIn ||
      (signIn.resetTokenExpires && signIn.resetTokenExpires < new Date())
    ) {
      throw AppException.BadRequest(
        ErrorCode.RESET_LINK_INVALID,
        'Invalid or expired reset token',
      );
    }

    assertNotLeakedPassword(dto.newPassword);
    const hashedPassword = await hashPassword(dto.newPassword);

    // The new password and the end of the sessions are written together:
    // none of them can add a way to sign in in between.
    const passkeysKept = await retryOnDeadlock(() =>
      this.prisma.$transaction(async (tx) => {
        const { isTwoFactorEnabled } = await tx.signIn.update({
          where: { id: signIn.id },
          data: {
            password: hashedPassword,
            resetToken: null,
            resetTokenExpires: null,
            passwordResetRequiredAt: null,
            passwordResetByEmailAt: new Date(),
          },
          select: { isTwoFactorEnabled: true },
        });
        await endBegunChanges(tx, signIn.id);
        // Revoke the sessions of this sign-in to prevent hijack persistence.
        // A stored token that names no sign-in is revoked too, never spared.
        await deleteRefreshTokens(
          this.prisma,
          {
            userId: signIn.userId,
            OR: [{ signInId: signIn.id }, { signInId: null }],
          },
          tx,
        );
        if (!dto.removePasskeys) return false;
        // A passkey counts as a second step, and the link only proves the
        // email: with two-step verification on, those the person has had for
        // long stay. The recent ones go: whoever came in may have added one
        // and turned the second step on after it.
        await tx.passkey.deleteMany({
          where: {
            signInId: signIn.id,
            ...(isTwoFactorEnabled && {
              createdAt: { gt: new Date(Date.now() - RECENT_PASSKEY_MS) },
            }),
          },
        });
        const kept = await tx.passkey.count({
          where: { signInId: signIn.id },
        });
        return kept > 0;
      }),
    );

    return { message: 'Password reset successfully', passkeysKept };
  }

  // Whether a password is the one behind a sign-in's stored hash. Signing in
  // and changing the password both check it here, so both accept the same
  // formats at the same cost. argon2 is the format of today; a bcrypt hash
  // is from before (legacy) and is stored again as argon2 once its password
  // is proven. Any other format, and a hash that cannot be read, is a no
  // after as long as a real check takes, so the time does not tell such a
  // sign-in from a wrong password.
  async checkStoredPassword(
    userId: string,
    storedHash: string,
    password: string,
  ): Promise<{ isPasswordValid: boolean; isLegacyHash: boolean }> {
    try {
      if (storedHash.startsWith('$argon2')) {
        return {
          isPasswordValid: await argon2.verify(storedHash, password),
          isLegacyHash: false,
        };
      }
      if (BCRYPT_HASH.test(storedHash)) {
        return {
          isPasswordValid: await bcrypt.compare(password, storedHash),
          isLegacyHash: true,
        };
      }
      if (/^\$2[aby]\$/.test(storedHash)) {
        // A bcrypt hash that cannot be read: bcrypt refuses it without
        // hashing anything, so the refusal spends a check of its own.
        this.logger.warn(
          `Authentication rejected for user ${userId}: Stored bcrypt hash is malformed (fail closed).`,
        );
      } else {
        // Unknown or plain-text formats are never compared.
        this.logger.warn(
          `Authentication rejected for user ${userId}: Stored password hash format is unrecognized (fail closed).`,
        );
      }
    } catch {
      // verify or compare threw on a malformed hash: refused, not a 500.
    }
    await spendPasswordCheck(password);
    return { isPasswordValid: false, isLegacyHash: false };
  }

  // Change the password of the session's sign-in, proven with its current
  // one. The other sessions of that sign-in are closed, the one that asks
  // stays open, and the sign-in's email is told. The sessions of the
  // person's other sign-ins are not touched: their password did not change.
  async changePassword(
    session: SignInSession,
    dto: ChangePasswordDto,
  ): Promise<{ message: string }> {
    const { userId, signInId, sessionId } = session;
    // A request that does not say which session it belongs to changes
    // nothing: without it, the session that asks could not be kept open
    // while the others are closed. Neither does a closed session: its access
    // token outlives it for a few minutes, and must not be enough to change
    // the password. The session strategy always names a sign-in (the
    // account's first for a token that names none); the check on it only
    // guards a caller that does not.
    if (!signInId) throw sessionNotKnown();
    await assertSessionOpen(this.prisma, session);

    const signIn = await this.prisma.signIn.findFirst({
      where: { id: signInId, userId },
      select: {
        id: true,
        email: true,
        password: true,
        passwordResetRequiredAt: true,
        user: { select: { locale: true } },
      },
    });
    if (!signIn) throw sessionNotKnown();
    // A password marked as exposed proves nothing, not even to replace
    // itself: only the reset link sent to the sign-in's email does.
    if (signIn.passwordResetRequiredAt) {
      throw AppException.Conflict(
        ErrorCode.PASSWORD_RESET_REQUIRED,
        'Reset the password with the link sent by email',
      );
    }

    // Every try takes its place on the sign-in's counter before the current
    // password is checked, whatever the address it comes from, so a session
    // in other hands cannot keep guessing, not even with tries sent
    // together. Only the right password gives the places back: here once it
    // is changed, elsewhere once it proves who is at the session.
    await this.passwordChangeLimit.take(signIn.id);

    const current = await this.checkStoredPassword(
      userId,
      signIn.password,
      dto.currentPassword,
    );
    if (!current.isPasswordValid) {
      throw this.currentPasswordIncorrect();
    }

    // Checked against the stored hash, not the text sent: an old bcrypt
    // hash also matches a password that only differs past its 72nd byte.
    const unchanged = await this.checkStoredPassword(
      userId,
      signIn.password,
      dto.newPassword,
    );
    if (unchanged.isPasswordValid) {
      throw AppException.BadRequest(
        ErrorCode.PASSWORD_UNCHANGED,
        'The new password is the current one',
      );
    }
    assertNotLeakedPassword(dto.newPassword);
    const hashedPassword = await hashPassword(dto.newPassword);

    // The new password and the end of the other sessions are written
    // together: never a new password with the old sessions still open.
    // Run again if PostgreSQL ends it to break a deadlock with a renewal.
    const changed = await retryOnDeadlock(() =>
      this.prisma.$transaction(async (tx) => {
        // Written only over the password just checked, while it may still
        // be used: a change, a reset or a mark as exposed that ran
        // meanwhile wins, and this one is refused.
        const { count } = await tx.signIn.updateMany({
          where: {
            id: signIn.id,
            password: signIn.password,
            passwordResetRequiredAt: null,
          },
          data: { password: hashedPassword, passwordResetRequiredAt: null },
        });
        if (count === 0) return false;
        await endBegunChanges(tx, signIn.id);
        // The sessions of this sign-in but the one that asks. A stored token
        // that names no sign-in is closed too, never spared.
        await deleteRefreshTokens(
          this.prisma,
          {
            userId,
            AND: [
              { OR: [{ signInId: signIn.id }, { signInId: null }] },
              { OR: [{ familyId: null }, { familyId: { not: sessionId } }] },
            ],
          },
          tx,
        );
        return true;
      }),
    );
    if (!changed) {
      throw this.currentPasswordIncorrect();
    }

    await this.passwordChangeLimit.clear(signIn.id);
    try {
      await this.emailService.sendPasswordChangedEmail(
        signIn.email,
        toSupportedLocale(signIn.user.locale),
      );
    } catch (error: unknown) {
      // The password is changed either way; the notice is not worth
      // undoing it. Named, never its message: it may hold the address.
      this.logger.error(
        `Password change notice for sign-in ${signIn.id} was not sent: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
    }

    return { message: 'Password changed' };
  }

  private currentPasswordIncorrect() {
    return AppException.Unauthorized(
      ErrorCode.CURRENT_PASSWORD_INCORRECT,
      'The current password is not correct',
    );
  }
}
