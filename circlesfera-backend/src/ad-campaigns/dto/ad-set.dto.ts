import {
  AD_BUDGET_TYPES,
  AD_CAMPAIGN_COST_MAX_CENTS,
  AD_DAILY_BUDGET_MIN_CENTS,
  AD_INTEREST_TOPICS,
  AD_LANGUAGES,
  AD_NAME_MAX_LENGTH,
  AD_PLACEMENTS,
  type AdBudgetType,
  type AdLanguage,
  type AdPlacement,
  COUNTRY_CODES,
} from '@circlesfera/shared';
import { ApiProperty, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { IsOneLine } from './one-line.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const upperCaseEach = ({ value }: { value: unknown }) =>
  Array.isArray(value)
    ? value.map((v) => (typeof v === 'string' ? v.toUpperCase() : v))
    : value;

const whenGiven = (_dto: unknown, value: unknown) => value !== undefined;

// Where, when and for how much. The budget is checked against the days by
// the service, which also works out what the ad set costs.
export class CreateAdSetDto {
  @ApiProperty({ type: () => String, maxLength: AD_NAME_MAX_LENGTH })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(AD_NAME_MAX_LENGTH)
  @IsOneLine()
  name!: string;

  @ApiProperty({
    enum: AD_BUDGET_TYPES,
    description: 'Whether the budget is for each day or for all of them.',
  })
  @IsIn(AD_BUDGET_TYPES)
  budgetType!: AdBudgetType;

  @ApiProperty({
    type: () => Number,
    minimum: AD_DAILY_BUDGET_MIN_CENTS,
    maximum: AD_CAMPAIGN_COST_MAX_CENTS,
    description: 'Integer cents of euro, VAT not included.',
  })
  @IsInt()
  // Anything larger could not be stored; the service checks the limits.
  @Min(0)
  @Max(2 ** 31 - 1)
  budgetCents!: number;

  @ApiProperty({
    type: () => String,
    format: 'date',
    description: 'The first day it runs, in universal time.',
  })
  @Matches(DAY)
  @IsISO8601({ strict: true })
  startsOn!: string;

  @ApiProperty({
    type: () => String,
    format: 'date',
    description: 'The last day it runs, included, in universal time.',
  })
  @Matches(DAY)
  @IsISO8601({ strict: true })
  endsOn!: string;

  @ApiProperty({
    required: false,
    enum: COUNTRY_CODES,
    isArray: true,
    uniqueItems: true,
    maxItems: COUNTRY_CODES.length,
    description: 'None for everywhere.',
  })
  @ValidateIf(whenGiven)
  @Transform(upperCaseEach)
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(COUNTRY_CODES.length)
  @IsIn(COUNTRY_CODES, { each: true })
  countries?: string[];

  @ApiProperty({
    enum: AD_LANGUAGES,
    isArray: true,
    uniqueItems: true,
    minItems: 1,
    description: 'Those the people it reaches use the app in.',
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(AD_LANGUAGES, { each: true })
  languages!: AdLanguage[];

  // The topics a person may choose as an interest: `other` is what fits
  // none of them, so nothing is aimed at it.
  @ApiProperty({
    required: false,
    enum: AD_INTEREST_TOPICS,
    isArray: true,
    uniqueItems: true,
    maxItems: AD_INTEREST_TOPICS.length,
    description: 'None for any.',
  })
  @ValidateIf(whenGiven)
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(AD_INTEREST_TOPICS.length)
  @IsIn(AD_INTEREST_TOPICS, { each: true })
  topics?: string[];

  @ApiProperty({
    enum: AD_PLACEMENTS,
    isArray: true,
    uniqueItems: true,
    minItems: 1,
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(AD_PLACEMENTS, { each: true })
  placements!: AdPlacement[];
}

// Only what changes; a null is refused, not taken for nothing.
export class UpdateAdSetDto extends PartialType(CreateAdSetDto, {
  skipNullProperties: false,
}) {}
