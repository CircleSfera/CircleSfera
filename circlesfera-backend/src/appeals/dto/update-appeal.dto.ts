import { ApiProperty } from '@nestjs/swagger';
import type { AppealStatus } from '@prisma/client';
import { IsIn, IsOptional, IsString } from 'class-validator';

// What staff may decide: an appeal is withdrawn only by what happens to the
// decision it is against.
const DECISIONS = [
  'PENDING',
  'REJECTED',
  'APPROVED',
] as const satisfies AppealStatus[];

export class UpdateAppealDto {
  @ApiProperty({ required: true, enum: DECISIONS })
  @IsIn(DECISIONS)
  status!: (typeof DECISIONS)[number];

  @ApiProperty({ required: false, type: () => String })
  @IsString()
  @IsOptional()
  adminNotes?: string;
}
