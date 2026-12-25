import type { LiveChatMessage } from '@circlesfera/shared';
import { buttonLook } from '../../components/ui/buttonLook';
import { BUTTON_STACK } from '../../components/ui/buttonWidth';
import '@livekit/components-styles';
import { LiveKitRoom, RoomAudioRenderer } from '@livekit/components-react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Flag,
  Heart,
  HelpCircle,
  LogOut,
  MoreHorizontal,
  Send,
  X,
} from 'lucide-react';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';

import CinematicStage from '../../components/live/CinematicStage';
import CoHostInviteBanner from '../../components/live/CoHostInviteBanner';
import {
  LiveCommentLine,
  LiveControl,
  LiveFrame,
  LiveHost,
  LiveSheet,
  LiveStatus,
} from '../../components/live/LivePieces';
import LivePinnedComment, {
  type PinnedCommentData,
} from '../../components/live/LivePinnedComment';
import LiveQnAPanel, {
  type LiveQuestion,
} from '../../components/live/LiveQnAPanel';
import LiveSoundPrompt from '../../components/live/LiveSoundPrompt';
import { MirrorOwnCamera } from '../../components/live/MirrorOwnCamera';
import ReportModal from '../../components/modals/ReportModal';
import { OptionRow } from '../../components/sheets/OptionsSheet';
import { LIVEKIT_URL } from '../../constants/livekit';
import { apiClient as api } from '../../services/api';
import { type LiveGuest, liveApi } from '../../services/live';
import { useAuthStore } from '../../stores/authStore';
import { useSocketStore } from '../../stores/socketStore';
import { apiErrorCode } from '../../utils/apiErrorMessage';
import { initialsAvatarUrl } from '../../utils/initialsAvatar';
import { LIVE_ROOM } from '../../utils/liveRoom';
import { hasElitePlan } from '../../utils/plans';

const REACTION_EMOJIS = ['🔥', '❤️', '👏', '🚀', '⭐'];
// The reactions of the Elite Creator and Business plans. Everyone sees them
// float; the server only lets a profile on one of those plans send them.
const ELITE_REACTION_EMOJIS = ['💎', '👑', '⚡', '🎉', '💯'];

interface FloatingReaction {
  id: string;
  emoji: string;
  x: number;
}

/** A neutral picture with the person's initials, for someone without one. */
const fallbackAvatar = (username: string) => initialsAvatarUrl(username);

// The server answers this way when the live is over, was never there, or is
// not for this person. Any other failure is a problem of the connection.
const isStreamGone = (error: unknown) =>
  apiErrorCode(error) === 'STREAM_NOT_FOUND';

/** The live of the address. Another live is another screen, with nothing of the one before. */
export default function LiveViewer() {
  const { streamId } = useParams<{ streamId: string }>();
  return <WatchedLive key={streamId} streamId={streamId} />;
}

