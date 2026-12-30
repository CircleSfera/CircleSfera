import { ApiProperty } from '@nestjs/swagger';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';

export class ResetPasswordDto {
  @ApiProperty({ required: true, type: () => String })
  @IsString()
  @IsNotEmpty()
  token!: string;

  @ApiProperty({ required: true, type: () => String, minLength: 8 })
  @IsString()
  @IsNotEmpty()
  // The same minimum as registration and every other password.
  @MinLength(8)
  newPassword!: string;

  // For whoever thinks someone else came in: a new password alone leaves the
  // passkeys of the sign-in as they were. With two-step verification on only
  // the recent ones go, and the answer says if any stay (`passkeysKept`).
  @ApiProperty({ required: false, type: () => Boolean })
  @IsOptional()
  @IsBoolean()
  removePasskeys?: boolean;
}
