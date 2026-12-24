import { LIVE_GUESTS_MAX } from '@circlesfera/shared';
import { useTracks, VideoTrack } from '@livekit/components-react';
import { Track } from 'livekit-client';
import { useTranslation } from 'react-i18next';

/** The host and every guest on air, each in their own tile. */

// The live service's stylesheet shows an upright video whole, with bands
// above and below it (object-fit: contain, on a more specific rule); here
// every video fills its tile, as the frame of a live asks.
const STAGE_MAX = 1 + LIVE_GUESTS_MAX;

/**
 * The video of a live, upright 9:16 on every screen: the host alone fills
 * it; with one guest the two are stacked; with two or three guests it is a
 * grid of two by two. Each tile shows the person's name, read from `names`
 * by the Profile id the video room knows them by.
 */
export default function CinematicStage({
  isBroadcaster = false,
  names = {},
}: {
  isBroadcaster?: boolean;
  names?: Record<string, string>;
}) {
  const { t } = useTranslation();
  const tracks = useTracks([Track.Source.Camera]).slice(0, STAGE_MAX);

  if (tracks.length === 0) {
    return (
      <div className="absolute inset-0 bg-surface-elevated flex items-center justify-center text-white/60 text-sm">
        {isBroadcaster ? t('live.starting_camera') : t('live.waiting_stream')}
      </div>
    );
  }

  if (tracks.length === 1) {
    return (
      <div className="absolute inset-0 w-full h-full bg-surface-base overflow-hidden">
        <VideoTrack
          trackRef={tracks[0]}
          className="h-full w-full object-cover!"
        />
        <div className="absolute inset-0 bg-linear-to-b from-black/60 via-transparent to-black/80 pointer-events-none" />
      </div>
    );
  }

  const nameOf = (identity: string, name?: string) =>
    names[identity] || name || t('live.guests.fallback');

  // The names meet in the middle: the edges of the video are under the
  // controls of the live and the comment field.
  const topRow = tracks.length === 2 ? 1 : 2;

  return (
    <div
      data-testid="live-stage"
      className={`absolute inset-0 grid h-full w-full gap-2 overflow-hidden bg-surface-base p-2 ${
        tracks.length === 2
          ? 'grid-cols-1 grid-rows-2'
          : 'grid-cols-2 grid-rows-2'
      }`}
    >
      {tracks.map((trackRef, index) => (
        <div
          key={trackRef.participant.identity}
          className="relative h-full w-full overflow-hidden rounded-2xl border border-white/15 bg-surface-elevated shadow-2xl"
        >
          <VideoTrack
            trackRef={trackRef}
            className="h-full w-full object-cover!"
          />
          <div
            className={`absolute left-3 ${index < topRow ? 'bottom-3' : 'top-3'} flex max-w-[calc(100%-1.5rem)] items-center gap-1.5 rounded-full border border-white/20 bg-black/70 px-3 py-1 text-xs font-bold text-white shadow-lg backdrop-blur-md`}
          >
            <span className="h-2 w-2 shrink-0 rounded-full bg-brand-primary" />
            <span className="truncate">
              {nameOf(trackRef.participant.identity, trackRef.participant.name)}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}
