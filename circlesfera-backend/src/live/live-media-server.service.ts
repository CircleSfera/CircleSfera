import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EgressClient, RoomServiceClient } from 'livekit-server-sdk';
import { liveKitApiUrl } from './livekit-api-url.js';

// The way to the live service: its rooms and its recorder.
@Injectable()
export class LiveMediaServer {
  private egressClient?: EgressClient;
  private roomClient?: RoomServiceClient;

  constructor(private readonly config: ConfigService) {}

  apiUrl(): string {
    return liveKitApiUrl(this.config);
  }

  credentials(): [string, string] {
    return [
      this.config.get<string>('LIVEKIT_API_KEY') ?? '',
      this.config.get<string>('LIVEKIT_API_SECRET') ?? '',
    ];
  }

  egress(): EgressClient {
    this.egressClient ??= new EgressClient(
      this.apiUrl(),
      ...this.credentials(),
    );
    return this.egressClient;
  }

  rooms(): RoomServiceClient {
    this.roomClient ??= new RoomServiceClient(
      this.apiUrl(),
      ...this.credentials(),
    );
    return this.roomClient;
  }
}
