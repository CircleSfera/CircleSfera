import { ApiProperty } from '@nestjs/swagger';
import type { Locale } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  SUPPORTED_LOCALES,
  toSupportedLocale,
} from '../../common/constants/locale.constants.js';

// The bodies the Help Desk sends to each contract, as its README writes
// them. Only these fields are taken (the application's ValidationPipe
// refuses any other), and each is bounded.

/** A reference to a requester, an agent or a case: an id of CircleSfera. */
const REF_MAX = 128;
/** The most references one call may ask about. */
const REFS_MAX = 1000;
const ADDRESS_MAX = 320;
const SUBJECT_MAX = 1000;
const TEXT_MAX = 50_000;
const DETAILS_MAX = 10_000;
/** A language tag: a language, then optional parts such as a region. */
const LOCALE_TAG = /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{1,8}){0,3}$/;
const LOCALE_TAG_MAX = 35;

/** A value that may be null, but is never left out. */
const nullable = ValidateIf((_dto, value) => value !== null);

const refs = (description: string) =>
  ApiProperty({
    description,
    type: () => [String],
    maxItems: REFS_MAX,
  });
const ref = (description: string, isNullable = false) =>
  ApiProperty({
    description,
    type: () => String,
    maxLength: REF_MAX,
    nullable: isNullable,
  });
const text = (maxLength: number, description?: string) =>
  ApiProperty({ description, type: () => String, maxLength });
const count = (description?: string) =>
  ApiProperty({ description, type: () => Number, minimum: 0 });

export class DescribeRequestersDto {
  @refs('The requesters asked about')
  @IsArray()
  @ArrayMaxSize(REFS_MAX)
  @IsString({ each: true })
  @Length(1, REF_MAX, { each: true })
  requesterRefs!: string[];
}

export class DescribeAgentsDto {
  @refs('The agents asked about')
  @IsArray()
  @ArrayMaxSize(REFS_MAX)
  @IsString({ each: true })
  @Length(1, REF_MAX, { each: true })
  agentRefs!: string[];
}

/** The agents a ticket can be given to: the call carries nothing. */
export class AssignableAgentsDto {}

export class RequesterRefDto {
  @ref('The requester')
  @IsString()
  @Length(1, REF_MAX)
  requesterRef!: string;
}

export class HandoverTicketDto {
  @ref('The ticket')
  @IsString()
  @Length(1, REF_MAX)
  id!: string;

  @ref('Who wrote in, or null when no account is behind the ticket', true)
  @nullable
  @IsString()
  @Length(1, REF_MAX)
  requesterRef!: string | null;

  @text(SUBJECT_MAX)
  @IsString()
  @MaxLength(SUBJECT_MAX)
  subject!: string;

  @text(TEXT_MAX)
  @IsString()
  @MaxLength(TEXT_MAX)
  message!: string;
}

export class OpenHandoverDto {
  @ApiProperty({ type: () => HandoverTicketDto })
  @IsObject()
  @ValidateNested()
  @Type(() => HandoverTicketDto)
  ticket!: HandoverTicketDto;
}

export class WithdrawHandoverDto {
  @ref('The case to take back')
  @IsString()
  @Length(1, REF_MAX)
  caseRef!: string;
}

export class HandoverCasesDto {
  @refs('The cases asked about')
  @IsArray()
  @ArrayMaxSize(REFS_MAX)
  @IsString({ each: true })
  @Length(1, REF_MAX, { each: true })
  caseRefs!: string[];
}

/** Every notice carries the id the Help Desk gave it. */
export class NoticeDto {
  @ApiProperty({
    description: 'The id of the notice; a repeat of it is not acted on',
    type: () => String,
    format: 'uuid',
  })
  @IsUUID()
  noticeId!: string;
}

/** What a notice says of a ticket. */
export class TicketNoticeDto {
  @ref('The ticket')
  @IsString()
  @Length(1, REF_MAX)
  id!: string;

  @count('The number requester and agent see')
  @IsInt()
  @Min(0)
  reference!: number;

  @text(SUBJECT_MAX)
  @IsString()
  @MaxLength(SUBJECT_MAX)
  subject!: string;

  @text(ADDRESS_MAX, "The requester's address")
  @IsString()
  @Length(1, ADDRESS_MAX)
  email!: string;

  @ref('Who wrote in, or null when no account is behind the ticket', true)
  @nullable
  @IsString()
  @Length(1, REF_MAX)
  requesterRef!: string | null;

