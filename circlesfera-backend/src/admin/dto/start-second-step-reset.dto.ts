import {
  SECOND_STEP_RESET_STAFF_CHECKS,
  type SecondStepResetStaffCheck,
  STAFF_NOTE_MAX_LENGTH,
  STAFF_NOTE_MIN_LENGTH,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
  Matches,
} from 'class-validator';

export class StartSecondStepResetDto {
  // The day the person gave, never the one of the account, which staff are
  // not shown. Compared here, and kept nowhere.
  @ApiProperty({ example: '1990-01-31' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  dateOfBirth!: string;

  // What staff compared themselves with what the account says. Never a
  // document: the Privacy Policy does not cover asking for one here.
  @ApiProperty({ enum: SECOND_STEP_RESET_STAFF_CHECKS, isArray: true })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(SECOND_STEP_RESET_STAFF_CHECKS, { each: true })
  checks!: SecondStepResetStaffCheck[];

  // The person does not recognise the passkeys of the sign-in: they go too.
  @ApiProperty({ required: false, type: Boolean })
  @IsOptional()
  @IsBoolean()
  removesPasskeys?: boolean;

  // How it was checked. Kept with the reset, and in no log.
  @ApiProperty()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Length(STAFF_NOTE_MIN_LENGTH, STAFF_NOTE_MAX_LENGTH)
  note!: string;
}
