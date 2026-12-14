import {
  BUSINESS_CATEGORIES,
  BUSINESS_CONTACT_EMAIL_MAX,
  BUSINESS_CONTACT_PHONE_PATTERN,
  type BusinessCategory,
  CREATOR_CATEGORIES,
  type CreatorCategory,
  USERNAME_CHARACTERS_PATTERN,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
} from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  PROFILE_ACCENT_COLORS,
  type ProfileAccentColor,
} from '../../common/constants/profile-personalization.constants.js';
import { PlaceInputDto } from '../../common/dto/place-input.dto.js';

export class UpdateProfileDto {
  // What every username is made of, the Profile's own old name included,
  // which the settings form sends back as it is. A new name must also follow
  // the rule of a new one (NEW_USERNAME_PATTERN): ProfilesService checks it
  // only when the name changes, as it does reserved names.
  @ApiProperty({
    required: false,
    type: () => String,
    minLength: USERNAME_MIN_LENGTH,
    maxLength: USERNAME_MAX_LENGTH,
    pattern: USERNAME_CHARACTERS_PATTERN.source,
  })
  @IsOptional()
  @IsString()
  @MinLength(USERNAME_MIN_LENGTH)
  @MaxLength(USERNAME_MAX_LENGTH)
  @Matches(USERNAME_CHARACTERS_PATTERN, {
    message: 'Username can only contain letters, numbers, dots and underscores',
  })
  username?: string;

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
  @ValidateIf((o: UpdateProfileDto) => o.website !== null)
  website?: string | null;

  @ApiProperty({ required: false, type: () => Boolean })
  @IsOptional()
  @IsBoolean()
  isPrivate?: boolean;

  // Chosen by the user; no platform plan is required for Creator or Business.
  @ApiProperty({ required: false, enum: ['PERSONAL', 'CREATOR', 'BUSINESS'] })
  @IsOptional()
  @IsIn(['PERSONAL', 'CREATOR', 'BUSINESS'])
  accountType?: 'PERSONAL' | 'CREATOR' | 'BUSINESS';

  // Colour of the Profile page, from the closed list; null goes back to the
  // colour of the app. Choosing one needs the Elite Creator or Business plan.
  @ApiProperty({ required: false, nullable: true, enum: PROFILE_ACCENT_COLORS })
  @IsOptional()
  @ValidateIf((o: UpdateProfileDto) => o.accentColor !== null)
  @IsIn(PROFILE_ACCENT_COLORS)
  accentColor?: ProfileAccentColor | null;

  // The kind of creator a Creator Profile says it is; null removes it.
  // Only a Creator Profile can set one (the service checks).
  @ApiProperty({ required: false, nullable: true, enum: CREATOR_CATEGORIES })
  @IsOptional()
  @ValidateIf((o: UpdateProfileDto) => o.creatorCategory !== null)
  @IsIn(CREATOR_CATEGORIES)
  creatorCategory?: CreatorCategory | null;

  // How a Business Profile presents itself. Each is optional; null removes
  // it. Only a Business Profile can set one (the service checks).
  @ApiProperty({ required: false, nullable: true, enum: BUSINESS_CATEGORIES })
  @IsOptional()
  @ValidateIf((o: UpdateProfileDto) => o.businessCategory !== null)
  @IsIn(BUSINESS_CATEGORIES)
  businessCategory?: BusinessCategory | null;

  @ApiProperty({
    required: false,
    nullable: true,
    type: () => String,
    format: 'email',
    maxLength: BUSINESS_CONTACT_EMAIL_MAX,
  })
  @IsOptional()
  @ValidateIf((o: UpdateProfileDto) => o.contactEmail !== null)
  @IsString()
  @MaxLength(BUSINESS_CONTACT_EMAIL_MAX)
  @IsEmail()
  contactEmail?: string | null;

  @ApiProperty({
    required: false,
    nullable: true,
    type: () => String,
    pattern: BUSINESS_CONTACT_PHONE_PATTERN.source,
  })
  @IsOptional()
  @ValidateIf((o: UpdateProfileDto) => o.contactPhone !== null)
  @IsString()
  @Matches(BUSINESS_CONTACT_PHONE_PATTERN, {
    message: 'contactPhone must be a + followed by 8 to 15 digits',
  })
  contactPhone?: string | null;

  // The business's address, chosen with the place search; null removes it.
  @ApiProperty({ required: false, nullable: true, type: () => PlaceInputDto })
  @IsOptional()
  @ValidateIf((o: UpdateProfileDto) => o.businessPlace !== null)
  @ValidateNested()
  @Type(() => PlaceInputDto)
  businessPlace?: PlaceInputDto | null;
}
