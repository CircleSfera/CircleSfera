import {
  COMPANY_PROOF_REASONS,
  COMPANY_PROOF_SEARCH_MIN,
  type CompanyProofReason,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

const SEARCH_MAX = 100;

// What staff look for among the kept verifications. It travels in the body:
// it may be a person's name, which an address would leave in the logs.
export class SearchKeptCompaniesDto {
  @ApiProperty({
    minLength: COMPANY_PROOF_SEARCH_MIN,
    maxLength: SEARCH_MAX,
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(COMPANY_PROOF_SEARCH_MIN)
  @MaxLength(SEARCH_MAX)
  text!: string;

  // The last one already seen, to read those that follow it.
  @ApiProperty({ required: false, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  after?: string;
}

// Why staff open what is kept.
export class OpenKeptCompanyDto {
  @ApiProperty({ enum: COMPANY_PROOF_REASONS })
  @IsIn(COMPANY_PROOF_REASONS)
  reason!: CompanyProofReason;
}
