import {
  AD_DESTINATION_URL_MAX_LENGTH,
  AD_NAME_MAX_LENGTH,
  AD_PAYER_NAME_MAX_LENGTH,
} from '@circlesfera/shared';
import { ApiProperty, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { IsOneLine } from './one-line.js';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateAdDto {
  @ApiProperty({ type: () => String, maxLength: AD_NAME_MAX_LENGTH })
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(AD_NAME_MAX_LENGTH)
  @IsOneLine()
  name!: string;

  @ApiProperty({
    type: () => String,
    format: 'uuid',
    description: 'The published post of the Profile that the ad shows.',
  })
  @IsUUID()
  postId!: string;

  @ApiProperty({
    required: false,
    nullable: true,
    type: () => String,
    maxLength: AD_DESTINATION_URL_MAX_LENGTH,
    description:
      'The https address the ad leads to, only in a campaign for clicks on a link; null for none.',
  })
  @Transform(trimmed)
  @IsOptional()
  @IsString()
  @MaxLength(AD_DESTINATION_URL_MAX_LENGTH)
  destinationUrl?: string | null;

  @ApiProperty({
    required: false,
    nullable: true,
    type: () => String,
    maxLength: AD_PAYER_NAME_MAX_LENGTH,
    description: 'Who pays, when it is not the verified company; or null.',
  })
  @Transform(trimmed)
  @IsOptional()
  @IsString()
  @MaxLength(AD_PAYER_NAME_MAX_LENGTH)
  @IsOneLine()
  payerName?: string | null;

  @ApiProperty({
    type: () => Boolean,
    description: 'Whether the ad is political; always asked.',
  })
  @IsBoolean()
  political!: boolean;
}

// Only what changes; a null empties the destination or the payer, and is
// refused elsewhere.
export class UpdateAdDto extends PartialType(CreateAdDto, {
  skipNullProperties: false,
}) {}
