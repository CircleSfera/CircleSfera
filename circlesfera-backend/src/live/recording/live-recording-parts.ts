import type {
  LiveRecordingPartStatus,
  LiveRecordingRole,
  Prisma,
} from '@prisma/client';

/** What is kept of one picture or sound of a broadcast being recorded. */
export interface Part {
  id: string;
  role: LiveRecordingRole;
  egressId: string | null;
  trackId: string | null;
  file: string;
  status: LiveRecordingPartStatus;
  startedAt: Date;
}

export const PART_SELECT = {
  id: true,
  role: true,
  egressId: true,
  trackId: true,
  file: true,
  status: true,
  startedAt: true,
} as const;

// A broadcast of whose host nothing is kept, nor being kept.
export const NOTHING_OF_HOST = {
  recordingParts: { none: { role: 'HOST', status: { not: 'FAILED' } } },
} satisfies Prisma.LiveStreamWhereInput;

/** A broadcast with a recording to look after. */
export interface RunningStream {
  id: string;
  status: string;
  endedAt: Date | null;
  recordingParts: Part[];
}
