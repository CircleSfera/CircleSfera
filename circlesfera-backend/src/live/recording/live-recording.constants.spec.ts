import { describe, expect, it } from 'vitest';
import { DISK_ALERT_RATIO } from '../../health/resource-budgets.js';
import {
  isPartFile,
  isTrackId,
  PART_EXTENSIONS,
  partFileName,
  RECORDING_FREE_DISK_SHARE,
  REPLAY_FREE_DISK_SHARE,
} from './live-recording.constants.js';

describe('the disk left free', () => {
  it('is more than the health check asks for, so recordings never stop a deploy', () => {
    expect(REPLAY_FREE_DISK_SHARE).toBeGreaterThan(1 - DISK_ALERT_RATIO);
    // A replay still has room once nothing more is recorded.
    expect(RECORDING_FREE_DISK_SHARE).toBeGreaterThan(REPLAY_FREE_DISK_SHARE);
  });
});

describe("the recorder's file names", () => {
  const stream = '11111111-2222-4333-8444-555555555555';
  const guest = '77777777-2222-4333-8444-555555555555';

  it('names a file for the broadcast, whose it is, and what they send', () => {
    expect(partFileName(stream, null, 'TR_VCa1', 1)).toBe(
      `live-${stream}-host-TR_VCa1-1`,
    );
    expect(partFileName(stream, guest, 'TR_AMb2', 3)).toBe(
      `live-${stream}-guest-${guest}-TR_AMb2-3`,
    );
  });

  it('knows the files of this broadcast, with what the recorder adds', () => {
    for (const extension of PART_EXTENSIONS) {
      for (const whose of [null, guest]) {
        const name = partFileName(stream, whose, 'TR_VCa1', 1);
        expect(isPartFile(stream, `${name}${extension}`)).toBe(true);
        expect(isPartFile(stream, name)).toBe(false);
      }
    }
  });

  it("takes no other file: another broadcast's, or one named otherwise", () => {
    const other = '99999999-2222-4333-8444-555555555555';
    for (const file of [
      `${partFileName(other, null, 'TR_VCa1', 1)}.webm`,
      `live-${stream}-host.mp4`,
      `live-${stream}-host-TR_VCa1-1.webm.bak`,
      `live-${stream}-host-TR_../x-1.webm`,
      `live-${stream}-guest-../../etc-TR_VCa1-1.ogg`,
      `live-${stream}-host-TR_VCa1-x.webm`,
    ]) {
      expect(isPartFile(stream, file)).toBe(false);
    }
  });

  it('takes nothing that could not be in a file name for a track', () => {
    expect(isTrackId('TR_VCa1')).toBe(true);
    for (const id of ['', 'TR_', 'TR_a/b', '../TR_a', 'PA_a']) {
      expect(isTrackId(id)).toBe(false);
    }
  });
});
