import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import axios from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WebrtcService } from './webrtc.service.js';

vi.mock('axios');

describe('WebrtcService', () => {
  let service: WebrtcService;
  let mockConfigService: { get: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    mockConfigService = {
      get: vi.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WebrtcService,
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
      ],
    }).compile();

    service = module.get<WebrtcService>(WebrtcService);
    vi.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getIceServers', () => {
    it('gives no servers, and no public server of a third party, when credentials are not configured', async () => {
      mockConfigService.get.mockReturnValue(undefined);

      const servers = await service.getIceServers();
      expect(servers).toEqual([]);
      expect(axios.get).not.toHaveBeenCalled();
    });

    it('should fetch and return TURN credentials from Metered.ca when configured', async () => {
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'METERED_DOMAIN') return 'test.metered.live';
        if (key === 'METERED_SECRET_KEY') return 'secret-key-123';
        return null;
      });

      const mockData = [
        { urls: 'turn:turn.metered.ca:443', username: 'u', credential: 'c' },
      ];
      vi.mocked(axios.get).mockResolvedValueOnce({ data: mockData });

      const servers = await service.getIceServers();
      expect(axios.get).toHaveBeenCalledWith(
        'https://test.metered.live/api/v1/turn/credentials?apiKey=secret-key-123',
        { timeout: 5_000 },
      );
      expect(servers).toEqual(mockData);
    });

    it('gives no servers, and no public server of a third party, when Metered.ca fails, and logs no key', async () => {
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'METERED_DOMAIN') return 'test.metered.live';
        if (key === 'METERED_SECRET_KEY') return 'secret-key-123';
        return null;
      });
      const logged = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      // An error that carries the request's address, key included.
      vi.mocked(axios.get).mockRejectedValueOnce(
        Object.assign(new Error('Network error'), {
          config: {
            url: 'https://test.metered.live/api/v1/turn/credentials?apiKey=secret-key-123',
          },
        }),
      );

      const servers = await service.getIceServers();
      expect(servers).toEqual([]);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logged.mock.calls)).not.toContain('secret-key-123');
      logged.mockRestore();
    });

    it('gives no servers when Metered.ca answers with something else than a list', async () => {
      mockConfigService.get.mockImplementation((key: string) => {
        if (key === 'METERED_DOMAIN') return 'test.metered.live';
        if (key === 'METERED_SECRET_KEY') return 'secret-key-123';
        return null;
      });
      vi.mocked(axios.get).mockResolvedValueOnce({ data: { error: 'x' } });

      await expect(service.getIceServers()).resolves.toEqual([]);
    });
  });
});
