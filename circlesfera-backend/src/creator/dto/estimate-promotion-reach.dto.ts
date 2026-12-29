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
  ValidateBy,
} from 'class-validator';
import { PROMOTION_DAILY_BUDGETS_EUROS } from '../../common/constants/promotion.constants.js';
import {
  ALL_PROMOTION_DURATIONS_DAYS,
  IsDurationOnSale,
} from './promotion-duration.validator.js';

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

  // 1 or 2 days with a story, 3 or more otherwise.
  @ApiProperty({ required: true, enum: ALL_PROMOTION_DURATIONS_DAYS })
  @Type(() => Number)
  @IsDurationOnSale<EstimatePromotionReachDto>(
    (dto) => dto.storyId !== undefined,
  )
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

  // Or the story, one's own: never both.
  @ApiProperty({ required: false, type: () => String, maxLength: 64 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @ValidateBy({
    name: 'isOnlyTarget',
    validator: {
      validate: (_value, args) =>
        (args?.object as EstimatePromotionReachDto | undefined)?.postId ===
        undefined,
      defaultMessage: () => 'postId and storyId cannot be given together',
    },
  })
  storyId?: string;
}
