import {
  AD_LANGUAGES,
  type AdLanguage,
  COUNTRY_CODES,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import {
  PROMOTION_DAILY_BUDGETS_EUROS,
  PROMOTION_DURATIONS_DAYS,
} from '../../common/constants/promotion.constants.js';

// A list comes in the query as one text separated by commas.
const listOf =
  (as: (code: string) => string) =>
  ({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map((code) => as(code.trim()))
          .filter(Boolean)
      : value;

/** The choices a promotion is bought with, to estimate its reach. */
export class EstimatePromotionReachDto {
  @ApiProperty({ required: true, enum: PROMOTION_DAILY_BUDGETS_EUROS })
  @Type(() => Number)
  @IsIn(PROMOTION_DAILY_BUDGETS_EUROS)
  dailyBudget!: number;

  @ApiProperty({ required: true, enum: PROMOTION_DURATIONS_DAYS })
  @Type(() => Number)
  @IsIn(PROMOTION_DURATIONS_DAYS)
  durationDays!: number;

  // Countries separated by commas, from the closed list; none for everywhere.
  @ApiProperty({ required: false, type: String })
  @IsOptional()
  @Transform(listOf((code) => code.toUpperCase()))
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(COUNTRY_CODES.length)
  @IsIn(COUNTRY_CODES, { each: true })
  countries?: string[];

  // Languages separated by commas; none for the one of the buyer.
  @ApiProperty({ required: false, type: String })
  @IsOptional()
  @Transform(listOf((code) => code.toLowerCase()))
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(AD_LANGUAGES, { each: true })
  languages?: AdLanguage[];

  // The post to promote, one's own: whether it can be, and to whom.
  @ApiProperty({ required: false, type: () => String, maxLength: 64 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  postId?: string;
}
