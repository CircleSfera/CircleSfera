import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAdminAuthStore } from '../stores/adminAuthStore';
import { useAuthStore } from '../stores/authStore';
import { isRenewing, renewSession } from './api';
import {
  isUploadsAddress,
  renewSessionForMedia,
  retryMediaAfterRenewal,
} from './mediaSession';
import { forgetSessionRenewals, markSessionRenewed } from './sessionFreshness';

const staffHost = vi.hoisted(() => ({ value: false }));
vi.mock('../utils/adminPanel', () => ({ isStaffHost: () => staffHost.value }));
vi.mock('./api', () => ({ renewSession: vi.fn(), isRenewing: vi.fn() }));

const MINUTE = 60_000;
const FILE = `${window.location.origin}/uploads/posts/a.jpg`;

// Lets the renewal and the retry that follows it run.
const settle = () => new Promise((done) => setTimeout(done, 0));

function image(src = FILE) {
  const img = document.createElement('img');
  img.setAttribute('src', src);
  document.body.append(img);
  return img;
}

const fail = (element: Element) =>
  element.dispatchEvent(new Event('error', { bubbles: false }));

describe('media of a session that ran out', () => {
  let stop: () => void;

  beforeEach(() => {
    staffHost.value = false;
    forgetSessionRenewals();
    vi.mocked(renewSession).mockReset().mockResolvedValue(undefined);
    vi.mocked(isRenewing).mockReset().mockReturnValue(false);
    useAuthStore.setState({ isAuthenticated: true });
    useAdminAuthStore.setState({ isAuthenticated: false });
    stop = retryMediaAfterRenewal();
  });

  afterEach(() => {
    stop();
    document.body.innerHTML = '';
    forgetSessionRenewals();
    useAuthStore.setState({ isAuthenticated: false });
  });

  it('renews the session once and asks for a refused file once more, never a third time', async () => {
    const img = image();
    const setAttribute = vi.spyOn(img, 'setAttribute');

    fail(img);
    await settle();
    expect(renewSession).toHaveBeenCalledTimes(1);
    expect(renewSession).toHaveBeenCalledWith('/auth/refresh');
    // The same address again, with nothing added that would defeat caching.
    expect(setAttribute).toHaveBeenCalledTimes(1);
    expect(setAttribute).toHaveBeenCalledWith('src', FILE);

    fail(img);
    await settle();
    expect(renewSession).toHaveBeenCalledTimes(1);
    expect(setAttribute).toHaveBeenCalledTimes(1);
  });

  it('waits on a renewal already on its way, then asks for the file again', async () => {
    // A request found the session expired before the record said so.
    markSessionRenewed('/auth/refresh', Date.now() - 5 * MINUTE);
    vi.mocked(isRenewing).mockReturnValue(true);
    const img = image();
    const setAttribute = vi.spyOn(img, 'setAttribute');

    fail(img);
    await settle();

    // renewSession hands back the renewal on its way; it starts no other.
    expect(renewSession).toHaveBeenCalledTimes(1);
    expect(setAttribute).toHaveBeenCalledWith('src', FILE);
  });

  it('gives a file that loaded its own try the next time it fails', async () => {
    const img = image();
    const setAttribute = vi.spyOn(img, 'setAttribute');

    fail(img);
    await settle();
    img.dispatchEvent(new Event('load'));
    forgetSessionRenewals();
    fail(img);
    await settle();

    expect(renewSession).toHaveBeenCalledTimes(2);
    expect(setAttribute).toHaveBeenCalledTimes(2);
  });

  it('asks for nothing again when no one is signed in', async () => {
    useAuthStore.setState({ isAuthenticated: false });
    const img = image();
    const setAttribute = vi.spyOn(img, 'setAttribute');

    fail(img);
    await settle();

    expect(renewSession).not.toHaveBeenCalled();
    expect(setAttribute).not.toHaveBeenCalled();
  });

  it('leaves the file broken when the session cannot be renewed', async () => {
    vi.mocked(renewSession).mockRejectedValue(new Error('expired'));
    const img = image();
    const setAttribute = vi.spyOn(img, 'setAttribute');

    fail(img);
    await settle();

    expect(renewSession).toHaveBeenCalledTimes(1);
    expect(setAttribute).not.toHaveBeenCalled();
  });

  it('does not renew a session known to be valid: the file is refused for itself', async () => {
    markSessionRenewed('/auth/refresh', Date.now() - 5 * MINUTE);
    const img = image();
    const setAttribute = vi.spyOn(img, 'setAttribute');

    fail(img);
    await settle();

    expect(renewSession).not.toHaveBeenCalled();
    expect(setAttribute).not.toHaveBeenCalled();
  });

  it('asks again without renewing for a file refused just before a renewal ended', async () => {
    markSessionRenewed('/auth/refresh', Date.now() - 5_000);
    const img = image();
    const setAttribute = vi.spyOn(img, 'setAttribute');

    fail(img);
    await settle();

    expect(renewSession).not.toHaveBeenCalled();
    expect(setAttribute).toHaveBeenCalledWith('src', FILE);
  });

  it('ignores files that are not stored by the app', async () => {
    const img = image('https://res.cloudinary.com/demo/a.jpg');

    fail(img);
    fail(image('/assets/logo.svg'));
    await settle();

    expect(renewSession).not.toHaveBeenCalled();
    expect(img.getAttribute('src')).toBe(
      'https://res.cloudinary.com/demo/a.jpg',
    );
  });

  it('loads a video again from where it was', async () => {
    const video = document.createElement('video');
    video.setAttribute('src', `${window.location.origin}/uploads/v.mp4`);
    document.body.append(video);
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      writable: true,
      value: 42,
    });
    // Loading again starts from the beginning.
    const load = vi.spyOn(video, 'load').mockImplementation(() => {
      video.currentTime = 0;
    });

    fail(video);
    await settle();
    video.dispatchEvent(new Event('loadedmetadata'));

    expect(renewSession).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect(video.currentTime).toBe(42);
  });

  it('loads a video with several failing sources again once, not once for each', async () => {
    const video = document.createElement('video');
    const sources = ['a.mp4', 'b.webm'].map((name) => {
      const source = document.createElement('source');
      source.setAttribute('src', `${window.location.origin}/uploads/${name}`);
      video.append(source);
      return source;
    });
    document.body.append(video);
    const load = vi.spyOn(video, 'load').mockImplementation(() => {});

    for (const round of [1, 2, 3]) {
      for (const source of sources) fail(source);
      await settle();
      expect(load, `round ${round}`).toHaveBeenCalledTimes(1);
    }
    expect(renewSession).toHaveBeenCalledTimes(1);
  });

  it('does not load again an element that was given another file meanwhile', async () => {
    let finish = () => {};
    vi.mocked(renewSession).mockReturnValue(
      new Promise<void>((done) => {
        finish = done;
      }),
    );
    const img = image();
    fail(img);

    const next = `${window.location.origin}/uploads/posts/b.jpg`;
    img.setAttribute('src', next);
    const setAttribute = vi.spyOn(img, 'setAttribute');
    finish();
    await settle();

    expect(setAttribute).not.toHaveBeenCalled();
    expect(img.getAttribute('src')).toBe(next);
  });

  it('renews the staff session on a staff site', async () => {
    staffHost.value = true;
    useAuthStore.setState({ isAuthenticated: false });
    useAdminAuthStore.setState({ isAuthenticated: true });

    await expect(renewSessionForMedia()).resolves.toBe(true);
    expect(renewSession).toHaveBeenCalledWith('/admin-auth/refresh');
  });

  it('knows a stored file from any other address', () => {
    expect(isUploadsAddress(FILE)).toBe(true);
    expect(isUploadsAddress('/uploads/x.jpg')).toBe(true);
    expect(isUploadsAddress('http://localhost:3000/uploads/x.m3u8')).toBe(true);
    expect(isUploadsAddress('https://evil.example/uploads/x.jpg')).toBe(false);
    expect(isUploadsAddress('/api/v1/og-image/plain')).toBe(false);
    expect(isUploadsAddress(undefined)).toBe(false);
  });

  it('does not take a granted address for one that needs the session', async () => {
    const granted = `${window.location.origin}/uploads/g/GRANT/posts/a.jpg`;
    expect(isUploadsAddress(granted)).toBe(false);

    // A granted address refused renews nothing: a new session does nothing
    // for it.
    const img = image(granted);
    fail(img);
    await settle();
    expect(renewSession).not.toHaveBeenCalled();
  });
});
