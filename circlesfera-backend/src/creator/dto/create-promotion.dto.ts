import {
  AD_LANGUAGES,
  type AdLanguage,
  COUNTRY_CODES,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  Equals,
  IsArray,
  IsDateString,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { PROMOTION_DAILY_BUDGETS_EUROS } from '../../common/constants/promotion.constants.js';
import {
  ALL_PROMOTION_DURATIONS_DAYS,
  IsDurationOnSale,
} from './promotion-duration.validator.js';

// What can be promoted: only what is shown as promoted, a post or a frame in
// the feeds and a story between stories.
export const PROMOTION_TARGETS = ['post', 'frame', 'story'] as const;

const lowerCase = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.toLowerCase() : value;
const upperCase = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.toUpperCase() : value;
const upperCaseEach = ({ value }: { value: unknown }) =>
  Array.isArray(value)
    ? value.map((v) => (typeof v === 'string' ? v.toUpperCase() : v))
    : value;

// A null is refused, not taken for nothing.
const whenGiven = (_dto: unknown, value: unknown) => value !== undefined;

export class CreatePromotionDto {
  @ApiProperty({ required: true, enum: PROMOTION_TARGETS })
  @Transform(lowerCase)
  @IsIn(PROMOTION_TARGETS)
  targetType!: (typeof PROMOTION_TARGETS)[number];

  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  targetId!: string;

  // One of the fixed lengths of what is promoted (1 or 2 days for a story, 3
  // or more for the rest) and budgets per day; the server works out the whole
  // budget, the amount charged.
  @ApiProperty({
    required: true,
    type: () => Number,
    enum: ALL_PROMOTION_DURATIONS_DAYS,
  })
  @IsDurationOnSale<CreatePromotionDto>((dto) => dto.targetType === 'story')
  durationDays!: number;

  @ApiProperty({
    required: true,
    type: () => Number,
    enum: PROMOTION_DAILY_BUDGETS_EUROS,
  })
  @IsIn(PROMOTION_DAILY_BUDGETS_EUROS)
  dailyBudget!: number;

  @ApiProperty({ required: false, type: () => String, enum: ['EUR'] })
  @IsOptional()
  @Transform(upperCase)
  @IsIn(['EUR'])
  currency?: string;

  // Countries the promotion is aimed at, from the closed list; none for
  // everywhere.
  @ApiProperty({
    required: false,
    type: () => [String],
    enum: COUNTRY_CODES,
    isArray: true,
    uniqueItems: true,
    maxItems: COUNTRY_CODES.length,
  })
  @IsOptional()
  @Transform(upperCaseEach)
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(COUNTRY_CODES.length)
  @IsIn(COUNTRY_CODES, { each: true })
  countries?: string[];

  // Those the people it reaches use the app in. Left out, by an app from
  // before it could be chosen, it is the one the buyer uses it in.
  @ApiProperty({
    required: false,
    enum: AD_LANGUAGES,
    isArray: true,
    uniqueItems: true,
    minItems: 1,
  })
  @ValidateIf(whenGiven)
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(AD_LANGUAGES, { each: true })
  languages?: AdLanguage[];

  // The buyer consents to start at once and acknowledges losing the right of
  // withdrawal; without it the purchase is refused.
  @ApiProperty({ required: true, type: () => Boolean })
  @Equals(true, { message: 'withdrawalConsent must be true' })
  withdrawalConsent!: true;
}

export class UpdatePromotionDto {
  @ApiProperty({
    required: false,
    type: () => [String],
    enum: COUNTRY_CODES,
    isArray: true,
    uniqueItems: true,
    maxItems: COUNTRY_CODES.length,
  })
  @IsOptional()
  @Transform(upperCaseEach)
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(COUNTRY_CODES.length)
  @IsIn(COUNTRY_CODES, { each: true })
  countries?: string[];

  @ApiProperty({
    required: false,
    enum: AD_LANGUAGES,
    isArray: true,
    uniqueItems: true,
    minItems: 1,
  })
  @ValidateIf(whenGiven)
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(AD_LANGUAGES, { each: true })
  languages?: AdLanguage[];

  @ApiProperty({ required: false, type: () => String })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiProperty({
    required: false,
    type: () => Number,
    enum: PROMOTION_DAILY_BUDGETS_EUROS,
  })
  @IsOptional()
  @IsIn(PROMOTION_DAILY_BUDGETS_EUROS)
  dailyBudget?: number;
}
