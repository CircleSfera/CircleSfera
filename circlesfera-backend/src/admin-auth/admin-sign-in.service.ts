import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ADMIN_JWT_AUDIENCE } from '../auth/strategies/admin-jwt.strategy.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type AdminTokenPair,
  type ClientMeta,
  MFA_TOKEN_TTL,
  type ReviewerSession,
  secretMark,
} from './admin-auth-tokens.js';
import { AdminCredentialsService } from './admin-credentials.service.js';
import { AdminSessionsService } from './admin-sessions.service.js';
import {
  accessHasExpired,
  isExternalReviewer,
  reviewerAccessIsValid,
} from './external-reviewer.js';

// How staff sign in: the password and then the second step, or a passkey.
@Injectable()
export class AdminSignInService {
  constructor(
    @Inject(AdminSessionsService)
    private readonly sessions: AdminSessionsService,
    @Inject(AdminCredentialsService)
    private readonly credentials: AdminCredentialsService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(JwtService) private readonly jwtService: JwtService,
    @Inject(CryptoService) private readonly cryptoService: CryptoService,
  ) {}

  async login(
    email: string,
    password: string,
    meta: { ip?: string; userAgent?: string },
  ): Promise<
    | { status: 'MFA_REQUIRED'; mfaToken: string }
    | { status: 'ENROLMENT_PROOF_REQUIRED'; mfaToken: string }
  > {
    const admin = await this.credentials.loadAdminByEmail(email);

    const fail = async (adminId?: string): Promise<never> => {
      if (adminId) {
        await this.credentials.recordFailure(
          adminId,
          meta,
          'Invalid credentials',
        );
      }
      throw new UnauthorizedException('Invalid credentials');
    };

    // An identity whose access has run out is refused like a disabled one.
    if (admin?.status !== 'ACTIVE' || accessHasExpired(admin.accessExpiresAt)) {
      return fail(admin?.id);
    }

    if (admin.lockedUntil && admin.lockedUntil > new Date()) {
      throw new ForbiddenException('Account temporarily locked');
    }

    if (!(await this.credentials.passwordIsValid(admin, password))) {
      await fail(admin.id);
    }

    // An external reviewer signs in only while their access has an end date
    // (see external-reviewer.ts), and then with the second factor like
    // anyone else.
    if (
      isExternalReviewer(this.credentials.permissionsOf(admin).roles) &&
      !reviewerAccessIsValid(admin.accessExpiresAt)
    ) {
      return fail(admin.id);
    }

    // A right password clears the failed attempts, except while the
    // identity still has to enrol: then only a right proof does, so wrong
    // proofs reach the lockout however often the password is typed.
    if (admin.totpEnabled) {
      await this.prisma.adminIdentity.update({
        where: { id: admin.id },
        data: { failedLoginCount: 0, lockedUntil: null },
      });
    }

    // A second factor is mandatory for every staff identity, external
    // reviewers included, with no switch to turn it off. One with no authenticator enrols one only
    // with a proof beyond the password: the link sent to its email or a code
    // from an administrator. Nothing of the authenticator is shown yet.
    if (!admin.totpEnabled) {
      const mfaToken = this.sessions.signAdminToken(
        { sub: admin.id, email: admin.email, purpose: 'admin-enrol-proof' },
        MFA_TOKEN_TTL,
      );
      return { status: 'ENROLMENT_PROOF_REQUIRED', mfaToken };
    }

    const mfaToken = this.sessions.signAdminToken(
      {
        sub: admin.id,
        email: admin.email,
        purpose: 'admin-mfa',
      },
      MFA_TOKEN_TTL,
    );
    return { status: 'MFA_REQUIRED', mfaToken };
  }

