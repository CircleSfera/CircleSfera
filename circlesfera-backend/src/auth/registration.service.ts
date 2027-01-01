import {
  ApiErrorCode,
  ErrorCode,
  isReservedUsername,
  SIGN_UP_MIN_AGE,
} from '@circlesfera/shared';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  BadRequestException,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { type Cache } from 'cache-manager';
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
import { isEmailTaken, normalizeEmail } from '../common/utils/email.util.js';
import {
  emailEquals,
  usernameEquals,
} from '../common/utils/like-filter.util.js';
import { AccountEmailsService } from '../email/account-emails.service.js';
import { EmailDeliveryService } from '../email/email-delivery.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { forgetCachedProfilesOf } from '../profiles/profile-cache.js';
import { isUsernameTaken, lockUsername } from '../profiles/username-lock.js';
import { SYSTEM_SETTING_KEYS } from '../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { WaitlistService } from '../waitlist/waitlist.service.js';
import { AuthSessionsService } from './auth-sessions.service.js';
import { newConfirmationLink } from './confirmation-link.js';
import { type RegisterDto, type VerifyEmailDto } from './dto/index.js';
import { assertNotLeakedPassword } from './leaked-passwords/leaked-password.js';
import { hashPassword } from './password.util.js';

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

// How an account is made: whether sign-ups are open, the sign-up itself and the
// email that is confirmed.
@Injectable()
export class RegistrationService {
  constructor(
    @Inject(AuthSessionsService) private readonly sessions: AuthSessionsService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AccountEmailsService)
    private readonly emailService: AccountEmailsService,
    @Inject(EmailDeliveryService)
    private readonly delivery: EmailDeliveryService,
    @Inject(SystemSettingsService)
    private readonly systemSettings: SystemSettingsService,
    @Inject(TurnstileService) private readonly turnstile: TurnstileService,
    @Inject(DeviceSignalService)
    private readonly deviceSignals: DeviceSignalService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    @Inject(WaitlistService) private readonly waitlist: WaitlistService,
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
    return this.sessions.generateTokens(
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
      await this.delivery.failingWhenUnqueued(() =>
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
}
