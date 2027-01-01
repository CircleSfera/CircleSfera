import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { generateSecret, generateURI } from 'otplib';
import * as qrcode from 'qrcode';
import { ADMIN_JWT_AUDIENCE } from '../auth/strategies/admin-jwt.strategy.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type AuthenticatorSetup,
  type ClientMeta,
  MFA_TOKEN_TTL,
  secretMark,
} from './admin-auth-tokens.js';
import { AdminCredentialsService } from './admin-credentials.service.js';
import { AdminSessionsService } from './admin-sessions.service.js';
import { EnrolmentProofService } from './enrolment-proof.service.js';
import {
  accessHasExpired,
  isExternalReviewer,
  reviewerAccessIsValid,
} from './external-reviewer.js';

// How staff get ready to sign in: a password of their own and an authenticator.
@Injectable()
export class AdminSetUpService {
  constructor(
    @Inject(AdminSessionsService)
    private readonly sessions: AdminSessionsService,
    @Inject(AdminCredentialsService)
    private readonly credentials: AdminCredentialsService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JwtService) private readonly jwtService: JwtService,
    @Inject(CryptoService) private readonly cryptoService: CryptoService,
    @Inject(EnrolmentProofService)
    private readonly enrolmentProof: EnrolmentProofService,
  ) {}

  // The proof beyond the password, given after it: once it is spent, a new
  // authenticator secret is made and shown, this once, to be confirmed with
  // its first code at the MFA step. A wrong proof counts like a wrong
  // password towards the lockout.
  async enrol(
    mfaToken: string,
    proof: string,
    meta: { ip?: string; userAgent?: string },
  ): Promise<AuthenticatorSetup> {
    let payload: { sub: string; email: string; purpose?: string };
    try {
      payload = this.jwtService.verify(mfaToken, {
        secret: this.sessions.adminSecret(),
        audience: ADMIN_JWT_AUDIENCE,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired MFA token');
    }
    if (payload.purpose !== 'admin-enrol-proof') {
      throw new UnauthorizedException('Invalid MFA token purpose');
    }

    const admin = await this.prisma.adminIdentity.findUnique({
      where: { id: payload.sub },
    });
    if (admin?.status !== 'ACTIVE' || admin.totpEnabled) {
      throw new UnauthorizedException('Enrolment not available');
    }
    if (admin.lockedUntil && admin.lockedUntil > new Date()) {
      throw new ForbiddenException('Account temporarily locked');
    }

    if (!(await this.enrolmentProof.consume(admin.id, proof))) {
      await this.credentials.recordFailure(
        admin.id,
        meta,
        'Invalid enrolment proof',
      );
      throw new UnauthorizedException('Invalid enrolment proof');
    }

    await this.prisma.adminAuditLog.create({
      data: {
        adminId: admin.id,
        action: 'ADMIN_ENROLMENT_USED',
        targetType: 'admin',
        targetId: admin.id,
        ipAddress: meta.ip,
        userAgent: meta.userAgent,
      },
    });
    return this.startAuthenticatorSetup(admin);
  }

  // A fresh authenticator secret, kept encrypted and shown this once: one
  // shown before is never shown again. Confirmed with its first code at the
  // MFA step, which turns it on.
  private async startAuthenticatorSetup(admin: {
    id: string;
    email: string;
  }): Promise<AuthenticatorSetup> {
    const secret = generateSecret();
    await this.prisma.adminIdentity.update({
      where: { id: admin.id },
      data: {
        totpSecret: this.cryptoService.encrypt(secret),
        totpEnabled: false,
        // A step belongs to the secret it was taken with.
        totpLastTimeStep: null,
        failedLoginCount: 0,
        lockedUntil: null,
      },
    });
    const otpauthUrl = generateURI({
      issuer: 'CircleSfera Admin Panel',
      label: admin.email,
      secret,
    });
    const qrCodeDataUrl = await qrcode.toDataURL(otpauthUrl, {
      margin: 1,
      width: 220,
      color: { dark: '#000000', light: '#ffffff' },
    });
    return {
      status: 'MFA_SETUP_REQUIRED',
      // The token names the secret it was shown with, so it confirms only
      // that one and never a secret made by a later proof.
      mfaToken: this.sessions.signAdminToken(
        {
          sub: admin.id,
          email: admin.email,
          purpose: 'admin-mfa-setup',
          secretMark: secretMark(secret),
        },
        MFA_TOKEN_TTL,
      ),
      otpauthUrl,
      secret,
      qrCodeDataUrl,
    };
  }

  /**
   * Sets up a staff identity's access from the link sent to its email, or a
   * code from an administrator: no CircleSfera account and no earlier
   * password are needed. The proof is spent, the password given becomes the
   * identity's own, and every session it had ends. The identity, an external
   * reviewer too, then gets a new authenticator to confirm at the MFA step,
   * which opens the session. A wrong proof counts like a wrong password
   * towards the lockout.
   */
  async setUpAccess(
    email: string,
    proof: string,
    password: string,
    meta: ClientMeta,
  ): Promise<AuthenticatorSetup> {
    // Every refusal before the proof is accepted is the same 401, so this
    // tells nobody whether an email is staff, and nothing about any password
    // is looked at until the proof is right.
    const refused = () => new UnauthorizedException('Invalid access link');
    const admin = await this.credentials.loadAdminByEmail(email);
    if (
      admin?.status !== 'ACTIVE' ||
      accessHasExpired(admin.accessExpiresAt) ||
      (admin.lockedUntil && admin.lockedUntil > new Date())
    ) {
      throw refused();
    }
    if (
      isExternalReviewer(this.credentials.permissionsOf(admin).roles) &&
      !reviewerAccessIsValid(admin.accessExpiresAt)
    ) {
      throw refused();
    }

    const match = await this.enrolmentProof.check(admin.id, proof);
    if (!match) {
      await this.credentials.recordFailure(
        admin.id,
        meta,
        'Invalid access link',
      );
      throw refused();
    }
    // Only with the right proof: a refused password leaves it unspent, so
    // the person tries another with the same link or code.
    await this.credentials.assertUsableStaffPassword(admin.email, password);
    if (!(await this.enrolmentProof.spend(admin.id, match))) {
      throw refused();
    }

    const passwordHash = await argon2.hash(password);
    await this.prisma.$transaction([
      this.prisma.adminIdentity.update({
        where: { id: admin.id },
        data: {
          passwordHash,
          passwordSetAt: new Date(),
          failedLoginCount: 0,
          lockedUntil: null,
          // A new authenticator is set up next; until it is confirmed the
          // identity has none.
          totpSecret: null,
          totpEnabled: false,
          totpLastTimeStep: null,
        },
      }),
      this.prisma.adminRefreshToken.deleteMany({
        where: { adminId: admin.id },
      }),
      // Setting up the access again starts from nothing: no passkey added
      // before (perhaps by whoever took the access) still opens it.
      this.prisma.adminPasskey.deleteMany({ where: { adminId: admin.id } }),
      this.prisma.adminAuditLog.create({
        data: {
          adminId: admin.id,
          action: 'ADMIN_PASSWORD_SET',
          targetType: 'admin',
          targetId: admin.id,
          details: 'Password set from an access link',
          ipAddress: meta.ip,
          userAgent: meta.userAgent,
        },
      }),
    ]);

    return this.startAuthenticatorSetup(admin);
  }
}
