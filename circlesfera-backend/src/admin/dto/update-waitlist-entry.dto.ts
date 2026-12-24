import { ApiProperty } from '@nestjs/swagger';
import { WaitlistStatus } from '@prisma/client';
import { IsEmail, IsEnum, IsOptional, IsString } from 'class-validator';

export class UpdateWaitlistEntryDto {
  @ApiProperty({ required: false, type: () => String })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiProperty({ required: false, type: () => String, format: 'email' })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiProperty({ required: false, enum: ['VALID', 'REGISTERED'] })
  @IsOptional()
  @IsEnum(WaitlistStatus)
  status?: WaitlistStatus;
}
