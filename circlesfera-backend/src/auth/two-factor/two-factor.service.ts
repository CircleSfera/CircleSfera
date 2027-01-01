import { ErrorCode } from '@circlesfera/shared';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Locale, Prisma } from '@prisma/client';
import { generateSecret, generateURI } from 'otplib';
import * as qrcode from 'qrcode';
import {
  FIRST_SIGN_IN_ORDER,
  sessionSignInWhere,
} from '../../common/auth/sign-in-lookup.js';
import { toSupportedLocale } from '../../common/constants/locale.constants.js';
import { AppException } from '../../common/errors/app.exception.js';
import { CryptoService } from '../../common/services/crypto.service.js';
import { AccountEmailsService } from '../../email/account-emails.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { lockOpenSession, type SignInSession } from '../open-session.js';
import { SignInNotices } from '../sign-in-notices.js';
import {
  recoveryCodesLeft,
  replaceRecoveryCodes,
  takeRecoveryCodeOnce,
} from './recovery-codes.js';
import { SecondStepResetService } from './second-step-reset.service.js';
import { SWITCHED_OFF, stopResetInSession } from './second-step-reset-rules.js';
import { takeTotpCodeOnce } from './totp-once.js';
import { TwoFactorTries } from './two-factor-tries.js';

interface SignInOfSession {
  id: string;
  email: string;
  isTwoFactorEnabled: boolean;
  twoFactorSecret: string | null;
  user: { locale: Locale };
}

@Injectable()
export class TwoFactorService {
  private readonly logger = new Logger(TwoFactorService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(CryptoService) private readonly cryptoService: CryptoService,
    @Inject(AccountEmailsService)
    private readonly emailService: AccountEmailsService,
    @Inject(TwoFactorTries) private readonly tries: TwoFactorTries,
    @Inject(SecondStepResetService)
    private readonly resets: SecondStepResetService,
    @Inject(SignInNotices) private readonly notices: SignInNotices,
  ) {}

  // The sign-in of the session: the one it names, or the first of the
  // account for a session that names none. The second step belongs to it.
  private async signInOf(user: {
    id: string;
    signInId?: string;
  }): Promise<SignInOfSession | null> {
    return this.prisma.signIn.findFirst({
      where: sessionSignInWhere({ userId: user.id, signInId: user.signInId }),
      orderBy: FIRST_SIGN_IN_ORDER,
      select: {
        id: true,
        email: true,
        isTwoFactorEnabled: true,
        twoFactorSecret: true,
        user: { select: { locale: true } },
      },
    });
  }

  // Whether the sign-in of the session has its second step on, and how many
  // recovery codes it has left. Never a code: they are read once, when made.
  // And whether it is about to be taken off, for whoever lost it.
  public async status(userId: string, signInId?: string) {
    const signIn = await this.signInOf({ id: userId, signInId });
    return {
      isTwoFactorEnabled: signIn?.isTwoFactorEnabled ?? false,
      recoveryCodesLeft: signIn
        ? await recoveryCodesLeft(this.prisma, signIn.id)
        : 0,
      reset: signIn && (await this.resets.ofSignIn(signIn.id)),
    };
  }

  // A new secret is made only while the second step is off: the write itself
  // checks it, so a request that arrives while it is being turned on changes
  // nothing either. Nor does one whose session was closed meanwhile, or whose
  // person is no longer proven, which `assertProven` says: it would take the
  // place of a newer one.
  public async generateTwoFactorAuthenticationSecret(
    session: SignInSession,
    email: string,
    assertProven: (tx: Prisma.TransactionClient) => Promise<void>,
  ) {
    const secret = generateSecret();
    const appName = this.configService.get('APP_NAME') || 'CircleSfera';
    const otpauthUrl = generateURI({
      issuer: appName,
      label: email,
      secret,
    });

    const signIn = await this.signInOf({
      id: session.userId,
      signInId: session.signInId,
    });
    if (!signIn) {
      throw new BadRequestException('Sign-in not found');
    }
    const kept = await this.prisma.$transaction(async (tx) => {
      await lockOpenSession(tx, session, signIn.id);
      await assertProven(tx);
      return tx.signIn.updateMany({
        where: { id: signIn.id, isTwoFactorEnabled: false },
        // A step belongs to the secret it was taken with.
        data: {
          twoFactorSecret: this.cryptoService.encrypt(secret),
          twoFactorLastTimeStep: null,
        },
      });
    });
    if (kept.count === 0) throw this.alreadyOn();

    return { secret, otpauthUrl };
  }

