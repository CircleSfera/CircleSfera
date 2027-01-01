import { randomUUID } from 'node:crypto';
import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import * as argon2 from 'argon2';
import { hasOwnStaffPassword } from '../admin/staff-password.constants.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ACCESS_TTL, type ClientMeta } from './admin-auth-tokens.js';
import { AdminCredentialsService } from './admin-credentials.service.js';
import { AdminSessionsService } from './admin-sessions.service.js';
import {
  accessHasExpired,
  isExternalReviewer,
  REVIEWER_SESSION_MAX_MS,
  reviewerAccessIsValid,
} from './external-reviewer.js';

const STEP_UP_TTL_SEC = 5 * 60;

// What a member of staff already signed in does with their own account.
@Injectable()
export class AdminOwnAccountService {
  constructor(
    @Inject(AdminSessionsService)
    private readonly sessions: AdminSessionsService,
    @Inject(AdminCredentialsService)
    private readonly credentials: AdminCredentialsService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CryptoService) private readonly cryptoService: CryptoService,
  ) {}

  async me(adminId: string) {
    const admin = await this.prisma.adminIdentity.findUnique({
      where: { id: adminId },
      include: {
        roles: {
          include: {
            role: {
              include: {
                permissions: { include: { permission: true } },
              },
            },
          },
        },
        _count: { select: { passkeys: true } },
      },
    });
    if (admin?.status !== 'ACTIVE') {
      throw new UnauthorizedException();
    }
    const { roles, permissions } = this.credentials.permissionsOf(admin);
    return {
      id: admin.id,
      email: admin.email,
      displayName: admin.displayName,
      totpEnabled: admin.totpEnabled,
      // False while the identity still signs in the old way, with its
      // linked account's password: the staff sites ask it to set its own.
      ownPassword: hasOwnStaffPassword(admin),
      // The staff sites ask a member of staff with none to add one.
      passkeyCount: admin._count.passkeys,
      roles,
      permissions,
      lastLoginAt: admin.lastLoginAt,
      accessExpiresAt: admin.accessExpiresAt,
      externalReviewer: isExternalReviewer(roles),
    };
  }

  /**
   * Changes the password of the identity signed in, or sets its own for the
   * first time (one that still signs in the old way). It takes the password
   * it signs in with now and a code of its authenticator. Every other
   * session of the identity ends; a wrong answer counts towards the lockout.
   */
  async changePassword(
    adminId: string,
    dto: { currentPassword: string; newPassword: string; totpCode?: string },
    meta: ClientMeta & { keepRefreshToken?: string },
  ): Promise<void> {
    const admin = await this.prisma.adminIdentity.findUnique({
      where: { id: adminId },
    });
    if (admin?.status !== 'ACTIVE' || accessHasExpired(admin.accessExpiresAt)) {
      throw new UnauthorizedException();
    }
    if (admin.lockedUntil && admin.lockedUntil > new Date()) {
      throw new ForbiddenException('Account temporarily locked');
    }

    let ok = await this.credentials.passwordIsValid(admin, dto.currentPassword);
    // The new password is checked before the code is spent, so a refused
    // one is tried again with the same code.
    if (ok)
      await this.credentials.assertUsableStaffPassword(
        admin.email,
        dto.newPassword,
      );
    if (ok) {
      ok =
        admin.totpEnabled &&
        !!admin.totpSecret &&
        (await this.credentials.useTotpCode(
          admin.id,
          dto.totpCode ?? '',
          admin.totpSecret,
        ));
    }
    if (!ok) {
      await this.credentials.recordFailure(
        admin.id,
        meta,
        'Invalid password change',
      );
      throw new UnauthorizedException('Invalid credentials');
    }

    const passwordHash = await argon2.hash(dto.newPassword);
    const kept = meta.keepRefreshToken
      ? this.sessions.hashRefresh(meta.keepRefreshToken)
      : undefined;
    await this.prisma.$transaction([
      this.prisma.adminIdentity.update({
        where: { id: admin.id },
        data: {
          passwordHash,
          passwordSetAt: new Date(),
          failedLoginCount: 0,
          lockedUntil: null,
        },
      }),
      this.prisma.adminRefreshToken.deleteMany({
        where: {
          adminId: admin.id,
          ...(kept ? { token: { not: kept } } : {}),
        },
      }),
      this.prisma.adminAuditLog.create({
        data: {
          adminId: admin.id,
          action: 'ADMIN_PASSWORD_SET',
          targetType: 'admin',
          targetId: admin.id,
          details: hasOwnStaffPassword(admin)
            ? 'Password changed by its holder'
            : 'Own password set by its holder',
          ipAddress: meta.ip,
          userAgent: meta.userAgent,
        },
      }),
    ]);
  }

  // Proves the second factor again for a sensitive action. An external
  // reviewer steps up only to add or remove their own passkey (nothing they
  // read needs it): within their session, whose start the new token keeps,
  // so its working day still holds.
  async stepUp(
    adminId: string,
    dto: { totpCode: string },
    reviewerSessionStartedAt?: number,
  ): Promise<{ accessToken: string }> {
    const admin = await this.prisma.adminIdentity.findUnique({
      where: { id: adminId },
      include: { roles: { select: { role: { select: { name: true } } } } },
    });
    if (admin?.status !== 'ACTIVE') {
      throw new UnauthorizedException();
    }

    // Step-up proves the second factor again; a password alone never does.
    // A reviewer's only within a reviewer's session still open, and a
    // member of staff's never within one.
    const reviewer = isExternalReviewer(admin.roles.map((r) => r.role.name));
    const reviewerSessionOpen =
      typeof reviewerSessionStartedAt === 'number' &&
      reviewerSessionStartedAt * 1000 + REVIEWER_SESSION_MAX_MS > Date.now() &&
      reviewerAccessIsValid(admin.accessExpiresAt);
    if (
      !admin.totpEnabled ||
      (reviewer ? !reviewerSessionOpen : reviewerSessionStartedAt !== undefined)
    ) {
      throw new UnauthorizedException('Step-up verification failed');
    }
    let ok = false;
    if (dto.totpCode && admin.totpSecret) {
      const rawSecret = admin.totpSecret;
      const decryptedSecret = this.cryptoService.decrypt(rawSecret);
      ok = await this.credentials.useTotpCode(
        admin.id,
        dto.totpCode,
        rawSecret,
      );

      // Opportunistic rolling migration for legacy plaintext secrets
      if (ok && !rawSecret.includes(':')) {
        void this.prisma.adminIdentity
          .update({
            where: { id: admin.id },
            data: { totpSecret: this.cryptoService.encrypt(decryptedSecret) },
          })
          .catch(() => undefined);
      }
    }
    if (!ok) {
      throw new UnauthorizedException('Step-up verification failed');
    }

    await this.prisma.adminAuditLog.create({
      data: {
        adminId,
        action: 'ADMIN_STEP_UP',
        targetType: 'admin',
        targetId: adminId,
      },
    });

    const accessToken = this.sessions.signAdminToken(
      {
        sub: admin.id,
        email: admin.email,
        jti: randomUUID(),
        typ: 'access',
        mfa: true,
        ...(reviewer ? { rev: true, sst: reviewerSessionStartedAt } : {}),
        stepUp: true,
        stepUpExp: Math.floor(Date.now() / 1000) + STEP_UP_TTL_SEC,
      },
      ACCESS_TTL,
    );

    return { accessToken };
  }
}
