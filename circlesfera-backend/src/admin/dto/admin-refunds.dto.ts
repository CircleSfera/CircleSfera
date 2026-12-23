import {
  HAND_REFUND_WAYS,
  type HandRefundWay,
  STAFF_NOTE_MAX_LENGTH,
  STAFF_NOTE_MIN_LENGTH,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsString,
  Length,
  Min,
  ValidateIf,
} from 'class-validator';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class SettleRefundDto {
  @ApiProperty({ enum: HAND_REFUND_WAYS })
  @IsIn(HAND_REFUND_WAYS)
  way!: HandRefundWay;

  // Integer cents, VAT included. Not asked when nothing was owed.
  @ApiProperty({ required: false })
  @ValidateIf((dto: SettleRefundDto) => dto.way !== 'NOTHING_OWED')
  @IsInt()
  @Min(1)
  amountCents?: number;

  // What the list said was owed: settled on another figure, it is refused.
  @ApiProperty()
  @IsInt()
  @Min(0)
  owedCents!: number;

  // The reference of the transfer, or what was checked. Kept in the audit log.
  @ApiProperty()
  @Transform(trimmed)
  @IsString()
  @Length(STAFF_NOTE_MIN_LENGTH, STAFF_NOTE_MAX_LENGTH)
  note!: string;
}

export class SettleDisputeDto {
  // How the debt was settled. Kept in the audit log.
  @ApiProperty()
  @Transform(trimmed)
  @IsString()
  @Length(STAFF_NOTE_MIN_LENGTH, STAFF_NOTE_MAX_LENGTH)
  note!: string;
}