  public async generateQrCodeDataURL(otpAuthUrl: string) {
    return qrcode.toDataURL(otpAuthUrl);
  }

  // Turns the second step on with a code of the app, and returns the recovery
  // codes made with it: on without them, a lost phone would close the account.
  // Any left from another time go with it. Only while it is off, which the
  // write itself checks too: codes are replaced in one place only, below. And
  // only for a session that is still open.
  public async turnOnTwoFactorAuthentication(
    session: SignInSession,
    code: string,
  ): Promise<string[]> {
    const signIn = await this.signInOf({
      id: session.userId,
      signInId: session.signInId,
    });
    if (signIn?.isTwoFactorEnabled) throw this.alreadyOn();
    if (signIn && !signIn.twoFactorSecret) throw this.setupEnded();
    const codes = await this.withAppCode(
      signIn,
      code,
      (secret, storedSecret) => ({
        isTwoFactorEnabled: true,
        // A secret kept from before they were encrypted is encrypted now.
        ...(!storedSecret.includes(':') && {
          twoFactorSecret: this.cryptoService.encrypt(secret),
        }),
      }),
      async (tx, id) => {
        await this.resets.stopAsTurnedOn(tx, id);
        return replaceRecoveryCodes(tx, this.cryptoService, id);
      },
      { onlyWhileOff: true, session },
    );
    if (signIn) {
      const { locale } = signIn.user;
      await this.notices.tellChanged(signIn, locale, 'secondStepOn');
    }
    return codes;
  }

  // Makes new recovery codes, given a code of the app: those the sign-in had,
  // used or not, stop working. Only for one that has its second step on.
  public async makeRecoveryCodes(
    userId: string,
    code: string,
    signInId?: string,
  ): Promise<string[]> {
    const signIn = await this.signInOf({ id: userId, signInId });
    if (!signIn?.isTwoFactorEnabled) throw this.codeInvalid();
    const codes = await this.withAppCode(
      signIn,
      code,
      () => ({}),
      (tx, id) => replaceRecoveryCodes(tx, this.cryptoService, id),
    );
    await this.tellCodesWereMade(signIn);
    return codes;
  }

  // Turns the second step off with a code of the app or, for whoever no
  // longer has it, a recovery code. Its recovery codes go with it. Turned off
  // already, from another device, it is as the person asks.
  public async turnOffTwoFactorAuthentication(
    userId: string,
    given: { code?: string; recoveryCode?: string },
    signInId?: string,
  ): Promise<void> {
    const signIn = await this.signInOf({ id: userId, signInId });
    if (signIn && !signIn.isTwoFactorEnabled) return;

    if (given.code) {
      await this.withAppCode(
        signIn,
        given.code,
        () => SWITCHED_OFF,
        (tx, id) => tx.recoveryCode.deleteMany({ where: { signInId: id } }),
      );
      if (signIn) {
        const { locale } = signIn.user;
        await this.notices.tellChanged(signIn, locale, 'secondStepOff');
      }
      return;
    }

    const { recoveryCode } = given;
    if (!signIn || !recoveryCode) throw this.codeInvalid();
    await this.tries.run(signIn.id, () =>
      this.prisma.$transaction(async (tx) => {
        // The sign-in is written before its codes, as everywhere else both
        // are: two of these at once wait for each other, and never cross. A
        // code that is not taken undoes it.
        const { count } = await tx.signIn.updateMany({
          where: { id: signIn.id, isTwoFactorEnabled: true },
          data: SWITCHED_OFF,
        });
        if (
          count === 0 ||
          !(await takeRecoveryCodeOnce(
            tx,
            this.cryptoService,
            signIn.id,
            recoveryCode,
          ))
        ) {
          throw this.codeInvalid();
        }
        await stopResetInSession(tx, signIn.id);
        await tx.recoveryCode.deleteMany({ where: { signInId: signIn.id } });
      }),
    );
    await this.tell(signIn, (email, locale) =>
      this.emailService.sendRecoveryCodeUsedEmail(email, locale, null),
    );
  }