  async verifyMfa(
    mfaToken: string,
    code: string,
    meta: { ip?: string; userAgent?: string },
  ): Promise<AdminTokenPair> {
    let payload: {
      sub: string;
      email: string;
      purpose?: string;
      secretMark?: string;
    };
    try {
      payload = this.jwtService.verify(mfaToken, {
        secret: this.sessions.adminSecret(),
        audience: ADMIN_JWT_AUDIENCE,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired MFA token');
    }

    if (
      payload.purpose !== 'admin-mfa' &&
      payload.purpose !== 'admin-mfa-setup'
    ) {
      throw new UnauthorizedException('Invalid MFA token purpose');
    }

    const admin = await this.prisma.adminIdentity.findUnique({
      where: { id: payload.sub },
      include: { roles: { select: { role: { select: { name: true } } } } },
    });
    // An external reviewer finishes the second factor like anyone else, but
    // only while their access has an end date; their session is capped.
    const reviewer =
      !!admin && isExternalReviewer(admin.roles.map((r) => r.role.name));
    if (
      !admin?.totpSecret ||
      admin.status !== 'ACTIVE' ||
      accessHasExpired(admin.accessExpiresAt) ||
      (reviewer && !reviewerAccessIsValid(admin.accessExpiresAt))
    ) {
      throw new UnauthorizedException('MFA not configured');
    }

    const rawSecret = admin.totpSecret;
    const decryptedSecret = this.cryptoService.decrypt(rawSecret);
    if (
      payload.purpose === 'admin-mfa-setup' &&
      payload.secretMark !== secretMark(decryptedSecret)
    ) {
      throw new UnauthorizedException('Invalid or expired MFA token');
    }

    if (!(await this.credentials.useTotpCode(admin.id, code, rawSecret))) {
      await this.prisma.adminAuditLog.create({
        data: {
          adminId: admin.id,
          action: 'ADMIN_LOGIN_FAILED',
          targetType: 'admin',
          targetId: admin.id,
          details: 'Invalid MFA code',
          ipAddress: meta.ip,
          userAgent: meta.userAgent,
        },
      });
      throw new UnauthorizedException('Invalid MFA code');
    }

    // Opportunistic rolling migration for legacy plaintext secrets
    if (!rawSecret.includes(':')) {
      void this.prisma.adminIdentity
        .update({
          where: { id: admin.id },
          data: { totpSecret: this.cryptoService.encrypt(decryptedSecret) },
        })
        .catch(() => undefined);
    }

    if (payload.purpose === 'admin-mfa-setup' && !admin.totpEnabled) {
      await this.prisma.adminIdentity.update({
        where: { id: admin.id },
        data: { totpEnabled: true },
      });
      await this.prisma.adminAuditLog.create({
        data: {
          adminId: admin.id,
          action: 'ADMIN_MFA_ENABLED',
          targetType: 'admin',
          targetId: admin.id,
          ipAddress: meta.ip,
          userAgent: meta.userAgent,
        },
      });
    }

    return this.sessions.issueSession(
      admin.id,
      admin.email,
      meta,
      reviewer ? this.reviewerSession(admin.accessExpiresAt) : undefined,
    );
  }

  /**
   * Opens a session for the identity whose staff passkey was just verified:
   * the same checks as any sign-in (active, access not over, not locked),
   * and an authenticator still enrolled, since a passkey adds to the second
   * factor and never replaces enrolling one: for an external reviewer too.
   * A reviewer's session is capped as at any reviewer sign-in.
   */
  async signInWithPasskey(
    adminId: string,
    meta: ClientMeta,
  ): Promise<AdminTokenPair> {
    const admin = await this.prisma.adminIdentity.findUnique({
      where: { id: adminId },
      include: { roles: { select: { role: { select: { name: true } } } } },
    });
    // A refusal of a known identity is written down; it never counts
    // towards the lockout, which is there against guessing a password.
    const refused = async (): Promise<never> => {
      if (admin) {
        await this.prisma.adminAuditLog.create({
          data: {
            adminId: admin.id,
            action: 'ADMIN_LOGIN_FAILED',
            targetType: 'admin',
            targetId: admin.id,
            details: 'Passkey refused',
            ipAddress: meta.ip,
            userAgent: meta.userAgent,
          },
        });
      }
      throw new UnauthorizedException('Passkey not accepted');
    };
    // A lockout after wrong passwords does not stop a passkey, which cannot
    // be guessed: anyone who knows a staff email could otherwise lock its
    // holder out of the one factor that is safe.
    if (admin?.status !== 'ACTIVE' || accessHasExpired(admin.accessExpiresAt)) {
      return refused();
    }
    const reviewer = isExternalReviewer(admin.roles.map((r) => r.role.name));
    if (
      !admin.totpEnabled ||
      (reviewer && !reviewerAccessIsValid(admin.accessExpiresAt))
    ) {
      return refused();
    }
    await this.prisma.adminIdentity.update({
      where: { id: admin.id },
      data: { failedLoginCount: 0, lockedUntil: null },
    });
    return this.sessions.issueSession(
      admin.id,
      admin.email,
      meta,
      reviewer ? this.reviewerSession(admin.accessExpiresAt) : undefined,
      'Signed in with a passkey',
    );
  }

  // An external reviewer's session beginning now. Called only once their
  // access was checked to have an end (reviewerAccessIsValid).
  private reviewerSession(accessExpiresAt: Date | null): ReviewerSession {
    return { startedAt: Date.now(), accessExpiresAt: accessExpiresAt as Date };
  }
}
