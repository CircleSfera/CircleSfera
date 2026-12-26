import {
  type RegisterDto as IRegisterDto,
  LEGAL_NOTICES,
  NEW_USERNAME_PATTERN,
  NEW_USERNAME_RULE_MESSAGE,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import type { Locale } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { SUPPORTED_LOCALES } from '../../common/constants/locale.constants.js';
import { NotReservedUsername } from '../../common/dto/not-reserved-username.js';
import { normalizeEmail } from '../../common/utils/email.util.js';

export class RegisterDto implements IRegisterDto {
  // Read in its one form, trimmed and in lower case, as signing in reads it.
  @ApiProperty({ required: true, type: () => String, format: 'email' })
  @Transform(({ value }) =>
    typeof value === 'string' ? normalizeEmail(value) : value,
  )
  @IsEmail()
  email!: string;

  @ApiProperty({ required: true, type: () => String, minLength: 8 })
  @IsString()
  @MinLength(8)
  password!: string;

  // The same rule as creating or renaming a Profile (usernames.ts, shared).
  @ApiProperty({
    required: true,
    type: () => String,
    minLength: USERNAME_MIN_LENGTH,
    maxLength: USERNAME_MAX_LENGTH,
    pattern: NEW_USERNAME_PATTERN.source,
  })
  @IsString()
  @MinLength(USERNAME_MIN_LENGTH)
  @MaxLength(USERNAME_MAX_LENGTH)
  @Matches(NEW_USERNAME_PATTERN, { message: NEW_USERNAME_RULE_MESSAGE })
  @NotReservedUsername()
  username!: string;

  @ApiProperty({ required: false, type: () => String, maxLength: 50 })
  @IsString()
  @IsOptional()
  @MaxLength(50)
  fullName?: string;

  // ISO date (YYYY-MM-DD). Must be 16+ (enforced in AuthService).
  @ApiProperty({ required: true, type: () => String })
  @IsDateString()
  dateOfBirth!: string;

  @ApiProperty({ required: false, type: () => String })
  @IsOptional()
  @IsString()
  captchaToken?: string;

  @ApiProperty({ required: false, type: () => String })
  @IsOptional()
  @IsString()
  visitorId?: string;

  // The token of the personal link sent to someone of the Waitlist: it creates
  // their account while sign-ups are closed to everyone else.
  @ApiProperty({ required: false, type: () => String, maxLength: 256 })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  invitationToken?: string;

  // App language at sign-up, for the emails sent to the new account.
  @ApiProperty({ required: false, enum: SUPPORTED_LOCALES })
  @IsOptional()
  @IsIn(SUPPORTED_LOCALES)
  locale?: Locale;

  // False when the person says no to the newsletter at sign-up.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsOptional()
  @IsBoolean()
  newsletter?: boolean;

  // Which notice of the legal texts the app shows: the texts accepted.
  @ApiProperty({ required: false, enum: LEGAL_NOTICES })
  @IsOptional()
  @IsIn(LEGAL_NOTICES)
  legalNotice?: string;
}
