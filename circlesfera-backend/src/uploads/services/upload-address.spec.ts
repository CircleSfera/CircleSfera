import { describe, expect, it } from 'vitest';
import { uploadAddressHere } from './upload-address.js';

describe('uploadAddressHere', () => {
  const own = new Set(['app.example', 'api.example']);

  it.each([
    ['/uploads/a.jpg', '/uploads/a.jpg'],
    ['/uploads/v/master.m3u8', '/uploads/v/master.m3u8'],
    ['https://app.example/uploads/a.jpg', '/uploads/a.jpg'],
    ['http://app.example/uploads/a.jpg', '/uploads/a.jpg'],
    ['https://app.example./uploads/a.jpg', '/uploads/a.jpg'],
    ['http://app.example:3000/uploads/a.jpg', '/uploads/a.jpg'],
    ['HTTPS://API.example:443/uploads/a.jpg?size=1#x', '/uploads/a.jpg'],
    // With no host it is as it is: only its own form is the file's.
    ['/uploads/a.jpg?size=1', '/uploads/a.jpg?size=1'],
    ['/uploads/%61.jpg', '/uploads/%61.jpg'],
  ])('reads %s as the storage writes it', (address, file) => {
    expect(uploadAddressHere(address, own)).toBe(file);
  });

  it.each([
    ['another host', 'https://elsewhere.example/uploads/a.jpg'],
    ['another host with no scheme', '//elsewhere.example/uploads/a.jpg'],
    [
      'a host that starts as one of its own',
      'https://app.example.org/uploads/a.jpg',
    ],
    ['a host given as its name', 'https://app.example@x.org/uploads/a.jpg'],
    ['another folder', 'https://app.example/images/uploads/a.jpg'],
    ['a path that is not the one of a file', '/images/../uploads/a.jpg'],
    ['another scheme', 'ftp://app.example/uploads/a.jpg'],
    ['no address', 'https://'],
    ['what is no text', null],
  ])('names no file here with %s', (_what, address) => {
    expect(uploadAddressHere(address, own)).toBeNull();
  });
});
