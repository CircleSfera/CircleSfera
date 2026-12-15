import { LEGAL_NOTICE_SEEN } from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { IsIn, ValidateIf } from 'class-validator';

// Which notice the app showed. The app of today sends LEGAL_NOTICE_SEEN, the
// notice with its latest revision. An app bundle from before revisions sends
// nothing: it showed the notice in its first words, so only the version is
// recorded, and the app of today tells that person the revision once more.
export class MarkLegalNoticeSeenDto {
  @ApiProperty({ required: false, enum: [LEGAL_NOTICE_SEEN] })
  @ValidateIf((_dto, value) => value !== undefined)
  @IsIn([LEGAL_NOTICE_SEEN])
  seen?: string;
}
