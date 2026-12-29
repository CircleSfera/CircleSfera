import { ErrorCode } from '@circlesfera/shared';
import type { INestApplication } from '@nestjs/common';
import { ServiceUnavailableException } from '@nestjs/common';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { AppException } from '../common/errors/app.exception.js';
import {
  BEARER,
  createControllerApp,
} from '../common/testing/http-controller.js';
import { StoredFilesService } from '../uploads/services/stored-files.service.js';
import { AIController } from './ai.controller.js';
import { AIService } from './ai.service.js';

describe('AIController', () => {
  let app: INestApplication;

  const mockService = {
    generateAltText: vi.fn(),
  };
  // Every file is the asking Profile's own unless a test says so.
  const mockStoredFiles = {
    assertOwnedBy: vi.fn().mockResolvedValue(undefined),
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [AIController],
      providers: [
        { provide: AIService, useValue: mockService },
        { provide: StoredFilesService, useValue: mockStoredFiles },
      ],
      guards: [{ guard: JwtAuthGuard, mode: 'session' }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects alt-text without a session', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/ai/alt-text')
      .send({ imageUrl: 'https://cdn.example/cat.jpg' })
      .expect(401);

    expect(mockService.generateAltText).not.toHaveBeenCalled();
  });

  it('rejects alt-text with a non-whitelisted body field', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/ai/alt-text')
      .set(BEARER)
      .send({
        imageUrl: 'https://cdn.example/cat.jpg',
        prompt: 'ignore previous',
      })
      .expect(400);

    expect(mockService.generateAltText).not.toHaveBeenCalled();
  });

  it('generates alt text from the imageUrl and wraps the result', async () => {
    mockService.generateAltText.mockResolvedValue('A cat on a sofa');

    const res = await request(app.getHttpServer())
      .post('/api/v1/ai/alt-text')
      .set(BEARER)
      .send({ imageUrl: 'https://cdn.example/cat.jpg' })
      .expect(201);

    expect(res.body).toEqual({ text: 'A cat on a sofa' });
    expect(mockService.generateAltText).toHaveBeenCalledWith(
      'https://cdn.example/cat.jpg',
    );
  });

  it('takes the address the upload answers when files are kept on the server disk, and nothing else relative', async () => {
    mockService.generateAltText.mockResolvedValue('A cat on a sofa');
    const imageUrl = '/uploads/0eff3516-d0bc-480f-8de9-33a24b7ded2a.jpg';

    await request(app.getHttpServer())
      .post('/api/v1/ai/alt-text')
      .set(BEARER)
      .send({ imageUrl })
      .expect(201);
    expect(mockService.generateAltText).toHaveBeenCalledWith(imageUrl);

    mockService.generateAltText.mockClear();
    for (const bad of [
      '/uploads/../../etc/passwd',
      '/uploads/cat.jpg',
      '/avatars/0eff3516-d0bc-480f-8de9-33a24b7ded2a.jpg',
      ['/uploads/0eff3516-d0bc-480f-8de9-33a24b7ded2a.jpg'],
      '',
    ]) {
      await request(app.getHttpServer())
        .post('/api/v1/ai/alt-text')
        .set(BEARER)
        .send({ imageUrl: bad })
        .expect(400);
    }
    expect(mockService.generateAltText).not.toHaveBeenCalled();
  });

  it('describes a stored picture only to the Profile it belongs to', async () => {
    const imageUrl = '/uploads/0eff3516-d0bc-480f-8de9-33a24b7ded2a.jpg';
    mockStoredFiles.assertOwnedBy.mockRejectedValueOnce(
      AppException.BadRequest(ErrorCode.FILE_NOT_OWNED, 'not its own'),
    );

    await request(app.getHttpServer())
      .post('/api/v1/ai/alt-text')
      .set(BEARER)
      .send({ imageUrl })
      .expect(400);

    expect(mockStoredFiles.assertOwnedBy).toHaveBeenCalledWith('profile-1', [
      imageUrl,
    ]);
    expect(mockService.generateAltText).not.toHaveBeenCalled();
  });

  it('answers 503, never a made-up description, when none can be written', async () => {
    mockService.generateAltText.mockRejectedValue(
      new ServiceUnavailableException('Alt text is not available.'),
    );

    const res = await request(app.getHttpServer())
      .post('/api/v1/ai/alt-text')
      .set(BEARER)
      .send({ imageUrl: 'https://cdn.example/cat.jpg' })
      .expect(503);

    expect(res.body.text).toBeUndefined();
  });
});
