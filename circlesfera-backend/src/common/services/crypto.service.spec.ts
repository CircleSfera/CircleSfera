import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CryptoService } from './crypto.service.js';

describe('CryptoService', () => {
  let service: CryptoService;

  const mockConfigService = {
    get: vi.fn((key: string) => {
      if (key === 'ENCRYPTION_KEY') return 'test-32-character-secret-key!!!!';
      return null;
    }),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CryptoService,
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();

    service = module.get<CryptoService>(CryptoService);
    vi.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('gives the same fingerprint for the same value, purpose and key, and only then', () => {
    const key = CryptoService.deriveKey('test-32-character-secret-key!!!!');
    const other = CryptoService.deriveKey('other-32-character-secret-key!!!');
    const one = service.fingerprint('a', 'ana@example.com');

    expect(one).toMatch(/^[0-9a-f]{64}$/);
    expect(CryptoService.fingerprintWithKey('a', 'ana@example.com', key)).toBe(
      one,
    );
    expect(service.fingerprint('a', 'eva@example.com')).not.toBe(one);
    expect(service.fingerprint('b', 'ana@example.com')).not.toBe(one);
    expect(
      CryptoService.fingerprintWithKey('a', 'ana@example.com', other),
    ).not.toBe(one);
  });

  it('knows the fingerprints of the key in use and, while it is changed, of the one before', () => {
    const before = 'other-32-character-secret-key!!!';
    const changing = new CryptoService({
      get: (key: string) =>
        key === 'ENCRYPTION_KEY' ? 'test-32-character-secret-key!!!!' : before,
    } as never);
    const now = service.fingerprint('a', 'value');

    expect(service.knownFingerprints('a', 'value')).toEqual([now]);
    expect(changing.knownFingerprints('a', 'value')).toEqual([
      now,
      CryptoService.fingerprintWithKey(
        'a',
        'value',
        CryptoService.deriveKey(before),
      ),
    ]);
  });

  it('should refuse to boot without ENCRYPTION_KEY', async () => {
    await expect(
      Test.createTestingModule({
        providers: [
          CryptoService,
          {
            provide: ConfigService,
            useValue: { get: vi.fn(() => null) },
          },
        ],
      }).compile(),
    ).rejects.toThrow(/ENCRYPTION_KEY/);
  });

  describe('encrypt and decrypt', () => {
    it('should encrypt plaintext and decrypt back to original text', () => {
      const plaintext = 'Secret Message 123!';
      const encrypted = service.encrypt(plaintext);

      expect(encrypted).not.toBe(plaintext);
      expect(encrypted).toContain(':');

      const decrypted = service.decrypt(encrypted);
      expect(decrypted).toBe(plaintext);
    });

    it('should return empty/falsy text as-is', () => {
      expect(service.encrypt('')).toBe('');
      expect(service.decrypt('')).toBe('');
    });

    it('should return unencrypted text if format does not match AES-GCM tag structure', () => {
      const plain = 'unencrypted_string';
      expect(service.decrypt(plain)).toBe(plain);
    });

    it('should decrypt ciphertext produced with ENCRYPTION_KEY_LEGACY', async () => {
      const legacySecret = 'legacy-secret-key-32-chars-long!!';
      const currentSecret = 'test-32-character-secret-key!!!!';
      const legacyKey = CryptoService.deriveKey(legacySecret);
      const warned = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const ciphertext = CryptoService.encryptWithKey(
        'legacy message',
        legacyKey,
      );

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          CryptoService,
          {
            provide: ConfigService,
            useValue: {
              get: vi.fn((key: string) => {
                if (key === 'ENCRYPTION_KEY') return currentSecret;
                if (key === 'ENCRYPTION_KEY_LEGACY') return legacySecret;
                return null;
              }),
            },
          },
        ],
      }).compile();

      const withLegacy = module.get<CryptoService>(CryptoService);
      expect(withLegacy.decrypt(ciphertext)).toBe('legacy message');

      // What still depends on that key is said before anyone removes it.
      const said = warned.mock.calls.flat().join(' ');
      expect(said).toContain("the secrets of people's authenticator apps");
      expect(said).toContain('the authenticator secrets of the staff');
      expect(said).toContain('documents of company verifications');
      expect(said).toContain('Recovery codes made before the change');
      warned.mockRestore();
    });
  });
});
