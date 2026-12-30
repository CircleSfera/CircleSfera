import {
  SECOND_STEP_RESET_CHECKS,
  SECOND_STEP_RESET_MIN_CHECKS,
  type SecondStepResetCheck,
  STAFF_NOTE_MAX_LENGTH,
  STAFF_NOTE_MIN_LENGTH,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsString,
  Length,
} from 'class-validator';

export class StartSecondStepResetDto {
  // What staff compared with what the account says. Never a document: the
  // Privacy Policy does not cover asking for one here.
  @ApiProperty({ enum: SECOND_STEP_RESET_CHECKS, isArray: true })
  @IsArray()
  @ArrayMinSize(SECOND_STEP_RESET_MIN_CHECKS)
  @ArrayUnique()
  @IsIn(SECOND_STEP_RESET_CHECKS, { each: true })
  checks!: SecondStepResetCheck[];

  // How it was checked. Kept with the reset, and in no log.
  @ApiProperty()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Length(STAFF_NOTE_MIN_LENGTH, STAFF_NOTE_MAX_LENGTH)
  note!: string;
}
