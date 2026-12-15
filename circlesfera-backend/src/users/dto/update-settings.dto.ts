import { COUNTRY_CODES } from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  ValidateIf,
} from 'class-validator';

export enum VisibilityDto {
  PUBLIC = 'PUBLIC',
  FOLLOWERS = 'FOLLOWERS',
  PRIVATE = 'PRIVATE',
}

export enum ContentPreferenceDto {
  GENERAL = 'GENERAL',
  MATURE = 'MATURE',
}

export class UpdateSettingsDto {
  @ApiProperty({ required: false, enum: VisibilityDto })
  @IsEnum(VisibilityDto)
  @IsOptional()
  privacyLevel?: VisibilityDto;

  @ApiProperty({ required: false, enum: ContentPreferenceDto })
  @IsEnum(ContentPreferenceDto)
  @IsOptional()
  contentPreference?: ContentPreferenceDto;

  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  blurSensitiveContent?: boolean;

  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  emailNotifications?: boolean;

  // Off pauses every push of the Profile.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  pushNotifications?: boolean;

  // Push by group, for the Profile the session acts as.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  pushLikes?: boolean;

  // Comments and mentions.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  pushComments?: boolean;

  // New followers and follow requests.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  pushFollows?: boolean;

  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  pushMessages?: boolean;

  // Live broadcasts of Profiles the person follows.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  pushLive?: boolean;

  // Whether the Profile's stories are kept in its archive when their 24
  // hours end. Off, a story that ends while it is off is erased, unless it
  // is in a highlight; what the archive holds already stays.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  saveStoriesToArchive?: boolean;

  // Whether others may share this Profile's posts and Frames to their
  // stories. Off stops new shares only.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  allowStoryShares?: boolean;

  // Whether search engines may list the Profile's public photos and videos
  // (PD-095, amended). Only a Creator or Business Profile of an adult has
  // it; for any other Profile it is refused.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  postsInSearchEngines?: boolean;

  // Who may mention this Profile, and who may tag it: everyone, the
  // Profiles it follows, or nobody.
  @ApiProperty({ required: false, enum: ['EVERYONE', 'FOLLOWING', 'NOBODY'] })
  @IsIn(['EVERYONE', 'FOLLOWING', 'NOBODY'])
  @IsOptional()
  mentionsFrom?: 'EVERYONE' | 'FOLLOWING' | 'NOBODY';

  @ApiProperty({ required: false, enum: ['EVERYONE', 'FOLLOWING', 'NOBODY'] })
  @IsIn(['EVERYONE', 'FOLLOWING', 'NOBODY'])
  @IsOptional()
  tagsFrom?: 'EVERYONE' | 'FOLLOWING' | 'NOBODY';

  // Tags wait for the Profile's approval before they show on its profile.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  manualTagApproval?: boolean;

  // Whether Profiles it does not follow may start a chat with it.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  messageRequests?: boolean;

  // The newsletter about CircleSfera, apart from the email notices.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  newsletter?: boolean;

  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @IsOptional()
  isOnboarded?: boolean;

  // The country the person says they are in, from the closed list; null goes
  // back to the country of the network at sign-up.
  @ApiProperty({
    required: false,
    type: () => String,
    nullable: true,
    enum: COUNTRY_CODES,
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.toUpperCase() : value,
  )
  @ValidateIf((o: UpdateSettingsDto) => o.country !== null)
  @IsIn(COUNTRY_CODES)
  country?: string | null;
}
