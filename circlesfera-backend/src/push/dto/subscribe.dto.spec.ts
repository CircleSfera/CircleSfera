import { ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { PushController } from '../push.controller.js';
import { SubscribePushDto } from './subscribe.dto.js';

describe('SubscribePushDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  const transform = (body: unknown) =>
    pipe.transform(body, {
      type: 'body',
      metatype: SubscribePushDto,
    });

  it('accepts a browser PushSubscriptionJSON including expirationTime', async () => {
    const result = await transform({
      endpoint: 'https://push.example.com/abc',
      expirationTime: null,
      keys: { p256dh: 'p', auth: 'a' },
    });

    expect(result).toMatchObject({
      endpoint: 'https://push.example.com/abc',
      keys: { p256dh: 'p', auth: 'a' },
    });
  });

  const keys = { p256dh: 'p', auth: 'a' };

  it.each([
    'https://fcm.googleapis.com/fcm/send/dA1_x-Y:APA91bHPRgk-_z',
    'https://fcm.googleapis.com/wp/dA1_x-Y:APA91bHPRgk-_z',
    'https://jmt17.google.com/fcm/send/dA1_x-Y:APA91bHPRgk-_z',
    'https://android.googleapis.com/gcm/send/APA91bHPRgk-_z',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABf_-z=',
    'https://web.push.apple.com/QGuQyavXutnMH-_z',
    'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB%2fabc%3d',
    'https://db5p.notify.windows.com/w/?token=BQYAAAB%2fabc%3d',
    'https://push.example.org/any/other?service=1',
  ])('takes the address a browser gives: %s', async (endpoint) => {
    await expect(transform({ endpoint, keys })).resolves.toMatchObject({
      endpoint,
    });
  });

  it.each([
    'http://push.example.com/abc',
    'ftp://push.example.com/abc',
    'https://push.example.com:8443/abc',
    'https://user@push.example.com/abc',
    'https://user:pass@push.example.com/abc',
    'https://10.0.0.5/abc',
    'https://93.184.215.14/abc',
    'https://2130706433/abc',
    'https://[::1]/abc',
    'https://[2606:4700::1111]/abc',
    'https://[::ffff:10.0.0.5]/abc',
    'https://localhost/abc',
    'https://redis/abc',
    'https://service.internal/abc',
    '//push.example.com/abc',
    'push.example.com/abc',
    '',
    undefined,
    ['https://push.example.com/abc'],
    `https://push.example.com/${'a'.repeat(2048)}`,
  ])('refuses what is not a public https address: %s', async (endpoint) => {
    await expect(transform({ endpoint, keys })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('rejects unknown top-level fields', async () => {
    await expect(
      transform({
        endpoint: 'https://push.example.com/abc',
        keys: { p256dh: 'p', auth: 'a' },
        extra: true,
      }),
    ).rejects.toBeTruthy();
  });
});

describe('PushController subscribe metadata', () => {
  it('keeps SubscribePushDto as a runtime Body metatype', () => {
    const types = Reflect.getMetadata(
      'design:paramtypes',
      PushController.prototype,
      'subscribe',
    ) as unknown[] | undefined;
    expect(types?.[1]).toBe(SubscribePushDto);
  });
});
