import type Hls from 'hls.js';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { givenAddress } from '../../services/mediaGrantRewriter';
import {
  askGrant,
  grantedAddress,
  grantOf,
  isNativeApp,
  type MediaGrant,
  RENEW_BEFORE_MS,
  requestGrant,
  storedFilePath,
  withGrant,
} from '../../services/mediaGrants';
import {
  isUploadsAddress,
  renewSessionForMedia,
} from '../../services/mediaSession';
import { sanitizeUrl } from '../../utils/apiUtils';
import { logger } from '../../utils/logger';

// The WebView's own XMLHttpRequest open, kept by the native bridge when
// CapacitorHttp replaces it. Through the replacement a request is answered
// from the app's own address, and the library would look for a playlist's
// parts, named relative to it, there. A granted address needs no cookie and
// is answered to the apps' origins, so it is asked for by the WebView
// itself. A request opened this way is never handed to the native side.
type BridgeWindow = Window & {
  CapacitorWebXMLHttpRequest?: { open?: XMLHttpRequest['open'] };
};

function openDirectly(xhr: XMLHttpRequest, url: string): void {
  const open =
    (window as BridgeWindow).CapacitorWebXMLHttpRequest?.open ??
    XMLHttpRequest.prototype.open;
  open.call(xhr, 'GET', url, true);
}

// Changes what the video plays and goes on from the same moment, playing
// if it was.
function keepingPlace(video: HTMLVideoElement, change: () => void): void {
  const time = video.currentTime;
  const playing = !video.paused;
  change();
  if (time > 0) {
    video.addEventListener(
      'loadedmetadata',
      () => {
        video.currentTime = time;
      },
      { once: true },
    );
  }
  if (playing) void video.play()?.catch(() => {});
}

interface HlsVideoPlayerProps
  extends React.VideoHTMLAttributes<HTMLVideoElement> {
  src: string;
  hlsUrl?: string; // Optional.m3u8 URL
  isNext?: boolean; // If true, only prefetch metadata
}

// What came of renewing what a refused stream needs (its grant or the
// session): renewed, refused for good, or not asked (no connection).
type Renewal = 'renewed' | 'refused' | 'failed';

function resolveMediaUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  return sanitizeUrl(url) || url;
}

