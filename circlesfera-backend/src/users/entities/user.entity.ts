import { ApiHideProperty, ApiProperty } from '@nestjs/swagger';
import {
  AccountType,
  type Locale,
  Role,
  User,
  VerificationLevel,
} from '@prisma/client';
import { Exclude } from 'class-transformer';

// A field no response carries (@Exclude) is left out of the API reference
// too (@ApiHideProperty): the reference lists only what an answer holds.
export class UserEntity implements User {
  @ApiProperty({ required: true, type: () => String })
  id!: string;
  @ApiProperty({ required: true, type: () => String })
  email!: string;

  @ApiProperty({ required: true, type: () => Boolean })
  isRootBanned!: boolean;
  @ApiProperty({ required: true, type: () => String, nullable: true })
  rootBanReason!: string | null;

  // Old copy of the credentials, retired: the app does not read it.
  @ApiHideProperty()
  @Exclude()
  password!: string | null;

  @ApiProperty({ required: true, type: () => Date })
  createdAt!: Date;
  @ApiProperty({ required: true, type: () => Date })
  updatedAt!: Date;
  @ApiProperty({ required: true, type: () => Boolean })
  isActive!: boolean;
  @ApiProperty({ required: true, type: () => Number })
  strikeCount!: number;
  @ApiProperty({ required: true, type: () => Date, nullable: true })
  deletedAt!: Date | null;
  @ApiProperty({ required: true, type: () => Date, nullable: true })
  scheduledDeletionAt!: Date | null;
  @ApiProperty({ required: true, type: () => Date, nullable: true })
  deactivatedAt!: Date | null;

  @ApiProperty({
    required: true,
    enum: ['USER', 'ADMIN', 'MODERATOR', 'SUPPORT', 'FINANCE'],
  })
  role!: Role;
  @ApiProperty({ required: true, enum: ['en', 'es'] })
  locale!: Locale;
  // The version of the legal texts the person was last told about in the app
  // (without the revision LEGAL_NOTICE_SEEN may carry), and the notice as
  // recorded, revision included (users/legal-notice-seen.ts).
  @ApiProperty({ required: true, type: () => String, nullable: true })
  legalNoticeSeenVersion!: string | null;
  @ApiProperty({ required: false, type: () => String, nullable: true })
  legalNoticeSeen?: string | null;
  @ApiProperty({ required: true, type: () => Date, nullable: true })
  identityVerifiedAt!: Date | null;
  @ApiProperty({ required: true, type: () => Date, nullable: true })
  dateOfBirth!: Date | null;

  @ApiProperty({ default: false })
  dateOfBirthVerified!: boolean;

  @ApiHideProperty()
  @Exclude()
  stripeIdentitySessionId!: string | null;

  @ApiHideProperty()
  @Exclude()
  emailVerified!: Date | null;

  @ApiHideProperty()
  @Exclude()
  verificationToken!: string | null;

  @ApiHideProperty()
  @Exclude()
  verificationTokenExpires!: Date | null;

  @ApiHideProperty()
  @Exclude()
  isTwoFactorEnabled!: boolean;

  @ApiHideProperty()
  @Exclude()
  twoFactorSecret!: string | null;

  @ApiHideProperty()
  @Exclude()
  resetToken!: string | null;

  @ApiHideProperty()
  @Exclude()
  resetTokenExpires!: Date | null;

  @ApiHideProperty()
  @Exclude()
  passwordResetRequiredAt!: Date | null;

  @ApiHideProperty()
  @Exclude()
  isTestAccount!: boolean;

  @ApiProperty({
    required: true,
    enum: ['BASIC', 'VERIFIED', 'BUSINESS', 'ELITE'],
  })
  verificationLevel!: VerificationLevel;
  @ApiProperty({ required: true, enum: ['BUSINESS', 'PERSONAL', 'CREATOR'] })
  accountType!: AccountType;

  // The account's old passkey challenge slot: unused, never sent.
  @ApiHideProperty()
  @Exclude()
  currentChallenge!: string | null;

  @ApiProperty({ required: true, type: () => Boolean })
  isOnline!: boolean;
  @ApiProperty({ required: true, type: () => Date, nullable: true })
  lastSeenAt!: Date | null;

  @ApiHideProperty()
  @Exclude()
  stripeCustomerId!: string | null;

  @ApiHideProperty()
  @Exclude()
  signupIpHash!: string | null;

  @ApiHideProperty()
  @Exclude()
  lastIpHash!: string | null;

  // Admin / GDPR only — never serialize to public profile APIs.
  @ApiHideProperty()
  @Exclude()
  signupIp!: string | null;

  @ApiHideProperty()
  @Exclude()
  lastIp!: string | null;

  @ApiHideProperty()
  @Exclude()
  lastIpAt!: Date | null;

  @ApiProperty({ required: true, type: () => String, nullable: true })
  signupCountry!: string | null;
  @ApiProperty({ required: true, type: () => Date, nullable: true })
  botLabeledAt!: Date | null;
  @ApiProperty({ required: true, type: () => String, nullable: true })
  botLabelReason!: string | null;

  constructor(partial: Partial<UserEntity>) {
    Object.assign(this, partial);
  }
}
