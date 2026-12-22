import { LEGAL_NOTICE_SEEN } from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { IsIn, ValidateIf } from 'class-validator';

// Which notice the app showed. The app of today sends LEGAL_NOTICE_SEEN, the
// notice with its latest revision. An old app bundle sends nothing: which
// notice it showed is not known, so nothing is recorded.
export class MarkLegalNoticeSeenDto {
  @ApiProperty({ required: false, enum: [LEGAL_NOTICE_SEEN] })
  @ValidateIf((_dto, value) => value !== undefined)
  @IsIn([LEGAL_NOTICE_SEEN])
  seen?: string;
}
