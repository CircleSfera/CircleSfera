import { ApiErrorCode, ErrorCode } from '@circlesfera/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { type Locale, type Prisma, type User } from '@prisma/client';
import { type Queue } from 'bullmq';
import { type Cache } from 'cache-manager';
import {
  type AbuseRequestMeta,
  DeviceSignalService,
} from '../abuse/device-signal.service.js';
import { TurnstileService } from '../abuse/turnstile.service.js';
import { FIRST_SIGN_IN_ORDER } from '../common/auth/sign-in-lookup.js';
import { toSupportedLocale } from '../common/constants/locale.constants.js';
import { AppException } from '../common/errors/app.exception.js';
import { CryptoService } from '../common/services/crypto.service.js';
import {
  EMAIL_MATCHES_READ,
  soleEmailMatch,
} from '../common/utils/email.util.js';
import {
  emailEquals,
  usernameEquals,
  withUsername,
} from '../common/utils/like-filter.util.js';
import { AccountEmailsService } from '../email/account-emails.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { forgetCachedProfilesOf } from '../profiles/profile-cache.js';
import { AuthSessionsService } from './auth-sessions.service.js';
import { type LoginDto } from './dto/index.js';
import { passkeySignInRefused } from './passkey/passkey.service.js';
import { hashPassword, spendPasswordCheck } from './password.util.js';
import { PasswordsService } from './passwords.service.js';
import { retryOnDeadlock } from './refresh-token-deletion.js';
import {
  pickSessionProfile,
  SESSION_PROFILE_ORDER,
  SESSION_PROFILE_SELECT,
} from './services/session-profile.util.js';
import { SignInNotices } from './sign-in-notices.js';
import {
  recoveryCodesLeft,
  takeRecoveryCodeOnce,
} from './two-factor/recovery-codes.js';
import {
  holdSignIn,
  stopReset,
  stopResetInSession,
} from './two-factor/second-step-reset-rules.js';
import { takeTotpCodeOnce } from './two-factor/totp-once.js';
import { TwoFactorTries } from './two-factor/two-factor-tries.js';

// What signing in with a password needs from the sign-in: the password and
// the secret of its second step.
const LOGIN_SIGN_IN_OMIT = { password: false, twoFactorSecret: false } as const;

// The one answer to an identifier that names nobody and to a wrong password,
// so signing in never tells which emails and usernames have an account.
export const SIGN_IN_REFUSED = 'Invalid email, username or password';

function signInRefused(): AppException {
  return AppException.Unauthorized(ErrorCode.SIGN_IN_REFUSED, SIGN_IN_REFUSED);
}

