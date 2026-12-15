import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { normalizeEmail } from '../../../common/utils/email.util.js';
import { SignInProofDto } from './sign-in-proof.dto.js';

/** A Profile gets its own email and password. */
export class OwnSignInDto extends SignInProofDto {
  @ApiProperty({ required: true, type: () => String, format: 'uuid' })
  @IsUUID()
  profileId!: string;

  @ApiProperty({
    required: true,
    type: () => String,
    maxLength: 254,
    format: 'email',
  })
  // Read in its one form, trimmed and in lower case, as signing in reads it.
  @Transform(({ value }) =>
    typeof value === 'string' ? normalizeEmail(value) : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({
    required: true,
    type: () => String,
    minLength: 8,
    maxLength: 128,
  })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}