  // Takes a code of the app against the secret of the sign-in, once, and does
  // what it confirms in the same transaction: `change`, in the write that
  // takes it, only while the sign-in still holds that secret; then `after`.
  // No sign-in, no secret or a code that is not taken changes nothing, nor,
  // with `onlyWhileOff`, a second step another request turned on meanwhile,
  // nor, with `session`, one that was closed.
  private async withAppCode<T>(
    signIn: SignInOfSession | null,
    code: string,
    change: (
      secret: string,
      storedSecret: string,
    ) => Prisma.SignInUpdateManyMutationInput,
    after: (tx: Prisma.TransactionClient, signInId: string) => Promise<T>,
    {
      onlyWhileOff = false,
      session,
    }: { onlyWhileOff?: boolean; session?: SignInSession } = {},
  ): Promise<T> {
    const storedSecret = signIn?.twoFactorSecret;
    if (!signIn || !storedSecret) throw this.codeInvalid();
    const secret = this.cryptoService.decrypt(storedSecret);
    return this.tries.run(signIn.id, () =>
      this.prisma.$transaction(async (tx) => {
        if (session) await lockOpenSession(tx, session, signIn.id);
        const taken = await takeTotpCodeOnce(
          tx,
          signIn.id,
          code,
          secret,
          storedSecret,
          change(secret, storedSecret),
          onlyWhileOff ? { isTwoFactorEnabled: false } : undefined,
        );
        if (taken) {
          // Whoever has the app did not lose it.
          await stopResetInSession(tx, signIn.id);
          return after(tx, signIn.id);
        }
        const isOnNow =
          onlyWhileOff &&
          (await tx.signIn.count({
            where: { id: signIn.id, isTwoFactorEnabled: true },
          })) > 0;
        throw isOnNow ? this.alreadyOn() : this.codeInvalid();
      }),
    );
  }

  private alreadyOn() {
    return AppException.Conflict(
      ErrorCode.TWO_FACTOR_ALREADY_ON,
      'Two-factor authentication is already on',
    );
  }

  // A new password ended it: no code of that app would be right.
  private setupEnded() {
    return AppException.Conflict(
      ErrorCode.TWO_FACTOR_SETUP_ENDED,
      'The two-factor set-up is over',
    );
  }

  private codeInvalid() {
    return AppException.BadRequest(
      ErrorCode.TWO_FACTOR_CODE_INVALID,
      'Invalid authentication code',
    );
  }

  private tellCodesWereMade(signIn: SignInOfSession) {
    return this.tell(signIn, (email, locale) =>
      this.emailService.sendRecoveryCodesMadeEmail(email, locale),
    );
  }

  // Tells the email of the sign-in what was just done. It is done either way:
  // a notice that fails undoes nothing. Named, never its message: it may hold
  // the address.
  private async tell(
    signIn: SignInOfSession,
    send: (email: string, locale: Locale) => Promise<void>,
  ): Promise<void> {
    try {
      await send(signIn.email, toSupportedLocale(signIn.user.locale));
    } catch (error: unknown) {
      this.logger.error(
        `Recovery code notice for sign-in ${signIn.id} was not sent: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
    }
  }
}
