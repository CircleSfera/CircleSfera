import * as crypto from 'node:crypto';
import { randomUUID } from 'node:crypto';
import {
  ApiErrorCode,
  ErrorCode,
  isReservedUsername,
  SIGN_UP_MIN_AGE,
} from '@circlesfera/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Locale, Prisma } from '@prisma/client';
import * as argon2 from 'argon2';
import * as bcrypt from 'bcrypt';
import type { Queue } from 'bullmq';
import type { Cache } from 'cache-manager';
import {
  type AbuseRequestMeta,
  DeviceSignalService,
} from '../abuse/device-signal.service.js';
import { TurnstileService } from '../abuse/turnstile.service.js';
import {
  FIRST_SIGN_IN_ORDER,
  sessionSignInWhere,
} from '../common/auth/sign-in-lookup.js';
import { toSupportedLocale } from '../common/constants/locale.constants.js';
import { AppException } from '../common/errors/app.exception.js';
import { CryptoService } from '../common/services/crypto.service.js';
import {
  EMAIL_MATCHES_READ,
  isEmailTaken,
  normalizeEmail,
  soleEmailMatch,
} from '../common/utils/email.util.js';
import {
  emailEquals,
  usernameEquals,
  withUsername,
} from '../common/utils/like-filter.util.js';
import { EmailService } from '../email/email.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { forgetCachedProfilesOf } from '../profiles/profile-cache.js';
import { isUsernameTaken, lockUsername } from '../profiles/username-lock.js';
import { SYSTEM_SETTING_KEYS } from '../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { resolveSessionProfile } from '../team/member-session.js';
import { WaitlistService } from '../waitlist/waitlist.service.js';
import { endBegunChanges } from './begun-changes.js';
import { newConfirmationLink } from './confirmation-link.js';
import type {
  ChangePasswordDto,
  LoginDto,
  RefreshTokenDto,
  RegisterDto,
  RequestResetDto,
  ResetPasswordDto,
  VerifyEmailDto,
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
import { AccountStateService } from './services/account-state.service.js';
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

// Service responsible for authentication, registration, and session management.
// Handles password hashing (Argon2), JWT token generation/rotation, email verification,
// And password reset flows. Supports legacy bcrypt migration on login.

// What signing in with a password needs from the sign-in: the password and
// the secret of its second step.
const LOGIN_SIGN_IN_OMIT = { password: false, twoFactorSecret: false } as const;

// The one answer to an identifier that names nobody and to a wrong password,
// so signing in never tells which emails and usernames have an account.
export const SIGN_IN_REFUSED = 'Invalid email, username or password';

function signInRefused(): AppException {
  return AppException.Unauthorized(ErrorCode.SIGN_IN_REFUSED, SIGN_IN_REFUSED);
}

// The one answer to a sign-up with an email an account or a sign-in already
// holds, in whatever case, and to one that lost the race for it.
export const EMAIL_ALREADY_REGISTERED = 'Email already registered';

function emailAlreadyRegistered(): AppException {
  return AppException.Conflict(
    ErrorCode.EMAIL_ALREADY_REGISTERED,
    EMAIL_ALREADY_REGISTERED,
  );
}

// The one answer to a sign-up with a username a Profile has, in any case,
// and to one that lost the race for it.
function usernameTaken(): AppException {
  return AppException.Conflict(
    ErrorCode.USERNAME_TAKEN,
    'Username already taken',
  );
}

// A bcrypt hash bcrypt can read: its version, a cost it accepts, and the
// salt and hash (53 characters of its own base64).
const BCRYPT_HASH = /^\$2[aby]\$(0[4-9]|[12]\d|3[01])\$[./A-Za-z0-9]{53}$/;

// The one answer to a password reset request, whether the email has an
// account or not.
export const PASSWORD_RESET_REQUESTED =
  'If an account exists, a reset email has been sent';

// A renewal whose answer never arrived (the connection dropped, the app was
// closed) leaves the person holding the refresh token it replaced. For this
// long after that renewal, and only while no token issued in its place was
// used, sending the replaced token again, once or more, is taken as that
// retry, not as a stolen token.
export const REFRESH_RETRY_GRACE_MS = 30_000;

// The id the app gives each renewal, a random one it keeps until it has the
// answer. Only the app knows it: a replaced token that comes with the id of
// the renewal that replaced it is that renewal, whenever it arrives.
export const RENEWAL_ID_HEADER = 'x-renewal-id';
const RENEWAL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// How long a passkey is a recent one (30 days), which a password reset may
// remove although two-step verification is on. The page of the reset says it.
const RECENT_PASSKEY_MS = 30 * 24 * 60 * 60 * 1000;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JwtService) private readonly jwtService: JwtService,
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(EmailService) private readonly emailService: EmailService,
    @InjectQueue('users-processing') private readonly usersQueue: Queue,
    @Inject(SystemSettingsService)
    private readonly systemSettings: SystemSettingsService,
    @Inject(TurnstileService) private readonly turnstile: TurnstileService,
    @Inject(DeviceSignalService)
    private readonly deviceSignals: DeviceSignalService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    @Inject(CryptoService) private readonly cryptoService: CryptoService,
    @Inject(AccountStateService)
    private readonly accountStateService: AccountStateService,
    @Inject(PasswordChangeLimit)
    private readonly passwordChangeLimit: PasswordChangeLimit,
    @Inject(WaitlistService) private readonly waitlist: WaitlistService,
    @Inject(TwoFactorTries) private readonly twoFactorTries: TwoFactorTries,
    @Inject(SignInNotices) private readonly notices: SignInNotices,
  ) {}

  // Whether an account can be created now. While it cannot, the app offers
  // the waitlist instead.
  isRegistrationOpen(): Promise<boolean> {
    return this.systemSettings.isEnabled(SYSTEM_SETTING_KEYS.REGISTRATION_OPEN);
  }

  // Whether this address may create its account while sign-ups are closed: the
  // people of the Waitlist come in first, each with the link sent to them and
  // no other address.
  private async isInvited(dto: RegisterDto): Promise<boolean> {
    if (!dto.invitationToken) return false;
    const invited = await this.waitlist.invitedEmail(dto.invitationToken);
    return !!invited && normalizeEmail(invited) === normalizeEmail(dto.email);
  }

  // Register a new user with email, username, and password.
  // Creates a user record with an Argon2-hashed password, sends a verification email,
  // And returns JWT tokens for immediate session initialization.
  // Param dto: Registration data (email, username, password, optional fullName)
  // Returns Access and refresh token pair
  // Throws ConflictException if email or username already exists
  async register(
    dto: RegisterDto,
    meta: AbuseRequestMeta = {},
  ): Promise<{ accessToken: string; refreshToken: string }> {
    // A Profile's page is circlesfera.com/<username>: nobody signs up with
    // the name of an address of the site.
    if (isReservedUsername(dto.username)) {
      throw AppException.BadRequest(
        ErrorCode.USERNAME_RESERVED,
        'This username is reserved',
      );
    }

    await this.turnstile.assertValid(
      dto.captchaToken,
      meta.ip,
      meta.turnstileBypassToken,
    );
    if (!(await this.isRegistrationOpen()) && !(await this.isInvited(dto))) {
      throw new BadRequestException(ApiErrorCode.REGISTRATION_CLOSED);
    }

    const given = new Date(dto.dateOfBirth);
    if (Number.isNaN(given.getTime())) {
      throw AppException.BadRequest(
        ErrorCode.INVALID_INPUT,
        'Invalid date of birth',
      );
    }
    // A date of birth is a day: kept at midnight UTC, as the sign-up form
    // sends it, so an API client's time of day never moves an age by a day.
    const dateOfBirth = new Date(
      Date.UTC(given.getUTCFullYear(), given.getUTCMonth(), given.getUTCDate()),
    );
    const minimumDob = new Date();
    minimumDob.setFullYear(minimumDob.getFullYear() - SIGN_UP_MIN_AGE);
    minimumDob.setHours(0, 0, 0, 0);
    if (dateOfBirth > minimumDob) {
      throw AppException.BadRequest(
        ErrorCode.SIGN_UP_UNDER_AGE,
        `You must be at least ${SIGN_UP_MIN_AGE} years old to register`,
        { minAge: SIGN_UP_MIN_AGE },
      );
    }

    // The email is stored in its one form: trimmed, in lower case.
    const email = normalizeEmail(dto.email);

    // Check if user already exists
    // An email is taken when an account or any sign-in holds it, in any case:
    // a Profile may sign in with an email of its own, and rows saved before
    // emails had one form keep their capitals.
    const [existingUser, existingSignIn] = await Promise.all([
      this.prisma.user.findFirst({
        where: emailEquals(email),
        select: { id: true },
      }),
      this.prisma.signIn.findFirst({
        where: emailEquals(email),
        select: { id: true },
      }),
    ]);

    if (existingUser || existingSignIn) {
      throw emailAlreadyRegistered();
    }

    // Check if username is taken, whatever its case
    const existingProfile = await this.prisma.profile.findFirst({
      where: usernameEquals(dto.username),
    });

    if (existingProfile) {
      throw usernameTaken();
    }

    // Hash password
    assertNotLeakedPassword(dto.password);
    const hashedPassword = await hashPassword(dto.password);

    const link = newConfirmationLink();

    // The account, its sign-in (which holds the credentials) and its first
    // Profile, signing in with that sign-in, are created together. Another
    // sign-up that took the same email a moment before makes a write hit
    // the email's unique index: answered as the check above answers.
    const signUp = this.prisma.$transaction(async (tx) => {
      // There is one /ana, whatever the case: a new Profile or a rename to
      // the same name at the same moment waits its turn, and the name is
      // checked again under the lock.
      await lockUsername(tx, dto.username);
      if (
        await tx.profile.findFirst({
          where: usernameEquals(dto.username),
          select: { id: true },
        })
      ) {
        throw usernameTaken();
      }
      const account = await tx.user.create({
        data: {
          email,
          dateOfBirth,
          locale: toSupportedLocale(dto.locale),
          // The texts accepted at sign-up are the ones the app showed: the
          // notice of a change is not shown for them. An app that does not
          // say which it showed records none, and is told when updated.
          legalNoticeSeenVersion: dto.legalNotice ?? null,
          // The newsletter is on unless the person said no at sign-up.
          ...(dto.newsletter === false && {
            settings: { create: { newsletter: false } },
          }),
        },
      });
      const signIn = await tx.signIn.create({
        data: {
          userId: account.id,
          email,
          password: hashedPassword,
          ...link,
        },
        select: { id: true },
      });
      // The database refuses the name too, in any case: a writer
      // that skipped the lock and took it since gets the same answer.
      const profile = await tx.profile
        .create({
          data: {
            userId: account.id,
            signInId: signIn.id,
            username: dto.username,
            fullName: dto.fullName || null,
          },
        })
        .catch((error: unknown) => {
          if (isUsernameTaken(error)) {
            throw usernameTaken();
          }
          throw error;
        });
      return { ...account, profiles: [profile] };
    });
    const user = await signUp.catch((error: unknown) => {
      throw isEmailTaken(error) ? emailAlreadyRegistered() : error;
    });

    // Send verification email
    await this.emailService.sendVerificationEmail(
      user.email,
      link.verificationToken,
    );

    await this.deviceSignals.recordSignup(user.id, {
      ...meta,
      visitorId: dto.visitorId,
    });

    // Generate tokens
    return this.generateTokens(
      user.id,
      user.email,
      meta.userAgent || undefined,
      meta.ip || undefined,
      undefined,
      user.profiles?.[0]?.id,
    );
  }

  // Verify a user's email address using a one-time token.
  // Param dto: Contains the verification token from the email link
  // Returns Success message
  // Throws BadRequestException if token is invalid or expired
  async verifyEmail(dto: VerifyEmailDto) {
    // The token is looked for, and the verification written, on the sign-in.
    const signIn = await this.prisma.signIn.findUnique({
      where: { verificationToken: dto.token },
      select: {
        id: true,
        userId: true,
        email: true,
        verificationTokenExpires: true,
      },
    });

    if (
      !signIn?.verificationTokenExpires ||
      signIn.verificationTokenExpires < new Date()
    ) {
      throw AppException.BadRequest(
        ErrorCode.VERIFICATION_LINK_INVALID,
        'Invalid or expired verification token',
      );
    }
    // The person has the account they were waiting for: their email leaves
    // the Waitlist. Only now, since a sign-up alone does not show that the
    // address is theirs.
    await this.prisma.$transaction(async (tx) => {
      await tx.signIn.update({
        where: { id: signIn.id },
        data: {
          emailVerified: new Date(),
          verificationToken: null,
          verificationTokenExpires: null,
        },
      });
      await tx.waitlist.deleteMany({ where: emailEquals(signIn.email) });
    });

    // Every Profile that signs in with it now shows its email confirmed.
    await forgetCachedProfilesOf(this.prisma, this.cacheManager, {
      signInId: signIn.id,
    });

    return { message: 'Email verified successfully' };
  }

  async resendVerification(
    userId: string,
    signInId?: string,
  ): Promise<{ message: string; sent: boolean }> {
    // The sign-in of the session; the first of the account for a session
    // that names none.
    const user = await this.prisma.signIn.findFirst({
      where: sessionSignInWhere({ userId, signInId }),
      orderBy: FIRST_SIGN_IN_ORDER,
      select: { id: true, email: true, emailVerified: true },
    });
    if (!user) {
      throw new BadRequestException('User not found');
    }
    if (user.emailVerified) {
      return { message: 'Email already verified', sent: false };
    }
    const link = newConfirmationLink();
    await this.prisma.signIn.update({
      where: { id: user.id },
      data: link,
    });
    // Whoever asks for another waits for it: they are told when it could not
    // go out, and ask again.
    try {
      await this.emailService.failingWhenUnqueued(() =>
        this.emailService.sendVerificationEmail(
          user.email,
          link.verificationToken,
        ),
      );
    } catch {
      throw new ServiceUnavailableException('The email could not be sent');
    }
    return { message: 'Verification email sent', sent: true };
  }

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
    const { isPasswordValid, isLegacyHash } = await this.checkStoredPassword(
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

    if (!user.isActive) {
      if (user.scheduledDeletionAt && user.scheduledDeletionAt > new Date()) {
        // Auto-restore account if logged in during GDPR grace period
        await this.prisma.user.update({
          where: { id: user.id },
          data: {
            isActive: true,
            deletedAt: null,
            scheduledDeletionAt: null,
          },
        });
        // Its Profiles show the account active again.
        await forgetCachedProfilesOf(this.prisma, this.cacheManager, {
          userId: user.id,
        });

        // Cancel the scheduled hard delete job safely
        try {
          if (this.usersQueue) {
            const job = await this.usersQueue.getJob(`delete-${user.id}`);
            if (job) {
              await job.remove();
            }
          }
        } catch (_err) {
          // Ignore queue connection issues during login restore
        }
      } else if (user.isRootBanned) {
        throw new UnauthorizedException({
          message: ApiErrorCode.ACCOUNT_BANNED,
          // Extra fields go under details: the global exception filter only
          // forwards message, errorCode and details to the client.
          details: {
            reason: user.rootBanReason,
          },
        });
      } else if (user.deactivatedAt) {
        // Self-deactivated accounts come back on login. Moderation never
        // sets deactivatedAt, so staff deactivations still fall through to
        // the banned response below.
        await this.prisma.user.update({
          where: { id: user.id },
          data: { isActive: true, deactivatedAt: null },
        });
        // Its Profiles show the account active again.
        await forgetCachedProfilesOf(this.prisma, this.cacheManager, {
          userId: user.id,
        });
      } else {
        const secret = this.configService.getOrThrow<string>('JWT_SECRET');
        const appealToken = this.jwtService.sign(
          { sub: user.id, isAppealToken: true },
          { expiresIn: '15m', secret },
        );
        throw new UnauthorizedException({
          message: ApiErrorCode.ACCOUNT_BANNED,
          // Extra fields go under details: the global exception filter only
          // forwards message, errorCode and details to the client.
          details: {
            appealToken,
            reason: user.rootBanReason || undefined,
          },
        });
      }
    } else if (user.isRootBanned) {
      const secret = this.configService.getOrThrow<string>('JWT_SECRET');
      const appealToken = this.jwtService.sign(
        { sub: user.id, isAppealToken: true },
        { expiresIn: '15m', secret },
      );
      throw new UnauthorizedException({
        message: ApiErrorCode.ACCOUNT_BANNED,
        // Extra fields go under details: the global exception filter only
        // forwards message, errorCode and details to the client.
        details: {
          reason: user.rootBanReason,
          appealToken,
        },
      });
    }

    // Profile-level bans and suspensions: sign in with a usable Profile,
    // among those this sign-in serves.
    const loginProfile = await this.resolveLoginProfileOrThrow(
      user.id,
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

    const isNewDevice = await this.deviceSignals.recordLogin(user.id, {
      ...meta,
      visitorId: dto.visitorId,
    });

    const tokens = await this.generateTokens(
      user.id,
      user.email,
      meta.userAgent || undefined,
      meta.ip || undefined,
      undefined,
      loginProfile?.id,
      signIn.id,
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

  // Whether a password is the one behind a sign-in's stored hash. Signing in
  // and changing the password both check it here, so both accept the same
  // formats at the same cost. argon2 is the format of today; a bcrypt hash
  // is from before (legacy) and is stored again as argon2 once its password
  // is proven. Any other format, and a hash that cannot be read, is a no
  // after as long as a real check takes, so the time does not tell such a
  // sign-in from a wrong password.
  private async checkStoredPassword(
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

    // What brings the account back, written with the session it is opened
    // with: one that is refused leaves the account as it was.
    let comesBack: Prisma.UserUpdateInput | null = null;
    if (!user.isActive) {
      if (user.scheduledDeletionAt && user.scheduledDeletionAt > new Date()) {
        // Signing in while the deletion waits calls it off.
        comesBack = {
          isActive: true,
          deletedAt: null,
          scheduledDeletionAt: null,
        };
      } else if (user.isRootBanned) {
        throw new UnauthorizedException({
          message: ApiErrorCode.ACCOUNT_BANNED,
          // Extra fields go under details: the global exception filter only
          // forwards message, errorCode and details to the client.
          details: {
            reason: user.rootBanReason,
          },
        });
      } else if (user.deactivatedAt) {
        // Self-deactivated accounts come back on login. Moderation never
        // sets deactivatedAt, so staff deactivations still fall through to
        // the banned response below.
        comesBack = { isActive: true, deactivatedAt: null };
      } else {
        const secret = this.configService.getOrThrow<string>('JWT_SECRET');
        const appealToken = this.jwtService.sign(
          { sub: user.id, isAppealToken: true },
          { expiresIn: '15m', secret },
        );
        throw new UnauthorizedException({
          message: ApiErrorCode.ACCOUNT_BANNED,
          // Extra fields go under details: the global exception filter only
          // forwards message, errorCode and details to the client.
          details: {
            appealToken,
            reason: user.rootBanReason || undefined,
          },
        });
      }
    } else if (user.isRootBanned) {
      const secret = this.configService.getOrThrow<string>('JWT_SECRET');
      const appealToken = this.jwtService.sign(
        { sub: user.id, isAppealToken: true },
        { expiresIn: '15m', secret },
      );
      throw new UnauthorizedException({
        message: ApiErrorCode.ACCOUNT_BANNED,
        // Extra fields go under details: the global exception filter only
        // forwards message, errorCode and details to the client.
        details: {
          reason: user.rootBanReason,
          appealToken,
        },
      });
    }

    const loginProfile = await this.resolveLoginProfileOrThrow(
      user.id,
      signInId,
    );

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
    const openSession = async (db: Prisma.TransactionClient) => {
      if (comesBack) {
        await db.user.update({ where: { id: user.id }, data: comesBack });
      }
      return this.generateTokens(
        user.id,
        user.email,
        meta.userAgent || undefined,
        meta.ip || undefined,
        undefined,
        loginProfile?.id,
        signInId,
        db,
      );
    };
    // Whatever removes every passkey of a sign-in holds it and closes its
    // sessions: this one is opened wholly before that, and closed by it, or
    // finds that its passkey is gone.
    const tokens = await this.prisma.$transaction(async (tx) => {
      if (signInId && passkeyId) {
        await tx.$queryRaw`SELECT id FROM sign_ins WHERE id = ${signInId} FOR SHARE`;
        if (!(await tx.passkey.count({ where: { id: passkeyId, signInId } }))) {
          throw new UnauthorizedException('Invalid credentials');
        }
      }
      return openSession(tx);
    });
    if (comesBack) await this.afterComingBack(user.id);
    if (isNewDevice && signIn) {
      await this.notices.tellNewDevice(signIn, user.locale, meta.userAgent);
    }
    return tokens;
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

  // Rotate a refresh token: validates the old one, deletes it, and issues a new pair.
  // Param dto: Contains the current refresh token
  // Computes a SHA-256 cryptographic digest of a refresh token for storage at rest.
  private hashRefreshToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  // Whether a revoked refresh token was revoked recently enough to be the
  // retry of the renewal that revoked it. Only a token stored with
  // its own family qualifies.
  private withinRetryWindow(token: {
    familyId: string | null;
    revokedAt: Date | null;
  }): token is { familyId: string; revokedAt: Date } {
    return (
      Boolean(token.familyId) &&
      token.revokedAt instanceof Date &&
      Date.now() - token.revokedAt.getTime() <= REFRESH_RETRY_GRACE_MS
    );
  }

  // Whether a revoked refresh token comes with the id of the renewal that
  // revoked it. Only a token stored with its own family qualifies.
  private isSameRenewal<
    T extends {
      familyId: string | null;
      revokedAt: Date | null;
      renewalId: string | null;
    },
  >(
    token: T,
    renewalId: string | null,
  ): token is T & { familyId: string; revokedAt: Date } {
    return (
      renewalId !== null &&
      Boolean(token.familyId) &&
      token.revokedAt instanceof Date &&
      token.renewalId === renewalId
    );
  }

  // Whether nothing happened in the session since the renewal that revoked
  // this token: no later renewal in its family, and no live token but those
  // issued in its place. Read inside the transaction that locks the family's
  // live tokens.
  private async isLastRotation(
    db: Pick<PrismaService, 'refreshToken'>,
    userId: string,
    token: { id: string; familyId: string; revokedAt: Date },
  ): Promise<boolean> {
    const { familyId, revokedAt } = token;
    const [renewedSince, live] = await Promise.all([
      db.refreshToken.count({
        where: {
          userId,
          familyId,
          isRevoked: true,
          revokedAt: { gt: revokedAt },
        },
      }),
      db.refreshToken.findMany({
        where: { userId, familyId, isRevoked: false },
        select: { replacesId: true },
      }),
    ]);
    if (renewedSince > 0) return false;
    // One token alone that does not say what it replaced was issued before
    // that was kept: it is the one that renewal issued.
    if (live.length === 1 && live[0].replacesId === null) return true;
    return live.every(({ replacesId }) => replacesId === token.id);
  }

  // A revoked refresh token that is not a retry: taken as stolen, its whole
  // family (the session, on every device) is ended (RFC 6819). The caller
  // refuses the renewal.
  private async endFamilyForReuse(
    db: Pick<PrismaService, 'refreshToken'>,
    token: { id: string; userId: string; familyId: string | null },
    payloadFamilyId: string | undefined,
  ): Promise<void> {
    const familyToRevoke = token.familyId || payloadFamilyId;
    if (familyToRevoke) {
      await db.refreshToken.deleteMany({
        where: { userId: token.userId, familyId: familyToRevoke },
      });
    } else {
      await db.refreshToken.delete({ where: { id: token.id } });
    }
    this.logger.warn(
      `Security alert: Refresh token replay attack detected for user ${token.userId}, family ${familyToRevoke || 'unknown'}`,
    );
  }

  // Returns New access and refresh token pair
  // Throws UnauthorizedException if token is invalid, expired, revoked, or reused
  async refreshToken(
    dto: RefreshTokenDto,
    meta: AbuseRequestMeta = {},
    sentRenewalId?: string,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    if (!dto.refreshToken) {
      throw new UnauthorizedException('Refresh token required');
    }
    const refreshToken = dto.refreshToken;
    const renewalId =
      sentRenewalId && RENEWAL_ID.test(sentRenewalId)
        ? this.hashRefreshToken(sentRenewalId)
        : null;

    let payload: {
      sub: string;
      email: string;
      profileId?: string;
      signInId?: string;
      familyId?: string;
      jti?: string;
    };
    try {
      // Verify refresh token signature & expiration
      payload = this.jwtService.verify<{
        sub: string;
        email: string;
        profileId?: string;
        signInId?: string;
        familyId?: string;
        jti?: string;
      }>(refreshToken, {
        secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
      });
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const hashedToken = this.hashRefreshToken(refreshToken);

    // Check if refresh token exists in database (check by hash first, fallback to raw for legacy tokens)
    let storedToken = await this.prisma.refreshToken.findUnique({
      where: { token: hashedToken },
    });

    if (!storedToken) {
      storedToken = await this.prisma.refreshToken.findUnique({
        where: { token: refreshToken },
      });
    }

    if (!storedToken || storedToken.userId !== payload.sub) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    // Token family reuse / replay attack detection (RFC 6819). A revoked
    // token can only be the retry of a renewal whose answer never arrived,
    // within a short window or told by its id, decided below with the family
    // locked.
    if (
      storedToken.isRevoked &&
      !this.withinRetryWindow(storedToken) &&
      !this.isSameRenewal(storedToken, renewalId)
    ) {
      await this.endFamilyForReuse(this.prisma, storedToken, payload.familyId);
      throw new UnauthorizedException('Refresh token reuse detected');
    }

    // Check if token is expired
    if (storedToken.expiresAt < new Date()) {
      await this.prisma.refreshToken.delete({
        where: { id: storedToken.id },
      });
      throw new UnauthorizedException('Refresh token expired');
    }

    // Assert user and profile operational standing before issuing new tokens.
    // The session may act as a Profile the person works on as a team member.
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
    });
    const { profile } = user
      ? await resolveSessionProfile(this.prisma, user.id, payload.profileId)
      : { profile: undefined };
    try {
      this.accountStateService.assertOperational(user, profile);
    } catch (error) {
      await this.prisma.refreshToken.delete({
        where: { id: storedToken.id },
      });
      throw error;
    }

    // The session keeps the sign-in that opened it: the stored token says
    // which. A token that names another one is not this session's.
    if (
      payload.signInId &&
      storedToken.signInId &&
      payload.signInId !== storedToken.signInId
    ) {
      await this.prisma.refreshToken.delete({
        where: { id: storedToken.id },
      });
      throw new UnauthorizedException('Invalid refresh token');
    }
    const sessionSignInId =
      storedToken.signInId ?? payload.signInId ?? undefined;

    // Legitimate rotation: mark current token as revoked and issue a new token within the same family
    const currentFamilyId: string =
      storedToken.familyId || payload.familyId || randomUUID();

    // Renewals of one session run one at a time: with the token sent and the
    // live tokens of its family locked, it is read again, revoked, and the new
    // token written, so the next renewal of the session sees all of it.
    type Renewal =
      | { outcome: 'closed' | 'reused' | 'late' }
      | {
          outcome: 'renewed' | 'retried';
          tokens: { accessToken: string; refreshToken: string };
        };
    // Run again if PostgreSQL ends it to break a deadlock with a sign-out.
    const renewal = await retryOnDeadlock(() =>
      this.prisma.$transaction(async (tx): Promise<Renewal> => {
        await tx.$queryRaw`SELECT id FROM refresh_tokens WHERE id = ${storedToken.id} OR ("familyId" = ${storedToken.familyId} AND "isRevoked" = false) ORDER BY id FOR UPDATE`;
        // Locked again with a new snapshot: a renewal this one waited for may
        // have written a token the first lock could not see.
        if (storedToken.familyId) {
          await tx.$queryRaw`SELECT id FROM refresh_tokens WHERE "familyId" = ${storedToken.familyId} AND "isRevoked" = false ORDER BY id FOR UPDATE`;
        }
        const current = await tx.refreshToken.findUnique({
          where: { id: storedToken.id },
        });
        // The session was closed meanwhile (sign-out, password change, ban).
        if (!current) return { outcome: 'closed' };

        const revoked = { isRevoked: true, revokedAt: new Date() };
        let outcome: 'renewed' | 'retried' = 'renewed';
        if (!current.isRevoked) {
          await tx.refreshToken.update({
            where: { id: current.id },
            data: { ...revoked, renewalId },
          });
          // The person holds this one: any other of the session, whose answer
          // was lost or left behind by a change of Profile, is good for
          // nothing but a theft.
          if (current.familyId) {
            await tx.refreshToken.updateMany({
              where: {
                userId: current.userId,
                familyId: current.familyId,
                isRevoked: false,
              },
              data: revoked,
            });
          }
        } else if (
          // Revoked: by a renewal whose answer never arrived, or by another
          // renewal with the same token just before this one.
          (this.withinRetryWindow(current) ||
            this.isSameRenewal(current, renewalId)) &&
          (await this.isLastRotation(tx, current.userId, current))
        ) {
          // Another is issued beside those of before, as any of the answers
          // may be the one that arrives, in whatever order. The first token
          // used withdraws the rest.
          await tx.refreshToken.updateMany({
            where: {
              userId: current.userId,
              familyId: currentFamilyId,
              replacesId: null,
              isRevoked: false,
            },
            data: { replacesId: current.id },
          });
          outcome = 'retried';
        } else if (this.isSameRenewal(current, renewalId)) {
          // It was given up on and repeated, and the session went on with the
          // other answer: refused as out of date, not as a session that is
          // over, and the session stays as it is.
          return { outcome: 'late' };
        } else {
          await this.endFamilyForReuse(tx, current, payload.familyId);
          return { outcome: 'reused' };
        }

        const tokens = await this.generateTokens(
          payload.sub,
          payload.email,
          meta.userAgent || undefined,
          meta.ip || undefined,
          currentFamilyId,
          profile?.id,
          sessionSignInId,
          tx,
          current.id,
        );
        return { outcome, tokens };
      }),
    );

    if (renewal.outcome === 'late') {
      throw new ConflictException('The session was already renewed');
    }
    if (!('tokens' in renewal)) {
      throw new UnauthorizedException(
        renewal.outcome === 'closed'
          ? 'Invalid refresh token'
          : 'Refresh token reuse detected',
      );
    }
    if (renewal.outcome === 'retried') {
      this.logger.log(
        `Refresh retried after a lost answer for user ${storedToken.userId}, family ${currentFamilyId}`,
      );
    }
    return renewal.tokens;
  }

  // The same session, on another Profile. It takes the refresh token the
  // person holds, not only their access: one replaced or withdrawn is
  // refused, and its renewal decides whether it was stolen. The token sent
  // stays live beside the new one, as this answer may be lost; the first of
  // the two to be used withdraws the other.
  async switchSessionProfile(
    session: {
      userId: string;
      email: string;
      sessionId?: string;
      signInId?: string;
    },
    refreshToken: string,
    profileId: string,
    meta: AbuseRequestMeta = {},
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const { userId, email, sessionId, signInId } = session;
    const sent =
      sessionId && refreshToken
        ? await this.prisma.refreshToken.findFirst({
            where: {
              userId,
              familyId: sessionId,
              token: this.hashRefreshToken(refreshToken),
            },
            select: { id: true },
          })
        : null;
    return retryOnDeadlock(() =>
      this.prisma.$transaction(async (tx) => {
        const held = { id: sent?.id ?? '', isRevoked: false };
        // Waits for a renewal of the session, which may withdraw it.
        await tx.$queryRaw`SELECT id FROM refresh_tokens WHERE id = ${held.id} FOR UPDATE`;
        const isHeld = await tx.refreshToken.count({
          where: { ...held, expiresAt: { gt: new Date() } },
        });
        if (!isHeld) {
          throw new UnauthorizedException('The session must be renewed first');
        }
        return this.generateTokens(
          userId,
          email,
          meta.userAgent || undefined,
          meta.ip || undefined,
          sessionId,
          profileId,
          // Switching asks for no password: the session keeps its sign-in.
          signInId,
          tx,
        );
      }),
    );
  }

  // Invalidate a specific refresh token (or its entire session family) for the given user.
  // Param userId: The authenticated user's ID
  // Param refreshToken: The refresh token to revoke
  async logout(userId: string, refreshToken: string): Promise<void> {
    const hashedToken = this.hashRefreshToken(refreshToken);
    const stored = await this.prisma.refreshToken.findFirst({
      where: {
        userId,
        OR: [{ token: hashedToken }, { token: refreshToken }],
      },
    });

    if (stored?.familyId) {
      await deleteRefreshTokens(this.prisma, {
        userId,
        familyId: stored.familyId,
      });
    } else {
      await deleteRefreshTokens(this.prisma, {
        userId,
        OR: [{ token: hashedToken }, { token: refreshToken }],
      });
    }
  }

  // Get all active sessions for a user.
  async getUserSessions(userId: string, currentSessionId?: string) {
    const tokens = await this.prisma.refreshToken.findMany({
      where: {
        userId,
        isRevoked: false,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        familyId: true,
        userAgent: true,
        ipAddress: true,
        createdAt: true,
        expiresAt: true,
      },
    });

    // One row per session: a session that changed Profile holds more than
    // one live token, and the newest stands for it.
    const seen = new Set<string>();
    const sessions = tokens
      .filter((token) => {
        if (!token.familyId) return true;
        if (seen.has(token.familyId)) return false;
        seen.add(token.familyId);
        return true;
      })
      .map(({ familyId, ...session }) => ({
        ...session,
        isCurrent: !!currentSessionId && familyId === currentSessionId,
      }));

    // The session that asks comes first, the rest newest first.
    return [
      ...sessions.filter((session) => session.isCurrent),
      ...sessions.filter((session) => !session.isCurrent),
    ];
  }

  // Revoke a specific session by ID for a user.
  async revokeSession(userId: string, sessionId: string) {
    const session = await this.prisma.refreshToken.findFirst({
      where: { id: sessionId, userId },
    });
    if (session?.familyId) {
      await deleteRefreshTokens(this.prisma, {
        familyId: session.familyId,
        userId,
      });
    } else {
      await deleteRefreshTokens(this.prisma, { id: sessionId, userId });
    }
    return { success: true };
  }

  // Close every session of the account but the one that asks. A request
  // that does not say which session it belongs to closes nothing: closing
  // all of them would sign out the device that asked. Neither does one
  // whose session is already closed: its access token outlives it for a
  // few minutes, and must not be enough to close everyone else's.
  async revokeOtherSessions(userId: string, currentSessionId?: string) {
    if (!currentSessionId) throw sessionNotKnown();
    await assertSessionOpen(this.prisma, {
      userId,
      sessionId: currentSessionId,
    });
    await deleteRefreshTokens(this.prisma, {
      userId,
      OR: [{ familyId: null }, { familyId: { not: currentSessionId } }],
    });
    return { success: true };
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

  // Generate a new access/refresh token pair and persist the refresh token in the database.
  // Access tokens expire in 15 minutes; refresh tokens expire in 7 days.
  // Refresh tokens are cryptographically hashed with SHA-256 before persistence.
  // Param userId: User ID to encode in the JWT payload
  // Param email: User email to encode in the JWT payload
  // Param userAgent: Optional client browser/device User-Agent string
  // Param ipAddress: Optional client IP address
  // Param familyId: Optional token family identifier for session rotation lineage
  // Param profileId: Optional active profile identifier bound to the session
  // Param signInId: Optional sign-in that opens the session; the first of the account when absent
  // Returns Signed access and refresh token pair
  public async generateTokens(
    userId: string,
    email: string,
    userAgent?: string,
    ipAddress?: string,
    familyId?: string,
    profileId?: string,
    signInId?: string,
    // A renewal writes the new token inside the transaction that locks the
    // session's tokens.
    db: Pick<PrismaService, 'signIn' | 'refreshToken'> = this.prisma,
    // The stored token a renewal took to issue this one.
    replacesId: string | null = null,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    // The sign-in that opens the session, inside this account: the one
    // named, or the first of the account when none is. A sign-in of another
    // account, or none at all, opens no session.
    const sessionSignIn = await db.signIn.findFirst({
      where: { userId, ...(signInId && { id: signInId }) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    if (!sessionSignIn) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const tokenFamilyId = familyId || randomUUID();
    const payload = {
      sub: userId,
      email,
      ...(profileId ? { profileId } : {}),
      signInId: sessionSignIn.id,
      jti: randomUUID(),
      familyId: tokenFamilyId,
    };

    const accessToken = this.jwtService.sign(
      {
        sub: userId,
        email,
        ...(profileId ? { profileId } : {}),
        signInId: sessionSignIn.id,
        // The session the request belongs to, the same through every
        // renewal.
        sessionId: tokenFamilyId,
        jti: randomUUID(),
      },
      {
        secret: this.configService.getOrThrow<string>('JWT_SECRET'),
        expiresIn: '15m',
      },
    );

    const refreshToken = this.jwtService.sign(payload, {
      secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
      expiresIn: '7d',
    });

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7); // 7 days

    const hashedToken = this.hashRefreshToken(refreshToken);

    try {
      await db.refreshToken.create({
        data: {
          token: hashedToken,
          userId,
          signInId: sessionSignIn.id,
          familyId: tokenFamilyId,
          replacesId,
          isRevoked: false,
          userAgent: userAgent || null,
          ipAddress: ipAddress || null,
          expiresAt,
        },
      });
    } catch (err) {
      // A failed write ends a transaction: nothing more can run in it.
      if (db !== this.prisma) throw err;
      // Fallback: If familyId, userAgent or ipAddress columns are missing in legacy DB schemas before migration runs
      await this.prisma.refreshToken.create({
        data: {
          token: hashedToken,
          userId,
          expiresAt,
        },
      });
    }

    return { accessToken, refreshToken };
  }
}
