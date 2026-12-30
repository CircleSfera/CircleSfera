import type { LoginDto as ILoginDto } from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { RECOVERY_CODE_MAX_LENGTH } from '../two-factor/recovery-codes.js';

export class LoginDto implements ILoginDto {
  @ApiProperty({ required: true, type: () => String })
  @IsString()
  @Transform(({ value }) => value?.trim().toLowerCase())
  identifier!: string;

  @ApiProperty({ required: true, type: () => String, minLength: 8 })
  @IsString()
  @MinLength(8)
  password!: string;

  @ApiProperty({ required: false, type: () => String })
  @IsOptional()
  @IsString()
  twoFactorCode?: string;

  // In the place of the code of the authenticator app, for whoever no longer
  // has it. With both, only the one of the app is read.
  @ApiProperty({
    required: false,
    type: () => String,
    maxLength: RECOVERY_CODE_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(RECOVERY_CODE_MAX_LENGTH)
  recoveryCode?: string;

  @ApiProperty({ required: false, type: () => String })
  @IsOptional()
  @IsString()
  captchaToken?: string;

  @ApiProperty({ required: false, type: () => String })
  @IsOptional()
  @IsString()
  visitorId?: string;
}
