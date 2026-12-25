import {
  type AdsAccess,
  type AdsAccessRefusal,
  ErrorCode,
} from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { adAccessWithdrawalOf } from '../common/ads/ad-access.js';
import { AppException } from '../common/errors/app.exception.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { isVerifiedCompany } from '../company-verification/company-mark.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SYSTEM_SETTING_KEYS } from '../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';

// Whose campaigns a session reads and writes: the person's, on the Profile
// in use.
export type Advertiser = { userId: string; profileId: string };

type Standing = {
  reason: AdsAccessRefusal | null;
  withdrawal: Awaited<ReturnType<typeof adAccessWithdrawalOf>>;
};

// Who may write campaigns: the owner of a Business Profile in good standing
// that shows the verified company mark now, while the Ads Manager is open and
// staff have not withdrawn their access. Never a member of its team.
@Injectable()
export class AdsAccessService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(SystemSettingsService)
    private readonly systemSettings: SystemSettingsService,
  ) {}

  async access(who: Advertiser): Promise<AdsAccess> {
    const [open, { reason, withdrawal }] = await Promise.all([
      this.isOpen(),
      this.standing(who),
    ]);
    return {
      open,
      allowed: reason === null,
      reason,
      withdrawal: withdrawal && {
        id: withdrawal.id,
        reason: withdrawal.reason,
        explanation: withdrawal.explanation,
        withdrawnAt: withdrawal.createdAt.toISOString(),
      },
    };
  }

  async assertMayWrite(who: Advertiser): Promise<void> {
    if (!(await this.isOpen())) {
      throw AppException.Forbidden(
        ErrorCode.ADS_NOT_OPEN,
        'The Ads Manager is not open.',
      );
    }
    switch (await this.refusal(who)) {
      case null:
        return;
      case 'NOT_OWNER':
        throw AppException.NotFound(
          ErrorCode.PROFILE_NOT_FOUND,
          'Profile not found',
        );
      case 'PROFILE_RESTRICTED':
        throw AppException.Forbidden(
          ErrorCode.ADS_PROFILE_RESTRICTED,
          'A banned or suspended Profile does not advertise',
        );
      case 'ACCESS_WITHDRAWN':
        throw AppException.Forbidden(
          ErrorCode.ADS_ACCESS_WITHDRAWN,
          'The access to advertising is withdrawn',
        );
      case 'BUSINESS_PROFILE_REQUIRED':
        throw AppException.Forbidden(
          ErrorCode.ADS_BUSINESS_PROFILE_REQUIRED,
          'Only a Business Profile advertises',
        );
      case 'COMPANY_NOT_VERIFIED':
        throw AppException.Forbidden(
          ErrorCode.ADS_COMPANY_NOT_VERIFIED,
          'Verify the company of this Profile first',
        );
    }
  }

  private isOpen(): Promise<boolean> {
    return this.systemSettings.isEnabled(SYSTEM_SETTING_KEYS.ADS_ON_SALE);
  }

  // Whether the Ads Manager is open or not: staff review what was paid.
  async refusal(who: Advertiser): Promise<AdsAccessRefusal | null> {
    return (await this.standing(who)).reason;
  }

  // Why the person may not advertise, with the withdrawal when it is that:
  // read once, so both are of the same moment.
  private async standing(who: Advertiser): Promise<Standing> {
    const refused = (reason: AdsAccessRefusal | null): Standing => ({
      reason,
      withdrawal: null,
    });
    const profile = await this.prisma.profile.findFirst({
      // The Profile in use must be the person's own: a team member's session
      // is of a Profile of somebody else.
      where: { id: who.profileId || '__no_profile__', userId: who.userId },
      select: {
        id: true,
        accountType: true,
        verificationLevel: true,
        isAccountBanned: true,
        suspendedUntil: true,
      },
    });
    if (!profile) return refused('NOT_OWNER');
    const suspended =
      !!profile.suspendedUntil && profile.suspendedUntil > new Date();
    if (profile.isAccountBanned || suspended) {
      return refused('PROFILE_RESTRICTED');
    }
    const withdrawal = await adAccessWithdrawalOf(this.prisma, who.userId);
    if (withdrawal) return { reason: 'ACCESS_WITHDRAWN', withdrawal };
    if (profile.accountType !== 'BUSINESS') {
      return refused('BUSINESS_PROFILE_REQUIRED');
    }
    return refused(
      (await isVerifiedCompany(this.prisma, this.crypto, profile))
        ? null
        : 'COMPANY_NOT_VERIFIED',
    );
  }
}
