import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { RECOVERY_CODE_MAX_LENGTH } from '../recovery-codes.js';

// One of the two: a code of the authenticator app or, for whoever no longer
// has it, a recovery code. With both, only the first is read.
export class TwoFactorTurnOffDto {
  @ApiProperty({
    required: false,
    type: () => String,
    minLength: 6,
    maxLength: 8,
  })
  @IsOptional()
  @IsString()
  @Length(6, 8)
  twoFactorAuthenticationCode?: string;

  @ApiProperty({
    required: false,
    type: () => String,
    maxLength: RECOVERY_CODE_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(RECOVERY_CODE_MAX_LENGTH)
  recoveryCode?: string;
}
