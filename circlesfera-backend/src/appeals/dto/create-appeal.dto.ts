import { APPEAL_REASON_MIN_LENGTH } from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { AppealTargetType } from '@prisma/client';
import { IsEnum, IsOptional, IsString, MinLength } from 'class-validator';

export class CreateAppealDto {
  @ApiProperty({
    required: true,
    enum: [
      'ACCOUNT_BAN',
      'POST_REMOVAL',
      'BOT_LABEL',
      'STRIKE',
      'RESTRICTION',
      'PROMOTION_REJECTION',
      'AD_REJECTION',
      'AD_ACCESS',
    ],
  })
  @IsEnum(AppealTargetType)
  targetType!: AppealTargetType;

  @ApiProperty({ required: false, type: () => String })
  @IsString()
  @IsOptional()
  targetId?: string;

  @ApiProperty({
    required: true,
    type: () => String,
    minLength: APPEAL_REASON_MIN_LENGTH,
  })
  @IsString()
  @MinLength(APPEAL_REASON_MIN_LENGTH, {
    message: `El motivo debe tener al menos ${APPEAL_REASON_MIN_LENGTH} caracteres`,
  })
  reason!: string;
}
