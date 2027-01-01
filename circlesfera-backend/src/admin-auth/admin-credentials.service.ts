import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { verifySync } from 'otplib';
import { hasOwnStaffPassword } from '../admin/staff-password.constants.js';
import { assertNotLeakedPassword } from '../auth/leaked-passwords/leaked-password.js';
import { passwordMatches } from '../auth/password.util.js';
import { AppException } from '../common/errors/app.exception.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { type ClientMeta } from './admin-auth-tokens.js';

const LOCKOUT_THRESHOLD = 5;
const LOCKOUT_MINUTES = 15;

// What proves who a member of staff is: the password, the code of the
// authenticator, and how many times they failed.
@Injectable()
export class AdminCredentialsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CryptoService) private readonly cryptoService: CryptoService,
  ) {}

  async loadAdminByEmail(email: string) {
    return this.prisma.adminIdentity.findUnique({
      where: { email: email.toLowerCase().trim() },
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
      },
    });
  }

  permissionsOf(admin: {
    roles: Array<{
      role: {
        name: string;
        permissions: Array<{ permission: { key: string } }>;
      };
    }>;
  }) {
    const roles = admin.roles.map((r) => r.role.name);
    const permissions = [
      ...new Set(
        admin.roles.flatMap((r) =>
          r.role.permissions.map((p) => p.permission.key),
        ),
      ),
    ];
    return { roles, permissions };
  }

  // A staff identity with a password of its own signs in with that one alone.
  // One that has not set it yet (identities made when staff signed in with
  // their CircleSfera account) still signs in the old way: with the password
  // of the sign-in that has the staff email and belongs to its linked User,
  // until it sets its own; from then on that password opens nothing here.
  // In the old way, no such sign-in, or one that must set a new password
  // first, is refused like a wrong password.
  async passwordIsValid(
    admin: {
      email: string;
      linkedUserId: string | null;
      passwordHash: string;
      passwordSetAt: Date | null;
    },
    password: string,
  ): Promise<boolean> {
    if (hasOwnStaffPassword(admin)) {
      return passwordMatches(admin.passwordHash, password);
    }
    if (!admin.linkedUserId) return false;
    const signIn = await this.prisma.signIn.findUnique({
      where: { email: admin.email },
      select: { userId: true, password: true, passwordResetRequiredAt: true },
    });
    if (
      !signIn ||
      signIn.userId !== admin.linkedUserId ||
      signIn.passwordResetRequiredAt
    ) {
      return false;
    }
    return passwordMatches(signIn.password, password);
  }

  // A failed attempt: counted towards the lockout and written down.
  async recordFailure(
    adminId: string,
    meta: ClientMeta,
    details: string,
  ): Promise<void> {
    const updated = await this.prisma.adminIdentity.update({
      where: { id: adminId },
      data: { failedLoginCount: { increment: 1 } },
    });
    if (updated.failedLoginCount >= LOCKOUT_THRESHOLD) {
      await this.prisma.adminIdentity.update({
        where: { id: adminId },
        data: {
          lockedUntil: new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000),
        },
      });
    }
    await this.prisma.adminAuditLog.create({
      data: {
        adminId,
        action: 'ADMIN_LOGIN_FAILED',
        targetType: 'admin',
        targetId: adminId,
        details,
        ipAddress: meta.ip,
        userAgent: meta.userAgent,
      },
    });
  }

  // A new staff password: long enough (checked where it is received), not a
  // known leaked one, and never the password of a CircleSfera account with
  // the staff email, which would join the two again.
  async assertUsableStaffPassword(
    email: string,
    password: string,
  ): Promise<void> {
    assertNotLeakedPassword(password);
    const signIn = await this.prisma.signIn.findUnique({
      where: { email },
      select: { password: true },
    });
    if (signIn && (await passwordMatches(signIn.password, password))) {
      throw AppException.BadRequest(
        ErrorCode.STAFF_PASSWORD_IS_ACCOUNT_PASSWORD,
        'Choose a password different from the one of your CircleSfera account',
      );
    }
  }

  // Takes an authenticator code for an identity, once: a right code is
  // accepted only if its time step is later than that of the last code the
  // identity used, and that step is kept by the same write that checks it,
  // so a code seen over a shoulder, or sent twice at once, works only once.
  // The same write also requires the stored secret the code was checked
  // against: if the authenticator is reset or replaced meanwhile, the code
  // of the old secret is refused. otplib throws on malformed secrets: that
  // is a wrong code.
  async useTotpCode(
    adminId: string,
    token: string,
    storedSecret: string,
  ): Promise<boolean> {
    const code = token.replace(/\s+/g, '').trim();
    if (!/^\d{6}$/.test(code)) return false;
    let timeStep: number;
    try {
      const secret = this.cryptoService.decrypt(storedSecret);
      const result = verifySync({ token: code, secret, epochTolerance: 120 });
      // A TOTP result names its time step; anything else is no code here.
      if (
        result?.valid !== true ||
        !('timeStep' in result) ||
        typeof result.timeStep !== 'number'
      ) {
        return false;
      }
      timeStep = result.timeStep;
    } catch {
      return false;
    }
    const taken = await this.prisma.adminIdentity.updateMany({
      where: {
        id: adminId,
        totpSecret: storedSecret,
        OR: [
          { totpLastTimeStep: null },
          { totpLastTimeStep: { lt: timeStep } },
        ],
      },
      data: { totpLastTimeStep: timeStep },
    });
    return taken.count === 1;
  }
}