// How people sign in: with a password and its second step or, when a passkey
// proved who they are, by their id. Coming back to an account that was
// closing is here too.
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(PasswordsService) private readonly passwords: PasswordsService,
    @Inject(AuthSessionsService) private readonly sessions: AuthSessionsService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JwtService) private readonly jwtService: JwtService,
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(AccountEmailsService)
    private readonly emailService: AccountEmailsService,
    @InjectQueue('users-processing') private readonly usersQueue: Queue,
    @Inject(TurnstileService) private readonly turnstile: TurnstileService,
    @Inject(DeviceSignalService)
    private readonly deviceSignals: DeviceSignalService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    @Inject(CryptoService) private readonly cryptoService: CryptoService,
    @Inject(TwoFactorTries) private readonly twoFactorTries: TwoFactorTries,
    @Inject(SignInNotices) private readonly notices: SignInNotices,
  ) {}

  // Authenticate a user by email/username and password.
  // Supports both Argon2 (modern) and bcrypt (legacy) password verification.
  // Automatically migrates legacy bcrypt hashes to Argon2 on successful login.
  // Param dto: Login credentials (email or username, password)
  // Returns Access and refresh token pair
  // Throws UnauthorizedException if credentials are invalid or account is deactivated
  async login(
    dto: LoginDto,
    meta: AbuseRequestMeta = {},
  ): Promise<{ accessToken: string; refreshToken: string }> {
    await this.turnstile.assertValid(
      dto.captchaToken,
      meta.ip,
      meta.turnstileBypassToken,
    );
    // Find user by email or username
    // Login is one of the few readers that needs the secrets the client omits
    // by default (see USER_SECRET_OMIT).
    // The password is the one of the sign-in: found by its email, or through
    // the Profile with that username. The account behind it says who the
    // person is and whether they may come in.
    const withAccount = {
      omit: LOGIN_SIGN_IN_OMIT,
      include: { user: true },
    } as const;
    // By email, in any case. Two sign-ins holding it in different cases are
    // neither taken (soleEmailMatch): the identifier then goes on as one
    // with no account, through the same queries, to the same answer.
    let signIn = soleEmailMatch(
      await this.prisma.signIn.findMany({
        where: emailEquals(dto.identifier),
        take: EMAIL_MATCHES_READ,
        ...withAccount,
      }),
      this.logger,
      'Password sign-in',
    );
    // Signing in by username opens the session on that Profile.
    let namedProfileId: string | undefined;

    if (!signIn) {
      // The Profile with exactly that username; else the one with it in
      // other case. Never one a pattern in the identifier would match.
      const named = { id: true, username: true, signIn: withAccount } as const;
      const profile =
        (await this.prisma.profile.findUnique({
          where: { username: dto.identifier },
          select: named,
        })) ??
        withUsername(
          await this.prisma.profile.findFirst({
            where: usernameEquals(dto.identifier),
            select: named,
          }),
          dto.identifier,
        );
      signIn = profile?.signIn ?? null;
      namedProfileId = profile?.id;
    }

    // A Profile without a sign-in, or a sign-in without its account, is
    // answered like an unknown identifier. Nobody to check the password
    // against: a hash nobody knows is checked instead, so the answer takes
    // as long as a wrong password and reads the same.
    if (!signIn?.user) {
      await spendPasswordCheck(dto.password);
      throw signInRefused();
    }
    const user = {
      ...signIn.user,
      email: signIn.email,
      password: signIn.password,
      passwordResetRequiredAt: signIn.passwordResetRequiredAt,
      isTwoFactorEnabled: signIn.isTwoFactorEnabled,
      twoFactorSecret: signIn.twoFactorSecret,
    };

    // Verify password
    const { isPasswordValid, isLegacyHash } =
      await this.passwords.checkStoredPassword(
        user.id,
        user.password,
        dto.password,
      );

    if (!isPasswordValid) {
      throw signInRefused();
    }

    // The right password, stored the old way: it is stored again as argon2.
    // A failure to do so is not the person's: they still sign in, and the
    // upgrade runs again at their next sign-in.
    if (isLegacyHash) {
      try {
        await this.prisma.signIn.update({
          where: { id: signIn.id },
          data: { password: await hashPassword(dto.password) },
        });
      } catch (error: unknown) {
        // Named, never its message: it may hold the arguments of the
        // write, the new hash among them.
        const code = (error as { code?: unknown } | null)?.code;
        this.logger.error(
          `Password upgrade to argon2 failed for sign-in ${signIn.id} (${error instanceof Error ? error.name : 'unknown error'}${typeof code === 'string' ? ` ${code}` : ''}); it runs again at the next sign-in`,
        );
      }
    }

    // Checked only after the password matches, so the response does not reveal
    // which identifiers exist.
    if (user.passwordResetRequiredAt) {
      throw new UnauthorizedException(ApiErrorCode.PASSWORD_RESET_REQUIRED);
    }

    const comesBack = this.whatBringsBack(user);

    // Profile-level bans and suspensions: sign in with a usable Profile,
    // among those this sign-in serves.
    const { loginProfile, refusal } = await this.profileToEnter(
      user.id,
      comesBack,
      signIn.id,
      namedProfileId,
    );

    // A recovery code that was used has a notice of its own.
    let isTold = false;
    if (user.isTwoFactorEnabled) {
      const { twoFactorCode, recoveryCode } = dto;
      if (twoFactorCode) {
        await this.twoFactorTries.run(signIn.id, () =>
          this.takeTwoFactorCode(
            signIn.id,
            user.twoFactorSecret,
            twoFactorCode,
          ),
        );
      } else if (recoveryCode) {
        await this.twoFactorTries.run(signIn.id, () =>
          this.takeRecoveryCode(
            {
              id: signIn.id,
              email: signIn.email,
              locale: toSupportedLocale(user.locale),
            },
            recoveryCode,
          ),
        );
        isTold = true;
      } else {
        throw new UnauthorizedException(ApiErrorCode.TWO_FA_REQUIRED); // Custom error message so frontend knows
      }
    }

    if (refusal) {
      await this.openSession(user.id, comesBack, async () => null);
      throw refusal;
    }

    const isNewDevice = await this.deviceSignals.recordLogin(user.id, {
      ...meta,
      visitorId: dto.visitorId,
    });

    const tokens = await this.openSession(user.id, comesBack, (db) =>
      this.sessions.generateTokens(
        user.id,
        user.email,
        meta.userAgent || undefined,
        meta.ip || undefined,
        undefined,
        loginProfile?.id,
        signIn.id,
        db,
      ),
    );
    if (isNewDevice && !isTold) {
      await this.notices.tellNewDevice(signIn, user.locale, meta.userAgent);
    }
    return tokens;
  }

  // The second step of a sign-in with a code of the authenticator app.
  private async takeTwoFactorCode(
    signInId: string,
    storedSecret: string | null,
    code: string,
  ): Promise<void> {
    if (!storedSecret) {
      throw AppException.Unauthorized(
        ErrorCode.TWO_FACTOR_NOT_CHECKED,
        '2FA configuration error',
      );
    }

    let taken: boolean;
    try {
      const secret = this.cryptoService.decrypt(storedSecret);
      // Each code is accepted once, and only while the sign-in holds the
      // secret it was checked with. A secret kept from before they were
      // encrypted is encrypted by that same write.
      const change = storedSecret.includes(':')
        ? undefined
        : { twoFactorSecret: this.cryptoService.encrypt(secret) };
      taken = await this.prisma.$transaction(async (tx) => {
        const isRight = await takeTotpCodeOnce(
          tx,
          signInId,
          code,
          secret,
          storedSecret,
          change,
        );
        // Whoever has the app did not lose it.
        if (isRight) await stopReset(tx, { signInId }, 'SECOND_STEP');
        return isRight;
      });
    } catch {
      throw AppException.Unauthorized(
        ErrorCode.TWO_FACTOR_NOT_CHECKED,
        'Invalid 2FA code or configuration',
      );
    }
    if (!taken) throw this.twoFactorCodeInvalid();
  }

  // The second step of a sign-in with a recovery code, for whoever no longer
  // has the app: one that is wrong, used or of another sign-in is answered
  // as a wrong code of the app. The second step stays on.
  private async takeRecoveryCode(
    signIn: { id: string; email: string; locale: Locale },
    code: string,
  ): Promise<void> {
    const taken = await this.prisma.$transaction(async (tx) => {
      // Held before its codes, as everywhere else both are written.
      await holdSignIn(tx, signIn.id);
      const isRight = await takeRecoveryCodeOnce(
        tx,
        this.cryptoService,
        signIn.id,
        code,
      );
      // Whoever has a code did not lose them all.
      if (isRight) {
        await stopReset(tx, { signInId: signIn.id }, 'SECOND_STEP');
      }
      return isRight;
    });
    if (!taken) throw this.twoFactorCodeInvalid();

    try {
      await this.emailService.sendRecoveryCodeUsedEmail(
        signIn.email,
        signIn.locale,
        await recoveryCodesLeft(this.prisma, signIn.id),
      );
    } catch (error: unknown) {
      // The code is right either way: the person comes in. Named, never its
      // message: it may hold the address.
      this.logger.error(
        `Recovery code notice for sign-in ${signIn.id} was not sent: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
    }
  }

  private twoFactorCodeInvalid() {
    return AppException.Unauthorized(
      ErrorCode.TWO_FACTOR_CODE_INVALID,
      'Invalid 2FA code',
    );
  }

  // Login a user directly by ID (used for Passkey authentication).
  // Param userId: The user's unique identifier
  // Returns Access and refresh token pair
  // Throws UnauthorizedException if user not found or inactive
  // Param signInId: the sign-in the passkey belongs to
  // Param passkeyId: the passkey, which must still be there when the session
  // is opened
  async loginById(
    userId: string,
    meta: AbuseRequestMeta = {},
    signInId?: string,
    passkeyId?: string,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    const comesBack = this.whatBringsBack(user);

    const { loginProfile, refusal } = await this.profileToEnter(
      user.id,
      comesBack,
      signInId,
    );
    // Whatever removes every passkey of a sign-in holds it and closes its
    // sessions: this one is opened wholly before that, and closed by it, or
    // finds that its passkey is gone.
    const assertPasskeyKept = async (db: Prisma.TransactionClient) => {
      if (!signInId || !passkeyId) return;
      await db.$queryRaw`SELECT id FROM sign_ins WHERE id = ${signInId} FOR SHARE`;
      if (!(await db.passkey.count({ where: { id: passkeyId, signInId } }))) {
        // The same answer as every other refusal of a passkey.
        throw passkeySignInRefused();
      }
    };
    if (refusal) {
      await this.openSession(user.id, comesBack, assertPasskeyKept);
      if (signInId) await stopResetInSession(this.prisma, signInId);
      throw refusal;
    }

    // Whoever comes in with a passkey does not need the second step off. A
    // stored passkey always names its sign-in.
    if (signInId) await stopResetInSession(this.prisma, signInId);

    // Who to tell is read before the device is remembered: if it cannot be,
    // the next try still finds the device new, and is told.
    const signIn = await this.prisma.signIn.findFirst({
      where: { userId: user.id, ...(signInId && { id: signInId }) },
      orderBy: FIRST_SIGN_IN_ORDER,
      select: { id: true, email: true },
    });
    const isNewDevice = await this.deviceSignals.recordLogin(user.id, meta);
    const tokens = await this.openSession(user.id, comesBack, async (db) => {
      await assertPasskeyKept(db);
      return this.sessions.generateTokens(
        user.id,
        user.email,
        meta.userAgent || undefined,
        meta.ip || undefined,
        undefined,
        loginProfile?.id,
        signInId,
        db,
      );
    });
    if (isNewDevice && signIn) {
      await this.notices.tellNewDevice(signIn, user.locale, meta.userAgent);
    }
    return tokens;
  }

  // What signing in changes of an account that is not active, or a refusal when
  // staff closed it. An account waiting to be deleted, or that its person
  // deactivated, comes back; moderation never sets deactivatedAt.
  private whatBringsBack(user: User): Prisma.UserUpdateManyArgs | null {
    const now = new Date();
    if (!user.isActive) {
      if (user.scheduledDeletionAt && user.scheduledDeletionAt > now) {
        return {
          where: { id: user.id, scheduledDeletionAt: { gt: now } },
          data: { isActive: true, deletedAt: null, scheduledDeletionAt: null },
        };
      }
      if (user.isRootBanned) {
        throw new UnauthorizedException({
          message: ApiErrorCode.ACCOUNT_BANNED,
          // Extra fields go under details: the global exception filter only
          // forwards message, errorCode and details to the client.
          details: { reason: user.rootBanReason },
        });
      }
      if (user.deactivatedAt) {
        return {
          where: {
            id: user.id,
            deactivatedAt: { not: null },
            scheduledDeletionAt: null,
          },
          data: { isActive: true, deactivatedAt: null },
        };
      }
    } else if (!user.isRootBanned) {
      return null;
    }
    const appealToken = this.jwtService.sign(
      { sub: user.id, isAppealToken: true },
      {
        expiresIn: '15m',
        secret: this.configService.getOrThrow<string>('JWT_SECRET'),
      },
    );
    throw new UnauthorizedException({
      message: ApiErrorCode.ACCOUNT_BANNED,
      details: { appealToken, reason: user.rootBanReason || undefined },
    });
  }

  // The Profile a sign-in enters with, or why there is none. Somebody whose
  // Profiles are all suspended can still call off the deletion of the account:
  // they are refused only once they have proved who they are and it is back.
  private async profileToEnter(
    userId: string,
    comesBack: Prisma.UserUpdateManyArgs | null,
    signInId?: string,
    namedProfileId?: string,
  ) {
    try {
      const loginProfile = await this.resolveLoginProfileOrThrow(
        userId,
        signInId,
        namedProfileId,
      );
      return { loginProfile, refusal: null };
    } catch (refusal) {
      if (!comesBack || !(refusal instanceof UnauthorizedException)) {
        throw refusal;
      }
      return { loginProfile: null, refusal };
    }
  }

  // Opens the session and, with it, brings the account back: whoever does not
  // prove who they are leaves the account as it was. Run again if PostgreSQL ends it to
  // break a deadlock with another change of the account.
  private async openSession<T>(
    userId: string,
    comesBack: Prisma.UserUpdateManyArgs | null,
    open: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const opened = await retryOnDeadlock(() =>
      this.prisma.$transaction(async (tx) => {
        const session = await open(tx);
        if (comesBack && !(await tx.user.updateMany(comesBack)).count) {
          // Another sign-in may have brought it back; otherwise it was closed
          // or is being erased since it was read.
          const isBack = await tx.user.count({
            where: { id: userId, isActive: true },
          });
          if (!isBack) throw new UnauthorizedException('Invalid credentials');
        }
        return session;
      }),
    );
    if (comesBack) await this.afterComingBack(userId);
    return opened;
  }

  // Its Profiles show the account active again, and the job that was to erase
  // it goes. Left in the queue it would erase nothing: it looks at the account.
  private async afterComingBack(userId: string): Promise<void> {
    await forgetCachedProfilesOf(this.prisma, this.cacheManager, { userId });
    try {
      await (await this.usersQueue.getJob(`delete-${userId}`))?.remove();
    } catch (error: unknown) {
      this.logger.warn(
        `Deletion job of a returned account not removed: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
    }
  }

  // Short-lived token that only allows filing an appeal about the restricted
  // Profile while that Profile cannot sign in.
  private signAppealToken(userId: string, profileId: string): string {
    const secret = this.configService.getOrThrow<string>('JWT_SECRET');
    return this.jwtService.sign(
      { sub: userId, profileId, isAppealToken: true },
      { expiresIn: '15m', secret },
    );
  }

  // Picks the Profile to sign in with: the oldest one that is not banned or
  // suspended. Access is refused only when every Profile of the account is
  // banned or suspended, with the reason of the oldest one.
  // The Profile a new session opens on: one of those the sign-in serves. The
  // one named when signing in by username, otherwise the oldest usable one.
  // Without a sign-in named (a session opened the old way), any Profile of
  // the account.
  private async resolveLoginProfileOrThrow(
    userId: string,
    signInId?: string,
    namedProfileId?: string,
  ) {
    const profiles = await this.prisma.profile.findMany({
      where: { userId, ...(signInId && { signInId }) },
      orderBy: SESSION_PROFILE_ORDER,
      select: SESSION_PROFILE_SELECT,
    });
    const loginProfile = pickSessionProfile(profiles, namedProfileId);

    if (loginProfile?.isAccountBanned) {
      throw new UnauthorizedException({
        message: ApiErrorCode.ACCOUNT_BANNED,
        // Extra fields go under details: the global exception filter only
        // forwards message, errorCode and details to the client.
        details: {
          reason: loginProfile.accountBanReason,
          appealToken: this.signAppealToken(userId, loginProfile.id),
        },
      });
    }
    if (
      loginProfile?.suspendedUntil &&
      loginProfile.suspendedUntil > new Date()
    ) {
      // A suspended Profile can appeal the suspension without signing in.
      // A Profile paused because someone else got into it is not sanctioned,
      // so there is nothing to appeal.
      const compromised = loginProfile.suspensionCause === 'COMPROMISED';
      throw new UnauthorizedException({
        message: ApiErrorCode.ACCOUNT_SUSPENDED,
        // Extra fields go under details: the global exception filter only
        // forwards message, errorCode and details to the client.
        details: {
          suspendedUntil: loginProfile.suspendedUntil.toISOString(),
          reason: loginProfile.accountBanReason || undefined,
          cause: loginProfile.suspensionCause || undefined,
          appealToken: compromised
            ? undefined
            : this.signAppealToken(userId, loginProfile.id),
        },
      });
    }
    return loginProfile;
  }
}
