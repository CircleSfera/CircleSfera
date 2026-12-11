import {
  COMPANY_REGISTRATION_NUMBER_MAX,
  COUNTRY_CODES,
  type CompanyDetailsDto as SharedCompanyDetailsDto,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { $Enums } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { LEGAL_NAME_MAX } from '../company-verification.constants.js';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

// A number as typed may carry spaces, dots and dashes, and a VAT number its
// two-letter prefix: room for them before they are taken out.
const TAX_ID_INPUT_MAX = 30;
const REGISTRATION_NUMBER_INPUT_MAX = COMPANY_REGISTRATION_NUMBER_MAX + 20;

// The company of an application: its kind, legal name, country (Spain when
// left out), the number that identifies it there and, for a company, its
// website's domain. Which number is required, and its format, depends on the
// country: CompanyVerificationService checks it (company-identifiers.ts).
export class CompanyDetailsDto implements SharedCompanyDetailsDto {
  @ApiProperty({ required: true, enum: $Enums.CompanyKind })
  @IsEnum($Enums.CompanyKind)
  kind!: $Enums.CompanyKind;

  @ApiProperty({ required: true, maxLength: LEGAL_NAME_MAX })
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(LEGAL_NAME_MAX)
  legalName!: string;

  @ApiProperty({
    required: false,
    enum: COUNTRY_CODES,
    description: 'Where the company is registered; Spain when left out.',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsOptional()
  @IsIn(COUNTRY_CODES)
  country?: string;

  @ApiProperty({
    required: false,
    nullable: true,
    maxLength: TAX_ID_INPUT_MAX,
    description:
      'In the EU, the VAT number, with or without its prefix (in Spain the CIF, NIF or NIE).',
  })
  @Transform(trimmed)
  @IsOptional()
  @IsString()
  @MaxLength(TAX_ID_INPUT_MAX)
  taxId?: string | null;

  @ApiProperty({
    required: false,
    nullable: true,
    maxLength: REGISTRATION_NUMBER_INPUT_MAX,
    description: 'Outside the EU, the tax or registration number.',
  })
  @Transform(trimmed)
  @IsOptional()
  @IsString()
  @MaxLength(REGISTRATION_NUMBER_INPUT_MAX)
  registrationNumber?: string | null;

  @ApiProperty({
    required: false,
    nullable: true,
    format: 'date',
    description:
      'The day the registry document was issued; required outside the EU.',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  registryDocumentIssuedOn?: string | null;

  @ApiProperty({ required: false, nullable: true, maxLength: 253 })
  @Transform(trimmed)
  @IsOptional()
  @IsString()
  @MaxLength(253)
  domain?: string | null;
}
