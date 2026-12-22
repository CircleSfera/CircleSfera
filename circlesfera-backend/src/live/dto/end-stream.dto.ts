import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

// Which live to end. The host may have started another on a second device,
// which ends the first: the first app, whose video then stops, must not take
// the new one down. An app that does not say ends whatever the host has on
// air.
export class EndStreamDto {
  @ApiProperty({ required: false, type: () => String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  streamId?: string;
}
