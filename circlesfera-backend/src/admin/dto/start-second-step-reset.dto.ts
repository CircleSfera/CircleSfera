import {
  isEnoughForSecondStepReset,
  SECOND_STEP_RESET_CHECKS,
  SECOND_STEP_RESET_MIN_CHECKS,
  SECOND_STEP_RESET_PRIVATE_CHECK,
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
  ValidateBy,
} from 'class-validator';

export class StartSecondStepResetDto {
  // What staff compared with what the account says: the date of birth always,
  // which neither the Profile nor our emails say. Never a document: the
  // Privacy Policy does not cover asking for one here.
  @ApiProperty({ enum: SECOND_STEP_RESET_CHECKS, isArray: true })
  @IsArray()
  @ArrayMinSize(SECOND_STEP_RESET_MIN_CHECKS)
  @ArrayUnique()
  @IsIn(SECOND_STEP_RESET_CHECKS, { each: true })
  @ValidateBy({
    name: 'isEnoughForSecondStepReset',
    validator: {
      validate: (value) =>
        Array.isArray(value) && isEnoughForSecondStepReset(value),
      defaultMessage: () =>
        `checks must have ${SECOND_STEP_RESET_PRIVATE_CHECK}`,
    },
  })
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