const HlsVideoPlayer = forwardRef<HTMLVideoElement, HlsVideoPlayerProps>(
  ({ src, hlsUrl, isNext, ...props }, ref) => {
    const videoRef = useRef<HTMLVideoElement>(null);

    useImperativeHandle(ref, () => videoRef.current as HTMLVideoElement);

    useEffect(() => {
      const video = videoRef.current;
      if (!video) return;

      type HlsVideo = HTMLVideoElement & { __hls?: Hls | null };
      let hls: Hls | null = null;
      let cancelled = false;
      const directSrc = resolveMediaUrl(src) || src;
      const streamUrl = hlsUrl?.endsWith('.m3u8')
        ? resolveMediaUrl(hlsUrl) || hlsUrl
        : undefined;

      const loadDirectSource = () => {
        // In the native apps the element reads back its granted address,
        // or none while the grant is on its way: compared with the address
        // it was given, a video preloaded as the next one is not loaded
        // again, losing what it buffered, when it becomes the current one.
        const current = givenAddress(video, 'src') ?? video.src;
        if (current !== directSrc) {
          video.src = directSrc;
          video.load();
        }
      };

      // In the native apps a stored stream plays on a grant (mediaGrants):
      // the playlist's, which covers every file of its folder. The grant in
      // use is renewed before it expires, and every request of the library
      // is sent with the newest, so a video watched past the end of its
      // first grant goes on playing.
      const streamPath =
        streamUrl && isNativeApp() ? storedFilePath(streamUrl) : null;
      let grant: MediaGrant | null = null;
      let renewalTimer: ReturnType<typeof setTimeout> | undefined;
      let onRenewed: (() => void) | null = null;
      const playlist = (url: string) =>
        grant ? grantedAddress(url, grant) : url;
      const adoptGrant = (next: MediaGrant) => {
        grant = next;
        clearTimeout(renewalTimer);
        renewalTimer = setTimeout(
          () => {
            if (!streamPath) return;
            void requestGrant(streamPath).then((renewed) => {
              if (cancelled || !renewed) return;
              const changed = renewed.url !== grant?.url;
              adoptGrant(renewed);
              if (changed) onRenewed?.();
            });
          },
          Math.max(0, next.expiresAt - RENEW_BEFORE_MS - Date.now()),
        );
      };
      // A refused grant may have run out: a new one, said to have come.
      // Whether none came because the server refused it, or because it
      // could not be asked for (no connection), matters: only a refusal
      // gives the stream up.
      const renewGrant = async (): Promise<Renewal> => {
        if (!streamPath) return 'refused';
        const { grant: renewed, refused } = await askGrant(streamPath, {
          renew: true,
        });
        if (renewed && !cancelled) adoptGrant(renewed);
        if (renewed) return 'renewed';
        return refused ? 'refused' : 'failed';
      };

      if (streamUrl) {
        // The streaming library is large and only streams need it, so it is
        // downloaded the first time one is played instead of at startup.
        Promise.all([
          import('hls.js'),
          streamPath ? requestGrant(streamPath) : null,
        ])
          .then(([{ default: HlsLibrary }, firstGrant]) => {
            if (cancelled) return;
            if (streamPath) {
              // With no grant the stream cannot play: the plain video, with
              // its own grant or its own error.
              if (!firstGrant) {
                loadDirectSource();
                return;
              }
              adoptGrant(firstGrant);
            }
            if (HlsLibrary.isSupported()) {
              const stream = new HlsLibrary({
                enableWorker: true,
                lowLatencyMode: true,
                autoStartLoad: !isNext,
                xhrSetup: (xhr, url) => {
                  // A granted address goes with the newest grant.
                  const current = grant ? grantOf(grant.url) : null;
                  if (current && grantOf(url) !== null) {
                    openDirectly(xhr, withGrant(url, current));
                    return;
                  }
                  // A stored file needs the session cookie, also when the
                  // API is on another address (development). Other hosts (a
                  // CDN) get no credentials.
                  if (isUploadsAddress(url)) xhr.withCredentials = true;
                },
              });
              hls = stream;
              (video as HlsVideo).__hls = stream;

              stream.loadSource(playlist(streamUrl));
              stream.attachMedia(video);

              const fallBack = () => {
                stream.destroy();
                hls = null;
                (video as HlsVideo).__hls = null;
                loadDirectSource();
              };

              // A playlist or a part refused because the session ran out
              // (a long video, a tab left open) is asked for once more after
              // the session is renewed. A part that loads allows another try
              // the next time.
              let triedAfterRenewal = false;
              stream.on(HlsLibrary.Events.FRAG_LOADED, () => {
                triedAfterRenewal = false;
              });

              stream.on(HlsLibrary.Events.ERROR, (_event, data) => {
                if (!data.fatal) return;

                const network =
                  data.type === HlsLibrary.ErrorTypes.NETWORK_ERROR;
                const code = data.response?.code;
                const refused = network && (code === 401 || code === 403);
                // A granted address refused is answered without the headers
                // that let the app read the answer: it reads as no answer.
                const grantRefused =
                  network && grant !== null && code === 0 && !triedAfterRenewal;
                if (refused || grantRefused) {
                  if (triedAfterRenewal) {
                    logger.error('HLS stream refused, stopping', data);
                    fallBack();
                    return;
                  }
                  triedAfterRenewal = true;
                  // In the native apps a new grant, not a new session: the
                  // session does not come with a granted address.
                  const renewal: Promise<Renewal> = grant
                    ? renewGrant()
                    : renewSessionForMedia().then((renewed) =>
                        renewed ? 'renewed' : 'refused',
                      );
                  void renewal.then((outcome) => {
                    if (cancelled || hls !== stream) return;
                    if (outcome === 'refused') {
                      fallBack();
                    } else if (outcome === 'failed') {
                      // No connection: recovered as any lost connection is.
                      logger.error(
                        'HLS network error, trying to recover',
                        data,
                      );
                      stream.startLoad();
                    } else if (
                      data.details ===
                      HlsLibrary.ErrorDetails.MANIFEST_LOAD_ERROR
                    ) {
                      stream.loadSource(playlist(streamUrl));
                    } else {
                      stream.startLoad();
                    }
                  });
                  return;
                }

                switch (data.type) {
                  case HlsLibrary.ErrorTypes.NETWORK_ERROR:
                    logger.error('HLS network error, trying to recover', data);
                    stream.startLoad();
                    break;
                  case HlsLibrary.ErrorTypes.MEDIA_ERROR:
                    logger.error('HLS media error, trying to recover', data);
                    stream.recoverMediaError();
                    break;
                  default:
                    logger.error(
                      'HLS fatal error, falling back to direct source',
                      data,
                    );
                    fallBack();
                    break;
                }
              });
            } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
              video.src = playlist(streamUrl);
              // The system's player asks for the parts itself, with the
              // grant of the address it was given: before that grant runs
              // out it is given the playlist again on the new one.
              onRenewed = () =>
                keepingPlace(video, () => {
                  video.src = playlist(streamUrl);
                });
            } else {
              loadDirectSource();
            }
          })
          .catch((error: unknown) => {
            logger.error('Streaming library failed to load', error);
            if (!cancelled) loadDirectSource();
          });
      } else {
        loadDirectSource();
      }

      return () => {
        cancelled = true;
        clearTimeout(renewalTimer);
        hls?.destroy();
        (video as HlsVideo).__hls = null;
      };
    }, [src, hlsUrl, isNext]);

    useEffect(() => {
      const video = videoRef.current;
      if (!video) return;
      const hls = (video as HTMLVideoElement & { __hls?: Hls }).__hls;

      if (hls && !isNext) {
        hls.startLoad();
      }
    }, [isNext]);

    return <video ref={videoRef} {...props} />;
  },
);

HlsVideoPlayer.displayName = 'HlsVideoPlayer';

export default HlsVideoPlayer;
