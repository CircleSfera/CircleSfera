import {
  AD_CAMPAIGN_COST_MAX_CENTS,
  AD_SETS_PER_CAMPAIGN_MAX,
  type AdSetLargerBudget,
  type RaiseAdBudgetInput,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsInt,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { PayAdCampaignDto } from './pay-ad-campaign.dto.js';

export class AdSetLargerBudgetDto implements AdSetLargerBudget {
  @ApiProperty({ type: () => String, format: 'uuid' })
  @IsUUID()
  id!: string;

  @ApiProperty({
    type: () => Number,
    maximum: AD_CAMPAIGN_COST_MAX_CENTS,
    description:
      'The new budget, of the kind the ad set has: integer cents of euro, VAT not included.',
  })
  @IsInt()
  // Anything larger could not be stored; the service checks the limits.
  @Min(0)
  @Max(2 ** 31 - 1)
  budgetCents!: number;
}

// The budgets wanted, never what they cost: the server works that out.
export class RaiseAdBudgetDto
  extends PayAdCampaignDto
  implements RaiseAdBudgetInput
{
  @ApiProperty({ type: () => [AdSetLargerBudgetDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(AD_SETS_PER_CAMPAIGN_MAX)
  @ArrayUnique((adSet: AdSetLargerBudgetDto) => adSet?.id)
  @ValidateNested({ each: true })
  @Type(() => AdSetLargerBudgetDto)
  adSets!: AdSetLargerBudgetDto[];
}
