import { ApiProperty } from '@nestjs/swagger';
import type { Locale } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { SUPPORTED_LOCALES } from '../../common/constants/locale.constants.js';
import { normalizeEmail } from '../../common/utils/email.util.js';

export class JoinWaitlistDto {
  // Kept in its one form, trimmed and in lower case, so that nobody is on
  // the list twice.
  @ApiProperty({
    required: true,
    type: () => String,
    format: 'email',
    maxLength: 254,
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? normalizeEmail(value) : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;

  // The language of the app when joining, for the emails of the list. An
  // empty one (null) is refused, not taken as absent: no email can be written
  // in it, and the failure would tell who is not on the list yet.
  @ApiProperty({ required: false, enum: SUPPORTED_LOCALES })
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(SUPPORTED_LOCALES)
  locale?: Locale;

  @ApiProperty({ required: false, type: () => String })
  @IsOptional()
  @IsString()
  captchaToken?: string;
}