function WatchedLive({ streamId }: { streamId?: string }) {
  const { t } = useTranslation();
  const profile = useAuthStore((state) => state.profile);
  const canSendEliteReactions = hasElitePlan(profile?.verificationLevel);
  const [token, setToken] = useState('');
  const [coHostToken, setCoHostToken] = useState<string | null>(null);
  // The broadcast is over: said on its own screen, not as a lost connection.
  const [hasEnded, setHasEnded] = useState(false);
  const [coHostStreamId, setCoHostStreamId] = useState<string | null>(null);
  const [viewerCount, setViewerCount] = useState<number>(1);
  const [pinnedComment, setPinnedComment] = useState<PinnedCommentData | null>(
    null,
  );
  const [pendingInvite, setPendingInvite] = useState<{
    streamId: string;
    streamTitle?: string | null;
    host: { id?: string; username?: string; avatar?: string | null };
  } | null>(null);
  // Goes up with everything heard or done that changes what this live's answer
  // may say of an invitation, so one asked for before it is not shown over it.
  const inviteHeardRef = useRef(0);
  const [chatMessages, setChatMessages] = useState<LiveChatMessage[]>([]);
  const [messageInput, setMessageInput] = useState('');
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);

  // Phase 2 State
  const [isQnAOpen, setIsQnAOpen] = useState(false);
  const [areOptionsOpen, setAreOptionsOpen] = useState(false);
  const [isReporting, setIsReporting] = useState(false);
  // The live being reported: the one on screen when the report was opened,
  // whatever happens to it, or to a guest's place in it, meanwhile.
  const [reportedId, setReportedId] = useState('');
  const [questions, setQuestions] = useState<LiveQuestion[]>([]);
  const [highlightedQuestion, setHighlightedQuestion] =
    useState<LiveQuestion | null>(null);

  const navigate = useNavigate();
  const chatEndRef = useRef<HTMLDivElement>(null);
  const isLeavingRef = useRef(false);
  // Taken off air as co-host: the screen is going back to watching, and the
  // disconnection that comes with it is not a lost connection.
  const takenOffAirRef = useRef(false);
  // Back to watching the broadcast of this screen, with a viewer token asked
  // for now: a token is good only for a few minutes, so the one held before
  // going on air cannot be used again. Kept in a ref so the listeners always
  // call the latest one.
  const backToWatchingRef = useRef<() => void>(() => undefined);
  // The live this screen is on air in as a guest, for the same listeners: it
  // may be another than the one it was opened to watch.
  const onAirInRef = useRef<string | null>(null);
  onAirInRef.current = coHostToken
    ? (coHostStreamId ?? streamId ?? null)
    : null;

  const [streamDetails, setStreamDetails] = useState<any>(null);
  // The guests invited or on air, kept up to date by the live's room.
  const [guests, setGuests] = useState<LiveGuest[]>([]);

  useEffect(() => {
    if (!streamId) return;

    // What is said of another live, as one just left, is not for this screen.
    const isOfThisLive = (data?: { streamId?: string }) =>
      !data?.streamId || data.streamId === streamId;
    // Of two answers about the live, the one asked for last is the one kept,
    // whichever arrives first; and none once the screen is of another live.
    let asked = 0;
    let kept = 0;
    let guestsHeard = 0;
    let isClosed = false;

    // The live as it is now, with the invitation to be a guest that waits for
    // this person: it may have been sent while this screen was not open, or
    // was not connected.
    const readLive = () => {
      const heardBefore = inviteHeardRef.current;
      const guestsHeardBefore = guestsHeard;
      const turn = ++asked;
      api
        .get(`/live/${streamId}`)
        .then((res: any) => {
          if (isClosed || turn < kept) return;
          kept = turn;
          setStreamDetails(res.data);
          if (guestsHeard === guestsHeardBefore) {
            setGuests(res.data?.guests ?? []);
          }
          // What was heard while asking is newer than this answer.
          if (inviteHeardRef.current !== heardBefore) return;
          const { invitation, title, host } = res.data ?? {};
          setPendingInvite((shown) =>
            invitation
              ? {
                  streamId,
                  streamTitle: title,
                  host: host?.profile ?? {},
                  recorded: invitation.recorded,
                }
              : shown?.streamId === streamId
                ? null
                : shown,
          );
        })
        .catch(() => {});
    };
    readLive();

    api
      .get(`/live/join/${streamId}`)
      .then((res: any) => {
        setToken(res.data.token);
      })
      .catch((error: unknown) => {
        if (isStreamGone(error)) {
          setHasEnded(true);
          return;
        }
        toast.error(t('live.connection_lost'));
        navigate(-1);
      });

    const socket = useSocketStore.getState().socket;
    if (!socket) {
      return () => {
        isClosed = true;
      };
    }
    // A new connection is outside the room: it joins again, or what it
    // sends to the live would be dropped.
    // What was told meanwhile did not reach it either: the live is read again.
    const join = () => socket.emit('live:join', { streamId });
    const rejoin = () => {
      join();
      readLive();
    };
    join();
    socket.on('connect', rejoin);

    socket.on(
      'live:viewer_count_update',
      (data: { streamId?: string; viewerCount: number }) => {
        if (isOfThisLive(data) && typeof data?.viewerCount === 'number') {
          setViewerCount(data.viewerCount);
        }
      },
    );

    socket.on('live:chat_message', (msg: LiveChatMessage) => {
      setChatMessages((prev) => [...prev.slice(-49), msg]); // Keep last 50
      setTimeout(
        () => chatEndRef.current?.scrollIntoView({ behavior: 'smooth' }),
        100,
      );
    });

    // A pin may arrive after its comment was deleted: it is not shown again.
    const deletedComments = new Set<string>();
    socket.on('live:comment_pinned', (data: PinnedCommentData) => {
      if (!deletedComments.has(data?.commentId)) setPinnedComment(data);
    });

    socket.on('live:comment_unpinned', (data?: { streamId?: string }) => {
      if (isOfThisLive(data)) setPinnedComment(null);
    });

    // The host deleted a comment: it goes without a trace, pinned or not.
    socket.on('live:comment_deleted', (data?: { commentId?: string }) => {
      const commentId = data?.commentId;
      if (!commentId) return;
      deletedComments.add(commentId);
      setChatMessages((prev) => prev.filter((msg) => msg.id !== commentId));
      setPinnedComment((prev) => (prev?.commentId === commentId ? null : prev));
    });

    const triggerFloatingReaction = (emoji: string) => {
      const id = Math.random().toString(36).substring(2, 9);
      const x = Math.random() * 50 - 25;
      setReactions((prev) => [...prev, { id, emoji, x }]);
      setTimeout(() => {
        setReactions((prev) => prev.filter((r) => r.id !== id));
      }, 2000);
    };

    socket.on('live:heart_received', (data: any) => {
      triggerFloatingReaction(data?.reaction || '❤️');
    });

    socket.on('live:reaction_received', (data: any) => {
      triggerFloatingReaction(data?.reaction || '🔥');
    });

    socket.on('live:guest_invite', (data: any) => {
      inviteHeardRef.current++;
      setPendingInvite(data);
    });

    // The invitation is no longer there to answer: the host took it back, or
    // this person answered it on another device.
    // An answer about this live still on its way says nothing of another's.
    const dropInvite = (id?: string) => {
      if (id === streamId) inviteHeardRef.current++;
      setPendingInvite((shown) => (shown?.streamId === id ? null : shown));
    };
    socket.on('live:guest_invite_withdrawn', (data?: { streamId?: string }) => {
      dropInvite(data?.streamId);
      // It may have been covering the invitation of this live.
      if (!isOfThisLive(data)) readLive();
    });

    socket.on(
      'live:guests_changed',
      (data: { streamId?: string; guests?: LiveGuest[] }) => {
        if (!isOfThisLive(data)) return;
        guestsHeard++;
        const now = data?.guests ?? [];
        setGuests(now);
        const me = useAuthStore.getState().profile?.id;
        if (now.some((g) => g.profileId === me && g.status === 'ON_AIR')) {
          dropInvite(streamId);
        }
      },
    );

    // Someone this person has a block with went on air as a guest: the live
    // is not theirs to watch while that lasts.
    socket.on('live:unavailable', (data: { streamId?: string }) => {
      // Told once: each time would go back one more screen.
      if (data?.streamId !== streamId || isLeavingRef.current) return;
      isLeavingRef.current = true;
      toast(t('live.unavailable'));
      navigate(-1);
    });

    // Taken off air by the host or by staff: back to watching, with a token
    // asked for now. A token is good only for a few minutes, so the one this
    // screen had before going on air cannot be used again. Someone only
    // invited, or on air on another device or in another live, stays as is.
    socket.on('live:guest_removed', (data?: { streamId?: string }) => {
      dropInvite(data?.streamId);
      const onAirIn = onAirInRef.current;
      if (onAirIn && (data?.streamId ?? onAirIn) === onAirIn) {
        backToWatchingRef.current();
      }
    });

    // Phase 2 listeners

    socket.on('live:question_asked', (q: LiveQuestion) => {
      setQuestions((prev) => [q, ...prev]);
    });

    socket.on('live:question_highlighted', (q: LiveQuestion) => {
      setHighlightedQuestion(q);
    });

    socket.on('live:question_cleared', () => {
      setHighlightedQuestion(null);
    });

    return () => {
      isClosed = true;
      socket.emit('live:leave', { streamId });
      socket.off('connect', rejoin);
      socket.off('live:viewer_count_update');
      socket.off('live:chat_message');
      socket.off('live:comment_pinned');
      socket.off('live:comment_unpinned');
      socket.off('live:comment_deleted');
      socket.off('live:heart_received');
      socket.off('live:reaction_received');
      socket.off('live:guest_invite');
      socket.off('live:guest_invite_withdrawn');
      socket.off('live:guests_changed');
      socket.off('live:unavailable');
      socket.off('live:guest_removed');
      socket.off('live:question_asked');
      socket.off('live:question_highlighted');
      socket.off('live:question_cleared');
    };
  }, [streamId, t, navigate]);

  // If co-host accepted: switch LiveKitRoom to publisher mode
  const activeToken = coHostToken || token;
  const activeStreamId = coHostStreamId || streamId;

  // Who is who on the stage: the video room knows each by Profile id.
  const stageNames: Record<string, string> = Object.fromEntries([
    ...(streamDetails?.hostId && streamDetails?.host?.profile?.username
      ? [[streamDetails.hostId, streamDetails.host.profile.username]]
      : []),
    ...guests.map((guest) => [guest.profileId, guest.username]),
  ]);

  // A guest on air leaves the live and goes back to watching it.
  const leaveAir = () => {
    if (!activeStreamId) return;
    liveApi
      .leaveAsGuest(activeStreamId)
      .catch(() => {})
      .finally(() => backToWatchingRef.current());
  };

  backToWatchingRef.current = () => {
    takenOffAirRef.current = true;
    api
      .get(`/live/join/${streamId}`)
      .then((res: any) => {
        setToken(res.data.token);
        setCoHostToken(null);
        setCoHostStreamId(null);
      })
      .catch((error: unknown) => {
        setCoHostToken(null);
        setCoHostStreamId(null);
        if (isStreamGone(error)) {
          setHasEnded(true);
          return;
        }
        toast.error(t('live.connection_lost'));
        navigate(-1);
      })
      .finally(() => {
        takenOffAirRef.current = false;
      });
  };

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!messageInput.trim() || !activeStreamId) return;
    const socket = useSocketStore.getState().socket;
    if (!socket) return;
    socket.emit('live:chat', {
      streamId: activeStreamId,
      message: messageInput,
    });
    setMessageInput('');
  };

  const sendQuickReaction = (emoji: string) => {
    if (!activeStreamId) return;
    const socket = useSocketStore.getState().socket;
    if (!socket) return;
    socket.emit('live:send_reaction', {
      streamId: activeStreamId,
      reaction: emoji,
    });
  };

  const handleDoubleTap = (e: React.MouseEvent) => {
    // Two quick presses on a control are two uses of that control, and a
    // double click in the comment field selects a word: neither is a heart.
    if (
      (e.target as HTMLElement).closest(
        'button, input, textarea, a, [role="dialog"]',
      )
    ) {
      return;
    }
    sendQuickReaction('❤️');
  };

  const handleAskQuestion = (question: string) => {
    const socket = useSocketStore.getState().socket;
    if (!socket || !activeStreamId) return;
    const username = profile?.username?.trim() || t('live.anonymous');
    socket.emit('live:ask_question', {
      streamId: activeStreamId,
      question,
      username,
      avatar: profile?.avatar || undefined,
    });
    setIsQnAOpen(false);
  };

  const hostName =
    streamDetails?.host?.profile?.username || t('live.host_fallback');

  const startReport = () => {
    setReportedId(activeStreamId ?? '');
    setIsReporting(true);
  };
  // In the live and in the screen that says it ended, so a report being
  // written goes on when the live ends.
  const reportDialog = (
    <ReportModal
      key="report"
      isOpen={isReporting}
      onClose={() => setIsReporting(false)}
      targetType="LIVE"
      targetId={reportedId}
    />
  );

  if (hasEnded) {
    return (
      <>
        <div
          key="ended"
          className="flex min-h-dvh flex-col items-center justify-center px-4 text-white"
        >
          <div className="flex w-full max-w-sm flex-col items-center gap-6 text-center">
            <img
              src={
                streamDetails?.host?.profile?.avatar || fallbackAvatar(hostName)
              }
              alt=""
              className="h-20 w-20 rounded-full object-cover ring-2 ring-white/20"
            />
            <div>
              <h1 className="mb-2 text-2xl font-semibold">
                {t('live.viewer_ended_title')}
              </h1>
              <p className="text-sm text-white/60">
                {t('live.viewer_ended_body', { username: hostName })}
              </p>
            </div>
            <div className={`${BUTTON_STACK} mx-auto`}>
              {streamDetails?.host?.profile?.username && (
                <button
                  type="button"
                  onClick={() =>
                    navigate(`/${streamDetails.host.profile.username}`)
                  }
                  className={buttonLook('primary')}
                >
                  {t('live.viewer_ended_profile')}
                </button>
              )}
              <button
                type="button"
                onClick={() => navigate(-1)}
                className={buttonLook('secondary')}
              >
                {t('common.close')}
              </button>
              {/* Only of a live this person was shown. */}
              {streamDetails && (
                <button
                  type="button"
                  onClick={startReport}
                  className={buttonLook('ghost')}
                >
                  {t('report.title')}
                </button>
              )}
            </div>
          </div>
        </div>
        {reportDialog}
      </>
    );
  }

  if (activeToken === '') {
    return (
      <div className="flex h-dvh items-center justify-center bg-black md:bg-transparent text-white font-bold">
        {t('live.connecting')}
      </div>
    );
  }

  const serverUrl = LIVEKIT_URL;

  return (
    <>
      {/* The room holds the whole screen and draws no box of its own. A
          double tap anywhere sends a heart: it is not a button, it holds
          every control of the screen, and the reactions have their own. */}
      {/* A new room for each token: a room already connected ignores a new
          token, so going on air or back to watching would keep the old
          rights. */}
      <LiveKitRoom
        key={activeToken}
        video={!!coHostToken}
        audio={!!coHostToken}
        token={activeToken}
        serverUrl={serverUrl}
        options={LIVE_ROOM}
        data-lk-theme="default"
        className="contents"
        onDisconnected={() => {
          // Leaving on purpose also disconnects; the person is already on
          // their way back.
          if (isLeavingRef.current) return;
          // Taken off air: the screen is already going back to watching.
          if (takenOffAirRef.current) return;
          // The video stops when the host ends the broadcast, when the
          // connection drops, and for a co-host taken off air before the
          // app heard of it: the server says which.
          const wasCoHost = !!coHostToken;
          api
            .get(`/live/${activeStreamId}`)
            .then((res: any) => {
              if (res.data?.status === 'ENDED') {
                // The one that ended may be another than the one opened.
                setStreamDetails(res.data);
                setHasEnded(true);
                return;
              }
              const stillOnAir = (res.data?.guests ?? []).some(
                (guest: LiveGuest) =>
                  guest.profileId === profile?.id && guest.status === 'ON_AIR',
              );
              if (wasCoHost && !stillOnAir) {
                backToWatchingRef.current();
                return;
              }
              toast.error(t('live.connection_lost'));
              navigate(-1);
            })
            .catch((error: unknown) => {
              if (isStreamGone(error)) {
                setHasEnded(true);
                return;
              }
              toast.error(t('live.connection_lost'));
              navigate(-1);
            });
        }}
      >
        <LiveFrame
          onDoubleClick={handleDoubleTap}
          video={
            <>
              <CinematicStage names={stageNames} />
              <MirrorOwnCamera />
              <RoomAudioRenderer />
            </>
          }
        >
          {/* Top band: whose broadcast it is and what it is doing; the way
              out on the right. */}
          <div
            data-testid="live-top-band"
            className="pointer-events-none absolute inset-x-(--live-side) top-(--live-top) z-50 flex items-start justify-between gap-2 [&>*]:pointer-events-auto"
          >
            <div className="flex min-w-0 flex-col items-start gap-2 pt-1.5">
              {/* One line, as Instagram's: who, the live mark and the
                  viewers. */}
              <div className="flex min-w-0 max-w-full items-center gap-2">
                <LiveHost
                  username={
                    streamDetails?.host?.profile?.username ||
                    t('live.host_fallback')
                  }
                  avatar={streamDetails?.host?.profile?.avatar}
                  title={streamDetails?.title}
                />
                <LiveStatus
                  startedAt={
                    streamDetails?.startedAt
                      ? Date.parse(streamDetails.startedAt)
                      : null
                  }
                  viewers={viewerCount}
                />
              </div>
            </div>
            <div className="flex shrink-0 flex-col items-center gap-1">
              <LiveControl
                label={t('common.close')}
                onClick={() => {
                  isLeavingRef.current = true;
                  navigate(-1);
                }}
              >
                <X className="h-7 w-7" aria-hidden />
              </LiveControl>
              {coHostToken ? (
                <LiveControl label={t('live.guests.leave')} onClick={leaveAir}>
                  <LogOut className="h-6 w-6" aria-hidden />
                </LiveControl>
              ) : null}
            </div>
          </div>

          {/* The way to the sound, while the browser keeps it off */}
          <LiveSoundPrompt />

          {/* The invitation to join as a guest */}
          <CoHostInviteBanner
            invite={pendingInvite}
            onAccepted={(t, sid) => {
              inviteHeardRef.current++;
              setCoHostToken(t);
              setCoHostStreamId(sid);
              setPendingInvite(null);
            }}
            onDismiss={() => {
              inviteHeardRef.current++;
              setPendingInvite(null);
            }}
          />

          {/* The question the host put on the video */}
          {highlightedQuestion && (
            <div className="absolute top-1/3 left-1/2 -translate-x-1/2 -translate-y-1/2 z-40 w-[80%] max-w-sm pointer-events-none">
              <div className="bg-white p-4 rounded-2xl shadow-2xl animate-in zoom-in duration-300">
                <div className="flex items-center gap-2 mb-2">
                  <img
                    src={
                      highlightedQuestion.avatar ||
                      fallbackAvatar(highlightedQuestion.username)
                    }
                    alt={highlightedQuestion.username}
                    className="w-8 h-8 rounded-full"
                  />
                  <div>
                    <span className="block text-xs font-bold text-black">
                      {highlightedQuestion.username}
                    </span>
                    <span className="block text-xs text-brand-secondary font-bold ">
                      {t('live.qna.question')}
                    </span>
                  </div>
                </div>
                <p className="text-black font-semibold text-lg">
                  {highlightedQuestion.question}
                </p>
              </div>
            </div>
          )}
          {/* Floating Reactions Overlay */}
          <div className="pointer-events-none absolute right-(--live-side) top-(--live-top) bottom-[calc(var(--live-bottom)+7.5rem)] flex w-20 flex-col-reverse items-center justify-start overflow-hidden pb-4 z-40">
            <AnimatePresence>
              {reactions.map((r) => (
                <motion.div
                  key={r.id}
                  initial={{ opacity: 0, y: 50, scale: 0.5 }}
                  animate={{ opacity: 1, y: 0, scale: 1.2 }}
                  exit={{ opacity: 0, y: -60, scale: 0.8 }}
                  transition={{ duration: 2, ease: 'easeOut' }}
                  className="absolute bottom-0 text-3xl drop-shadow-lg"
                  style={{ transform: `translateX(${r.x}px)` }}
                >
                  {r.emoji === '❤️' ? (
                    <Heart className="h-8 w-8 fill-brand-secondary text-brand-secondary drop-shadow-[0_0_12px_rgba(239,68,68,0.8)]" />
                  ) : (
                    <span>{r.emoji}</span>
                  )}
                </motion.div>
              ))}
            </AnimatePresence>
          </div>

          {/* Bottom band: the comments, the reactions and what is written. */}
          <div
            data-testid="live-bottom-band"
            className="pointer-events-auto absolute inset-x-0 bottom-0 z-40 flex flex-col justify-end px-(--live-side) pt-4 pb-(--live-bottom)"
          >
            {/* Pinned Comment Banner */}
            <LivePinnedComment pinnedComment={pinnedComment} />

            {/* Live chat messages — stream of semi-transparent text lines */}
            <div className="relative mb-2 max-h-[30vh] overflow-y-auto no-scrollbar pt-6 mask-[linear-gradient(to_bottom,transparent,black_20%)]">
              <AnimatePresence initial={false}>
                {chatMessages.map((msg) => (
                  <motion.div
                    key={msg.id}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    transition={{ type: 'spring', stiffness: 500, damping: 35 }}
                    className="max-w-[85%] px-1 py-1"
                  >
                    <LiveCommentLine
                      username={msg.profile.username}
                      avatar={msg.profile.avatar}
                      message={msg.message}
                    />
                  </motion.div>
                ))}
              </AnimatePresence>
              <div ref={chatEndRef} />
            </div>

            {/* The plan reactions, on a row of their own above the others */}
            {canSendEliteReactions && (
              <div className="flex items-center gap-2 mb-2 overflow-x-auto no-scrollbar">
                {ELITE_REACTION_EMOJIS.map((emoji) => (
                  <button
                    type="button"
                    key={emoji}
                    onClick={() => sendQuickReaction(emoji)}
                    className="live-icon flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-2xl transition-transform active:scale-90"
                    aria-label={t('live.send_reaction', { emoji })}
                  >
                    <span aria-hidden>{emoji}</span>
                  </button>
                ))}
              </div>
            )}

            {/* Reactions on their own row, so the comment field keeps its width */}
            <div className="flex items-center gap-2 mb-2 overflow-x-auto no-scrollbar">
              {REACTION_EMOJIS.map((emoji) => (
                <button
                  type="button"
                  key={emoji}
                  onClick={() => sendQuickReaction(emoji)}
                  className="live-icon flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-2xl transition-transform active:scale-90"
                  aria-label={t('live.send_reaction', { emoji })}
                >
                  <span aria-hidden>{emoji}</span>
                </button>
              ))}
            </div>

            {/* The field first, then what a viewer can do. While something
                is being written the actions give way to sending it. */}
            <form onSubmit={handleSend} className="flex items-center gap-2">
              <input
                type="text"
                aria-label={t('live.chat_placeholder')}
                placeholder={t('live.chat_placeholder')}
                value={messageInput}
                onChange={(e) => setMessageInput(e.target.value)}
                className="live-field min-h-12 min-w-0 flex-1 rounded-full px-4 text-base text-white placeholder-white/75 outline-none"
              />
              {messageInput.trim() ? (
                <LiveControl
                  type="submit"
                  tone="brand"
                  label={t('live.send_comment')}
                >
                  <Send className="h-4 w-4" aria-hidden />
                </LiveControl>
              ) : (
                <>
                  <LiveControl
                    label={t('live.qna.title')}
                    onClick={() => setIsQnAOpen(true)}
                  >
                    <HelpCircle className="h-6 w-6" aria-hidden />
                  </LiveControl>
                  <LiveControl
                    label={t('live.more_options')}
                    onClick={() => setAreOptionsOpen(true)}
                  >
                    <MoreHorizontal className="h-6 w-6" aria-hidden />
                  </LiveControl>
                </>
              )}
            </form>
          </div>

          <LiveQnAPanel
            isOpen={isQnAOpen}
            onClose={() => setIsQnAOpen(false)}
            isHost={false}
            questions={questions}
            onAskQuestion={handleAskQuestion}
          />
          <LiveSheet
            isOpen={areOptionsOpen}
            onClose={() => setAreOptionsOpen(false)}
            title={t('live.more_options')}
          >
            <OptionRow
              icon={Flag}
              label={t('report.title')}
              onClick={() => {
                setAreOptionsOpen(false);
                startReport();
              }}
              variant="danger"
            />
          </LiveSheet>
        </LiveFrame>
      </LiveKitRoom>
      {reportDialog}
      <style>{`
        .animate-float-up {
          animation: floatUp 2s ease-in forwards;
        }
        @keyframes floatUp {
          0% { transform: translateY(0) scale(0.5); opacity: 0; }
          20% { transform: translateY(-20px) scale(1.3); opacity: 1; }
          100% { transform: translateY(-160px) scale(1); opacity: 0; }
        }
      `}</style>
    </>
  );
}