  @text(
    ADDRESS_MAX,
    'The address their mail app answers to; empty while email in is off',
  )
  @IsString()
  @MaxLength(ADDRESS_MAX)
  replyTo!: string;

  @ApiProperty({
    description:
      'The language of a request sent without an account, when it gave one: a language tag, taken as the nearest language CircleSfera writes in',
    type: () => String,
    enum: SUPPORTED_LOCALES,
    maxLength: LOCALE_TAG_MAX,
    nullable: true,
    required: false,
  })
  // Any well-formed tag (en-GB, es-419) becomes a language CircleSfera
  // writes in, as the email of a request without an account takes it. Text
  // that is no tag CircleSfera can read becomes no language (the default
  // one): refusing it would have the notice sent again until it is given
  // up, and the requester would never get the answer. What is not text at
  // all stays as sent and is refused.
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    return value.length <= LOCALE_TAG_MAX && LOCALE_TAG.test(value)
      ? toSupportedLocale(value)
      : null;
  })
  @IsOptional()
  @IsIn(SUPPORTED_LOCALES)
  locale?: Locale | null;
}

export class AnswerNoticeDto extends NoticeDto {
  @ApiProperty({ type: () => TicketNoticeDto })
  @IsObject()
  @ValidateNested()
  @Type(() => TicketNoticeDto)
  ticket!: TicketNoticeDto;

  @text(TEXT_MAX, "The team's answer")
  @IsString()
  @MaxLength(TEXT_MAX)
  body!: string;
}

export class RemindNoticeDto extends NoticeDto {
  @ApiProperty({ type: () => TicketNoticeDto })
  @IsObject()
  @ValidateNested()
  @Type(() => TicketNoticeDto)
  ticket!: TicketNoticeDto;

  @count('In how many days the ticket is solved without an answer')
  @IsInt()
  @Min(0)
  solvedInDays!: number;
}

export class UnmatchedSenderNoticeDto extends NoticeDto {
  @text(ADDRESS_MAX, 'Who wrote to the reply address')
  @IsString()
  @Length(1, ADDRESS_MAX)
  address!: string;
}

/** Only the ticket's id and number; either may be unknown. */
export class OpenedTicketDto {
  @ref('The ticket, when known', true)
  @nullable
  @IsString()
  @Length(1, REF_MAX)
  id!: string | null;

  @ApiProperty({
    description: 'The number of the ticket, when known',
    type: () => Number,
    minimum: 0,
    nullable: true,
  })
  @ValidateIf((_dto, value) => value !== null)
  @IsInt()
  @Min(0)
  reference!: number | null;
}

export class TicketOpenedNoticeDto extends NoticeDto {
  @ApiProperty({ type: () => OpenedTicketDto })
  @IsObject()
  @ValidateNested()
  @Type(() => OpenedTicketDto)
  ticket!: OpenedTicketDto;
}

export class RequesterRepliedNoticeDto extends NoticeDto {
  @ApiProperty({ type: () => TicketNoticeDto })
  @IsObject()
  @ValidateNested()
  @Type(() => TicketNoticeDto)
  ticket!: TicketNoticeDto;
}

/** Counts only. */
export class EmailTroubleDto {
  @count('In the last hour: sent to no ticket')
  @IsInt()
  @Min(0)
  noTicket!: number;

  @count('In the last hour: sent by someone who is not the requester')
  @IsInt()
  @Min(0)
  senderMismatch!: number;

  @count('Kept unread for over 15 minutes')
  @IsInt()
  @Min(0)
  stuck!: number;
}

export class EmailInTroubleNoticeDto extends NoticeDto {
  @ApiProperty({ type: () => EmailTroubleDto })
  @IsObject()
  @ValidateNested()
  @Type(() => EmailTroubleDto)
  trouble!: EmailTroubleDto;
}

export class StaffActionNoticeDto extends NoticeDto {
  @ref('The member of staff who acted')
  @IsString()
  @Length(1, REF_MAX)
  agentRef!: string;

  @ref('What they acted on')
  @IsString()
  @Length(1, REF_MAX)
  targetId!: string;

  @text(DETAILS_MAX)
  @IsString()
  @MaxLength(DETAILS_MAX)
  details!: string;

  @ApiProperty({ enum: ['ticket', 'article'] })
  @IsIn(['ticket', 'article'])
  target!: 'ticket' | 'article';
}
