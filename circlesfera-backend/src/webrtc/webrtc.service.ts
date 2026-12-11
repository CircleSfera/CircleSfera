import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';

@Injectable()
export class WebrtcService {
  private readonly logger = new Logger(WebrtcService.name);

  constructor(private configService: ConfigService) {}

  // The relay servers of CircleSfera's provider (Metered), or none. A
  // public server of a third party is never given: it would learn who calls
  // whom from where. With none the app tries a direct connection, and a call
  // that cannot connect ends.
  async getIceServers(): Promise<unknown[]> {
    const domain = this.configService.get<string>('METERED_DOMAIN');
    const secretKey = this.configService.get<string>('METERED_SECRET_KEY');

    if (!domain || !secretKey) {
      this.logger.warn(
        'Metered.ca credentials not found: no relay servers given',
      );
      return [];
    }

    try {
      // Metered.ca API format: https://<domain>/api/v1/turn/credentials?apiKey=<key>
      const response = await axios.get(
        `https://${domain}/api/v1/turn/credentials?apiKey=${secretKey}`,
        { timeout: 5_000 },
      );

      return Array.isArray(response.data) ? response.data : [];
    } catch (error) {
      // The message only: the request's address carries the key.
      this.logger.error(
        `Failed to fetch TURN credentials from Metered.ca: no relay servers given (${
          axios.isAxiosError(error)
            ? (error.response?.status ?? error.code ?? 'no response')
            : 'unexpected error'
        })`,
      );
      return [];
    }
  }
}
