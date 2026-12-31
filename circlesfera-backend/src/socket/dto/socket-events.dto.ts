import { ApiProperty } from '@nestjs/swagger';
import {
  IsDefined,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class TypingEventDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  conversationId!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  recipientId!: string;
}

export class SendReactionDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  messageId!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  conversationId!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 32 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  reaction!: string;
}

export class MarkReadDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  conversationId!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  recipientId!: string;
}

export class CallInviteDto {
  @ApiProperty({ required: false, type: () => String, maxLength: 64 })
  @IsString()
  @IsOptional()
  @MaxLength(64)
  targetId?: string;

  @ApiProperty({ required: false, type: () => String, maxLength: 64 })
  @IsString()
  @IsOptional()
  @MaxLength(64)
  recipientId?: string;

  @ApiProperty({ required: false, enum: ['audio', 'video'] })
  @IsOptional()
  @IsIn(['audio', 'video'])
  type?: 'audio' | 'video';
}

export class CallAcceptDeclineDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  callerId!: string;

  // Made by the device that answers, which sends the same one if it has to
  // say so again from another connection.
  @ApiProperty({ required: false, type: () => String, maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  answerId?: string;
}

export class CallSignalDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  targetId!: string;

  // Passed on as it is to the other side of the call; its size is bounded
  // where it is sent.
  @ApiProperty({ required: true, type: () => Object })
  @IsDefined()
  signal!: unknown;
}

export class CallHangupDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  targetId!: string;

  // The pass of the call, for one hung up while there was no connection.
  @ApiProperty({ required: false, type: () => String, maxLength: 64 })
  @IsString()
  @IsOptional()
  @MaxLength(64)
  callId?: string;

  @ApiProperty({ required: false, type: () => String, maxLength: 64 })
  @IsString()
  @IsOptional()
  @MaxLength(64)
  pass?: string;
}

export class CallPassDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  callId!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  pass!: string;
}

export class LiveStreamIdDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  streamId!: string;
}

export class LiveChatDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  streamId!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 500 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  message!: string;
}

export class LivePinCommentDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  streamId!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  commentId!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 500 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  message!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 100 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  username!: string;

  @ApiProperty({ required: false, type: () => String, maxLength: 2048 })
  @IsString()
  @IsOptional()
  @MaxLength(2048)
  avatar?: string | null;
}

export class LiveDeleteCommentDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  streamId!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  commentId!: string;
}

export class LiveReactionDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  streamId!: string;

  @ApiProperty({ required: false, type: () => String, maxLength: 32 })
  @IsString()
  @IsOptional()
  @MaxLength(32)
  reaction?: string;
}

export class LiveAskQuestionDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  streamId!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 500 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  question!: string;

  // The app sends who asks; the server takes them from the session instead.
  @ApiProperty({ required: false, type: () => String, maxLength: 100 })
  @IsString()
  @IsOptional()
  @MaxLength(100)
  username?: string;

  @ApiProperty({ required: false, type: () => String, maxLength: 2048 })
  @IsString()
  @IsOptional()
  @MaxLength(2048)
  avatar?: string | null;
}

export class LiveHighlightQuestionDto {
  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  streamId!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  questionId!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 500 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  question!: string;

  @ApiProperty({ required: true, type: () => String, maxLength: 100 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  username!: string;

  @ApiProperty({ required: false, type: () => String, maxLength: 2048 })
  @IsString()
  @IsOptional()
  @MaxLength(2048)
  avatar?: string | null;
}
