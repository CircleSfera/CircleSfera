import { ErrorCode } from '@circlesfera/shared';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { generateSecret, generateURI } from 'otplib';
import * as qrcode from 'qrcode';
import {
  FIRST_SIGN_IN_ORDER,
  sessionSignInWhere,
} from '../../common/auth/sign-in-lookup.js';
import { AppException } from '../../common/errors/app.exception.js';
import { CryptoService } from '../../common/services/crypto.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { takeTotpCodeOnce } from './totp-once.js';

@Injectable()
export class TwoFactorService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(CryptoService) private readonly cryptoService: CryptoService,
  ) {}

  // The sign-in of the session: the one it names, or the first of the
  // account for a session that names none. The second step belongs to it.
  private async signInOf(user: { id: string; signInId?: string }) {
    return this.prisma.signIn.findFirst({
      where: sessionSignInWhere({ userId: user.id, signInId: user.signInId }),
      orderBy: FIRST_SIGN_IN_ORDER,
      select: { id: true, isTwoFactorEnabled: true, twoFactorSecret: true },
    });
  }

  // A new secret is made only while the second step is off: the write itself
  // checks it, so a request that arrives while it is being turned on changes
  // nothing either.
  public async generateTwoFactorAuthenticationSecret(user: {
    email: string;
    id: string;
    signInId?: string;
  }) {
    const secret = generateSecret();
    const appName = this.configService.get('APP_NAME') || 'CircleSfera';
    const otpauthUrl = generateURI({
      issuer: appName,
      label: user.email,
      secret,
    });

    const signIn = await this.signInOf(user);
    if (!signIn) {
      throw new BadRequestException('Sign-in not found');
    }
    const kept = await this.prisma.signIn.updateMany({
      where: { id: signIn.id, isTwoFactorEnabled: false },
      // A step belongs to the secret it was taken with.
      data: {
        twoFactorSecret: this.cryptoService.encrypt(secret),
        twoFactorLastTimeStep: null,
      },
    });
    if (kept.count === 0) {
      throw AppException.Conflict(
        ErrorCode.TWO_FACTOR_ALREADY_ON,
        'Two-factor authentication is already on',
      );
    }

    return { secret, otpauthUrl };
  }

  public async generateQrCodeDataURL(otpAuthUrl: string) {
    return qrcode.toDataURL(otpAuthUrl);
  }

  public async turnOnTwoFactorAuthentication(
    userId: string,
    code: string,
    signInId?: string,
  ) {
    await this.switchTwoFactor({ id: userId, signInId }, code, true);
  }

  public async turnOffTwoFactorAuthentication(
    userId: string,
    code: string,
    signInId?: string,
  ) {
    await this.switchTwoFactor({ id: userId, signInId }, code, false);
  }

  // Checks the code against the secret of the sign-in and turns the second
  // step on or off in the write that takes the code, once, and only while
  // the sign-in still holds that secret. No sign-in, no secret or a code
  // that is not taken changes nothing. Turned off already, from another
  // device, it is as the person asks.
  private async switchTwoFactor(
    user: { id: string; signInId?: string },
    code: string,
    on: boolean,
  ) {
    const signIn = await this.signInOf(user);
    if (signIn && !on && !signIn.isTwoFactorEnabled) return;
    const storedSecret = signIn?.twoFactorSecret;
    if (signIn && storedSecret) {
      const secret = this.cryptoService.decrypt(storedSecret);
      const switched = await takeTotpCodeOnce(
        this.prisma,
        signIn.id,
        code,
        secret,
        storedSecret,
        {
          isTwoFactorEnabled: on,
          ...(!on && { twoFactorSecret: null }),
          // A secret kept from before they were encrypted is encrypted now.
          ...(on &&
            !storedSecret.includes(':') && {
              twoFactorSecret: this.cryptoService.encrypt(secret),
            }),
        },
      );
      if (switched) return;
    }
    throw AppException.BadRequest(
      ErrorCode.TWO_FACTOR_CODE_INVALID,
      'Invalid authentication code',
    );
  }
}
