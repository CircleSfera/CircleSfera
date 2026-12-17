import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MinLength } from 'class-validator';

export class ChangePasswordDto {
  // Any length: it is checked against the stored hash, and a password
  // stored before the minimum existed may be shorter.
  @ApiProperty({ required: true, type: () => String })
  @IsString()
  @IsNotEmpty()
  currentPassword!: string;

  @ApiProperty({ required: true, type: () => String, minLength: 8 })
  @IsString()
  @IsNotEmpty()
  // The same minimum as registration and every other password.
  @MinLength(8)
  newPassword!: string;
}
