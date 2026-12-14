import {
  NEW_USERNAME_PATTERN,
  NEW_USERNAME_RULE_MESSAGE,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { NotReservedUsername } from '../../common/dto/not-reserved-username.js';

export class CreateProfileDto {
  // The same rule as signing up (usernames.ts, shared).
  @ApiProperty({
    required: true,
    type: () => String,
    minLength: USERNAME_MIN_LENGTH,
    maxLength: USERNAME_MAX_LENGTH,
    pattern: NEW_USERNAME_PATTERN.source,
  })
  @IsString()
  @MinLength(USERNAME_MIN_LENGTH)
  @MaxLength(USERNAME_MAX_LENGTH)
  @Matches(NEW_USERNAME_PATTERN, { message: NEW_USERNAME_RULE_MESSAGE })
  @NotReservedUsername()
  username!: string;

  @ApiProperty({ required: false, type: () => String, maxLength: 50 })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  fullName?: string;

  @ApiProperty({ required: false, type: () => String, maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  bio?: string;

  @ApiProperty({ required: false, type: () => String, minLength: 1 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  avatar?: string;

  @ApiProperty({
    required: false,
    type: () => String,
    nullable: true,
    format: 'uri',
  })
  @IsOptional()
  @IsUrl()
  @ValidateIf(
    (o: CreateProfileDto) => o.website !== null && o.website !== undefined,
  )
  website?: string | null;

  @ApiProperty({
    required: false,
    type: () => String,
    nullable: true,
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  location?: string | null;

  @ApiProperty({ required: false, enum: ['PERSONAL', 'CREATOR', 'BUSINESS'] })
  @IsOptional()
  @IsIn(['PERSONAL', 'CREATOR', 'BUSINESS'])
  accountType?: 'PERSONAL' | 'CREATOR' | 'BUSINESS';
}
