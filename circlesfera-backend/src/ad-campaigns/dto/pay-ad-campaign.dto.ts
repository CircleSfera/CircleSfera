import {
  AD_BILLING_CITY_MAX_LENGTH,
  AD_BILLING_LINE_MAX_LENGTH,
  AD_BILLING_POSTAL_CODE_MAX_LENGTH,
  type AdBillingAddress,
  type PayAdCampaignInput,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDefined,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { IsOneLine } from './one-line.js';

const Trimmed = () =>
  Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

// Where the company is. Its country is not asked for here: it is the one its
// verification proved.
export class AdBillingAddressDto implements AdBillingAddress {
  @ApiProperty({ type: () => String, maxLength: AD_BILLING_LINE_MAX_LENGTH })
  @Trimmed()
  @IsString()
  @IsNotEmpty()
  @MaxLength(AD_BILLING_LINE_MAX_LENGTH)
  @IsOneLine()
  line1!: string;

  @ApiProperty({
    type: () => String,
    required: false,
    maxLength: AD_BILLING_LINE_MAX_LENGTH,
  })
  @Trimmed()
  @IsOptional()
  @IsString()
  @MaxLength(AD_BILLING_LINE_MAX_LENGTH)
  @IsOneLine()
  line2?: string;

  @ApiProperty({ type: () => String, maxLength: AD_BILLING_CITY_MAX_LENGTH })
  @Trimmed()
  @IsString()
  @IsNotEmpty()
  @MaxLength(AD_BILLING_CITY_MAX_LENGTH)
  @IsOneLine()
  city!: string;

  @ApiProperty({
    type: () => String,
    required: false,
    maxLength: AD_BILLING_POSTAL_CODE_MAX_LENGTH,
    description: 'Left out only where the country has none.',
  })
  @Trimmed()
  @IsOptional()
  @IsString()
  @MaxLength(AD_BILLING_POSTAL_CODE_MAX_LENGTH)
  @IsOneLine()
  postalCode?: string;

  @ApiProperty({
    type: () => String,
    required: false,
    maxLength: AD_BILLING_CITY_MAX_LENGTH,
  })
  @Trimmed()
  @IsOptional()
  @IsString()
  @MaxLength(AD_BILLING_CITY_MAX_LENGTH)
  @IsOneLine()
  state?: string;
}

// Never an amount: the server works it out from the campaign.
export class PayAdCampaignDto implements PayAdCampaignInput {
  @ApiProperty({
    type: () => String,
    description: 'The version of the advertising terms the person accepts.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  termsVersion!: string;

  @ApiProperty({ type: () => AdBillingAddressDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AdBillingAddressDto)
  address!: AdBillingAddressDto;
}
