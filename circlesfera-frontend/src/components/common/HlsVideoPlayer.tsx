import type Hls from 'hls.js';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import {
  askAgainLater,
  cancelPendingSeek,
  givenAddress,
  keepingPlace,
  playedSinceLoad,
} from '../../services/mediaGrantRewriter';
import {
  askGrant,
  type GrantOutcome,
  grantedAddress,
  grantOf,
  isNativeApp,
  type MediaGrant,
  RENEW_BEFORE_MS,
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
      // The stream was given up (refused, or the plain video plays): its
      // grant is no longer kept.
      let givenUp = false;
      let stopAskingAgain = () => {};
      const playlist = (url: string) =>
        grant ? grantedAddress(url, grant) : url;
      // A grant that could not be asked for (no connection, a busy server)
      // is asked for again later, as long as the stream is played.
      const askLater = (again: () => void) => {
        stopAskingAgain();
        stopAskingAgain = askAgainLater(() => {
          if (!cancelled && !givenUp) again();
        });
      };
      const giveUpGrants = () => {
        givenUp = true;
        clearTimeout(renewalTimer);
        stopAskingAgain();
      };
      // Before the grant in use expires, a new one. Refused, the stream
      // plays on what it has; what it is then refused decides.
      const renewInTime = () => {
        if (!streamPath) return;
        void askGrant(streamPath).then(({ grant: renewed, refused }) => {
          if (cancelled || givenUp) return;
          if (renewed) {
            const changed = renewed.url !== grant?.url;
            adoptGrant(renewed);
            if (changed) onRenewed?.();
          } else if (!refused) {
            askLater(renewInTime);
          }
        });
      };
      const adoptGrant = (next: MediaGrant) => {
        grant = next;
        clearTimeout(renewalTimer);
        renewalTimer = setTimeout(
          renewInTime,
          Math.max(0, next.expiresAt - RENEW_BEFORE_MS - Date.now()),
        );
      };
      // A refused grant may have run out: a new one, said to have come.
      // Whether none came because the server refused it (or the session it
      // was asked for ended), or because it could not be asked for (no
      // connection), matters: only a refusal gives the stream up.
      const renewGrant = async (): Promise<Renewal> => {
        if (!streamPath) return 'refused';
        const { grant: renewed, refused } = await askGrant(streamPath, {
          renew: true,
        });
        if (cancelled || givenUp) return 'refused';
        if (renewed) adoptGrant(renewed);
        if (renewed) return 'renewed';
        return refused ? 'refused' : 'failed';
      };
      // The plain video: the stream's grant is not kept.
      const playDirectly = () => {
        giveUpGrants();
        loadDirectSource();
      };

      const begin = (
        HlsLibrary: typeof Hls,
        streamUrl: string,
        firstGrant: GrantOutcome | null,
      ) => {
        if (cancelled || givenUp) return;
        if (streamPath && firstGrant) {
          // Refused, the stream cannot play: the plain video, with its
          // own grant or its own error. Not asked for (no connection),
          // the stream waits for it.
          if (!firstGrant.grant) {
            if (firstGrant.refused) {
              playDirectly();
            } else {
              askLater(() => {
                void askGrant(streamPath).then((next) =>
                  begin(HlsLibrary, streamUrl, next),
                );
              });
            }
            return;
          }
          adoptGrant(firstGrant.grant);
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
            playDirectly();
          };
          // Goes on after a renewal: a playlist is asked for again, a
          // part goes on loading.
          const goOn = (details: string) => {
            if (details === HlsLibrary.ErrorDetails.MANIFEST_LOAD_ERROR) {
              stream.loadSource(playlist(streamUrl));
            } else {
              stream.startLoad();
            }
          };

          // On the web a playlist or a part refused because the session
          // ran out (a long video, a tab left open) is asked for once
          // more after the session is renewed. A part that loads allows
          // another try the next time.
          let triedAfterRenewal = false;
          // In the native apps each refusal asks for a new grant (a
          // granted address refused is answered without the headers that
          // let the app read the answer: it reads as no answer). Renewed
          // twice with no part loaded between, it is not the grant: the
          // stream is given up. A grant that could not be asked for
          // leaves the library to recover, as from any lost connection;
          // it comes back only after the retries of that request, so the
          // requests are spaced.
          let renewedWithoutPart = 0;
          let renewing = false;
          stream.on(HlsLibrary.Events.FRAG_LOADED, () => {
            triedAfterRenewal = false;
            renewedWithoutPart = 0;
          });

          stream.on(HlsLibrary.Events.ERROR, (_event, data) => {
            if (!data.fatal) return;

            const network = data.type === HlsLibrary.ErrorTypes.NETWORK_ERROR;
            const code = data.response?.code;
            const refused = network && (code === 401 || code === 403);
            if (grant !== null && network && (refused || code === 0)) {
              if (renewing) return;
              renewing = true;
              void renewGrant().then((outcome) => {
                renewing = false;
                if (cancelled || hls !== stream) return;
                if (outcome === 'refused') {
                  fallBack();
                  return;
                }
                if (outcome === 'failed') {
                  logger.error('HLS network error, trying to recover', data);
                } else if (++renewedWithoutPart > 1) {
                  logger.error('HLS stream refused, stopping', data);
                  fallBack();
                  return;
                }
                goOn(data.details);
              });
              return;
            }
            if (refused) {
              if (triedAfterRenewal) {
                logger.error('HLS stream refused, stopping', data);
                fallBack();
                return;
              }
              triedAfterRenewal = true;
              void renewSessionForMedia().then((renewed) => {
                if (cancelled || hls !== stream) return;
                if (renewed) goOn(data.details);
                else fallBack();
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
          playOnSystemPlayer(streamUrl);
        } else {
          playDirectly();
        }
      };

      // The system's player asks for the parts itself, with the grant of
      // the address it was given: before that grant runs out it is given
      // the playlist again on the new one. The playlist refused (a grant
      // that ran out while the app was in the background) gets one new
      // grant; an error on that one while it is good, with nothing played
      // since, is not the grant: the plain video, when it is another file
      // (a replay may give its playlist as both).
      let stopSystemPlayer = () => {};
      const playOnSystemPlayer = (streamUrl: string) => {
        let current = playlist(streamUrl);
        if (!streamPath) {
          video.src = current;
          return;
        }
        let renewingPlaylist = false;
        let givenOnError: MediaGrant | null = null;
        const reload = () => {
          // On a newer grant, whoever asked for it: an error from now on
          // is that one's.
          renewingPlaylist = false;
          keepingPlace(video, () => {
            current = playlist(streamUrl);
            video.src = current;
            return true;
          });
        };
        const leave = () => {
          stopSystemPlayer();
          giveUpGrants();
          if (directSrc !== streamUrl) loadDirectSource();
        };
        const renewPlaylist = () => {
          renewingPlaylist = true;
          void renewGrant().then((outcome) => {
            if (cancelled || givenUp) return;
            if (outcome === 'failed') {
              askLater(renewPlaylist);
              return;
            }
            if (outcome === 'renewed') {
              givenOnError = grant;
              reload();
            } else {
              leave();
            }
          });
        };
        const onError = () => {
          if (cancelled || givenUp) return;
          // Another file plays now: its error is not the playlist's.
          if (video.getAttribute('src') !== current) {
            stopSystemPlayer();
          } else if (renewingPlaylist) {
            return;
          } else if (
            givenOnError !== null &&
            givenOnError === grant &&
            Date.now() < givenOnError.expiresAt &&
            !playedSinceLoad(video)
          ) {
            leave();
          } else {
            renewPlaylist();
          }
        };
        video.addEventListener('error', onError);
        stopSystemPlayer = () => {
          video.removeEventListener('error', onError);
        };
        onRenewed = reload;
        video.src = current;
      };

      if (streamUrl) {
        // The streaming library is large and only streams need it, so it is
        // downloaded the first time one is played instead of at startup.
        // The grant is asked for after it, so it is one of the session there
        // is when the stream begins.
        import('hls.js')
          .then(async ({ default: HlsLibrary }) => {
            if (cancelled) return;
            begin(
              HlsLibrary,
              streamUrl,
              streamPath ? await askGrant(streamPath) : null,
            );
          })
          .catch((error: unknown) => {
            logger.error('Streaming library failed to load', error);
            if (!cancelled) playDirectly();
          });
      } else {
        loadDirectSource();
      }

      return () => {
        cancelled = true;
        clearTimeout(renewalTimer);
        stopAskingAgain();
        stopSystemPlayer();
        // The moment a renewal was to go back to is not the next file's.
        cancelPendingSeek(video);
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
