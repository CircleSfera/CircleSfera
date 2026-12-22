import { LEGAL_NOTICES } from '@circlesfera/shared';
import { ApiProperty } from '@nestjs/swagger';
import { IsIn, ValidateIf } from 'class-validator';

// Which notice the app showed: the one it was built with, which in an app
// not updated since the texts changed is an earlier one. An app from before
// notices had names sends nothing: which it showed is not known, so nothing
// is recorded.
export class MarkLegalNoticeSeenDto {
  @ApiProperty({ required: false, enum: LEGAL_NOTICES })
  @ValidateIf((_dto, value) => value !== undefined)
  @IsIn(LEGAL_NOTICES)
  seen?: string;
}
