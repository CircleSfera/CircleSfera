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

// A field left out is not changed, but every field except `country` is a
// column that cannot be empty: null is refused (400), never written. That
// is why these fields are validated when sent rather than @IsOptional(),
// which lets null through.
const sent = (_dto: object, value: unknown) => value !== undefined;

export class UpdateSettingsDto {
  @ApiProperty({ required: false, enum: VisibilityDto })
  @IsEnum(VisibilityDto)
  @ValidateIf(sent)
  privacyLevel?: VisibilityDto;

  @ApiProperty({ required: false, enum: ContentPreferenceDto })
  @IsEnum(ContentPreferenceDto)
  @ValidateIf(sent)
  contentPreference?: ContentPreferenceDto;

  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
  blurSensitiveContent?: boolean;

  // Decides no email, and the app does not show it. Still taken from an app that
  // has not been updated.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
  emailNotifications?: boolean;

  // Off pauses every push of the Profile.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
  pushNotifications?: boolean;

  // Push by group, for the Profile the session acts as.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
  pushLikes?: boolean;

  // Comments and mentions.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
  pushComments?: boolean;

  // New followers and follow requests.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
  pushFollows?: boolean;

  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
  pushMessages?: boolean;

  // Live broadcasts of Profiles the person follows.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
  pushLive?: boolean;

  // Whether the Profile's stories are kept in its archive when their 24
  // hours end. Off, a story that ends while it is off is erased, unless it
  // is in a highlight; what the archive holds already stays.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
  saveStoriesToArchive?: boolean;

  // Whether others may share this Profile's posts and Frames to their
  // stories. Off stops new shares only.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
  allowStoryShares?: boolean;

  // Whether search engines may list the Profile's public photos and videos
  // Only a Creator or Business Profile of someone 18 or
  // older has it; for any other Profile it is refused.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
  postsInSearchEngines?: boolean;

  // Who may mention this Profile, and who may tag it: everyone, the
  // Profiles it follows, or nobody.
  @ApiProperty({ required: false, enum: ['EVERYONE', 'FOLLOWING', 'NOBODY'] })
  @IsIn(['EVERYONE', 'FOLLOWING', 'NOBODY'])
  @ValidateIf(sent)
  mentionsFrom?: 'EVERYONE' | 'FOLLOWING' | 'NOBODY';

  @ApiProperty({ required: false, enum: ['EVERYONE', 'FOLLOWING', 'NOBODY'] })
  @IsIn(['EVERYONE', 'FOLLOWING', 'NOBODY'])
  @ValidateIf(sent)
  tagsFrom?: 'EVERYONE' | 'FOLLOWING' | 'NOBODY';

  // Tags wait for the Profile's approval before they show on its profile.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
  manualTagApproval?: boolean;

  // Whether Profiles it does not follow may start a chat with it.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
  messageRequests?: boolean;

  // The newsletter about CircleSfera, apart from the email notices.
  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
  newsletter?: boolean;

  @ApiProperty({ required: false, type: () => Boolean })
  @IsBoolean()
  @ValidateIf(sent)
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
