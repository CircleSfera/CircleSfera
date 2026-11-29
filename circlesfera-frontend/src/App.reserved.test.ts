import { isReservedUsername } from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';
import app from './App.tsx?raw';

// A Profile's page is circlesfera.com/<username>: the first part of every
// address of the app is a name no Profile may take (RESERVED_USERNAMES, in
// circlesfera-shared). A route added here without it fails this test.
describe('the addresses of the app and the names of Profiles', () => {
  const firstParts = [
    ...new Set(
      [...app.matchAll(/path="\/([^/"]+)/g)]
        .map((m) => m[1])
        .filter((part) => !part.startsWith(':')),
    ),
  ];

  it('reads the routes of the app', () => {
    expect(firstParts.length).toBeGreaterThan(30);
    expect(firstParts).toContain('explore');
  });

  it('reserves the first part of every route as a username', () => {
    expect(firstParts.filter((part) => !isReservedUsername(part))).toEqual([]);
  });
});
