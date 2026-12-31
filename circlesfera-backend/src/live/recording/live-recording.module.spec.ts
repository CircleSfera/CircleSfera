import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { LiveMediaServer } from '../live-media-server.service.js';
import { LiveRoomsService } from '../live-rooms.service.js';
import { LiveRecordingModule } from './live-recording.module.js';
import { LiveRecordingService } from './live-recording.service.js';
import { LiveRecordingCheckService } from './live-recording-check.service.js';
import { LiveRecordingsController } from './live-recordings.controller.js';
import { LiveRecordingsService } from './live-recordings.service.js';

describe('LiveRecordingModule', () => {
  it('serves the recordings and lends the recorder to the live and staff modules', () => {
    expect(Reflect.getMetadata('controllers', LiveRecordingModule)).toEqual([
      LiveRecordingsController,
    ]);
    expect(Reflect.getMetadata('providers', LiveRecordingModule)).toEqual([
      LiveMediaServer,
      LiveRoomsService,
      LiveRecordingService,
      LiveRecordingCheckService,
      LiveRecordingsService,
    ]);
    expect(Reflect.getMetadata('exports', LiveRecordingModule)).toEqual([
      LiveRecordingService,
      LiveRoomsService,
    ]);
  });
});
